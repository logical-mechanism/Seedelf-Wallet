//! The pay page's module as the page calls it, JSON in and out: the payer's
//! UTxOs read from the bytes their wallet hands over, then a payment to a
//! Seedelf built from them. What the payment must be is seedelf-wasm's
//! `pay_seedelfs_test.rs`; this holds the boundary the page's JavaScript
//! crosses (`readUtxos`, `buildPayment`).

use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_crypto::register::Register;
use seedelf_crypto::schnorr::random_scalar;
use seedelf_pay_wasm::api;
use seedelf_wasm::cip30::{self, KoiosRow};
use serde_json::{Value, json};

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

fn fixture(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The phrase's preprod UTxOs as CIP-30's `getUtxos` hands them over.
fn get_utxos() -> Value {
    let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
    let rows = fixture("../../extension/tests/fixtures/koios-preprod.json")["accounts"][&stake]["account_utxos"]
        .as_array()
        .unwrap()
        .clone();
    Value::Array(
        rows.into_iter()
            .map(|row| {
                let row: KoiosRow = serde_json::from_value(row).unwrap();
                Value::String(hex::encode(cip30::utxo_cbor(&row).unwrap()))
            })
            .collect(),
    )
}

#[test]
fn reads_the_wallets_utxos_then_builds_a_payment_to_a_seedelf() {
    let read: Value =
        serde_json::from_str(&api::read_utxos(&get_utxos().to_string(), "preprod").unwrap())
            .unwrap();
    assert_eq!(read["leftOut"], 0);
    let rows = read["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 6);

    // Someone's Seedelf: the recorded preprod recipient, under a fresh register.
    let name = format!("5eed0e1f{:056x}", 1);
    let register = Register::create(random_scalar())
        .unwrap()
        .rerandomize()
        .unwrap();
    let mut recipient =
        fixture("../../extension/tests/fixtures/transfer-preprod.json")["recipient"].clone();
    recipient["asset_list"][0]["asset_name"] = json!(name);
    recipient["inline_datum"] = json!({
        "bytes": hex::encode(register.to_vec().unwrap()),
        "value": {"constructor": 0, "fields": [{"bytes": register.generator}, {"bytes": register.public_value}]},
    });
    let change = CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap();
    let request = json!({
        "network": "preprod",
        "params": fixture("../../../seedelf-core/tests/fixtures/epoch_params.json")[0],
        "utxos": rows,
        "payments": [{ "to": name, "recipient": recipient, "lovelace": "2000000", "tokens": [] }],
        "changeAddress": change,
    });
    let built: Value =
        serde_json::from_str(&api::build_payment(&request.to_string()).unwrap()).unwrap();
    assert!(!built["txCbor"].as_str().unwrap().is_empty());
    assert_eq!(built["txHash"].as_str().unwrap().len(), 64);
    assert_eq!(built["payments"][0]["to"], json!(name));
    assert_eq!(built["payments"][0]["lovelace"], "2000000");
}

#[test]
fn refuses_a_network_it_doesnt_know_and_a_list_that_isnt_one() {
    assert!(api::read_utxos("[]", "preview").is_err());
    assert!(api::read_utxos("not json", "preprod").is_err());
    let read: Value = serde_json::from_str(&api::read_utxos("[]", "mainnet").unwrap()).unwrap();
    assert_eq!(read, json!({ "rows": [], "leftOut": 0, "unread": 0 }));
}

/// `[input, output]` at the phrase's preprod address holding `lovelace`, with
/// `datum` inline: the bytes a wallet hands over for a UTxO anyone sent it.
fn utxo_with_datum(index: u8, lovelace: u64, datum: &[u8]) -> String {
    let address = CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_vec();
    let bytes = |b: &[u8]| -> Vec<u8> {
        let head = match b.len() {
            n @ 0..=23 => vec![0x40 | n as u8],
            n @ 24..=255 => vec![0x58, n as u8],
            n => vec![0x59, (n >> 8) as u8, n as u8],
        };
        [head, b.to_vec()].concat()
    };
    let mut out = vec![0x82, 0x82];
    out.extend(bytes(&[0x11; 32]));
    out.push(index);
    // {0: address, 1: lovelace, 2: [1, #6.24(datum)]}
    out.push(0xa3);
    out.push(0x00);
    out.extend(bytes(&address));
    out.extend([0x01, 0x1a]);
    out.extend((lovelace as u32).to_be_bytes());
    out.extend([0x02, 0x82, 0x01, 0xd8, 0x18]);
    out.extend(bytes(datum));
    hex::encode(out)
}

#[test]
fn a_utxo_it_cant_read_is_left_out_and_the_rest_are_read() {
    // A list in a list, 200 deep: past what the reader walks into.
    let deep = [vec![0x81; 199], vec![0x80]].concat();
    let cbors = json!([
        utxo_with_datum(0, 2_000_000, &deep),
        utxo_with_datum(1, 3_000_000, &[0xd8, 0x79, 0x80]),
        "not hex",
    ]);
    let read: Value =
        serde_json::from_str(&api::read_utxos(&cbors.to_string(), "preprod").unwrap()).unwrap();
    assert_eq!(read["unread"], 2);
    assert_eq!(read["leftOut"], 0);
    let rows = read["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["tx_index"], 1);
    assert_eq!(rows[0]["value"], "3000000");
}

#[test]
fn a_wallet_on_another_network_is_refused_whole() {
    // Preprod's UTxOs, asked for as mainnet's: none is this network's to spend.
    let refused = api::read_utxos(&get_utxos().to_string(), "mainnet").unwrap_err();
    assert!(refused.contains("another network"), "{refused}");
}
