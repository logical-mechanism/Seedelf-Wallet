//! Chunk 60: the pay page reads the payer's UTxOs from their browser wallet
//! (CIP-30's `getUtxos`), never from Koios, and builds the payment from them.
//! `cip30::utxo_row` reads one back into the row the builders take. These
//! tests write rows with the wallet's own `utxo_cbor`, the bytes it hands a
//! site, and read each back: every shape an output can take, and the ones the
//! page must leave out or refuse.

use pallas_addresses::{
    Address, Network, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
};
use pallas_codec::minicbor;
use pallas_crypto::hash::{Hash, Hasher};
use pallas_primitives::{Fragment, conway};
use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_wasm::cip30::{self, KoiosRow};

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const TX_A: &str = "1111111111111111111111111111111111111111111111111111111111111111";
const POLICY_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const POLICY_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
/// A Plutus script's bytes as the ledger keeps them: a byte string of its flat program.
const PLUTUS: &str = "4d01000033222220051200120011";
/// `Constr 0 []`.
const DATUM: &str = "d87980";
const DATUM_HASH: &str = "2222222222222222222222222222222222222222222222222222222222222222";

/// The account's `0/0` on preprod (`true`).
fn base() -> Address {
    CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
}

fn payment_key(address: &Address) -> String {
    let Address::Shelley(s) = address else {
        panic!("not a Shelley address")
    };
    let ShelleyPaymentPart::Key(key) = s.payment() else {
        panic!("not a key's address")
    };
    hex::encode(key)
}

fn row(extra: serde_json::Value, address: &Address) -> KoiosRow {
    let mut row = serde_json::json!({
        "tx_hash": TX_A,
        "tx_index": 3,
        "address": address.to_bech32().unwrap(),
        "value": "5000000",
    });
    row.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    serde_json::from_value(row).unwrap()
}

fn round_trip(row: &KoiosRow) -> Option<seedelf_koios::koios::UtxoResponse> {
    let bytes = cip30::utxo_cbor(row).unwrap();
    cip30::utxo_row(&hex::encode(bytes), true).unwrap()
}

#[test]
fn ada_alone_reads_back() {
    let address = base();
    let read = round_trip(&row(serde_json::json!({}), &address)).unwrap();
    assert_eq!(read.tx_hash, TX_A);
    assert_eq!(read.tx_index, 3);
    assert_eq!(read.address, address.to_bech32().unwrap());
    assert_eq!(read.value, "5000000");
    assert_eq!(read.payment_cred, payment_key(&address));
    assert!(read.asset_list.unwrap().is_empty());
    assert!(
        read.datum_hash.is_none() && read.inline_datum.is_none() && read.reference_script.is_none()
    );
    assert!(!read.is_spent);
}

#[test]
fn tokens_of_two_policies_read_back() {
    let read = round_trip(&row(
        serde_json::json!({ "asset_list": [
            { "policy_id": POLICY_A, "asset_name": "", "quantity": "7" },
            { "policy_id": POLICY_A, "asset_name": "6869", "quantity": "18446744073709551615" },
            { "policy_id": POLICY_B, "asset_name": "00", "quantity": "1" },
        ]}),
        &base(),
    ))
    .unwrap();
    let mut got: Vec<(String, String, String)> = read
        .asset_list
        .unwrap()
        .into_iter()
        .map(|a| (a.policy_id, a.asset_name, a.quantity))
        .collect();
    got.sort();
    assert_eq!(
        got,
        vec![
            (POLICY_A.into(), "".into(), "7".into()),
            (
                POLICY_A.into(),
                "6869".into(),
                "18446744073709551615".into()
            ),
            (POLICY_B.into(), "00".into(), "1".into()),
        ]
    );
}

#[test]
fn a_datum_hash_reads_back_from_the_legacy_array() {
    let read = round_trip(&row(
        serde_json::json!({ "datum_hash": DATUM_HASH }),
        &base(),
    ))
    .unwrap();
    assert_eq!(read.datum_hash.as_deref(), Some(DATUM_HASH));
    assert!(read.inline_datum.is_none());
}

#[test]
fn an_inline_datum_reads_back_from_the_map() {
    let read = round_trip(&row(
        serde_json::json!({ "inline_datum": { "bytes": DATUM } }),
        &base(),
    ))
    .unwrap();
    assert_eq!(read.inline_datum.unwrap().bytes, DATUM);
    assert!(read.datum_hash.is_none());
}

#[test]
fn a_plutus_reference_script_reads_back_with_its_size_and_hash() {
    let bytes = hex::decode(PLUTUS).unwrap();
    let read = round_trip(&row(
        serde_json::json!({ "reference_script": { "type": "plutusV2", "bytes": PLUTUS, "size": bytes.len() } }),
        &base(),
    ))
    .unwrap();
    // What a builder prices spending it by (Conway's fee for a reference script on a spent input).
    assert_eq!(
        seedelf_core::utxos::reference_script_size(&read).unwrap(),
        bytes.len() as u64
    );
    let script = read.reference_script.unwrap();
    assert_eq!(script.kind.as_deref(), Some("plutusV2"));
    assert_eq!(script.bytes.as_deref(), Some(PLUTUS));
    assert_eq!(script.size, Some(bytes.len() as u64));
    assert_eq!(
        script.hash,
        Some(hex::encode(Hasher::<224>::hash_tagged(&bytes, 2)))
    );
}

#[test]
fn a_native_reference_script_reads_back_as_its_cbor() {
    let native = conway::NativeScript::ScriptAny(
        (1..=3u8)
            .map(|i| conway::NativeScript::ScriptPubkey(Hash::new([i; 28])))
            .collect(),
    );
    let script = hex::encode(native.encode_fragment().unwrap());
    let read = round_trip(&row(
        serde_json::json!({ "reference_script": { "type": "timelock", "bytes": script } }),
        &base(),
    ))
    .unwrap();
    let held = read.reference_script.unwrap();
    assert_eq!(held.kind.as_deref(), Some("timelock"));
    assert_eq!(held.bytes.as_deref(), Some(script.as_str()));
}

#[test]
fn a_datum_and_a_script_together_read_back() {
    let read = round_trip(&row(
        serde_json::json!({
            "inline_datum": { "bytes": DATUM },
            "reference_script": { "type": "plutusV3", "bytes": PLUTUS },
        }),
        &base(),
    ))
    .unwrap();
    assert_eq!(read.inline_datum.unwrap().bytes, DATUM);
    assert_eq!(
        read.reference_script.unwrap().kind.as_deref(),
        Some("plutusV3")
    );
}

#[test]
fn an_enterprise_address_reads_back() {
    let key = Hasher::<224>::hash(b"an enterprise key");
    let address: Address = ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Key(key),
        ShelleyDelegationPart::Null,
    )
    .into();
    let read = round_trip(&row(serde_json::json!({}), &address)).unwrap();
    assert_eq!(read.payment_cred, hex::encode(key));
    assert_eq!(read.address, address.to_bech32().unwrap());
}

#[test]
fn a_scripts_utxo_is_left_out() {
    let script = Hasher::<224>::hash(b"a native script");
    let address: Address = ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Script(script),
        ShelleyDelegationPart::Null,
    )
    .into();
    assert!(round_trip(&row(serde_json::json!({}), &address)).is_none());
}

#[test]
fn another_networks_utxo_is_refused() {
    let bytes = cip30::utxo_cbor(&row(serde_json::json!({}), &base())).unwrap();
    // Preprod's UTxO, read as mainnet's.
    let refused = cip30::utxo_row(&hex::encode(bytes), false).unwrap_err();
    assert!(refused.to_string().contains("another network"), "{refused}");
}

#[test]
fn bytes_after_the_utxo_are_refused() {
    let mut bytes = cip30::utxo_cbor(&row(serde_json::json!({}), &base())).unwrap();
    bytes.push(0x00);
    assert!(cip30::utxo_row(&hex::encode(bytes), true).is_err());
}

#[test]
fn indefinite_lengths_read_as_the_ledger_reads_them() {
    let address = base();
    let mut buffer = Vec::new();
    let mut e = minicbor::Encoder::new(&mut buffer);
    e.begin_array().unwrap();
    e.begin_array()
        .unwrap()
        .bytes(&hex::decode(TX_A).unwrap())
        .unwrap()
        .u64(1)
        .unwrap()
        .end()
        .unwrap();
    e.begin_map().unwrap();
    e.u8(0).unwrap().bytes(&address.to_vec()).unwrap();
    e.u8(1).unwrap().u64(2_000_000).unwrap();
    e.end().unwrap();
    e.end().unwrap();
    let read = cip30::utxo_row(&hex::encode(&buffer), true)
        .unwrap()
        .unwrap();
    assert_eq!(read.tx_index, 1);
    assert_eq!(read.value, "2000000");
    assert_eq!(read.payment_cred, payment_key(&address));
}

#[test]
fn a_field_named_twice_is_refused() {
    let address = base();
    let mut buffer = Vec::new();
    let mut e = minicbor::Encoder::new(&mut buffer);
    e.array(2).unwrap();
    e.array(2)
        .unwrap()
        .bytes(&hex::decode(TX_A).unwrap())
        .unwrap()
        .u64(1)
        .unwrap();
    e.map(3).unwrap();
    e.u8(0).unwrap().bytes(&address.to_vec()).unwrap();
    e.u8(1).unwrap().u64(2_000_000).unwrap();
    e.u8(1).unwrap().u64(9_000_000).unwrap();
    assert!(cip30::utxo_row(&hex::encode(&buffer), true).is_err());
}

#[test]
fn a_datum_in_the_wrong_tag_is_refused() {
    let address = base();
    let mut buffer = Vec::new();
    let mut e = minicbor::Encoder::new(&mut buffer);
    e.array(2).unwrap();
    e.array(2)
        .unwrap()
        .bytes(&hex::decode(TX_A).unwrap())
        .unwrap()
        .u64(1)
        .unwrap();
    e.map(3).unwrap();
    e.u8(0).unwrap().bytes(&address.to_vec()).unwrap();
    e.u8(1).unwrap().u64(2_000_000).unwrap();
    // [1, #6.25(bytes)]: an inline datum is CBOR embedded under tag 24.
    e.u8(2).unwrap().array(2).unwrap().u8(1).unwrap();
    e.tag(minicbor::data::Tag::new(25)).unwrap();
    e.bytes(&hex::decode(DATUM).unwrap()).unwrap();
    let refused = cip30::utxo_row(&hex::encode(&buffer), true).unwrap_err();
    assert!(refused.to_string().contains("wrong tag"), "{refused}");
}
