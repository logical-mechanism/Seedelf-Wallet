//! What `signScriptSpendOwn` refuses (chunk 58; 1.11.0's release review, rust#1 and rust#4): the public account's key signs
//! beside the one-time key only a transaction whose one collateral is the set-aside UTxO, which it doesn't spend,
//! whose inputs are all a contract's (each carries a spend redeemer, which the ledger refuses on a key's UTxO), and
//! that doesn't list the account's key. So the account's signature moves nothing of the account's but that
//! collateral. The transactions here are built by hand: the wallet's own builders can't make the refused ones.

use pallas_addresses::Address;
use pallas_crypto::hash::{Hash, Hasher};
use pallas_traverse::MultiEraTx;
use pallas_txbuilder::{BuildConway, ExUnits, Input, Output, ScriptKind, StagingTransaction};
use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_crypto::derivation::seedelf_key_v1;
use seedelf_koios::koios::UtxoResponse;
use seedelf_wasm::api::{self, PathedUtxo, SignOwnRequest};
use serde_json::Value;

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/// The set-aside UTxO's transaction id: `5a` × 32, index 0 (as own_collateral_test.rs).
const SET_ASIDE: u8 = 0x5a;
/// The seed of the one-time key the "wallet's" transaction lists.
const SEED: [u8; 32] = [0x11; 32];

fn fixture(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn sk() -> blstrs::Scalar {
    seedelf_key_v1(PHRASE, 0).unwrap()
}

fn public() -> CardanoAccount {
    CardanoAccount::from_phrase(PHRASE, 0).unwrap()
}

/// The account's receive address 0/0 on preprod, a base address.
fn home() -> String {
    public()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap()
}

/// The 15-word vector phrase's receive address: someone else's.
fn theirs() -> Address {
    let bech32 = fixture("../../seedelf-crypto/tests/vectors/cardano_account.json")["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 15)
        .unwrap()["preprod"]["receive_0"]
        .as_str()
        .unwrap()
        .to_string();
    Address::from_bech32(&bech32).unwrap()
}

/// The set-aside 5 ₳ at 0/0, with its key's path, as the worker sends it.
fn set_aside() -> PathedUtxo {
    PathedUtxo {
        utxo: UtxoResponse {
            tx_hash: hex::encode([SET_ASIDE; 32]),
            tx_index: 0,
            address: home(),
            value: "5000000".into(),
            asset_list: Some(Vec::new()),
            ..Default::default()
        },
        role: 0,
        index: 0,
    }
}

fn one_time() -> Hash<28> {
    Hasher::<224>::hash(api::one_time_key(&sk(), &SEED).public_key().as_ref())
}

fn account_key() -> Hash<28> {
    public().key_hash(Role::Receive, 0).unwrap()
}

/// A transaction spending `inputs` (each `#0`, with a spend redeemer of its own where its flag says it's a
/// contract's), putting up `collateral` (each `#0`), listing `signers`, paying 1,000 ₳ to someone else.
fn transaction(inputs: &[(u8, bool)], collateral: &[u8], signers: &[Hash<28>]) -> String {
    let mut tx = StagingTransaction::new();
    for (i, script) in inputs {
        let input = Input::new(Hash::new([*i; 32]), 0);
        tx = tx.input(input.clone());
        if *script {
            // Constr 0 []: any redeemer does, the signer reads only that there is one.
            tx = tx.add_spend_redeemer(
                input,
                vec![0xd8, 0x79, 0x80],
                Some(ExUnits { mem: 1, steps: 1 }),
            );
        }
    }
    for c in collateral {
        tx = tx.collateral_input(Input::new(Hash::new([*c; 32]), 0));
    }
    for s in signers {
        tx = tx.disclosed_signer(*s);
    }
    let built = tx
        .output(Output::new(theirs(), 1_000_000_000))
        .fee(200_000)
        .language_view(ScriptKind::PlutusV3, vec![1, 2, 3])
        .build_conway_raw()
        .unwrap();
    hex::encode(&built.tx_bytes.0)
}

/// A Seedelf UTxO stands in: a stranger's outpoint with a spend redeemer.
const SEEDELF: (u8, bool) = (0x77, true);

fn sign(tx_cbor: String) -> anyhow::Result<api::SignResult> {
    api::sign_script_spend_own(
        sk(),
        &public(),
        SignOwnRequest {
            network: "preprod".into(),
            tx_cbor,
            seed: hex::encode(SEED),
            collateral: set_aside(),
        },
    )
}

/// `5b…#0` stands for another of the account's UTxOs at 0/0, the same payment key as the set-aside: 1,000 ₳ the
/// account holds. A transaction spending it beside a Seedelf UTxO lists the wallet's one-time key, puts up the
/// set-aside alone, doesn't spend it and doesn't list the account's key: before 1.11.0's release review it was signed, and
/// the account's witness is the one the ledger needs to spend `5b…#0`.
#[test]
fn the_accounts_key_signs_nothing_that_spends_a_keys_utxo() {
    for inputs in [vec![SEEDELF, (0x5b, false)], vec![(0x5b, false)]] {
        let err = sign(transaction(&inputs, &[SET_ASIDE], &[one_time()]))
            .unwrap_err()
            .to_string();
        assert!(err.contains("isn't a contract's"), "{err}");
    }
}

#[test]
fn each_refusal_of_signing_with_the_accounts_collateral_is_held() {
    // The control: the wallet's own shape is signed, by both keys, with its hash unchanged.
    let cbor = transaction(&[SEEDELF], &[SET_ASIDE], &[one_time()]);
    let hash = hex::encode(
        MultiEraTx::decode(&hex::decode(&cbor).unwrap())
            .unwrap()
            .hash(),
    );
    let signed = sign(cbor).unwrap();
    assert_eq!(signed.tx_hash, hash);
    let bytes = hex::decode(&signed.tx_cbor).unwrap();
    assert_eq!(
        MultiEraTx::decode(&bytes).unwrap().vkey_witnesses().len(),
        2
    );

    // The set-aside spent as well as put up.
    let err = sign(transaction(
        &[SEEDELF, (SET_ASIDE, true)],
        &[SET_ASIDE],
        &[one_time()],
    ))
    .unwrap_err()
    .to_string();
    assert!(
        err.contains("spends the account's set-aside collateral"),
        "{err}"
    );

    // The account's key listed as a required signer (a Plutus script would read it in extra_signatories).
    let err = sign(transaction(
        &[SEEDELF],
        &[SET_ASIDE],
        &[one_time(), account_key()],
    ))
    .unwrap_err()
    .to_string();
    assert!(err.contains("more than its collateral"), "{err}");

    // A second collateral beside the set-aside.
    let err = sign(transaction(&[SEEDELF], &[SET_ASIDE, 0x5c], &[one_time()]))
        .unwrap_err()
        .to_string();
    assert!(err.contains("isn't the account's set-aside"), "{err}");

    // No collateral at all.
    let err = sign(transaction(&[SEEDELF], &[], &[one_time()]))
        .unwrap_err()
        .to_string();
    assert!(err.contains("isn't the account's set-aside"), "{err}");

    // Not this wallet's one-time key.
    let err = sign(transaction(&[SEEDELF], &[SET_ASIDE], &[Hash::new([9; 28])]))
        .unwrap_err()
        .to_string();
    assert!(err.contains("wasn't built with that one-time key"), "{err}");
}
