//! Chunk 60: the pay page pays Seedelfs from a browser wallet's UTxOs.
//! `api::pay_seedelfs` builds the payment as Send builds the public
//! account's (`build::account_send_many`), unsigned, for that wallet to sign.
//!
//! Every test runs the page's whole path from the bytes up. The 12-word
//! phrase's real preprod UTxOs (two payment keys, two of them holding
//! tokens) are written as a browser wallet hands them over (`utxo_cbor`, the
//! bytes CIP-30's `getUtxos` gives) and read back (`utxo_row`), then paid to
//! someone else's Seedelfs.

use pallas_primitives::alonzo::{Constr, MaybeIndefArray, PlutusData};
use pallas_primitives::conway::DatumOption;
use pallas_traverse::MultiEraTx;
use seedelf_core::address::wallet_contract;
use seedelf_core::build::{MAX_TX_SIZE, is_payable, linear_fee};
use seedelf_core::constants::{VARIANT, get_config};
use seedelf_crypto::cardano::CardanoAccount;
use seedelf_crypto::register::Register;
use seedelf_crypto::schnorr::random_scalar;
use seedelf_koios::koios::{InlineDatum, ProtocolParameters, UtxoResponse};
use seedelf_wasm::api::{self, PayRequest, SendPayment, TokenAmount};
use seedelf_wasm::cip30::{self, KoiosRow};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const EACH: u64 = 2_000_000;
/// A vkey witness, `[vkey, signature]`, in bytes.
const WITNESS: u64 = 101;

fn fixture(path: &str) -> Value {
    let path = format!("{}/{path}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn params() -> Value {
    fixture("../../seedelf-core/tests/fixtures/epoch_params.json")[0].clone()
}

/// The phrase's preprod UTxOs as the page reads them from a browser wallet:
/// each written as `getUtxos` hands it over, then read back.
fn wallet_utxos() -> Vec<UtxoResponse> {
    let account = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let stake = account.stake_address(true).unwrap().to_bech32().unwrap();
    let rows = fixture("../extension/tests/fixtures/koios-preprod.json")["accounts"][&stake]["account_utxos"]
        .as_array()
        .unwrap()
        .clone();
    let read: Vec<UtxoResponse> = rows
        .into_iter()
        .map(|row| {
            let row: KoiosRow = serde_json::from_value(row).unwrap();
            let bytes = cip30::utxo_cbor(&row).unwrap();
            cip30::utxo_row(&hex::encode(bytes), true).unwrap().unwrap()
        })
        .collect();
    let keys: BTreeSet<_> = read.iter().map(|u| u.payment_cred.clone()).collect();
    assert_eq!(
        keys.len(),
        2,
        "the fixture's UTxOs sit under two payment keys"
    );
    read
}

fn change() -> String {
    CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, seedelf_crypto::cardano::Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap()
}

/// Someone else's Seedelf named `name`, under a fresh register of a key of
/// theirs: the recorded preprod recipient's contract UTxO, renamed (as
/// recipients_limit_test.rs's `their_seedelf`).
fn their_seedelf(name: &str) -> (UtxoResponse, Register) {
    let register = Register::create(random_scalar())
        .unwrap()
        .rerandomize()
        .unwrap();
    let mut utxo: UtxoResponse = serde_json::from_value(
        fixture("../extension/tests/fixtures/transfer-preprod.json")["recipient"].clone(),
    )
    .unwrap();
    utxo.asset_list.as_mut().unwrap()[0].asset_name = name.to_string();
    utxo.inline_datum = Some(InlineDatum {
        bytes: hex::encode(register.to_vec().unwrap()),
        value: json!({"constructor": 0, "fields": [
            {"bytes": register.generator}, {"bytes": register.public_value}]}),
    });
    (utxo, register)
}

fn name(i: usize) -> String {
    format!("5eed0e1f{:056x}", i + 1)
}

fn payment(i: usize, tokens: Vec<TokenAmount>) -> (SendPayment, Register) {
    let (recipient, register) = their_seedelf(&name(i));
    (
        SendPayment {
            to: name(i),
            recipient: Some(recipient),
            lovelace: Some(EACH.to_string()),
            tokens,
        },
        register,
    )
}

fn request(payments: Vec<SendPayment>, utxos: Vec<UtxoResponse>) -> PayRequest {
    PayRequest {
        network: "preprod".into(),
        params: params(),
        utxos,
        payments,
        change_address: change(),
        invalid_hereafter: None,
    }
}

fn register_of(datum: DatumOption) -> Register {
    let DatumOption::Data(data) = datum else {
        panic!("an inline datum")
    };
    let PlutusData::Constr(Constr { fields, .. }) = &data.0 else {
        panic!("a register is a constructor")
    };
    let fields = match fields {
        MaybeIndefArray::Def(v) | MaybeIndefArray::Indef(v) => v,
    };
    let bytes = |d: &PlutusData| match d {
        PlutusData::BoundedBytes(b) => hex::encode(b.as_slice()),
        _ => panic!("a point is bytes"),
    };
    Register::new(bytes(&fields[0]), bytes(&fields[1]))
}

/// The checks every payment must pass: each Seedelf paid exactly what was
/// asked, at the contract, under a payable register that's neither its own
/// nor another's; the change to the wallet; value conserved; the fee priced
/// for a signature from each payment key it spends from.
fn check(
    result: &api::PayResult,
    utxos: &[UtxoResponse],
    paid: &[(String, Register)],
) -> MultiEraTx<'static> {
    let bytes: &'static [u8] = Box::leak(hex::decode(&result.tx_cbor).unwrap().into_boxed_slice());
    let tx = MultiEraTx::decode(bytes).unwrap();
    let contract = wallet_contract(
        true,
        get_config(VARIANT, true)
            .unwrap()
            .contract
            .wallet_contract_hash,
    )
    .to_bech32()
    .unwrap();
    let to_contract: Vec<_> = tx
        .outputs()
        .into_iter()
        .filter(|o| o.address().unwrap().to_bech32().unwrap() == contract)
        .collect();
    assert_eq!(to_contract.len(), paid.len(), "one output a Seedelf");
    let mut registers = BTreeSet::new();
    for o in &to_contract {
        assert_eq!(o.value().coin(), EACH);
        let register = register_of(o.datum().unwrap().into());
        assert!(is_payable(&register), "a payable register");
        assert!(
            paid.iter()
                .all(|(_, own)| own.generator != register.generator),
            "a fresh register, never the Seedelf's own"
        );
        assert!(
            registers.insert(register.generator.clone()),
            "no two outputs share a register"
        );
    }
    assert_eq!(result.payments.len(), paid.len());
    for (p, (n, _)) in result.payments.iter().zip(paid) {
        assert_eq!(&p.to, n);
        assert_eq!(p.lovelace, EACH.to_string());
    }

    // Value: what it spends is what it pays, its change and its fee.
    let spent: Vec<&UtxoResponse> = tx
        .inputs()
        .iter()
        .map(|i| {
            let (hash, index) = (i.hash().to_string(), i.index());
            utxos
                .iter()
                .find(|u| u.tx_hash == hash && u.tx_index == index)
                .expect("a wallet UTxO")
        })
        .collect();
    let fee = tx.fee().unwrap();
    let ins: u64 = spent.iter().map(|u| u.value.parse::<u64>().unwrap()).sum();
    let outs: u64 = tx.outputs().iter().map(|o| o.value().coin()).sum();
    assert_eq!(ins, outs + fee, "value is conserved");
    assert_eq!(result.fee, fee.to_string());
    assert!(
        tx.outputs()
            .iter()
            .any(|o| o.address().unwrap().to_bech32().unwrap() == change()),
        "the change goes back to the wallet"
    );

    // Fee: one signature from each payment key among the inputs.
    let signers = spent
        .iter()
        .map(|u| u.payment_cred.as_str())
        .collect::<BTreeSet<_>>()
        .len() as u64;
    let parameters = ProtocolParameters::from_koios(&params()).unwrap();
    let signed = bytes.len() as u64 + signers * WITNESS + 5;
    assert!(
        fee >= linear_fee(&parameters, signed),
        "fee {fee} for {signers} signatures"
    );
    assert!(bytes.len() as u64 <= MAX_TX_SIZE);
    tx
}

#[test]
fn pays_one_seedelf_from_a_browser_wallets_utxos() {
    let utxos = wallet_utxos();
    let (p, own) = payment(0, vec![]);
    let paid = vec![(p.to.clone(), own)];
    let result = api::pay_seedelfs(request(vec![p], utxos.clone())).unwrap();
    check(&result, &utxos, &paid);
}

#[test]
fn pays_three_seedelfs_one_with_tokens() {
    let utxos = wallet_utxos();
    let held = utxos
        .iter()
        .flat_map(|u| u.asset_list.iter().flatten())
        .next()
        .expect("the wallet holds a token")
        .clone();
    let token = TokenAmount {
        policy_id: held.policy_id.clone(),
        asset_name: held.asset_name.clone(),
        quantity: "1".into(),
    };
    let (a, a_own) = payment(0, vec![]);
    let (b, b_own) = payment(1, vec![token]);
    let (c, c_own) = payment(2, vec![]);
    let paid = vec![
        (a.to.clone(), a_own),
        (b.to.clone(), b_own),
        (c.to.clone(), c_own),
    ];
    let result = api::pay_seedelfs(request(vec![a, b, c], utxos.clone())).unwrap();
    let tx = check(&result, &utxos, &paid);
    let with_token = tx
        .outputs()
        .into_iter()
        .filter(|o| {
            o.value().assets().iter().any(|p| {
                hex::encode(p.policy().as_ref()) == held.policy_id
                    && p.assets().iter().any(|a| {
                        hex::encode(a.name()) == held.asset_name && a.output_coin() == Some(1)
                    })
            })
        })
        .count();
    assert!(with_token >= 1, "the token reaches its Seedelf");
}

#[test]
fn pays_100_seedelfs_in_one_transaction_and_refuses_101() {
    let utxos = wallet_utxos();
    let (payments, paid): (Vec<_>, Vec<_>) = (0..100)
        .map(|i| {
            let (p, own) = payment(i, vec![]);
            let n = p.to.clone();
            (p, (n, own))
        })
        .unzip();
    // About 150 bytes an output: all 100 fit the ledger's 16 KiB (`check`).
    let result = api::pay_seedelfs(request(payments, utxos.clone())).unwrap();
    check(&result, &utxos, &paid);

    let payments: Vec<_> = (0..101).map(|i| payment(i, vec![]).0).collect();
    let refused = api::pay_seedelfs(request(payments, utxos)).unwrap_err();
    assert!(refused.to_string().contains("at most 100"), "{refused}");
}

#[test]
fn refuses_an_address_or_a_missing_amount() {
    let utxos = wallet_utxos();
    let (mut p, _) = payment(0, vec![]);
    p.to = change();
    let refused = api::pay_seedelfs(request(vec![p], utxos.clone())).unwrap_err();
    assert!(refused.to_string().contains("Seedelf's name"), "{refused}");

    let (mut p, _) = payment(0, vec![]);
    p.lovelace = None;
    let refused = api::pay_seedelfs(request(vec![p], utxos)).unwrap_err();
    assert!(refused.to_string().contains("amount"), "{refused}");
}

#[test]
fn refuses_a_seedelf_at_the_key_address_carrying_the_contracts_hash() {
    let utxos = wallet_utxos();
    let (mut p, _) = payment(0, vec![]);
    // The KEY address with the contract's 28 bytes, which Koios lists beside
    // the contract's own and nothing can spend (chunk 51, x2#2).
    let hash = get_config(VARIANT, true)
        .unwrap()
        .contract
        .wallet_contract_hash;
    let key: pallas_addresses::Address = pallas_addresses::ShelleyAddress::new(
        pallas_addresses::Network::Testnet,
        pallas_addresses::ShelleyPaymentPart::Key(hash.into()),
        pallas_addresses::ShelleyDelegationPart::Null,
    )
    .into();
    p.recipient.as_mut().unwrap().address = key.to_bech32().unwrap();
    assert!(api::pay_seedelfs(request(vec![p], utxos)).is_err());
}

#[test]
fn refuses_a_change_address_a_script_holds() {
    let utxos = wallet_utxos();
    let (p, _) = payment(0, vec![]);
    let mut req = request(vec![p], utxos);
    req.change_address = wallet_contract(
        true,
        get_config(VARIANT, true)
            .unwrap()
            .contract
            .wallet_contract_hash,
    )
    .to_bech32()
    .unwrap();
    let refused = api::pay_seedelfs(req).unwrap_err();
    assert!(refused.to_string().contains("change address"), "{refused}");
}

#[test]
fn takes_the_change_address_as_cip30_gives_it_in_hex() {
    let utxos = wallet_utxos();
    let (p, own) = payment(0, vec![]);
    let paid = vec![(p.to.clone(), own)];
    let mut req = request(vec![p], utxos.clone());
    let bytes = pallas_addresses::Address::from_bech32(&change())
        .unwrap()
        .to_vec();
    req.change_address = hex::encode(bytes);
    let result = api::pay_seedelfs(req).unwrap();
    check(&result, &utxos, &paid);
}
