//! The JavaScript exports (the crate's `bindings` feature): each a small
//! wrapper around a plain-Rust function in [`crate::api`], turning its errors
//! into JavaScript exceptions. Built only with the feature, on by default.

use std::mem::MaybeUninit;

use blstrs::Scalar;
use seedelf_crypto::{cardano, derivation, register, schnorr};
use wasm_bindgen::prelude::*;
use zeroize::{Zeroize, Zeroizing};

use crate::{api, cip30, decode, lovejoin, messaging};

/// The module's start function, which does nothing. wasm-bindgen's reset
/// (`__wbg_reset_state`, built with `--experimental-reset-state-function`),
/// which the extension uses to replace an instance that trapped
/// (`extension/src/background/wasm.ts`), ends by calling the start function:
/// without one it throws a TypeError after the new instance is in place.
#[wasm_bindgen(start)]
pub fn start() {}

fn js_error(e: anyhow::Error) -> JsError {
    JsError::new(&format!("{e:#}"))
}

/// A register: the datum of every UTxO in the wallet contract. Both points
/// are compressed BLS12-381 G1 points, hex-encoded.
#[wasm_bindgen(js_name = Register, getter_with_clone)]
#[derive(Clone)]
pub struct WasmRegister {
    pub generator: String,
    #[wasm_bindgen(js_name = publicValue)]
    pub public_value: String,
}

#[wasm_bindgen(js_class = Register)]
impl WasmRegister {
    /// Wraps two hex-encoded points, e.g. read from an inline datum. Nothing
    /// is checked here; see [`is_valid_register`].
    #[wasm_bindgen(constructor)]
    pub fn new(generator: String, public_value: String) -> WasmRegister {
        WasmRegister {
            generator,
            public_value,
        }
    }
}

impl From<register::Register> for WasmRegister {
    fn from(r: register::Register) -> Self {
        WasmRegister {
            generator: r.generator,
            public_value: r.public_value,
        }
    }
}

impl From<&WasmRegister> for register::Register {
    fn from(r: &WasmRegister) -> Self {
        register::Register::new(r.generator.clone(), r.public_value.clone())
    }
}

/// A Schnorr proof for one wallet-contract input: `z` is the response scalar
/// (32 bytes, big-endian hex) and `gR` is the blinded generator `g^r`.
#[wasm_bindgen(js_name = Proof, getter_with_clone)]
pub struct WasmProof {
    pub z: String,
    #[wasm_bindgen(js_name = gR)]
    pub g_r: String,
}

/// A secret in a heap allocation of its own, overwritten there when it's
/// dropped.
///
/// wasm-bindgen's `free()` moves an exported object out of its cell before
/// dropping it. A `Drop` that overwrites a field then overwrites the moved
/// copy, and the cell is released as it was, the secret still in it (the
/// 1.10.0 gate's review found the Seedelf key there after a lock). Behind
/// this pointer a move copies the pointer alone, and `Drop` overwrites the
/// one allocation that holds the secret, with the volatile writes `zeroize`
/// makes, before releasing it.
///
/// **What isn't promised.** A copy a call left on the WebAssembly stack (a
/// scalar passed by value into another crate, a key derived from an account,
/// what a library worked with) isn't reached by this: it stays until a later
/// call reaches as deep, or until [`scrub_stack`], which the worker calls
/// after a lock's `free()`s. Nor is JavaScript's own memory this module's to
/// wipe.
struct Wiped<T>(Box<MaybeUninit<T>>);

impl<T> Wiped<T> {
    fn new(secret: T) -> Self {
        Wiped(Box::new(MaybeUninit::new(secret)))
    }
}

impl<T> std::ops::Deref for Wiped<T> {
    type Target = T;

    fn deref(&self) -> &T {
        // SAFETY: `new` initialized it, and only `drop` takes it away.
        unsafe { self.0.assume_init_ref() }
    }
}

impl<T> Drop for Wiped<T> {
    fn drop(&mut self) {
        // The secret's own drop where it lies, then every byte of it: a
        // library's own wipe may be a plain write, which a compiler can
        // leave out before the memory is released.
        // SAFETY: initialized since `new`, and never read again.
        unsafe { self.0.assume_init_drop() };
        self.0.zeroize();
    }
}

/// How much of the WebAssembly stack [`scrub_stack`] overwrites: 512 KiB,
/// the top half of it.
const SCRUB_DEPTH: usize = 512 * 1024;

/// Overwrites the top [`SCRUB_DEPTH`] bytes of the WebAssembly stack with
/// zeros: the copies earlier calls left there of the keys they worked with
/// and of what the keys came from (after an unlock, the BIP39 seed and the
/// master key among them), which no `free()` reaches (see `Wiped`). The
/// worker calls it after a lock's `free()`s, from JavaScript with no other
/// call running. It takes no key and returns nothing.
///
/// - **The stack** is 1 MiB (1,048,576 bytes: rust-lld's size for
///   wasm32-unknown-unknown, which `build.sh` leaves as it is), the first
///   mebibyte of linear memory, and grows down from its top. A call from
///   JavaScript with no other running starts at the top, so this function's
///   frame is the stack's top half.
/// - **The margin** is the other half: called so, it can't run the stack
///   out. Called from 512 KiB deep or more it would reach past the stack's
///   end, and trap at its first write, out of the memory's bounds.
/// - **The depth** is nearly ten times what any call has been seen to use.
///   The deepest the module's own tests take the stack is 54,088 bytes (a
///   Lovejoin chain); a transfer or a withdrawal takes about 51,500, a
///   messaging call 16,600 and a key's derivation 6,900.
///
/// The writes are volatile, one word at a time, with `zeroize`'s fence after
/// them, so a compiler can neither drop them as writes nobody reads nor
/// shrink what they cover. The frame holds those words and nothing else: a
/// slot of its own above them, as `black_box` takes, would be the stack's
/// top bytes left as they were. `tests/free_wipes_key.test.mjs` holds the
/// built module to it: every byte of the top 512 KiB, and none below.
#[wasm_bindgen(js_name = scrubStack)]
#[inline(never)]
pub fn scrub_stack() {
    const WORDS: usize = SCRUB_DEPTH / size_of::<u64>();
    let mut frame = MaybeUninit::<[u64; WORDS]>::uninit();
    let first = frame.as_mut_ptr().cast::<u64>();
    for word in 0..WORDS {
        // SAFETY: within `frame`, which is this function's to write and
        // aligned for a u64.
        unsafe { std::ptr::write_volatile(first.add(word), 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// The wallet's Seedelf secret key `x`. It stays inside WebAssembly memory,
/// in an allocation of its own (`Wiped`): `free()` from JavaScript
/// overwrites the scalar there before releasing it. Copies a call left on
/// the WebAssembly stack aren't reached by that (see `Wiped`).
#[wasm_bindgen]
pub struct SeedelfKey {
    sk: Wiped<Scalar>,
}

impl SeedelfKey {
    fn of(sk: Scalar) -> SeedelfKey {
        SeedelfKey { sk: Wiped::new(sk) }
    }

    /// The scalar where it's kept. The builders and the messaging calls
    /// take this reference, so the key isn't copied into their frames.
    fn scalar(&self) -> &Scalar {
        &self.sk
    }
}

#[wasm_bindgen]
impl SeedelfKey {
    /// A fresh random key. For development and tests only: wallets use
    /// `fromPhrase`.
    pub fn random() -> SeedelfKey {
        SeedelfKey::of(schnorr::random_scalar())
    }

    /// The wallet's key: v1 derivation from a 12-, 15- or 24-word recovery
    /// phrase (see `seedelf_crypto::derivation`). Case and extra whitespace
    /// are ignored; invalid phrases throw with a reason. WebAssembly's copy
    /// of the phrase is wiped.
    #[wasm_bindgen(js_name = fromPhrase)]
    pub fn from_phrase(phrase: String, account: u32) -> Result<SeedelfKey, JsError> {
        let phrase = Zeroizing::new(phrase);
        derivation::seedelf_key_v1(&phrase, account)
            .map(SeedelfKey::of)
            .map_err(js_error)
    }

    /// The wallet's key from the recovery phrase's BIP39 entropy, as the
    /// vault stores it: the same key `fromPhrase` gives for that phrase. The
    /// phrase is never written out, and WebAssembly's copy of the entropy is
    /// wiped.
    #[wasm_bindgen(js_name = fromEntropy)]
    pub fn from_entropy(entropy: Vec<u8>, account: u32) -> Result<SeedelfKey, JsError> {
        let entropy = Zeroizing::new(entropy);
        derivation::seedelf_key_v1_from_entropy(&entropy, account)
            .map(SeedelfKey::of)
            .map_err(js_error)
    }

    /// Imports a key from 32 big-endian bytes in hex. For development and
    /// tests only.
    #[wasm_bindgen(js_name = fromHex)]
    pub fn from_hex(sk_hex: &str) -> Result<SeedelfKey, JsError> {
        api::scalar_from_hex(sk_hex)
            .map(SeedelfKey::of)
            .map_err(js_error)
    }

    /// The base register `(G1, G1^x)`. Senders re-randomize a copy of it;
    /// it is never written to chain as-is.
    #[wasm_bindgen(js_name = baseRegister)]
    pub fn base_register(&self) -> Result<WasmRegister, JsError> {
        register::Register::create(*self.sk)
            .map(WasmRegister::from)
            .map_err(js_error)
    }

    /// Whether this key can spend a UTxO holding `register`.
    #[wasm_bindgen(js_name = isOwned)]
    pub fn is_owned(&self, register: &WasmRegister) -> Result<bool, JsError> {
        register::Register::from(register)
            .is_owned(*self.sk)
            .map_err(js_error)
    }

    /// Proves ownership of `register`, binding the proof to `vkh`: the
    /// blake2b-224 hash (28 bytes, hex) of the transaction's one-time signing key.
    #[wasm_bindgen(js_name = createProof)]
    pub fn create_proof(&self, register: &WasmRegister, vkh: &str) -> Result<WasmProof, JsError> {
        schnorr::create_proof(register.into(), *self.sk, vkh.to_string())
            .map(|(z, g_r)| WasmProof { z, g_r })
            .map_err(js_error)
    }
}

/// The wallet's messaging key `x_m` (protocol.md §21.2, chunk 55): what
/// Seedelf Messaging reads, writes and proves with, for one network. Held
/// as [`SeedelfKey`] is, in an allocation of its own (`Wiped`) that
/// `free()` overwrites. It has none of the funds methods: no `isOwned`,
/// `createProof`, `baseRegister` or one-time key, and every `messaging*`
/// call takes it and never a [`SeedelfKey`], so the Seedelf key can't be
/// passed where Messages' belongs (joint-security.md, rule 8). The one
/// call that takes both is `messagingCertificate`.
///
/// A key is one network's, `preprod` or `mainnet`, named when it's made and
/// kept: every call whose request names a network refuses another, so one
/// network's key never reads or writes the other's (protocol.md §21.2).
#[wasm_bindgen]
pub struct MessagingKey {
    sk: Wiped<Scalar>,
    network: &'static str,
}

/// A network's name as Messages takes it, strictly (`preprod` or
/// `mainnet`), and its byte in the key's derivation (protocol.md §21.2).
/// Anything else throws: a missing or mistyped name never falls back to a
/// network.
fn messaging_network(network: &str) -> Result<(&'static str, u8), JsError> {
    match network {
        "preprod" => Ok(("preprod", derivation::MESSAGING_PREPROD)),
        "mainnet" => Ok(("mainnet", derivation::MESSAGING_MAINNET)),
        other => Err(JsError::new(&format!(
            "a messaging key is for `preprod` or `mainnet`, not `{other}`"
        ))),
    }
}

impl MessagingKey {
    fn of(sk: Scalar, network: &'static str) -> MessagingKey {
        MessagingKey {
            sk: Wiped::new(sk),
            network,
        }
    }

    /// The scalar where it's kept, by reference, as [`SeedelfKey::scalar`].
    fn scalar(&self) -> &Scalar {
        &self.sk
    }

    /// Refuses a request for another network than the key's.
    fn for_network(&self, network: &str) -> Result<(), JsError> {
        if network == self.network {
            Ok(())
        } else {
            Err(JsError::new(&format!(
                "this messaging key is {}'s, and the request is for `{network}`",
                self.network
            )))
        }
    }
}

#[wasm_bindgen]
impl MessagingKey {
    /// The wallet's messaging key for `network`, from the recovery phrase's
    /// BIP39 entropy as the vault stores it, at generation 0
    /// (`seedelf_crypto::derivation::messaging_key_v1_from_entropy`).
    /// WebAssembly's copy of the entropy is wiped.
    #[wasm_bindgen(js_name = fromEntropy)]
    pub fn from_entropy(
        entropy: Vec<u8>,
        account: u32,
        network: &str,
    ) -> Result<MessagingKey, JsError> {
        let entropy = Zeroizing::new(entropy);
        let (name, byte) = messaging_network(network)?;
        derivation::messaging_key_v1_from_entropy(
            &entropy,
            account,
            byte,
            derivation::MESSAGING_GENERATION_V1,
        )
        .map(|sk| MessagingKey::of(sk, name))
        .map_err(js_error)
    }

    /// The same from a recovery phrase. WebAssembly's copy of the phrase is
    /// wiped.
    #[wasm_bindgen(js_name = fromPhrase)]
    pub fn from_phrase(
        phrase: String,
        account: u32,
        network: &str,
    ) -> Result<MessagingKey, JsError> {
        let phrase = Zeroizing::new(phrase);
        let (name, byte) = messaging_network(network)?;
        derivation::messaging_key_v1(&phrase, account, byte, derivation::MESSAGING_GENERATION_V1)
            .map(|sk| MessagingKey::of(sk, name))
            .map_err(js_error)
    }

    /// A fresh random key for `network`. For development and tests only.
    pub fn random(network: &str) -> Result<MessagingKey, JsError> {
        let (name, _) = messaging_network(network)?;
        Ok(MessagingKey::of(schnorr::random_scalar(), name))
    }

    /// Imports a key for `network` from 32 big-endian bytes in hex. For
    /// development and tests only.
    #[wasm_bindgen(js_name = fromHex)]
    pub fn from_hex(sk_hex: &str, network: &str) -> Result<MessagingKey, JsError> {
        let (name, _) = messaging_network(network)?;
        api::scalar_from_hex(sk_hex)
            .map(|sk| MessagingKey::of(sk, name))
            .map_err(js_error)
    }

    /// The network the key is for: `preprod` or `mainnet`.
    #[wasm_bindgen(getter)]
    pub fn network(&self) -> String {
        self.network.to_string()
    }
}

/// Which Cardano network an address is for.
#[wasm_bindgen]
#[derive(Clone, Copy)]
pub enum Network {
    Preprod = 0,
    Mainnet = 1,
}

impl Network {
    /// The CLI's convention: `true` means preprod.
    fn flag(self) -> bool {
        matches!(self, Network::Preprod)
    }
}

/// The wallet's Cardano account: standard CIP-1852 keys from the recovery
/// phrase, so the same phrase shows the same account in Lace, Eternl or
/// Yoroi. The account's extended private key (64 bytes of key, 32 of chain
/// code) stays inside WebAssembly memory, in an allocation of its own
/// (`Wiped`): `free()` overwrites all 96 bytes there before releasing it.
/// Every other key is derived from it at each use and dropped after it,
/// with its library's own wipe, a plain write: those copies, on the
/// WebAssembly stack, aren't reached by `free()` (see `Wiped`).
#[wasm_bindgen(js_name = CardanoAccount)]
pub struct WasmCardanoAccount {
    inner: Wiped<cardano::CardanoAccount>,
}

#[wasm_bindgen(js_class = CardanoAccount)]
impl WasmCardanoAccount {
    /// Account `account` (`m/1852'/1815'/account'`) of a 12-, 15- or 24-word
    /// phrase. The web wallet's public accounts are any index but `24301'`,
    /// the one-time accounts' (`OneTimeAccounts`). WebAssembly's copy of the
    /// phrase is wiped.
    #[wasm_bindgen(js_name = fromPhrase)]
    pub fn from_phrase(phrase: String, account: u32) -> Result<WasmCardanoAccount, JsError> {
        let phrase = Zeroizing::new(phrase);
        cardano::CardanoAccount::from_phrase(&phrase, account)
            .map(|inner| WasmCardanoAccount {
                inner: Wiped::new(inner),
            })
            .map_err(js_error)
    }

    /// Account `account` from the recovery phrase's BIP39 entropy, as the
    /// vault stores it. The phrase is never written out, and WebAssembly's
    /// copy of the entropy is wiped.
    #[wasm_bindgen(js_name = fromEntropy)]
    pub fn from_entropy(entropy: Vec<u8>, account: u32) -> Result<WasmCardanoAccount, JsError> {
        let entropy = Zeroizing::new(entropy);
        cardano::CardanoAccount::from_entropy(&entropy, account)
            .map(|inner| WasmCardanoAccount {
                inner: Wiped::new(inner),
            })
            .map_err(js_error)
    }

    /// The account public key (public key || chain code), hex. Enough to
    /// derive every address without the private key.
    #[wasm_bindgen(js_name = accountPublicKey)]
    pub fn account_public_key(&self) -> String {
        hex::encode(self.inner.account_public_key().as_bytes())
    }

    /// The receive address `0/index`, delegated to the account's staking key.
    #[wasm_bindgen(js_name = receiveAddress)]
    pub fn receive_address(&self, network: Network, index: u32) -> Result<String, JsError> {
        self.address(network, cardano::Role::Receive, index)
    }

    /// The change address `1/index`, delegated to the account's staking key.
    #[wasm_bindgen(js_name = changeAddress)]
    pub fn change_address(&self, network: Network, index: u32) -> Result<String, JsError> {
        self.address(network, cardano::Role::Change, index)
    }

    /// Whether `address` is this account's own: under one of its payment
    /// keys, whatever its staking part (the first 20 of each chain, `keys`,
    /// hex, as the last balance reading found them, and up to 500 when it
    /// carries the account's stake key). That stake key alone isn't enough:
    /// anyone can pair theirs with it (`carriesStakeKey`). Unreadable
    /// addresses aren't.
    #[wasm_bindgen(js_name = isOwnAddress)]
    pub fn is_own_address(
        &self,
        address: &str,
        keys: Option<Vec<String>>,
    ) -> Result<bool, JsError> {
        api::is_own_address(&self.inner, address, &keys.unwrap_or_default()).map_err(js_error)
    }

    /// Whether `address` carries the account's stake key, whoever's payment
    /// key it's under: someone else's address can, which `isOwnAddress`
    /// tells apart. Unreadable addresses don't.
    #[wasm_bindgen(js_name = carriesStakeKey)]
    pub fn carries_stake_key(&self, address: &str) -> Result<bool, JsError> {
        api::carries_stake_key(&self.inner, address).map_err(js_error)
    }

    /// The payment key hash at `role/index` (0 receive, 1 change), hex: the
    /// payment credential of every address made from that key, whatever its
    /// staking part. Koios is asked for the UTxOs under these.
    #[wasm_bindgen(js_name = paymentKeyHash)]
    pub fn payment_key_hash(&self, role: u32, index: u32) -> Result<String, JsError> {
        let role = match role {
            0 => cardano::Role::Receive,
            1 => cardano::Role::Change,
            _ => {
                return Err(JsError::new(
                    "a payment key is on the receive (0) or change (1) chain",
                ));
            }
        };
        self.inner
            .key_hash(role, index)
            .map(hex::encode)
            .map_err(js_error)
    }

    /// The account's own DRep (CIP-105's key `3/0`), as JSON
    /// (`api::DrepOf`): its CIP-129 ID, key hash and public key. Never the
    /// private key, which stays in this module.
    #[wasm_bindgen(js_name = drepOf)]
    pub fn drep_of(&self) -> Result<String, JsError> {
        let drep = api::drep_of(&self.inner).map_err(js_error)?;
        serde_json::to_string(&drep).map_err(|e| JsError::new(&e.to_string()))
    }

    /// The account's stake key `2/0`, its Ed25519 public key in hex: what
    /// CIP-95's `getRegisteredPubStakeKeys` and `getUnregisteredPubStakeKeys`
    /// give. Never the private key.
    #[wasm_bindgen(js_name = stakePublicKey)]
    pub fn stake_public_key(&self) -> Result<String, JsError> {
        let key = self
            .inner
            .private_key(cardano::Role::Staking, 0)
            .map_err(js_error)?
            .to_public();
        Ok(hex::encode(key.to_ed25519_pubkey().as_ref()))
    }

    /// The account's reward (stake) address.
    #[wasm_bindgen(js_name = stakeAddress)]
    pub fn stake_address(&self, network: Network) -> Result<String, JsError> {
        self.inner
            .stake_address(network.flag())
            .and_then(|a| a.to_bech32().map_err(anyhow::Error::from))
            .map_err(js_error)
    }

    fn address(
        &self,
        network: Network,
        role: cardano::Role,
        index: u32,
    ) -> Result<String, JsError> {
        self.inner
            .base_address(network.flag(), role, index)
            .and_then(|a| a.to_bech32().map_err(anyhow::Error::from))
            .map_err(js_error)
    }
}

/// The one-time accounts of private sessions: CIP-1852 account `24301'`
/// (`cardano::ONE_TIME_ACCOUNT`), payment key `0/i` and stake key `2/i` for
/// session `i`, both its own. A separate type from the
/// public account's, so nothing that pays or shows the public account can be
/// handed these keys. They never leave WebAssembly: the account's extended
/// private key is in an allocation of its own (`Wiped`), and `free()`
/// overwrites all 96 bytes there before releasing it, as for
/// `CardanoAccount`.
#[wasm_bindgen(js_name = OneTimeAccounts)]
pub struct WasmOneTimeAccounts {
    inner: Wiped<cardano::CardanoAccount>,
}

#[wasm_bindgen(js_class = OneTimeAccounts)]
impl WasmOneTimeAccounts {
    /// From a 12-, 15- or 24-word phrase. WebAssembly's copy of the phrase is
    /// wiped.
    #[wasm_bindgen(js_name = fromPhrase)]
    pub fn from_phrase(phrase: String) -> Result<WasmOneTimeAccounts, JsError> {
        let phrase = Zeroizing::new(phrase);
        cardano::CardanoAccount::from_phrase(&phrase, cardano::ONE_TIME_ACCOUNT)
            .map(|inner| WasmOneTimeAccounts {
                inner: Wiped::new(inner),
            })
            .map_err(js_error)
    }

    /// From the recovery phrase's BIP39 entropy, as the vault stores it. The
    /// phrase is never written out, and WebAssembly's copy of the entropy is
    /// wiped.
    #[wasm_bindgen(js_name = fromEntropy)]
    pub fn from_entropy(entropy: Vec<u8>) -> Result<WasmOneTimeAccounts, JsError> {
        let entropy = Zeroizing::new(entropy);
        cardano::CardanoAccount::from_entropy(&entropy, cardano::ONE_TIME_ACCOUNT)
            .map(|inner| WasmOneTimeAccounts {
                inner: Wiped::new(inner),
            })
            .map_err(js_error)
    }

    /// Session `index`'s address (bech32): its own payment and stake keys.
    pub fn address(&self, network: Network, index: u32) -> Result<String, JsError> {
        api::one_time_address(&self.inner, network.flag(), index)
            .and_then(|a| a.to_bech32().map_err(anyhow::Error::from))
            .map_err(js_error)
    }

    /// Session `index`'s reward address (bech32): its own stake key `2/index`.
    #[wasm_bindgen(js_name = rewardAddress)]
    pub fn reward_address(&self, network: Network, index: u32) -> Result<String, JsError> {
        api::one_time_reward_address(&self.inner, network.flag(), index)
            .and_then(|a| a.to_bech32().map_err(anyhow::Error::from))
            .map_err(js_error)
    }

    /// Session `index`'s address with the shared Seedelf staking part, as
    /// sessions started before chunk 15b's fix have it (bech32).
    #[wasm_bindgen(js_name = sharedStakeAddress)]
    pub fn shared_stake_address(&self, network: Network, index: u32) -> Result<String, JsError> {
        api::shared_stake_address(&self.inner, network.flag(), index)
            .and_then(|a| a.to_bech32().map_err(anyhow::Error::from))
            .map_err(js_error)
    }

    /// Session `index`'s payment key hash, hex: Koios is asked for the UTxOs
    /// under it.
    #[wasm_bindgen(js_name = keyHash)]
    pub fn key_hash(&self, index: u32) -> Result<String, JsError> {
        self.inner
            .key_hash(cardano::Role::Receive, index)
            .map(hex::encode)
            .map_err(js_error)
    }
}

/// Builds and signs a session's return: everything at its one-time account
/// into the Seedelf balance. `request` is JSON (`api::SessionReturnRequest`);
/// the result is JSON (`api::SessionReturnResult`).
#[wasm_bindgen(js_name = buildSessionReturn)]
pub fn build_session_return(
    accounts: &WasmOneTimeAccounts,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let request: api::SessionReturnRequest = from_json(request)?;
    to_json(&api::session_return(&accounts.inner, key.scalar(), request).map_err(js_error)?)
}

/// Reads an output for a session's order check: whether it's a DEX order
/// the wallet can cancel, and the session's own (`api::DexOrderRequest` →
/// `api::DexOrderResult`).
#[wasm_bindgen(js_name = readDexOrder)]
pub fn read_dex_order(request: &str) -> Result<String, JsError> {
    to_json(&api::read_dex_order(from_json(request)?).map_err(js_error)?)
}

/// Builds a cancel of a session's DEX orders, unsigned
/// (`api::OrderCancelRequest` → `api::OrderCancelResult`): Stop's, without
/// asking Minswap.
#[wasm_bindgen(js_name = buildOrderCancel)]
pub fn build_order_cancel(request: &str) -> Result<String, JsError> {
    to_json(&api::build_order_cancel(from_json(request)?).map_err(js_error)?)
}

/// Before a session signs a swap, the dry run of Stop's cancel of each order
/// it places: built in the wallet and run through the order's real script
/// (`api::OrderCancelsRequest` → `api::OrderCancelsResult`).
#[wasm_bindgen(js_name = checkOrderCancels)]
pub fn check_order_cancels(request: &str) -> Result<String, JsError> {
    to_json(&api::check_order_cancels(from_json(request)?).map_err(js_error)?)
}

/// How many Lovejoin boxes a session's spare ADA pays for at `depth`, before
/// anything is built (`lovejoin::PlanRequest` → `lovejoin::PlanResult`), in
/// the classic pool or the token pool `poolRef` names; or, a return's across
/// the pools `legs` names, each leg's (`lovejoin::Across`, chunk 34's 34e).
#[wasm_bindgen(js_name = planLovejoin)]
pub fn plan_lovejoin(accounts: &WasmOneTimeAccounts, request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    let own: lovejoin::PlanOwn = from_json(request)?;
    let across: lovejoin::Across = from_json(request)?;
    let wide: lovejoin::Wide = from_json(request)?;
    let width = wide.width().map_err(js_error)?;
    if !across.legs.is_empty() {
        return to_json(
            &lovejoin::plan_across_pools(
                &accounts.inner,
                from_json(request)?,
                &own.own,
                &across,
                width,
            )
            .map_err(js_error)?,
        );
    }
    to_json(
        &lovejoin::plan_at(
            &accounts.inner,
            from_json(request)?,
            named.pool_ref.as_ref(),
            &own.own,
            width,
        )
        .map_err(js_error)?,
    )
}

/// A session's collateral's mix built again once its deposit is on chain,
/// with fresh draws, and the return after it (`lovejoin::CollateralMixRequest`
/// → `lovejoin::ChainResult`, the mix then the return): a box it drew was
/// spent by the time giveme.my was asked, or a lock wiped the chain's progress
/// before the mix went.
#[wasm_bindgen(js_name = buildCollateralMix)]
pub fn build_collateral_mix(
    accounts: &WasmOneTimeAccounts,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    to_json(
        &lovejoin::collateral_mix(&accounts.inner, key.scalar(), from_json(request)?)
            .map_err(js_error)?,
    )
}

/// What a session is funded with beside its boxes for its collateral to be
/// mixed on its way into a 5 ₳ pool, in lovelace, as a string
/// (`seedelf_core::lovejoin::COLLATERAL_TAIL_RESERVE`): where something else
/// pays for the sweep after it, a mix's chain or a swap's margin and fill.
#[wasm_bindgen(js_name = lovejoinCollateralReserve)]
pub fn lovejoin_collateral_reserve() -> String {
    seedelf_core::lovejoin::COLLATERAL_TAIL_RESERVE.to_string()
}

/// [`lovejoin_collateral_reserve`] where the session's return may come back
/// directly with nothing else left to pay for the collateral's mix and the
/// sweep after it (a site's session, and its top-up), priced from `params`,
/// one row of Koios's `epoch_params`: in lovelace, as a string
/// (`seedelf_core::lovejoin::direct_tail_reserve`; 1.6.0's release review,
/// 323-rust#1).
#[wasm_bindgen(js_name = lovejoinDirectCollateralReserve)]
pub fn lovejoin_direct_collateral_reserve(params: &str) -> Result<String, JsError> {
    let params = seedelf_koios::koios::ProtocolParameters::from_koios(&from_json(params)?)
        .map_err(js_error)?;
    Ok(seedelf_core::lovejoin::direct_tail_reserve(&params)
        .map_err(js_error)?
        .to_string())
}

/// What a Bootstrap's session, paid from the private balance, is funded with
/// beside `lovejoinFunding`'s lovelace for its way back, priced from `params`,
/// one row of Koios's `epoch_params`: in lovelace, as a string
/// (`seedelf_core::lovejoin::bootstrap_back_reserve`, the figure
/// `lovejoinBootstrapMost` builds its cap with). With no collateral, its return
/// is a sweep of the deposit's change, whose Seedelf output must hold its least
/// (1.6.0's release review, 318-rust#0; priced since 1.7.0).
#[wasm_bindgen(js_name = lovejoinBootstrapReserve)]
pub fn lovejoin_bootstrap_reserve(params: &str) -> Result<String, JsError> {
    let params = seedelf_koios::koios::ProtocolParameters::from_koios(&from_json(params)?)
        .map_err(js_error)?;
    Ok(seedelf_core::lovejoin::bootstrap_back_reserve(&params)
        .map_err(js_error)?
        .to_string())
}

/// A session's whole chain through Lovejoin, built, measured against the
/// scripts and signed with its key: the deposit, the mixes, then the return
/// (`lovejoin::ChainRequest` → `lovejoin::ChainResult`); with `again`, the
/// wallet's boxes in the pool mixed again, with no deposit. The worker sends
/// them in order. A pool with too few boxes builds nothing and says why in
/// `skipped`. In the classic pool or the token pool `poolRef` names; or a
/// return's across the pools `legs` names (`lovejoin::Across`, chunk 34's
/// 34e), one deposit into each and the mixes in each.
#[wasm_bindgen(js_name = buildLovejoinChain)]
pub fn build_lovejoin_chain(
    accounts: &WasmOneTimeAccounts,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    let across: lovejoin::Across = from_json(request)?;
    let wide: lovejoin::Wide = from_json(request)?;
    let width = wide.width().map_err(js_error)?;
    if !across.legs.is_empty() {
        return to_json(
            &lovejoin::chain_across_pools(
                &accounts.inner,
                key.scalar(),
                from_json(request)?,
                &across,
                width,
            )
            .map_err(js_error)?,
        );
    }
    to_json(
        &lovejoin::chain_at(
            &accounts.inner,
            key.scalar(),
            from_json(request)?,
            named.pool_ref.as_ref(),
            width,
        )
        .map_err(js_error)?,
    )
}

/// What mixing a number of boxes takes, before anything is built
/// (`lovejoin::FundingRequest` → `lovejoin::FundingResult`), in the classic
/// pool or the token pool `poolRef` names.
#[wasm_bindgen(js_name = lovejoinFunding)]
pub fn lovejoin_funding(request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    let wide: lovejoin::Wide = from_json(request)?;
    let width = wide.width().map_err(js_error)?;
    to_json(
        &lovejoin::funding_at(from_json(request)?, named.pool_ref.as_ref(), width)
            .map_err(js_error)?,
    )
}

/// The most boxes a Bootstrap paid from the private balance puts in at once
/// (`lovejoin::BootstrapMostRequest` → a number), in the classic pool or the
/// token pool `poolRef` names.
#[wasm_bindgen(js_name = lovejoinBootstrapMost)]
pub fn lovejoin_bootstrap_most(request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::bootstrap_most_in(from_json(request)?, named.pool_ref.as_ref())
            .map_err(js_error)?,
    )
}

/// Boxes from the public account straight into Lovejoin: the deposit and
/// every mix, built, measured and signed with the account's keys
/// (`lovejoin::AccountChainRequest` → `lovejoin::ChainResult`).
#[wasm_bindgen(js_name = buildLovejoinFromAccount)]
pub fn build_lovejoin_from_account(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    let wide: lovejoin::Wide = from_json(request)?;
    let width = wide.width().map_err(js_error)?;
    to_json(
        &lovejoin::chain_from_account_at(
            &account.inner,
            key.scalar(),
            from_json(request)?,
            named.pool_ref.as_ref(),
            width,
        )
        .map_err(js_error)?,
    )
}

/// The wallet's boxes in the pool mixed again, paid by the public account:
/// every mix built, measured and signed with the account's keys, no deposit
/// (`lovejoin::AccountChainRequest` → `lovejoin::ChainResult`).
#[wasm_bindgen(js_name = buildLovejoinAgainFromAccount)]
pub fn build_lovejoin_again_from_account(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    let wide: lovejoin::Wide = from_json(request)?;
    let width = wide.width().map_err(js_error)?;
    to_json(
        &lovejoin::again_from_account_at(
            &account.inner,
            key.scalar(),
            from_json(request)?,
            named.pool_ref.as_ref(),
            width,
        )
        .map_err(js_error)?,
    )
}

/// A transaction's outputs as Ogmios v6 UTxOs (JSON), for `evaluateTransaction`'s
/// `additionalUtxo`: the network can then measure a child of it before it's on chain.
#[wasm_bindgen(js_name = ogmiosUtxos)]
pub fn ogmios_utxos(tx_cbor: &str) -> Result<String, JsError> {
    let bytes = hex::decode(tx_cbor)
        .map_err(|e| JsError::new(&format!("the transaction isn't hex: {e}")))?;
    to_json(&seedelf_core::eval::ogmios_utxos(&bytes).map_err(js_error)?)
}

/// Whether the budgets a transaction declares cover what the network
/// measured (`answer`, Ogmios's `evaluateTransaction` answer as JSON): JSON
/// `{ covers, reason }`, the reason when they don't.
#[wasm_bindgen(js_name = declaredCovers)]
pub fn declared_covers(tx_cbor: &str, answer: &str) -> Result<String, JsError> {
    let bytes = hex::decode(tx_cbor)
        .map_err(|e| JsError::new(&format!("the transaction isn't hex: {e}")))?;
    let answer: serde_json::Value = from_json(answer)?;
    let checked = seedelf_core::eval::declared_covers(&bytes, &answer).map_err(js_error)?;
    to_json(&match checked {
        Ok(()) => serde_json::json!({ "covers": true }),
        Err(reason) => serde_json::json!({ "covers": false, "reason": reason }),
    })
}

/// The wallet's boxes among the pool's rows, and how many other boxes a mix
/// may take (`lovejoin::OwnedRequest` → `lovejoin::OwnedResult`), in the
/// classic pool or the token pool `poolRef` names.
#[wasm_bindgen(js_name = lovejoinOwned)]
pub fn lovejoin_owned(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::owned_in(key.scalar(), from_json(request)?, named.pool_ref.as_ref())
            .map_err(js_error)?,
    )
}

/// A token pool found on chain, verified from the bundled templates
/// (`lovejoin::VerifyPoolRequest` → `lovejoin::PoolView`), or why it isn't
/// one the wallet reads.
#[wasm_bindgen(js_name = lovejoinVerifyPool)]
pub fn lovejoin_verify_pool(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::verify_pool(from_json(request)?).map_err(js_error)?)
}

/// The classic pool's `mix_logic` and its reward account, or those of the
/// token pool `poolRef` names (`lovejoin::MixLogicRequest` →
/// `lovejoin::MixLogicView`): what the worker reads the balance of before it
/// builds there (chunk 43).
#[wasm_bindgen(js_name = lovejoinMixLogic)]
pub fn lovejoin_mix_logic(request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(&lovejoin::mix_logic(from_json(request)?, named.pool_ref.as_ref()).map_err(js_error)?)
}

/// A candidate at Lovejoin's holder, its cheap offline checks alone
/// (`lovejoin::CandidateRequest` → `lovejoin::CandidateView`), or why it isn't one.
#[wasm_bindgen(js_name = lovejoinCandidate)]
pub fn lovejoin_candidate(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::candidate(from_json(request)?).map_err(js_error)?)
}

/// A candidate checked against its launch transaction: its seed among the
/// inputs, its scripts derived and matched (`lovejoin::LaunchCheckRequest`
/// → `lovejoin::LaunchCheck`), or why it isn't a genuine pool.
#[wasm_bindgen(js_name = lovejoinLaunchCheck)]
pub fn lovejoin_launch_check(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::launch_check(from_json(request)?).map_err(js_error)?)
}

/// Whether a pool can take a new mix under today's parameters
/// (`lovejoin::UsableRequest` → `lovejoin::UsableResult`).
#[wasm_bindgen(js_name = lovejoinUsable)]
pub fn lovejoin_usable(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::usable(from_json(request)?).map_err(js_error)?)
}

/// Starting a Lovejoin pool from the Seedelf balance, measured and
/// finished in the wallet, its pool checked from its own bytes
/// (`api::LaunchRequest` → `api::LaunchResult`), unsigned for
/// `signScriptSpend`.
#[wasm_bindgen(js_name = buildLovejoinLaunch)]
pub fn build_lovejoin_launch(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    to_json(&api::build_launch(key.scalar(), from_json(request)?).map_err(js_error)?)
}

/// Starting a Lovejoin pool paid by the public account, measured in the
/// wallet, its pool checked from its own bytes, and signed with the
/// account's keys (`api::AccountLaunchRequest` → `api::AccountLaunchResult`).
#[wasm_bindgen(js_name = buildLovejoinLaunchFromAccount)]
pub fn build_lovejoin_launch_from_account(
    account: &WasmCardanoAccount,
    request: &str,
) -> Result<String, JsError> {
    to_json(&api::build_launch_from_account(&account.inner, from_json(request)?).map_err(js_error)?)
}

/// What a box of a pool the wallet launches may hold under the live
/// parameters: the least, the suggested and the most
/// (`lovejoin::BoxValueRequest` → `lovejoin::BoxValueResult`).
#[wasm_bindgen(js_name = lovejoinBoxValue)]
pub fn lovejoin_box_value(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::box_value(from_json(request)?).map_err(js_error)?)
}

/// One of the wallet's boxes brought back with the public account paying
/// its fee, signed with the account's keys (`lovejoin::WithdrawPaidRequest`
/// → `lovejoin::WithdrawPaidResult`), from the classic pool or the token
/// pool `poolRef` names.
#[wasm_bindgen(js_name = buildLovejoinWithdrawPaid)]
pub fn build_lovejoin_withdraw_paid(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::withdraw_paid_in(
            &account.inner,
            key.scalar(),
            from_json(request)?,
            named.pool_ref.as_ref(),
        )
        .map_err(js_error)?,
    )
}

/// One of the wallet's boxes brought back with a UTxO of the private balance
/// paying its fee, measured in the wallet, unsigned for giveme.my and
/// `signScriptSpend`, with its one-time key's seed
/// (`lovejoin::WithdrawPrivateRequest` → `lovejoin::WithdrawPrivateResult`),
/// from the classic pool or the token pool `poolRef` names. None of the
/// UTxOs pays: it throws `lovejoin::NO_PRIVATE_PAYS`.
#[wasm_bindgen(js_name = buildLovejoinWithdrawPrivate)]
pub fn build_lovejoin_withdraw_private(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::withdraw_private_in(key.scalar(), from_json(request)?, named.pool_ref.as_ref())
            .map_err(js_error)?,
    )
}

/// One of the wallet's boxes into a fresh register, unsigned, for giveme.my
/// (`lovejoin::WithdrawRequest` → `lovejoin::WithdrawResult`), from the
/// classic pool or the token pool `poolRef` names.
#[wasm_bindgen(js_name = buildLovejoinWithdraw)]
pub fn build_lovejoin_withdraw(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::withdraw_in(key.scalar(), from_json(request)?, named.pool_ref.as_ref())
            .map_err(js_error)?,
    )
}

/// One of the wallet's boxes into a fresh register with the public account's
/// set-aside collateral (`ownCollateral`) in place of giveme.my's, signed with
/// its key: ready to submit (`lovejoin::WithdrawRequest` →
/// `lovejoin::WithdrawResult`, chunk 58), from the classic pool or the token
/// pool `poolRef` names.
#[wasm_bindgen(js_name = buildLovejoinWithdrawOwn)]
pub fn build_lovejoin_withdraw_own(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let named: lovejoin::PoolNamed = from_json(request)?;
    to_json(
        &lovejoin::withdraw_own_in(
            &account.inner,
            key.scalar(),
            from_json(request)?,
            named.pool_ref.as_ref(),
        )
        .map_err(js_error)?,
    )
}

/// A withdraw with giveme.my's checked signature, ready to submit
/// (`lovejoin::FinishRequest` → `lovejoin::FinishResult`).
#[wasm_bindgen(js_name = finishLovejoinWithdraw)]
pub fn finish_lovejoin_withdraw(request: &str) -> Result<String, JsError> {
    to_json(&lovejoin::finish_withdraw(from_json(request)?).map_err(js_error)?)
}

/// A transaction's request from a site connected to a session, read as the
/// public account's is but for governance: a session has no DRep, whatever the
/// request says. The one-time accounts' DRep key `3/0` is the same for every
/// session, so a certificate or vote it signed would tie every session that
/// signed one together; governance is the public account's alone (chunk 21;
/// chunk 51, t1e#1).
fn session_tx_request(request: &str) -> Result<cip30::TxRequest, JsError> {
    Ok(cip30::TxRequest {
        governance: false,
        ..from_json(request)?
    })
}

/// A request to sign data from a site connected to a session, read with
/// [`session_tx_request`]'s rule: never as the one-time accounts' DRep.
fn session_data_request(request: &str) -> Result<cip30::DataRequest, JsError> {
    Ok(cip30::DataRequest {
        governance: false,
        ..from_json(request)?
    })
}

/// What a transaction built for a session (a swap, a cancel) does to its
/// one-time account, as JSON, read the way the connector reads a dApp's
/// (`cip30::inspect_tx`); `keys` is the session's one path, `0/i`.
#[wasm_bindgen(js_name = inspectSessionTx)]
pub fn inspect_session_tx(
    accounts: &WasmOneTimeAccounts,
    request: &str,
) -> Result<String, JsError> {
    let request = session_tx_request(request)?;
    to_json(&cip30::inspect_tx(&accounts.inner, &request).map_err(js_error)?)
}

/// Signs a transaction built for a session with its one-time key: JSON
/// `{ witnessSet, summary }`, as `signDappTx`.
#[wasm_bindgen(js_name = signSessionTx)]
pub fn sign_session_tx(accounts: &WasmOneTimeAccounts, request: &str) -> Result<String, JsError> {
    let request = session_tx_request(request)?;
    to_json(&cip30::sign_tx(&accounts.inner, &request).map_err(js_error)?)
}

/// Which of a session's keys signs data for an address (a site connected to
/// the session, private CIP-30), as JSON, or `null` when it isn't the
/// session's; `keys` is its one path, `0/i`, and `stakeIndex` is `i`.
#[wasm_bindgen(js_name = sessionDataSigner)]
pub fn session_data_signer(
    accounts: &WasmOneTimeAccounts,
    request: &str,
) -> Result<String, JsError> {
    let request = session_data_request(request)?;
    to_json(&cip30::data_signer(&accounts.inner, &request).map_err(js_error)?)
}

/// Signs data (CIP-8) for a site connected to a session: JSON
/// `{ signature, key }`, as `signDappData`.
#[wasm_bindgen(js_name = signSessionData)]
pub fn sign_session_data(accounts: &WasmOneTimeAccounts, request: &str) -> Result<String, JsError> {
    let request = session_data_request(request)?;
    to_json(&cip30::sign_data(&accounts.inner, &request).map_err(js_error)?)
}

/// A transaction someone else built (a session's swap) with the wallet's
/// signatures (`witnessSet`, as `signSessionTx` gives them) added, ready to
/// submit. The body and the builder's witnesses are kept byte for byte.
#[wasm_bindgen(js_name = attachWitnesses)]
pub fn attach_witnesses(tx_cbor: &str, witness_set: &str) -> Result<String, JsError> {
    cip30::attach_witnesses(tx_cbor, witness_set).map_err(js_error)
}

// The phrase and entropy exports below take their arguments by value and
// build their results in JavaScript, so that WebAssembly's copies are wiped:
// wasm-bindgen frees a borrowed argument or a returned `String` or `Vec`
// as it is.

/// A new 24-word recovery phrase from the browser's secure random source.
#[wasm_bindgen(js_name = generatePhrase)]
pub fn generate_phrase() -> js_sys::JsString {
    js_sys::JsString::from(derivation::generate_phrase().as_str())
}

/// Checks a typed recovery phrase: 12, 15 or 24 BIP39 English words with a
/// valid checksum (case and extra whitespace ignored), the lengths Lace
/// accepts. Throws with a reason suitable for showing to the user.
#[wasm_bindgen(js_name = validatePhrase)]
pub fn validate_phrase(phrase: String) -> Result<(), JsError> {
    let phrase = Zeroizing::new(phrase);
    derivation::parse_phrase(&phrase)
        .map(|_| ())
        .map_err(js_error)
}

/// The BIP39 entropy of a recovery phrase (16, 20 or 32 bytes for 12, 15
/// or 24 words), checked and normalized like `validatePhrase`. The vault
/// stores this rather than the words.
#[wasm_bindgen(js_name = phraseToEntropy)]
pub fn phrase_to_entropy(phrase: String) -> Result<js_sys::Uint8Array, JsError> {
    let phrase = Zeroizing::new(phrase);
    derivation::phrase_to_entropy(&phrase)
        .map(|entropy| js_sys::Uint8Array::from(entropy.as_slice()))
        .map_err(js_error)
}

/// The recovery phrase for 16, 20 or 32 bytes of BIP39 entropy.
#[wasm_bindgen(js_name = entropyToPhrase)]
pub fn entropy_to_phrase(entropy: Vec<u8>) -> Result<js_sys::JsString, JsError> {
    let entropy = Zeroizing::new(entropy);
    derivation::entropy_to_phrase(&entropy)
        .map(|phrase| js_sys::JsString::from(phrase.as_str()))
        .map_err(js_error)
}

/// The 2048-word BIP39 English list, for autocomplete while typing a phrase.
#[wasm_bindgen(js_name = bip39Wordlist)]
pub fn bip39_wordlist() -> Vec<String> {
    derivation::wordlist()
        .iter()
        .map(|w| w.to_string())
        .collect()
}

/// Builds and signs a move-in from the Cardano account into the wallet
/// contract. `request` is JSON (see `api::MoveInRequest`); the result is JSON
/// (`api::MoveInResult`) holding the signed transaction and what it does.
/// The payment keys and the Seedelf key never leave WebAssembly.
#[wasm_bindgen(js_name = buildMoveIn)]
pub fn build_move_in(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let request: api::MoveInRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad move-in request: {e}")))?;
    let result = api::move_in(&account.inner, key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Builds and signs a payment from the Cardano account to an address or a
/// seedelf. `request` is JSON (see `api::SendRequest`); the result is JSON
/// (`api::SendResult`) holding the signed transaction and what it does. The
/// payment keys never leave WebAssembly.
#[wasm_bindgen(js_name = buildAccountSend)]
pub fn build_account_send(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: api::SendRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad send request: {e}")))?;
    let result = api::account_send(&account.inner, request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Builds and signs a staking transaction from the Cardano account: delegate
/// to a pool, delegate the vote, withdraw the rewards, or stop staking.
/// `request` is JSON (see `api::StakingRequest`); the result is JSON
/// (`api::StakingResult`). The payment keys and the stake key never leave
/// WebAssembly.
#[wasm_bindgen(js_name = buildStaking)]
pub fn build_staking(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: api::StakingRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad staking request: {e}")))?;
    let result = api::stake(&account.inner, request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// A DRep's profile as CIP-119 metadata: `request` is JSON
/// (`api::ProfileRequest`), the result JSON (`api::ProfileFile`), the file to
/// publish exactly as it is and its blake2b-256 hash. Throws the reason to
/// show the user.
#[wasm_bindgen(js_name = drepProfile)]
pub fn drep_profile(request: &str) -> Result<String, JsError> {
    let request: api::ProfileRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad profile request: {e}")))?;
    let file = api::drep_profile(request).map_err(js_error)?;
    serde_json::to_string(&file).map_err(|e| JsError::new(&e.to_string()))
}

/// A stake pool's ID as `pool1…`, from bech32 or hex. Throws the reason to
/// show the user.
#[wasm_bindgen(js_name = poolId)]
pub fn pool_id(id: &str) -> Result<String, JsError> {
    api::pool_id(id).map_err(js_error)
}

/// A vote delegation as Koios names it: a DRep's ID in CIP-129 form (from
/// CIP-129 or CIP-105), `drep_always_abstain` or `drep_always_no_confidence`.
/// Throws the reason to show the user.
#[wasm_bindgen(js_name = drepId)]
pub fn drep_id(id: &str) -> Result<String, JsError> {
    api::drep_id(id).map_err(js_error)
}

/// The slot `unixMs` (milliseconds since 1970, as `Date.now()` gives) falls
/// in on `network`: what a move-in's, a send's, a staking transaction's or an
/// account-paid mint's `invalidHereafter` is counted in.
#[wasm_bindgen(js_name = slotAt)]
pub fn slot_at(network: Network, unix_ms: f64) -> Result<f64, JsError> {
    api::slot_at(network.flag(), unix_ms)
        .map(|slot| slot as f64)
        .map_err(js_error)
}

/// Creating a seedelf from the Seedelf balance: picks the Seedelf UTxOs that
/// pay, proves them under a new one-time key, measures the scripts in the
/// wallet and finishes the transaction; no draft leaves it. `request` is JSON
/// (`api::MintRequest`); the result is JSON (`api::MintResult`): the unsigned
/// transaction with its real budgets and fee, and the seed `signScriptSpend`
/// re-derives the one-time key from.
#[wasm_bindgen(js_name = buildMint)]
pub fn build_mint(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::MintRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad mint request: {e}")))?;
    let result = api::build_mint(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Paying seedelfs: checks each recipient's seedelf UTxO, picks the Seedelf
/// UTxOs that pay, proves them under a new one-time key, and measures and
/// finishes the transaction in the wallet. `request` is JSON
/// (`api::TransferRequest`); the result is JSON (`api::TransferResult`).
#[wasm_bindgen(js_name = buildTransfer)]
pub fn build_transfer(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::TransferRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad transfer request: {e}")))?;
    let result = api::build_transfer(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Paying seedelfs as [`build_transfer`] does, in as many transactions as the UTxOs it spends need
/// (`api::build_transfer_parts`): one when one does. Returns JSON, `{ parts: [api::TransferResult] }`.
#[wasm_bindgen(js_name = buildTransferParts)]
pub fn build_transfer_parts(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::TransferRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad transfer request: {e}")))?;
    let parts = api::build_transfer_parts(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&serde_json::json!({ "parts": parts }))
        .map_err(|e| JsError::new(&e.to_string()))
}

/// Creating a seedelf paid by the Cardano account, step 1 (`build::account_mint`).
/// `request` is JSON (`api::AccountMintRequest`): the account's UTxOs, each
/// with its `role/index`, and the label. Returns JSON (`api::AccountMintDraft`):
/// the draft for Ogmios, and the inputs and collateral it picked.
#[wasm_bindgen(js_name = draftAccountMint)]
pub fn draft_account_mint(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let request: api::AccountMintRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad mint request: {e}")))?;
    let result =
        api::draft_account_mint(&account.inner, key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Step 2: the draft's request plus Ogmios's `evaluation`. Returns JSON
/// (`api::AccountMintResult`): the transaction signed with the account's
/// keys, ready to submit, and what it does. The keys never leave WebAssembly.
#[wasm_bindgen(js_name = finishAccountMint)]
pub fn finish_account_mint(
    account: &WasmCardanoAccount,
    key: &SeedelfKey,
    request: &str,
) -> Result<String, JsError> {
    let request: api::AccountMintRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad mint request: {e}")))?;
    let result =
        api::finish_account_mint(&account.inner, key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// A withdrawal: checks the addresses, picks the Seedelf UTxOs (or up to 20
/// for Max), proves them under a new one-time key, and measures and finishes
/// the transaction in the wallet. `request` is JSON (`api::WithdrawRequest`);
/// the result is JSON (`api::WithdrawResult`).
#[wasm_bindgen(js_name = buildWithdraw)]
pub fn build_withdraw(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::WithdrawRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad withdrawal request: {e}")))?;
    let result = api::build_withdraw(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// A withdrawal as [`build_withdraw`] builds it, in as many transactions as the UTxOs it spends need
/// (`api::build_withdraw_parts`): one when one does. Returns JSON, `{ parts: [api::WithdrawResult] }`.
#[wasm_bindgen(js_name = buildWithdrawParts)]
pub fn build_withdraw_parts(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::WithdrawRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad withdrawal request: {e}")))?;
    let parts = api::build_withdraw_parts(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&serde_json::json!({ "parts": parts }))
        .map_err(|e| JsError::new(&e.to_string()))
}

/// Checks a withdrawal's or a send's destination: an address on `network`
/// that a payment can go to, a script's included (`api::payable_address`).
/// Throws the reason to show the user.
#[wasm_bindgen(js_name = checkPayableAddress)]
pub fn check_payable_address(address: &str, network: Network) -> Result<(), JsError> {
    api::payable_address(network.flag(), address)
        .map(|_| ())
        .map_err(js_error)
}

/// Removing a seedelf: checks the UTxO is this wallet's and holds one
/// seedelf, proves it, and measures and finishes the burn in the wallet.
/// `request` is JSON (`api::RemoveRequest`); the result is JSON
/// (`api::RemoveResult`).
#[wasm_bindgen(js_name = buildRemove)]
pub fn build_remove(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::RemoveRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad removal request: {e}")))?;
    let result = api::build_remove(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Signs a finished Seedelf spend at Send (`api::SignRequest` as JSON):
/// checks giveme.my's collateral signature against its public key, then adds
/// it and the one-time key's. Returns JSON (`api::SignResult`).
#[wasm_bindgen(js_name = signScriptSpend)]
pub fn sign_script_spend(key: &SeedelfKey, request: &str) -> Result<String, JsError> {
    let request: api::SignRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad signing request: {e}")))?;
    let result = api::sign_script_spend(key.scalar(), request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Signs a finished Seedelf spend at Send whose collateral is the public
/// account's set-aside UTxO (chunk 58, `api::SignOwnRequest` as JSON): the
/// one-time key and the account's key at that UTxO's path sign, and giveme.my
/// is asked nothing. Returns JSON (`api::SignResult`).
#[wasm_bindgen(js_name = signScriptSpendOwn)]
pub fn sign_script_spend_own(
    key: &SeedelfKey,
    account: &WasmCardanoAccount,
    request: &str,
) -> Result<String, JsError> {
    let request: api::SignOwnRequest = serde_json::from_str(request)
        .map_err(|e| JsError::new(&format!("bad signing request: {e}")))?;
    let result =
        api::sign_script_spend_own(key.scalar(), &account.inner, request).map_err(js_error)?;
    serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))
}

/// Re-randomizes `register` for a new output: `(g^d, u^d)` with a fresh,
/// discarded `d`. Fails on points outside the prime-order subgroup.
#[wasm_bindgen]
pub fn rerandomize(register: &WasmRegister) -> Result<WasmRegister, JsError> {
    api::rerandomize(&register.into())
        .map(WasmRegister::from)
        .map_err(js_error)
}

/// Whether both points are on the curve and torsion-free. A register that
/// fails this locks funds forever if written to chain.
#[wasm_bindgen(js_name = isValidRegister)]
pub fn is_valid_register(register: &WasmRegister) -> Result<bool, JsError> {
    register::Register::from(register)
        .is_valid()
        .map_err(js_error)
}

/// The register as inline-datum bytes (PlutusData CBOR).
#[wasm_bindgen(js_name = registerToDatum)]
pub fn register_to_datum(register: &WasmRegister) -> Result<Vec<u8>, JsError> {
    register::Register::from(register)
        .to_vec()
        .map_err(js_error)
}

/// Checks a Schnorr proof off-chain, mirroring the wallet validator.
#[wasm_bindgen(js_name = verifyProof)]
pub fn verify_proof(
    register: &WasmRegister,
    z: &str,
    g_r: &str,
    vkh: &str,
) -> Result<bool, JsError> {
    api::verify_proof(&register.into(), z, g_r, vkh).map_err(js_error)
}

// ---------------------------------------------------------------------------
// The dApp connector (CIP-30), for the public account: see [`cip30`].
// ---------------------------------------------------------------------------

fn from_json<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, JsError> {
    serde_json::from_str(json).map_err(|e| JsError::new(&format!("bad request: {e}")))
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(|e| JsError::new(&e.to_string()))
}

/// UTxOs (Koios rows, JSON) as CIP-30's `TransactionUnspentOutput`s, hex,
/// each with its reference script; one whose script can't be written is left
/// out (`cip30::utxos_cbor`; chunk 51, w2#4).
#[wasm_bindgen(js_name = cip30Utxos)]
pub fn cip30_utxos(rows: &str) -> Result<Vec<String>, JsError> {
    let rows: Vec<cip30::KoiosRow> = from_json(rows)?;
    Ok(cip30::utxos_cbor(&rows)
        .map_err(js_error)?
        .iter()
        .map(hex::encode)
        .collect())
}

/// A balance (lovelace, and tokens as JSON `[{ policyId, assetName, quantity }]`) as CIP-30's `Value`, hex.
#[wasm_bindgen(js_name = cip30Value)]
pub fn cip30_value(lovelace: &str, tokens: &str) -> Result<String, JsError> {
    let tokens: Vec<cip30::Token> = from_json(tokens)?;
    cip30::value_cbor(lovelace, &tokens)
        .map(hex::encode)
        .map_err(js_error)
}

/// A bech32 address as CIP-30 hands it over: its bytes, hex.
#[wasm_bindgen(js_name = cip30Address)]
pub fn cip30_address(bech32: &str) -> Result<String, JsError> {
    cip30::address_hex(bech32).map_err(js_error)
}

/// A CIP-30 `Value` a dApp asks for, as JSON `{ lovelace, tokens }`.
#[wasm_bindgen(js_name = cip30ReadValue)]
pub fn cip30_read_value(value: &str) -> Result<String, JsError> {
    let (lovelace, tokens) = cip30::read_value(value).map_err(js_error)?;
    to_json(&serde_json::json!({ "lovelace": lovelace.to_string(), "tokens": tokens }))
}

/// What a dApp's transaction does to the public account, as JSON, for the
/// signing prompt. Throws the reason for one the wallet won't sign.
#[wasm_bindgen(js_name = inspectDappTx)]
pub fn inspect_dapp_tx(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: cip30::TxRequest = from_json(request)?;
    to_json(&cip30::inspect_tx(&account.inner, &request).map_err(js_error)?)
}

/// Signs a dApp's transaction with the public account's keys it needs:
/// JSON `{ witnessSet, summary }`, the witness set in hex.
#[wasm_bindgen(js_name = signDappTx)]
pub fn sign_dapp_tx(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: cip30::TxRequest = from_json(request)?;
    to_json(&cip30::sign_tx(&account.inner, &request).map_err(js_error)?)
}

/// Which of the public account's keys signs data for an address, as JSON,
/// or `null` when the address isn't the account's.
#[wasm_bindgen(js_name = dataSigner)]
pub fn data_signer(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: cip30::DataRequest = from_json(request)?;
    to_json(&cip30::data_signer(&account.inner, &request).map_err(js_error)?)
}

/// Signs data for a dApp (CIP-8): JSON `{ signature, key }`, both hex.
#[wasm_bindgen(js_name = signDappData)]
pub fn sign_dapp_data(account: &WasmCardanoAccount, request: &str) -> Result<String, JsError> {
    let request: cip30::DataRequest = from_json(request)?;
    to_json(&cip30::sign_data(&account.inner, &request).map_err(js_error)?)
}

// ---------------------------------------------------------------------------
// The transaction itself, decoded: see [`decode`].
// ---------------------------------------------------------------------------

/// Everything in a transaction's bytes, as JSON, for the transaction view:
/// inputs, outputs, datums, scripts, certificates, votes, redeemers and
/// metadata. CBOR in, structure out — it reads no account and asks nothing of
/// the network, so opening it leaks nothing. `network` only names Seedelf
/// Wallet's own contract; every address is read from its own bytes.
#[wasm_bindgen(js_name = decodeTx)]
pub fn decode_tx(network: Network, tx_cbor: &str) -> Result<String, JsError> {
    let name = if network.flag() { "preprod" } else { "mainnet" };
    to_json(&decode::decode_tx(name, tx_cbor).map_err(js_error)?)
}

// ---------------------------------------------------------------------------
// Seedelf Messaging (chunk 54's 54d): see [`messaging`]. JSON in and out,
// every byte string hex; a refusal is `{ "refused": "<code>" }`, with the
// record's `version` for `unsupported_state_version`, a requests' record that
// doesn't read included, and only a request that doesn't read throws. The
// scan answers a string of digits, not JSON. An answer holding a
// conversation's record or a message's text is built in a buffer WebAssembly
// wipes once JavaScript has its string, and so is each such request.
// ---------------------------------------------------------------------------

/// Counts what `serde_json` writes, so the answer's buffer is made its exact
/// size: a buffer that grows leaves its old copy behind, unwiped.
struct Measure(usize);

impl std::io::Write for Measure {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0 += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// `value` as JSON, from a buffer wiped once JavaScript holds the string.
fn to_secret_json<T: serde::Serialize>(value: &T) -> Result<js_sys::JsString, JsError> {
    let fail = |e: serde_json::Error| JsError::new(&e.to_string());
    let mut size = Measure(0);
    serde_json::to_writer(&mut size, value).map_err(fail)?;
    let mut out = Zeroizing::new(Vec::with_capacity(size.0));
    serde_json::to_writer(&mut *out, value).map_err(fail)?;
    let text = std::str::from_utf8(&out).map_err(|e| JsError::new(&e.to_string()))?;
    Ok(js_sys::JsString::from(text))
}

/// Which envelopes of one batch are addressed to the key: `envelopes` is a
/// JSON array of hex envelopes, the answer a string of one digit an
/// envelope, in order, `1` where it's the key's: as long as the batch
/// whatever matched, and not JSON (`messaging::scan`).
#[wasm_bindgen(js_name = messagingScan)]
pub fn messaging_scan(key: &MessagingKey, envelopes: &str) -> Result<String, JsError> {
    let envelopes: Vec<String> = from_json(envelopes)?;
    messaging::scan(key.scalar(), &envelopes).map_err(js_error)
}

/// Opens an envelope, hex, and says which conversation it's for, and
/// nothing secret (`messaging::open`).
#[wasm_bindgen(js_name = messagingOpen)]
pub fn messaging_open(key: &MessagingKey, envelope: &str) -> Result<String, JsError> {
    to_json(&messaging::open(key.scalar(), envelope).map_err(js_error)?)
}

/// Takes an envelope under protocol.md §5 and §6's rules, with the records
/// it needs (`messaging::ReceiveRequest` → `messaging::ReceiveResult`).
#[wasm_bindgen(js_name = messagingReceive)]
pub fn messaging_receive(key: &MessagingKey, request: String) -> Result<js_sys::JsString, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::ReceiveRequest = from_json(&request)?;
    key.for_network(&request.network)?;
    to_secret_json(&messaging::receive(key.scalar(), request).map_err(js_error)?)
}

/// Starts a conversation with a Seedelf's owner, before its stamp
/// (`messaging::StartRequest` → `messaging::Started`).
#[wasm_bindgen(js_name = messagingStart)]
pub fn messaging_start(key: &MessagingKey, request: &str) -> Result<js_sys::JsString, JsError> {
    let request: messaging::StartRequest = from_json(request)?;
    key.for_network(&request.network)?;
    to_secret_json(&messaging::start(key.scalar(), request).map_err(js_error)?)
}

/// Starts a conversation continuing an old one, with its identities
/// (`messaging::ContinueRequest` → `messaging::Started`).
#[wasm_bindgen(js_name = messagingStartContinuing)]
pub fn messaging_start_continuing(
    key: &MessagingKey,
    request: String,
) -> Result<js_sys::JsString, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::ContinueRequest = from_json(&request)?;
    to_secret_json(&messaging::start_continuing(key.scalar(), request).map_err(js_error)?)
}

/// Sets a conversation's first-contact stamp
/// (`messaging::SetStampRequest` → `messaging::Stamped`).
#[wasm_bindgen(js_name = messagingSetStamp)]
pub fn messaging_set_stamp(request: String) -> Result<js_sys::JsString, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::SetStampRequest = from_json(&request)?;
    to_secret_json(&messaging::set_stamp(request).map_err(js_error)?)
}

/// The next message of a conversation, in its envelope
/// (`messaging::SendRequest` → `messaging::Sent`).
#[wasm_bindgen(js_name = messagingSend)]
pub fn messaging_send(request: String) -> Result<js_sys::JsString, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::SendRequest = from_json(&request)?;
    to_secret_json(&messaging::send(request).map_err(js_error)?)
}

/// Replies to a request: its conversation, built from what arrived
/// (`messaging::RequestOf` → `messaging::Accepted`).
#[wasm_bindgen(js_name = messagingAccept)]
pub fn messaging_accept(key: &MessagingKey, request: &str) -> Result<js_sys::JsString, JsError> {
    let request: messaging::RequestOf = from_json(request)?;
    to_secret_json(&messaging::accept(key.scalar(), request).map_err(js_error)?)
}

/// A request's texts, decrypted in memory to show them
/// (`messaging::RequestOf` → `messaging::RequestTexts`).
#[wasm_bindgen(js_name = messagingReadRequest)]
pub fn messaging_read_request(
    key: &MessagingKey,
    request: &str,
) -> Result<js_sys::JsString, JsError> {
    let request: messaging::RequestOf = from_json(request)?;
    to_secret_json(&messaging::read_request(key.scalar(), request).map_err(js_error)?)
}

/// Deletes a conversation or a request, keeping a tombstone
/// (`messaging::DeleteRequest` → `messaging::Deleted`).
#[wasm_bindgen(js_name = messagingDelete)]
pub fn messaging_delete(request: String) -> Result<String, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::DeleteRequest = from_json(&request)?;
    to_json(&messaging::delete(request).map_err(js_error)?)
}

/// Deletes skipped keys and tombstones past their 48 hours
/// (`messaging::ExpireRequest` → `messaging::Expired`).
#[wasm_bindgen(js_name = messagingExpire)]
pub fn messaging_expire(request: String) -> Result<js_sys::JsString, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::ExpireRequest = from_json(&request)?;
    to_secret_json(&messaging::expire(request).map_err(js_error)?)
}

/// A conversation's record, hex, read without its secrets
/// (`messaging::ConversationInfo`).
#[wasm_bindgen(js_name = messagingConversationInfo)]
pub fn messaging_conversation_info(record: String) -> Result<String, JsError> {
    let record = messaging::Secret::from(record);
    to_json(&messaging::conversation_info(&record).map_err(js_error)?)
}

/// Shows a conversation's other side which Seedelf the key holds: only its
/// initiator, once answered (`messaging::RevealRequest` →
/// `messaging::Revealed`). The reveal is then sent with `messagingSend`.
#[wasm_bindgen(js_name = messagingReveal)]
pub fn messaging_reveal(key: &MessagingKey, request: String) -> Result<String, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::RevealRequest = from_json(&request)?;
    key.for_network(&request.network)?;
    to_json(&messaging::reveal(key.scalar(), request).map_err(js_error)?)
}

/// Checks a reveal the other side sent: it parses and its proof verifies,
/// at the conversation's responder (`messaging::CheckRevealRequest` →
/// `messaging::RevealChecked`). The chain's register is the wallet's to check.
#[wasm_bindgen(js_name = messagingCheckReveal)]
pub fn messaging_check_reveal(request: String) -> Result<String, JsError> {
    let request = Zeroizing::new(request);
    let request: messaging::CheckRevealRequest = from_json(&request)?;
    to_json(&messaging::check_reveal(request).map_err(js_error)?)
}

/// Makes the certificate of one of the wallet's own Seedelfs (protocol.md
/// §21.4): the only call in Messages that takes the Seedelf key, beside the
/// messaging key (`messaging::CertificateRequest` → `messaging::Certified`).
#[wasm_bindgen(js_name = messagingCertificate)]
pub fn messaging_certificate(
    spend: &SeedelfKey,
    messaging: &MessagingKey,
    request: &str,
) -> Result<String, JsError> {
    let request: messaging::CertificateRequest = from_json(request)?;
    messaging.for_network(&request.network)?;
    to_json(&messaging::certificate(spend.scalar(), messaging.scalar(), request).map_err(js_error)?)
}

/// The wallet's own messaging value m_S for one of its Seedelfs, from the
/// messaging key alone (`messaging::ValueRequest` → `messaging::Value`): how
/// the switch tells its own certificate from one naming another key.
#[wasm_bindgen(js_name = messagingValue)]
pub fn messaging_value(key: &MessagingKey, request: &str) -> Result<String, JsError> {
    let request: messaging::ValueRequest = from_json(request)?;
    key.for_network(&request.network)?;
    to_json(&messaging::value(key.scalar(), request).map_err(js_error)?)
}

/// Withdraws one of the wallet's own certificates from the relay's list,
/// with the messaging key alone (`messaging::WithdrawalRequest` →
/// `messaging::Withdrawn`, protocol.md §21.7): the bytes to post and the
/// digest their stamp is solved over.
#[wasm_bindgen(js_name = messagingWithdrawal)]
pub fn messaging_withdrawal(key: &MessagingKey, request: &str) -> Result<String, JsError> {
    let request: messaging::WithdrawalRequest = from_json(request)?;
    key.for_network(&request.network)?;
    to_json(&messaging::withdrawal(key.scalar(), request).map_err(js_error)?)
}

/// Checks a certificate from the relay's list, with no key
/// (`messaging::CheckCertificateRequest` → `messaging::CertificateChecked`).
#[wasm_bindgen(js_name = messagingCheckCertificate)]
pub fn messaging_check_certificate(request: &str) -> Result<String, JsError> {
    let request: messaging::CheckCertificateRequest = from_json(request)?;
    to_json(&messaging::check_certificate(request).map_err(js_error)?)
}

/// Checks a withdrawal against the certificate it names, with no key, as
/// the relay does (`messaging::CheckWithdrawalRequest` →
/// `messaging::WithdrawalChecked`): for the relays the wallet's tests run.
#[wasm_bindgen(js_name = messagingCheckWithdrawal)]
pub fn messaging_check_withdrawal(request: &str) -> Result<String, JsError> {
    let request: messaging::CheckWithdrawalRequest = from_json(request)?;
    to_json(&messaging::check_withdrawal(request).map_err(js_error)?)
}

/// The requests' record, hex, read without their texts
/// (`messaging::RequestInfo`, oldest first).
#[wasm_bindgen(js_name = messagingRequestsInfo)]
pub fn messaging_requests_info(record: &str) -> Result<String, JsError> {
    to_json(&messaging::requests_info(record).map_err(js_error)?)
}

/// One slice of a stamp's search, the first-contact stamp's or a post's
/// (`messaging::FindStampRequest` → `messaging::Found`).
#[wasm_bindgen(js_name = messagingFindStamp)]
pub fn messaging_find_stamp(request: &str) -> Result<String, JsError> {
    to_json(&messaging::find_stamp(from_json(request)?).map_err(js_error)?)
}

/// A certificate's listing digest under `pool`, hex: what its post's stamp
/// is solved over, and what a removal in the list names it by
/// (`messaging::listing_digest`, protocol.md §21.7).
#[wasm_bindgen(js_name = messagingListingDigest)]
pub fn messaging_listing_digest(pool: &str, certificate: &str) -> Result<String, JsError> {
    messaging::listing_digest(pool, certificate).map_err(js_error)
}

/// What a post's stamp is over: the envelope, hex, in `pool`.
#[wasm_bindgen(js_name = messagingRelayDigest)]
pub fn messaging_relay_digest(pool: &str, envelope: &str) -> Result<String, JsError> {
    messaging::relay_digest(pool, envelope).map_err(js_error)
}

/// The bytes to post to the relay (`messaging::PostRequest`).
#[wasm_bindgen(js_name = messagingPostBody)]
pub fn messaging_post_body(request: &str) -> Result<Vec<u8>, JsError> {
    messaging::post_body(from_json(request)?).map_err(js_error)
}

/// The numbers the worker works by (`messaging::Constants`).
#[wasm_bindgen(js_name = messagingConstants)]
pub fn messaging_constants() -> Result<String, JsError> {
    to_json(&messaging::constants())
}
