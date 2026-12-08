//! Lovejoin, the mixer (<https://github.com/logical-mechanism/Lovejoin>): its
//! pools, their boxes, and the three transactions the wallet makes with them.
//!
//! A pool ([`Protocol`]) is one launch of Lovejoin's scripts: its boxes hold
//! exactly its box value ([`BoxValue`]) and mix only with each other. The
//! classic pool, live on preprod and mainnet, holds 10 ₳ a box and is bundled
//! whole ([`Protocol::of`]). A token pool, on the generalized scripts of
//! Lovejoin's PR #163, holds `box_lovelace` and `Q` of one token a box; it's
//! found on chain and trusted only once its scripts are derived from its seed
//! ([`verify_pool`]). One prover serves both: only the value's bytes differ.
//!
//! - **Deposit:** a key account locks boxes at `mix_box`, each with an
//!   inline datum `{a, b}`. Nothing validates a deposit, so a token pool's
//!   reads the pool's reference UTxO: the ledger then takes it only into a
//!   pool that's on chain (1.6.0's release review, 317-wallet#0). The
//!   classic pool's reads nothing, as 1.5.0's did. The wallet's boxes are
//!   a Seedelf register's shape (`b = [x]·a`), owned by the Seedelf key, in
//!   every pool: one scalar across pools leaves boxes unlinkable under DDH,
//!   as it does across one pool's boxes.
//! - **Mix:** N boxes in, N re-randomized boxes out, in a random order, at
//!   outputs 0..N−1, with one sigma-OR proof per box in `mix_logic`'s
//!   withdraw-zero redeemer. A key account pays the fee and puts up the
//!   collateral: no fee shard, so the on-chain floor is N ≥ 2. The proofs bind
//!   only the box outputs, so the change is priced after the proofs are made.
//! - **Withdraw:** boxes into one fresh Seedelf register, paid from the boxes,
//!   with giveme.my's collateral and no key of ours on it. One Schnorr proof
//!   per box binds every output and input, so the fee is settled by building,
//!   proving and measuring until it stops moving.
//! - **The reward balance:** a mix and a withdraw run `mix_logic` by
//!   withdrawing from its reward account, and the ledger takes only the
//!   account's whole balance. That's 0 unless someone put money there
//!   ([`Rewards`]), and then the first transaction to take it keeps it: the
//!   wallet's take it into the user's own output (chunk 43).
//!
//! A [`chain`] is a deposit and each of its boxes fanned out; [`again`] fans
//! out boxes of ours already in the pool, with no deposit.
//!
//! Every transaction here is measured in the wallet ([`crate::eval`]) against
//! the deployed scripts, bundled with their reference UTxOs
//! ([`crate::references`]), so a chain of them can be built before any is on
//! chain.

use crate::address::{collateral_address, wallet_contract};
use crate::assets::{Asset, Assets};
use crate::build::{
    Budget, Budgets, DRAFT_BUDGET, MAX_TX_BUDGET, NotEnough, check_fee, collateral_output, even,
    fake_signer, linear_fee, reference_script_fee, settle_fee,
};
use crate::cbor;
use crate::constants::{COLLATERAL_HASH, VARIANT, get_config};
use crate::eval::{self, Resolved};
use crate::references;
use crate::transaction::{collateral_input, computation_fee};
use crate::withdraw_zero::WithdrawZero;
use anyhow::{Context, Result, anyhow, bail};
use blstrs::{G1Projective, Scalar};
use ff::Field;
use group::Group;
use hex_literal::hex;
use pallas_addresses::{
    Address, Network, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
};
use pallas_codec::minicbor;
use pallas_crypto::hash::Hash;
use pallas_primitives::conway::{
    ExUnits, PlutusData, ScriptRef, TransactionInput, TransactionOutput,
};
use pallas_primitives::{Fragment, MaybeIndefArray};
use pallas_traverse::{Era, MultiEraOutput, MultiEraTx};
use pallas_txbuilder::{
    BuildConway, BuiltTransaction, Input, Output, ScriptKind, StagingTransaction,
};
use rand_core::{OsRng, RngCore};
use seedelf_crypto::lovejoin as crypto;
use seedelf_crypto::register::Register;
use seedelf_koios::koios::{ProtocolParameters, UtxoResponse};
use std::collections::BTreeMap;
use uplc::tx::to_plutus_data::ToPlutusData;

mod box_value;
mod launch;
mod pool;
pub mod templates;
mod value;

pub use box_value::{
    BOX_MARGIN, BOX_STEP, MAX_TOKEN_BOX_LOVELACE, Probe, WayBack, box_minimum, least_box_lovelace,
    suggested_box_lovelace, way_back,
};
pub use launch::{
    AccountLaunch, FinalAccountLaunch, Launch, Locked, Terms, launch, launch_apart,
    launch_from_account, launched_pool,
};

pub use pool::{
    CLASSIC_LOVELACE, MAX_TOKEN_QUANTITY, ReferenceDatum, Rejected, Unusable, Usable, candidate,
    comes_back, find_seed, holder_address, policy_of, usable, verify_pool,
};
pub use value::{BoxToken, BoxValue};

/// The unit datum, `Constr 0 []`: `mix_box`'s spend redeemer (it reads none).
const UNIT: [u8; 3] = hex!("d87980");

/// How often this thread has derived a pool's scripts ([`templates::derive`])
/// and measured a box's way back ([`usable`], [`comes_back`]): what a test of
/// a launch counts (1.6.0's release review, 314-core#0).
#[cfg(test)]
pub(crate) mod counted {
    use std::cell::Cell;
    use std::thread::LocalKey;

    thread_local! {
        pub(crate) static DERIVES: Cell<usize> = const { Cell::new(0) };
        pub(crate) static MEASURES: Cell<usize> = const { Cell::new(0) };
    }

    pub(crate) fn count(counter: &'static LocalKey<Cell<usize>>) {
        counter.with(|c| c.set(c.get() + 1));
    }
}

/// Which of Lovejoin's scripts a pool runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Version {
    /// The classic ADA pool's, with its five-field reference datum: live on
    /// mainnet since 2026-09-26, and on preprod.
    Classic,
    /// The generalized scripts of Lovejoin's PR #163 ([`templates::Set::V1`]),
    /// with an eight-field datum: every token pool's before v2.
    TokenV1,
    /// The generalized scripts with xor32's fix ([`templates::Set::V2`]), the
    /// same eight-field datum: every pool the wallet launches, ADA or token.
    V2,
}

impl Version {
    /// A pool on a retired version takes no new boxes: the wallet only
    /// brings its boxes back (chunk 44). Every version but [`Version::V2`].
    pub fn retired(self) -> bool {
        !matches!(self, Version::V2)
    }
}

/// A pool: one launch of Lovejoin's scripts on a network, with what
/// evaluating against it needs. (Its name is older than token pools.)
#[derive(Debug, Clone)]
pub struct Protocol {
    pub network_flag: bool,
    /// Every box holds exactly this much ADA (`box_lovelace`; the classic
    /// pool's `denom_lovelace`), and [`Self::token`] besides.
    pub denom: u64,
    pub mix_box_hash: [u8; 28],
    pub mix_logic_hash: [u8; 28],
    /// The pool's reference UTxO first, then its scripts' reference UTxOs
    /// where they're read by reference.
    pub references: Vec<Resolved>,
    /// The reference scripts' size, for the reference-script fee, read from
    /// `references`.
    pub script_bytes: u64,
    pub version: Version,
    /// The pool's id: the policy of its `lovejoin` NFT, P.
    pub id: [u8; 28],
    /// What every box holds besides [`Self::denom`]: a token pool's token.
    pub token: Option<BoxToken>,
    /// The most a fee shard pays a mix (`max_fee_per_mix_lovelace`). The
    /// wallet pays its own fees and never draws on a shard.
    pub max_fee: u64,
    /// `fee_contract`'s hash, F, which the wallet never uses.
    pub fee_hash: [u8; 28],
    /// Scripts every transaction carries in its witnesses, because no
    /// reference to them is trusted (none at the holder): `mix_box`,
    /// `mix_logic`, or both. Empty for the classic pool.
    pub inline_scripts: Vec<Vec<u8>>,
    /// The UTxO the launch spent, when known: what proves the pool genuine.
    pub seed: Option<([u8; 32], u64)>,
}

impl Protocol {
    /// Lovejoin on preprod (`true`, as everywhere in the workspace) or on
    /// mainnet (`false`, live since 2026-09-26). Mainnet's scripts are
    /// preprod's logic recompiled, so their hashes and sizes differ.
    ///
    /// The reference scripts' size, which prices every mix and withdraw, is
    /// read from the bundled reference outputs, never typed in: mainnet's
    /// `mix_logic` is 3,161 bytes to preprod's 3,156, and preprod's number
    /// would have priced every mainnet mix 75 lovelace under the ledger's
    /// minimum.
    pub fn of(network_flag: bool) -> Result<Self> {
        let resolved = |tx_hash: [u8; 32], output: &str| -> Result<Resolved> {
            Ok(Resolved {
                tx_hash,
                index: 0,
                output: hex::decode(output)?,
            })
        };
        // Lovejoin's artifacts/<network>/addresses.json: each pool's NFT
        // policy, its fee shards' script, and its five-field datum's fee cap.
        let (id, fee_hash, max_fee, seed) = if network_flag {
            (
                hex!("8ca2cc1836ff9c001384cd5c3c77ef1dab063c8048e801e27eb3ad42"),
                hex!("64802866996e4712904ed21cfe36dd9b4c6672fe4051d5578086514a"),
                2_000_000,
                None,
            )
        } else {
            (
                hex!("f5592689c7ab35553a3234a54c0ee118090a5762c696819a53a5a826"),
                hex!("a072c7e839ab9ddf24344d0b2f70f56971f187fee8089f5f64212406"),
                1_000_000,
                Some((
                    hex!("ba815aa54b022a347a3e5e84d5491334cf6f878916eebeeb7f9014da9dc369bb"),
                    2,
                )),
            )
        };
        let (mix_box_hash, mix_logic_hash, references) = if network_flag {
            (
                hex!("67ffe4ed7f0ccd0a3e3069fddc26d9bccde3fe63d3d58c5e84f7ecc5"),
                hex!("b7079c65f3b40b6da344bf68840eb0363af17787e8375004387348b8"),
                vec![
                    resolved(
                        hex!("c5ed058606efdde7f1419c2f4b9497a2f8f3bbe4d3bb906b97cbab6c2b161190"),
                        references::LOVEJOIN_PREPROD_REFERENCE,
                    )?,
                    resolved(
                        hex!("c19c0157e236a8b01af13d7731b89d2329331588cdec3a12c5b6c599e8817a96"),
                        references::LOVEJOIN_PREPROD_MIX_BOX,
                    )?,
                    resolved(
                        hex!("06045afa3f79b25eb89c523bf9d08ef8d6605ed9c2207140cbc672669b039364"),
                        references::LOVEJOIN_PREPROD_MIX_LOGIC,
                    )?,
                ],
            )
        } else {
            // Lovejoin cb5a5a3, artifacts/mainnet/addresses.json.
            (
                hex!("c145c10ff4bcaef7f5a4dbb3fcbfddca4b6c7b08191b0690b12f1fad"),
                hex!("0dad3046f90d9cf8354eb8b743d50fb2c25d581269b94ffcdf59499e"),
                vec![
                    resolved(
                        hex!("f89cb43a55eed378fe90fe954a9d86566280e6416d97f9008937ab492b37175c"),
                        references::LOVEJOIN_MAINNET_REFERENCE,
                    )?,
                    resolved(
                        hex!("7d21335ffea6d3e8144ecb55f62f045f3fecd1414c932c62d7edd2886a57416a"),
                        references::LOVEJOIN_MAINNET_MIX_BOX,
                    )?,
                    resolved(
                        hex!("2452c3e6886e6d946837bfea730a76dad43aefff267b5bbffd0232a2af68c7b6"),
                        references::LOVEJOIN_MAINNET_MIX_LOGIC,
                    )?,
                ],
            )
        };
        let script_bytes = references
            .iter()
            .map(|r| reference_script_size(&r.output))
            .sum::<Result<u64>>()?;
        Ok(Protocol {
            network_flag,
            denom: CLASSIC_LOVELACE,
            mix_box_hash,
            mix_logic_hash,
            references,
            script_bytes,
            version: Version::Classic,
            id,
            token: None,
            max_fee,
            fee_hash,
            inline_scripts: Vec::new(),
            seed,
        })
    }

    /// What every box of the pool holds, exactly.
    pub fn box_value(&self) -> BoxValue {
        BoxValue {
            lovelace: self.denom,
            token: self.token.clone(),
        }
    }

    /// Adds the scripts the pool's transactions carry in their witnesses.
    fn with_scripts(&self, mut tx: StagingTransaction) -> StagingTransaction {
        for script in &self.inline_scripts {
            tx = tx.script(ScriptKind::PlutusV3, script.clone());
        }
        tx
    }

    /// `mix_box`'s enterprise script address, where every box sits.
    /// Whether `bech32` is an address mix_box spends: on this network, its
    /// payment part mix_box's script, with any stake part or none.
    pub fn spends_as_mix_box(&self, bech32: &str) -> bool {
        let network = if self.network_flag {
            Network::Testnet
        } else {
            Network::Mainnet
        };
        match Address::from_bech32(bech32) {
            Ok(Address::Shelley(address)) => {
                address.network() == network
                    && matches!(address.payment(),
                        ShelleyPaymentPart::Script(hash) if **hash == self.mix_box_hash)
            }
            _ => false,
        }
    }

    pub fn mix_box_address(&self) -> Address {
        let network = if self.network_flag {
            Network::Testnet
        } else {
            Network::Mainnet
        };
        ShelleyAddress::new(
            network,
            ShelleyPaymentPart::Script(Hash::new(self.mix_box_hash)),
            ShelleyDelegationPart::Null,
        )
        .into()
    }

    fn reference_inputs(&self) -> Vec<Input> {
        self.references
            .iter()
            .map(|r| Input::new(Hash::new(r.tx_hash), r.index))
            .collect()
    }

    /// What a deposit into the pool reads: a token pool's reference UTxO.
    /// A pool is verified offline, from its seed, so one a list names may
    /// never have been launched, or its launch rolled back; nothing validates
    /// a deposit, and boxes paid into such a pool were locked for good, since
    /// every mix and withdraw reads this UTxO. Read by the deposit too, as
    /// Lovejoin's own deposits read it, it has the ledger refuse such a
    /// deposit instead (1.6.0's release review, 317-wallet#0). It holds no
    /// script ([`candidate`] refuses one), so it costs a deposit its bytes
    /// alone, 41 of them: 1,804 lovelace at 44 a byte. None for the classic
    /// pool, whose deposits stay 1.5.0's, byte for byte.
    fn deposit_reference(&self) -> Result<Option<Input>> {
        match self.version {
            Version::Classic => Ok(None),
            Version::TokenV1 | Version::V2 => {
                let reference = self
                    .references
                    .first()
                    .context("A token pool has no reference UTxO")?;
                if reference_script_size(&reference.output)? > 0 {
                    bail!("A token pool's reference UTxO carries a script");
                }
                Ok(Some(Input::new(
                    Hash::new(reference.tx_hash),
                    reference.index,
                )))
            }
        }
    }
}

/// The size of the script a reference output carries, as the ledger counts
/// it for the reference-script fee: the script's bytes inside its
/// `script_ref`. 0 for an output with none.
fn reference_script_size(output: &[u8]) -> Result<u64> {
    let TransactionOutput::PostAlonzo(output) = minicbor::decode::<TransactionOutput>(output)
        .map_err(|e| anyhow!("A Lovejoin reference output can't be read: {e}"))?
    else {
        return Ok(0);
    };
    Ok(match output.script_ref.map(|s| s.0) {
        None => 0,
        Some(ScriptRef::PlutusV1Script(s)) => s.as_ref().len() as u64,
        Some(ScriptRef::PlutusV2Script(s)) => s.as_ref().len() as u64,
        Some(ScriptRef::PlutusV3Script(s)) => s.as_ref().len() as u64,
        Some(ScriptRef::NativeScript(_)) => bail!("A Lovejoin reference holds a native script"),
    })
}

/// A box's datum, `Constr 0 [a, b]`, in the canonical form `serialise_data`
/// gives it (fields as an indefinite list), so what the mix context hashes is
/// byte for byte what the transaction holds.
pub fn mix_datum(a: &[u8; 48], b: &[u8; 48]) -> Vec<u8> {
    let mut e = minicbor::Encoder::new(Vec::new());
    e.tag(minicbor::data::Tag::new(121))
        .and_then(|e| e.begin_array())
        .and_then(|e| e.bytes(a))
        .and_then(|e| e.bytes(b))
        .and_then(|e| e.end())
        .expect("encoding into a Vec doesn't fail");
    e.into_writer()
}

/// `{a, b}` from a box's datum, if it's the well-formed shape. Anyone can pay
/// `mix_box` any datum, so one nested too deeply to decode safely is skipped
/// unread.
///
/// Constructor 0 has two spellings the ledger reads as the same data: tag 121,
/// the wallet's own, and the general form `102([0, fields])`. mix_logic reads a
/// box's datum as data, never as bytes, so whoever builds a mix of this wallet's
/// box chooses which one its output carries. Both are read (chunk 51, r3a#1).
///
/// The general form's pair is exactly two items, as the node reads it: Pallas
/// reads a pair's head but not its length, so the pairs are written definite
/// first ([`cbor::definite_pairs`]), which refuses any other. The spellings the
/// node reads as a box are `tests/fixtures/lovejoin-box-spellings.json`'s,
/// which seedelf-data's `is_mix_datum` is held to as well (r3a#1's class).
fn parse_mix_datum(datum: &[u8]) -> Option<([u8; 48], [u8; 48])> {
    if !cbor::within_depth(datum, cbor::MAX_DEPTH) {
        return None;
    }
    let datum = cbor::definite_pairs(datum)?;
    let PlutusData::Constr(constr) = PlutusData::decode_fragment(&datum).ok()? else {
        return None;
    };
    if !matches!(
        (constr.tag, constr.any_constructor),
        (121, None) | (102, Some(0))
    ) {
        return None;
    }
    let [PlutusData::BoundedBytes(a), PlutusData::BoundedBytes(b)] = constr.fields.as_slice()
    else {
        return None;
    };
    let a: [u8; 48] = a.to_vec().try_into().ok()?;
    let b: [u8; 48] = b.to_vec().try_into().ok()?;
    (a != b).then_some((a, b))
}

/// A box in the pool: where it is and its `{a, b}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PoolBox {
    pub utxo: Resolved,
    pub a: [u8; 48],
    pub b: [u8; 48],
}

impl PoolBox {
    /// A pool row, if it's a box a mix may take: at `mix_box`, exactly the
    /// pool's box value (10 ₳ alone in the classic pool), an inline `{a, b}`
    /// with `a ≠ b`, both points in G1's prime-order subgroup and neither the
    /// identity. Anything else at the address is someone's mistake, left
    /// alone: a box holding more than the box value could be mixed by anyone,
    /// who'd take the excess.
    ///
    /// The row's address decides, not its `payment_cred`: Koios lists a
    /// credential's UTxOs by its 28 bytes, a key's and a script's alike, so
    /// the KEY address whose hash is mix_box's comes back with the pool's own
    /// rows. Nothing can spend that, and mix_box reads an input's payment
    /// part as its script, so only an address whose payment part is
    /// mix_box's script holds a box, whatever its stake part (chunk 51, x2#1).
    pub fn from_row(row: &UtxoResponse, protocol: &Protocol) -> Option<Self> {
        if !protocol.box_value().is_row(row) || !protocol.spends_as_mix_box(&row.address) {
            return None;
        }
        let (a, b) = parse_mix_datum(&hex::decode(&row.inline_datum.as_ref()?.bytes).ok()?)?;
        let boxed = PoolBox {
            utxo: eval::resolve_row(row).ok()?,
            a,
            b,
        };
        boxed.points().ok().map(|_| boxed)
    }

    /// A UTxO this wallet knows the bytes of (a chain's own output, say), if
    /// it's a box a mix may take, by the same rules as [`Self::from_row`].
    pub fn from_resolved(utxo: Resolved, protocol: &Protocol) -> Option<Self> {
        let TransactionOutput::PostAlonzo(output) =
            minicbor::decode::<TransactionOutput>(&utxo.output).ok()?
        else {
            return None;
        };
        if output.address.to_vec() != protocol.mix_box_address().to_vec()
            || !protocol.box_value().is_value(&output.value)
        {
            return None;
        }
        let Some(pallas_primitives::conway::DatumOption::Data(data)) = output.datum_option else {
            return None;
        };
        let (a, b) = parse_mix_datum(&data.0.encode_fragment().ok()?)?;
        let boxed = PoolBox { utxo, a, b };
        boxed.points().ok().map(|_| boxed)
    }

    fn points(&self) -> Result<(G1Projective, G1Projective)> {
        let a = crypto::point_from_bytes(&self.a)?;
        let b = crypto::point_from_bytes(&self.b)?;
        if bool::from(a.is_identity()) || bool::from(b.is_identity()) {
            bail!("A box's points can't be the identity");
        }
        Ok((a, b))
    }

    /// Whether `sk` owns the box: `b = [sk]·a`, the Seedelf register check.
    pub fn is_owned(&self, sk: &Scalar) -> bool {
        self.points().is_ok_and(|(a, b)| a * sk == b)
    }

    fn input(&self) -> Input {
        Input::new(Hash::new(self.utxo.tx_hash), self.utxo.index)
    }
}

/// A key account's ADA-only UTxO: a fee input, a collateral, or change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Coin {
    pub utxo: Resolved,
    pub lovelace: u64,
}

impl Coin {
    /// A Koios row, if it holds ADA alone.
    pub fn from_row(row: &UtxoResponse) -> Result<Self> {
        if row.asset_list.as_ref().is_some_and(|a| !a.is_empty()) {
            bail!(
                "UTxO {}#{} holds tokens; only ADA pays for Lovejoin",
                row.tx_hash,
                row.tx_index
            );
        }
        Ok(Coin {
            utxo: eval::resolve_row(row)?,
            lovelace: row.value.parse().context("A UTxO's value isn't a number")?,
        })
    }

    fn input(&self) -> Input {
        Input::new(Hash::new(self.utxo.tx_hash), self.utxo.index)
    }
}

/// A key account's UTxO, tokens and all: what a deposit into a token pool
/// pays from. Never one with a reference script or a datum too deep to read
/// ([`eval::resolve_row`] refuses both).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holding {
    pub utxo: Resolved,
    pub lovelace: u64,
    pub tokens: Assets,
}

impl Holding {
    /// A Koios row of the account's.
    pub fn from_row(row: &UtxoResponse) -> Result<Self> {
        let (lovelace, tokens) = crate::utxos::assets_of(vec![row.clone()])?;
        Ok(Holding {
            utxo: eval::resolve_row(row)?,
            lovelace,
            tokens,
        })
    }

    /// What a UTxO the wallet built holds, read from its output's bytes.
    pub fn of(utxo: &Resolved) -> Result<Self> {
        let output = MultiEraOutput::decode(Era::Conway, &utxo.output)
            .map_err(|e| anyhow!("An output can't be read: {e}"))?;
        let value = output.value();
        let mut tokens = Assets::new();
        for policy in value.assets() {
            for asset in policy.assets() {
                tokens = tokens.add(Asset::new(
                    hex::encode(policy.policy()),
                    hex::encode(asset.name()),
                    asset
                        .output_coin()
                        .context("An output holds a negative amount")?,
                )?)?;
            }
        }
        Ok(Holding {
            utxo: utxo.clone(),
            lovelace: value.coin(),
            tokens,
        })
    }

    fn input(&self) -> Input {
        Input::new(Hash::new(self.utxo.tx_hash), self.utxo.index)
    }
}

impl From<&Coin> for Holding {
    fn from(coin: &Coin) -> Self {
        Holding {
            utxo: coin.utxo.clone(),
            lovelace: coin.lovelace,
            tokens: Assets::new(),
        }
    }
}

/// A deposit's inputs can't pay for its boxes.
const DEPOSIT_SHORT: NotEnough =
    NotEnough("There isn't enough ADA for these boxes, the fee and the change");

/// Who pays a deposit or a mix: its fee comes from `fee`, its collateral is
/// `collateral` (left unspent), and the change goes back to `address`.
/// `signers` is how many keys sign it (the fee's and the collateral's): a
/// session's one key, or two of a public account's.
#[derive(Debug, Clone)]
pub struct Payer {
    pub fee: Coin,
    /// None only where nothing is mixed: [`mix`] refuses without it.
    pub collateral: Option<Coin>,
    pub address: Address,
    pub signers: usize,
}

/// What sits in each pool's `mix_logic` reward account, by its hash, as the
/// caller read it (chunk 43). Anyone can put money there with no witness of
/// `mix_logic`'s: a stake pool that names the account and retires has its
/// deposit refunded there, and a proposal that names it has its deposit back
/// there. The ledger takes a withdrawal only of an account's whole balance,
/// so while one sits there it refuses every mix and withdraw that withdraws
/// less, at no cost, until someone takes it all and keeps it. The scripts
/// never read the amount.
///
/// It hands a pool's balance to the first transaction built in that pool,
/// and 0 to every one after, so one `Rewards` goes through a whole chain and
/// whatever is built after it in the same breath. A transaction that fails to
/// build takes nothing; a chain that fails part-way keeps what its mixes
/// before took, so a caller that tries again starts from its own copy.
/// [`Rewards::none`] builds what the wallet always built.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rewards(BTreeMap<[u8; 28], u64>);

impl Rewards {
    /// Nothing in any pool's account: every transaction withdraws 0.
    pub fn none() -> Self {
        Rewards::default()
    }

    /// Each pool's balance, by its `mix_logic` hash. A hash given twice holds
    /// the last balance given for it, a 0 too.
    pub fn of(balances: impl IntoIterator<Item = ([u8; 28], u64)>) -> Self {
        let mut balances: BTreeMap<[u8; 28], u64> = balances.into_iter().collect();
        balances.retain(|_, l| *l > 0);
        Rewards(balances)
    }

    /// What `protocol`'s account still holds for the next transaction there.
    pub fn balance(&self, protocol: &Protocol) -> u64 {
        self.0.get(&protocol.mix_logic_hash).copied().unwrap_or(0)
    }

    /// Hands `protocol`'s balance to a transaction just built, which took it
    /// all: the next one there takes 0.
    fn taken(&mut self, protocol: &Protocol) {
        self.0.remove(&protocol.mix_logic_hash);
    }
}

/// The least an ADA-only output at `address` may hold.
fn least_change(params: &ProtocolParameters, address: &Address) -> Result<u64> {
    crate::transaction::calculate_min_required_utxo(Output::new(address.clone(), 1_000_000), params)
}

/// A script transaction's fee: its signed `size`, the `budgets` it declares,
/// and `script_fee`, its reference scripts' ([`reference_script_fee`]).
fn price(params: &ProtocolParameters, size: u64, budgets: &[Budget], script_fee: u64) -> u64 {
    linear_fee(params, size)
        + budgets
            .iter()
            .map(|b| computation_fee(params, b.mem, b.steps))
            .sum::<u64>()
        + script_fee
}

/// A budget as a staged redeemer carries it.
fn staged_units(budget: Budget) -> pallas_txbuilder::ExUnits {
    pallas_txbuilder::ExUnits {
        mem: budget.mem,
        steps: budget.steps,
    }
}

/// A budget as the withdraw-zero patch writes it.
fn units(budget: Budget) -> ExUnits {
    ExUnits {
        mem: budget.mem,
        steps: budget.steps,
    }
}

fn signed_size(tx: &BuiltTransaction, signers: usize) -> Result<u64> {
    let mut signed = tx.clone();
    for _ in 0..signers {
        signed = signed
            .sign(fake_signer())
            .context("Failed To Sign The Draft Transaction")?;
    }
    Ok(signed.tx_bytes.0.len() as u64)
}

/// A deposit: the boxes it made, and the account's change (which pays the
/// mixes that follow).
#[derive(Debug, Clone)]
pub struct Deposit {
    pub tx: BuiltTransaction,
    pub fee: u64,
    pub boxes: Vec<PoolBox>,
    pub change: Coin,
    /// The tokens the boxes didn't take, back at the change address with the
    /// least ADA each output needs, apart from `change` so that it stays ADA
    /// alone to pay the mixes. Empty when the inputs held only what the boxes
    /// took, as in the classic pool always.
    pub token_change: Vec<Holding>,
}

/// Locks one box per register in `owners` (each already re-randomized, so
/// its `{a, b}` is fresh), paid from `inputs`, with the rest back to
/// `change_address`. Key-signed, by `signers` keys.
pub fn deposit(
    params: &ProtocolParameters,
    protocol: &Protocol,
    inputs: &[Coin],
    owners: &[Register],
    change_address: &Address,
    signers: usize,
) -> Result<Deposit> {
    let inputs: Vec<Holding> = inputs.iter().map(Holding::from).collect();
    deposit_from(params, protocol, &inputs, owners, change_address, signers)
}

/// [`deposit`] from UTxOs that may hold tokens: a token pool's boxes take
/// `Q` of its token each from them, and what they don't take comes back as
/// [`Deposit::token_change`]. The outputs go boxes, then the token change,
/// then the ADA change, last.
pub fn deposit_from(
    params: &ProtocolParameters,
    protocol: &Protocol,
    inputs: &[Holding],
    owners: &[Register],
    change_address: &Address,
    signers: usize,
) -> Result<Deposit> {
    deposit_across(
        params,
        &[(protocol, owners)],
        inputs,
        change_address,
        signers,
    )
}

/// A box a deposit makes: its datum's `{a, b}`, what it holds, and where.
type BoxOut = (([u8; 48], [u8; 48]), BoxValue, Address);

/// [`deposit_from`] into several pools at once (chunk 34's §6, a return
/// whose ADA and tokens go into their own pools): for each `(pool, owners)`,
/// one box per register at that pool's `mix_box`, holding its box value. The
/// outputs go each pool's boxes in turn, then the token change, then the ADA
/// change, last; [`Deposit::boxes`] are in that order. It reads the reference
/// UTxO of each token pool a box goes into, so the ledger refuses it if one
/// isn't on chain. With one pool, it's [`deposit_from`]'s transaction exactly.
pub fn deposit_across(
    params: &ProtocolParameters,
    legs: &[(&Protocol, &[Register])],
    inputs: &[Holding],
    change_address: &Address,
    signers: usize,
) -> Result<Deposit> {
    if legs.iter().all(|(_, owners)| owners.is_empty()) {
        bail!("A deposit needs at least one box");
    }
    let datum_of = |r: &Register| -> Result<([u8; 48], [u8; 48])> {
        if !crate::build::is_payable(r) {
            bail!("A box's register must be a valid, non-identity register");
        }
        let a: [u8; 48] = hex::decode(&r.generator)?
            .try_into()
            .map_err(|_| anyhow!("a bad generator"))?;
        let b: [u8; 48] = hex::decode(&r.public_value)?
            .try_into()
            .map_err(|_| anyhow!("a bad public value"))?;
        Ok((a, b))
    };
    // Each box: its datum, what it holds, and where.
    let mut boxed_outputs: Vec<BoxOut> = Vec::new();
    // What the deposit reads: each token pool a box goes into, once.
    let mut reads: Vec<Input> = Vec::new();
    for (protocol, owners) in legs {
        let value = protocol.box_value();
        let address = protocol.mix_box_address();
        for owner in *owners {
            boxed_outputs.push((datum_of(owner)?, value.clone(), address.clone()));
        }
        if !owners.is_empty()
            && let Some(reference) = protocol.deposit_reference()?
            && !reads.contains(&reference)
        {
            reads.push(reference);
        }
    }
    let total = inputs
        .iter()
        .try_fold(0u64, |sum, h| sum.checked_add(h.lovelace))
        .context("The inputs' ADA overflows")?;
    let mut kept = inputs
        .iter()
        .try_fold(Assets::new(), |sum, h| sum.merge(h.tokens.clone()))?;
    let mut boxed = 0u64;
    for (protocol, owners) in legs {
        // A leg with no box takes none of its token, which the inputs may not
        // hold at all (1.6.0's release review, 319-rust#0).
        if owners.is_empty() {
            continue;
        }
        let box_value = protocol.box_value();
        boxed = box_value
            .lovelace
            .checked_mul(owners.len() as u64)
            .and_then(|b| boxed.checked_add(b))
            .context("Too many boxes")?;
        if let Some((token, quantity)) = box_value.token_total(owners.len())? {
            kept = kept
                .separate(Assets::new().add(Asset::new(
                    hex::encode(token.policy),
                    hex::encode(&token.name),
                    quantity,
                )?)?)
                .context(
                    "The UTxOs paying for these boxes don't hold enough of the pool's token",
                )?;
        }
    }
    // The tokens the boxes don't take, each output with exactly its least.
    let kept_lovelace = crate::build::minimum_change(params, change_address, &kept)?;
    let token_outputs =
        crate::build::change_outputs(params, change_address, kept_lovelace, &kept, DEPOSIT_SHORT)?;
    let least = least_change(params, change_address)?;
    // The ADA change after `fee`. Short of its least, it's core's typed
    // shortfall (`build::is_short`), so a caller can pick another UTxO and
    // build again (1.6.0's release review, MONEY-5). What's paid out can pass
    // what a u64 holds, from a pool's box ADA, which no inputs hold: refused in
    // words, where the WebAssembly build wrapped it and built a deposit that
    // can't balance (1.6.0's release review, 314-core#1).
    let change_at = |fee: u64| -> Result<u64> {
        let paid = boxed
            .checked_add(kept_lovelace)
            .and_then(|p| p.checked_add(fee))
            .context(MORE_THAN_THERE_IS)?;
        Ok(total
            .checked_sub(paid)
            .filter(|c| *c >= least)
            .ok_or(DEPOSIT_SHORT)?)
    };
    let (fee, staged) = settle_fee(params, signers, |fee| {
        let change = change_at(fee)?;
        let mut tx = StagingTransaction::new();
        for held in inputs {
            tx = tx.input(held.input());
        }
        for reference in &reads {
            tx = tx.reference_input(reference.clone());
        }
        for ((a, b), value, address) in &boxed_outputs {
            tx = tx.output(
                value
                    .output(address.clone())?
                    .set_inline_datum(mix_datum(a, b)),
            );
        }
        for output in &token_outputs {
            tx = tx.output(output.clone());
        }
        Ok(tx
            .output(Output::new(change_address.clone(), change))
            .fee(fee))
    })?;
    let tx = staged
        .build_conway_raw()
        .context("Failed To Build The Deposit")?;
    let outputs = eval::resolve_outputs(&tx.tx_bytes.0)?;
    let made = boxed_outputs.len();
    let token_change = outputs[made..made + token_outputs.len()]
        .iter()
        .map(Holding::of)
        .collect::<Result<Vec<_>>>()?;
    let boxes = boxed_outputs
        .iter()
        .zip(&outputs)
        .map(|(((a, b), _, _), utxo)| PoolBox {
            utxo: utxo.clone(),
            a: *a,
            b: *b,
        })
        .collect();
    let change = Coin {
        utxo: outputs.last().context("The deposit has no change")?.clone(),
        lovelace: change_at(fee)?,
    };
    Ok(Deposit {
        tx,
        fee,
        boxes,
        change,
        token_change,
    })
}

/// A mix: the boxes it made (in output order) and the payer's change.
#[derive(Debug, Clone)]
pub struct Mix {
    pub tx: BuiltTransaction,
    pub fee: u64,
    pub outputs: Vec<PoolBox>,
    /// The payer's ADA and what it took from `mix_logic`'s reward account,
    /// less the fee.
    pub change: Coin,
    /// Where each input box (in the order given) went among `outputs`.
    pub moved_to: Vec<usize>,
    /// What it took from `mix_logic`'s reward account ([`Rewards`]), into
    /// `change`: 0 nearly always.
    pub taken: u64,
}

/// A random scalar in `[1, r)`.
fn nonzero_scalar() -> Scalar {
    loop {
        let s = Scalar::random(&mut OsRng);
        if !bool::from(s.is_zero()) {
            return s;
        }
    }
}

/// A uniformly random permutation of `0..n`.
fn permutation(n: usize) -> Vec<usize> {
    let mut p: Vec<usize> = (0..n).collect();
    shuffle(&mut p);
    p
}

/// `Constr tag fields` as Plutus data.
fn constr(index: u64, fields: Vec<PlutusData>) -> PlutusData {
    PlutusData::Constr(pallas_primitives::Constr {
        tag: 121 + index,
        any_constructor: None,
        fields: MaybeIndefArray::Indef(fields),
    })
}

fn bytes_data(bytes: &[u8]) -> PlutusData {
    PlutusData::BoundedBytes(bytes.to_vec().into())
}

fn list(items: Vec<PlutusData>) -> PlutusData {
    PlutusData::Array(MaybeIndefArray::Indef(items))
}

/// Mixes `boxes` (two or more, none of them ours to know) into as many fresh
/// ones, paid by `payer`, taking what `rewards` holds for the pool into the
/// change. Measured against `mix_logic` before it's returned.
pub fn mix(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    payer: &Payer,
    rewards: &mut Rewards,
) -> Result<Mix> {
    // A mix spends the pool's scripts, so it always puts collateral up; only a
    // seed, which makes no mixes, ever goes without, and never reaches here.
    let collateral = payer
        .collateral
        .as_ref()
        .context("A mix needs collateral")?;
    mix_with(
        params,
        protocol,
        boxes,
        payer,
        MixCollateral::Own(collateral),
        rewards,
    )
}

/// [`mix`] under giveme.my's collateral, `payer.collateral` unused: for the
/// mix of a session's own collateral, put into a box once its chain's mixes
/// no longer need it (the owner, 2026-10-23). The payer still pays the fee and
/// keeps the change, and signs; giveme.my signs after, and only once every
/// input is on chain, since it runs the transaction through Ogmios as it is.
/// The fee is even, so giveme.my's collateral return (5 ₳ − 3/2 × fee) is
/// whole, as a withdraw's is.
pub fn mix_giveme(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    payer: &Payer,
    rewards: &mut Rewards,
) -> Result<Mix> {
    mix_with(
        params,
        protocol,
        boxes,
        payer,
        MixCollateral::Giveme,
        rewards,
    )
}

/// Who puts up a mix's collateral.
#[derive(Clone, Copy)]
enum MixCollateral<'a> {
    /// The payer's own, its return back to the payer ([`mix`]).
    Own(&'a Coin),
    /// giveme.my's, with its signature ([`mix_giveme`]).
    Giveme,
}

fn mix_with(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    payer: &Payer,
    collateral: MixCollateral<'_>,
    rewards: &mut Rewards,
) -> Result<Mix> {
    let n = boxes.len();
    if n < 2 {
        bail!("A mix needs at least two boxes");
    }
    // The ledger's order, which the redeemer's proofs follow.
    let mut sorted: Vec<&PoolBox> = boxes.iter().collect();
    sorted.sort_by_key(|b| (b.utxo.tx_hash, b.utxo.index));
    sorted.dedup_by_key(|b| (b.utxo.tx_hash, b.utxo.index));
    if sorted.len() != n {
        bail!("A box can't be mixed twice in one transaction");
    }

    let perm = permutation(n);
    let ys: Vec<Scalar> = (0..n).map(|_| nonzero_scalar()).collect();
    let mut outputs = vec![(G1Projective::identity(), G1Projective::identity()); n];
    for (i, boxed) in sorted.iter().enumerate() {
        let (a, b) = boxed.points()?;
        outputs[perm[i]] = (a * ys[i], b * ys[i]);
    }
    let out_bytes: Vec<([u8; 48], [u8; 48])> = outputs
        .iter()
        .map(|(a, b)| (crypto::point_to_bytes(a), crypto::point_to_bytes(b)))
        .collect();
    let datums: Vec<Vec<u8>> = out_bytes.iter().map(|(a, b)| mix_datum(a, b)).collect();

    // ctx = blake2b_256(datums 0..N−1 ‖ values 0..N−1 ‖ mix_box's hash)
    let box_value = protocol.box_value();
    let mut preimage: Vec<u8> = datums.concat();
    let value = box_value.cbor();
    for _ in 0..n {
        preimage.extend_from_slice(&value);
    }
    preimage.extend_from_slice(&protocol.mix_box_hash);
    let ctx = crypto::blake2b_256(&preimage);

    let mut proofs = Vec::with_capacity(n);
    for (i, boxed) in sorted.iter().enumerate() {
        let (a, b) = boxed.points()?;
        let branches = crypto::prove_sigma_or(&a, &b, &outputs, perm[i], &ys[i], &ctx)?;
        proofs.push(constr(
            0,
            vec![list(
                branches
                    .iter()
                    .map(|br| {
                        constr(
                            0,
                            vec![
                                bytes_data(&br.t0),
                                bytes_data(&br.t1),
                                bytes_data(&br.c),
                                bytes_data(&br.z),
                            ],
                        )
                    })
                    .collect(),
            )],
        ));
    }
    let redeemer = constr(1, vec![list(proofs)])
        .encode_fragment()
        .map_err(|e| anyhow!("{e}"))?;
    // The reward account's whole balance, as the ledger takes no less: into
    // the change, the one output the scripts leave free. The proofs bind only
    // the boxes, so nothing else moves.
    let taken = rewards.balance(protocol);
    let withdraw = WithdrawZero::new(
        &protocol.mix_logic_hash,
        protocol.network_flag,
        taken,
        &redeemer,
    )?;
    let paying = payer
        .fee
        .lovelace
        .checked_add(taken)
        .context("Lovejoin's reward account holds more ADA than there is")?;

    let mut all_inputs: Vec<Input> = sorted.iter().map(|b| b.input()).collect();
    all_inputs.push(payer.fee.input());
    all_inputs.sort_by_key(|i| (i.tx_hash.0, i.txo_index));

    let least = least_change(params, &payer.address)?;
    let stage = |fee: u64, budgets: Option<&Budgets>| -> Result<BuiltTransaction> {
        let change = paying
            .checked_sub(fee)
            .filter(|c| *c >= least)
            .context("There isn't enough ADA left to pay this mix's fee and keep the change")?;
        let mut tx = StagingTransaction::new();
        for boxed in &sorted {
            let index = all_inputs
                .iter()
                .position(|i| *i == boxed.input())
                .expect("sorted in");
            let budget = budgets
                .and_then(|b| b.spend(index as u64))
                .unwrap_or(DRAFT_BUDGET);
            tx = tx.input(boxed.input()).add_spend_redeemer(
                boxed.input(),
                UNIT.to_vec(),
                Some(staged_units(budget)),
            );
        }
        tx = tx.input(payer.fee.input());
        for (a, b) in &out_bytes {
            tx = tx.output(
                box_value
                    .output(protocol.mix_box_address())?
                    .set_inline_datum(mix_datum(a, b)),
            );
        }
        tx = tx.output(Output::new(payer.address.clone(), change));
        for reference in protocol.reference_inputs() {
            tx = tx.reference_input(reference);
        }
        tx = protocol.with_scripts(tx);
        tx = match collateral {
            MixCollateral::Own(c) => tx
                .collateral_input(c.input())
                .collateral_output(Output::new(
                    payer.address.clone(),
                    c.lovelace
                        .checked_sub(fee * 3 / 2 + 1)
                        .context("The collateral can't cover this mix")?,
                ))
                .fee(fee)
                .language_view(ScriptKind::PlutusV3, params.cost_model_v3.clone()),
            MixCollateral::Giveme => tx
                .collateral_input(collateral_input(protocol.network_flag))
                .collateral_output(collateral_output(
                    collateral_address(protocol.network_flag),
                    fee,
                )?)
                .fee(fee)
                .language_view(ScriptKind::PlutusV3, params.cost_model_v3.clone())
                .disclosed_signer(Hash::new(COLLATERAL_HASH)),
        };
        let built = tx.build_conway_raw().context("Failed To Build The Mix")?;
        // The payer's own collateral states what it stakes (total_collateral.rs).
        let built = match collateral {
            MixCollateral::Own(c) => crate::total_collateral::patch(built, c.lovelace)?,
            MixCollateral::Giveme => built,
        };
        let reward = budgets.and_then(|b| b.withdraw(0)).unwrap_or(DRAFT_BUDGET);
        withdraw.patch(built, units(reward), &params.cost_model_v3)
    };

    // The scripts read only the inputs and the references: giveme.my's coin
    // isn't needed to measure, as for a withdraw.
    let mut known: Vec<Resolved> = sorted.iter().map(|b| b.utxo.clone()).collect();
    known.push(payer.fee.utxo.clone());
    if let MixCollateral::Own(c) = collateral {
        known.push(c.utxo.clone());
    }
    known.extend(protocol.references.iter().cloned());
    // giveme.my signs beside the payer's keys.
    let signers = match collateral {
        MixCollateral::Own(_) => payer.signers,
        MixCollateral::Giveme => payer.signers + 1,
    };
    let measure = |tx: &BuiltTransaction| -> Result<(Budgets, Vec<Budget>)> {
        let answer = eval::evaluate(
            &tx.tx_bytes.0,
            &known,
            &params.cost_model_v3,
            protocol.network_flag,
        )?;
        let budgets = Budgets::from_ogmios(&answer)?;
        let mut used = Vec::with_capacity(n + 1);
        for boxed in &sorted {
            let index = all_inputs
                .iter()
                .position(|i| *i == boxed.input())
                .expect("sorted in");
            used.push(budgets.spend(index as u64).context("No budget for a box")?);
        }
        used.push(budgets.withdraw(0).context("No budget for mix_logic")?);
        Ok((budgets, used))
    };

    let draft = stage(MIX_DRAFT_FEE, None)?;
    let (budgets, used) = measure(&draft)?;
    let total = used
        .iter()
        .fold(Budget { mem: 0, steps: 0 }, |a, b| Budget {
            mem: a.mem + b.mem,
            steps: a.steps + b.steps,
        });
    if total.mem > MAX_TX_BUDGET.mem || total.steps > MAX_TX_BUDGET.steps {
        bail!("Mixing {n} boxes at once needs more computation than a transaction may use");
    }
    let script_fee = reference_script_fee(params, protocol.script_bytes)?;
    let mut fee = MIX_DRAFT_FEE;
    for _ in 0..5 {
        let tx = stage(fee, Some(&budgets))?;
        let needed = price(params, signed_size(&tx, signers)?, &used, script_fee);
        check_fee(needed)?;
        if needed <= fee && fee - needed < 1_000 {
            break;
        }
        fee = match collateral {
            MixCollateral::Own(_) => needed,
            MixCollateral::Giveme => even(needed),
        };
    }
    let tx = stage(fee, Some(&budgets))?;
    // The finished transaction must pass as it will be sent.
    measure(&tx)?;

    let resolved = eval::resolve_outputs(&tx.tx_bytes.0)?;
    let outputs: Vec<PoolBox> = out_bytes
        .iter()
        .zip(&resolved)
        .map(|((a, b), utxo)| PoolBox {
            utxo: utxo.clone(),
            a: *a,
            b: *b,
        })
        .collect();
    let change = Coin {
        utxo: resolved.get(n).context("The mix has no change")?.clone(),
        lovelace: paying - fee,
    };
    let moved_to = boxes
        .iter()
        .map(|b| {
            let i = sorted
                .iter()
                .position(|s| s.utxo == b.utxo)
                .expect("sorted from boxes");
            perm[i]
        })
        .collect();
    rewards.taken(protocol);
    Ok(Mix {
        tx,
        fee,
        outputs,
        change,
        moved_to,
        taken,
    })
}

/// A withdraw, ready for giveme.my's collateral signature (or the payer's,
/// for [`withdraw_paid`]): the register the boxes went to and what it holds.
#[derive(Debug, Clone)]
pub struct Withdraw {
    pub tx: BuiltTransaction,
    pub fee: u64,
    /// What the register holds: the boxes' ADA, a private payer's UTxO or an
    /// account's top-up, and what was taken from `mix_logic`'s reward
    /// account, less the fee where the boxes or the private UTxO pay it.
    pub lovelace: u64,
    pub register: Register,
    /// A token pool's token, and how much of it the register holds.
    pub token: Option<(BoxToken, u64)>,
    /// The payer's change, for [`withdraw_paid`].
    pub change: Option<Coin>,
    /// What it took from `mix_logic`'s reward account ([`Rewards`]), into the
    /// register: 0 nearly always.
    pub taken: u64,
}

/// A withdraw whose boxes can't pay their own way back: what's left of them
/// after the fee (`has`) is less than the output they come back in needs
/// (`needs`). A token pool launched with too little ADA a box is like this;
/// [`withdraw_paid`] still brings its boxes back. Its own type, so a caller
/// can tell it apart (`downcast_ref`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CantPayBack {
    pub has: u64,
    pub needs: u64,
}

impl std::fmt::Display for CantPayBack {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "These boxes can't pay their own way back: {} lovelace is left of them after the fee, and the Seedelf output they come back in needs {}",
            self.has, self.needs
        )
    }
}

impl std::error::Error for CantPayBack {}

/// `blake2b_256(serialise_data(outputs) ‖ serialise_data(input refs) ‖
/// mix_box's hash)`: what an owner's Schnorr proof binds, read from a built
/// transaction exactly as the ledger hands it to `mix_logic`.
pub fn owner_context(tx_cbor: &[u8], mix_box_hash: &[u8; 28]) -> Result<[u8; 32]> {
    let tx =
        MultiEraTx::decode(tx_cbor).map_err(|e| anyhow!("The transaction can't be read: {e}"))?;
    let conway = tx.as_conway().context("Not a Conway transaction")?;
    let outputs: Vec<TransactionOutput> = conway
        .transaction_body
        .outputs
        .iter()
        .map(|o| TransactionOutput::from(o.clone()))
        .collect();
    let mut inputs: Vec<TransactionInput> =
        conway.transaction_body.inputs.iter().cloned().collect();
    inputs.sort_by_key(|i| (i.transaction_id, i.index));
    let mut preimage = uplc::plutus_data_to_bytes(&outputs.to_plutus_data());
    preimage.extend(uplc::plutus_data_to_bytes(&inputs.to_plutus_data()));
    preimage.extend_from_slice(mix_box_hash);
    Ok(crypto::blake2b_256(&preimage))
}

/// Takes `boxes`, all owned by `owner`, into `destination` (a fresh
/// re-randomization of the Seedelf register), paying the fee from them, with
/// giveme.my's collateral. What `rewards` holds for the pool goes into the
/// register too, as it does for [`withdraw_paid`] and [`withdraw_private`].
/// Measured against the scripts before it's returned.
pub fn withdraw(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    rewards: &mut Rewards,
) -> Result<Withdraw> {
    withdraw_with(
        params,
        protocol,
        boxes,
        owner,
        destination,
        Paying::Boxes(None),
        rewards,
    )
}

/// [`withdraw`] with the fee paid by `payer`, a key account, which puts up
/// its own collateral too: the boxes come back whole, and if their ADA and
/// the balance taken are less than the Seedelf output needs, the account
/// makes up the rest. For a box that can't pay its own way back
/// ([`CantPayBack`]), as a token pool's can't once the ledger's price of a
/// byte passes what its box value covers.
/// The account's input and change are in the same transaction as the box,
/// so it ties the box to the account: the caller says so before it's signed.
pub fn withdraw_paid(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    payer: &Payer,
    rewards: &mut Rewards,
) -> Result<Withdraw> {
    withdraw_with(
        params,
        protocol,
        boxes,
        owner,
        destination,
        Paying::Account(payer),
        rewards,
    )
}

/// A Seedelf UTxO that pays a withdraw's fee and makes up what its boxes are
/// short of ([`withdraw_private`]): ADA alone at the wallet contract, spent
/// beside the boxes with its own proof, bound to the one-time key `signer`,
/// which signs. giveme.my puts up the collateral, as for any Seedelf spend.
#[derive(Debug, Clone)]
pub struct SeedelfPayer {
    pub coin: Coin,
    /// Its spend redeemer: the Schnorr proof of its register, bound to `signer`.
    pub redeemer: Vec<u8>,
    /// The one-time key's hash.
    pub signer: [u8; 28],
}

/// [`withdraw`] with the fee paid by `payer`, a Seedelf UTxO of the private
/// balance (34g's last review: the escape hatch paid from the private
/// balance by default, as the owner's decision 10 has a pool's start paid):
/// the boxes and the UTxO come back together, in one output under
/// `destination`. For a box that can't pay its own way back
/// ([`CantPayBack`]). Spent together, the UTxO and the box are tied to each
/// other on chain: the caller says so before it's signed. A UTxO too small
/// for what the output needs is refused as [`PrivateTooSmall`].
pub fn withdraw_private(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    payer: &SeedelfPayer,
    rewards: &mut Rewards,
) -> Result<Withdraw> {
    withdraw_with(
        params,
        protocol,
        boxes,
        owner,
        destination,
        Paying::Seedelf(payer, None),
        rewards,
    )
}

/// A key account's ADA-only UTxO put up as a withdraw's collateral in place
/// of giveme.my's, none of it spent: Settings' choice of the public
/// account's collateral for private spends (chunk 58), so a box comes back
/// whether or not giveme.my answers. The account's key signs for it, and
/// anyone can then tie the withdraw to that account.
#[derive(Debug, Clone)]
pub struct AccountCollateral {
    pub coin: Coin,
    /// Its address, where the collateral return goes.
    pub address: Address,
}

impl AccountCollateral {
    /// A Koios row, if it holds ADA alone at a key's address on this network,
    /// as the ledger asks of a collateral.
    pub fn from_row(row: &UtxoResponse, network_flag: bool) -> Result<Self> {
        let address = Address::from_bech32(&row.address)
            .ok()
            .filter(|a| match a {
                Address::Shelley(s) => {
                    crate::address::is_on_correct_network(a.clone(), network_flag)
                        && matches!(s.payment(), ShelleyPaymentPart::Key(_))
                }
                _ => false,
            })
            .with_context(|| {
                format!(
                    "UTxO {}#{} isn't under a key on this network, so it can't be put up as collateral",
                    row.tx_hash, row.tx_index
                )
            })?;
        Ok(AccountCollateral {
            coin: Coin::from_row(row)?,
            address,
        })
    }
}

/// A withdraw's account collateral that can't cover 3/2 of its fee and come
/// back as an output.
const WITHDRAW_COLLATERAL_SHORT: crate::build::CollateralShort = crate::build::CollateralShort(
    "The collateral can't cover this withdraw's fee and come back as an output",
);

/// [`withdraw`], or with `payer` [`withdraw_private`], with `collateral`, a
/// key account's, put up in place of giveme.my's (chunk 58): giveme.my
/// isn't asked, the account's key signs beside a Seedelf UTxO's one-time
/// key, and the withdraw is tied to the account. The collateral must cover
/// 3/2 of the fee and come back holding an output's least
/// ([`crate::build::is_collateral_short`] when it can't).
#[allow(clippy::too_many_arguments)]
pub fn withdraw_account_collateral(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    payer: Option<&SeedelfPayer>,
    collateral: &AccountCollateral,
    rewards: &mut Rewards,
) -> Result<Withdraw> {
    let paying = match payer {
        None => Paying::Boxes(Some(collateral)),
        Some(p) => Paying::Seedelf(p, Some(collateral)),
    };
    withdraw_with(params, protocol, boxes, owner, destination, paying, rewards)
}

/// [`withdraw_private`]'s UTxO, with the boxes, falls short of what the
/// Seedelf output needs after the fee. Its own type, so a caller can tell it
/// apart (`downcast_ref`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivateTooSmall {
    pub has: u64,
    pub needs: u64,
}

impl std::fmt::Display for PrivateTooSmall {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "The private UTxO and the boxes hold {} lovelace after the fee, and the Seedelf output they come back in needs {}",
            self.has, self.needs
        )
    }
}

impl std::error::Error for PrivateTooSmall {}

/// Who pays a withdraw's fee.
#[derive(Clone, Copy)]
enum Paying<'a> {
    /// The boxes, from their own ADA ([`withdraw`]), with giveme.my's
    /// collateral or an account's ([`withdraw_account_collateral`]).
    Boxes(Option<&'a AccountCollateral>),
    /// A key account, with its own collateral ([`withdraw_paid`]).
    Account(&'a Payer),
    /// A Seedelf UTxO ([`withdraw_private`]), with giveme.my's collateral or
    /// an account's.
    Seedelf(&'a SeedelfPayer, Option<&'a AccountCollateral>),
}

fn withdraw_with(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    paying: Paying<'_>,
    rewards: &mut Rewards,
) -> Result<Withdraw> {
    let one_over = |measured: &Budgets| measured.with_margin(1);
    withdraw_declaring(
        params,
        protocol,
        boxes,
        owner,
        destination,
        paying,
        rewards,
        &one_over,
    )
}

/// [`withdraw_with`], each round declaring `declare` of what the round before
/// measured: 1% over it, but in a test, which declares less than the scripts
/// use, to show such a withdraw is never returned (chunk 51, t1c#15).
#[allow(clippy::too_many_arguments)]
fn withdraw_declaring(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxes: &[PoolBox],
    owner: &Scalar,
    destination: Register,
    paying: Paying<'_>,
    rewards: &mut Rewards,
    declare: &dyn Fn(&Budgets) -> Budgets,
) -> Result<Withdraw> {
    let payer = match paying {
        Paying::Account(p) => Some(p),
        _ => None,
    };
    let seedelf = match paying {
        Paying::Seedelf(s, _) => Some(s),
        _ => None,
    };
    // An account's collateral in place of giveme.my's, paying nothing.
    let lent = match paying {
        Paying::Boxes(c) | Paying::Seedelf(_, c) => c,
        Paying::Account(_) => None,
    };
    if boxes.is_empty() {
        bail!("A withdraw needs a box");
    }
    if !crate::build::is_payable(&destination) {
        bail!("The destination register must be a valid, non-identity register");
    }
    let mut sorted: Vec<&PoolBox> = boxes.iter().collect();
    sorted.sort_by_key(|b| (b.utxo.tx_hash, b.utxo.index));
    sorted.dedup_by_key(|b| (b.utxo.tx_hash, b.utxo.index));
    if sorted.iter().any(|b| !b.is_owned(owner)) {
        bail!("A box to withdraw isn't this wallet's");
    }
    let collateral = match payer {
        None => None,
        Some(p) => Some(
            p.collateral
                .as_ref()
                .context("A paid withdraw needs collateral")?,
        ),
    };
    let config = get_config(VARIANT, protocol.network_flag)?;
    let to = wallet_contract(protocol.network_flag, config.contract.wallet_contract_hash);
    let datum = destination.to_vec()?;
    let total = protocol.denom * sorted.len() as u64;
    // The reward account's whole balance, as the ledger takes no less: into
    // the register, with the boxes, whoever pays.
    let taken = rewards.balance(protocol);
    let coming = total
        .checked_add(taken)
        .context("Lovejoin's reward account holds more ADA than there is")?;
    let token = protocol.box_value().token_total(sorted.len())?;
    let least = match payer {
        None => 0,
        Some(p) => least_change(params, &p.address)?,
    };
    // Every input in the ledger's order, which the spend redeemers point into.
    let mut all_inputs: Vec<Input> = sorted.iter().map(|b| b.input()).collect();
    all_inputs.extend(payer.map(|p| p.fee.input()));
    all_inputs.extend(seedelf.map(|s| s.coin.input()));
    all_inputs.sort_by_key(|i| (i.tx_hash.0, i.txo_index));
    let positions: Vec<u64> = sorted
        .iter()
        .map(|b| {
            all_inputs
                .iter()
                .position(|i| *i == b.input())
                .expect("sorted in") as u64
        })
        .collect();
    // The Seedelf UTxO's place among them, which its redeemer points at.
    let seedelf_position = seedelf.map(|s| {
        all_inputs
            .iter()
            .position(|i| *i == s.coin.input())
            .expect("sorted in") as u64
    });
    let back = |lovelace: u64| -> Result<Output> {
        let output = Output::new(to.clone(), lovelace).set_inline_datum(datum.clone());
        match &token {
            None => Ok(output),
            Some((t, quantity)) => output
                .add_asset(Hash::new(t.policy), t.name.clone(), *quantity)
                .context("The withdraw's token can't be added to its output"),
        }
    };
    let minimum =
        |lovelace: u64| crate::transaction::calculate_min_required_utxo(back(lovelace)?, params);
    // Paid: the boxes' ADA and the reward balance, or what the output needs
    // if that's more, the payer making up the difference.
    let paid_back = match payer {
        None => 0,
        Some(_) => {
            let first = minimum(coming)?;
            coming.max(minimum(coming.max(first))?)
        }
    };
    let topped = paid_back.saturating_sub(coming);
    // What the register gets: a Seedelf UTxO's ADA comes back with the boxes and the reward balance, less the fee. Less than the fee
    // itself is nothing, which the output's minimum then refuses as CantPayBack (or PrivateTooSmall), as it does
    // a little more: a plain error here read as a check that couldn't be made (session 5's review, L1). A UTxO an
    // index reports past what a u64 holds with the boxes is refused in words: the store's module traps on an
    // overflow here, and Bring every box back now tries again at every unlock (1.7.0's release review).
    let into_register = |fee: u64| -> Result<u64> {
        Ok(match (payer, seedelf) {
            (Some(_), _) => paid_back,
            (None, Some(s)) => coming
                .checked_add(s.coin.lovelace)
                .with_context(|| {
                    format!(
                        "UTxO {}#{} holds more ADA than there is",
                        hex::encode(s.coin.utxo.tx_hash),
                        s.coin.utxo.index
                    )
                })?
                .saturating_sub(fee),
            (None, None) => coming.saturating_sub(fee),
        })
    };

    let stage =
        |fee: u64, budgets: Option<&Budgets>, redeemer: &[u8]| -> Result<BuiltTransaction> {
            let lovelace = into_register(fee)?;
            let mut tx = StagingTransaction::new();
            for (boxed, index) in sorted.iter().zip(&positions) {
                let budget = budgets
                    .and_then(|b| b.spend(*index))
                    .unwrap_or(DRAFT_BUDGET);
                tx = tx.input(boxed.input()).add_spend_redeemer(
                    boxed.input(),
                    UNIT.to_vec(),
                    Some(staged_units(budget)),
                );
            }
            if let Some(p) = payer {
                tx = tx.input(p.fee.input());
            }
            if let (Some(s), Some(index)) = (seedelf, seedelf_position) {
                let budget = budgets.and_then(|b| b.spend(index)).unwrap_or(DRAFT_BUDGET);
                tx = tx.input(s.coin.input()).add_spend_redeemer(
                    s.coin.input(),
                    s.redeemer.clone(),
                    Some(staged_units(budget)),
                );
            }
            tx = tx.output(back(lovelace)?);
            // The account's change at this round's fee, which a draft's first
            // guess (0.5 ₳) may put under its least, or under nothing: it's held
            // to its least at the fee that settles (chunk 51).
            if let Some(p) = payer {
                let change = p.fee.lovelace.saturating_sub(fee + topped);
                tx = tx.output(Output::new(p.address.clone(), change));
            }
            for reference in protocol.reference_inputs() {
                tx = tx.reference_input(reference);
            }
            // The wallet contract's script, for the Seedelf UTxO.
            if seedelf.is_some() {
                tx = tx.reference_input(crate::transaction::reference_utxo(
                    config.reference.wallet_reference_utxo,
                ));
            }
            tx = protocol.with_scripts(tx);
            tx = match (payer, collateral, lent) {
                (Some(p), Some(c), _) => tx
                    .collateral_input(c.input())
                    .collateral_output(Output::new(
                        p.address.clone(),
                        c.lovelace
                            .checked_sub(fee * 3 / 2 + 1)
                            .context("The collateral can't cover this withdraw")?,
                    ))
                    .fee(fee)
                    .language_view(ScriptKind::PlutusV3, params.cost_model_v3.clone()),
                // What comes back is held to an output's least at the fee that
                // settles, below: a round's guess may be over it.
                (None, _, Some(c)) => tx
                    .collateral_input(c.coin.input())
                    .collateral_output(Output::new(
                        c.address.clone(),
                        c.coin.lovelace.saturating_sub(fee * 3 / 2),
                    ))
                    .fee(fee)
                    .language_view(ScriptKind::PlutusV3, params.cost_model_v3.clone()),
                _ => tx
                    .collateral_input(collateral_input(protocol.network_flag))
                    .collateral_output(collateral_output(
                        collateral_address(protocol.network_flag),
                        fee,
                    )?)
                    .fee(fee)
                    .language_view(ScriptKind::PlutusV3, params.cost_model_v3.clone())
                    .disclosed_signer(Hash::new(COLLATERAL_HASH)),
            };
            // The one-time key every Seedelf proof is bound to signs too.
            if let Some(s) = seedelf {
                tx = tx.disclosed_signer(Hash::new(s.signer));
            }
            let built = tx
                .build_conway_raw()
                .context("Failed To Build The Withdraw")?;
            // A key's own collateral states what it stakes (total_collateral.rs):
            // the paying account's, or the one lent to a box's own way back.
            let built = match (payer, collateral, lent) {
                (Some(_), Some(c), _) => crate::total_collateral::patch(built, c.lovelace)?,
                (None, _, Some(c)) => crate::total_collateral::patch(built, c.coin.lovelace)?,
                _ => built,
            };
            let reward = budgets.and_then(|b| b.withdraw(0)).unwrap_or(DRAFT_BUDGET);
            WithdrawZero::new(
                &protocol.mix_logic_hash,
                protocol.network_flag,
                taken,
                redeemer,
            )?
            .patch(built, units(reward), &params.cost_model_v3)
        };
    // Owner { proofs }, one Schnorr proof per box in the ledger's order.
    let prove = |tx: &BuiltTransaction| -> Result<Vec<u8>> {
        let ctx = owner_context(&tx.tx_bytes.0, &protocol.mix_box_hash)?;
        let mut proofs = Vec::with_capacity(sorted.len());
        for boxed in &sorted {
            let (a, _) = boxed.points()?;
            let proof = crypto::prove_schnorr(&a, owner, &ctx)?;
            proofs.push(constr(0, vec![bytes_data(&proof.t), bytes_data(&proof.z)]));
        }
        constr(0, vec![list(proofs)])
            .encode_fragment()
            .map_err(|e| anyhow!("{e}"))
    };
    let mut known: Vec<Resolved> = sorted.iter().map(|b| b.utxo.clone()).collect();
    if let (Some(p), Some(c)) = (payer, collateral) {
        known.push(p.fee.utxo.clone());
        known.push(c.utxo.clone());
    }
    if let Some(s) = seedelf {
        known.push(s.coin.utxo.clone());
        known.extend(eval::seedelf_references(protocol.network_flag)?);
    }
    known.extend(protocol.references.iter().cloned());
    let measure = |tx: &BuiltTransaction| -> Result<Budgets> {
        let answer = eval::evaluate(
            &tx.tx_bytes.0,
            &known,
            &params.cost_model_v3,
            protocol.network_flag,
        )?;
        let budgets = Budgets::from_ogmios(&answer)?;
        for index in &positions {
            budgets.spend(*index).context("No budget for a box")?;
        }
        if let Some(index) = seedelf_position {
            budgets
                .spend(index)
                .context("No budget for the private UTxO")?;
        }
        budgets.withdraw(0).context("No budget for mix_logic")?;
        Ok(budgets)
    };
    // A placeholder with a real proof's size, for the first build: a proof is
    // always a compressed point and 32 bytes, so no key is used on one that's
    // thrown away.
    let placeholder = {
        let one = constr(0, vec![bytes_data(&sorted[0].a), bytes_data(&[0u8; 32])]);
        constr(0, vec![list(vec![one; sorted.len()])])
            .encode_fragment()
            .map_err(|e| anyhow!("{e}"))?
    };
    // giveme.my signs, or the key of the account whose collateral goes up, and a Seedelf UTxO's one-time key too;
    // a paying account's keys sign for it.
    let signers = match paying {
        Paying::Boxes(_) => 1,
        Paying::Account(p) => p.signers,
        Paying::Seedelf(..) => 2,
    };

    // Each round's proof is new, and its scalars' sizes move the budget by a
    // hair, so the transaction declares 1% over what was measured, and is
    // priced on what it declares (which the ledger charges). A Seedelf UTxO
    // spent reads the wallet contract's script by reference too.
    let script_bytes =
        protocol.script_bytes + seedelf.map_or(0, |_| config.contract.wallet_contract_size);
    let script_fee = reference_script_fee(params, script_bytes)?;
    let mut fee = 500_000;
    let mut declared: Option<Budgets> = None;
    for _ in 0..8 {
        let unproven = stage(fee, declared.as_ref(), &placeholder)?;
        let redeemer = prove(&unproven)?;
        let tx = stage(fee, declared.as_ref(), &redeemer)?;
        let measured = measure(&tx)?;
        match &declared {
            Some(d) if d.covers(&measured) => {
                let mut charged = Vec::with_capacity(sorted.len() + 2);
                for index in &positions {
                    charged.push(d.spend(*index).context("No budget for a box")?);
                }
                if let Some(index) = seedelf_position {
                    charged.push(d.spend(index).context("No budget for the private UTxO")?);
                }
                charged.push(d.withdraw(0).context("No budget for mix_logic")?);
                let needed = price(params, signed_size(&tx, signers)?, &charged, script_fee);
                if needed <= fee && fee - needed < 5_000 {
                    if let Some(c) = lent {
                        let address = c.address.to_bech32().map_err(|e| {
                            anyhow!("The collateral's address can't be written: {e}")
                        })?;
                        crate::build::collateral_back(
                            params,
                            &address,
                            c.coin.lovelace,
                            Assets::new(),
                            fee,
                            WITHDRAW_COLLATERAL_SHORT,
                        )?;
                    }
                    let lovelace = into_register(fee)?;
                    let needs = minimum(lovelace)?;
                    if lovelace < needs {
                        if seedelf.is_some() {
                            bail!(PrivateTooSmall {
                                has: lovelace,
                                needs,
                            });
                        }
                        bail!(CantPayBack {
                            has: lovelace,
                            needs,
                        });
                    }
                    let change = match payer {
                        None => None,
                        Some(p) => Some(Coin {
                            lovelace: p
                                .fee
                                .lovelace
                                .checked_sub(fee + topped)
                                .filter(|c| *c >= least)
                                .context(
                                    "There isn't enough ADA left to pay this withdraw's fee and keep the change",
                                )?,
                            utxo: eval::resolve_outputs(&tx.tx_bytes.0)?
                                .get(1)
                                .context("The withdraw has no change")?
                                .clone(),
                        }),
                    };
                    rewards.taken(protocol);
                    return Ok(Withdraw {
                        tx,
                        fee,
                        lovelace,
                        register: destination,
                        token,
                        change,
                        taken,
                    });
                }
                // Even, so giveme.my's collateral return (5 ₳ − 3/2 × fee) is
                // whole: an odd fee left it half a lovelace short of what the
                // ledger asks, which it rounds up (InsufficientCollateral).
                fee = even(needed);
            }
            _ => declared = Some(declare(&measured)),
        }
    }
    bail!("The withdraw's fee did not settle")
}

/// Mixes one box goes through, fanned out `depth` waves deep, three wide:
/// every output of a wave is mixed again in the next, so which leaf is ours
/// stays one of `3^depth` (Lovejoin's `strategy/fanout.ts`).
pub fn mixes_per_box(depth: u32) -> usize {
    mixes_per_box_at(depth, 3)
}

/// How many boxes a mix the wallet makes may take: three, or four (chunk 34's
/// D3, a Settings option). Four fits a transaction's computation by about 1%
/// and five never does ([lovejoin-mix-width.md]).
///
/// [lovejoin-mix-width.md]: ../../../seedelf-web-wallet/docs/lovejoin-mix-width.md
pub const WIDTHS: [usize; 2] = [3, 4];

/// Whether `width` is one of [`WIDTHS`], or why not.
pub fn check_width(width: usize) -> Result<()> {
    if !WIDTHS.contains(&width) {
        bail!("A Lovejoin mix is three or four boxes wide");
    }
    Ok(())
}

/// [`mixes_per_box`] at `width` boxes a mix: `(width^depth − 1)/(width − 1)`,
/// which leaves ours one of `width^depth`. It's `1 + width + … +
/// width^(depth − 1)`, a mix for each box of the fan-out but its leaves, and
/// that's what it is for a width under 2 too, which no mix has
/// ([`check_width`]). Past what a usize counts, the most it counts, which no
/// ADA pays for: a figure for every depth and width, never a trap (chunk 51,
/// r3a#2).
pub fn mixes_per_box_at(depth: u32, width: usize) -> usize {
    match width {
        0 => usize::from(depth > 0),
        1 => usize::try_from(depth).unwrap_or(usize::MAX),
        _ => width
            .checked_pow(depth)
            .map_or(usize::MAX, |leaves| (leaves - 1) / (width - 1)),
    }
}

/// What the wallet plans on for a 3-box mix before measuring one: preprod's
/// cost 0.877 ₳, rounded up. One measured 0.82 ₳ against mainnet's scripts,
/// and 0.837 ₳ on Lovejoin v2's (web wallet chunk 44).
/// The wallet pays its mixes itself and never draws on Lovejoin's fee shards,
/// so the cap Lovejoin puts on a fee a shard pays (1 ₳ on mainnet) doesn't
/// apply.
pub const MIX_FEE_ESTIMATE: u64 = 950_000;

/// [`MIX_FEE_ESTIMATE`] for a 4-box mix: 1.214 ₳ measured on mainnet's
/// classic pool, 1.227 ₳ on a token pool and 1.230 ₳ on one on Lovejoin v2's
/// scripts (lovejoin-mix-width.md), and about a tenth more.
pub const MIX_FEE_ESTIMATE_FOUR: u64 = 1_350_000;

/// What each mix in a pool no reference carries the scripts of adds: both
/// scripts in its witnesses, 0.114 ₳ more measured on Lovejoin's preprod
/// token pool (chunk 34's groundwork), and a margin. A pool the wallet shows
/// has its scripts at the holder, so this is for a pool read otherwise.
pub const INLINE_SCRIPTS_ESTIMATE: u64 = 150_000;

/// What the wallet plans on for one of `protocol`'s mixes, `width` boxes wide.
pub fn mix_fee_estimate(protocol: &Protocol, width: usize) -> u64 {
    let mix = if width >= 4 {
        MIX_FEE_ESTIMATE_FOUR
    } else {
        MIX_FEE_ESTIMATE
    };
    if protocol.inline_scripts.is_empty() {
        mix
    } else {
        mix + INLINE_SCRIPTS_ESTIMATE
    }
}

/// What a deposit (when the chain has one) and the change the chain leaves
/// are planned on.
const DEPOSIT_RESERVE: u64 = 1_500_000;

/// What a session holds beside its boxes for its 5 ₳ collateral to be mixed
/// on its way into a 5 ₳ pool where its return goes through a chain (the
/// owner, 2026-10-23, [`collateral_tail`]): the deposit that boxes it, 0.18 ₳,
/// and its one mix under giveme.my's collateral, planned on
/// [`MIX_FEE_ESTIMATE`] and drafted at [`MIX_DRAFT_FEE`] with its change's
/// least kept. The return after them is a sweep rather than merged (the
/// collateral a merge puts up is in the box by then), whose Seedelf output
/// must hold its least, which this alone doesn't cover: on a chain, what
/// [`DEPOSIT_RESERVE`] leaves makes it up, about 0.29 ₳ over measured for one
/// box (1.6.0's release review, 323-rust#1). A return that comes back directly
/// with nothing else left to pay takes [`direct_tail_reserve`]. Set aside
/// before the session's boxes are counted; what isn't spent comes back with
/// the change.
pub const COLLATERAL_TAIL_RESERVE: u64 = 1_500_000;

/// The fee a mix is drafted at, to be measured ([`mix_with`]): its payer must
/// keep its change's least after it, so what pays a mix holds this and that.
const MIX_DRAFT_FEE: u64 = 1_000_000;

/// A collateral tail's deposit, signed: the collateral and one UTxO paying,
/// the 5 ₳ pool's reference UTxO, the box and the change. 454 bytes measured
/// (1.6.0's release review), and room for a second UTxO paying.
const TAIL_DEPOSIT_BYTES: u64 = 500;

/// The sweep after a direct return's collateral tail, signed: the mix's change
/// into one Seedelf output. 345 bytes measured.
const TAIL_SWEEP_BYTES: u64 = 400;

/// What a session holds of ADA alone beside its 5 ₳ collateral for that
/// collateral to be mixed on its way into a 5 ₳ pool ([`collateral_tail`])
/// where its return comes back directly with nothing else left at its account
/// to pay (1.6.0's release review, 323-rust#1): the deposit, the mix (planned
/// on [`MIX_FEE_ESTIMATE`], drafted at [`MIX_DRAFT_FEE`] with its change's
/// least kept), and the sweep after it, drafted at 0.2 ₳ first, whose Seedelf
/// output must hold its least. Priced from `params`, rounded up to a tenth of
/// an ADA: 2.8 ₳ at 4,310 lovelace a byte, where the least that builds is
/// 2.663 ₳ measured, and 3.6 ₳ at 6,465, where it's 3.392 ₳. Beside a UTxO
/// that carries the sweep's least, a token's, less does: 2.154 ₳ at 4,310.
pub fn direct_tail_reserve(params: &ProtocolParameters) -> Result<u64> {
    let deposit = linear_fee(params, TAIL_DEPOSIT_BYTES);
    let sweep = linear_fee(params, TAIL_SWEEP_BYTES).max(crate::build::FIRST_DRAFT_FEE);
    // The mix's change goes back to the session's own key address, whose least
    // is a base address's, as this one's.
    let change = least_change(params, &crate::address::dummy_base_address())?;
    let seedelf = crate::build::minimum_seedelf_payment(params, &Assets::new())?;
    let need = deposit + (MIX_DRAFT_FEE + change).max(MIX_FEE_ESTIMATE + sweep + seedelf);
    Ok(need.div_ceil(100_000) * 100_000)
}

/// What a Bootstrap's session, paid from the private balance, holds beside
/// [`DEPOSIT_RESERVE`] for its way back (1.6.0's release review, 318-rust#0).
/// It puts up no collateral (the owner, 2026-10-23), so its return is a sweep
/// of the deposit's change alone into the wallet contract, never merged: its
/// Seedelf output must hold its least, 1.46 ₳ at today's 4,310 lovelace a
/// byte, after the sweep's fee, about 0.17 ₳ though priced from a first draft
/// of 0.2 ₳. [`DEPOSIT_RESERVE`] less the deposit's fee (0.17 ₳ for one box,
/// 0.8 ₳ for one deposit's most of 96, about as much for a token pool's 64)
/// leaves too little for that, so this pays the rest, with about 0.5 ₳ over
/// at the largest deposit, in the classic pool or a token pool, for the
/// parameters to move. The least [`bootstrap_back_reserve`] asks for, which
/// follows the parameters past it. What the sweep doesn't spend comes back
/// with it. Never in [`funding_for`], which plans every mix and 1.5.0's seeds.
pub const BOOTSTRAP_BACK_RESERVE: u64 = 1_500_000;

/// [`BOOTSTRAP_BACK_RESERVE`] priced from `params` (1.6.0's release review,
/// bootstrap's call 1; 1.7.0), as [`direct_tail_reserve`] is: what the way
/// back's sweep needs, its Seedelf output's least and its fee as it's drafted,
/// past what [`DEPOSIT_RESERVE`] leaves after the largest deposit's fee (a
/// transaction's most, [`crate::build::MAX_TX_SIZE`]), rounded up to a tenth
/// of an ADA, and never less than [`BOOTSTRAP_BACK_RESERVE`]. 1.1 ₳ at today's
/// 4,310 lovelace a byte, so 1.5 ₳ as before; 1.8 ₳ at 6,465, where a fixed
/// 1.5 ₳ held a Bootstrap to 68 classic boxes, and 51 in a token pool, rather
/// than one deposit's most (LJTEST's own pool takes no new box there: its 2 ₳
/// boxes are under the ledger's least). [`bootstrap_most`] builds with it.
pub fn bootstrap_back_reserve(params: &ProtocolParameters) -> Result<u64> {
    // The sweep of the deposit's change into one Seedelf output: a direct tail's sweep's shape.
    let sweep = linear_fee(params, TAIL_SWEEP_BYTES).max(crate::build::FIRST_DRAFT_FEE);
    let seedelf = crate::build::minimum_seedelf_payment(params, &Assets::new())?;
    let deposit = linear_fee(params, crate::build::MAX_TX_SIZE);
    let need = (seedelf + sweep + deposit).saturating_sub(DEPOSIT_RESERVE);
    Ok((need.div_ceil(100_000) * 100_000).max(BOOTSTRAP_BACK_RESERVE))
}

/// Why a sum on a pool's box ADA is refused: it's past what a u64 holds,
/// 18.4 trillion ₳, so more than there is. A pool's box ADA is read from its
/// datum, which allows any amount up to that, and the WebAssembly build
/// didn't check overflow: unchecked, such a sum wrapped there to a small,
/// false figure, a Bootstrap of one box quoted 1.5 ₳ (1.6.0's release review,
/// 314-core#1). Since 1.7.0 the module checks core's overflow where core
/// compiles the code (Cargo.toml's `wasm-release`), so one missed would trap
/// and lock the wallet, or wrap in a small function compiled into seedelf-wasm
/// (1.7.0's release review, pr332#0). Checked here, it's refused in words.
pub const MORE_THAN_THERE_IS: &str = "These boxes cost more ADA than there is";

/// How many boxes of `per` each `spare` lovelace pays for, the deposit's
/// reserve kept back: none when a box costs more than a u64 holds.
fn affordable(spare: u64, per: Option<u64>) -> usize {
    per.filter(|per| *per > 0).map_or(0, |per| {
        usize::try_from(spare.saturating_sub(DEPOSIT_RESERVE) / per).unwrap_or(usize::MAX)
    })
}

/// What pays for `boxes` boxes of `per` each, and the deposit's reserve:
/// refused when that's more than a u64 holds ([`MORE_THAN_THERE_IS`]).
fn funding(boxes: usize, per: Option<u64>) -> Result<u64> {
    per.and_then(|per| per.checked_mul(boxes as u64))
        .and_then(|cost| cost.checked_add(DEPOSIT_RESERVE))
        .context(MORE_THAN_THERE_IS)
}

/// What a box costs at `depth`: the box, and every mix of its fan-out. None
/// past what a u64 holds.
fn per_box(depth: u32, denom: u64) -> Option<u64> {
    per_box_again(depth).and_then(|mixes| denom.checked_add(mixes))
}

/// What mixing one of the wallet's boxes again costs at `depth`: every mix of
/// its fan-out. It's in the pool already, so there's no box to pay for. None
/// past what a u64 holds.
fn per_box_again(depth: u32) -> Option<u64> {
    mixes_cost(mixes_per_box(depth), MIX_FEE_ESTIMATE)
}

/// `mixes` mixes at `each`: none past what a u64 holds.
fn mixes_cost(mixes: usize, each: u64) -> Option<u64> {
    u64::try_from(mixes).ok()?.checked_mul(each)
}

/// What paying for `boxes` boxes' mixes at `per` each and the deposit's
/// reserve takes: past what a u64 holds, the most it holds, which nothing pays.
fn again_cost(boxes: usize, per: u64) -> u64 {
    u64::try_from(boxes)
        .map_or(u64::MAX, |boxes| boxes.saturating_mul(per))
        .saturating_add(DEPOSIT_RESERVE)
}

/// [`per_box`] in `protocol`'s pool, `width` boxes a mix: its box's ADA, and
/// every mix of its fan-out at that pool's estimate. The classic pool's at
/// three is [`per_box`]'s. A token pool's token isn't counted: it's the
/// token's, not ADA. Refused past what a u64 holds ([`MORE_THAN_THERE_IS`]).
pub fn per_box_in(protocol: &Protocol, depth: u32, width: usize) -> Result<u64> {
    again_in(protocol, depth, width)
        .and_then(|mixes| protocol.denom.checked_add(mixes))
        .context(MORE_THAN_THERE_IS)
}

/// [`per_box_again`] in `protocol`'s pool, `width` boxes a mix: past what a
/// u64 holds, the most it holds, which nothing pays.
pub fn per_box_again_in(protocol: &Protocol, depth: u32, width: usize) -> u64 {
    again_in(protocol, depth, width).unwrap_or(u64::MAX)
}

/// [`per_box_again`] in `protocol`'s pool, `width` boxes a mix: none past
/// what a u64 holds.
fn again_in(protocol: &Protocol, depth: u32, width: usize) -> Option<u64> {
    mixes_cost(
        mixes_per_box_at(depth, width),
        mix_fee_estimate(protocol, width),
    )
}

/// [`boxes_affordable`] in `protocol`'s pool, `width` boxes a mix.
pub fn boxes_affordable_in(spare: u64, protocol: &Protocol, depth: u32, width: usize) -> usize {
    affordable(spare, per_box_in(protocol, depth, width).ok())
}

/// [`funding_for`] in `protocol`'s pool, `width` boxes a mix.
pub fn funding_for_in(boxes: usize, protocol: &Protocol, depth: u32, width: usize) -> Result<u64> {
    funding(boxes, per_box_in(protocol, depth, width).ok())
}

/// [`again_affordable`] in `protocol`'s pool, `width` boxes a mix.
pub fn again_affordable_in(spare: u64, protocol: &Protocol, depth: u32, width: usize) -> usize {
    affordable(spare, again_in(protocol, depth, width))
}

/// [`again_funding`] in `protocol`'s pool, `width` boxes a mix.
pub fn again_funding_in(boxes: usize, protocol: &Protocol, depth: u32, width: usize) -> u64 {
    again_cost(boxes, per_box_again_in(protocol, depth, width))
}

/// One pool's part of a chain that spans pools, as it's planned: the pool,
/// the most boxes it may take (what its pool has room for, the chain's and
/// the deposit's share), and how much of its token the UTxOs paying for the
/// deposit hold (none for an ADA pool).
#[derive(Debug, Clone)]
pub struct LegPlan<'a> {
    pub protocol: &'a Protocol,
    pub most: usize,
    pub held: u128,
}

/// How many boxes each of `legs` takes, in order, from `spare` lovelace and
/// `tokens` (what the UTxOs paying for the deposit hold besides ADA), mixed
/// `depth` waves deep, `width` boxes a mix (chunk 34's §6). Each leg takes as
/// many boxes as its token makes (`Q` each), its `most`, and the ADA left
/// allows, each box costing [`per_box_in`]; then the next takes what's left.
/// The caller lists the token pools first, so ADA boxes come from what token
/// boxes leave. Besides the deposit's reserve, the ADA keeps back the least
/// the tokens the boxes don't take need, back at `change_address` in an output
/// of their own ([`Deposit::token_change`]).
///
/// One leg in the classic pool, with no tokens, three wide, is
/// [`boxes_affordable`] exactly.
pub fn plan_across(
    params: &ProtocolParameters,
    change_address: &Address,
    spare: u64,
    tokens: &Assets,
    legs: &[LegPlan],
    depth: u32,
    width: usize,
) -> Result<Vec<usize>> {
    check_width(width)?;
    let counts = |reserve: u64| -> Vec<usize> {
        let mut left = spare
            .saturating_sub(DEPOSIT_RESERVE)
            .saturating_sub(reserve);
        legs.iter()
            .map(|leg| {
                let by_token = match &leg.protocol.token {
                    None => usize::MAX,
                    Some(t) => usize::try_from(leg.held / u128::from(t.quantity.max(1)))
                        .unwrap_or(usize::MAX),
                };
                // A box that costs more than a u64 holds is one no ADA pays
                // for (1.6.0's release review, 314-core#1).
                let Some(per) = per_box_in(leg.protocol, depth, width)
                    .ok()
                    .filter(|per| *per > 0)
                else {
                    return 0;
                };
                let n = usize::try_from(left / per)
                    .unwrap_or(usize::MAX)
                    .min(by_token)
                    .min(leg.most);
                left -= n as u64 * per;
                n
            })
            .collect()
    };
    // What the boxes leave of `tokens` when each leg takes `boxes`. A leg with
    // no box takes none of its token, which the UTxOs may not hold at all:
    // taken anyway, beside another leg's token, it failed the whole plan
    // (1.6.0's release review, 319-rust#0).
    let kept = |boxes: &[usize]| -> Result<Assets> {
        let mut kept = tokens.clone();
        for (leg, n) in legs.iter().zip(boxes) {
            if *n == 0 {
                continue;
            }
            if let Some((token, quantity)) = leg.protocol.box_value().token_total(*n)? {
                kept = kept
                    .separate(Assets::new().add(Asset::new(
                        hex::encode(token.policy),
                        hex::encode(&token.name),
                        quantity,
                    )?)?)
                    .context(
                        "The UTxOs paying for these boxes don't hold enough of a pool's token",
                    )?;
            }
        }
        Ok(kept)
    };
    if tokens.is_empty() {
        return Ok(counts(0));
    }
    // When the boxes take every token, nothing is kept back: asked first, so
    // a reserve never costs the box that takes the last of them (34e's
    // review, 8).
    let unreserved = counts(0);
    if kept(&unreserved)?.is_empty() {
        return Ok(unreserved);
    }
    // Otherwise kept back for every token they hold, which is at least what
    // the tokens left need.
    Ok(counts(crate::build::minimum_change(
        params,
        change_address,
        tokens,
    )?))
}

/// How many boxes `spare` lovelace pays for, with every mix of a `depth`-deep
/// fan-out and the deposit: none if it can't pay for one.
pub fn boxes_affordable(spare: u64, depth: u32, denom: u64) -> usize {
    affordable(spare, per_box(depth, denom))
}

/// What pays for `boxes` boxes at `depth` ([`boxes_affordable`]'s plan run
/// backwards): the boxes, every mix, and the deposit and its change. What
/// the mixes don't use comes back with the change. Refused past what a u64
/// holds ([`MORE_THAN_THERE_IS`]).
pub fn funding_for(boxes: usize, depth: u32, denom: u64) -> Result<u64> {
    funding(boxes, per_box(depth, denom))
}

/// The most boxes, of `most`, a Bootstrap paid from the private balance
/// puts into `protocol`'s pool under `params`, or none when not one fits.
/// Its mix session holds one UTxO of [`funding_for`]'s ADA at depth 0 and
/// [`bootstrap_back_reserve`], and the boxes' token, with no collateral (the
/// owner, 2026-10-23). [`DEPOSIT_RESERVE`] pays the deposit's fee, which
/// grows with the boxes (chunk 34's 34d review, 3), and what it leaves with
/// the way back's reserve pays the return, a sweep of the deposit's change
/// into the wallet contract (1.6.0's release review, 318-rust#0). Each count's
/// deposit and sweep are built ([`deposit_from`],
/// [`crate::build::external_sweep`]), never estimated, the change at a base
/// address, as long as a session's is.
pub fn bootstrap_most(
    params: &ProtocolParameters,
    protocol: &Protocol,
    network_flag: bool,
    most: usize,
) -> Result<usize> {
    bootstrap_most_from(params, protocol, network_flag, most, 1)
}

/// [`bootstrap_most`] for a session its funding paid in `inputs` UTxOs: a
/// funding in parts pays the one-time account one output a part, and the
/// deposit spends them all, each input more adding to its size and fee. The
/// same ADA and token in all, split among them, as only their number moves
/// what the deposit costs. Never more than with one ([`bootstrap_most`]):
/// the worker asks this once the parts are built and it knows their number,
/// and refuses past it before anything is sent. None for more inputs than a
/// transaction's bytes hold; at least one is asked.
pub fn bootstrap_most_from(
    params: &ProtocolParameters,
    protocol: &Protocol,
    network_flag: bool,
    most: usize,
    inputs: usize,
) -> Result<usize> {
    if inputs == 0 {
        bail!("A Bootstrap's funding pays its session at least one UTxO");
    }
    // Each input is a 32-byte hash and its index: no more fit in one transaction.
    if inputs as u64 > crate::build::MAX_TX_SIZE / 32 {
        return Ok(0);
    }
    let mut address = vec![if network_flag { 0x00 } else { 0x01 }];
    address.extend([0x5e; 56]);
    let address = Address::from_bytes(&address).map_err(|e| anyhow!("{e}"))?;
    let session = address.to_bech32().map_err(|e| anyhow!("{e}"))?;
    let config = get_config(VARIANT, network_flag)?;
    let wallet = wallet_contract(network_flag, config.contract.wallet_contract_hash);
    // One register for every box: each datum is as long as a fresh one's.
    let owner = Register::create(Scalar::from(4_242_424u64))?;
    let back = bootstrap_back_reserve(params)?;
    let fits = |boxes: usize| -> Result<bool> {
        let tokens = match protocol.box_value().token_total(boxes) {
            Ok(None) => Assets::new(),
            Ok(Some((token, quantity))) => Assets::new().add(Asset::new(
                hex::encode(token.policy),
                hex::encode(&token.name),
                quantity,
            )?)?,
            // More of the token than one output holds: no deposit of this many.
            Err(_) => return Ok(false),
        };
        // More ADA than a u64 holds: no funding pays it (1.6.0's release
        // review, 314-core#1).
        let Some(lovelace) = funding_for(boxes, 0, protocol.denom)
            .ok()
            .and_then(|f| f.checked_add(back))
        else {
            return Ok(false);
        };
        // The ADA split among the inputs, the first holding what doesn't divide and the token: each a UTxO of its
        // own, which a part's output at the account is.
        let share = lovelace / inputs as u64;
        let first = lovelace - share * (inputs as u64 - 1);
        let held: Vec<Holding> = (0..inputs)
            .map(|i| {
                let mut tx_hash = [0x5e; 32];
                tx_hash[24..].copy_from_slice(&(0x5e5e_5e5e_5e5e_5e5e ^ i as u64).to_be_bytes());
                Holding {
                    utxo: Resolved {
                        tx_hash,
                        index: 0,
                        output: Vec::new(),
                    },
                    lovelace: if i == 0 { first } else { share },
                    tokens: if i == 0 {
                        tokens.clone()
                    } else {
                        Assets::new()
                    },
                }
            })
            .collect();
        let owners = vec![owner.clone(); boxes];
        // Short of ADA, or over a transaction's size: both grow with the boxes, and with the inputs.
        let Ok(deposit) = deposit_from(params, protocol, &held, &owners, &address, 1) else {
            return Ok(false);
        };
        // Its return: the deposit's change alone (its boxes took every token), swept into the wallet contract
        // and signed by the session's key, whose Seedelf output must hold its least after the sweep's fee.
        let change = UtxoResponse {
            tx_hash: hex::encode(deposit.change.utxo.tx_hash),
            tx_index: deposit.change.utxo.index,
            address: session.clone(),
            value: deposit.change.lovelace.to_string(),
            ..Default::default()
        };
        let key = Hash::new([0x5e; 28]);
        Ok(crate::build::external_sweep(params, &[change], &owner, &wallet, key).is_ok())
    };
    if most == 0 || !fits(1)? {
        return Ok(0);
    }
    let (mut low, mut high) = (1, most);
    while low < high {
        let mid = low + (high - low).div_ceil(2);
        if fits(mid)? {
            low = mid;
        } else {
            high = mid - 1;
        }
    }
    Ok(low)
}

/// How many of the wallet's boxes `spare` lovelace mixes again at `depth`
/// ([`again`]): none if it can't pay for one's mixes, or there are none, at
/// depth 0 (chunk 51, r3a#2).
pub fn again_affordable(spare: u64, depth: u32) -> usize {
    affordable(spare, per_box_again(depth))
}

/// What pays for mixing `boxes` of the wallet's boxes again at `depth`
/// ([`again_affordable`]'s plan run backwards): every mix, and the change the
/// last one leaves, which comes back. Past what a u64 holds, the most it
/// holds, which nothing pays.
pub fn again_funding(boxes: usize, depth: u32) -> u64 {
    again_cost(boxes, per_box_again(depth).unwrap_or(u64::MAX))
}

/// What pays for a chain: the key account's ADA-only `coins`, its
/// `collateral` (never spent by the chain), and its `address` for change.
/// The deposit is signed by `deposit_signers` keys (the coins'), each mix by
/// `mix_signers` (the change's and the collateral's).
#[derive(Debug, Clone)]
pub struct Funding {
    pub coins: Vec<Coin>,
    /// What every mix puts up. None only for a seed (depth 0), which makes no
    /// mixes and so spends no script: [`fan_out`] never runs, so never reads it.
    pub collateral: Option<Coin>,
    pub address: Address,
    pub deposit_signers: usize,
    pub mix_signers: usize,
}

/// A transaction of a chain, in the order it's sent.
#[derive(Debug, Clone)]
pub struct ChainTx {
    /// `deposit` or `mix`.
    pub kind: &'static str,
    pub tx: BuiltTransaction,
    pub fee: u64,
    /// What a mix took from `mix_logic`'s reward account ([`Mix::taken`]).
    pub taken: u64,
}

/// A chain through Lovejoin: its transactions in order, our boxes at the
/// end of it, and the payer's last change.
#[derive(Debug, Clone)]
pub struct Chain {
    pub txs: Vec<ChainTx>,
    pub leaves: Vec<PoolBox>,
    pub change: Coin,
    /// The tokens the deposit's boxes didn't take ([`Deposit::token_change`]).
    pub token_change: Vec<Holding>,
}

/// Builds a whole chain before any of it is sent: a deposit of one box per
/// register in `owners` from `coins`, then each box fanned out `depth` waves
/// deep with fresh boxes drawn at random from `pool` (never one twice). Each
/// wave's mixes go in a random order, so the order doesn't point at our
/// branch. Every transaction pays from the one before's change; the
/// collateral is never spent. Each is measured against the scripts. Its
/// first mix takes what `rewards` holds for the pool ([`Rewards`]).
pub fn chain(
    params: &ProtocolParameters,
    protocol: &Protocol,
    funding: &Funding,
    owners: &[Register],
    depth: u32,
    pool: &[PoolBox],
    rewards: &mut Rewards,
) -> Result<Chain> {
    chain_from(params, protocol, funding, &[], owners, depth, pool, rewards)
}

/// [`chain`] whose deposit spends `tokens` too, UTxOs of the same account
/// holding a token pool's token: its boxes take `Q` each, and what they
/// don't take is [`Chain::token_change`]. The mixes are paid from ADA alone,
/// as ever.
#[allow(clippy::too_many_arguments)]
pub fn chain_from(
    params: &ProtocolParameters,
    protocol: &Protocol,
    funding: &Funding,
    tokens: &[Holding],
    owners: &[Register],
    depth: u32,
    pool: &[PoolBox],
    rewards: &mut Rewards,
) -> Result<Chain> {
    let leg = Leg {
        protocol,
        owners,
        pool,
    };
    chain_across(params, funding, tokens, &[leg], depth, 3, rewards)
}

/// One pool's part of a chain that spans pools: the pool, a register for each
/// box it gets, and its boxes a fan-out may draw from.
#[derive(Debug, Clone, Copy)]
pub struct Leg<'a> {
    pub protocol: &'a Protocol,
    pub owners: &'a [Register],
    pub pool: &'a [PoolBox],
}

/// [`chain_from`] across pools, `width` boxes a mix (chunk 34's §6 and D3):
/// one deposit of every leg's boxes ([`deposit_across`]), then each leg's
/// boxes fanned out in its own pool, a leg at a time, every mix paid from the
/// one before's change. [`Chain::leaves`] are in the legs' order: each of a
/// leg's boxes ends as one leaf, so a leg's leaves are as many as its owners.
/// One leg three wide is [`chain_from`] exactly. Each leg's first mix takes
/// what `rewards` holds for its pool, and the chain's last change carries it.
pub fn chain_across(
    params: &ProtocolParameters,
    funding: &Funding,
    tokens: &[Holding],
    legs: &[Leg],
    depth: u32,
    width: usize,
    rewards: &mut Rewards,
) -> Result<Chain> {
    check_width(width)?;
    let Funding {
        coins,
        collateral,
        address,
        deposit_signers,
        mix_signers,
    } = funding;
    let fresh = legs
        .iter()
        .map(|leg| fresh_for(leg.owners.len(), depth, width, leg.pool, &[]))
        .collect::<Result<Vec<_>>>()?;
    let mut inputs: Vec<Holding> = coins.iter().map(Holding::from).collect();
    inputs.extend(tokens.iter().cloned());
    let parts: Vec<(&Protocol, &[Register])> =
        legs.iter().map(|leg| (leg.protocol, leg.owners)).collect();
    let deposit = deposit_across(params, &parts, &inputs, address, *deposit_signers)?;
    // A mix needs collateral; a seed makes none, so it may go without.
    if depth > 0 && collateral.is_none() {
        bail!("A chain that mixes needs collateral");
    }
    let mut txs = vec![ChainTx {
        kind: "deposit",
        tx: deposit.tx,
        fee: deposit.fee,
        taken: 0,
    }];
    let mut leaves = Vec::new();
    let mut change = deposit.change;
    let mut boxes = deposit.boxes.into_iter();
    for (leg, fresh) in legs.iter().zip(fresh) {
        let start: Vec<PoolBox> = boxes.by_ref().take(leg.owners.len()).collect();
        let payer = Payer {
            fee: change,
            collateral: collateral.clone(),
            address: address.clone(),
            signers: *mix_signers,
        };
        let fanned = fan_out(
            params,
            leg.protocol,
            start,
            &payer,
            depth,
            width,
            fresh,
            rewards,
        )?;
        txs.extend(fanned.txs);
        leaves.extend(fanned.leaves);
        change = fanned.change;
    }
    Ok(Chain {
        txs,
        leaves,
        change,
        token_change: deposit.token_change,
    })
}

/// The wallet's own `boxes`, in the pool already, fanned out again `depth`
/// waves deep with fresh boxes from `pool`, as [`chain`] fans out a
/// deposit's: every output of each wave mixed again in the next, in a random
/// order. There's no deposit: the first mix pays from `payer.fee`, and each
/// after from the one before's change; the collateral is never spent. For a
/// chain cut short, or boxes that haven't moved since. Its first mix takes
/// what `rewards` holds for the pool.
pub fn again(
    params: &ProtocolParameters,
    protocol: &Protocol,
    payer: &Payer,
    boxes: &[PoolBox],
    depth: u32,
    pool: &[PoolBox],
    rewards: &mut Rewards,
) -> Result<Chain> {
    again_at(params, protocol, payer, boxes, depth, 3, pool, rewards)
}

/// [`again`], `width` boxes a mix (chunk 34's D3).
#[allow(clippy::too_many_arguments)]
pub fn again_at(
    params: &ProtocolParameters,
    protocol: &Protocol,
    payer: &Payer,
    boxes: &[PoolBox],
    depth: u32,
    width: usize,
    pool: &[PoolBox],
    rewards: &mut Rewards,
) -> Result<Chain> {
    check_width(width)?;
    if boxes.is_empty() {
        bail!("There's no box to mix again");
    }
    let fresh = fresh_for(boxes.len(), depth, width, pool, boxes)?;
    fan_out(
        params,
        protocol,
        boxes.to_vec(),
        payer,
        depth,
        width,
        fresh,
        rewards,
    )
}

/// A session's collateral, mixed once (the owner, 2026-10-23): the deposit
/// that puts it into a box once its chain's mixes no longer need it, and the
/// mix that moves that box under giveme.my's collateral ([`collateral_mix`]).
#[derive(Debug, Clone)]
pub struct Tail {
    pub deposit: Deposit,
    pub mix: Mix,
    /// The box the mix made of ours.
    pub leaf: PoolBox,
}

/// Puts `coins` (the session's collateral, and the change that pays) into one
/// box under `owner` at `protocol`'s `mix_box`, the rest back to `address` as
/// change, then mixes that box once ([`collateral_mix`]). Both are measured
/// before either is on chain, as a chain's transactions are. `pool` is the
/// pool's boxes the mix may draw from: never the wallet's own, nor any its
/// chain drew, which the caller leaves out. The mix takes what `rewards`
/// still holds for the pool: nothing once the chain before it mixed there.
#[allow(clippy::too_many_arguments)]
pub fn collateral_tail(
    params: &ProtocolParameters,
    protocol: &Protocol,
    coins: &[Coin],
    owner: &Register,
    pool: &[PoolBox],
    address: &Address,
    signers: usize,
    rewards: &mut Rewards,
) -> Result<Tail> {
    let deposit = deposit(
        params,
        protocol,
        coins,
        std::slice::from_ref(owner),
        address,
        signers,
    )?;
    let boxed = deposit
        .boxes
        .first()
        .context("The collateral's deposit made no box")?;
    let (mix, leaf) = collateral_mix(
        params,
        protocol,
        boxed,
        &deposit.change,
        pool,
        address,
        signers,
        rewards,
    )?;
    Ok(Tail { deposit, mix, leaf })
}

/// Mixes `boxed` once, three wide, with two boxes drawn at random from `pool`
/// (never `boxed` itself), paid from `fee`, its change back to `address`,
/// under giveme.my's collateral ([`mix_giveme`]): a session's collateral has
/// gone into `boxed`, so nothing else of the session's can be put up. Built
/// again with fresh draws when one drawn before is spent by the time it goes.
/// Returns the mix and the box it made of `boxed`. It takes what `rewards`
/// holds for the pool into its change.
#[allow(clippy::too_many_arguments)]
pub fn collateral_mix(
    params: &ProtocolParameters,
    protocol: &Protocol,
    boxed: &PoolBox,
    fee: &Coin,
    pool: &[PoolBox],
    address: &Address,
    signers: usize,
    rewards: &mut Rewards,
) -> Result<(Mix, PoolBox)> {
    let fresh = fresh_for(1, 1, 3, pool, std::slice::from_ref(boxed))?;
    let mut boxes = vec![boxed.clone()];
    boxes.extend(fresh.into_iter().take(2));
    let payer = Payer {
        fee: fee.clone(),
        collateral: None,
        address: address.clone(),
        signers,
    };
    let mix = mix_giveme(params, protocol, &boxes, &payer, rewards)?;
    let leaf = mix.outputs[mix.moved_to[0]].clone();
    Ok((mix, leaf))
}

/// Lovejoin's pool has too few boxes to mix with for a fan-out: `have`
/// boxes that aren't ours, where it takes `needed`. Its own type, so a
/// caller can tell it from a build that failed (`downcast_ref`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PoolShort {
    pub have: usize,
    pub needed: usize,
}

impl std::fmt::Display for PoolShort {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Lovejoin's pool has {} boxes to mix with, and this needs {}",
            self.have, self.needed
        )
    }
}

impl std::error::Error for PoolShort {}

/// The pool's boxes a fan-out of `trees` boxes at `depth`, `width` boxes a
/// mix, draws from, in a random order, `ours` left out: `width − 1` for every
/// mix, never one twice. Too few is a [`PoolShort`].
fn fresh_for(
    trees: usize,
    depth: u32,
    width: usize,
    pool: &[PoolBox],
    ours: &[PoolBox],
) -> Result<Vec<PoolBox>> {
    // Depth 0 is a seed: the deposit alone, with no mixes, so it needs no
    // other boxes and works on an empty pool. It hides nothing of its own;
    // it puts boxes in for other people to mix with, which is the only way a
    // pool can start (the wallet's own boxes never count towards its floor).
    if !(0..=3).contains(&depth) {
        bail!("The fan-out is 0 to 3 waves deep");
    }
    // Its callers check the width first; `width − 1` is held to it here too
    // (chunk 51, r3a#2).
    check_width(width)?;
    let mut fresh: Vec<PoolBox> = pool
        .iter()
        .filter(|b| !ours.iter().any(|o| o.utxo == b.utxo))
        .cloned()
        .collect();
    let needed = trees * mixes_per_box_at(depth, width) * (width - 1);
    if fresh.len() < needed {
        return Err(PoolShort {
            have: fresh.len(),
            needed,
        }
        .into());
    }
    shuffle(&mut fresh);
    Ok(fresh)
}

/// Fans each of `start` (all ours) out `depth` waves deep, `width` boxes a
/// mix, with boxes from `fresh`, each wave's mixes in a random order so the
/// order doesn't point at our branch. The first mix pays from `payer.fee`;
/// each after from the one before's change. The first takes what `rewards`
/// holds for the pool, which each change after carries on.
#[allow(clippy::too_many_arguments)]
fn fan_out(
    params: &ProtocolParameters,
    protocol: &Protocol,
    start: Vec<PoolBox>,
    payer: &Payer,
    depth: u32,
    width: usize,
    mut fresh: Vec<PoolBox>,
    rewards: &mut Rewards,
) -> Result<Chain> {
    let mut txs = Vec::new();
    let mut change = payer.fee.clone();
    let mut ours: Vec<PoolBox> = start.clone();
    // Every box of every tree in this wave; ours are among them.
    let mut wave: Vec<PoolBox> = start;
    for _ in 0..depth {
        shuffle(&mut wave);
        let mut next = Vec::with_capacity(wave.len() * width);
        let mut ours_next = Vec::new();
        for boxed in &wave {
            let mut inputs = vec![boxed.clone()];
            for _ in 1..width {
                inputs.push(fresh.pop().expect("counted by fresh_for"));
            }
            let paying = Payer {
                fee: change.clone(),
                ..payer.clone()
            };
            let mixed = mix(params, protocol, &inputs, &paying, rewards)?;
            if ours.contains(boxed) {
                ours_next.push(mixed.outputs[mixed.moved_to[0]].clone());
            }
            change = mixed.change.clone();
            next.extend(mixed.outputs.iter().cloned());
            txs.push(ChainTx {
                kind: "mix",
                tx: mixed.tx,
                fee: mixed.fee,
                taken: mixed.taken,
            });
        }
        ours = ours_next;
        wave = next;
    }
    Ok(Chain {
        txs,
        leaves: ours,
        change,
        token_change: Vec::new(),
    })
}

/// Shuffles in place, uniformly (Fisher–Yates). A Seedelf spend's outputs
/// go in this order too ([`crate::build::ScriptSpend`]).
pub(crate) fn shuffle<T>(items: &mut [T]) {
    for i in (1..items.len()).rev() {
        let j = (OsRng.next_u64() % (i as u64 + 1)) as usize;
        items.swap(i, j);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    /// Preprod's parameters at epoch 315, with its V3 cost model.
    fn params() -> ProtocolParameters {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/eval-preprod.json")).unwrap();
        let seedelf = fixture["cases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"].as_str().unwrap().starts_with("seedelf spend"))
            .unwrap();
        ProtocolParameters::from_koios(&json!({
            "min_fee_a": 44, "min_fee_b": 155381, "coins_per_utxo_size": "4310",
            "key_deposit": "2000000", "price_mem": 0.0577, "price_step": 0.0000721,
            "min_fee_ref_script_cost_per_byte": 15,
            "cost_models": { "PlutusV3": seedelf["cost_model_v3"] },
        }))
        .unwrap()
    }

    /// Chunk 51, t1c#15: a withdraw is returned only from a round whose
    /// declared budgets cover what that round's scripts used. Each round's
    /// proof is new, so its measure moves by a hair, which declaring 1% over
    /// the round before covers. Declared short of it here instead, no round
    /// covers, and no withdraw comes back, where one declaring less than it
    /// uses would fail its scripts on chain and lose the collateral.
    #[test]
    fn a_withdraw_declaring_less_than_its_scripts_use_is_never_returned() {
        let params = params();
        let protocol = Protocol::of(true).unwrap();
        let sk = Scalar::from(31_415u64);
        let mut address = vec![0x60];
        address.extend([0x55; 28]);
        let address = Address::from_bytes(&address).unwrap();
        let coin = Coin {
            utxo: Resolved {
                tx_hash: [0x55; 32],
                index: 0,
                output: Output::new(address.clone(), 50_000_000)
                    .build_babbage_raw()
                    .unwrap()
                    .encode_fragment()
                    .unwrap(),
            },
            lovelace: 50_000_000,
        };
        let owner = Register::create(sk).unwrap();
        let owners = vec![owner.clone().rerandomize().unwrap()];
        let boxes = deposit(&params, &protocol, &[coin], &owners, &address, 1)
            .unwrap()
            .boxes;
        let destination = || owner.clone().rerandomize().unwrap();
        let back = |declare: &dyn Fn(&Budgets) -> Budgets| {
            withdraw_declaring(
                &params,
                &protocol,
                &boxes,
                &sk,
                destination(),
                Paying::Boxes(None),
                &mut Rewards::none(),
                declare,
            )
            .map(|w| w.fee)
        };
        assert!(back(&|measured| measured.with_margin(1)).is_ok());
        let short = |measured: &Budgets| {
            let lowered = |purpose: &str, budget: Option<Budget>, index: u64| {
                budget.map(|b| {
                    json!({
                        "validator": { "purpose": purpose, "index": index },
                        "budget": {
                            "memory": b.mem - b.mem.div_ceil(100),
                            "cpu": b.steps - b.steps.div_ceil(100),
                        },
                    })
                })
            };
            let rows: Vec<Value> = (0..8)
                .flat_map(|i| {
                    [
                        lowered("spend", measured.spend(i), i),
                        lowered("withdraw", measured.withdraw(i), i),
                    ]
                })
                .flatten()
                .collect();
            Budgets::from_ogmios(&json!({ "result": rows })).unwrap()
        };
        let refused = back(&short);
        assert!(
            matches!(&refused, Err(e) if e.to_string().contains("did not settle")),
            "{refused:?}"
        );
    }

    /// Chunk 51, r3a#1's class: the box reader on its own takes exactly the
    /// spellings the node reads as `Constr 0 [a, b]`
    /// (`tests/fixtures/lovejoin-box-spellings.json`, cardano-cli's
    /// verdicts), as seedelf-data's `is_mix_datum` does. `PoolBox::from_row`
    /// refuses a general form's pair of three anyway, as it resolves the row
    /// (`eval::refusal`), but Pallas reads one as a pair of two:
    /// `Constr::decode` reads the pair's head but not its length, and
    /// `decode_fragment` leaves whatever comes after.
    #[test]
    fn the_box_reader_takes_exactly_the_spellings_the_node_reads_as_a_box() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/lovejoin-box-spellings.json"
        ))
        .unwrap();
        let point = |key: &str| -> [u8; 48] {
            hex::decode(fixture[key].as_str().unwrap())
                .unwrap()
                .try_into()
                .unwrap()
        };
        let the_box = (point("a"), point("b"));
        let wrong: Vec<String> = fixture["spellings"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| {
                let datum = hex::decode(s["hex"].as_str().unwrap()).unwrap();
                parse_mix_datum(&datum) != (s["node"] == "constr0_ab").then_some(the_box)
            })
            .map(|s| format!("{} (the node's {})", s["name"], s["node"]))
            .collect();
        assert!(
            wrong.is_empty(),
            "{} read otherwise: {}",
            wrong.len(),
            wrong.join(", ")
        );
    }
}
