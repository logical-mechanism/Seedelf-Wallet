//! The dApp connector's Cardano side (`seedelf_wasm::cip30`): CIP-30's
//! encodings, reading a dApp's transaction for the prompt, signing it, and
//! CIP-8 data signatures, checked against Pallas's own decoders and
//! Ed25519 verification.

use pallas_addresses::{
    Address, Network, Pointer, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
};
use pallas_codec::minicbor;
use pallas_codec::utils::{Bytes, CborWrap, NonEmptyKeyValuePairs, NonEmptySet, Nullable, Set};
use pallas_crypto::hash::{Hash, Hasher};
use pallas_crypto::key::ed25519::{PublicKey, Signature};
use pallas_primitives::{Fragment, PlutusData, StakeCredential, TransactionInput, conway};
use seedelf_core::build;
use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_wasm::cip30::{self, DataRequest, KeyPath, KoiosRow, Token, TxRequest};

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const TX_A: &str = "1111111111111111111111111111111111111111111111111111111111111111";
const TX_B: &str = "2222222222222222222222222222222222222222222222222222222222222222";
const POLICY: &str = "84967d911e1a10d5b4a38441879f374a07f340945bcf9e7697485255";
/// A register datum: constructor 0 with the G1 generator and the test vector's public value.
const REGISTER_DATUM: &str = "d8799f583097f1d3a73197d7942695638c4fa9ac0fc3688c4f9774b905a14e3a3f171bac586c55e83ff97a1aeffb3af00adb22c6bb583082dcf46570656ca0d6fb143b8e7c2816b20cb1a6434ca4c8c95c624443c22c9e1d40ad0df5de088b19a4b44b685b8475ff";

fn account() -> CardanoAccount {
    CardanoAccount::from_phrase(PHRASE, 0).unwrap()
}

fn keys() -> Vec<KeyPath> {
    (0..3)
        .flat_map(|index| [KeyPath { role: 0, index }, KeyPath { role: 1, index }])
        .collect()
}

fn ours(role: Role, index: u32) -> Address {
    account().base_address(true, role, index).unwrap()
}

/// Someone else's key address: the same phrase's account 1.
fn theirs() -> Address {
    CardanoAccount::from_phrase(PHRASE, 1)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
}

fn row(
    tx: &str,
    index: u64,
    address: &Address,
    lovelace: u64,
    tokens: &[(&str, &str, u64)],
) -> KoiosRow {
    let assets: Vec<serde_json::Value> = tokens
        .iter()
        .map(|(p, n, q)| serde_json::json!({ "policy_id": p, "asset_name": n, "quantity": q.to_string() }))
        .collect();
    serde_json::from_value(serde_json::json!({
        "tx_hash": tx,
        "tx_index": index,
        "address": address.to_bech32().unwrap(),
        "value": lovelace.to_string(),
        "asset_list": assets,
    }))
    .unwrap()
}

fn input(tx: &str, index: u64) -> TransactionInput {
    TransactionInput {
        transaction_id: Hash::new(hex::decode(tx).unwrap().try_into().unwrap()),
        index,
    }
}

fn out(address: &Address, lovelace: u64, datum: Option<&str>) -> conway::TransactionOutput {
    conway::PseudoTransactionOutput::PostAlonzo(conway::PostAlonzoTransactionOutput {
        address: Bytes::from(address.to_vec()),
        value: conway::Value::Coin(lovelace),
        datum_option: datum.map(|d| {
            conway::PseudoDatumOption::Data(CborWrap(
                PlutusData::decode_fragment(&hex::decode(d).unwrap()).unwrap(),
            ))
        }),
        script_ref: None,
    })
}

fn body(
    inputs: Vec<TransactionInput>,
    outputs: Vec<conway::TransactionOutput>,
) -> conway::TransactionBody {
    conway::TransactionBody {
        inputs: Set::from(inputs),
        outputs,
        fee: 200_000,
        ttl: Some(99_999_999),
        certificates: None,
        withdrawals: None,
        auxiliary_data_hash: None,
        validity_interval_start: None,
        mint: None,
        script_data_hash: None,
        collateral: None,
        required_signers: None,
        network_id: None,
        collateral_return: None,
        total_collateral: None,
        reference_inputs: None,
        voting_procedures: None,
        proposal_procedures: None,
        treasury_value: None,
        donation: None,
    }
}

fn tx_hex(body: conway::TransactionBody) -> String {
    let tx = conway::Tx {
        transaction_body: body,
        transaction_witness_set: conway::WitnessSet {
            vkeywitness: None,
            native_script: None,
            bootstrap_witness: None,
            plutus_v1_script: None,
            plutus_data: None,
            redeemer: None,
            plutus_v2_script: None,
            plutus_v3_script: None,
        },
        success: true,
        auxiliary_data: Nullable::Null,
    };
    hex::encode(tx.encode_fragment().unwrap())
}

fn request(tx: String, inputs: Vec<KoiosRow>, partial_sign: bool) -> TxRequest {
    TxRequest {
        network: "preprod".into(),
        tx_cbor: tx,
        keys: keys(),
        inputs,
        partial_sign,
        stake_index: 0,
        stake_deposit: None,
        governance: false,
    }
}

fn stake_credential() -> StakeCredential {
    StakeCredential::AddrKeyhash(account().key_hash(Role::Staking, 0).unwrap())
}

fn stake_account_bytes() -> Vec<u8> {
    account().stake_address(true).unwrap().to_vec()
}

// --- Encodings --------------------------------------------------------------

#[test]
fn a_utxo_decodes_as_the_ledger_writes_it() {
    let address = ours(Role::Receive, 0);
    let utxo = row(TX_A, 3, &address, 7_000_000, &[(POLICY, "74657374", 5)]);
    let bytes = cip30::utxo_cbor(&utxo).unwrap();

    let mut d = minicbor::Decoder::new(&bytes);
    assert_eq!(d.array().unwrap(), Some(2));
    let decoded: TransactionInput = d.decode().unwrap();
    assert_eq!(decoded, input(TX_A, 3));
    let output: conway::TransactionOutput = d.decode().unwrap();
    let conway::PseudoTransactionOutput::Legacy(legacy) = output else {
        panic!("a UTxO without a datum is written in the legacy form");
    };
    assert_eq!(legacy.address.to_vec(), address.to_vec());
    let pallas_primitives::alonzo::Value::Multiasset(coin, assets) = legacy.amount else {
        panic!("tokens are written");
    };
    assert_eq!(coin, 7_000_000);
    assert_eq!(hex::encode(assets[0].0.as_ref()), POLICY);
    assert_eq!(assets[0].1[0].1, 5);
}

#[test]
fn a_utxo_with_an_inline_datum_keeps_it() {
    let mut utxo = row(TX_A, 0, &ours(Role::Receive, 0), 2_000_000, &[]);
    utxo.inline_datum = Some(cip30::InlineDatum {
        bytes: REGISTER_DATUM.into(),
    });
    let bytes = cip30::utxo_cbor(&utxo).unwrap();
    let mut d = minicbor::Decoder::new(&bytes);
    d.array().unwrap();
    d.skip().unwrap();
    let output: conway::TransactionOutput = d.decode().unwrap();
    let conway::PseudoTransactionOutput::PostAlonzo(o) = output else {
        panic!("an inline datum needs the map form");
    };
    let Some(conway::PseudoDatumOption::Data(CborWrap(datum))) = o.datum_option else {
        panic!("the datum is inline");
    };
    assert_eq!(
        hex::encode(datum.encode_fragment().unwrap()),
        REGISTER_DATUM
    );
}

#[test]
fn a_balance_is_a_value_and_reads_back() {
    assert_eq!(
        hex::encode(cip30::value_cbor("5000000", &[]).unwrap()),
        "1a004c4b40"
    );
    let tokens = vec![
        Token {
            policy_id: POLICY.into(),
            asset_name: "74657374".into(),
            quantity: "5".into(),
        },
        Token {
            policy_id: POLICY.into(),
            asset_name: "61".into(),
            quantity: "1".into(),
        },
    ];
    let bytes = cip30::value_cbor("3000000", &tokens).unwrap();
    let value: conway::Value = minicbor::decode(&bytes).unwrap();
    assert!(matches!(value, conway::Value::Multiasset(3_000_000, _)));
    let (lovelace, back) = cip30::read_value(&hex::encode(&bytes)).unwrap();
    assert_eq!(lovelace, 3_000_000);
    // Canonical order: the shorter name first.
    assert_eq!(back[0].asset_name, "61");
    assert_eq!(back[1], tokens[0]);
    assert_eq!(
        cip30::read_value("1a004c4b40").unwrap(),
        (5_000_000, vec![])
    );
    assert!(cip30::read_value("zz").is_err());
}

#[test]
fn an_address_is_its_bytes() {
    let address = ours(Role::Receive, 0);
    assert_eq!(
        cip30::address_hex(&address.to_bech32().unwrap()).unwrap(),
        address.to_hex()
    );
}

// --- A dApp's transaction ---------------------------------------------------

/// A swap-like transaction: 10 ₳ and 5 tokens in from the account, 4 ₳ to a
/// contract with a datum, the change back to `1/0`.
fn swap() -> (String, Vec<KoiosRow>) {
    let script = seedelf_core::address::wallet_contract(true, [0x94; 28]);
    let tx = tx_hex(body(
        vec![input(TX_A, 0), input(TX_A, 1)],
        vec![
            out(&script, 4_000_000, Some("d87980")),
            out(&ours(Role::Change, 0), 5_800_000, None),
        ],
    ));
    let rows = vec![
        row(
            TX_A,
            0,
            &ours(Role::Receive, 0),
            6_000_000,
            &[(POLICY, "74657374", 5)],
        ),
        row(TX_A, 1, &ours(Role::Receive, 2), 4_000_000, &[]),
    ];
    (tx, rows)
}

#[test]
fn a_transaction_shows_what_leaves_the_account() {
    let (tx, rows) = swap();
    let summary = cip30::inspect_tx(&account(), &request(tx.clone(), rows, false)).unwrap();
    assert_eq!(
        summary.tx_hash,
        hex::encode(build::tx_id(&hex::decode(&tx).unwrap()).unwrap())
    );
    assert_eq!(summary.fee, "200000");
    assert_eq!(summary.spent_lovelace, "10000000");
    assert_eq!(summary.returned_lovelace, "5800000");
    assert_eq!(summary.net_lovelace, "-4200000");
    assert_eq!(summary.net_tokens.len(), 1);
    assert_eq!(summary.net_tokens[0].quantity, "-5");
    assert_eq!(summary.own_inputs, 2);
    assert_eq!(summary.paid.len(), 1);
    assert!(summary.paid[0].script);
    assert_eq!(summary.paid[0].datum.as_deref(), Some("inline"));
    assert_eq!(summary.paid[0].seedelf, None, "another script");
    assert_eq!(summary.own_outputs.len(), 1);
    assert_eq!(
        (summary.own_outputs[0].role, summary.own_outputs[0].index),
        (1, 0)
    );
    assert_eq!(summary.signs, vec!["0/0", "0/2"]);
    assert!(summary.complete);
    assert_eq!(summary.valid_until, Some(99_999_999));
}

#[test]
fn signing_gives_only_the_accounts_witnesses_over_the_transaction() {
    let (tx, rows) = swap();
    let signed = cip30::sign_tx(&account(), &request(tx.clone(), rows, false)).unwrap();
    let hash = build::tx_id(&hex::decode(&tx).unwrap()).unwrap();
    let set: conway::WitnessSet =
        minicbor::decode(&hex::decode(&signed.witness_set).unwrap()).unwrap();
    let vkeys = set.vkeywitness.unwrap().to_vec();
    assert_eq!(vkeys.len(), 2);
    let expected = [
        account().key_hash(Role::Receive, 0).unwrap(),
        account().key_hash(Role::Receive, 2).unwrap(),
    ];
    for w in &vkeys {
        let key = PublicKey::from(<[u8; 32]>::try_from(w.vkey.to_vec()).unwrap());
        let signature = Signature::from(<[u8; 64]>::try_from(w.signature.to_vec()).unwrap());
        assert!(key.verify(hash, &signature));
        assert!(expected.contains(&pallas_crypto::hash::Hasher::<224>::hash(key.as_ref())));
    }
    assert!(set.native_script.is_none() && set.redeemer.is_none());
    // Pallas writes sets tagged (#6.258), and the witnesses follow.
    assert_eq!(
        &hex::decode(&signed.witness_set).unwrap()[..5],
        &[0xa1, 0x00, 0xd9, 0x01, 0x02]
    );

    // A transaction with untagged sets gets untagged witnesses.
    assert_eq!(&tx[4..12], "00d90102", "the inputs, tagged");
    let untagged = format!("{}{}", &tx[..6], &tx[12..]);
    let (_, rows) = swap();
    let signed = cip30::sign_tx(&account(), &request(untagged, rows, false)).unwrap();
    assert_eq!(
        &hex::decode(&signed.witness_set).unwrap()[..3],
        &[0xa1, 0x00, 0x82]
    );
}

#[test]
fn someone_elses_input_needs_partial_signing() {
    let (_, mut rows) = swap();
    let tx = tx_hex(body(
        vec![input(TX_A, 0), input(TX_B, 0)],
        vec![out(&theirs(), 8_000_000, None)],
    ));
    rows.push(row(TX_B, 0, &theirs(), 5_000_000, &[]));
    let summary = cip30::inspect_tx(&account(), &request(tx.clone(), rows.clone(), false)).unwrap();
    assert!(!summary.complete);
    assert_eq!(summary.others_sign, 1);
    let refused =
        cip30::sign_tx(&account(), &request(tx.clone(), rows.clone(), false)).unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("signatures the wallet can't give")
    );

    let signed = cip30::sign_tx(&account(), &request(tx, rows, true)).unwrap();
    assert_eq!(signed.summary.signs, vec!["0/0"]);
}

#[test]
fn an_input_the_wallet_cant_find_is_unknown() {
    // Signed for by the stake key alone, as a site's zero withdrawal is
    // (chunk 29). Its witness would spend the input only at an address paid
    // to its hash, its own enterprise address or the hash under any staking
    // part, which no wallet hands out or pays (1.7.2's release review,
    // pr358#2).
    let (_, rows) = swap();
    let mut b = body(vec![input(TX_B, 7)], vec![out(&theirs(), 1_000_000, None)]);
    b.withdrawals =
        NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), 0)]).ok();
    let tx = tx_hex(b);
    let summary = cip30::inspect_tx(&account(), &request(tx.clone(), rows.clone(), true)).unwrap();
    assert_eq!(summary.unknown_inputs, vec![format!("{TX_B}#7")]);
    assert!(!summary.complete);
    let signed = cip30::sign_tx(&account(), &request(tx, rows, true)).unwrap();
    assert_eq!(signed.summary.signs, vec!["stake"]);
}

#[test]
fn a_payment_key_never_signs_for_an_input_the_wallet_cant_find() {
    // It may be the account's own, not on chain yet (a Send's change, a
    // top-up): the key's signature would let the site take it once it lands.
    let (_, rows) = swap();
    let refused = |b: conway::TransactionBody| {
        let tx = tx_hex(b);
        for partial_sign in [true, false] {
            let request = request(tx.clone(), rows.clone(), partial_sign);
            let inspected = cip30::inspect_tx(&account(), &request).unwrap_err();
            assert!(inspected.to_string().contains("can't find yet"));
            assert!(cip30::sign_tx(&account(), &request).is_err());
        }
    };

    // Beside one of the account's own inputs.
    refused(body(
        vec![input(TX_A, 1), input(TX_B, 7)],
        vec![out(&ours(Role::Receive, 0), 3_800_000, None)],
    ));

    // Alone, with the account's key named as a required signer.
    let mut b = body(vec![input(TX_B, 7)], vec![out(&theirs(), 50_000_000, None)]);
    b.required_signers =
        NonEmptySet::try_from(vec![account().key_hash(Role::Receive, 0).unwrap()]).ok();
    refused(b);

    // As collateral beside the account's own, returned to someone else.
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 3_800_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_B, 7)]).ok();
    b.collateral_return = Some(out(&theirs(), 49_000_000, None));
    refused(b);
}

#[test]
fn a_script_input_needs_no_key() {
    let (_, mut rows) = swap();
    let script = seedelf_core::address::wallet_contract(true, [0x94; 28]);
    rows.push(row(TX_B, 1, &script, 3_000_000, &[]));
    let tx = tx_hex(body(
        vec![input(TX_A, 1), input(TX_B, 1)],
        vec![out(&ours(Role::Receive, 0), 6_800_000, None)],
    ));
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert!(summary.complete);
    assert_eq!(summary.signs, vec!["0/2"]);
    assert_eq!(summary.net_lovelace, "2800000");
}

#[test]
fn staking_and_required_signers_sign_with_the_right_keys() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 3_000_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDelegation(
        stake_credential(),
        Hash::new([7; 28]),
    )])
    .ok();
    b.withdrawals =
        NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), 1_000_000)]).ok();
    b.required_signers =
        NonEmptySet::try_from(vec![account().key_hash(Role::Change, 1).unwrap()]).ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert_eq!(summary.signs, vec!["0/2", "1/1", "stake"]);
    assert_eq!(summary.certificates.len(), 1);
    assert!(summary.certificates[0].own);
    assert_eq!(summary.certificates[0].kind, "delegate");
    assert!(
        summary.certificates[0]
            .pool
            .as_deref()
            .unwrap()
            .starts_with("pool1")
    );
    assert!(summary.withdrawals[0].own);
    assert!(summary.complete);
}

#[test]
fn a_legacy_registration_needs_no_signature() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 1_800_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeRegistration(
        stake_credential(),
    )])
    .ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert_eq!(summary.signs, vec!["0/2"]);
    assert_eq!(summary.certificates[0].kind, "register");
}

#[test]
fn a_stake_certificate_says_whose_stake_key_it_names() {
    // The extension matches it against the wallet's other accounts and private
    // sessions: an old-style registration of one of their stake keys needs no
    // signature of that key's, and signing ties the two (1.5.0's release
    // review, X05). Every kind that names a stake key says which, the
    // account's own or anyone's; a script's, a pool's, a DRep's and the
    // committee's say none.
    let (_, rows) = swap();
    let other = CardanoAccount::from_phrase(PHRASE, 1)
        .unwrap()
        .key_hash(Role::Staking, 0)
        .unwrap();
    let key = || StakeCredential::AddrKeyhash(other);
    let (pool, drep) = (Hash::new([7; 28]), conway::DRep::Abstain);
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 1_800_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![
        conway::Certificate::StakeRegistration(key()),
        conway::Certificate::StakeDeregistration(key()),
        conway::Certificate::StakeDelegation(key(), pool),
        conway::Certificate::Reg(key(), 2_000_000),
        conway::Certificate::UnReg(key(), 2_000_000),
        conway::Certificate::VoteDeleg(key(), drep.clone()),
        conway::Certificate::StakeVoteDeleg(key(), pool, drep.clone()),
        conway::Certificate::StakeRegDeleg(key(), pool, 2_000_000),
        conway::Certificate::VoteRegDeleg(key(), drep.clone(), 2_000_000),
        conway::Certificate::StakeVoteRegDeleg(key(), pool, drep, 2_000_000),
        conway::Certificate::StakeRegistration(stake_credential()),
        conway::Certificate::StakeDelegation(StakeCredential::ScriptHash(Hash::new([6; 28])), pool),
        conway::Certificate::PoolRetirement(pool, 300),
        conway::Certificate::UnRegDRepCert(
            StakeCredential::AddrKeyhash(Hash::new([5; 28])),
            500_000_000,
        ),
    ])
    .ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    let theirs = Some(hex::encode(other));
    let named: Vec<(&str, bool, Option<String>)> = summary
        .certificates
        .iter()
        .map(|c| (c.kind.as_str(), c.own, c.credential.clone()))
        .collect();
    assert_eq!(
        named,
        vec![
            ("register", false, theirs.clone()),
            ("unregister", false, theirs.clone()),
            ("delegate", false, theirs.clone()),
            ("register", false, theirs.clone()),
            ("unregister", false, theirs.clone()),
            ("vote", false, theirs.clone()),
            ("delegate-vote", false, theirs.clone()),
            ("register-delegate", false, theirs.clone()),
            ("register-vote", false, theirs.clone()),
            ("register-delegate-vote", false, theirs),
            (
                "register",
                true,
                Some(hex::encode(account().key_hash(Role::Staking, 0).unwrap()))
            ),
            ("delegate", false, None),
            ("pool", false, None),
            ("drep", false, None),
        ]
    );
    // In the JSON the extension reads, by that name.
    let json = serde_json::to_value(&summary).unwrap();
    assert_eq!(
        json["certificates"][0]["credential"],
        serde_json::json!(hex::encode(other))
    );
    assert!(json["certificates"][12]["credential"].is_null());
}

/// Chunk 51, w2#1: a certificate under a script's stake credential needs no
/// key's signature. Conway asks a certificate for `credKeyHashWitness`, which a
/// script hasn't, and Shelley's registration (certificate 0) asks no witness at
/// all. So it leaves the transaction complete, as a script's zero withdrawal and
/// a script DRep's certificate already did; counted as someone else's signature,
/// it was refused without partialSign, and with it the window said others sign
/// too. A committee member's cold credential is the same: a script's needs no
/// key, a key's is someone else's. A pool's operator still signs.
#[test]
fn a_scripts_stake_certificate_needs_no_one_elses_signature() {
    use conway::Certificate as C;
    let script = || StakeCredential::ScriptHash(Hash::new([6; 28]));
    let key = || StakeCredential::AddrKeyhash(Hash::new([8; 28]));
    // The script's reward address on preprod: header 0xf0, then its hash.
    let script_reward_account = || {
        let mut bytes = vec![0xf0u8];
        bytes.extend_from_slice(&[6; 28]);
        Bytes::from(bytes)
    };
    let pool = Hash::new([7; 28]);
    // Its name, its certificates, its withdrawals, and whether it's complete.
    type Case = (&'static str, Vec<C>, Vec<(Bytes, u64)>, bool);
    let cases: Vec<Case> = vec![
        (
            "a script's zero withdrawal",
            vec![],
            vec![(script_reward_account(), 0)],
            true,
        ),
        (
            "a script DRep's registration",
            vec![C::RegDRepCert(script(), 500_000_000, Nullable::Null)],
            vec![],
            true,
        ),
        (
            "Shelley's registration, certificate 0",
            vec![C::StakeRegistration(script())],
            vec![],
            true,
        ),
        (
            "Conway's registration, certificate 7",
            vec![C::Reg(script(), 2_000_000)],
            vec![],
            true,
        ),
        (
            "a delegation",
            vec![C::StakeDelegation(script(), pool)],
            vec![],
            true,
        ),
        (
            "a vote delegation",
            vec![C::VoteDeleg(script(), conway::DRep::Abstain)],
            vec![],
            true,
        ),
        (
            "a hot key authorised by a script's cold credential",
            vec![C::AuthCommitteeHot(script(), key())],
            vec![],
            true,
        ),
        (
            "a resignation by a script's cold credential",
            vec![C::ResignCommitteeCold(script(), Nullable::Null)],
            vec![],
            true,
        ),
        // Someone else's key still signs.
        (
            "a hot key authorised by a key's cold credential",
            vec![C::AuthCommitteeHot(key(), script())],
            vec![],
            false,
        ),
        (
            "a pool's retirement",
            vec![C::PoolRetirement(pool, 300)],
            vec![],
            false,
        ),
    ];
    for (name, certificates, withdrawals, complete) in cases {
        let (_, rows) = swap();
        let mut b = body(
            vec![input(TX_A, 1)],
            vec![out(&ours(Role::Receive, 0), 3_600_000, None)],
        );
        b.certificates = NonEmptySet::try_from(certificates).ok();
        b.withdrawals = NonEmptyKeyValuePairs::try_from(withdrawals).ok();
        let tx = tx_hex(b);
        // Mesh's default: partialSign false.
        let summary =
            cip30::inspect_tx(&account(), &request(tx.clone(), rows.clone(), false)).unwrap();
        assert_eq!(
            (summary.others_sign, summary.complete),
            (usize::from(!complete), complete),
            "{name}"
        );
        let signed = cip30::sign_tx(&account(), &request(tx, rows, false));
        if complete {
            assert_eq!(signed.unwrap().summary.signs, vec!["0/2"], "{name}");
        } else {
            let e = signed.unwrap_err().to_string();
            assert!(
                e.contains("needs signatures the wallet can't give"),
                "{name}: {e}"
            );
        }
    }
}

#[test]
fn a_pool_registration_names_its_reward_accounts_stake_key() {
    // A pool's reward account takes no signature of its key's, so it can be
    // another of the wallet's stake keys, which signing ties to the account:
    // the extension is told it, as the stake key the certificate names, and
    // nothing more is asked to sign (1.5.0's last review, L1).
    let (_, rows) = swap();
    let other = CardanoAccount::from_phrase(PHRASE, 1)
        .unwrap()
        .key_hash(Role::Staking, 0)
        .unwrap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 1_800_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![pool_registration(vec![])]).ok();
    let summary =
        cip30::inspect_tx(&account(), &request(tx_hex(b.clone()), rows.clone(), true)).unwrap();
    let pool = &summary.certificates[0];
    assert_eq!(
        (pool.kind.as_str(), pool.own, pool.credential.clone()),
        ("pool", false, Some(hex::encode(other)))
    );
    // The operator still signs it, never the account's stake key.
    assert!(!summary.complete);
    assert_eq!(summary.signs, vec!["0/2"]);

    // A script's reward account names no key.
    let script = {
        let mut bytes = stake_account_bytes();
        bytes[0] = 0xf0 | (bytes[0] & 0x0f);
        bytes
    };
    let mut c = pool_registration(vec![]);
    if let conway::Certificate::PoolRegistration { reward_account, .. } = &mut c {
        *reward_account = Bytes::from(script);
    }
    b.certificates = NonEmptySet::try_from(vec![c]).ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(summary.certificates[0].credential, None);
}

/// 4 ₳ in from `0/2` and 1,000 ₳ of the account's rewards withdrawn, with
/// `back` coming back to `0/0` and the rest paid to someone else.
fn rewards_out(back: u64) -> String {
    let rewards = 1_000_000_000;
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![
            out(&ours(Role::Receive, 0), back, None),
            out(&theirs(), 4_000_000 + rewards - 200_000 - back, None),
        ],
    );
    b.withdrawals =
        NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), rewards)]).ok();
    tx_hex(b)
}

#[test]
fn rewards_paid_to_someone_else_are_what_the_account_sends() {
    let (_, rows) = swap();
    let summary = cip30::inspect_tx(
        &account(),
        &request(rewards_out(3_800_000), rows.clone(), false),
    )
    .unwrap();
    assert_eq!(summary.net_lovelace, "-1000200000", "1,000.2 ₳ leave");
    assert_eq!(summary.staking_lovelace, "1000000000");
    assert_eq!(
        summary.spent_lovelace, "4000000",
        "still what its UTxOs put in"
    );
    assert_eq!(summary.signs, vec!["0/2", "stake"]);

    // Withdrawn back to the account, the rewards were its own already: only the fee goes.
    let summary = cip30::inspect_tx(
        &account(),
        &request(rewards_out(1_003_800_000), rows, false),
    )
    .unwrap();
    assert_eq!(summary.net_lovelace, "-200000");
    assert_eq!(summary.staking_lovelace, "1000000000");
}

#[test]
fn a_deposit_refund_paid_to_someone_else_is_what_the_account_sends() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![
            out(&ours(Role::Receive, 0), 3_800_000, None),
            out(&theirs(), 2_000_000, None),
        ],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnReg(
        stake_credential(),
        2_000_000,
    )])
    .ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert_eq!(summary.net_lovelace, "-2200000");
    assert_eq!(summary.staking_lovelace, "2000000");
    assert_eq!(summary.certificates[0].refund.as_deref(), Some("2000000"));
}

/// 4 ₳ in from `0/2`, the account's stake key deregistered with the old
/// certificate, 3.8 ₳ back to `0/0` and 2 ₳ paid to someone else.
fn old_deregistration(credential: StakeCredential) -> String {
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![
            out(&ours(Role::Receive, 0), 3_800_000, None),
            out(&theirs(), 2_000_000, None),
        ],
    );
    b.certificates =
        NonEmptySet::try_from(vec![conway::Certificate::StakeDeregistration(credential)]).ok();
    tx_hex(b)
}

#[test]
fn an_old_deregistration_with_the_keys_deposit_is_counted_as_conways() {
    // The refund is the deposit the key paid, which the extension reads
    // (Koios's account_info), as a string or a number.
    let (_, rows) = swap();
    let tx = old_deregistration(stake_credential());
    for deposit in [serde_json::json!("2000000"), serde_json::json!(2_000_000)] {
        let request: TxRequest = serde_json::from_value(serde_json::json!({
            "network": "preprod",
            "txCbor": tx,
            "keys": keys(),
            "inputs": [{
                "tx_hash": TX_A,
                "tx_index": 1,
                "address": ours(Role::Receive, 2).to_bech32().unwrap(),
                "value": "4000000",
            }],
            "stakeDeposit": deposit,
        }))
        .unwrap();
        assert_eq!(request.stake_deposit, Some(2_000_000));
        let summary = cip30::inspect_tx(&account(), &request).unwrap();
        assert_eq!(summary.net_lovelace, "-2200000", "2 ₳ of it leave");
        assert_eq!(summary.staking_lovelace, "2000000");
        assert_eq!(summary.spent_lovelace, "4000000");
        let cert = &summary.certificates[0];
        assert!(cert.own);
        assert_eq!(cert.kind, "unregister");
        assert_eq!(cert.refund.as_deref(), Some("2000000"));
        assert_eq!(summary.signs, vec!["0/2", "stake"]);
    }

    // Shown the same as Conway's, which says its refund.
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![
            out(&ours(Role::Receive, 0), 3_800_000, None),
            out(&theirs(), 2_000_000, None),
        ],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnReg(
        stake_credential(),
        2_000_000,
    )])
    .ok();
    let conways = cip30::inspect_tx(&account(), &request(tx_hex(b), rows.clone(), false)).unwrap();
    let old = cip30::inspect_tx(
        &account(),
        &TxRequest {
            stake_deposit: Some(2_000_000),
            ..request(tx, rows.clone(), false)
        },
    )
    .unwrap();
    assert_eq!(old.net_lovelace, conways.net_lovelace);
    assert_eq!(old.staking_lovelace, conways.staking_lovelace);
    assert_eq!(old.certificates[0].refund, conways.certificates[0].refund);

    // Someone else's stays theirs, deposit or not.
    let summary = cip30::inspect_tx(
        &account(),
        &TxRequest {
            stake_deposit: Some(2_000_000),
            ..request(
                old_deregistration(StakeCredential::AddrKeyhash(Hash::new([9; 28]))),
                rows,
                true,
            )
        },
    )
    .unwrap();
    assert_eq!(summary.staking_lovelace, "0");
    assert!(!summary.certificates[0].own);
    assert_eq!(summary.certificates[0].refund, None);

    // A deposit that isn't an amount is refused, not taken for none.
    let bad = serde_json::from_value::<TxRequest>(serde_json::json!({
        "network": "preprod", "txCbor": "", "keys": [], "inputs": [], "stakeDeposit": "2 ADA",
    }));
    assert!(bad.is_err());
}

#[test]
fn an_old_deregistration_of_the_accounts_stake_key_is_refused_without_its_deposit() {
    // Its refund isn't in the certificate, so what leaves can't be counted.
    let (_, rows) = swap();
    // Left out of the JSON, as a private session's request does.
    let left_out: TxRequest = serde_json::from_value(serde_json::json!({
        "network": "preprod", "txCbor": "", "keys": [], "inputs": [],
    }))
    .unwrap();
    assert_eq!(left_out.stake_deposit, None);
    let mut b = body(vec![input(TX_A, 1)], vec![out(&theirs(), 5_800_000, None)]);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDeregistration(
        stake_credential(),
    )])
    .ok();
    let refused =
        cip30::inspect_tx(&account(), &request(tx_hex(b.clone()), rows.clone(), true)).unwrap_err();
    assert!(refused.to_string().contains("old kind of certificate"));

    // Someone else's is theirs to count.
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDeregistration(
        StakeCredential::AddrKeyhash(Hash::new([9; 28])),
    )])
    .ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(summary.staking_lovelace, "0");
    assert!(!summary.certificates[0].own);
}

/// The account's payment key `0/0` under another staking part.
fn our_key_with(delegation: ShelleyDelegationPart) -> Address {
    Address::Shelley(ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::key_hash(account().key_hash(Role::Receive, 0).unwrap()),
        delegation,
    ))
}

#[test]
fn the_accounts_key_under_someone_elses_staking_is_someone_elses_address() {
    // The ADA there is the account's to spend, but its stake earns and votes
    // for whoever holds the staking part, so it's paid, not change.
    let (_, rows) = swap();
    let franken = [
        our_key_with(ShelleyDelegationPart::Key(Hash::new([9; 28]))),
        our_key_with(ShelleyDelegationPart::Null),
        our_key_with(ShelleyDelegationPart::Pointer(Pointer::new(1, 2, 3))),
    ];
    let mut outputs: Vec<_> = franken.iter().map(|a| out(a, 1_000_000, None)).collect();
    outputs.push(out(&ours(Role::Receive, 0), 800_000, None));
    let tx = tx_hex(body(vec![input(TX_A, 1)], outputs));
    let summary = cip30::inspect_tx(&account(), &request(tx, rows.clone(), false)).unwrap();
    assert_eq!(summary.paid.len(), 3);
    for (paid, address) in summary.paid.iter().zip(&franken) {
        assert_eq!(paid.address, address.to_bech32().unwrap());
        assert!(paid.own_payment_key);
    }
    assert_eq!(summary.own_outputs.len(), 1);
    assert_eq!(summary.returned_lovelace, "800000");
    assert_eq!(summary.net_lovelace, "-3200000");

    // Someone else's address is just someone else's.
    let tx = tx_hex(body(
        vec![input(TX_A, 1)],
        vec![out(&theirs(), 3_800_000, None)],
    ));
    let summary = cip30::inspect_tx(&account(), &request(tx, rows.clone(), false)).unwrap();
    assert!(!summary.paid[0].own_payment_key);

    // A collateral return there would hand the collateral's stake away too.
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 5_000_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_A, 1)]).ok();
    b.collateral_return = Some(out(&franken[0], 3_700_000, None));
    let refused = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("collateral would go to someone else")
    );
}

/// Pool `[7; 28]`'s registration, owned by `owners`.
fn pool_registration(owners: Vec<Hash<28>>) -> conway::Certificate {
    conway::Certificate::PoolRegistration {
        operator: Hash::new([7; 28]),
        vrf_keyhash: Hash::new([8; 32]),
        pledge: 0,
        cost: 170_000_000,
        margin: pallas_primitives::RationalNumber {
            numerator: 1,
            denominator: 100,
        },
        reward_account: Bytes::from(
            CardanoAccount::from_phrase(PHRASE, 1)
                .unwrap()
                .stake_address(true)
                .unwrap()
                .to_vec(),
        ),
        pool_owners: Set::from(owners),
        relays: vec![],
        pool_metadata: Nullable::Null,
    }
}

#[test]
fn a_pool_that_makes_the_accounts_stake_key_its_owner_is_refused() {
    // "Delegate to us", with the pool's registration naming the stake key an
    // owner: the one stake signature would sign for both.
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 3_800_000, None)],
    );
    let stake = account().key_hash(Role::Staking, 0).unwrap();
    b.certificates = NonEmptySet::try_from(vec![
        conway::Certificate::StakeDelegation(stake_credential(), Hash::new([7; 28])),
        pool_registration(vec![Hash::new([9; 28]), stake]),
    ])
    .ok();
    let refused =
        cip30::inspect_tx(&account(), &request(tx_hex(b.clone()), rows.clone(), true)).unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("makes your stake key an owner of stake pool pool1")
    );

    // Someone else's pool, registered or retired, is named, and says which.
    b.certificates = NonEmptySet::try_from(vec![
        pool_registration(vec![Hash::new([9; 28])]),
        conway::Certificate::PoolRetirement(Hash::new([7; 28]), 300),
    ])
    .ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    let pool = summary.certificates[0].pool.clone().unwrap();
    assert!(pool.starts_with("pool1"));
    assert_eq!(summary.certificates[0].kind, "pool");
    assert_eq!(
        summary.certificates[0].pool_action.as_deref(),
        Some("register")
    );
    assert_eq!(summary.certificates[1].pool.as_deref(), Some(pool.as_str()));
    assert_eq!(
        summary.certificates[1].pool_action.as_deref(),
        Some("retire")
    );
    assert!(!summary.complete, "the pool's keys sign it too");
}

#[test]
fn a_collateral_return_to_someone_else_is_refused() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 5_000_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_A, 1)]).ok();
    b.collateral_return = Some(out(&theirs(), 3_700_000, None));
    let refused =
        cip30::inspect_tx(&account(), &request(tx_hex(b.clone()), rows.clone(), true)).unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("collateral would go to someone else")
    );

    b.collateral_return = Some(out(&ours(Role::Receive, 0), 3_700_000, None));
    b.total_collateral = Some(300_000);
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    let collateral = summary.collateral.unwrap();
    assert_eq!(collateral.own, 1);
    assert_eq!(collateral.at_risk, "300000");
    assert_eq!(
        summary.signs,
        vec!["0/0", "0/2"],
        "the collateral's key signs too"
    );
}

#[test]
fn a_collateral_return_the_wallet_cannot_price_is_refused() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 5_000_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_A, 1)]).ok();
    let account = account();
    for script in [
        conway::ScriptRef::NativeScript(conway::NativeScript::ScriptPubkey(Hash::new([1; 28]))),
        conway::ScriptRef::PlutusV3Script(pallas_primitives::PlutusScript(Bytes::from(vec![]))),
    ] {
        let mut returned = out(&ours(Role::Receive, 0), 3_700_000, None);
        let conway::PseudoTransactionOutput::PostAlonzo(output) = &mut returned else {
            unreachable!()
        };
        output.script_ref = Some(CborWrap(script));
        b.collateral_return = Some(returned);
        let req = request(tx_hex(b.clone()), rows.clone(), true);
        let refused = cip30::inspect_tx(&account, &req).unwrap_err();
        assert!(refused.to_string().contains("reference script"));
    }
}

/// Chunk 51, t1f#4: what the collateral puts at risk is the account's own
/// collateral less what comes back to it. A site's collateral found beside it
/// is the site's: counted in, the window said 15 ₳ put up and 3 ₳ at risk, where
/// the account's 5 ₳ comes back whole in the 12 ₳ return.
#[test]
fn the_sites_collateral_beside_the_accounts_isnt_the_accounts() {
    let rows = vec![
        row(TX_A, 0, &ours(Role::Receive, 0), 6_000_000, &[]),
        row(TX_A, 1, &ours(Role::Receive, 0), 5_000_000, &[]),
        row(TX_B, 3, &theirs(), 10_000_000, &[]),
    ];
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 5_800_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_A, 1), input(TX_B, 3)]).ok();
    b.collateral_return = Some(out(&ours(Role::Receive, 0), 12_000_000, None));
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    let collateral = summary.collateral.unwrap();
    assert_eq!(
        (
            collateral.own,
            collateral.lovelace.as_str(),
            collateral.at_risk.as_str(),
            collateral.returned_lovelace.as_deref(),
        ),
        (1, "5000000", "0", Some("12000000"))
    );
}

/// Chunk 51, t1f#3: no sum of amounts the bytes or the rows decide wraps. The
/// module has no overflow checks of its own (wasm-release), so an unchecked
/// sum wraps: three of the account's UTxOs of 2^63 - 1 of a token (one mint
/// holds that much) totalled 2^63 - 3, and the window understated what leaves
/// by about 1.8 x 10^19 of it. ADA past a u64 is more than there is, and is
/// refused. A token's total is a u128 (chunk 51, w2#5): the ledger takes a
/// transaction spending all three, so it's read exactly, never refused.
#[test]
fn amounts_past_what_a_u64_holds_are_never_wrapped() {
    const MOST_A_MINT_MAKES: u64 = 9_223_372_036_854_775_807;
    let said = |b: conway::TransactionBody, rows: Vec<KoiosRow>| {
        cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true))
            .map(|s| {
                let tokens: Vec<_> = s.net_tokens.iter().map(|t| t.quantity.clone()).collect();
                format!("read: net {} lovelace, {tokens:?}", s.net_lovelace)
            })
            .unwrap_or_else(|e| e.to_string())
    };

    // The token: three of the account's UTxOs, spent together.
    let rows: Vec<KoiosRow> = (0..3)
        .map(|i| {
            row(
                TX_A,
                i,
                &ours(Role::Receive, 0),
                2_000_000,
                &[(POLICY, "0000", MOST_A_MINT_MAKES)],
            )
        })
        .collect();
    let tokens = said(
        body(
            (0..3).map(|i| input(TX_A, i)).collect(),
            vec![out(&theirs(), 5_800_000, None)],
        ),
        rows,
    );

    // ADA: two of the account's own outputs, half a u64 and more each.
    let half = u64::MAX / 2 + 1;
    let ada = said(
        body(
            vec![input(TX_A, 0)],
            vec![
                out(&ours(Role::Receive, 0), half, None),
                out(&ours(Role::Change, 0), half, None),
            ],
        ),
        vec![row(TX_A, 0, &ours(Role::Receive, 0), 2_000_000, &[])],
    );

    // Staking: an unregistration's refund and a withdrawal of the account's.
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 1_800_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnReg(
        stake_credential(),
        u64::MAX - 10,
    )])
    .ok();
    b.withdrawals =
        NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), 100)]).ok();
    let staking = said(
        b,
        vec![row(TX_A, 0, &ours(Role::Receive, 0), 2_000_000, &[])],
    );

    assert_eq!(
        [tokens.as_str(), ada.as_str(), staking.as_str()],
        [
            // 3 × (2^63 - 1) of the token leaves: past a u64, exactly.
            r#"read: net -6000000 lovelace, ["-27670116110564327421"]"#,
            "an ADA amount overflows",
            "an ADA amount overflows"
        ]
    );
}

// --- The account's other keys as payment keys (the 2026-11-02 report) -------

/// The enterprise address of a key hash. No wallet hands one out for the
/// stake key, but that key's signature spends what's there all the same.
fn enterprise(hash: Hash<28>) -> Address {
    ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Key(hash),
        ShelleyDelegationPart::Null,
    )
    .into()
}

fn stake_hash() -> Hash<28> {
    account().key_hash(Role::Staking, 0).unwrap()
}

/// Every kind of address paid to a key hash: its own enterprise address, and
/// the hash under the account's stake key, someone else's, a script's or a
/// pointer. The ledger takes the key's signature for each alike, whatever the
/// staking part: tested on the enterprise address alone, `owner` could be
/// narrowed to it and nothing would fail (1.7.2's release review, pr358#1),
/// and with no script's staking part, it could skip those (1.7.2's review of
/// its fixes, r2-critic#1).
fn paid_to(hash: Hash<28>) -> Vec<(&'static str, Address)> {
    let with = |delegation: ShelleyDelegationPart| -> Address {
        ShelleyAddress::new(Network::Testnet, ShelleyPaymentPart::Key(hash), delegation).into()
    };
    vec![
        ("enterprise", enterprise(hash)),
        (
            "base, the account's stake",
            with(ShelleyDelegationPart::Key(stake_hash())),
        ),
        (
            "base, someone else's stake",
            with(ShelleyDelegationPart::Key(their_stake())),
        ),
        (
            "base, a script's stake",
            with(ShelleyDelegationPart::Script(Hash::new([7; 28]))),
        ),
        (
            "pointer",
            with(ShelleyDelegationPart::Pointer(Pointer::new(1, 2, 3))),
        ),
    ]
}

/// `tx_hex`, marked to fail its scripts: the ledger takes the collateral.
fn failing_tx_hex(body: conway::TransactionBody) -> String {
    let mut tx = conway::Tx::decode_fragment(&hex::decode(tx_hex(body)).unwrap()).unwrap();
    tx.success = false;
    hex::encode(tx.encode_fragment().unwrap())
}

#[test]
fn an_input_at_the_stake_keys_own_address_is_the_accounts() {
    for (shape, address) in paid_to(stake_hash()) {
        let rows = vec![row(TX_B, 0, &address, 5_000_000, &[])];
        let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 4_800_000, None)]);
        b.required_signers = NonEmptySet::try_from(vec![stake_hash()]).ok();
        let summary =
            cip30::inspect_tx(&account(), &request(tx_hex(b), rows.clone(), false)).unwrap();
        assert_eq!(summary.own_inputs, 1, "{shape}");
        assert_eq!(summary.spent_lovelace, "5000000", "{shape}");
        assert_eq!(
            summary.net_lovelace, "-5000000",
            "{shape}: all of it leaves"
        );
        assert_eq!(summary.signs, vec!["stake"], "{shape}");
        assert_eq!(
            summary.others_sign, 0,
            "{shape}: no one else's key is needed"
        );
        assert!(summary.complete, "{shape}");

        // Its key signs for it with no required signer naming it.
        let tx = tx_hex(body(
            vec![input(TX_B, 0)],
            vec![out(&theirs(), 4_800_000, None)],
        ));
        let signed = cip30::sign_tx(&account(), &request(tx, rows, false)).unwrap();
        assert_eq!(signed.summary.signs, vec!["stake"], "{shape}");
    }
}

#[test]
fn collateral_at_the_stake_keys_own_address_is_the_accounts() {
    // The report's transaction: a site's input, the account's collateral at
    // its stake key's address, the stake key a required signer.
    for (shape, address) in paid_to(stake_hash()) {
        let rows = vec![
            row(TX_A, 0, &theirs(), 10_000_000, &[]),
            row(TX_B, 0, &address, 5_000_000, &[]),
        ];
        let mut b = body(
            vec![input(TX_A, 0)],
            vec![out(&ours(Role::Receive, 0), 4_700_000, None)],
        );
        b.collateral = NonEmptySet::try_from(vec![input(TX_B, 0)]).ok();
        b.required_signers = NonEmptySet::try_from(vec![stake_hash()]).ok();
        b.total_collateral = Some(500_000);
        let refused = |tx: String| {
            let request = request(tx, rows.clone(), true);
            assert!(cip30::sign_tx(&account(), &request).is_err(), "{shape}");
            cip30::inspect_tx(&account(), &request)
                .unwrap_err()
                .to_string()
        };

        b.collateral_return = Some(out(&theirs(), 4_500_000, None));
        let err = refused(tx_hex(b.clone()));
        assert!(
            err.contains("collateral would go to someone else"),
            "{shape}: {err}"
        );

        b.collateral_return = Some(out(&ours(Role::Receive, 0), 4_500_000, None));
        let err = refused(failing_tx_hex(b.clone()));
        assert!(err.contains("marked to fail"), "{shape}: {err}");

        let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
        let collateral = summary.collateral.unwrap();
        assert_eq!(collateral.own, 1, "{shape}");
        assert_eq!(collateral.lovelace, "5000000", "{shape}");
        assert_eq!(collateral.at_risk, "500000", "{shape}");
        assert_eq!(summary.signs, vec!["stake"], "{shape}");
        assert_eq!(
            summary.others_sign, 1,
            "{shape}: only the site's input's key"
        );
    }
}

#[test]
fn the_other_network_is_refused() {
    let (_, rows) = swap();
    let mainnet = account().base_address(false, Role::Receive, 0).unwrap();
    let tx = tx_hex(body(
        vec![input(TX_A, 1)],
        vec![out(&mainnet, 3_000_000, None)],
    ));
    let refused = cip30::inspect_tx(&account(), &request(tx, rows.clone(), false)).unwrap_err();
    assert!(refused.to_string().contains("mainnet"));

    let mut b = body(vec![input(TX_A, 1)], vec![]);
    b.network_id = Some(pallas_primitives::NetworkId::Mainnet);
    assert!(cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).is_err());
}

/// `request` for mainnet.
fn on_mainnet(mut request: TxRequest) -> TxRequest {
    request.network = "mainnet".into();
    request
}

#[test]
fn a_utxo_on_the_other_network_is_never_spent() {
    // The account's keys are the same on both networks, and a signature
    // doesn't say which: signed "on preprod", it would spend a mainnet UTxO
    // on mainnet. A preprod site can find the account's mainnet address.
    let (_, mut rows) = swap();
    let mainnet = account().base_address(false, Role::Receive, 0).unwrap();
    rows.push(row(TX_B, 0, &mainnet, 1_000_000_000, &[]));
    let refused = |b: conway::TransactionBody, rows: &[KoiosRow], mainnet: bool| -> String {
        let tx = tx_hex(b);
        let mut words = String::new();
        for partial_sign in [true, false] {
            let mut request = request(tx.clone(), rows.to_vec(), partial_sign);
            if mainnet {
                request = on_mainnet(request);
            }
            words = cip30::inspect_tx(&account(), &request)
                .unwrap_err()
                .to_string();
            assert!(words.contains("spends a UTxO on"), "{words}");
            assert!(cip30::sign_tx(&account(), &request).is_err());
        }
        words
    };

    // Spent alone, to someone else.
    let words = refused(
        body(
            vec![input(TX_B, 0)],
            vec![out(&theirs(), 999_800_000, None)],
        ),
        &rows,
        false,
    );
    assert!(words.contains(&format!("on mainnet ({TX_B}#0)")), "{words}");
    assert!(words.contains("the wallet is on preprod"), "{words}");

    // Beside the account's own.
    refused(
        body(
            vec![input(TX_A, 1), input(TX_B, 0)],
            vec![out(&ours(Role::Receive, 0), 1_003_800_000, None)],
        ),
        &rows,
        false,
    );

    // As collateral.
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 3_800_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_B, 0)]).ok();
    refused(b, &rows, false);

    // Someone else's is no more this network's.
    let their_mainnet = CardanoAccount::from_phrase(PHRASE, 1)
        .unwrap()
        .base_address(false, Role::Receive, 0)
        .unwrap();
    let mut theirs_too = rows.clone();
    theirs_too.push(row(TX_B, 1, &their_mainnet, 5_000_000, &[]));
    refused(
        body(
            vec![input(TX_A, 1), input(TX_B, 1)],
            vec![out(&ours(Role::Receive, 0), 8_800_000, None)],
        ),
        &theirs_too,
        false,
    );

    // And the other way: a preprod UTxO on mainnet.
    let mainnet_rows = vec![row(TX_B, 0, &mainnet, 5_000_000, &[])];
    let mut both = mainnet_rows.clone();
    both.push(row(TX_A, 1, &ours(Role::Receive, 2), 4_000_000, &[]));
    let words = refused(
        body(
            vec![input(TX_B, 0), input(TX_A, 1)],
            vec![out(&mainnet, 8_800_000, None)],
        ),
        &both,
        true,
    );
    assert!(words.contains("on a test network"), "{words}");

    // On its own network it's the account's, as ever.
    let summary = cip30::inspect_tx(
        &account(),
        &on_mainnet(request(
            tx_hex(body(
                vec![input(TX_B, 0)],
                vec![out(&mainnet, 4_800_000, None)],
            )),
            mainnet_rows,
            false,
        )),
    )
    .unwrap();
    assert_eq!(summary.signs, vec!["0/0"]);
    assert_eq!(summary.own_inputs, 1);
}

#[test]
fn the_stake_key_never_signs_what_could_be_the_other_networks() {
    // A certificate names no network, and the stake key is the same on both.
    // Spending only what preprod's Koios can't find, paying no one, a
    // delegation, a vote or a deregistration of the account's stake signed
    // "on preprod" would count on mainnet, its inputs and fee a site's there.
    let (_, mut rows) = swap();
    rows.push(row(TX_B, 8, &theirs(), 5_000_000, &[]));
    let stake = account().key_hash(Role::Staking, 0).unwrap();
    let certified = |cert: conway::Certificate| {
        let mut b = body(vec![input(TX_B, 7)], vec![]);
        b.certificates = NonEmptySet::try_from(vec![cert]).ok();
        b
    };
    let named = |mut b: conway::TransactionBody| {
        b.required_signers = NonEmptySet::try_from(vec![stake]).ok();
        b
    };
    let untied = [
        certified(conway::Certificate::StakeDelegation(
            stake_credential(),
            Hash::new([7; 28]),
        )),
        certified(conway::Certificate::VoteDeleg(
            stake_credential(),
            conway::DRep::Key(Hash::new([5; 28])),
        )),
        certified(conway::Certificate::UnReg(stake_credential(), 2_000_000)),
        named(body(vec![input(TX_B, 7)], vec![])),
    ];
    for b in untied {
        for partial_sign in [true, false] {
            let request = request(tx_hex(b.clone()), rows.clone(), partial_sign);
            let refused = cip30::inspect_tx(&account(), &request)
                .unwrap_err()
                .to_string();
            assert!(refused.contains("ties it to preprod"), "{refused}");
            assert!(refused.contains("staking on mainnet"), "{refused}");
            assert!(cip30::sign_tx(&account(), &request).is_err());
        }
        // On mainnet, the same transaction could be a test network's.
        let refused = cip30::inspect_tx(
            &account(),
            &on_mainnet(request(tx_hex(b.clone()), vec![], true)),
        )
        .unwrap_err()
        .to_string();
        assert!(refused.contains("staking on a test network"), "{refused}");

        // Anything that names preprod ties it there: the ledger holds it to it.
        let mut pays = b.clone();
        pays.outputs = vec![out(&theirs(), 1_000_000, None)];
        let mut says = b.clone();
        says.network_id = Some(pallas_primitives::NetworkId::Testnet);
        let mut withdraws = b.clone();
        withdraws.withdrawals =
            NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), 0)]).ok();
        let mut found = b.clone();
        found.inputs = Set::from(vec![input(TX_B, 8)]);
        for tied in [pays, says, withdraws, found] {
            let signed =
                cip30::sign_tx(&account(), &request(tx_hex(tied), rows.clone(), true)).unwrap();
            assert_eq!(signed.summary.signs, vec!["stake"]);
        }
    }

    // Someone else's certificate has the account sign nothing, and isn't refused.
    let theirs_only = certified(conway::Certificate::StakeDelegation(
        StakeCredential::AddrKeyhash(Hash::new([9; 28])),
        Hash::new([7; 28]),
    ));
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(theirs_only), rows, true)).unwrap();
    assert!(summary.signs.is_empty());
}

/// Chunk 51, t1f#1: a withdrawal from the account's reward address on the
/// other network is refused, so it never ties a transaction to this one.
/// Taken as the account's, it would have the stake key sign: one key on both
/// networks, a delegation "on preprod" counted on mainnet, its inputs a site's
/// there (chunk 29's hole, reopened through a withdrawal).
#[test]
fn a_withdrawal_on_the_other_network_never_ties_a_delegation_to_this_one() {
    let stake = account().key_hash(Role::Staking, 0).unwrap();
    let mut b = body(vec![input(TX_B, 7)], vec![]);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDelegation(
        StakeCredential::AddrKeyhash(stake),
        Hash::new([7; 28]),
    )])
    .ok();
    b.withdrawals = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(account().stake_address(false).unwrap().to_vec()),
        0,
    )])
    .ok();
    let rows = vec![row(TX_B, 8, &theirs(), 5_000_000, &[])];
    for partial_sign in [true, false] {
        let request = request(tx_hex(b.clone()), rows.clone(), partial_sign);
        let read = cip30::inspect_tx(&account(), &request)
            .map(|s| format!("read, signed by {:?}", s.signs))
            .unwrap_or_else(|e| e.to_string());
        assert!(read.contains("withdraws from mainnet"), "{read}");
        assert!(cip30::sign_tx(&account(), &request).is_err());
    }
}

/// A Byron address: mainnet's with no network magic, a test network's with
/// preprod's (1).
fn byron(magic: Option<u32>) -> Address {
    use pallas_addresses::byron::{
        AddrAttrProperty, AddrAttrs, AddrType, AddressPayload, ByronAddress, SpendingData,
    };
    use pallas_codec::minicbor::bytes::ByteVec;
    let attributes: AddrAttrs = magic
        .map(|m| AddrAttrProperty::NetworkTag(ByteVec::from(minicbor::to_vec(m).unwrap())))
        .into_iter()
        .collect::<Vec<_>>()
        .into();
    Address::Byron(ByronAddress::from_decoded(AddressPayload::new(
        AddrType::PubKey,
        SpendingData::PubKey(ByteVec::from(vec![7; 64])),
        attributes,
    )))
}

#[test]
fn a_byron_address_on_the_other_network_is_refused() {
    // Pallas gives a Byron address no network. With no network magic, the
    // ledger reads it as mainnet's.
    let (_, rows) = swap();
    let pays = |to: Address, mainnet: bool| {
        let (tx, rows) = if mainnet {
            let ours = account().base_address(false, Role::Receive, 0).unwrap();
            (
                tx_hex(body(vec![input(TX_B, 0)], vec![out(&to, 4_800_000, None)])),
                vec![row(TX_B, 0, &ours, 5_000_000, &[])],
            )
        } else {
            (
                tx_hex(body(vec![input(TX_A, 1)], vec![out(&to, 3_800_000, None)])),
                rows.clone(),
            )
        };
        let request = request(tx, rows, false);
        cip30::inspect_tx(
            &account(),
            &if mainnet {
                on_mainnet(request)
            } else {
                request
            },
        )
    };

    let refused = pays(byron(None), false).unwrap_err().to_string();
    assert!(
        refused.contains("pays an address on mainnet, and the wallet is on preprod"),
        "{refused}"
    );
    let refused = pays(byron(Some(1)), true).unwrap_err().to_string();
    assert!(
        refused.contains("pays an address on a test network, and the wallet is on mainnet"),
        "{refused}"
    );

    // Each on its own network is paid as any address is.
    let summary = pays(byron(Some(1)), false).unwrap();
    assert_eq!(summary.paid.len(), 1);
    assert_eq!(summary.net_lovelace, "-4000000");
    let summary = pays(byron(None), true).unwrap();
    assert_eq!(summary.paid.len(), 1);
    assert_eq!(summary.signs, vec!["0/0"]);

    // The collateral's return too.
    let mut b = body(
        vec![input(TX_A, 0)],
        vec![out(&ours(Role::Receive, 0), 5_000_000, None)],
    );
    b.collateral = NonEmptySet::try_from(vec![input(TX_A, 1)]).ok();
    b.collateral_return = Some(out(&byron(None), 3_700_000, None));
    let refused = cip30::inspect_tx(&account(), &request(tx_hex(b.clone()), rows.clone(), true))
        .unwrap_err()
        .to_string();
    assert!(
        refused.contains("its collateral would go to an address on mainnet"),
        "{refused}"
    );
    // A Shelley one on the other network, even with the account's keys.
    b.collateral_return = Some(out(
        &account().base_address(false, Role::Receive, 0).unwrap(),
        3_700_000,
        None,
    ));
    let refused = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true))
        .unwrap_err()
        .to_string();
    assert!(
        refused.contains("its collateral would go to an address on mainnet"),
        "{refused}"
    );
}

/// A UTxO row at a Byron address, as Koios and the data layer write one: in
/// base58, as db-sync stores it, since a Byron address has no bech32 form.
fn byron_row(tx: &str, index: u64, address: &Address, lovelace: u64) -> KoiosRow {
    let Address::Byron(b) = address else {
        panic!("a Byron address")
    };
    serde_json::from_value(serde_json::json!({
        "tx_hash": tx,
        "tx_index": index,
        "address": b.to_base58(),
        "value": lovelace.to_string(),
        "asset_list": [],
    }))
    .unwrap()
}

/// Chunk 51, w2#6: a found input at a Byron address is someone else's, which
/// its owner's bootstrap witness spends. Read as bech32 only, its row failed the
/// whole read ("has an unreadable address"), so a site's trade spending a
/// counterparty's Byron UTxO was refused, though the ledger takes it. Its
/// network is its magic's, as an output's is.
#[test]
fn a_counterpartys_byron_input_is_someone_elses() {
    let them = byron(None);
    let mainnet = account().base_address(false, Role::Receive, 0).unwrap();
    // A trade: the account's 5 ₳ and the counterparty's 10 ₳ in, 9.8 ₳ to the
    // account and 5 ₳ to them.
    let tx = tx_hex(body(
        vec![input(TX_A, 0), input(TX_B, 0)],
        vec![out(&mainnet, 9_800_000, None), out(&them, 5_000_000, None)],
    ));
    let rows = vec![
        row(TX_A, 0, &mainnet, 5_000_000, &[]),
        byron_row(TX_B, 0, &them, 10_000_000),
    ];
    let partial = on_mainnet(request(tx.clone(), rows.clone(), true));
    let summary = cip30::inspect_tx(&account(), &partial)
        .unwrap_or_else(|e| panic!("a found Byron input refused the whole read: {e}"));
    assert!(summary.unknown_inputs.is_empty());
    assert_eq!(summary.others_sign, 1, "its owner's bootstrap witness");
    assert!(!summary.complete);
    assert_eq!(summary.signs, vec!["0/0"]);
    let signed = cip30::sign_tx(&account(), &partial).unwrap();
    assert_eq!(signed.summary.signs, vec!["0/0"]);
    // Without partialSign it needs a signature the wallet can't give.
    let e = cip30::sign_tx(&account(), &on_mainnet(request(tx, rows, false)))
        .unwrap_err()
        .to_string();
    assert!(e.contains("needs signatures the wallet can't give"), "{e}");

    // A Byron UTxO on the other network is refused, as a Shelley one is.
    let (_, mut rows) = swap();
    rows.push(byron_row(TX_B, 0, &byron(None), 10_000_000));
    let tx = tx_hex(body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out(&ours(Role::Receive, 0), 13_800_000, None)],
    ));
    let e = cip30::inspect_tx(&account(), &request(tx, rows, true))
        .unwrap_err()
        .to_string();
    assert!(e.contains("spends a UTxO on mainnet"), "{e}");
    let tx = tx_hex(body(
        vec![input(TX_A, 0), input(TX_B, 0)],
        vec![out(&mainnet, 13_800_000, None)],
    ));
    let rows = vec![
        row(TX_A, 0, &mainnet, 5_000_000, &[]),
        byron_row(TX_B, 0, &byron(Some(1)), 10_000_000),
    ];
    let e = cip30::inspect_tx(&account(), &on_mainnet(request(tx, rows, true)))
        .unwrap_err()
        .to_string();
    assert!(e.contains("spends a UTxO on a test network"), "{e}");
}

/// Chunk 51, w2#6: a Byron payee is shown as its base58, the form it was given
/// in and every explorer writes, never as its CBOR in hex.
#[test]
fn a_byron_payee_shows_as_its_base58() {
    let them = byron(None);
    let Address::Byron(b) = &them else {
        unreachable!("a Byron address")
    };
    let mainnet = account().base_address(false, Role::Receive, 0).unwrap();
    let tx = tx_hex(body(
        vec![input(TX_A, 0)],
        vec![out(&them, 4_800_000, None)],
    ));
    let rows = vec![row(TX_A, 0, &mainnet, 5_000_000, &[])];
    let summary = cip30::inspect_tx(&account(), &on_mainnet(request(tx, rows, false))).unwrap();
    assert_eq!(summary.paid.len(), 1);
    assert_eq!(
        summary.paid[0].address,
        b.to_base58(),
        "not its CBOR ({})",
        them.to_hex()
    );
}

#[test]
fn a_payment_into_seedelf_says_whether_it_has_a_register() {
    let (_, rows) = swap();
    let contract = seedelf_core::address::wallet_contract(
        true,
        seedelf_core::constants::get_config(1, true)
            .unwrap()
            .contract
            .wallet_contract_hash,
    );
    let tx = tx_hex(body(
        vec![input(TX_A, 1)],
        vec![
            out(&contract, 2_000_000, Some(REGISTER_DATUM)),
            out(&contract, 1_500_000, None),
        ],
    ));
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert_eq!(summary.paid[0].seedelf.as_deref(), Some("register"));
    assert_eq!(summary.paid[1].seedelf.as_deref(), Some("none"));
}

/// Chunk 51, w2#2: Seedelf Wallet's contract is its script's address. A key
/// address whose key hash is the contract's script hash is no contract, only a
/// key no one holds: what's paid there is burned, so the window never calls it
/// the contract's, under a register ("It pays a Seedelf") or without one
/// ("anyone can take"). Transaction details reads it as a key's too.
#[test]
fn a_key_address_with_the_contracts_hash_is_not_seedelf_wallets_contract() {
    let contract_hash = seedelf_core::constants::get_config(1, true)
        .unwrap()
        .contract
        .wallet_contract_hash;
    let contract = seedelf_core::address::wallet_contract(true, contract_hash);
    // The same 28 bytes as a key payment part: an enterprise key address on preprod.
    let burn = Address::Shelley(ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Key(Hash::new(contract_hash)),
        ShelleyDelegationPart::Null,
    ));
    assert_eq!(burn.to_vec()[0], 0x60);
    let (_, rows) = swap();
    let tx = tx_hex(body(
        vec![input(TX_A, 1)],
        vec![
            out(&burn, 1_000_000, Some(REGISTER_DATUM)),
            out(&burn, 1_000_000, None),
            out(&contract, 1_000_000, Some(REGISTER_DATUM)),
            out(&ours(Role::Change, 0), 800_000, None),
        ],
    ));
    let detail = seedelf_wasm::decode::decode_tx("preprod", &tx).unwrap();
    assert_eq!(detail.outputs[0].address.payment.as_deref(), Some("key"));
    let seen: Vec<bool> = detail.outputs.iter().map(|o| o.address.seedelf).collect();
    assert_eq!(seen, [false, false, true, false]);

    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert_eq!(summary.paid.len(), 3, "the change is the account's own");
    let read: Vec<(bool, Option<&str>)> = summary
        .paid
        .iter()
        .map(|p| (p.script, p.seedelf.as_deref()))
        .collect();
    assert_eq!(
        read,
        [(false, None), (false, None), (true, Some("register"))]
    );
}

/// A compressed point on the curve but outside the prime-order subgroup, which
/// the contract's `g1.decompress` refuses.
fn torsion_point() -> String {
    (1u8..=u8::MAX)
        .find_map(|x| {
            let mut bytes = [0u8; 48];
            bytes[0] = 0x80;
            bytes[47] = x;
            let point = blstrs::G1Affine::from_compressed_unchecked(&bytes).into_option()?;
            (!bool::from(point.is_torsion_free())).then(|| hex::encode(bytes))
        })
        .expect("a small x off the subgroup")
}

/// Constructor 0 holding `fields` as byte strings, in tag 121's spelling or,
/// `general`, the form `102([0, fields])` the ledger reads the same.
fn constr_0(fields: &[&str], general: bool) -> PlutusData {
    let (tag, any_constructor) = if general { (102, Some(0)) } else { (121, None) };
    PlutusData::Constr(pallas_primitives::Constr {
        tag,
        any_constructor,
        fields: pallas_codec::utils::MaybeIndefArray::Indef(
            fields
                .iter()
                .map(|f| PlutusData::BoundedBytes(hex::decode(f).unwrap().into()))
                .collect(),
        ),
    })
}

/// Chunk 51, d1#3: who can take a payment into Seedelf Wallet's contract is the
/// deployed contract's to say (wallet.ak at 5b82530). Any constructor 0 of two
/// byte strings, in either spelling and of any length, is a register to it: it
/// decompresses both points and checks the proof. So a register only its key's
/// holder can prove is a Seedelf payment; no register, or an identity public
/// value, lets anyone take it; and a point that isn't one of G1's (not 48 bytes,
/// off the curve, outside the subgroup) or an identity generator locks it for
/// good: "dead", where the window said "anyone can take".
#[test]
fn a_payment_into_seedelf_says_who_can_take_it() {
    let contract = seedelf_core::address::wallet_contract(
        true,
        seedelf_core::constants::get_config(1, true)
            .unwrap()
            .contract
            .wallet_contract_hash,
    );
    // The register in REGISTER_DATUM: the G1 generator and a test vector's public value.
    let (g, u) = (&REGISTER_DATUM[10..106], &REGISTER_DATUM[110..206]);
    assert_eq!(
        hex::encode(constr_0(&[g, u], false).encode_fragment().unwrap()),
        REGISTER_DATUM
    );
    let (identity, torsion, no_point) = (
        format!("c0{}", "00".repeat(47)),
        torsion_point(),
        "00".repeat(48),
    );
    let (identity, torsion, no_point) = (identity.as_str(), torsion.as_str(), no_point.as_str());
    let datum = |fields: &[&str], general: bool| Some(constr_0(fields, general));
    let inline: Vec<(&str, Option<PlutusData>, &str)> = vec![
        (
            "a register only its key's holder can prove",
            datum(&[g, u], false),
            "register",
        ),
        (
            "the same in constructor 0's general form",
            datum(&[g, u], true),
            "register",
        ),
        ("no datum", None, "none"),
        (
            "a datum that isn't a register",
            PlutusData::decode_fragment(&[0xd8, 0x79, 0x80]).ok(),
            "none",
        ),
        (
            "constructor 0 of three byte strings",
            datum(&[g, u, u], false),
            "none",
        ),
        (
            "an identity public value",
            datum(&[g, identity], false),
            "none",
        ),
        (
            "both points the identity",
            datum(&[identity, identity], false),
            "none",
        ),
        (
            "an identity generator",
            datum(&[identity, u], false),
            "dead",
        ),
        (
            "a public value outside the subgroup",
            datum(&[g, torsion], false),
            "dead",
        ),
        (
            "a generator outside the subgroup",
            datum(&[torsion, u], false),
            "dead",
        ),
        (
            "48 bytes that are no point",
            datum(&[no_point, u], false),
            "dead",
        ),
        (
            "a public value of 47 bytes",
            datum(&[g, &u[..94]], false),
            "dead",
        ),
        (
            "an identity public value under a generator that's no point",
            datum(&[no_point, identity], false),
            "dead",
        ),
    ];
    let outputs: Vec<conway::TransactionOutput> = inline
        .iter()
        .map(|(_, datum, _)| {
            conway::PseudoTransactionOutput::PostAlonzo(conway::PostAlonzoTransactionOutput {
                address: Bytes::from(contract.to_vec()),
                value: conway::Value::Coin(1_000_000),
                datum_option: datum
                    .clone()
                    .map(|d| conway::PseudoDatumOption::Data(CborWrap(d))),
                script_ref: None,
            })
        })
        .collect();
    // Kept by hash, carried in the witness set or not: "hash", never a Seedelf
    // payment nor anyone's (chunk 51, r2sign#1). No Seedelf Wallet finds or
    // spends such a payment, and the transaction may go on chain without the
    // datum, whose preimage then decides who can take it.
    let carried = [constr_0(&[g, u], false), constr_0(&[identity, u], false)];
    let by_hash = |hash: Hash<32>| {
        conway::PseudoTransactionOutput::PostAlonzo(conway::PostAlonzoTransactionOutput {
            address: Bytes::from(contract.to_vec()),
            value: conway::Value::Coin(1_000_000),
            datum_option: Some(conway::PseudoDatumOption::Hash(hash)),
            script_ref: None,
        })
    };
    let hashed: Vec<(&str, Hash<32>, &str)> = vec![
        (
            "a register the witness set carries",
            Hasher::<256>::hash(&carried[0].encode_fragment().unwrap()),
            "hash",
        ),
        (
            "an identity generator the witness set carries",
            Hasher::<256>::hash(&carried[1].encode_fragment().unwrap()),
            "hash",
        ),
        (
            "a datum the witness set doesn't carry",
            Hash::new([0x44; 32]),
            "hash",
        ),
    ];
    let rows = vec![row(TX_B, 0, &ours(Role::Receive, 0), 20_000_000, &[])];
    let b = body(
        vec![input(TX_B, 0)],
        outputs
            .into_iter()
            .chain(hashed.iter().map(|(_, hash, _)| by_hash(*hash)))
            .collect(),
    );
    let mut tx = conway::Tx::decode_fragment(&hex::decode(tx_hex(b)).unwrap()).unwrap();
    tx.transaction_witness_set.plutus_data = NonEmptySet::try_from(carried.to_vec()).ok();
    let cbor = hex::encode(tx.encode_fragment().unwrap());

    let summary = cip30::inspect_tx(&account(), &request(cbor, rows, false)).unwrap();
    let wanted: Vec<(&str, &str)> = inline
        .iter()
        .map(|(name, _, said)| (*name, *said))
        .chain(hashed.iter().map(|(name, _, said)| (*name, *said)))
        .collect();
    assert_eq!(summary.paid.len(), wanted.len());
    let read: Vec<(&str, &str)> = wanted
        .iter()
        .zip(&summary.paid)
        .map(|((name, _), p)| (*name, p.seedelf.as_deref().unwrap_or("not the contract")))
        .collect();
    assert_eq!(read, wanted);
}

#[test]
fn nothing_to_sign_is_refused() {
    let (_, mut rows) = swap();
    rows.push(row(TX_B, 0, &theirs(), 5_000_000, &[]));
    let tx = tx_hex(body(
        vec![input(TX_B, 0)],
        vec![out(&theirs(), 4_800_000, None)],
    ));
    let refused = cip30::sign_tx(&account(), &request(tx, rows, true)).unwrap_err();
    assert!(refused.to_string().contains("Nothing in this transaction"));
}

// --- A proposal's deposit, and whose key it goes back to (chunk 39) --------

/// A governance proposal of `action`, its deposit going back to `reward_account`.
fn proposal(
    reward_account: Vec<u8>,
    deposit: u64,
    action: conway::GovAction,
) -> conway::ProposalProcedure {
    conway::ProposalProcedure {
        deposit,
        reward_account: Bytes::from(reward_account),
        gov_action: action,
        anchor: conway::Anchor {
            url: "https://example.com/proposal.jsonld".into(),
            content_hash: Hash::new([3; 32]),
        },
    }
}

/// The account's UTxO paying for `proposals`, with its change back.
fn proposing(proposals: Vec<conway::ProposalProcedure>) -> (String, Vec<KoiosRow>) {
    let deposits: u64 = proposals.iter().map(|p| p.deposit).sum();
    let mut b = body(
        vec![input(TX_B, 0)],
        vec![out(&ours(Role::Change, 0), 4_800_000, None)],
    );
    b.proposal_procedures = NonEmptySet::try_from(proposals).ok();
    let rows = vec![row(
        TX_B,
        0,
        &ours(Role::Receive, 0),
        deposits + 5_000_000,
        &[],
    )];
    (tx_hex(b), rows)
}

/// Someone else's stake key: the same phrase's account 1's.
fn their_stake() -> Hash<28> {
    CardanoAccount::from_phrase(PHRASE, 1)
        .unwrap()
        .key_hash(Role::Staking, 0)
        .unwrap()
}

/// A reward address, from its header and hash.
fn reward_bytes(header: u8, hash: Hash<28>) -> Vec<u8> {
    [&[header][..], hash.as_ref()].concat()
}

#[test]
fn a_proposal_says_whose_stake_key_its_deposit_goes_back_to() {
    // The ledger sends the deposit to the reward account a proposal names when
    // the action ends, and it takes no signature of that key's: a site can name
    // anyone's (a bounty report against 1.7.1). Each is said, with its kind,
    // and none is refused.
    let script = Hash::new([6; 28]);
    let (tx, rows) = proposing(vec![
        proposal(
            stake_account_bytes(),
            100_000_000_000,
            conway::GovAction::Information,
        ),
        proposal(
            reward_bytes(0xe0, their_stake()),
            100_000_000_000,
            conway::GovAction::NoConfidence(Nullable::Null),
        ),
        proposal(
            reward_bytes(0xf0, script),
            100_000_000_000,
            conway::GovAction::TreasuryWithdrawals(
                vec![(Bytes::from(stake_account_bytes()), 5_000_000)].into(),
                Nullable::Null,
            ),
        ),
    ]);
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    let ours = Some(hex::encode(account().key_hash(Role::Staking, 0).unwrap()));
    let said: Vec<(&str, &str, bool, Option<String>)> = summary
        .proposals
        .iter()
        .map(|p| {
            (
                p.action.as_str(),
                p.deposit.as_str(),
                p.own,
                p.credential.clone(),
            )
        })
        .collect();
    assert_eq!(
        said,
        vec![
            ("information", "100000000000", true, ours),
            (
                "noConfidence",
                "100000000000",
                false,
                Some(hex::encode(their_stake()))
            ),
            ("treasuryWithdrawals", "100000000000", false, None),
        ]
    );
    let addresses: Vec<&str> = summary
        .proposals
        .iter()
        .map(|p| p.address.as_str())
        .collect();
    assert_eq!(
        addresses,
        vec![
            account().stake_address(true).unwrap().to_bech32().unwrap(),
            Address::from_bytes(&reward_bytes(0xe0, their_stake()))
                .unwrap()
                .to_bech32()
                .unwrap(),
            Address::from_bytes(&reward_bytes(0xf0, script))
                .unwrap()
                .to_bech32()
                .unwrap(),
        ]
    );
    // The deposits leave with the account's UTxO, counted in what it sends, and
    // none comes back in this transaction. No key signs for a proposal.
    assert_eq!(summary.net_lovelace, "-300000200000");
    assert_eq!(summary.staking_lovelace, "0");
    assert_eq!(summary.signs, vec!["0/0"]);
    assert!(summary.complete);
    // In the JSON the extension reads, by these names.
    let json = serde_json::to_value(&summary).unwrap();
    assert_eq!(
        json["proposals"][1]["credential"],
        serde_json::json!(hex::encode(their_stake()))
    );
    assert_eq!(json["proposals"][1]["own"], serde_json::json!(false));
    assert!(json["proposals"][2]["credential"].is_null());
}

#[test]
fn a_proposal_whose_deposit_goes_back_on_the_other_network_is_refused() {
    // The ledger refuses it (ProposalProcedureNetworkIdMismatch): said as a
    // withdrawal from the other network is. A key's, and a script's, which
    // names no key (1.7.2's release review, pr357#2): on preprod, mainnet's
    // reward addresses are 0xe1 and 0xf1.
    for back in [
        account().stake_address(false).unwrap().to_vec(),
        reward_bytes(0xf1, Hash::new([6; 28])),
    ] {
        let (tx, rows) = proposing(vec![proposal(
            back,
            100_000_000_000,
            conway::GovAction::Information,
        )]);
        let refused = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap_err();
        assert!(refused.to_string().contains("mainnet"), "{refused}");
        assert!(refused.to_string().contains("proposal"), "{refused}");
    }
}

#[test]
fn a_treasury_withdrawal_says_whose_stake_keys_it_pays() {
    // A treasury withdrawal pays reward accounts that take no signature of
    // theirs, as its deposit's return doesn't: each key's hash, for the
    // extension to tie one that's another of the wallet's (1.7.2's release
    // review, pr357#0), the account's own and the other network's among
    // them. A script's names no key, and an unreadable one or one that isn't
    // a reward address names nothing: left out, never refused.
    let (tx, rows) = proposing(vec![
        proposal(
            reward_bytes(0xe0, their_stake()),
            100_000_000_000,
            conway::GovAction::TreasuryWithdrawals(
                vec![
                    (Bytes::from(stake_account_bytes()), 5_000_000),
                    (
                        Bytes::from(reward_bytes(0xf0, Hash::new([6; 28]))),
                        5_000_000,
                    ),
                    (Bytes::from(reward_bytes(0xe1, their_stake())), 5_000_000),
                    (Bytes::from(vec![0xe0, 1, 2]), 5_000_000),
                    (Bytes::from(enterprise(their_stake()).to_vec()), 5_000_000),
                ]
                .into(),
                Nullable::Null,
            ),
        ),
        proposal(
            reward_bytes(0xe0, their_stake()),
            100_000_000_000,
            conway::GovAction::Information,
        ),
    ]);
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    // In the JSON the extension reads, by that name: none for another kind.
    let json = serde_json::to_value(&summary).unwrap();
    assert_eq!(
        json["proposals"][0]["recipients"],
        serde_json::json!([hex::encode(stake_hash()), hex::encode(their_stake())])
    );
    assert_eq!(json["proposals"][1]["recipients"], serde_json::json!([]));
}

#[test]
fn the_reports_proposal_says_its_deposit_goes_to_someone_elses_key() {
    // The bounty report's own transaction, read from preprod once and kept
    // (fixtures/proposal-report-preprod.json): its deposit goes back to a stake
    // key that isn't its payer's, which the sign window said only as "It makes
    // 1 governance proposal". Koios's reading of it is the check, not ours.
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/proposal-report-preprod.json")).unwrap();
    let rows: Vec<KoiosRow> = vec![serde_json::from_value(fixture["input"].clone()).unwrap()];
    let tx = fixture["cbor"].as_str().unwrap().to_string();
    let summary = cip30::inspect_tx(&account(), &request(tx.clone(), rows, true)).unwrap();
    assert_eq!(summary.tx_hash, fixture["tx_hash"].as_str().unwrap());
    let koios = &fixture["koios"];
    assert_eq!(koios["type"], "InfoAction");
    assert_ne!(koios["return_address"], koios["payer_stake_address"]);
    let [p] = summary.proposals.as_slice() else {
        panic!("one proposal: {:?}", summary.proposals);
    };
    assert_eq!(p.action, "information");
    assert_eq!(p.deposit, koios["deposit"].as_str().unwrap());
    assert_eq!(p.address, koios["return_address"].as_str().unwrap());
    assert!(!p.own);
    let Address::Stake(back) = Address::from_bech32(&p.address).unwrap() else {
        panic!("a reward address");
    };
    assert_eq!(p.credential, Some(hex::encode(back.payload().as_hash())));
}

// --- A site's bytes, bounded before they're decoded -------------------------

/// A transaction with nothing in its body whose witness set holds `data`,
/// raw plutus data in hex.
fn with_plutus_data(data: &str) -> String {
    format!("84a3008001800200a10481{data}f5f6")
}

/// Plutus data nested `levels` lists deep, as a site could write it.
fn nested(levels: usize) -> String {
    format!("{}00", "81".repeat(levels))
}

fn refused_as_nested(e: anyhow::Error) -> bool {
    e.to_string().contains("nested more than 128 levels")
}

#[test]
fn deeply_nested_data_is_refused_before_it_is_decoded() {
    // Nested thousands deep, Pallas's decoding overflowed WebAssembly's stack.
    for levels in [200, 30_000] {
        let tx = with_plutus_data(&nested(levels));
        let refused =
            cip30::inspect_tx(&account(), &request(tx.clone(), vec![], true)).unwrap_err();
        assert!(refused_as_nested(refused));
        let refused = cip30::sign_tx(&account(), &request(tx, vec![], true)).unwrap_err();
        assert!(refused_as_nested(refused));
    }
    // What real transactions nest is read as before.
    let tx = with_plutus_data(&nested(100));
    assert!(cip30::inspect_tx(&account(), &request(tx, vec![], true)).is_ok());
}

#[test]
fn nesting_inside_a_datums_bytes_counts_too() {
    // An inline datum is CBOR inside a byte string (#6.24), and Pallas decodes it.
    let (_, rows) = swap();
    let tx = |levels: usize| {
        tx_hex(body(
            vec![input(TX_A, 1)],
            vec![out(&theirs(), 2_000_000, Some(&nested(levels)))],
        ))
    };
    let refused =
        cip30::inspect_tx(&account(), &request(tx(200), rows.clone(), false)).unwrap_err();
    assert!(refused_as_nested(refused));
    assert!(cip30::inspect_tx(&account(), &request(tx(60), rows, false)).is_ok());
}

#[test]
fn a_big_numbers_bytes_are_bytes_and_the_check_goes_on_after_them() {
    // A big number is a tag and a byte string too, of bytes that aren't CBOR (0xff…).
    let big = format!("c254{}", "ff".repeat(20));
    let read = |second: &str| {
        let tx = format!("84a3008001800200a10482{big}{second}f5f6");
        cip30::inspect_tx(&account(), &request(tx, vec![], true))
    };
    assert!(read(&nested(50)).is_ok());
    assert!(refused_as_nested(read(&nested(200)).unwrap_err()));
}

#[test]
fn a_transaction_far_larger_than_cardano_allows_is_refused() {
    let (_, rows) = swap();
    // About 78 KB: past four times the ledger's 16 KiB.
    let to = theirs();
    let outputs = (0..1_200).map(|_| out(&to, 1_000_000, None)).collect();
    let tx = tx_hex(body(vec![input(TX_A, 1)], outputs));
    let refused = cip30::inspect_tx(&account(), &request(tx, rows, true)).unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("far larger than Cardano allows")
    );
}

#[test]
fn putting_signatures_in_checks_the_bytes_first() {
    let (tx, rows) = swap();
    let signed = cip30::sign_tx(&account(), &request(tx, rows, false)).unwrap();
    let deep = with_plutus_data(&nested(200));
    assert!(refused_as_nested(
        cip30::attach_witnesses(&deep, &signed.witness_set).unwrap_err()
    ));
}

#[test]
fn a_count_the_bytes_cant_hold_is_refused_not_made_room_for() {
    let (tx, rows) = swap();
    let signed = cip30::sign_tx(&account(), &request(tx, rows, false)).unwrap();
    // 2^64 - 1 entries: reserving room for them aborted WebAssembly.
    let huge_map = "bbffffffffffffffff";
    assert!(cip30::attach_witnesses(&format!("84a0{huge_map}f5f6"), &signed.witness_set).is_err());
    assert!(cip30::attach_witnesses(&with_plutus_data("00"), huge_map).is_err());
    assert!(cip30::attach_witnesses(&with_plutus_data("00"), "a1009bffffffffffffffff").is_err());
}

// --- Signing data (CIP-8) ---------------------------------------------------

fn data_request(address: &str) -> DataRequest {
    DataRequest {
        network: "preprod".into(),
        keys: keys(),
        address: address.into(),
        payload: hex::encode("Sign in to example.com: nonce 42"),
        stake_index: 0,
        governance: false,
    }
}

/// Checks a COSE_Sign1 the way a verifier does: rebuild the signed
/// structure from its protected header and payload, and verify with the key.
fn verify_cose(signature_hex: &str, key_hex: &str) -> (Vec<u8>, Vec<u8>) {
    let sign1 = hex::decode(signature_hex).unwrap();
    let mut d = minicbor::Decoder::new(&sign1);
    assert_eq!(d.array().unwrap(), Some(4));
    let protected = d.bytes().unwrap().to_vec();
    assert_eq!(d.map().unwrap(), Some(1));
    assert_eq!(d.str().unwrap(), "hashed");
    assert!(!d.bool().unwrap());
    let payload = d.bytes().unwrap().to_vec();
    let signature: [u8; 64] = d.bytes().unwrap().try_into().unwrap();

    let key = hex::decode(key_hex).unwrap();
    let mut k = minicbor::Decoder::new(&key);
    assert_eq!(k.map().unwrap(), Some(4));
    assert_eq!((k.u8().unwrap(), k.u8().unwrap()), (1, 1), "kty OKP");
    assert_eq!((k.u8().unwrap(), k.i8().unwrap()), (3, -8), "alg EdDSA");
    assert_eq!((k.i8().unwrap(), k.u8().unwrap()), (-1, 6), "crv Ed25519");
    assert_eq!(k.i8().unwrap(), -2);
    let x: [u8; 32] = k.bytes().unwrap().try_into().unwrap();

    let mut to_sign = minicbor::Encoder::new(Vec::new());
    to_sign
        .array(4)
        .unwrap()
        .str("Signature1")
        .unwrap()
        .bytes(&protected)
        .unwrap()
        .bytes(&[])
        .unwrap()
        .bytes(&payload)
        .unwrap();
    assert!(PublicKey::from(x).verify(to_sign.into_writer(), &Signature::from(signature)));

    let mut p = minicbor::Decoder::new(&protected);
    assert_eq!(p.map().unwrap(), Some(2));
    assert_eq!((p.u8().unwrap(), p.i8().unwrap()), (1, -8));
    assert_eq!(p.str().unwrap(), "address");
    (p.bytes().unwrap().to_vec(), x.to_vec())
}

#[test]
fn data_is_signed_with_the_addresss_payment_key() {
    let address = ours(Role::Change, 1);
    for form in [address.to_bech32().unwrap(), address.to_hex()] {
        let request = data_request(&form);
        let signer = cip30::data_signer(&account(), &request).unwrap().unwrap();
        assert_eq!(
            (signer.key.as_str(), signer.role, signer.index),
            ("payment", Some(1), Some(1))
        );
        let signed = cip30::sign_data(&account(), &request).unwrap();
        let (header_address, key) = verify_cose(&signed.signature, &signed.key);
        assert_eq!(header_address, address.to_vec());
        assert_eq!(
            pallas_crypto::hash::Hasher::<224>::hash(&key),
            account().key_hash(Role::Change, 1).unwrap()
        );
    }
}

#[test]
fn a_reward_address_signs_with_the_stake_key() {
    let stake = account().stake_address(true).unwrap();
    let request = data_request(&stake.to_bech32().unwrap());
    assert_eq!(
        cip30::data_signer(&account(), &request)
            .unwrap()
            .unwrap()
            .key,
        "stake"
    );
    let signed = cip30::sign_data(&account(), &request).unwrap();
    let (_, key) = verify_cose(&signed.signature, &signed.key);
    assert_eq!(
        pallas_crypto::hash::Hasher::<224>::hash(&key),
        account().key_hash(Role::Staking, 0).unwrap()
    );
}

#[test]
fn someone_elses_address_has_no_signer() {
    let request = data_request(&theirs().to_bech32().unwrap());
    assert!(cip30::data_signer(&account(), &request).unwrap().is_none());
    assert!(cip30::sign_data(&account(), &request).is_err());
    // Our key, the other network.
    let mainnet = account().base_address(false, Role::Receive, 0).unwrap();
    assert!(
        cip30::data_signer(&account(), &data_request(&mainnet.to_bech32().unwrap()))
            .unwrap()
            .is_none()
    );
    assert!(cip30::data_signer(&account(), &data_request("not an address")).is_err());
}

// --- Governance (CIP-95, chunk 21) -------------------------------------------

fn drep_hash() -> Hash<28> {
    account().key_hash(Role::Drep, 0).unwrap()
}

fn drep_credential() -> StakeCredential {
    StakeCredential::AddrKeyhash(drep_hash())
}

/// A transaction registering the account's DRep, delegating its vote to it,
/// and voting with it on a governance action, paid from one of its UTxOs.
fn governance_tx() -> (String, Vec<KoiosRow>) {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 3_000_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![
        conway::Certificate::RegDRepCert(drep_credential(), 500_000_000, Nullable::Null),
        conway::Certificate::VoteDeleg(stake_credential(), conway::DRep::Key(drep_hash())),
    ])
    .ok();
    b.voting_procedures = NonEmptyKeyValuePairs::try_from(vec![(
        conway::Voter::DRepKey(drep_hash()),
        NonEmptyKeyValuePairs::try_from(vec![(
            conway::GovActionId {
                transaction_id: Hash::new([9; 32]),
                action_index: 0,
            },
            conway::VotingProcedure {
                vote: conway::Vote::Yes,
                anchor: Nullable::Null,
            },
        )])
        .unwrap(),
    )])
    .ok();
    (tx_hex(b), rows)
}

#[test]
fn a_site_given_governance_has_the_drep_key_sign_for_its_certificates_and_votes() {
    let (tx, rows) = governance_tx();
    let granted = TxRequest {
        governance: true,
        ..request(tx.clone(), rows.clone(), false)
    };
    let summary = cip30::inspect_tx(&account(), &granted).unwrap();
    assert_eq!(summary.signs, vec!["0/2", "stake", "drep"]);
    let drep = &summary.certificates[0];
    assert!(drep.own);
    assert_eq!(
        (drep.kind.as_str(), drep.drep_action.as_deref()),
        ("drep", Some("register"))
    );
    assert_eq!(drep.deposit.as_deref(), Some("500000000"));
    assert!(drep.drep.as_deref().unwrap().starts_with("drep1y"));
    assert_eq!((summary.votes, summary.own_votes), (1, 1));
    assert!(summary.complete);

    // Signed with the DRep key `3/0`, over the transaction's id.
    let signed = cip30::sign_tx(&account(), &granted).unwrap();
    let hash = build::tx_id(&hex::decode(&tx).unwrap()).unwrap();
    let set: conway::WitnessSet =
        minicbor::decode(&hex::decode(&signed.witness_set).unwrap()).unwrap();
    let signers: Vec<Hash<28>> = set
        .vkeywitness
        .unwrap()
        .iter()
        .map(|w| {
            let key = PublicKey::from(<[u8; 32]>::try_from(w.vkey.to_vec()).unwrap());
            let signature = Signature::from(<[u8; 64]>::try_from(w.signature.to_vec()).unwrap());
            assert!(key.verify(hash, &signature));
            pallas_crypto::hash::Hasher::<224>::hash(key.as_ref())
        })
        .collect();
    assert!(signers.contains(&drep_hash()));
    assert!(signers.contains(&account().key_hash(Role::Staking, 0).unwrap()));
}

#[test]
fn without_governance_the_drep_key_is_a_strangers() {
    let (tx, rows) = governance_tx();
    let summary = cip30::inspect_tx(&account(), &request(tx.clone(), rows.clone(), false)).unwrap();
    assert_eq!(summary.signs, vec!["0/2", "stake"], "never the DRep key");
    assert!(!summary.certificates[0].own);
    assert_eq!(summary.own_votes, 0);
    assert!(
        !summary.complete,
        "someone else's signature is still needed"
    );
    assert!(cip30::sign_tx(&account(), &request(tx, rows, false)).is_err());
}

#[test]
fn an_input_at_the_drep_keys_own_address_is_the_accounts_only_with_governance() {
    for (shape, address) in paid_to(drep_hash()) {
        let rows = vec![row(TX_B, 0, &address, 5_000_000, &[])];
        let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 4_800_000, None)]);
        b.required_signers = NonEmptySet::try_from(vec![drep_hash()]).ok();
        let tx = tx_hex(b);
        let granted = TxRequest {
            governance: true,
            ..request(tx.clone(), rows.clone(), false)
        };
        let summary = cip30::inspect_tx(&account(), &granted).unwrap();
        assert_eq!(summary.own_inputs, 1, "{shape}");
        assert_eq!(summary.net_lovelace, "-5000000", "{shape}");
        assert_eq!(summary.signs, vec!["drep"], "{shape}");
        assert!(summary.complete, "{shape}");

        // Without it, the DRep key is a stranger's, and so is what's there.
        let summary = cip30::inspect_tx(&account(), &request(tx, rows, true)).unwrap();
        assert_eq!(summary.own_inputs, 0, "{shape}");
        assert!(summary.signs.is_empty(), "{shape}");
        assert_eq!(summary.others_sign, 1, "{shape}");
    }
}

#[test]
fn retiring_the_accounts_drep_counts_its_deposit_back() {
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 503_000_000, None)],
    );
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnRegDRepCert(
        drep_credential(),
        500_000_000,
    )])
    .ok();
    let granted = TxRequest {
        governance: true,
        ..request(tx_hex(b), rows, false)
    };
    let summary = cip30::inspect_tx(&account(), &granted).unwrap();
    assert_eq!(
        summary.certificates[0].drep_action.as_deref(),
        Some("retire")
    );
    assert_eq!(summary.certificates[0].refund.as_deref(), Some("500000000"));
    assert_eq!(summary.staking_lovelace, "500000000");
    assert_eq!(summary.signs, vec!["0/2", "drep"]);
}

#[test]
fn data_is_signed_as_the_drep_by_its_id_or_its_keys_address_only_with_governance() {
    let hash = drep_hash();
    let id = seedelf_core::staking::drep_id(&conway::DRep::Key(hash));
    let enterprise: Address = ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::key_hash(hash),
        ShelleyDelegationPart::Null,
    )
    .into();
    for form in [
        id.clone(),
        hex::encode(hash),
        enterprise.to_hex(),
        enterprise.to_bech32().unwrap(),
    ] {
        let granted = DataRequest {
            governance: true,
            ..data_request(&form)
        };
        let signer = cip30::data_signer(&account(), &granted).unwrap().unwrap();
        assert_eq!(
            (signer.key.as_str(), signer.address.as_str()),
            ("drep", id.as_str()),
            "{form}"
        );
        let signed = cip30::sign_data(&account(), &granted).unwrap();
        let (header_address, key) = verify_cose(&signed.signature, &signed.key);
        assert_eq!(
            header_address,
            hash.to_vec(),
            "the key hash, as Lace writes it"
        );
        assert_eq!(pallas_crypto::hash::Hasher::<224>::hash(&key), hash);
        // Without governance, the DRep is no key of this account's.
        assert!(
            cip30::data_signer(&account(), &data_request(&form))
                .unwrap()
                .is_none(),
            "{form}"
        );
    }
    // Someone else's DRep isn't ours, granted or not.
    let theirs = DataRequest {
        governance: true,
        ..data_request(&hex::encode([7u8; 28]))
    };
    assert!(cip30::data_signer(&account(), &theirs).unwrap().is_none());
}

#[test]
fn the_drep_key_never_signs_over_an_input_the_wallet_cant_find() {
    // Its witness spends what sits at its key's enterprise address, so a
    // transaction naming it as a required signer, with an input nobody can
    // find, is refused as a payment key's is.
    let mut b = body(vec![input(TX_B, 7)], vec![out(&theirs(), 2_000_000, None)]);
    b.required_signers = NonEmptySet::try_from(vec![drep_hash()]).ok();
    let granted = TxRequest {
        governance: true,
        ..request(tx_hex(b), vec![], true)
    };
    let err = cip30::inspect_tx(&account(), &granted)
        .unwrap_err()
        .to_string();
    assert!(err.contains("can't find yet"), "{err}");
}

#[test]
fn a_transaction_names_every_script_reward_account_it_pays_into() {
    // A stake pool's registration, a proposal's deposit and a treasury
    // withdrawal each pay a reward account that takes no signature of its
    // own, a script's too: each script's hash is named once, for the
    // extension to refuse a Lovejoin pool's `mix_logic` (chunk 43).
    let (_, rows) = swap();
    let mut b = body(
        vec![input(TX_A, 1)],
        vec![out(&ours(Role::Receive, 0), 1_800_000, None)],
    );
    let mut c = pool_registration(vec![]);
    if let conway::Certificate::PoolRegistration { reward_account, .. } = &mut c {
        *reward_account = Bytes::from(reward_bytes(0xf0, Hash::new([7; 28])));
    }
    b.certificates = NonEmptySet::try_from(vec![c]).ok();
    let summary = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(summary.paid_scripts, vec![hex::encode([7; 28])]);

    let (tx, rows) = proposing(vec![
        proposal(
            reward_bytes(0xf0, Hash::new([6; 28])),
            100_000_000_000,
            conway::GovAction::TreasuryWithdrawals(
                vec![
                    (
                        Bytes::from(reward_bytes(0xf0, Hash::new([6; 28]))),
                        5_000_000,
                    ),
                    (
                        Bytes::from(reward_bytes(0xf0, Hash::new([5; 28]))),
                        5_000_000,
                    ),
                    (Bytes::from(reward_bytes(0xe0, their_stake())), 5_000_000),
                ]
                .into(),
                Nullable::Null,
            ),
        ),
        proposal(
            reward_bytes(0xe0, their_stake()),
            100_000_000_000,
            conway::GovAction::Information,
        ),
    ]);
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    // In the JSON the extension reads, by that name: each once, in order.
    let json = serde_json::to_value(&summary).unwrap();
    assert_eq!(
        json["paidScripts"],
        serde_json::json!([hex::encode([5; 28]), hex::encode([6; 28])])
    );

    // A proposal's deposit returned to a script, with no treasury withdrawal
    // naming it too, is named on its own (1.8.1's release review, mutants#4).
    let (tx, rows) = proposing(vec![proposal(
        reward_bytes(0xf0, Hash::new([6; 28])),
        100_000_000_000,
        conway::GovAction::Information,
    )]);
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert_eq!(summary.paid_scripts, vec![hex::encode([6; 28])]);

    // A key's are named where they always were, never here.
    let (tx, rows) = proposing(vec![proposal(
        reward_bytes(0xe0, their_stake()),
        100_000_000_000,
        conway::GovAction::Information,
    )]);
    let summary = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert!(summary.paid_scripts.is_empty());
}

// A contract UTxO the account's key releases (a bounty report against 1.8.1): a site can spend an order or a listing
// with the owner's key as a required signer, and pay it anywhere. The total is the account's alone, so what leaves the
// contract is said on its own.

const TX_SITE: &str = "3333333333333333333333333333333333333333333333333333333333333333";

fn order_script() -> Address {
    seedelf_core::address::wallet_contract(true, [0x77; 28])
}

fn key_00() -> Hash<28> {
    account().key_hash(Role::Receive, 0).unwrap()
}

fn out_with_token(address: &Address, lovelace: u64) -> conway::TransactionOutput {
    let policy: Hash<28> = Hash::new(hex::decode(POLICY).unwrap().try_into().unwrap());
    let names = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(hex::decode("74657374").unwrap()),
        pallas_primitives::PositiveCoin::try_from(1u64).unwrap(),
    )])
    .unwrap();
    let assets = NonEmptyKeyValuePairs::try_from(vec![(policy, names)]).unwrap();
    conway::PseudoTransactionOutput::PostAlonzo(conway::PostAlonzoTransactionOutput {
        address: Bytes::from(address.to_vec()),
        value: conway::Value::Multiasset(lovelace, assets),
        datum_option: None,
        script_ref: None,
    })
}

fn contract_row(tx: &str, index: u64) -> KoiosRow {
    row(
        tx,
        index,
        &order_script(),
        50_000_000,
        &[(POLICY, "74657374", 1)],
    )
}

fn site_collateral() -> KoiosRow {
    row(TX_SITE, 7, &theirs(), 5_000_000, &[])
}

/// `outputs` paid from contract UTxO `TX_B#0`, the account's key `0/0` a required signer, the site's collateral up.
fn releasing(outputs: Vec<conway::TransactionOutput>, inputs: Vec<KoiosRow>) -> cip30::TxSummary {
    let mut b = body(
        inputs
            .iter()
            .map(|r| input(&r.tx_hash, r.tx_index))
            .collect(),
        outputs,
    );
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    b.collateral = NonEmptySet::try_from(vec![input(TX_SITE, 7)]).ok();
    let mut rows = inputs;
    rows.push(site_collateral());
    cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap()
}

#[test]
fn what_the_accounts_key_releases_from_a_contract_is_said() {
    let s = releasing(
        vec![out_with_token(&theirs(), 49_800_000)],
        vec![contract_row(TX_B, 0)],
    );
    // The account's own total stays the account's.
    assert_eq!(s.net_lovelace, "0");
    assert!(s.net_tokens.is_empty());
    assert_eq!(s.contract_inputs, 1);
    assert_eq!(s.contract_lovelace, "50000000");
    assert_eq!(s.contract_tokens.len(), 1);
    assert!(s.key_releases);
    // The fee came out of it too: what's left is what the attacker gets.
    assert_eq!(s.released_lovelace, "49800000");
    assert_eq!(s.released_tokens.len(), 1);
    assert_eq!(s.released_tokens[0].quantity, "1");
}

#[test]
fn an_honest_cancel_releases_nothing_away_from_the_account() {
    let s = releasing(
        vec![out_with_token(&ours(Role::Receive, 0), 49_800_000)],
        vec![contract_row(TX_B, 0)],
    );
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "0");
    assert!(s.released_tokens.is_empty());
}

#[test]
fn ada_paid_back_doesnt_hide_a_token_taken() {
    let s = releasing(
        vec![
            out(&ours(Role::Receive, 0), 49_800_000, None),
            out_with_token(&theirs(), 2_000_000),
        ],
        vec![contract_row(TX_B, 0)],
    );
    assert_eq!(s.released_lovelace, "0");
    assert_eq!(s.released_tokens.len(), 1);
}

#[test]
fn paying_the_same_contract_still_counts_as_released() {
    // A listing kept at its contract under a new owner's datum: the money stays there, and is no longer the user's.
    let s = releasing(
        vec![out_with_token(&order_script(), 49_800_000)],
        vec![contract_row(TX_B, 0)],
    );
    assert_eq!(s.released_lovelace, "49800000");
    assert_eq!(s.released_tokens.len(), 1);
}

#[test]
fn every_contract_utxo_in_the_transaction_is_counted() {
    let s = releasing(
        vec![out(&theirs(), 149_800_000, None)],
        vec![
            row(TX_B, 0, &order_script(), 50_000_000, &[]),
            row(TX_B, 1, &order_script(), 50_000_000, &[]),
            row(TX_B, 2, &order_script(), 50_000_000, &[]),
        ],
    );
    assert_eq!(s.contract_inputs, 3);
    assert_eq!(s.released_lovelace, "149800000");
}

#[test]
fn the_fee_is_taken_off_only_when_the_contract_paid_it() {
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![
            out(&theirs(), 50_000_000, None),
            out(&ours(Role::Receive, 0), 4_800_000, None),
        ],
    );
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    let rows = vec![
        row(TX_A, 1, &ours(Role::Receive, 0), 5_000_000, &[]),
        row(TX_B, 0, &order_script(), 50_000_000, &[]),
    ];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert_eq!(s.released_lovelace, "50000000");
}

#[test]
fn a_stake_key_required_signer_releases_too() {
    let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 49_800_000, None)]);
    b.required_signers =
        NonEmptySet::try_from(vec![account().key_hash(Role::Staking, 0).unwrap()]).ok();
    let rows = vec![row(TX_B, 0, &order_script(), 50_000_000, &[])];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(s.signs, vec!["stake"]);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "49800000");
}

#[test]
fn a_contract_the_accounts_key_isnt_asked_for_is_only_counted() {
    let (_, mut rows) = swap();
    rows.push(row(TX_B, 1, &order_script(), 3_000_000, &[]));
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 1)],
        vec![out(&theirs(), 6_800_000, None)],
    );
    b.required_signers = NonEmptySet::try_from(vec![Hash::new([9; 28])]).ok();
    // A script data hash, as a Plutus script's spend has: the native-script term doesn't hold.
    b.script_data_hash = Some(Hash::new([1; 32]));
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(s.contract_inputs, 1);
    assert_eq!(s.contract_lovelace, "3000000");
    assert!(!s.key_releases);
}

#[test]
fn a_transaction_with_no_contract_utxo_has_none_to_say() {
    let (tx, rows) = swap();
    let s = cip30::inspect_tx(&account(), &request(tx, rows, false)).unwrap();
    assert_eq!(s.contract_inputs, 0);
    assert_eq!(s.released_lovelace, "0");
    assert!(!s.key_releases);
    assert!(!s.names_key);
}

fn datum_naming(hash: Hash<28>) -> String {
    format!("d8799f581c{}ff", hex::encode(hash))
}

#[test]
fn a_datum_naming_the_accounts_key_says_the_utxo_is_its() {
    let mut named = contract_row(TX_B, 0);
    named.inline_datum = Some(cip30::InlineDatum {
        bytes: datum_naming(key_00()),
    });
    let s = releasing(vec![out(&theirs(), 49_800_000, None)], vec![named]);
    assert!(s.names_key);

    let mut other = contract_row(TX_B, 0);
    other.inline_datum = Some(cip30::InlineDatum {
        bytes: datum_naming(Hash::new([9; 28])),
    });
    let s = releasing(vec![out(&theirs(), 49_800_000, None)], vec![other]);
    assert!(!s.names_key);
}

#[test]
fn a_datum_naming_the_accounts_key_counts_with_no_required_signer() {
    // A contract can take the owner's own input being spent as its proof, which puts no key in required_signers.
    let mut named = contract_row(TX_B, 0);
    named.inline_datum = Some(cip30::InlineDatum {
        bytes: datum_naming(key_00()),
    });
    let b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out_with_token(&theirs(), 51_800_000)],
    );
    let rows = vec![row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]), named];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert!(s.key_releases);
    assert!(s.names_key);
    assert_eq!(s.released_tokens.len(), 1);
}

#[test]
fn a_stake_key_in_the_datum_names_it_too() {
    let mut named = contract_row(TX_B, 0);
    named.inline_datum = Some(cip30::InlineDatum {
        bytes: datum_naming(account().key_hash(Role::Staking, 0).unwrap()),
    });
    assert!(releasing(vec![out(&theirs(), 49_800_000, None)], vec![named]).names_key);
}

/// A contract UTxO keeping its datum by hash: the transaction carries the datum, and only that hash's counts.
fn by_hash(datum: &str, row_hash: Option<String>) -> bool {
    let data = PlutusData::decode_fragment(&hex::decode(datum).unwrap()).unwrap();
    let hash = pallas_crypto::hash::Hasher::<256>::hash(&data.encode_fragment().unwrap());
    let mut held = contract_row(TX_B, 0);
    held.datum_hash = Some(row_hash.unwrap_or_else(|| hex::encode(hash)));
    let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 49_800_000, None)]);
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    let mut tx = conway::Tx::decode_fragment(&hex::decode(tx_hex(b)).unwrap()).unwrap();
    tx.transaction_witness_set.plutus_data = NonEmptySet::try_from(vec![data]).ok();
    let cbor = hex::encode(tx.encode_fragment().unwrap());
    cip30::inspect_tx(&account(), &request(cbor, vec![held], true))
        .unwrap()
        .names_key
}

#[test]
fn a_datum_kept_by_hash_is_read_from_the_transaction() {
    assert!(by_hash(&datum_naming(key_00()), None));
    assert!(!by_hash(&datum_naming(Hash::new([9; 28])), None));
    // A datum the transaction carries for something else says nothing of this UTxO.
    assert!(!by_hash(&datum_naming(key_00()), Some("ab".repeat(32))));
}

/// A contract UTxO and a small input of `0/0`'s so that key signs, with no required signer and nothing in the witness
/// set: a site adds its witnesses after, since only the body is signed.
fn no_witnesses(script_data_hash: Option<Hash<32>>) -> cip30::TxSummary {
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out(&theirs(), 51_800_000, None)],
    );
    b.script_data_hash = script_data_hash;
    let rows = vec![
        row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]),
        row(TX_B, 0, &order_script(), 50_000_000, &[]),
    ];
    cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap()
}

#[test]
fn a_contract_input_with_no_script_data_hash_can_only_be_a_native_scripts() {
    // Plutus needs the hash, so this is a native script, which the witness alone satisfies, shown to the wallet or not.
    let s = no_witnesses(None);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "50000000");
    // With a script data hash, a native script's input can't be told from a Plutus script's: a datum in the witness set
    // alone gives a body one, with no Plutus (1.9.0's release review, cip30-rust#2). Only a required signer or a datum
    // naming the key says the key releases it then.
    assert!(!no_witnesses(Some(Hash::new([1; 32]))).key_releases);
}

#[test]
fn a_fee_far_over_any_real_one_isnt_allowed_for() {
    // The ledger puts no limit on a fee: the contract's money burned this way is still gone.
    let mut b = body(vec![input(TX_B, 0)], vec![]);
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    b.fee = 500_000_000;
    let rows = vec![row(TX_B, 0, &order_script(), 500_000_000, &[])];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(s.released_lovelace, "490000000");
}

#[test]
fn what_a_contract_utxo_holds_is_never_a_reason_to_refuse() {
    // Two UTxOs of one token past a u64 together, and a row whose value can't be read: figures that are only shown,
    // the token's exactly (a u128 since chunk 51's w2#5).
    let huge = (POLICY, "74657374", u64::MAX);
    let mut unreadable = row(TX_B, 2, &order_script(), 1, &[]);
    unreadable.value = "not a number".into();
    let rows = vec![
        row(TX_B, 0, &order_script(), 2_000_000, &[huge]),
        row(TX_B, 1, &order_script(), 2_000_000, &[huge]),
        unreadable,
    ];
    let s = releasing(vec![out(&theirs(), 3_800_000, None)], rows);
    assert_eq!(s.contract_inputs, 3);
    assert_eq!(
        s.contract_tokens[0].quantity,
        (2 * u128::from(u64::MAX)).to_string()
    );
}

/// The bounty report's own shape: a Plutus order's cancel asks for the account's key, and its body has a script data
/// hash, so the native-script term can't hold and the required signer alone says the key releases the order (1.9.0's
/// release review, mutants#1).
#[test]
fn a_required_signer_releases_under_a_script_data_hash_too() {
    let mut b = body(
        vec![input(TX_B, 0)],
        vec![out_with_token(&theirs(), 49_800_000)],
    );
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    b.script_data_hash = Some(Hash::new([1; 32]));
    b.collateral = NonEmptySet::try_from(vec![input(TX_SITE, 7)]).ok();
    let rows = vec![contract_row(TX_B, 0), site_collateral()];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert!(!s.names_key);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "49800000");
    assert_eq!(s.released_tokens.len(), 1);
}

/// A datum naming the account's key says the key releases the UTxO beside a script data hash too, with no required
/// signer (1.9.0's release review, mutants#1).
#[test]
fn a_datum_naming_the_accounts_key_counts_under_a_script_data_hash_too() {
    let mut named = contract_row(TX_B, 0);
    named.inline_datum = Some(cip30::InlineDatum {
        bytes: datum_naming(key_00()),
    });
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out_with_token(&theirs(), 51_800_000)],
    );
    b.script_data_hash = Some(Hash::new([1; 32]));
    let rows = vec![row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]), named];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, false)).unwrap();
    assert!(s.names_key);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "50000000");
    assert_eq!(s.released_tokens.len(), 1);
}

/// `Constr 0 [key]` with the key's 28 bytes written each way the node reads alike (cardano-cli 11.0.0.0, offline: each
/// hashes as data, and a transaction carrying it shows the field as `{"bytes": key}`).
fn datums_naming(key: Hash<28>) -> Vec<(&'static str, String)> {
    let k = hex::encode(key);
    let (first, second) = k.split_at(28);
    let ones: String = key.iter().map(|b| format!("41{b:02x}")).collect();
    vec![
        ("whole", format!("d8799f581c{k}ff")),
        ("under a longer head", format!("d8799f59001c{k}ff")),
        ("in one chunk", format!("d8799f5f581c{k}ffff")),
        (
            "in two chunks of 14",
            format!("d8799f5f4e{first}4e{second}ffff"),
        ),
        ("in 28 chunks of 1", format!("d8799f5f{ones}ffff")),
        (
            "with an empty chunk between",
            format!("d8799f5f4e{first}404e{second}ffff"),
        ),
        (
            "in the general form, in chunks",
            format!("d86682009f5f4e{first}4e{second}ffff"),
        ),
    ]
}

/// Chunk 51, r3a#1's class (class#2): whoever writes a contract UTxO's datum chooses how its bytes are spelled, and the
/// contract reads it as data, never as bytes. On a site's transaction with a script data hash and no required signer
/// (1.9.0's critic#1), a datum naming the account's key is what says the key releases the UTxO: the window calls it out
/// and Sign waits for the user. The key in chunks is named too, inline or carried by hash in the witness set; searched
/// for in the datum's bytes alone, it wasn't.
#[test]
fn a_datum_names_the_accounts_key_however_its_bytes_are_spelled() {
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out_with_token(&theirs(), 51_800_000)],
    );
    b.script_data_hash = Some(Hash::new([1; 32]));
    let tx = tx_hex(b);
    let own = row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]);
    let mut missed = Vec::new();
    for (how, datum) in datums_naming(key_00()) {
        let mut inline = contract_row(TX_B, 0);
        inline.inline_datum = Some(cip30::InlineDatum {
            bytes: datum.clone(),
        });
        let rows = vec![own.clone(), inline];
        let s = cip30::inspect_tx(&account(), &request(tx.clone(), rows, false)).unwrap();
        if !(s.names_key && s.key_releases) {
            missed.push(format!("inline, {how}: {datum}"));
        }
        // Kept by hash: the transaction carries the datum as written, and the hash is of those bytes.
        let mut held = contract_row(TX_B, 0);
        held.datum_hash = Some(hex::encode(Hasher::<256>::hash(
            &hex::decode(&datum).unwrap(),
        )));
        let carrying = format!("{}a10481{datum}f5f6", tx.strip_suffix("a0f5f6").unwrap());
        let rows = vec![own.clone(), held];
        let s = cip30::inspect_tx(&account(), &request(carrying, rows, false)).unwrap();
        if !(s.names_key && s.key_releases) {
            missed.push(format!("carried by hash, {how}: {datum}"));
        }
    }
    assert!(missed.is_empty(), "{missed:#?}");
    // Two byte strings are two values to the contract: half the key in each names no key.
    let k = hex::encode(key_00());
    let (first, second) = k.split_at(28);
    let mut halves = contract_row(TX_B, 0);
    halves.inline_datum = Some(cip30::InlineDatum {
        bytes: format!("d8799f4e{first}4e{second}ff"),
    });
    let s = cip30::inspect_tx(&account(), &request(tx, vec![own, halves], false)).unwrap();
    assert!(!s.names_key && !s.key_releases);
}

/// The key in chunks beside a field nested past the 128 levels the wallet's decoders stop at, one the contract needn't
/// read: the node reads the datum as `Constr 0 [B key, [[[…]]]]`, so it names the key all the same (chunk 51, r3a#1's
/// class, class#2's review).
#[test]
fn a_datum_names_the_accounts_key_beside_a_field_nested_past_the_depth_limit() {
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out_with_token(&theirs(), 51_800_000)],
    );
    b.script_data_hash = Some(Hash::new([1; 32]));
    let own = row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]);
    let k = hex::encode(key_00());
    let (first, second) = k.split_at(28);
    let deep = format!("{}80", "81".repeat(130));
    let mut inline = contract_row(TX_B, 0);
    inline.inline_datum = Some(cip30::InlineDatum {
        bytes: format!("d8799f5f4e{first}4e{second}ff{deep}ff"),
    });
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), vec![own, inline], false)).unwrap();
    assert!(s.names_key && s.key_releases);
}

/// A contract UTxO keeping its datum by hash, which the transaction leaves out. The contract reads that datum and the
/// wallet can't: the witness set isn't signed, so a site can add it after the signature. The account's key may then be
/// what releases the UTxO, and the window says so in its hedged words (chunk 51, r3a#1's class, class#2's review).
#[test]
fn a_datum_kept_by_hash_and_left_out_may_name_the_accounts_key() {
    let datum = format!("d8799f581c{}ff", hex::encode(key_00()));
    let mut b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![out_with_token(&theirs(), 51_800_000)],
    );
    b.script_data_hash = Some(Hash::new([1; 32]));
    let own = row(TX_A, 1, &ours(Role::Receive, 0), 2_000_000, &[]);
    let mut held = contract_row(TX_B, 0);
    held.datum_hash = Some(hex::encode(Hasher::<256>::hash(
        &hex::decode(&datum).unwrap(),
    )));
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), vec![own, held], false)).unwrap();
    assert!(!s.names_key && s.key_releases);
}

/// The account's own token of the kind a contract UTxO holds, passed through, never stands for the contract's: the
/// order's ADA paid to the account and its token to the site still read as releasing the token (1.9.0's release
/// review, mutants#2).
#[test]
fn the_accounts_own_token_of_a_kind_doesnt_hide_the_contracts_taken() {
    let mut b = body(
        vec![input(TX_A, 0), input(TX_B, 0), input(TX_SITE, 3)],
        vec![
            out_with_token(&ours(Role::Receive, 0), 54_800_000),
            out_with_token(&theirs(), 2_000_000),
        ],
    );
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    b.script_data_hash = Some(Hash::new([1; 32]));
    let rows = vec![
        row(
            TX_A,
            0,
            &ours(Role::Receive, 0),
            5_000_000,
            &[(POLICY, "74657374", 1)],
        ),
        contract_row(TX_B, 0),
        row(TX_SITE, 3, &theirs(), 2_000_000, &[]),
    ];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    // The account's own total shows nothing taken: it's 49.8 ₳ ahead, and its token came back.
    assert_eq!(s.net_lovelace, "49800000");
    assert!(s.net_tokens.is_empty());
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "0");
    assert_eq!(s.released_tokens.len(), 1);
    assert_eq!(s.released_tokens[0].quantity, "1");
}

/// A counterparty's key input in a trade both sign is theirs to sign for, not a contract's UTxO: the account's
/// signature releases nothing of it (1.9.0's release review, mutants#5).
#[test]
fn a_counterpartys_key_input_isnt_a_contract_utxo() {
    // The account sells them its token for 2.8 ₳, in a body with no script data hash.
    let b = body(
        vec![input(TX_A, 1), input(TX_B, 0)],
        vec![
            out_with_token(&theirs(), 2_000_000),
            out(&ours(Role::Receive, 0), 4_800_000, None),
        ],
    );
    let rows = vec![
        row(
            TX_A,
            1,
            &ours(Role::Receive, 0),
            2_000_000,
            &[(POLICY, "74657374", 1)],
        ),
        row(TX_B, 0, &theirs(), 5_000_000, &[]),
    ];
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), rows, true)).unwrap();
    assert_eq!(s.others_sign, 1);
    assert_eq!(s.contract_inputs, 0);
    assert_eq!(s.contract_lovelace, "0");
    assert!(!s.key_releases);
    assert_eq!(s.released_lovelace, "0");
}

/// An input the wallet can't find, the stake key the required signer: the stake key signs over it (a payment or DRep
/// key's signature is refused there), so the summary says the account's key releases something it can't count, which
/// the sign window goes by (1.9.0's release review, cip30-rust#7).
#[test]
fn a_stake_key_releasing_an_input_the_wallet_cant_find_is_said() {
    let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 49_800_000, None)]);
    b.required_signers =
        NonEmptySet::try_from(vec![account().key_hash(Role::Staking, 0).unwrap()]).ok();
    b.script_data_hash = Some(Hash::new([1; 32]));
    let s = cip30::inspect_tx(&account(), &request(tx_hex(b), vec![], true)).unwrap();
    assert_eq!(s.unknown_inputs, vec![format!("{TX_B}#0")]);
    assert_eq!(s.signs, vec!["stake"]);
    assert_eq!(s.contract_inputs, 0);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "0");
}

/// With governance granted, the DRep key as a required signer releases a contract's UTxO as the account's other keys
/// do (1.9.0's release review, cip30-rust#7).
#[test]
fn a_drep_key_required_signer_releases_too() {
    let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 49_800_000, None)]);
    b.required_signers = NonEmptySet::try_from(vec![drep_hash()]).ok();
    b.script_data_hash = Some(Hash::new([1; 32]));
    let rows = vec![row(TX_B, 0, &order_script(), 50_000_000, &[])];
    let mut r = request(tx_hex(b), rows, true);
    r.governance = true;
    let s = cip30::inspect_tx(&account(), &r).unwrap();
    assert_eq!(s.signs, vec!["drep"]);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "49800000");
}

/// A datum the transaction carries is hashed as it's written, not as Pallas would write it again: a builder's
/// non-minimal integer still matches the UTxO's datum hash, the datums in a tagged set or a plain list (1.9.0's
/// release review, cip30-rust#7).
#[test]
fn a_carried_datum_is_hashed_as_written_in_a_set_or_a_list() {
    // 1 written in five bytes: Pallas reads it as 1, and would write it in one.
    let datum = hex::decode(format!("d8799f581c{}1a00000001ff", hex::encode(key_00()))).unwrap();
    let rewritten = PlutusData::decode_fragment(&datum)
        .unwrap()
        .encode_fragment()
        .unwrap();
    assert_ne!(rewritten, datum);
    let hash = hex::encode(Hasher::<256>::hash(&datum));
    for tagged in [true, false] {
        let mut held = contract_row(TX_B, 0);
        held.datum_hash = Some(hash.clone());
        let mut b = body(vec![input(TX_B, 0)], vec![out(&theirs(), 49_800_000, None)]);
        b.script_data_hash = Some(Hash::new([1; 32]));
        // [body, {4: [datum]}, true, null], written by hand: Pallas would write the datum again.
        let mut tx = vec![0x84];
        tx.extend(b.encode_fragment().unwrap());
        tx.extend([0xa1, 0x04]);
        if tagged {
            tx.extend([0xd9, 0x01, 0x02]);
        }
        tx.push(0x81);
        tx.extend(&datum);
        tx.extend([0xf5, 0xf6]);
        let s = cip30::inspect_tx(&account(), &request(hex::encode(tx), vec![held], true)).unwrap();
        assert!(s.names_key, "tagged {tagged}");
        assert!(s.key_releases, "tagged {tagged}");
    }
}

/// Minswap V1's real owner cancel on mainnet (seedelf-core's `cancel_integrity.json`), and its order as Koios lists it
/// (`order_cancels.json`), which keeps its datum by hash: the cancel carries the datum, its bytes as the builder wrote
/// them hashing to the order's datum hash. Read for this account, not the owner, the order is a contract UTxO and no
/// more. With the account's key in the owner's place in that datum, as its own order's would be, the carried datum
/// says so, and the refund, still paid to the original owner, reads as released (1.9.0's release review,
/// cip30-rust#7).
#[test]
fn a_real_v1_cancel_carries_its_orders_datum() {
    let integrity: serde_json::Value = serde_json::from_str(include_str!(
        "../../../seedelf-core/tests/fixtures/cancel_integrity.json"
    ))
    .unwrap();
    let cancels: Vec<serde_json::Value> = serde_json::from_str(include_str!(
        "../../../seedelf-core/tests/fixtures/order_cancels.json"
    ))
    .unwrap();
    let fixture = cancels
        .iter()
        .find(|f| f["protocol"] == "Minswap" && f["network"] == "mainnet")
        .unwrap();
    assert_eq!(fixture["cancel"], integrity["v1"]["tx_hash"]);
    let cbor = integrity["v1"]["cbor"].as_str().unwrap();
    let order: KoiosRow = serde_json::from_value(fixture["order"].clone()).unwrap();
    let datum = fixture["datum"].as_str().unwrap();
    assert_eq!(cbor.matches(datum).count(), 1, "the datum, carried");
    let hash_of = |d: &str| hex::encode(Hasher::<256>::hash(&hex::decode(d).unwrap()));
    assert_eq!(order.datum_hash, Some(hash_of(datum)));
    let read = |tx: &str, order: KoiosRow| {
        let mut r = request(tx.into(), vec![order], true);
        r.network = "mainnet".into();
        cip30::inspect_tx(&account(), &r).unwrap()
    };

    let s = read(cbor, order.clone());
    assert!(s.scripts);
    assert_eq!(s.contract_inputs, 1);
    assert_eq!(s.contract_lovelace, "4000000");
    assert_eq!(s.unknown_inputs.len(), 1, "its collateral");
    assert!(!s.names_key);
    assert!(!s.key_releases, "the owner's key is the required signer");

    let owner = seedelf_core::orders::read(
        seedelf_core::orders::Protocol::Minswap,
        &hex::decode(datum).unwrap(),
    )
    .unwrap()
    .signer;
    let named = datum.replace(&hex::encode(owner), &hex::encode(key_00()));
    let mut ours_now = order;
    ours_now.datum_hash = Some(hash_of(&named));
    let s = read(&cbor.replace(datum, &named), ours_now);
    assert!(s.names_key);
    assert!(s.key_releases);
    let fee: u64 = s.fee.parse().unwrap();
    assert_eq!(s.released_lovelace, (4_000_000 - fee).to_string());
    assert_eq!(s.released_tokens.len(), 1);
    assert_eq!(s.released_tokens[0].quantity, "600000");
}

// --- A key in another role, and a script's staking money (a bounty report against 1.11.0) -------------------------

/// Spends the account's 4 ₳ at `0/2`, so that payment key signs as for any spend: 3.8 ₳ back to `0/0`, `to_them` to
/// someone else, the 0.2 ₳ fee.
fn spending_02(to_them: u64) -> conway::TransactionBody {
    body(
        vec![input(TX_A, 1)],
        vec![
            out(&ours(Role::Receive, 0), 3_800_000, None),
            out(&theirs(), to_them, None),
        ],
    )
}

fn key_02() -> Hash<28> {
    account().key_hash(Role::Receive, 2).unwrap()
}

fn a_script() -> Hash<28> {
    Hash::new([0x55; 28])
}

fn read_02(b: conway::TransactionBody, governance: bool) -> cip30::TxSummary {
    let (_, rows) = swap();
    let r = TxRequest {
        governance,
        ..request(tx_hex(b), rows, false)
    };
    cip30::inspect_tx(&account(), &r).unwrap()
}

#[test]
fn rewards_under_another_of_the_accounts_keys_are_the_accounts() {
    // Under the payment key whose witness the spend already takes: read as a stranger's, the total said only the fee
    // left while 1,000 ₳ went to someone else.
    let mut b = spending_02(1_000_000_000);
    b.withdrawals = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(reward_bytes(0xe0, key_02())),
        1_000_000_000,
    )])
    .ok();
    let s = read_02(b, false);
    assert!(s.withdrawals[0].own);
    assert_eq!(s.staking_lovelace, "1000000000");
    assert_eq!(s.net_lovelace, "-1000200000", "1,000.2 ₳ leave");
    assert_eq!(s.signs, vec!["0/2"]);
    assert!(s.complete, "its own key isn't counted as someone else's");

    // Under the DRep key, with governance granted.
    let drep = drep_hash();
    let mut b = spending_02(1_000_000_000);
    b.withdrawals = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(reward_bytes(0xe0, drep)),
        1_000_000_000,
    )])
    .ok();
    let s = read_02(b.clone(), true);
    assert!(s.withdrawals[0].own);
    assert_eq!(s.net_lovelace, "-1000200000");
    assert_eq!(s.signs, vec!["0/2", "drep"]);
    // Without it, the DRep key is a stranger's, as everywhere (CIP-95): it never signs.
    let s = read_02(b, false);
    assert!(!s.withdrawals[0].own);
    assert_eq!(s.signs, vec!["0/2"]);
    assert!(!s.complete);
}

#[test]
fn a_drep_under_another_of_the_accounts_keys_is_the_accounts() {
    // Registered elsewhere under the stake key, retired to someone else: the stake key signs for it, and the deposit
    // is counted as leaving.
    let mut b = spending_02(500_000_000);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnRegDRepCert(
        stake_credential(),
        500_000_000,
    )])
    .ok();
    let s = read_02(b, false);
    let c = &s.certificates[0];
    assert!(c.own);
    assert_eq!(c.drep_action.as_deref(), Some("retire"));
    assert_eq!(s.staking_lovelace, "500000000");
    assert_eq!(s.net_lovelace, "-500200000");
    assert_eq!(s.signs, vec!["0/2", "stake"]);
    assert!(s.complete);

    // Under the payment key, which the spend makes sign anyway.
    let mut b = spending_02(500_000_000);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::UnRegDRepCert(
        StakeCredential::AddrKeyhash(key_02()),
        500_000_000,
    )])
    .ok();
    let s = read_02(b, false);
    assert!(s.certificates[0].own);
    assert_eq!(s.net_lovelace, "-500200000");
    assert_eq!(s.signs, vec!["0/2"]);
}

#[test]
fn a_stake_deposit_under_another_of_the_accounts_keys_is_the_accounts() {
    let payment = StakeCredential::AddrKeyhash(key_02());
    let mut b = spending_02(2_000_000);
    b.certificates =
        NonEmptySet::try_from(vec![conway::Certificate::UnReg(payment.clone(), 2_000_000)]).ok();
    let s = read_02(b, false);
    assert!(s.certificates[0].own);
    assert_eq!(s.staking_lovelace, "2000000");
    assert_eq!(s.net_lovelace, "-2200000");
    assert!(s.complete);

    // The old certificate doesn't say its deposit, and the stake key's (`stake_deposit`) isn't this key's: refused,
    // as the stake key's own is without it.
    let (_, rows) = swap();
    let mut r = request(old_deregistration(payment), rows, true);
    r.stake_deposit = Some(2_000_000);
    let e = cip30::inspect_tx(&account(), &r).unwrap_err().to_string();
    assert!(e.contains("old kind of certificate"), "{e}");
}

/// `spending_02` with the 1,000 ₳ a script's reward account holds withdrawn to someone else, and how the script is
/// satisfied: `ours` a required signer of the account's, `plutus` a script data hash in the body.
fn script_rewards(ours: bool, plutus: bool, amount: u64) -> cip30::TxSummary {
    let mut b = spending_02(amount.max(200_000));
    if amount < 200_000 {
        b.outputs[0] = out(&ours_0(), 3_800_000 - (200_000 - amount), None);
    }
    b.withdrawals = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(reward_bytes(0xf0, a_script())),
        amount,
    )])
    .ok();
    if ours {
        b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    }
    if plutus {
        b.script_data_hash = Some(Hash::new([1; 32]));
    }
    read_02(b, false)
}

fn ours_0() -> Address {
    ours(Role::Receive, 0)
}

#[test]
fn a_scripts_rewards_released_by_the_accounts_key_are_said() {
    // A Plutus script asking for the account's key: 1,000 ₳ out of its rewards, none of it to the account.
    let s = script_rewards(true, true, 1_000_000_000);
    assert_eq!(s.contract_inputs, 0);
    assert_eq!(s.contract_lovelace, "0", "still the contract UTxOs' alone");
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "1000000000");
    assert!(!s.withdrawals[0].own);
    assert_eq!(
        s.net_lovelace, "-200000",
        "the account's own total stays its own"
    );

    // A native script's: no script data hash, so the witness alone satisfies it, whatever it was given for.
    let s = script_rewards(false, false, 1_000_000_000);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "1000000000");

    // A Plutus script that asks for no key of the account's: counted, not the account's to release.
    let s = script_rewards(false, true, 1_000_000_000);
    assert!(!s.key_releases);

    // A contract's "withdraw zero" releases nothing.
    let s = script_rewards(true, true, 0);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "0");
    let s = script_rewards(false, false, 0);
    assert!(
        !s.key_releases,
        "no contract money, so the native-script rule doesn't hold"
    );
}

#[test]
fn a_scripts_deposit_back_released_by_the_accounts_key_is_said() {
    for (what, cert) in [
        (
            "a script DRep's retirement",
            conway::Certificate::UnRegDRepCert(
                StakeCredential::ScriptHash(a_script()),
                500_000_000,
            ),
        ),
        (
            "a script's stake deregistration",
            conway::Certificate::UnReg(StakeCredential::ScriptHash(a_script()), 500_000_000),
        ),
    ] {
        let mut b = spending_02(500_000_000);
        b.certificates = NonEmptySet::try_from(vec![cert]).ok();
        let s = read_02(b.clone(), false);
        assert!(!s.certificates[0].own, "{what}");
        assert!(
            s.key_releases,
            "{what}: a native script's, as far as the body says"
        );
        assert_eq!(s.released_lovelace, "500000000", "{what}");
        assert_eq!(s.net_lovelace, "-200000", "{what}");

        // Paid back to the account, nothing is released.
        b.outputs[1] = out(&ours_0(), 500_000_000, None);
        let s = read_02(b, false);
        assert_eq!(s.released_lovelace, "0", "{what}");
    }
}

#[test]
fn only_money_back_is_the_accounts_under_another_of_its_keys() {
    // What brings no money back stays as it was: the account's under its stake key, or its DRep key with governance,
    // alone. A key whose witness only the certificate or the vote asks for never signs for it, so a site without
    // governance can't register a DRep or vote as one (CIP-95), and no key registers or delegates staking the wallet
    // can't show or undo.
    let stake = account().key_hash(Role::Staking, 0).unwrap();
    let key_01 = account().key_hash(Role::Receive, 1).unwrap();
    let vote = NonEmptyKeyValuePairs::try_from(vec![(
        conway::Voter::DRepKey(stake),
        NonEmptyKeyValuePairs::try_from(vec![(
            conway::GovActionId {
                transaction_id: Hash::new([9; 32]),
                action_index: 0,
            },
            conway::VotingProcedure {
                vote: conway::Vote::No,
                anchor: Nullable::Null,
            },
        )])
        .unwrap(),
    )])
    .unwrap();
    for (what, certificate, votes) in [
        (
            "a DRep registered under the stake key",
            Some(conway::Certificate::RegDRepCert(
                stake_credential(),
                500_000_000,
                Nullable::Null,
            )),
            None,
        ),
        (
            "a DRep updated under the stake key",
            Some(conway::Certificate::UpdateDRepCert(
                stake_credential(),
                Nullable::Null,
            )),
            None,
        ),
        (
            "staking registered and delegated under a payment key",
            Some(conway::Certificate::StakeRegDeleg(
                StakeCredential::AddrKeyhash(key_01),
                Hash::new([7; 28]),
                2_000_000,
            )),
            None,
        ),
        (
            "a vote as a DRep under the stake key",
            None,
            Some(vote.clone()),
        ),
    ] {
        let mut b = spending_02(200_000);
        b.outputs[0] = out(&ours_0(), 3_600_000, None);
        b.certificates = certificate.map(|c| NonEmptySet::try_from(vec![c]).unwrap());
        b.voting_procedures = votes;
        let s = read_02(b, false);
        assert!(s.certificates.iter().all(|c| !c.own), "{what}");
        assert_eq!(s.own_votes, 0, "{what}");
        assert_eq!(s.signs, vec!["0/2"], "{what}: the spend's key alone");
        assert!(
            !s.complete,
            "{what}: it needs a signature the wallet doesn't give for it"
        );
    }

    // A stake certificate under the DRep key, with governance: the DRep key is the account's, but not as a stake key.
    let mut b = spending_02(200_000);
    b.outputs[0] = out(&ours_0(), 3_600_000, None);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDelegation(
        drep_credential(),
        Hash::new([7; 28]),
    )])
    .ok();
    let s = read_02(b, true);
    assert!(!s.certificates[0].own);
    assert_eq!(s.signs, vec!["0/2"]);

    // A known gap, in the backlog: a witness the stake key gives for something else (its own rewards) covers a DRep's
    // registration under it too, which reads as someone else's. No money leaves unseen: the deposit the account pays
    // is in its total. 4 ₳ in and 1 ₳ of rewards; a 1 ₳ deposit, the fee, and 3.8 ₳ back.
    let mut b = body(vec![input(TX_A, 1)], vec![out(&ours_0(), 3_800_000, None)]);
    b.withdrawals =
        NonEmptyKeyValuePairs::try_from(vec![(Bytes::from(stake_account_bytes()), 1_000_000)]).ok();
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::RegDRepCert(
        stake_credential(),
        1_000_000,
        Nullable::Null,
    )])
    .ok();
    let s = read_02(b, false);
    assert!(!s.certificates[0].own);
    assert_eq!(s.signs, vec!["0/2", "stake"]);
    assert_eq!(
        s.net_lovelace, "-1200000",
        "the deposit and the fee, counted"
    );
}

#[test]
fn a_scripts_rewards_paid_back_to_the_account_release_nothing() {
    // Everything but the fee back to the account.
    let mut b = spending_02(200_000);
    b.outputs = vec![out(&ours_0(), 1_003_800_000, None)];
    b.withdrawals = NonEmptyKeyValuePairs::try_from(vec![(
        Bytes::from(reward_bytes(0xf0, a_script())),
        1_000_000_000,
    )])
    .ok();
    b.required_signers = NonEmptySet::try_from(vec![key_00()]).ok();
    b.script_data_hash = Some(Hash::new([1; 32]));
    let s = read_02(b, false);
    assert!(s.key_releases);
    assert_eq!(s.released_lovelace, "0");
}

#[test]
fn a_scripts_old_deregistration_isnt_counted() {
    // The old certificate doesn't say its deposit, and the wallet can't read a script's: a known limit, at most the
    // key deposit. Pinned so a change to it is deliberate.
    let mut b = spending_02(2_000_000);
    b.certificates = NonEmptySet::try_from(vec![conway::Certificate::StakeDeregistration(
        StakeCredential::ScriptHash(a_script()),
    )])
    .ok();
    let s = read_02(b, false);
    assert!(!s.key_releases);
    assert_eq!(s.released_lovelace, "0");
}
