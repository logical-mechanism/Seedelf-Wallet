//! Chunk 58a: a private spend with the public account's set-aside collateral in place of giveme.my's, Settings'
//! "your account's" choice. Each builder of a Seedelf script spend takes `ownCollateral`, puts it up, asks giveme.my's
//! key for no signature, and is measured in the wallet as it will be sent; `signScriptSpendOwn` signs it at Send with
//! the one-time key and the account's key, for that spend alone. The Lovejoin withdraws' are in `lovejoin_test.rs`.

use pallas_crypto::hash::{Hash, Hasher};
use pallas_crypto::key::ed25519::{PublicKey, Signature};
use pallas_traverse::MultiEraTx;
use seedelf_core::build;
use seedelf_core::constants::COLLATERAL_HASH;
use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_crypto::derivation::seedelf_key_v1;
use seedelf_koios::koios::{ProtocolParameters, UtxoResponse};
use seedelf_wasm::api::{self, PathedUtxo, SignOwnRequest};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
/// The set-aside UTxO's transaction id: `5a` × 32.
const SET_ASIDE: u8 = 0x5a;

fn fixture(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn params() -> Value {
    fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
}

fn sk() -> blstrs::Scalar {
    seedelf_key_v1(PHRASE, 0).unwrap()
}

/// The phrase's public account, whose collateral goes up.
fn public() -> CardanoAccount {
    CardanoAccount::from_phrase(PHRASE, 0).unwrap()
}

/// The phrase's synthetic contract UTxOs: 25 ADA, 3 ADA with a token, and one holding a Seedelf.
fn owned() -> Vec<Value> {
    fixture("../extension/tests/fixtures/owned-utxos.json")["owned_utxos"]
        .as_array()
        .unwrap()
        .clone()
}

/// The 15-word vector phrase's receive address: someone else's.
fn theirs() -> String {
    fixture("../../seedelf-crypto/tests/vectors/cardano_account.json")["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["account"] == 0 && v["phrase"].as_str().unwrap().split(' ').count() == 15)
        .unwrap()["preprod"]["receive_0"]
        .as_str()
        .unwrap()
        .to_string()
}

/// A UTxO of `lovelace` at `address`, as Koios lists it.
fn row(tx: u8, address: &str, lovelace: u64, tokens: Value) -> Value {
    json!({
        "tx_hash": hex::encode([tx; 32]), "tx_index": 0, "address": address, "value": lovelace.to_string(),
        "stake_address": null, "payment_cred": "", "epoch_no": 0, "block_height": 0, "block_time": 0,
        "datum_hash": null, "inline_datum": null, "reference_script": null, "asset_list": tokens, "is_spent": false,
    })
}

/// The account's receive address `0/0` on preprod.
fn home() -> String {
    public()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap()
}

/// The set-aside collateral, as the worker sends it: a UTxO of the account's with its key's path.
fn set_aside(lovelace: u64) -> Value {
    json!({ "utxo": row(SET_ASIDE, &home(), lovelace, json!([])), "role": 0, "index": 0 })
}

fn parse<T: DeserializeOwned>(v: Value) -> T {
    serde_json::from_value(v).unwrap()
}

/// Each builder's request, as the worker writes it, with `own` as its `ownCollateral` (none: giveme.my's).
fn requests(own: Option<Value>) -> Vec<(&'static str, Value)> {
    let utxos = owned();
    let recorded = fixture("../extension/tests/fixtures/transfer-preprod.json");
    let mut all = vec![
        (
            "mint",
            json!({ "network": "preprod", "params": params(), "utxos": utxos[..2], "label": "own" }),
        ),
        (
            "transfer",
            json!({ "network": "preprod", "params": params(), "utxos": utxos[..1], "payments": [{
                "to": recorded["to"], "recipient": recorded["recipient"], "lovelace": "2000000", "tokens": [],
            }]}),
        ),
        (
            "withdraw",
            json!({ "network": "preprod", "params": params(), "utxos": utxos[..1], "payments": [{
                "to": theirs(), "lovelace": "2000000", "tokens": [],
            }]}),
        ),
        (
            "remove",
            json!({ "network": "preprod", "params": params(), "utxo": utxos[2], "to": theirs() }),
        ),
    ];
    if let Some(own) = own {
        for (_, r) in &mut all {
            r["ownCollateral"] = own.clone();
        }
    }
    all
}

/// What `kind`'s builder makes of `request`, as JSON.
fn build(kind: &str, request: Value) -> anyhow::Result<Value> {
    let sk = sk();
    Ok(match kind {
        "mint" => serde_json::to_value(api::build_mint(sk, parse(request))?)?,
        "transfer" => serde_json::to_value(api::build_transfer(sk, parse(request))?)?,
        "withdraw" => serde_json::to_value(api::build_withdraw(sk, parse(request))?)?,
        "remove" => serde_json::to_value(api::build_remove(sk, parse(request))?)?,
        "transfer parts" => {
            serde_json::to_value(&api::build_transfer_parts(sk, parse(request))?[0])?
        }
        "withdraw parts" => {
            serde_json::to_value(&api::build_withdraw_parts(sk, parse(request))?[0])?
        }
        other => panic!("no builder {other}"),
    })
}

fn one_time_hash(seed: &str) -> Hash<28> {
    let seed: [u8; 32] = hex::decode(seed).unwrap().try_into().unwrap();
    Hasher::<224>::hash(api::one_time_key(&sk(), &seed).public_key().as_ref())
}

fn fee(built: &Value, part: &str) -> u64 {
    built["fee"][part].as_str().unwrap().parse().unwrap()
}

fn sign(built: &Value, collateral: Value) -> anyhow::Result<api::SignResult> {
    api::sign_script_spend_own(
        sk(),
        &public(),
        SignOwnRequest {
            network: "preprod".into(),
            tx_cbor: built["txCbor"].as_str().unwrap().into(),
            seed: built["seed"].as_str().unwrap().into(),
            collateral: parse::<PathedUtxo>(collateral),
        },
    )
}

/// `built` puts up the set-aside 5 ₳, which comes back less 3/2 of its fee, asks only the one-time key's signature
/// of the body, and, signed at Send by that key and the account's, pays the fee the ledger asks of its signed bytes.
fn puts_up_the_accounts(kind: &str, built: &Value) {
    let bytes = hex::decode(built["txCbor"].as_str().unwrap()).unwrap();
    let ours = (Hash::new([SET_ASIDE; 32]), 0);
    let (collateral, inputs) = build::collateral_and_inputs(&bytes).unwrap();
    assert_eq!(collateral, vec![ours], "{kind}");
    assert!(!inputs.contains(&ours), "{kind}");
    // giveme.my's key is no required signer: the one-time key alone.
    let seed = built["seed"].as_str().unwrap();
    assert_eq!(
        build::required_signers(&bytes).unwrap(),
        vec![one_time_hash(seed)],
        "{kind}"
    );
    let tx = MultiEraTx::decode(&bytes).unwrap();
    let total = fee(built, "total");
    assert_eq!(tx.fee(), Some(total), "{kind}");
    let back = tx.collateral_return().expect("a collateral return");
    assert_eq!(
        back.address().unwrap().to_bech32().unwrap(),
        home(),
        "{kind}"
    );
    assert_eq!(back.value().coin(), 5_000_000 - total * 3 / 2, "{kind}");
    // And the body states what that collateral stakes, 3/2 of the fee: so the ledger refuses the transaction, before
    // any script runs, if the UTxO holds anything but the 5 ₳ the wallet was told (core's total_collateral.rs;
    // 1.11.0's release review, three lenses). Without it, the ledger took whatever the UTxO really held less the return.
    assert_eq!(tx.total_collateral(), Some(total * 3 / 2), "{kind}");

    let signed = sign(built, set_aside(5_000_000)).unwrap();
    assert_eq!(signed.tx_hash, built["txHash"].as_str().unwrap(), "{kind}");
    let signed = hex::decode(&signed.tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&signed).unwrap();
    let account_key = public()
        .private_key(Role::Receive, 0)
        .unwrap()
        .to_ed25519_private_key()
        .public_key();
    let seed: [u8; 32] = hex::decode(seed).unwrap().try_into().unwrap();
    let one_time = api::one_time_key(&sk(), &seed).public_key();
    let mut keys: Vec<[u8; 32]> = Vec::new();
    for w in tx.vkey_witnesses() {
        let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
        let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
        assert!(
            PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)),
            "{kind}"
        );
        keys.push(key);
    }
    keys.sort();
    let mut expected: Vec<[u8; 32]> = vec![
        account_key.as_ref().try_into().unwrap(),
        one_time.as_ref().try_into().unwrap(),
    ];
    expected.sort();
    assert_eq!(keys, expected, "{kind}");
    // Its fee pays for both signatures: the ledger's price of the signed bytes, its scripts and their references.
    let pp = ProtocolParameters::from_koios(&params()).unwrap();
    let asked = build::linear_fee(&pp, signed.len() as u64)
        + fee(built, "compute")
        + fee(built, "scriptReference");
    assert!(asked <= total, "{kind}: {asked} > {total}");
}

#[test]
fn every_seedelf_spend_puts_up_the_accounts_collateral_when_asked() {
    for (kind, request) in requests(Some(set_aside(5_000_000))) {
        let built = build(kind, request).unwrap_or_else(|e| panic!("{kind}: {e:#}"));
        puts_up_the_accounts(kind, &built);
    }
    // A payment's parts carry it too: each is the request again, over its own UTxOs.
    for (kind, request) in requests(Some(set_aside(5_000_000))) {
        let parts = match kind {
            "transfer" => "transfer parts",
            "withdraw" => "withdraw parts",
            _ => continue,
        };
        puts_up_the_accounts(parts, &build(parts, request).unwrap());
    }
}

#[test]
fn without_it_giveme_my_puts_up_the_collateral_as_before() {
    for (kind, request) in requests(None) {
        let built = build(kind, request).unwrap();
        let bytes = hex::decode(built["txCbor"].as_str().unwrap()).unwrap();
        let signers = build::required_signers(&bytes).unwrap();
        assert!(signers.contains(&Hash::new(COLLATERAL_HASH)), "{kind}");
        // giveme.my's form is as it was: no total collateral (giveme.my checks the chain itself before it signs).
        assert_eq!(
            MultiEraTx::decode(&bytes).unwrap().total_collateral(),
            None,
            "{kind}"
        );
        // And Send's signing with the account's collateral refuses it: it isn't put up.
        let err = sign(&built, set_aside(5_000_000)).unwrap_err().to_string();
        assert!(
            err.contains("isn't the account's set-aside"),
            "{kind}: {err}"
        );
    }
}

/// Applied once the UTxOs are picked, by their guessed fee with giveme.my's collateral (`with_own_collateral`). The
/// account's form is one required signer shorter (30 bytes), 28 longer in its return's base address, and 6 longer for
/// the total collateral it states: 4 bytes more at most, far inside what the guess leaves over, so a spend picked to
/// pay still pays. A fee is rounded up to an even figure, hence the one lovelace.
#[test]
fn the_accounts_collateral_costs_four_bytes_more_than_givemes_at_most() {
    let per_byte = params()["min_fee_a"].as_u64().unwrap();
    let lent = requests(None);
    let own = requests(Some(set_aside(5_000_000)));
    for ((kind, giveme), (_, own)) in lent.into_iter().zip(own) {
        let giveme = fee(&build(kind, giveme).unwrap(), "size");
        let own = fee(&build(kind, own).unwrap(), "size");
        assert!(
            own <= giveme + 4 * per_byte + 1,
            "{kind}: {own} > {giveme} + 4 bytes"
        );
    }
}

#[test]
fn signing_with_the_accounts_collateral_is_refused_for_anything_else() {
    let (kind, request) = requests(Some(set_aside(5_000_000))).remove(1);
    let built = build(kind, request).unwrap();
    // Another seed: not a spend this wallet built with that one-time key.
    let mut other = built.clone();
    other["seed"] = json!(hex::encode([7u8; 32]));
    let err = sign(&other, set_aside(5_000_000)).unwrap_err().to_string();
    assert!(err.contains("wasn't built with that one-time key"), "{err}");
    // Another of the account's UTxOs: not the collateral it puts up.
    let mut elsewhere = set_aside(5_000_000);
    elsewhere["utxo"]["tx_hash"] = json!(hex::encode([0x5b; 32]));
    let err = sign(&built, elsewhere).unwrap_err().to_string();
    assert!(err.contains("isn't the account's set-aside"), "{err}");
    // A path whose key isn't the UTxO's: the account's key there signs nothing.
    let mut wrong = set_aside(5_000_000);
    wrong["index"] = json!(1);
    let err = sign(&built, wrong).unwrap_err().to_string();
    assert!(
        err.contains("is not under the account's payment key"),
        "{err}"
    );
    // Another phrase's account, the same UTxO: refused as not under its key.
    let stranger =
        CardanoAccount::from_phrase("zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong", 0)
            .unwrap();
    let err = api::sign_script_spend_own(
        sk(),
        &stranger,
        SignOwnRequest {
            network: "preprod".into(),
            tx_cbor: built["txCbor"].as_str().unwrap().into(),
            seed: built["seed"].as_str().unwrap().into(),
            collateral: parse(set_aside(5_000_000)),
        },
    )
    .unwrap_err()
    .to_string();
    assert!(
        err.contains("is not under the account's payment key"),
        "{err}"
    );
}

#[test]
fn a_collateral_that_isnt_the_accounts_ada_alone_is_refused() {
    let request = |own: Value| {
        let (kind, mut r) = requests(None).remove(1);
        r["ownCollateral"] = own;
        build(kind, r).unwrap_err().to_string()
    };
    // Holding a token.
    let mut tokens = set_aside(5_000_000);
    tokens["utxo"]["asset_list"] = json!([{
        "policy_id": "1a".repeat(28), "asset_name": "4d494e", "quantity": "1", "decimals": 0, "fingerprint": "",
    }]);
    assert!(request(tokens).contains("ADA alone"));
    // At a script: the wallet's own contract UTxO.
    let contract = json!({ "utxo": owned()[0], "role": 0, "index": 0 });
    assert!(request(contract).contains("isn't under a key on this network"));
    // On the other network.
    let mut mainnet = set_aside(5_000_000);
    mainnet["utxo"]["address"] = json!(
        public()
            .base_address(false, Role::Receive, 0)
            .unwrap()
            .to_bech32()
            .unwrap()
    );
    assert!(request(mainnet).contains("isn't under a key on this network"));
}

#[test]
fn a_collateral_too_small_for_the_fee_is_refused_as_short() {
    // 3/2 of a fee and an output's least are more than 1.2 ₳.
    for (kind, request) in requests(Some(set_aside(1_200_000))) {
        let err = build(kind, request).unwrap_err();
        assert!(build::is_collateral_short(&err), "{kind}: {err:#}");
    }
}

/// Rows the extension would send are what the builders read: `ownCollateral` is the field's name.
#[test]
fn the_request_names_it_own_collateral() {
    let (_, r) = requests(Some(set_aside(5_000_000))).remove(1);
    let request: api::TransferRequest = parse(r);
    let own = request.own_collateral.expect("read from ownCollateral");
    let utxo: UtxoResponse = parse(row(SET_ASIDE, &home(), 5_000_000, json!([])));
    assert_eq!(own.utxo.tx_hash, utxo.tx_hash);
}
