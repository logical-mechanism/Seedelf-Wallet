//! Lovejoin's token pools (its PR #163): the scripts the wallet derives from
//! a seed, the pools it trusts and why, and the wallet's own builders on a
//! token pool, against Lovejoin's own launch on preprod.
//!
//! The classic pool's tests (`lovejoin_test.rs`, `lovejoin_mainnet_test.rs`,
//! `withdraw_zero_test.rs`) run unedited beside these: token pools only add.

use blstrs::{G1Projective, Scalar};
use ff::Field;
use group::Group;
use hex_literal::hex;
use pallas_addresses::{
    Address, Network, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
};
use pallas_codec::minicbor;
use pallas_crypto::hash::Hash;
use pallas_primitives::Fragment;
use pallas_primitives::conway::{
    BigInt, PlutusData, RedeemerTag, ScriptRef, TransactionOutput, Value,
};
use pallas_traverse::{Era, MultiEraOutput, MultiEraTx};
use pallas_txbuilder::{BuiltTransaction, Output, ScriptKind};
use rand_core::OsRng;
use seedelf_core::address::wallet_contract;
use seedelf_core::build::{self, Budgets};
use seedelf_core::cbor::MAX_DEPTH;
use seedelf_core::constants::{VARIANT, get_config};
use seedelf_core::eval::{self, Resolved};
use seedelf_core::lovejoin::{
    self, BoxToken, BoxValue, Coin, Holding, Payer, PoolBox, Protocol, ReferenceDatum, Rejected,
    Rewards, Version, templates,
};
use seedelf_crypto::lovejoin as crypto;
use seedelf_crypto::register::Register;
use seedelf_koios::koios::{ProtocolParameters, Ratio, UtxoResponse};
use serde_json::Value as Json;
use std::collections::BTreeMap;

fn json(text: &str) -> Json {
    serde_json::from_str(text).unwrap()
}

fn params() -> ProtocolParameters {
    let rows = json(include_str!("fixtures/epoch_params.json"));
    ProtocolParameters::from_koios(&rows[0]).unwrap()
}

fn mainnet_params() -> ProtocolParameters {
    let rows = json(include_str!("fixtures/epoch_params_mainnet.json"));
    ProtocolParameters::from_koios(&rows[0]).unwrap()
}

fn h28(text: &str) -> [u8; 28] {
    hex::decode(text).unwrap().try_into().unwrap()
}

/// Lovejoin's token-pool launch on preprod, as its `addresses.json` records
/// it: 2 ₳ and 10^16 LJTEST a box.
const LJ_SEED: ([u8; 32], u64) = (
    hex!("5c6f327e511818805adb6b4e055a6b222f9f8706cfda3540bdb0e9bb0f6acc0b"),
    2,
);
const LJ_POLICY: [u8; 28] = hex!("c5852bb700034b0b259c9e237e58ffc5d022ce8f67600fbf32736e69");
const LJ_MIX_LOGIC: [u8; 28] = hex!("ada2c293ad286873fb2d265b4a8597edc5271e927e13dc0496e7b953");
const LJ_MIX_BOX: [u8; 28] = hex!("b51f7e0331d32c706c0657a9ae28e5900e651d569d922b7093b52ea4");
const LJ_FEE: [u8; 28] = hex!("69fca85ab7b867159465515d5c22dba7d2ea177c39c105a2a9eef332");

/// The fixture's three transactions (its reference UTxO's, and its two
/// reference scripts', each output 0), each checked by its hash.
fn lj_outputs() -> Vec<Resolved> {
    let doc = json(include_str!("fixtures/lovejoin-token-preprod.json"));
    doc["txs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tx| {
            let outputs =
                eval::resolve_outputs(&hex::decode(tx["cbor"].as_str().unwrap()).unwrap()).unwrap();
            assert_eq!(
                hex::encode(outputs[0].tx_hash),
                tx["hash"].as_str().unwrap()
            );
            outputs[0].clone()
        })
        .collect()
}

/// The mint transaction's inputs, read from its bytes: where its seed is.
fn lj_launch_inputs() -> Vec<([u8; 32], u64)> {
    let doc = json(include_str!("fixtures/lovejoin-token-preprod.json"));
    let cbor = hex::decode(doc["txs"][0]["cbor"].as_str().unwrap()).unwrap();
    let tx = MultiEraTx::decode(&cbor).unwrap();
    tx.inputs()
        .iter()
        .map(|i| (**i.hash(), i.index()))
        .collect()
}

/// Lovejoin's preprod token pool, verified. Its reference scripts sit at a
/// key address, not the holder, so the wallet carries both inline.
fn lj_pool() -> Protocol {
    let outputs = lj_outputs();
    lovejoin::verify_pool(true, &outputs[0], LJ_SEED, &outputs[1..]).unwrap()
}

/// The same pool read with its two reference scripts, as Lovejoin's own
/// transactions read them: what a pool whose scripts are at the holder is
/// like.
fn lj_pool_by_reference() -> Protocol {
    let outputs = lj_outputs();
    let pool = lj_pool();
    let script_bytes = outputs[1..]
        .iter()
        .map(|o| {
            let TransactionOutput::PostAlonzo(o) = minicbor::decode(&o.output).unwrap() else {
                panic!()
            };
            match o.script_ref.unwrap().0 {
                pallas_primitives::conway::ScriptRef::PlutusV3Script(s) => s.as_ref().len() as u64,
                _ => panic!(),
            }
        })
        .sum();
    Protocol {
        references: outputs,
        inline_scripts: Vec::new(),
        script_bytes,
        ..pool
    }
}

// ---------------------------------------------------------------------------
// The box value
// ---------------------------------------------------------------------------

#[test]
fn box_values_match_lovejoins_vectors() {
    let doc = json(include_str!("fixtures/lovejoin-box-value-vectors.json"));
    let vectors = doc["vectors"].as_array().unwrap();
    assert_eq!(vectors.len(), 64);
    for v in vectors {
        let token = v["token"].as_object().map(|t| BoxToken {
            policy: h28(t["policy"].as_str().unwrap()),
            name: hex::decode(t["name"].as_str().unwrap()).unwrap(),
            quantity: t["quantity"].as_str().unwrap().parse().unwrap(),
        });
        let value = BoxValue {
            lovelace: v["lovelace"].as_str().unwrap().parse().unwrap(),
            token,
        };
        assert_eq!(
            hex::encode(value.cbor()),
            v["expected_serialize"].as_str().unwrap(),
            "{v}"
        );
    }
}

#[test]
fn the_classic_box_value_is_byte_for_byte_todays() {
    assert_eq!(
        hex::encode(BoxValue::ada(10_000_000).cbor()),
        "a140a1401a00989680"
    );
    for flag in [true, false] {
        let classic = Protocol::of(flag).unwrap();
        assert_eq!(classic.box_value(), BoxValue::ada(10_000_000));
        assert_eq!(classic.version, Version::Classic);
        assert!(classic.inline_scripts.is_empty());
    }
}

#[test]
fn a_box_value_checks_values_exactly() {
    let token = BoxToken {
        policy: [7; 28],
        name: b"NIGHT".to_vec(),
        quantity: 100,
    };
    let value = BoxValue {
        lovelace: 4_000_000,
        token: Some(token.clone()),
    };
    let decode = |output: Output| -> Value {
        let TransactionOutput::PostAlonzo(o) = minicbor::decode(
            &output
                .build_babbage_raw()
                .unwrap()
                .encode_fragment()
                .unwrap(),
        )
        .unwrap() else {
            panic!()
        };
        o.value
    };
    let address = lovejoin::holder_address(true);
    let exact = value.output(address.clone()).unwrap();
    assert!(value.is_value(&decode(exact.clone())));
    // More ADA, more of the token, another token, or none: not a box.
    assert!(
        !value.is_value(&decode(
            Output::new(address.clone(), 4_000_001)
                .add_asset(Hash::new(token.policy), token.name.clone(), 100)
                .unwrap()
        ))
    );
    assert!(
        !value.is_value(&decode(
            Output::new(address.clone(), 4_000_000)
                .add_asset(Hash::new(token.policy), token.name.clone(), 101)
                .unwrap()
        ))
    );
    assert!(
        !value.is_value(&decode(
            exact
                .clone()
                .add_asset(Hash::new([8; 28]), b"x".to_vec(), 1)
                .unwrap()
        ))
    );
    assert!(!value.is_value(&decode(Output::new(address, 4_000_000))));
    assert!(BoxValue::ada(4_000_000).is_value(&Value::Coin(4_000_000)));
    // k boxes' token, as long as it fits one output.
    assert_eq!(value.token_total(3).unwrap().unwrap().1, 300);
    let max = BoxValue {
        lovelace: 4_000_000,
        token: Some(BoxToken {
            quantity: u64::MAX,
            ..token
        }),
    };
    assert_eq!(max.token_total(1).unwrap().unwrap().1, u64::MAX);
    assert!(max.token_total(2).is_err());
}

// ---------------------------------------------------------------------------
// The templates and the derivation (S0a)
// ---------------------------------------------------------------------------

/// The unapplied scripts' hashes, as `aiken build` at Lovejoin 8131b1d
/// reports them (`plutus.json`). Any change to the bundled bytes is a new
/// set of templates beside these, never an edit.
#[test]
fn templates_are_frozen() {
    assert_eq!(
        templates::COMMIT,
        "8131b1dffd988932fce187acfb35e740d61d460f"
    );
    assert_eq!(
        templates::reference_holder().unwrap().hash,
        templates::REFERENCE_HOLDER_HASH
    );
    assert_eq!(
        templates::REFERENCE_HOLDER_HASH,
        h28("288fea77a0f674c6080aadd8ed3ca42cd5a920bf1f00c0d3e63306e4")
    );
    let unapplied = templates::unapplied_hashes();
    assert_eq!(
        unapplied,
        [
            h28("6878ed6f8fc90297645c0f26e014c1aa46625b65bdb2fa8f57e3e9c6"),
            h28("62befd1e9b7e5f8c33dd0b74d82e050072dede2803f8678320c563af"),
            h28("2365a62d5bdf9b2bc2d95a727c86e1fe165b5a8f14e1e2af5e84f0e4"),
            h28("3698bbfd9e1dca5a5bc0c33bb7bc8b8c02f9dfef1c84aa8e3aa7d67f"),
        ]
    );
}

/// v2's set (chunk 44): Lovejoin 29573c5, whose `mix_logic` checks both of
/// xor32's lengths. It's the only template that differs from 8131b1d's, and
/// its hash is the one `seedelf-verification`'s template theorems are about.
#[test]
fn v2_templates_are_frozen() {
    assert_eq!(
        templates::COMMIT_V2,
        "29573c58ccee47f2dfde4e06e7133435369b55f9"
    );
    assert_eq!(templates::Set::V1.commit(), templates::COMMIT);
    assert_eq!(templates::Set::V2.commit(), templates::COMMIT_V2);
    let v1 = templates::unapplied_hashes();
    assert_eq!(
        templates::unapplied_hashes_in(templates::Set::V2),
        [
            v1[0],
            h28("7fb45b750754a0fc92006db42d9fdf44af3fb842a3ed16a2cdf0c81a"),
            v1[2],
            v1[3],
        ]
    );
}

/// A seed makes the same P and F on either set, and each set's own L and M;
/// `derive_for` takes the set a datum's L names, and v2's for an L no set
/// makes, which `verify_pool` then refuses.
#[test]
fn a_seed_derives_each_sets_scripts() {
    use templates::Set;
    let (tx, index) = LJ_SEED;
    let v1 = templates::derive_in(Set::V1, &tx, index).unwrap();
    let v2 = templates::derive_in(Set::V2, &tx, index).unwrap();
    assert_eq!(v1, templates::derive(&tx, index).unwrap());
    assert_eq!((v1.set, v2.set), (Set::V1, Set::V2));
    assert_eq!(v1.mix_logic.hash, LJ_MIX_LOGIC);
    assert_eq!(v1.one_shot_mint, v2.one_shot_mint);
    assert_eq!(v1.fee_contract, v2.fee_contract);
    assert_ne!(v1.mix_logic.hash, v2.mix_logic.hash);
    assert_ne!(v1.mix_box.hash, v2.mix_box.hash);
    assert_eq!(
        templates::derive_for(&tx, index, &v1.mix_logic.hash).unwrap(),
        v1
    );
    assert_eq!(
        templates::derive_for(&tx, index, &v2.mix_logic.hash).unwrap(),
        v2
    );
    assert_eq!(templates::derive_for(&tx, index, &[0; 28]).unwrap(), v2);
}

/// Only v2's pools take new boxes; the classic pool and 8131b1d's are
/// retired, read only to bring boxes back (chunk 44).
#[test]
fn only_v2_takes_new_boxes() {
    assert!(Version::Classic.retired());
    assert!(Version::TokenV1.retired());
    assert!(!Version::V2.retired());
}

/// The wallet's `uplc` 1.1.23 applies the 1.1.24 templates to Lovejoin's
/// seed and gets every hash Lovejoin's launch recorded, and the very bytes
/// of the two scripts it published.
#[test]
fn derive_reproduces_lovejoins_preprod_token_pool() {
    let derived = templates::derive(&LJ_SEED.0, LJ_SEED.1).unwrap();
    assert_eq!(derived.policy(), LJ_POLICY);
    assert_eq!(derived.mix_logic.hash, LJ_MIX_LOGIC);
    assert_eq!(derived.mix_box.hash, LJ_MIX_BOX);
    assert_eq!(derived.fee_contract.hash, LJ_FEE);
    let doc = json(include_str!("fixtures/lovejoin-token-preprod.json"));
    assert_eq!(h28(doc["mix_box_hash"].as_str().unwrap()), LJ_MIX_BOX);
    assert_eq!(h28(doc["mix_logic_hash"].as_str().unwrap()), LJ_MIX_LOGIC);
    // The published reference scripts are the derived bytes exactly.
    let outputs = lj_outputs();
    for (output, script) in outputs[1..]
        .iter()
        .zip([&derived.mix_box, &derived.mix_logic])
    {
        let TransactionOutput::PostAlonzo(o) = minicbor::decode(&output.output).unwrap() else {
            panic!()
        };
        let Some(pallas_primitives::conway::ScriptRef::PlutusV3Script(published)) =
            o.script_ref.map(|s| s.0)
        else {
            panic!("a V3 reference script")
        };
        assert_eq!(published.as_ref(), script.cbor.as_slice());
    }
    // Another seed, another pool.
    let other = templates::derive(&LJ_SEED.0, 3).unwrap();
    assert_ne!(other.policy(), LJ_POLICY);
    assert_ne!(other.mix_box.hash, LJ_MIX_BOX);
}

// ---------------------------------------------------------------------------
// Trusting a pool
// ---------------------------------------------------------------------------

#[test]
fn the_wallet_trusts_lovejoins_preprod_pool() {
    let pool = lj_pool();
    assert_eq!(pool.version, Version::TokenV1);
    assert_eq!(pool.id, LJ_POLICY);
    assert_eq!(pool.mix_box_hash, LJ_MIX_BOX);
    assert_eq!(pool.mix_logic_hash, LJ_MIX_LOGIC);
    assert_eq!(pool.fee_hash, LJ_FEE);
    assert_eq!(pool.denom, 2_000_000);
    assert_eq!(pool.max_fee, 1_500_000);
    assert_eq!(
        pool.token,
        Some(BoxToken {
            policy: h28("02d597331203e9e2ec8b954b26a33503f044578c836407bf125f31fa"),
            name: b"LJTEST".to_vec(),
            quantity: 10_000_000_000_000_000,
        })
    );
    assert_eq!(pool.seed, Some(LJ_SEED));
    // Its scripts sit at a key address, which its key could spend: carried
    // inline, never read from there.
    assert_eq!(pool.references.len(), 1);
    assert_eq!(pool.inline_scripts.len(), 2);
    assert_eq!(pool.script_bytes, 0);
}

#[test]
fn the_seed_is_found_among_the_launchs_inputs() {
    let inputs = lj_launch_inputs();
    assert!(inputs.contains(&LJ_SEED));
    assert_eq!(lovejoin::find_seed(&LJ_POLICY, &inputs), Some(LJ_SEED));
    assert_eq!(lovejoin::policy_of(&LJ_SEED), Some(LJ_POLICY));
    let others: Vec<_> = inputs.into_iter().filter(|i| *i != LJ_SEED).collect();
    assert_eq!(lovejoin::find_seed(&LJ_POLICY, &others), None);
}

/// A reference UTxO at the holder, built here: `lovelace`, the NFT under
/// `policy` (and `extra` tokens), `datum` inline, and a script if given.
fn candidate_output(
    policy: [u8; 28],
    datum: &[u8],
    extra: Option<([u8; 28], &[u8], u64)>,
    stake: bool,
    script: Option<Vec<u8>>,
    holder: [u8; 28],
) -> Resolved {
    let delegation = if stake {
        ShelleyDelegationPart::Key(Hash::new([9; 28]))
    } else {
        ShelleyDelegationPart::Null
    };
    let address: Address = ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Script(Hash::new(holder)),
        delegation,
    )
    .into();
    let mut output = Output::new(address, 2_000_000)
        .add_asset(Hash::new(policy), b"lovejoin".to_vec(), 1)
        .unwrap()
        .set_inline_datum(datum.to_vec());
    if let Some((p, name, q)) = extra {
        output = output.add_asset(Hash::new(p), name.to_vec(), q).unwrap();
    }
    if let Some(script) = script {
        output = output.set_inline_script(ScriptKind::PlutusV3, script);
    }
    Resolved {
        tx_hash: [0x44; 32],
        index: 0,
        output: output
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    }
}

fn lj_datum() -> ReferenceDatum {
    let outputs = lj_outputs();
    lovejoin::candidate(true, &outputs[0]).unwrap().1
}

#[test]
fn a_datum_round_trips() {
    let datum = lj_datum();
    assert_eq!(ReferenceDatum::decode(&datum.encode()).unwrap(), datum);
    // A launch's datum built here verifies as Lovejoin's own does.
    let genuine = candidate_output(
        LJ_POLICY,
        &datum.encode(),
        None,
        false,
        None,
        templates::REFERENCE_HOLDER_HASH,
    );
    let pool = lovejoin::verify_pool(true, &genuine, LJ_SEED, &[]).unwrap();
    assert_eq!(pool.id, LJ_POLICY);
}

#[test]
fn verify_pool_refuses_what_isnt_a_genuine_token_pool() {
    let datum = lj_datum();
    let holder = templates::REFERENCE_HOLDER_HASH;
    let verify = |r: &Resolved| lovejoin::verify_pool(true, r, LJ_SEED, &[]).unwrap_err();

    // A fake NFT: any policy can mint "lovejoin"; the seed doesn't make it.
    let fake = candidate_output([0x13; 28], &datum.encode(), None, false, None, holder);
    assert_eq!(verify(&fake), Rejected::WrongSeed);
    // The genuine NFT, with a seed that isn't its launch's.
    let genuine = candidate_output(LJ_POLICY, &datum.encode(), None, false, None, holder);
    assert_eq!(
        lovejoin::verify_pool(true, &genuine, (LJ_SEED.0, 0), &[]).unwrap_err(),
        Rejected::WrongSeed
    );
    // A datum naming other scripts: one_shot_mint never checks them.
    for field in 0..3 {
        let mut wrong = datum.clone();
        match field {
            0 => wrong.mix_box_hash = [1; 28],
            1 => wrong.mix_logic_hash = [1; 28],
            _ => wrong.fee_hash = [1; 28],
        }
        let r = candidate_output(LJ_POLICY, &wrong.encode(), None, false, None, holder);
        assert_eq!(verify(&r), Rejected::WrongScripts, "field {field}");
    }
    // A stake credential, an extra asset, a reference script, another address.
    assert_eq!(
        verify(&candidate_output(
            LJ_POLICY,
            &datum.encode(),
            None,
            true,
            None,
            holder
        )),
        Rejected::StakeCredential
    );
    assert_eq!(
        verify(&candidate_output(
            LJ_POLICY,
            &datum.encode(),
            Some(([5; 28], b"junk", 1)),
            false,
            None,
            holder
        )),
        Rejected::NotOneNft
    );
    assert_eq!(
        verify(&candidate_output(
            LJ_POLICY,
            &datum.encode(),
            None,
            false,
            Some(vec![0x41, 0x00]),
            holder
        )),
        Rejected::ReferenceScript
    );
    assert_eq!(
        verify(&candidate_output(
            LJ_POLICY,
            &datum.encode(),
            None,
            false,
            None,
            [3; 28]
        )),
        Rejected::NotAtHolder
    );
    // The other network's holder address is another address.
    assert_eq!(
        lovejoin::verify_pool(false, &genuine, LJ_SEED, &[]).unwrap_err(),
        Rejected::NotAtHolder
    );
    // An ADA pool on the new scripts at the classic pool's 10 ₳: a copy of its value.
    let ada = ReferenceDatum {
        box_value: BoxValue::ada(10_000_000),
        ..datum.clone()
    };
    assert_eq!(
        verify(&candidate_output(
            LJ_POLICY,
            &ada.encode(),
            None,
            false,
            None,
            holder
        )),
        Rejected::AdaPool
    );
    // At any other amount, an ADA pool is a pool like the token pools (session 1, 17).
    let ada = ReferenceDatum {
        box_value: BoxValue::ada(25_000_000),
        ..datum.clone()
    };
    let pool = lovejoin::verify_pool(
        true,
        &candidate_output(LJ_POLICY, &ada.encode(), None, false, None, holder),
        LJ_SEED,
        &[],
    )
    .unwrap();
    assert_eq!(pool.box_value(), BoxValue::ada(25_000_000));
    // The classic pool's five-field datum isn't a token pool's.
    let five = PlutusData::Constr(pallas_primitives::Constr {
        tag: 121,
        any_constructor: None,
        fields: pallas_primitives::MaybeIndefArray::Indef(vec![
            PlutusData::BigInt(BigInt::Int(10_000_000i64.into())),
            PlutusData::BigInt(BigInt::Int(1_000_000i64.into())),
            PlutusData::BoundedBytes(LJ_MIX_BOX.to_vec().into()),
            PlutusData::BoundedBytes(LJ_MIX_LOGIC.to_vec().into()),
            PlutusData::BoundedBytes(LJ_FEE.to_vec().into()),
        ]),
    })
    .encode_fragment()
    .unwrap();
    assert!(matches!(
        verify(&candidate_output(
            LJ_POLICY, &five, None, false, None, holder
        )),
        Rejected::BadDatum(_)
    ));
}

/// One of a launch's scripts as a reference script at the holder, output
/// `index` of its transaction, under `datum` if given: `one_shot_mint` checks
/// only the reference output, so a launch can put any datum beside them.
fn script_at_holder(index: u64, script: &templates::Script, datum: Option<Vec<u8>>) -> Resolved {
    let mut output = Output::new(lovejoin::holder_address(true), 3_620_000)
        .set_inline_script(ScriptKind::PlutusV3, script.cbor.clone());
    if let Some(datum) = datum {
        output = output.set_inline_datum(datum);
    }
    Resolved {
        tx_hash: [0xee; 32],
        index,
        output: output
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    }
}

#[test]
fn a_script_at_the_holder_under_a_datum_too_deep_to_read_is_no_reference() {
    // 1.6.0's release review, 314-wasm#0: decoded, such a datum a few
    // thousand levels deep overflowed WebAssembly's stack as the pool was
    // verified, which broke the instance and locked the wallet.
    let reference = &lj_outputs()[0];
    let derived = templates::derive(&LJ_SEED.0, LJ_SEED.1).unwrap();
    let lists = |levels: usize| [vec![0x81; levels], vec![0x00]].concat();
    let verify = |mix_box_datum: Option<Vec<u8>>| {
        lovejoin::verify_pool(
            true,
            reference,
            LJ_SEED,
            &[
                script_at_holder(1, &derived.mix_box, mix_box_datum),
                script_at_holder(2, &derived.mix_logic, None),
            ],
        )
        .unwrap()
    };
    // Both read by reference, beside a datum within the depth the wallet reads or none.
    for datum in [None, Some(lists(MAX_DEPTH))] {
        let pool = verify(datum);
        assert_eq!(pool.references.len(), 3);
        assert!(pool.inline_scripts.is_empty());
    }
    // Past it, the row is no reference: its script is carried, and the pool isn't shown.
    let pool = verify(Some(lists(MAX_DEPTH + 1)));
    assert_eq!(pool.references.len(), 2);
    assert_eq!(pool.inline_scripts, vec![derived.mix_box.cbor.clone()]);
}

#[test]
fn a_reference_datum_is_held_to_one_shot_mints_ranges() {
    let datum = lj_datum();
    let token = datum.box_value.token.clone().unwrap();
    let bad = |d: ReferenceDatum| ReferenceDatum::decode(&d.encode()).unwrap_err();
    let with = |lovelace: u64, max_fee: u64, token: BoxToken| ReferenceDatum {
        box_value: BoxValue {
            lovelace,
            token: Some(token),
        },
        max_fee,
        ..datum.clone()
    };
    assert!(matches!(
        bad(with(2_000_000, 2_000_000, token.clone())),
        Rejected::BadDatum(_)
    ));
    assert!(matches!(
        bad(with(2_000_000, 0, token.clone())),
        Rejected::BadDatum(_)
    ));
    assert!(matches!(
        bad(with(
            2_000_000,
            1,
            BoxToken {
                quantity: 0,
                ..token.clone()
            }
        )),
        Rejected::BadDatum(_)
    ));
    assert!(matches!(
        bad(with(
            2_000_000,
            1,
            BoxToken {
                name: vec![0; 33],
                ..token.clone()
            }
        )),
        Rejected::BadDatum(_)
    ));
    // At each boundary, a datum that holds: a 32-byte name, Q = 2^64 − 1.
    let edge = with(
        2_000_000,
        1_999_999,
        BoxToken {
            name: vec![0xab; 32],
            quantity: u64::MAX,
            ..token
        },
    );
    assert_eq!(ReferenceDatum::decode(&edge.encode()).unwrap(), edge);
}

/// The classic pools' ids, fee caps and fee scripts, as Lovejoin's records
/// give them, are what their bundled reference outputs hold: the NFT, and a
/// five-field datum naming the pool's scripts.
#[test]
fn the_classic_pools_facts_are_their_reference_outputs() {
    for flag in [true, false] {
        let classic = Protocol::of(flag).unwrap();
        let TransactionOutput::PostAlonzo(o) =
            minicbor::decode(&classic.references[0].output).unwrap()
        else {
            panic!()
        };
        let Value::Multiasset(_, assets) = o.value else {
            panic!("the NFT")
        };
        assert_eq!(*assets[0].0, classic.id);
        assert_eq!(assets[0].1[0].0.as_slice(), b"lovejoin");
        let Some(pallas_primitives::conway::DatumOption::Data(data)) = o.datum_option else {
            panic!("an inline datum")
        };
        let PlutusData::Constr(c) = data.0 else {
            panic!()
        };
        let f = c.fields.to_vec();
        assert_eq!(f.len(), 5);
        let int = |d: &PlutusData| match d {
            PlutusData::BigInt(BigInt::Int(i)) => i128::from(i.0) as u64,
            _ => panic!(),
        };
        let bytes = |d: &PlutusData| match d {
            PlutusData::BoundedBytes(b) => b.to_vec(),
            _ => panic!(),
        };
        assert_eq!(int(&f[0]), classic.denom);
        assert_eq!(int(&f[1]), classic.max_fee);
        assert_eq!(bytes(&f[2]), classic.mix_box_hash);
        assert_eq!(bytes(&f[3]), classic.mix_logic_hash);
        assert_eq!(bytes(&f[4]), classic.fee_hash);
    }
}

// ---------------------------------------------------------------------------
// The rehearsal, replayed (S0a)
// ---------------------------------------------------------------------------

/// Lovejoin's own token mixes and withdraws on preprod, measured again by
/// the wallet's evaluator from their recorded bytes: the budgets the chain
/// charged, to the step.
#[test]
fn the_wallets_evaluator_measures_lovejoins_token_rehearsal_as_the_chain_did() {
    let doc = json(include_str!("fixtures/lovejoin-token-preprod-runs.json"));
    let txs: Vec<(String, Vec<u8>)> = doc["txs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| {
            (
                t["hash"].as_str().unwrap().to_string(),
                hex::decode(t["cbor"].as_str().unwrap()).unwrap(),
            )
        })
        .collect();
    let mut known: Vec<Resolved> = Vec::new();
    for (hash, cbor) in &txs {
        let outputs = eval::resolve_outputs(cbor).unwrap();
        assert_eq!(&hex::encode(outputs[0].tx_hash), hash);
        known.extend(outputs);
    }
    let runs = doc["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 7);
    for run in runs {
        let (_, cbor) = txs
            .iter()
            .find(|(h, _)| h == run["tx"].as_str().unwrap())
            .unwrap();
        let answer = eval::evaluate(cbor, &known, &params().cost_model_v3, true).unwrap();
        let budgets = Budgets::from_ogmios(&answer)
            .unwrap_or_else(|e| panic!("{}: {e}: {answer}", run["step"]));
        for r in run["redeemers"].as_array().unwrap() {
            let index = r["index"].as_u64().unwrap();
            let measured = match r["tag"].as_str().unwrap() {
                "SPEND" => budgets.spend(index),
                "REWARD" => budgets.withdraw(index),
                other => panic!("{other}"),
            }
            .unwrap();
            assert_eq!(
                (measured.mem, measured.steps),
                (r["mem"].as_u64().unwrap(), r["steps"].as_u64().unwrap()),
                "{} {}",
                run["step"],
                r
            );
        }
    }
}

// ---------------------------------------------------------------------------
// The wallet's builders on a token pool
// ---------------------------------------------------------------------------

fn random_scalar() -> Scalar {
    loop {
        let s = Scalar::random(&mut OsRng);
        if !bool::from(s.is_zero()) {
            return s;
        }
    }
}

/// A box of `pool`'s, made up here, owned by `sk` when given.
fn made_up_box(pool: &Protocol, sk: Option<&Scalar>, first: u8) -> PoolBox {
    let a = G1Projective::generator() * random_scalar();
    let b = a * sk.copied().unwrap_or_else(random_scalar);
    let (a, b) = (crypto::point_to_bytes(&a), crypto::point_to_bytes(&b));
    let output = pool
        .box_value()
        .output(pool.mix_box_address())
        .unwrap()
        .set_inline_datum(lovejoin::mix_datum(&a, &b));
    let mut tx_hash = [first; 32];
    tx_hash[31] = rand_core::RngCore::next_u32(&mut OsRng) as u8;
    let utxo = Resolved {
        tx_hash,
        index: 0,
        output: output
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    };
    PoolBox::from_resolved(utxo, pool).expect("a box of the pool's")
}

fn session(flag: bool) -> Address {
    let mut raw = vec![if flag { 0x00 } else { 0x01 }];
    raw.extend([0x51; 28]);
    raw.extend([0x52; 28]);
    Address::from_bytes(&raw).unwrap()
}

/// Another key's base address beside [`session`]'s: the public account's
/// UTxOs can sit at several keys, and each key signs what spends or puts up
/// one of them.
fn other_key(flag: bool) -> Address {
    let mut raw = vec![if flag { 0x00 } else { 0x01 }];
    raw.extend([0x61; 28]);
    raw.extend([0x52; 28]);
    Address::from_bytes(&raw).unwrap()
}

fn coin(flag: bool, first: u8, lovelace: u64) -> Coin {
    coin_at(&session(flag), first, lovelace)
}

/// A UTxO of ADA alone at `address`.
fn coin_at(address: &Address, first: u8, lovelace: u64) -> Coin {
    Coin {
        utxo: Resolved {
            tx_hash: [first; 32],
            index: 0,
            output: Output::new(address.clone(), lovelace)
                .build_babbage_raw()
                .unwrap()
                .encode_fragment()
                .unwrap(),
        },
        lovelace,
    }
}

fn payer(flag: bool, lovelace: u64) -> Payer {
    Payer {
        fee: coin(flag, 0xf1, lovelace),
        collateral: Some(coin(flag, 0xcc, 5_000_000)),
        address: session(flag),
        signers: 1,
    }
}

#[test]
fn a_token_box_is_read_from_a_row_and_its_bytes_alike() {
    let pool = lj_pool();
    let made = made_up_box(&pool, None, 0x20);
    // Ten ADA alone at the token pool's mix_box isn't one of its boxes.
    let classic_shaped = Resolved {
        output: Output::new(pool.mix_box_address(), 10_000_000)
            .set_inline_datum(lovejoin::mix_datum(&made.a, &made.b))
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
        ..made.utxo.clone()
    };
    assert!(PoolBox::from_resolved(classic_shaped, &pool).is_none());
    // Nor is a token box one of the classic pool's.
    let classic = Protocol::of(true).unwrap();
    assert!(PoolBox::from_resolved(made.utxo.clone(), &classic).is_none());
}

#[test]
fn a_token_pool_mixes_with_its_scripts_inline_and_by_reference() {
    for pool in [lj_pool(), lj_pool_by_reference()] {
        let boxes: Vec<PoolBox> = (0..3)
            .map(|i| made_up_box(&pool, None, 0x20 + 0x10 * i))
            .collect();
        let mixed = lovejoin::mix(
            &params(),
            &pool,
            &boxes,
            &payer(true, 50_000_000),
            &mut Rewards::none(),
        )
        .unwrap();
        assert_eq!(mixed.outputs.len(), 3);
        for out in &mixed.outputs {
            assert!(PoolBox::from_resolved(out.utxo.clone(), &pool).is_some());
        }
        let tx = MultiEraTx::decode(&mixed.tx.tx_bytes.0).unwrap();
        let inline = !pool.inline_scripts.is_empty();
        assert_eq!(tx.plutus_v3_scripts().len(), if inline { 2 } else { 0 });
        // About the classic pool's 0.88 ₳, and more with the scripts inline.
        assert!(mixed.fee < 1_200_000, "{}", mixed.fee);
        println!(
            "token mix, inline {inline}: {} lovelace, {} bytes",
            mixed.fee,
            mixed.tx.tx_bytes.0.len()
        );
    }
}

#[test]
fn a_token_box_comes_back_into_a_seedelf_holding_its_token() {
    let sk = Scalar::from(424_242u64);
    let owner = Register::create(sk).unwrap();
    for pool in [lj_pool(), lj_pool_by_reference()] {
        let boxes = vec![made_up_box(&pool, Some(&sk), 0x30)];
        let back = lovejoin::withdraw(
            &params(),
            &pool,
            &boxes,
            &sk,
            owner.clone().rerandomize().unwrap(),
            &mut Rewards::none(),
        )
        .unwrap();
        let token = pool.token.clone().unwrap();
        assert_eq!(back.token, Some((token.clone(), token.quantity)));
        assert_eq!(back.lovelace, pool.denom - back.fee);
        let tx = MultiEraTx::decode(&back.tx.tx_bytes.0).unwrap();
        let out = &tx.outputs()[0];
        assert_eq!(out.value().coin(), back.lovelace);
        let value = out.value();
        let assets = value.assets();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].assets()[0].output_coin(), Some(token.quantity));
        println!(
            "token withdraw, inline {}: {} lovelace, {} bytes",
            !pool.inline_scripts.is_empty(),
            back.fee,
            back.tx.tx_bytes.0.len()
        );
    }
    // Two boxes come back together, holding twice the token.
    let pool = lj_pool();
    let boxes = vec![
        made_up_box(&pool, Some(&sk), 0x30),
        made_up_box(&pool, Some(&sk), 0x40),
    ];
    let back = lovejoin::withdraw(
        &params(),
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(back.token.unwrap().1, 2 * pool.token.unwrap().quantity);
}

#[test]
fn a_box_too_poor_to_come_back_says_so_and_an_account_can_pay() {
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    // A pool whose boxes hold too little ADA for a long name and a large Q.
    let poor = Protocol {
        denom: 1_500_000,
        token: Some(BoxToken {
            policy: [0xab; 28],
            name: vec![0xcd; 32],
            quantity: u64::MAX,
        }),
        ..lj_pool()
    };
    let boxes = vec![made_up_box(&poor, Some(&sk), 0x30)];
    let err = lovejoin::withdraw(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut Rewards::none(),
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::CantPayBack>().is_some(),
        "{err}"
    );
    // Paid by an account, the box comes back whole, the account making up
    // what the output needs beyond the box's ADA.
    let paid = lovejoin::withdraw_paid(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &payer(true, 20_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
    assert!(paid.lovelace > 1_500_000);
    let topped = paid.lovelace - 1_500_000;
    assert_eq!(
        paid.change.unwrap().lovelace,
        20_000_000 - paid.fee - topped
    );
    // A box that holds enough ADA for the output but not for the fee too.
    let tight = Protocol {
        denom: 1_800_000,
        ..poor
    };
    let boxes = vec![made_up_box(&tight, Some(&sk), 0x30)];
    let err = lovejoin::withdraw(
        &params(),
        &tight,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut Rewards::none(),
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::CantPayBack>().is_some(),
        "{err}"
    );
    let paid = lovejoin::withdraw_paid(
        &params(),
        &tight,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &payer(true, 20_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(paid.lovelace, 1_800_000);
    assert_eq!(paid.change.unwrap().lovelace, 20_000_000 - paid.fee);
}

/// A box worth less than the withdraw's fee itself (session 5's review, L1):
/// it's a box that can't pay its own way back, as one short of its output's
/// minimum is, so the wallet says so and offers a payer, never a plain error
/// read as a check that couldn't be made. Paid from the private balance, a
/// UTxO too small with it is `PrivateTooSmall`, so the next one is tried.
#[test]
fn a_box_worth_less_than_the_fee_cant_pay_its_way_back() {
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    let pool = lj_pool();
    let boxes = vec![made_up_box(&pool, Some(&sk), 0x30)];
    // A fixed fee over what the box holds.
    let dear = ProtocolParameters {
        min_fee_b: pool.denom + 1_000_000,
        ..params()
    };
    let err = lovejoin::withdraw(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut Rewards::none(),
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::CantPayBack>().is_some(),
        "{err}"
    );
    let err = lovejoin::withdraw_private(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf2, 1_000_000),
        &mut Rewards::none(),
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::PrivateTooSmall>().is_some(),
        "{err}"
    );
    // A UTxO that covers the fee and the output pays.
    let back = lovejoin::withdraw_private(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf2, 20_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(back.lovelace, pool.denom + 20_000_000 - back.fee);
}

/// A withdraw refused once it has read the pool's balance takes none of it:
/// `withdraw_private_in` tries the private balance's UTxOs in turn with one
/// `Rewards`, so the UTxO that pays takes it (1.8.1's release review,
/// mutants#1). A balance too small to make up the output leaves each refusal
/// as it was.
#[test]
fn a_withdraw_refused_after_it_read_the_balance_takes_none() {
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    let pool = lj_pool();
    let boxes = vec![made_up_box(&pool, Some(&sk), 0x30)];
    let dear = ProtocolParameters {
        min_fee_b: pool.denom + 1_000_000,
        ..params()
    };
    let mut rewards = Rewards::of([(pool.mix_logic_hash, 1)]);
    let err = lovejoin::withdraw(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut rewards,
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::CantPayBack>().is_some(),
        "{err}"
    );
    assert_eq!(rewards.balance(&pool), 1);
    let err = lovejoin::withdraw_private(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf2, 1_000_000),
        &mut rewards,
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::PrivateTooSmall>().is_some(),
        "{err}"
    );
    assert_eq!(rewards.balance(&pool), 1);
    // The next UTxO pays, and takes it.
    let back = lovejoin::withdraw_private(
        &dear,
        &pool,
        &boxes,
        &sk,
        owner.rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf3, 20_000_000),
        &mut rewards,
    )
    .unwrap();
    assert_eq!(
        withdrawals(&back.tx.tx_bytes.0),
        vec![(
            seedelf_core::withdraw_zero::reward_account(&pool.mix_logic_hash, true),
            1
        )]
    );
    assert_eq!(back.taken, 1);
    assert_eq!(rewards, Rewards::none());
}

/// One of `sk`'s Seedelf UTxOs, ADA alone, and what spends it beside a
/// withdraw: its proof bound to a one-time key's hash.
fn seedelf_payer(sk: Scalar, first: u8, lovelace: u64) -> lovejoin::SeedelfPayer {
    seedelf_payer_on(true, sk, first, lovelace)
}

/// [`seedelf_payer`] on preprod (`true`) or mainnet.
fn seedelf_payer_on(
    network_flag: bool,
    sk: Scalar,
    first: u8,
    lovelace: u64,
) -> lovejoin::SeedelfPayer {
    let config =
        seedelf_core::constants::get_config(seedelf_core::constants::VARIANT, network_flag)
            .unwrap();
    let to =
        seedelf_core::address::wallet_contract(network_flag, config.contract.wallet_contract_hash);
    let register = Register::create(sk).unwrap().rerandomize().unwrap();
    let signer = [0x5e; 28];
    let (z, g_r) =
        seedelf_crypto::schnorr::create_proof(register.clone(), sk, hex::encode(signer)).unwrap();
    lovejoin::SeedelfPayer {
        coin: Coin {
            utxo: Resolved {
                tx_hash: [first; 32],
                index: 0,
                output: Output::new(to, lovelace)
                    .set_inline_datum(register.to_vec().unwrap())
                    .build_babbage_raw()
                    .unwrap()
                    .encode_fragment()
                    .unwrap(),
            },
            lovelace,
        },
        redeemer: seedelf_core::data_structures::create_spend_redeemer(z, g_r, hex::encode(signer))
            .unwrap(),
        signer,
    }
}

// 34g's last review: a box that can't pay its own way back comes back paid
// from the private balance, a Seedelf UTxO spent beside it, as the public
// account could already pay. Built, proven and run through both scripts.
#[test]
fn a_box_too_poor_to_come_back_is_paid_for_from_the_private_balance() {
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    let poor = Protocol {
        denom: 1_500_000,
        token: Some(BoxToken {
            policy: [0xab; 28],
            name: vec![0xcd; 32],
            quantity: u64::MAX,
        }),
        ..lj_pool()
    };
    let boxes = vec![made_up_box(&poor, Some(&sk), 0x30)];
    let payer = seedelf_payer(sk, 0xf2, 20_000_000);
    let back = lovejoin::withdraw_private(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &payer,
        &mut Rewards::none(),
    )
    .unwrap();
    // The box and the UTxO come back together, in one output holding the token, less the fee.
    assert_eq!(back.lovelace, 1_500_000 + 20_000_000 - back.fee);
    assert!(back.change.is_none());
    let token = poor.token.clone().unwrap();
    assert_eq!(back.token, Some((token.clone(), token.quantity)));
    let tx = MultiEraTx::decode(&back.tx.tx_bytes.0).unwrap();
    assert_eq!(tx.outputs().len(), 1);
    assert_eq!(tx.outputs()[0].value().coin(), back.lovelace);
    let spent: Vec<[u8; 32]> = tx.inputs().iter().map(|i| **i.hash()).collect();
    assert!(spent.contains(&[0xf2; 32]));
    // giveme.my's collateral, and the one-time key signs beside its key.
    let signers: Vec<[u8; 28]> = tx
        .required_signers()
        .collect::<Vec<_>>()
        .iter()
        .map(|h| ***h)
        .collect();
    assert!(signers.contains(&[0x5e; 28]));
    assert!(signers.contains(&seedelf_core::constants::COLLATERAL_HASH));
    // A UTxO too small for what the output needs, with the box, after the fee: said apart.
    let small = seedelf_payer(sk, 0xf3, 300_000);
    let err = lovejoin::withdraw_private(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &small,
        &mut Rewards::none(),
    )
    .unwrap_err();
    assert!(
        err.downcast_ref::<lovejoin::PrivateTooSmall>().is_some(),
        "{err}"
    );
    // The classic pool's box too.
    let classic = Protocol::of(true).unwrap();
    let boxes = vec![made_up_box(&classic, Some(&sk), 0x31)];
    let back = lovejoin::withdraw_private(
        &params(),
        &classic,
        &boxes,
        &sk,
        owner.rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf4, 5_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(back.lovelace, 10_000_000 + 5_000_000 - back.fee);
}

// 1.7.0's release review (the overflow sweep): a private UTxO an index
// reports past what a u64 holds with the box's ADA (a data layer that lies)
// was added to the box's in a plain sum. Since #332 the store's module traps
// on it, and Bring every box back now tries again at every unlock, so the
// wallet locked each time. It's refused in words.
#[test]
fn a_private_payer_holding_more_ada_than_there_is_is_refused_in_words() {
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    let classic = Protocol::of(true).unwrap();
    let boxes = vec![made_up_box(&classic, Some(&sk), 0x32)];
    let back = |lovelace: u64| {
        lovejoin::withdraw_private(
            &params(),
            &classic,
            &boxes,
            &sk,
            owner.clone().rerandomize().unwrap(),
            &seedelf_payer(sk, 0xf5, lovelace),
            &mut Rewards::none(),
        )
    };
    let err = back(u64::MAX).unwrap_err().to_string();
    assert_eq!(
        err,
        format!(
            "UTxO {}#0 holds more ADA than there is",
            hex::encode([0xf5; 32])
        )
    );
    // Up to what a u64 holds with the box, it's built as ever: the ledger
    // refuses the lie.
    assert!(back(u64::MAX - 10_000_000).is_ok());
}

#[test]
fn a_classic_box_comes_back_paid_by_an_account_too() {
    let classic = Protocol::of(true).unwrap();
    let sk = Scalar::from(31u64);
    let owner = Register::create(sk).unwrap();
    let boxes = vec![made_up_box(&classic, Some(&sk), 0x30)];
    let paid = lovejoin::withdraw_paid(
        &params(),
        &classic,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &payer(true, 20_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(paid.lovelace, 10_000_000);
    assert!(paid.token.is_none());
}

/// What a `tx` withdraws, from which reward accounts.
fn withdrawals(tx: &[u8]) -> Vec<(Vec<u8>, u64)> {
    let tx = MultiEraTx::decode(tx).unwrap();
    tx.as_conway()
        .unwrap()
        .transaction_body
        .withdrawals
        .as_ref()
        .map(|w| w.iter().map(|(a, l)| (a.to_vec(), *l)).collect())
        .unwrap_or_default()
}

// Chunk 43: what sits in a pool's mix_logic reward account goes to the
// wallet's own output: a mix's change, and a withdraw's register whoever
// pays, so a box too poor to come back alone comes back with it.
#[test]
fn a_token_pools_reward_balance_goes_to_the_change_or_the_register() {
    const WINDFALL: u64 = 500_000_000;
    let sk = Scalar::from(777u64);
    let owner = Register::create(sk).unwrap();
    let poor = Protocol {
        denom: 1_500_000,
        token: Some(BoxToken {
            policy: [0xab; 28],
            name: vec![0xcd; 32],
            quantity: u64::MAX,
        }),
        ..lj_pool()
    };
    let rewards = || Rewards::of([(poor.mix_logic_hash, WINDFALL)]);
    let account = seedelf_core::withdraw_zero::reward_account(&poor.mix_logic_hash, true);
    let boxes = vec![made_up_box(&poor, Some(&sk), 0x30)];

    // The box paying: too poor alone (CantPayBack above), it comes back with it.
    let back = lovejoin::withdraw(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut rewards(),
    )
    .unwrap();
    assert_eq!(
        withdrawals(&back.tx.tx_bytes.0),
        vec![(account.clone(), WINDFALL)]
    );
    assert_eq!(back.taken, WINDFALL);
    assert_eq!(back.lovelace, 1_500_000 + WINDFALL - back.fee);

    // An account paying: the register holds it, so the account pays the fee
    // alone, with nothing to make up.
    let paid = lovejoin::withdraw_paid(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &payer(true, 20_000_000),
        &mut rewards(),
    )
    .unwrap();
    assert_eq!(
        withdrawals(&paid.tx.tx_bytes.0),
        vec![(account.clone(), WINDFALL)]
    );
    assert_eq!(paid.lovelace, 1_500_000 + WINDFALL);
    assert_eq!(paid.change.unwrap().lovelace, 20_000_000 - paid.fee);

    // A private UTxO paying: the register holds the box, the UTxO and it.
    let private = lovejoin::withdraw_private(
        &params(),
        &poor,
        &boxes,
        &sk,
        owner.rerandomize().unwrap(),
        &seedelf_payer(sk, 0xf2, 20_000_000),
        &mut rewards(),
    )
    .unwrap();
    assert_eq!(
        withdrawals(&private.tx.tx_bytes.0),
        vec![(account.clone(), WINDFALL)]
    );
    assert_eq!(
        private.lovelace,
        1_500_000 + 20_000_000 + WINDFALL - private.fee
    );

    // A mix of the token pool's boxes: into the change, every box as it was.
    let pool = lj_pool();
    let mixed: Vec<PoolBox> = (0..3).map(|i| made_up_box(&pool, None, 0x40 + i)).collect();
    let mut rewards = Rewards::of([(pool.mix_logic_hash, WINDFALL)]);
    let mix = lovejoin::mix(
        &params(),
        &pool,
        &mixed,
        &payer(true, 20_000_000),
        &mut rewards,
    )
    .unwrap();
    assert_eq!(
        withdrawals(&mix.tx.tx_bytes.0),
        vec![(
            seedelf_core::withdraw_zero::reward_account(&pool.mix_logic_hash, true),
            WINDFALL
        )]
    );
    assert_eq!(mix.change.lovelace, 20_000_000 + WINDFALL - mix.fee);
    for out in &mix.outputs {
        assert!(PoolBox::from_resolved(out.utxo.clone(), &pool).is_some());
    }
    assert_eq!(rewards, Rewards::none());
}

// ---------------------------------------------------------------------------
// A reward balance on Lovejoin v2, every kind, and the classic kinds left
// out before (1.8.1's release review, core#1 and money#1)
// ---------------------------------------------------------------------------

/// A v2 pool from the WebAssembly crate's fixtures, verified as the wallet
/// verifies one (as `lovejoin_width_test.rs`'s `token_v2_protocol` is): v2's
/// scripts, the set every pool the wallet launches runs, mainnet's 5 ₳ pool
/// among them.
fn v2_pool(doc: &str) -> Protocol {
    let doc = json(doc);
    let row = |v: &Json| serde_json::from_value::<UtxoResponse>(v.clone()).unwrap();
    let reference = eval::resolve_row(&row(&doc["reference"])).unwrap();
    let scripts: Vec<Resolved> = doc["scripts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            let bytes = hex::decode(s["reference_script"]["bytes"].as_str().unwrap()).unwrap();
            eval::resolve_reference(&row(s), 3, &bytes).unwrap()
        })
        .collect();
    let seed: [u8; 32] = hex::decode(doc["seed"]["txHash"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let pool = lovejoin::verify_pool(
        true,
        &reference,
        (seed, doc["seed"]["txIndex"].as_u64().unwrap()),
        &scripts,
    )
    .unwrap();
    assert_eq!(pool.version, Version::V2);
    pool
}

/// v2's pool of 5 ₳ boxes of ADA, where a session's collateral goes.
fn v2_ada() -> Protocol {
    v2_pool(include_str!(
        "../../seedelf-web-wallet/wasm/tests/fixtures/lovejoin-v2-ada-pool-preprod.json"
    ))
}

/// v2's token pool: 2 ₳ and 10^16 LJTEST a box.
fn v2_token() -> Protocol {
    v2_pool(include_str!(
        "../../seedelf-web-wallet/wasm/tests/fixtures/lovejoin-v2-token-pool-preprod.json"
    ))
}

/// Each output's ADA, in order.
fn coins_out(tx: &[u8]) -> Vec<u64> {
    let tx = MultiEraTx::decode(tx).unwrap();
    tx.outputs().iter().map(|o| o.value().coin()).collect()
}

/// What a transaction's collateral return holds.
fn collateral_back(tx: &[u8]) -> u64 {
    let tx = MultiEraTx::decode(tx).unwrap();
    tx.collateral_return().unwrap().value().coin()
}

/// The UTxO `known` holds at `hash#index`: what a transaction spends or reads.
fn known_at<'a>(known: &'a [Resolved], hash: &[u8; 32], index: u64) -> &'a Resolved {
    known
        .iter()
        .find(|r| r.tx_hash == *hash && r.index == index)
        .unwrap_or_else(|| panic!("{}#{index} isn't known", hex::encode(hash)))
}

/// The ledger's balance, read from the bytes: the inputs (each found in
/// `known`) and the withdrawals hold what the outputs and the fee do, ADA and
/// every token alike.
fn balances(tx: &[u8], known: &[Resolved]) {
    let decoded = MultiEraTx::decode(tx).unwrap();
    // Each asset by policy and name, ADA under none.
    let mut net: BTreeMap<(Vec<u8>, Vec<u8>), i128> = BTreeMap::new();
    let mut count = |output: &MultiEraOutput, sign: i128| {
        let value = output.value();
        *net.entry(Default::default()).or_default() += sign * i128::from(value.coin());
        for policy in value.assets() {
            for asset in policy.assets() {
                *net.entry((policy.policy().to_vec(), asset.name().to_vec()))
                    .or_default() += sign * i128::from(asset.output_coin().unwrap());
            }
        }
    };
    for input in decoded.inputs() {
        let spent = known_at(known, input.hash(), input.index());
        count(
            &MultiEraOutput::decode(Era::Conway, &spent.output).unwrap(),
            1,
        );
    }
    for output in decoded.outputs() {
        count(&output, -1);
    }
    let withdrawn: u64 = withdrawals(tx).iter().map(|(_, l)| l).sum();
    *net.entry(Default::default()).or_default() +=
        i128::from(withdrawn) - i128::from(decoded.fee().unwrap());
    assert!(
        net.values().all(|n| *n == 0),
        "the ledger's balance: {net:?}"
    );
}

/// The script a reference output carries: its size, as the ledger counts it
/// for the reference-script fee. 0 for none.
fn script_size(output: &[u8]) -> u64 {
    let TransactionOutput::PostAlonzo(output) = minicbor::decode(output).unwrap() else {
        return 0;
    };
    match output.script_ref.map(|s| s.0) {
        Some(ScriptRef::PlutusV1Script(s)) => s.as_ref().len() as u64,
        Some(ScriptRef::PlutusV2Script(s)) => s.as_ref().len() as u64,
        Some(ScriptRef::PlutusV3Script(s)) => s.as_ref().len() as u64,
        _ => 0,
    }
}

/// The ledger's minimum fee for `tx` once `signers` keys sign it, worked out
/// apart from the builder: its size, its declared budgets at the prices as
/// exact rationals (one ceiling over the total), and 15 lovelace a byte of
/// every reference script it spends or reads, found in `known`. Both
/// networks' prices.
fn ledger_minimum_fee(
    params: &ProtocolParameters,
    tx: &BuiltTransaction,
    signers: usize,
    known: &[Resolved],
) -> u64 {
    assert_eq!((params.min_fee_a, params.min_fee_b), (44, 155_381));
    assert_eq!((params.price_mem, params.price_step), (0.0577, 0.0000721));
    assert_eq!(params.min_fee_ref_script_cost_per_byte, Ratio::whole(15));
    let mut signed = tx.clone();
    for _ in 0..signers {
        signed = signed.sign(build::fake_signer()).unwrap();
    }
    let size = signed.tx_bytes.0.len() as u64;
    let decoded = MultiEraTx::decode(&tx.tx_bytes.0).unwrap();
    let (mem, steps) = decoded
        .redeemers()
        .iter()
        .fold((0u128, 0u128), |(m, s), r| {
            (m + r.ex_units().mem as u128, s + r.ex_units().steps as u128)
        });
    let units = (577 * mem * 1_000 + 721 * steps).div_ceil(10_000_000) as u64;
    let scripts: u64 = decoded
        .inputs()
        .iter()
        .chain(decoded.reference_inputs().iter())
        .map(|i| script_size(&known_at(known, i.hash(), i.index()).output))
        .sum();
    44 * size + 155_381 + units + 15 * scripts
}

/// Measured again as the ledger will run it, `tx` uses no more than each of
/// its redeemers declares: a take can't leave a budget short.
fn declares_what_it_uses(params: &ProtocolParameters, tx: &[u8], known: &[Resolved], flag: bool) {
    let answer = eval::evaluate(tx, known, &params.cost_model_v3, flag).unwrap();
    let measured = Budgets::from_ogmios(&answer).unwrap();
    for r in MultiEraTx::decode(tx).unwrap().redeemers() {
        let declared = r.ex_units();
        let used = match r.tag() {
            RedeemerTag::Spend => measured.spend(r.index() as u64),
            RedeemerTag::Reward => measured.withdraw(r.index() as u64),
            other => panic!("{other:?}"),
        }
        .unwrap();
        assert!(
            declared.mem >= used.mem && declared.steps >= used.steps,
            "{:?} {}: declared {declared:?}, used {used:?}",
            r.tag(),
            r.index()
        );
    }
}

/// Every kind of transaction the wallet builds in `pool`, with `take` in its
/// `mix_logic` account: a deposit, a mix under the payer's collateral and
/// under giveme.my's, and a withdraw paid by the box, by an account and by a
/// private UTxO. Each balances and pays the ledger's minimum fee, and each but
/// the deposit, which runs no script, takes it all into the user's own output
/// and declares what it uses. The public account can pay with two keys, its
/// UTxOs and its collateral at two addresses: the deposit, the mix under its
/// collateral and its paid withdraw pay for both signatures (1.8.1's
/// round-two review, r2-rust#1).
fn every_kind_takes(pool: &Protocol, take: u64) {
    let flag = pool.network_flag;
    let params = if flag { params() } else { mainnet_params() };
    let account = vec![(
        seedelf_core::withdraw_zero::reward_account(&pool.mix_logic_hash, flag),
        take,
    )];
    let holding = || Rewards::of([(pool.mix_logic_hash, take)]);
    let what = format!("{:?}, {take} taken", pool.version);
    // A session pays with its one key; the public account can pay with two,
    // its fee's UTxO at one and its collateral at the other.
    let one_key = payer(flag, 20_000_000);
    let two_keys = Payer {
        collateral: Some(coin_at(&other_key(flag), 0xcd, 5_000_000)),
        signers: 2,
        ..one_key.clone()
    };

    // A deposit from UTxOs at two keys, a token pool's token from the first.
    // It runs no script, so it withdraws nothing.
    let inputs = [
        if pool.token.is_some() {
            token_holding(pool, 0x44, 40_000_000, 1, None)
        } else {
            Holding::from(&coin(flag, 0x44, 40_000_000))
        },
        Holding::from(&coin_at(&other_key(flag), 0x45, 3_000_000)),
    ];
    let deposit = lovejoin::deposit_from(
        &params,
        pool,
        &inputs,
        &[Register::create(Scalar::from(42u64))
            .unwrap()
            .rerandomize()
            .unwrap()],
        &session(flag),
        2,
    )
    .unwrap();
    let tx = &deposit.tx.tx_bytes.0;
    let mut known: Vec<Resolved> = inputs.iter().map(|h| h.utxo.clone()).collect();
    known.extend(pool.references.iter().cloned());
    assert!(withdrawals(tx).is_empty(), "{what}");
    balances(tx, &known);
    let needed = ledger_minimum_fee(&params, &deposit.tx, 2, &known);
    assert!(
        deposit.fee >= needed && deposit.fee - needed < 1_000,
        "{what}: a deposit's fee {} for {needed}",
        deposit.fee
    );

    let boxes: Vec<PoolBox> = (0..3)
        .map(|i| made_up_box(pool, None, 0x20 + 0x10 * i))
        .collect();
    let mut known: Vec<Resolved> = boxes.iter().map(|b| b.utxo.clone()).collect();
    known.push(one_key.fee.utxo.clone());
    known.push(one_key.collateral.clone().unwrap().utxo);
    known.push(two_keys.collateral.clone().unwrap().utxo);
    known.extend(pool.references.iter().cloned());
    // Under the payer's collateral, one key signing or two, and under
    // giveme.my's, whose key signs beside the session's.
    for (giveme, paying, signers) in [
        (false, &one_key, 1),
        (false, &two_keys, 2),
        (true, &one_key, 2),
    ] {
        let mut rewards = holding();
        let mix = if giveme {
            lovejoin::mix_giveme(&params, pool, &boxes, paying, &mut rewards)
        } else {
            lovejoin::mix(&params, pool, &boxes, paying, &mut rewards)
        }
        .unwrap();
        let tx = &mix.tx.tx_bytes.0;
        assert_eq!(withdrawals(tx), account, "{what}");
        assert_eq!((mix.taken, rewards), (take, Rewards::none()), "{what}");
        balances(tx, &known);
        // Every box exactly a box of the pool's, and the change holds the take.
        for out in &eval::resolve_outputs(tx).unwrap()[..3] {
            assert!(
                PoolBox::from_resolved(out.clone(), pool).is_some(),
                "{what}"
            );
        }
        assert_eq!(coins_out(tx)[3], 20_000_000 + take - mix.fee, "{what}");
        assert_eq!(mix.change.lovelace, coins_out(tx)[3]);
        // The collateral's return reads the fee alone.
        let back = if giveme {
            assert_eq!(mix.fee % 2, 0);
            5_000_000 - mix.fee * 3 / 2
        } else {
            5_000_000 - (mix.fee * 3 / 2 + 1)
        };
        assert_eq!(collateral_back(tx), back, "{what}");
        let needed = ledger_minimum_fee(&params, &mix.tx, signers, &known);
        assert!(
            mix.fee >= needed && mix.fee - needed < 1_000,
            "{what}, giveme.my's collateral {giveme}, {signers} signing: fee {} for {needed}",
            mix.fee
        );
        declares_what_it_uses(&params, tx, &known, flag);
    }

    // The wallet's box back into a register.
    let sk = Scalar::from(31_415u64);
    let owner = Register::create(sk).unwrap();
    let ours = vec![made_up_box(pool, Some(&sk), 0x60)];
    let mut known: Vec<Resolved> = ours.iter().map(|b| b.utxo.clone()).collect();
    known.extend(pool.references.iter().cloned());

    // Paid by the box, under giveme.my's collateral.
    let mut rewards = holding();
    let back = lovejoin::withdraw(
        &params,
        pool,
        &ours,
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut rewards,
    )
    .unwrap();
    let tx = &back.tx.tx_bytes.0;
    assert_eq!(withdrawals(tx), account, "{what}");
    assert_eq!((back.taken, rewards), (take, Rewards::none()), "{what}");
    assert_eq!(back.lovelace, pool.denom + take - back.fee, "{what}");
    assert_eq!(coins_out(tx), vec![back.lovelace]);
    balances(tx, &known);
    assert_eq!(collateral_back(tx), 5_000_000 - back.fee * 3 / 2, "{what}");
    let needed = ledger_minimum_fee(&params, &back.tx, 1, &known);
    assert!(
        back.fee >= needed && back.fee - needed < 6_000,
        "{what}: a withdraw's fee {} for {needed}",
        back.fee
    );
    declares_what_it_uses(&params, tx, &known, flag);

    // Paid by an account, under its own collateral, one key signing or two:
    // the take counts toward the register's least, so the account makes up
    // only what's still short.
    let mut paid_known = known.clone();
    paid_known.push(one_key.fee.utxo.clone());
    paid_known.push(one_key.collateral.clone().unwrap().utxo);
    paid_known.push(two_keys.collateral.clone().unwrap().utxo);
    for (paying, signers) in [(&one_key, 1), (&two_keys, 2)] {
        let mut rewards = holding();
        let paid = lovejoin::withdraw_paid(
            &params,
            pool,
            &ours,
            &sk,
            owner.clone().rerandomize().unwrap(),
            paying,
            &mut rewards,
        )
        .unwrap();
        let tx = &paid.tx.tx_bytes.0;
        assert_eq!(withdrawals(tx), account, "{what}");
        assert_eq!((paid.taken, rewards), (take, Rewards::none()), "{what}");
        assert!(
            paid.lovelace >= pool.denom + take,
            "{what}: the register holds the box and the take"
        );
        let topped = paid.lovelace - (pool.denom + take);
        let change = 20_000_000 - paid.fee - topped;
        assert_eq!(coins_out(tx), vec![paid.lovelace, change], "{what}");
        assert_eq!(paid.change.unwrap().lovelace, change);
        balances(tx, &paid_known);
        assert_eq!(collateral_back(tx), 5_000_000 - (paid.fee * 3 / 2 + 1));
        let needed = ledger_minimum_fee(&params, &paid.tx, signers, &paid_known);
        assert!(
            paid.fee >= needed && paid.fee - needed < 6_000,
            "{what}, {signers} signing: a paid withdraw's fee {} for {needed}",
            paid.fee
        );
        declares_what_it_uses(&params, tx, &paid_known, flag);
    }

    // Paid by a private UTxO, under giveme.my's collateral: the wallet
    // contract's script is read too.
    let seedelf = seedelf_payer_on(flag, sk, 0xf2, 20_000_000);
    let mut private_known = known.clone();
    private_known.push(seedelf.coin.utxo.clone());
    private_known.extend(eval::seedelf_references(flag).unwrap());
    let mut rewards = holding();
    let private = lovejoin::withdraw_private(
        &params,
        pool,
        &ours,
        &sk,
        owner.rerandomize().unwrap(),
        &seedelf,
        &mut rewards,
    )
    .unwrap();
    let tx = &private.tx.tx_bytes.0;
    assert_eq!(withdrawals(tx), account, "{what}");
    assert_eq!((private.taken, rewards), (take, Rewards::none()), "{what}");
    assert_eq!(
        private.lovelace,
        pool.denom + 20_000_000 + take - private.fee,
        "{what}"
    );
    assert_eq!(coins_out(tx), vec![private.lovelace]);
    balances(tx, &private_known);
    assert_eq!(collateral_back(tx), 5_000_000 - private.fee * 3 / 2);
    let needed = ledger_minimum_fee(&params, &private.tx, 2, &private_known);
    assert!(
        private.fee >= needed && private.fee - needed < 6_000,
        "{what}: a private withdraw's fee {} for {needed}",
        private.fee
    );
    declares_what_it_uses(&params, tx, &private_known, flag);
}

/// v2 is the set every pool the wallet launches runs (chunk 44), and the only
/// one that takes new boxes: every kind takes a balance there, on both of its
/// fixtures' pools. 24 lovelace is one byte more than none, and 5,000 ₳ is
/// past what 32 bits hold.
#[test]
fn v2_pools_take_a_reward_balance_in_every_kind_and_pay_the_ledgers_fee() {
    for pool in [v2_ada(), v2_token()] {
        for take in [24, 500_000_000, 5_000_000_000] {
            every_kind_takes(&pool, take);
        }
    }
}

/// The classic pools too: mainnet's giveme.my mix and its paid ways back, and
/// preprod's paid ways back, never ran with a balance before.
#[test]
fn the_classic_pools_take_a_reward_balance_in_every_kind_too() {
    for network_flag in [true, false] {
        every_kind_takes(&Protocol::of(network_flag).unwrap(), 500_000_000);
    }
}

/// Each transaction of `chain`, in order, balanced from the bytes of what's
/// known before it: its funding, the pools' boxes, and every output before
/// it, so each mix's change is the next one's input as the ledger sees it.
/// What each withdraws.
fn each_balances(chain: &lovejoin::Chain, mut known: Vec<Resolved>) -> Vec<u64> {
    chain
        .txs
        .iter()
        .map(|t| {
            let tx = &t.tx.tx_bytes.0;
            balances(tx, &known);
            known.extend(eval::resolve_outputs(tx).unwrap());
            withdrawals(tx).iter().map(|(_, l)| l).sum()
        })
        .collect()
}

#[test]
fn every_chain_transaction_balances_with_a_take() {
    let params = params();
    let base = Register::create(Scalar::from(42u64)).unwrap();
    let funding = |coins: &[Coin]| lovejoin::Funding {
        coins: coins.to_vec(),
        collateral: Some(coin(true, 0xcc, 5_000_000)),
        address: session(true),
        deposit_signers: 1,
        mix_signers: 1,
    };

    // One box two waves deep, in the classic pool and in v2's 5 ₳ pool: the
    // first of its four mixes takes it, and the last change carries it.
    for pool in [Protocol::of(true).unwrap(), v2_ada()] {
        let others: Vec<PoolBox> = (0..8).map(|i| made_up_box(&pool, None, 0x70 + i)).collect();
        let coins = [coin(true, 0x44, 40_000_000)];
        let mut rewards = Rewards::of([(pool.mix_logic_hash, 500_000_000)]);
        let chain = lovejoin::chain(
            &params,
            &pool,
            &funding(&coins),
            &[base.clone().rerandomize().unwrap()],
            2,
            &others,
            &mut rewards,
        )
        .unwrap();
        let mut known: Vec<Resolved> = coins.iter().map(|c| c.utxo.clone()).collect();
        known.extend(others.iter().map(|b| b.utxo.clone()));
        assert_eq!(each_balances(&chain, known), vec![0, 500_000_000, 0, 0, 0]);
        let fees: u64 = chain.txs.iter().map(|t| t.fee).sum();
        assert_eq!(
            chain.change.lovelace,
            40_000_000 - pool.denom - fees + 500_000_000
        );
        let last = &chain.txs.last().unwrap().tx.tx_bytes.0;
        assert_eq!(coins_out(last)[3], chain.change.lovelace);
        assert_eq!(rewards, Rewards::none());
    }

    // Across v2's token pool and its 5 ₳ pool, each with its own balance:
    // each pool's first mix takes its own.
    let (token, ada) = (v2_token(), v2_ada());
    let in_token = [base.clone().rerandomize().unwrap()];
    let in_ada = [base.clone().rerandomize().unwrap()];
    let token_others: Vec<PoolBox> = (0..8)
        .map(|i| made_up_box(&token, None, 0x50 + i))
        .collect();
    let ada_others: Vec<PoolBox> = (0..8).map(|i| made_up_box(&ada, None, 0x58 + i)).collect();
    let legs = [
        lovejoin::Leg {
            protocol: &token,
            owners: &in_token,
            pool: &token_others,
        },
        lovejoin::Leg {
            protocol: &ada,
            owners: &in_ada,
            pool: &ada_others,
        },
    ];
    let tokens = [token_holding(&token, 0x10, 3_000_000, 1, None)];
    let coins = [coin(true, 0x11, 40_000_000)];
    let mut rewards = Rewards::of([
        (token.mix_logic_hash, 5_000_000_000),
        (ada.mix_logic_hash, 3_000_000),
    ]);
    let chain = lovejoin::chain_across(
        &params,
        &funding(&coins),
        &tokens,
        &legs,
        2,
        3,
        &mut rewards,
    )
    .unwrap();
    let mut known: Vec<Resolved> = coins.iter().map(|c| c.utxo.clone()).collect();
    known.extend(tokens.iter().map(|h| h.utxo.clone()));
    known.extend(
        token_others
            .iter()
            .chain(&ada_others)
            .map(|b| b.utxo.clone()),
    );
    assert_eq!(
        each_balances(&chain, known),
        vec![0, 5_000_000_000, 0, 0, 0, 3_000_000, 0, 0, 0]
    );
    assert_eq!(rewards, Rewards::none());

    // A session's collateral into v2's 5 ₳ pool: its deposit takes nothing,
    // and its mix, under giveme.my's collateral, takes the balance into its
    // change.
    let coins = [coin(true, 0x22, 5_000_000), coin(true, 0x45, 2_500_000)];
    let others: Vec<PoolBox> = (0..3).map(|i| made_up_box(&ada, None, 0x78 + i)).collect();
    let mut rewards = Rewards::of([(ada.mix_logic_hash, 500_000_000)]);
    let tail = lovejoin::collateral_tail(
        &params,
        &ada,
        &coins,
        &base.rerandomize().unwrap(),
        &others,
        &session(true),
        1,
        &mut rewards,
    )
    .unwrap();
    let mut known: Vec<Resolved> = coins.iter().map(|c| c.utxo.clone()).collect();
    known.extend(others.iter().map(|b| b.utxo.clone()));
    let deposit = &tail.deposit.tx.tx_bytes.0;
    balances(deposit, &known);
    assert!(withdrawals(deposit).is_empty());
    known.extend(eval::resolve_outputs(deposit).unwrap());
    balances(&tail.mix.tx.tx_bytes.0, &known);
    assert_eq!(tail.mix.taken, 500_000_000);
    assert_eq!(
        tail.mix.change.lovelace,
        tail.deposit.change.lovelace + 500_000_000 - tail.mix.fee
    );
    assert_eq!(rewards, Rewards::none());
}

fn token_holding(
    pool: &Protocol,
    first: u8,
    lovelace: u64,
    boxes: u64,
    extra: Option<([u8; 28], &[u8], u64)>,
) -> Holding {
    let token = pool.token.clone().unwrap();
    let mut output = Output::new(session(true), lovelace)
        .add_asset(
            Hash::new(token.policy),
            token.name.clone(),
            token.quantity * boxes,
        )
        .unwrap();
    if let Some((p, n, q)) = extra {
        output = output.add_asset(Hash::new(p), n.to_vec(), q).unwrap();
    }
    Holding::of(&Resolved {
        tx_hash: [first; 32],
        index: 0,
        output: output
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    })
    .unwrap()
}

#[test]
fn a_token_deposit_takes_q_a_box_and_keeps_the_rest_apart() {
    let pool = lj_pool();
    let sk = Scalar::from(5u64);
    let owner = Register::create(sk).unwrap();
    let owners: Vec<Register> = (0..3)
        .map(|_| owner.clone().rerandomize().unwrap())
        .collect();
    // Exactly three boxes' worth of the token, and ADA alone besides.
    let inputs = vec![
        token_holding(&pool, 0x10, 3_000_000, 3, None),
        Holding::from(&coin(true, 0x11, 20_000_000)),
    ];
    let deposit =
        lovejoin::deposit_from(&params(), &pool, &inputs, &owners, &session(true), 1).unwrap();
    assert_eq!(deposit.boxes.len(), 3);
    assert!(deposit.token_change.is_empty());
    for b in &deposit.boxes {
        assert!(PoolBox::from_resolved(b.utxo.clone(), &pool).is_some());
        assert!(b.is_owned(&sk));
    }
    assert_eq!(
        deposit.change.lovelace,
        23_000_000 - 3 * pool.denom - deposit.fee
    );
    // More of the token and another token: back apart, with their least ADA.
    let inputs = vec![
        token_holding(&pool, 0x10, 3_000_000, 5, Some(([0x77; 28], b"other", 9))),
        Holding::from(&coin(true, 0x11, 20_000_000)),
    ];
    let deposit =
        lovejoin::deposit_from(&params(), &pool, &inputs, &owners, &session(true), 1).unwrap();
    assert_eq!(deposit.token_change.len(), 1);
    let kept = &deposit.token_change[0];
    let token = pool.token.clone().unwrap();
    assert_eq!(
        kept.tokens
            .quantity_of(hex::encode(token.policy), hex::encode(&token.name))
            .unwrap(),
        Some(2 * token.quantity)
    );
    assert_eq!(
        kept.tokens
            .quantity_of(hex::encode([0x77; 28]), hex::encode(b"other"))
            .unwrap(),
        Some(9)
    );
    assert_eq!(
        deposit.change.lovelace,
        23_000_000 - 3 * pool.denom - kept.lovelace - deposit.fee
    );
    // The ADA change is last, and holds ADA alone.
    let tx = MultiEraTx::decode(&deposit.tx.tx_bytes.0).unwrap();
    assert_eq!(tx.outputs().len(), 5);
    assert!(tx.outputs()[4].value().assets().is_empty());
    // Too little of the token for three boxes.
    let inputs = vec![
        token_holding(&pool, 0x10, 3_000_000, 2, None),
        Holding::from(&coin(true, 0x11, 20_000_000)),
    ];
    assert!(lovejoin::deposit_from(&params(), &pool, &inputs, &owners, &session(true), 1).is_err());
}

#[test]
fn a_token_chain_deposits_mixes_and_comes_back() {
    let pool = lj_pool_by_reference();
    let sk = Scalar::from(987_654_321u64);
    let owner = Register::create(sk).unwrap();
    let owners = vec![owner.clone().rerandomize().unwrap()];
    let others: Vec<PoolBox> = (0..8).map(|i| made_up_box(&pool, None, 0x50 + i)).collect();
    let funding = lovejoin::Funding {
        coins: vec![coin(true, 0x11, 30_000_000)],
        collateral: Some(coin(true, 0xcc, 5_000_000)),
        address: session(true),
        deposit_signers: 1,
        mix_signers: 1,
    };
    let tokens = vec![token_holding(&pool, 0x10, 3_000_000, 1, None)];
    let chain = lovejoin::chain_from(
        &params(),
        &pool,
        &funding,
        &tokens,
        &owners,
        2,
        &others,
        &mut Rewards::none(),
    )
    .unwrap();
    // A deposit and four mixes: one box fanned out two waves deep.
    assert_eq!(chain.txs.len(), 5);
    assert_eq!(chain.leaves.len(), 1);
    let leaf = &chain.leaves[0];
    assert!(leaf.is_owned(&sk));
    let back = lovejoin::withdraw(
        &params(),
        &pool,
        std::slice::from_ref(leaf),
        &sk,
        owner.clone().rerandomize().unwrap(),
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(back.token.unwrap().1, pool.token.unwrap().quantity);
}

#[test]
fn the_mainnet_parameters_take_a_token_pool_too() {
    // A token pool on mainnet's parameters: the same scripts, a seed of its own.
    let derived = templates::derive(&[0x42; 32], 0).unwrap();
    let datum = ReferenceDatum {
        mix_box_hash: derived.mix_box.hash,
        mix_logic_hash: derived.mix_logic.hash,
        fee_hash: derived.fee_contract.hash,
        ..lj_datum()
    };
    let address: Address = ShelleyAddress::new(
        Network::Mainnet,
        ShelleyPaymentPart::Script(Hash::new(templates::REFERENCE_HOLDER_HASH)),
        ShelleyDelegationPart::Null,
    )
    .into();
    let reference = Resolved {
        tx_hash: [0x45; 32],
        index: 0,
        output: Output::new(address, 2_000_000)
            .add_asset(Hash::new(derived.policy()), b"lovejoin".to_vec(), 1)
            .unwrap()
            .set_inline_datum(datum.encode())
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    };
    let pool = lovejoin::verify_pool(false, &reference, ([0x42; 32], 0), &[]).unwrap();
    let boxes: Vec<PoolBox> = (0..3)
        .map(|i| made_up_box(&pool, None, 0x20 + 0x10 * i))
        .collect();
    lovejoin::mix(
        &mainnet_params(),
        &pool,
        &boxes,
        &payer(false, 50_000_000),
        &mut Rewards::none(),
    )
    .unwrap();
}

/// What a transaction reads: its reference inputs, as `(transaction, index)`.
fn reads(tx_cbor: &[u8]) -> Vec<([u8; 32], u64)> {
    MultiEraTx::decode(tx_cbor)
        .unwrap()
        .reference_inputs()
        .iter()
        .map(|i| (**i.hash(), i.index()))
        .collect()
}

/// An ADA pool of `lovelace` a box on the generalized scripts, as a list
/// might name one: a reference UTxO at the holder that `seed`'s derivation
/// verifies, though no launch ever spent `seed`. Its scripts are carried.
fn ada_pool(lovelace: u64, seed: ([u8; 32], u64)) -> Protocol {
    let derived = templates::derive(&seed.0, seed.1).unwrap();
    let datum = ReferenceDatum {
        box_value: BoxValue::ada(lovelace),
        max_fee: lovelace * 3 / 4,
        mix_box_hash: derived.mix_box.hash,
        mix_logic_hash: derived.mix_logic.hash,
        fee_hash: derived.fee_contract.hash,
    };
    let reference = Resolved {
        tx_hash: [seed.0[0] ^ 0xff; 32],
        index: 0,
        output: Output::new(lovejoin::holder_address(true), 2_000_000)
            .add_asset(Hash::new(derived.policy()), b"lovejoin".to_vec(), 1)
            .unwrap()
            .set_inline_datum(datum.encode())
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    };
    lovejoin::verify_pool(true, &reference, seed, &[]).unwrap()
}

#[test]
fn a_token_pools_deposit_reads_its_reference_utxo() {
    // 1.6.0's release review, 317-wallet#0: a pool is verified offline, from
    // its seed, so one a list names may never have been launched (or its
    // launch was rolled back), and nothing validates a deposit. Paid into such
    // a pool, a Bootstrap or a session's collateral was locked for good: every
    // mix and withdraw reads the pool's reference UTxO, which isn't on chain.
    // A token pool's deposit now reads it too, so the ledger refuses the
    // deposit instead. The wallet's evaluator, which resolves every input and
    // reference input as the ledger does, stands in for the ledger here.
    let params = params();
    let owner = Register::create(Scalar::from(5u64)).unwrap();
    let owners: Vec<Register> = (0..3)
        .map(|_| owner.clone().rerandomize().unwrap())
        .collect();
    let at = |r: &Resolved| (r.tx_hash, r.index);
    for pool in [lj_pool(), lj_pool_by_reference()] {
        let reference = pool.references[0].clone();
        // It holds no script (`candidate` refuses one), so reading it costs its bytes alone.
        let TransactionOutput::PostAlonzo(output) = minicbor::decode(&reference.output).unwrap()
        else {
            panic!("a reference UTxO in Conway's form")
        };
        assert!(output.script_ref.is_none());
        let inputs = vec![
            token_holding(&pool, 0x10, 3_000_000, 3, None),
            Holding::from(&coin(true, 0x11, 20_000_000)),
        ];
        let deposit =
            lovejoin::deposit_from(&params, &pool, &inputs, &owners, &session(true), 1).unwrap();
        let tx = &deposit.tx.tx_bytes.0;
        // That UTxO alone: never the scripts' (read by reference in the second
        // pool), whose reference-script fee the deposit would owe.
        assert_eq!(reads(tx), vec![at(&reference)]);
        let signed = deposit
            .tx
            .clone()
            .sign(build::fake_signer())
            .unwrap()
            .tx_bytes
            .0
            .len() as u64;
        let bytes = build::linear_fee(&params, signed);
        assert!(
            deposit.fee >= bytes && deposit.fee - bytes < 1_000,
            "a fee of {} for {bytes} in bytes",
            deposit.fee
        );
        // A ledger without the pool's reference UTxO refuses the deposit; one with it takes it.
        let spent: Vec<Resolved> = inputs.iter().map(|h| h.utxo.clone()).collect();
        let refused = eval::evaluate(tx, &spent, &params.cost_model_v3, true).unwrap_err();
        assert!(
            refused
                .to_string()
                .contains(&hex::encode(reference.tx_hash)),
            "{refused}"
        );
        let known = [spent, vec![reference]].concat();
        eval::evaluate(tx, &known, &params.cost_model_v3, true).unwrap();
    }
    // A pool put together by hand, a script row first, would owe a
    // reference-script fee no deposit prices: refused before it's built.
    let mut scripts_first = lj_pool_by_reference();
    scripts_first.references.reverse();
    let inputs = vec![
        token_holding(&scripts_first, 0x10, 3_000_000, 3, None),
        Holding::from(&coin(true, 0x11, 20_000_000)),
    ];
    let refused =
        lovejoin::deposit_from(&params, &scripts_first, &inputs, &owners, &session(true), 1)
            .unwrap_err();
    assert!(
        refused.to_string().contains("carries a script"),
        "{refused}"
    );

    // Across pools (a return's tokens and ADA, chunk 34's §6): each token
    // pool's reference UTxO, once, in the legs' order; nothing for the classic
    // pool's boxes, nor for a pool no box goes into.
    let lj = lj_pool();
    let five = ada_pool(5_000_000, ([0x42; 32], 0));
    let classic = Protocol::of(true).unwrap();
    let inputs = vec![
        token_holding(&lj, 0x10, 3_000_000, 3, None),
        Holding::from(&coin(true, 0x11, 60_000_000)),
    ];
    let across = |legs: &[(&Protocol, &[Register])]| {
        lovejoin::deposit_across(&params, legs, &inputs, &session(true), 1).unwrap()
    };
    let deposit = across(&[
        (&lj, &owners),
        (&five, &owners[..1]),
        (&classic, &owners[..2]),
    ]);
    assert_eq!(
        reads(&deposit.tx.tx_bytes.0),
        vec![at(&lj.references[0]), at(&five.references[0])]
    );
    let deposit = across(&[(&lj, &owners[..1]), (&lj, &owners[1..])]);
    assert_eq!(reads(&deposit.tx.tx_bytes.0), vec![at(&lj.references[0])]);
    let coins = [coin(true, 0x11, 60_000_000)];
    let ada: Vec<Holding> = coins.iter().map(Holding::from).collect();
    let classic_alone =
        lovejoin::deposit(&params, &classic, &coins, &owners, &session(true), 1).unwrap();
    assert!(reads(&classic_alone.tx.tx_bytes.0).is_empty());
    let beside_none = lovejoin::deposit_across(
        &params,
        &[(&five, &[]), (&classic, &owners)],
        &ada,
        &session(true),
        1,
    )
    .unwrap();
    assert_eq!(beside_none.tx.tx_bytes.0, classic_alone.tx.tx_bytes.0);

    // A session's collateral, on its way into the 5 ₳ pool: its deposit reads
    // that pool's reference UTxO, as the mix after it does.
    let others: Vec<PoolBox> = (0..3).map(|i| made_up_box(&five, None, 0x30 + i)).collect();
    let tail = lovejoin::collateral_tail(
        &params,
        &five,
        &[coin(true, 0x22, 5_000_000), coin(true, 0x44, 3_000_000)],
        &owner.clone().rerandomize().unwrap(),
        &others,
        &session(true),
        1,
        &mut Rewards::none(),
    )
    .unwrap();
    assert_eq!(
        reads(&tail.deposit.tx.tx_bytes.0),
        vec![at(&five.references[0])]
    );
    assert!(reads(&tail.mix.tx.tx_bytes.0).contains(&at(&five.references[0])));
}

// ---------------------------------------------------------------------------
// The classic pool, unchanged
// ---------------------------------------------------------------------------

/// Classic deposits, byte for byte what 1.5.0's builder made for the same
/// registers and UTxOs (the fixture was built from `main` before token
/// pools). A mix is random, so `lovejoin_width_test.rs` checks it against an
/// independent builder instead, budget for budget. A withdraw is random too,
/// and has no such builder: `lovejoin_test.rs` runs it through the deployed
/// scripts, and checks its context against a withdraw recorded on chain.
#[test]
fn classic_deposits_are_byte_for_byte_one_point_fives() {
    let doc = json(include_str!("fixtures/lovejoin-classic-deposit-pins.json"));
    for pin in doc["pins"].as_array().unwrap() {
        let flag = pin["preprod"].as_bool().unwrap();
        let params = if flag { params() } else { mainnet_params() };
        let protocol = Protocol::of(flag).unwrap();
        let address = session(flag);
        let coin = |first: u8, lovelace: u64| Coin {
            utxo: Resolved {
                tx_hash: [first; 32],
                index: 1,
                output: Output::new(address.clone(), lovelace)
                    .build_babbage_raw()
                    .unwrap()
                    .encode_fragment()
                    .unwrap(),
            },
            lovelace,
        };
        let owners: Vec<Register> = (1..=3u64)
            .map(|i| Register::create(Scalar::from(1000 + i)).unwrap())
            .collect();
        let deposit = lovejoin::deposit(
            &params,
            &protocol,
            &[coin(0x10, 25_000_000), coin(0x20, 9_000_000)],
            &owners,
            &address,
            1,
        )
        .unwrap();
        assert_eq!(deposit.fee, pin["fee"].as_u64().unwrap());
        assert_eq!(
            hex::encode(&deposit.tx.tx_bytes.0),
            pin["tx"].as_str().unwrap()
        );
        assert!(deposit.token_change.is_empty());
    }
}

// ---------------------------------------------------------------------------
// Usable for a new mix
// ---------------------------------------------------------------------------

#[test]
fn the_classic_pool_is_usable() {
    for flag in [true, false] {
        let p = if flag { params() } else { mainnet_params() };
        let usable = lovejoin::usable(&p, &Protocol::of(flag).unwrap(), true).unwrap();
        assert!(usable.box_minimum < 1_500_000, "{usable:?}");
        assert!(usable.back > 9_000_000, "{usable:?}");
    }
}

/// Lovejoin's own preprod pool, 2 ₳ a box with its scripts carried inline:
/// a box still pays its own way back, LJTEST's name being short.
#[test]
fn lovejoins_two_ada_pool_brings_a_box_back() {
    let usable = lovejoin::usable(&params(), &lj_pool(), true).unwrap();
    println!("{usable:?}");
    assert_eq!(usable.back, 2_000_000 - usable.withdraw_fee);
    assert!(usable.box_minimum < 2_000_000);
}

#[test]
fn a_pool_isnt_usable_unregistered_too_small_or_unable_to_come_back() {
    let pool = lj_pool();
    assert_eq!(
        lovejoin::usable(&params(), &pool, false).unwrap_err(),
        lovejoin::Unusable::NotRegistered
    );
    let worst = BoxToken {
        policy: [0xab; 28],
        name: vec![0xcd; 32],
        quantity: u64::MAX,
    };
    // Under the ledger's minimum for a box.
    let tiny = Protocol {
        denom: 1_000_000,
        token: Some(worst.clone()),
        ..pool.clone()
    };
    assert!(matches!(
        lovejoin::usable(&params(), &tiny, true).unwrap_err(),
        lovejoin::Unusable::BelowMinimum { has: 1_000_000, .. }
    ));
    // A box that exists but can't pay its own way back.
    let poor = Protocol {
        denom: 1_800_000,
        token: Some(worst),
        ..pool
    };
    assert!(matches!(
        lovejoin::usable(&params(), &poor, true).unwrap_err(),
        lovejoin::Unusable::CantComeBack { .. }
    ));
}

/// How many boxes one deposit into a token pool holds at the worst a box's
/// token can be (a 32-byte name and a quantity in eight bytes): the worker's
/// MAX_TOKEN_DEPOSIT_BOXES leaves room for a few dozen more inputs, as the
/// classic pool's 96 does (106 fit with one input there).
#[test]
fn a_token_deposit_holds_the_worker_s_most_boxes() {
    const MAX_TOKEN_DEPOSIT_BOXES: usize = 64;
    let worst = BoxToken {
        policy: [0xab; 28],
        name: vec![0xcd; 32],
        quantity: u64::MAX / 128,
    };
    let pool = Protocol {
        denom: 9_000_000,
        token: Some(worst.clone()),
        ..lj_pool()
    };
    let sk = Scalar::from(5u64);
    let owner = Register::create(sk).unwrap();
    let fits = |boxes: usize, coins: usize| {
        let owners: Vec<Register> = (0..boxes)
            .map(|_| owner.clone().rerandomize().unwrap())
            .collect();
        let mut inputs = vec![token_holding(&pool, 0x10, 3_000_000, boxes as u64, None)];
        inputs
            .extend((0..coins).map(|i| Holding::from(&coin(true, 0x80 + i as u8, 1_000_000_000))));
        lovejoin::deposit_from(&params(), &pool, &inputs, &owners, &session(true), 1).is_ok()
    };
    let most = (1..=128).take_while(|n| fits(*n, 1)).last().unwrap();
    println!("{most} worst token boxes fit one deposit with two inputs");
    assert!(fits(MAX_TOKEN_DEPOSIT_BOXES, 30));
    assert!((MAX_TOKEN_DEPOSIT_BOXES + 6..128).contains(&most), "{most}");
}

/// Whether a box already in a pool comes back (the escape hatch's question,
/// chunk 34's 34d) is its way back alone: where `usable` stops at a new box's
/// minimum, `comes_back` says whether the withdraw pays.
#[test]
fn a_box_already_there_is_asked_only_about_its_way_back() {
    let worst = BoxToken {
        policy: [0xab; 28],
        name: vec![0xcd; 32],
        quantity: u64::MAX,
    };
    let pool = Protocol {
        denom: 3_000_000,
        token: Some(worst.clone()),
        ..lj_pool()
    };
    // Under today's price a box comes back.
    assert!(lovejoin::comes_back(&params(), &pool).is_ok());
    // At twice the price of a byte, usable stops at the box's minimum; comes_back says it can't come back.
    let dear = ProtocolParameters {
        coins_per_utxo_size: params().coins_per_utxo_size * 2,
        ..params()
    };
    assert!(matches!(
        lovejoin::usable(&dear, &pool, true).unwrap_err(),
        lovejoin::Unusable::BelowMinimum { .. }
    ));
    assert!(matches!(
        lovejoin::comes_back(&dear, &pool).unwrap_err(),
        lovejoin::Unusable::CantComeBack { .. }
    ));
    // Registration isn't its question: a box comes back through a registered credential, which it can't unregister.
    let poor = Protocol {
        denom: 1_800_000,
        token: Some(worst),
        ..lj_pool()
    };
    assert!(matches!(
        lovejoin::comes_back(&params(), &poor).unwrap_err(),
        lovejoin::Unusable::CantComeBack { .. }
    ));
}

/// A private Bootstrap's session as the worker funds it, and what it runs
/// (1.6.0's release review, 318-rust#0): one UTxO of [`lovejoin::funding_for`]'s
/// ADA at depth 0 and the way back's reserve, and the boxes' token, with no
/// collateral; its deposit, then its return, a sweep of the deposit's change
/// alone into the wallet contract, signed by the session's key. The deposit's
/// fee, and what the sweep pays back, when both build.
fn bootstraps(
    params: &ProtocolParameters,
    pool: &Protocol,
    flag: bool,
    boxes: usize,
) -> Option<(u64, u64)> {
    let reserve = lovejoin::bootstrap_back_reserve(params).unwrap();
    bootstraps_with(params, pool, flag, boxes, reserve)
}

/// [`bootstraps`] with the way back's reserve given, as a funding made before
/// it followed the parameters held it.
fn bootstraps_with(
    params: &ProtocolParameters,
    pool: &Protocol,
    flag: bool,
    boxes: usize,
    reserve: u64,
) -> Option<(u64, u64)> {
    bootstraps_from(params, pool, flag, boxes, reserve, 1)
}

/// [`bootstraps_with`] for a session its funding paid in `inputs` UTxOs, as a
/// funding in parts pays it, one a part: the last holds the token and what
/// doesn't divide, and the deposit spends them all.
fn bootstraps_from(
    params: &ProtocolParameters,
    pool: &Protocol,
    flag: bool,
    boxes: usize,
    reserve: u64,
    inputs: usize,
) -> Option<(u64, u64)> {
    let owner = Register::create(Scalar::from(7u64)).unwrap();
    let owners: Vec<Register> = (0..boxes)
        .map(|_| owner.clone().rerandomize().unwrap())
        .collect();
    let lovelace = lovejoin::funding_for(boxes, 0, pool.denom).unwrap() + reserve;
    let share = lovelace / inputs as u64;
    let mut held: Vec<Holding> = (1..inputs)
        .map(|i| Holding::from(&coin(flag, 0x80 + i as u8, share)))
        .collect();
    let last = lovelace - share * (inputs as u64 - 1);
    held.push(match &pool.token {
        None => Holding::from(&coin(flag, 0x10, last)),
        Some(_) => token_holding(pool, 0x10, last, boxes as u64, None),
    });
    let deposit = lovejoin::deposit_from(params, pool, &held, &owners, &session(flag), 1).ok()?;
    // The funding holds exactly the boxes' token: nothing comes back beside the ADA.
    assert!(deposit.token_change.is_empty());
    let change = UtxoResponse {
        tx_hash: hex::encode(deposit.change.utxo.tx_hash),
        tx_index: deposit.change.utxo.index,
        address: session(flag).to_bech32().unwrap(),
        value: deposit.change.lovelace.to_string(),
        ..Default::default()
    };
    let config = get_config(VARIANT, flag).unwrap();
    let wallet = wallet_contract(flag, config.contract.wallet_contract_hash);
    let (_, fee) =
        build::external_sweep(params, &[change], &owner, &wallet, Hash::new([0x51; 28])).ok()?;
    Some((deposit.fee, deposit.change.lovelace - fee))
}

/// A Bootstrap paid from the private balance (chunk 34's 34d review, 3; 1.6.0's
/// release review, 318-rust#0): its session's one UTxO pays the deposit's fee,
/// which grows with the boxes, from its 1.5 ₳ reserve, and its way back, a
/// sweep with no collateral whose Seedelf output must hold its least, from
/// what that leaves and the way back's reserve. `bootstrap_most` builds both:
/// one deposit's most goes, in the classic pool and a token pool, on both
/// networks, and at a dearer byte too, since the way back's reserve follows the
/// parameters (1.7.0), where a fixed 1.5 ₳ let the sweep hold it to fewer.
#[test]
fn a_private_bootstrap_is_held_to_what_its_funding_pays_its_deposit_and_way_back_for() {
    let classic = Protocol::of(true).unwrap();
    let most = lovejoin::bootstrap_most(&params(), &classic, true, 96).unwrap();
    println!("a private Bootstrap of the classic pool: at most {most}");
    for boxes in [1, most] {
        let (fee, back) = bootstraps(&params(), &classic, true, boxes).expect("built");
        println!("  {boxes} boxes: deposit fee {fee}, {back} back");
    }
    assert_eq!(most, 96);
    // Capped by what's asked, too.
    assert_eq!(
        lovejoin::bootstrap_most(&params(), &classic, true, 12).unwrap(),
        12
    );
    assert_eq!(
        lovejoin::bootstrap_most(&params(), &classic, true, 0).unwrap(),
        0
    );
    // Mainnet's parameters and addresses alike.
    let mainnet = Protocol::of(false).unwrap();
    let mainnet_most = lovejoin::bootstrap_most(&mainnet_params(), &mainnet, false, 96).unwrap();
    assert_eq!(mainnet_most, 96);
    assert!(bootstraps(&mainnet_params(), &mainnet, false, 1).is_some());
    assert!(bootstraps(&mainnet_params(), &mainnet, false, mainnet_most).is_some());

    let lj = lj_pool();
    let lj_most = lovejoin::bootstrap_most(&params(), &lj, true, 64).unwrap();
    println!("a private Bootstrap of LJTEST's pool: at most {lj_most}");
    for boxes in [1, lj_most] {
        let (fee, back) = bootstraps(&params(), &lj, true, boxes).expect("built");
        println!("  {boxes} boxes: deposit fee {fee}, {back} back");
    }
    assert_eq!(lj_most, 64);

    // The worst a token can be: one token deposit's most still, its way back paid.
    let worst = Protocol {
        denom: 9_000_000,
        token: Some(BoxToken {
            policy: [0xab; 28],
            name: vec![0xcd; 32],
            quantity: u64::MAX / 128,
        }),
        ..lj_pool()
    };
    let worst_most = lovejoin::bootstrap_most(&params(), &worst, true, 64).unwrap();
    println!("a private Bootstrap of the worst token's pool: at most {worst_most}");
    let (fee, back) = bootstraps(&params(), &worst, true, worst_most).expect("built");
    println!("  {worst_most} boxes: deposit fee {fee}, {back} back");
    assert_eq!(worst_most, 64);

    // Today's parameters ask for no more than the fixed reserve did: 1.5 ₳, so nothing changes there.
    assert_eq!(
        lovejoin::bootstrap_back_reserve(&params()).unwrap(),
        lovejoin::BOOTSTRAP_BACK_RESERVE
    );
    assert_eq!(
        lovejoin::bootstrap_back_reserve(&mainnet_params()).unwrap(),
        lovejoin::BOOTSTRAP_BACK_RESERVE
    );

    // At half as dear again a byte, the way back's Seedelf output needs more than a large deposit leaves with 1.5 ₳
    // beside it: a fixed reserve let the sweep hold a Bootstrap to fewer (68 classic boxes, 51 in a token pool). Priced
    // from the parameters, the reserve grows with them, and one deposit's most still goes, its way back paid (1.6.0's
    // release review, bootstrap's call 1; 1.7.0).
    let dear = ProtocolParameters {
        coins_per_utxo_size: params().coins_per_utxo_size * 3 / 2,
        ..params()
    };
    let reserve = lovejoin::bootstrap_back_reserve(&dear).unwrap();
    println!("at a dearer byte: the way back's reserve is {reserve}");
    assert!(reserve > lovejoin::BOOTSTRAP_BACK_RESERVE, "{reserve}");
    assert_eq!(reserve % 100_000, 0, "a tenth of an ADA");
    assert!(
        bootstraps_with(&dear, &classic, true, 96, lovejoin::BOOTSTRAP_BACK_RESERVE).is_none(),
        "a fixed 1.5 ₳ can't pay the way back of one deposit's most there"
    );
    assert_eq!(
        lovejoin::bootstrap_most(&dear, &classic, true, 96).unwrap(),
        96
    );
    assert!(bootstraps(&dear, &classic, true, 96).is_some());
    // LJTEST's 2 ₳ boxes are under the ledger's least there, so its pool takes no new box: a token pool whose boxes
    // hold 4.5 ₳ stands in (1.7.0's release review, pr333#4).
    assert!(matches!(
        lovejoin::usable(&dear, &lj, true).unwrap_err(),
        lovejoin::Unusable::BelowMinimum { .. }
    ));
    let held = Protocol {
        denom: 4_500_000,
        ..lj_pool()
    };
    assert!(lovejoin::usable(&dear, &held, true).is_ok());
    assert!(
        bootstraps_with(&dear, &held, true, 64, lovejoin::BOOTSTRAP_BACK_RESERVE).is_none(),
        "a fixed 1.5 ₳ can't pay the way back of a token deposit's most there"
    );
    assert_eq!(
        lovejoin::bootstrap_most(&dear, &held, true, 64).unwrap(),
        64
    );
    assert!(bootstraps(&dear, &held, true, 64).is_some());

    // The fees too: the sweep's and the largest deposit's follow the network's (1.7.0's release review, x-mut-rs#1).
    // A fee half as dear again a byte beside it asks 2.2 ₳, where the dearer byte's 1.8 ₳ holds the classic pool to
    // fewer.
    let dearer = ProtocolParameters {
        min_fee_a: params().min_fee_a * 3 / 2,
        ..dear.clone()
    };
    assert_eq!(
        lovejoin::bootstrap_back_reserve(&dearer).unwrap(),
        2_200_000
    );
    assert!(bootstraps_with(&dearer, &classic, true, 96, reserve).is_none());
    assert_eq!(
        lovejoin::bootstrap_most(&dearer, &classic, true, 96).unwrap(),
        96
    );
    assert!(bootstraps(&dearer, &classic, true, 96).is_some());
}

/// Where a private Bootstrap's cap binds below what's asked (1.7.0's release
/// review, x-mut-rs#0): `bootstrap_most` searches for the most whose deposit
/// and way back build, so asked past one deposit's size it stops at what a
/// transaction holds, and at a fee past the wallet's limit (`build::MAX_FEE`)
/// at what that pays. One more doesn't build.
#[test]
fn the_most_a_private_bootstrap_puts_in_is_the_most_that_builds() {
    let classic = Protocol::of(true).unwrap();
    let sized = lovejoin::bootstrap_most(&params(), &classic, true, 200).unwrap();
    println!("asked 200: at most {sized}");
    assert!((96..200).contains(&sized), "{sized}");
    assert!(bootstraps(&params(), &classic, true, sized).is_some());
    assert!(bootstraps(&params(), &classic, true, sized + 1).is_none());

    let fees = ProtocolParameters {
        min_fee_a: 1_000,
        min_fee_b: 2_000_000,
        ..params()
    };
    let paid = lovejoin::bootstrap_most(&fees, &classic, true, 96).unwrap();
    println!("at a dearer fee: at most {paid}");
    assert!((1..96).contains(&paid), "{paid}");
    assert!(bootstraps(&fees, &classic, true, paid).is_some());
    assert!(bootstraps(&fees, &classic, true, paid + 1).is_none());
}

/// A private Bootstrap funded in parts: each part pays its session one UTxO,
/// and the deposit spends them all, each a few dozen bytes and their fee more.
/// The cap counts them (`bootstrap_most_from`): it's the most that builds from
/// that many inputs, never more than from one, and where a deposit's size binds
/// it, fewer. 1.6.0's review found a funding in parts whose deposit, near the
/// cap of one input, couldn't pay; held to the cap of its own inputs it does.
#[test]
fn a_private_bootstrap_funded_in_parts_is_held_to_what_its_inputs_leave_room_for() {
    let classic = Protocol::of(true).unwrap();
    let reserve = lovejoin::bootstrap_back_reserve(&params()).unwrap();
    // One input is `bootstrap_most`'s.
    let one = lovejoin::bootstrap_most_from(&params(), &classic, true, 200, 1).unwrap();
    assert_eq!(
        one,
        lovejoin::bootstrap_most(&params(), &classic, true, 200).unwrap()
    );
    // Asked past one deposit's size, 25 parts' inputs leave room for fewer boxes, and that many build from them.
    let parts = lovejoin::bootstrap_most_from(&params(), &classic, true, 200, 25).unwrap();
    println!("asked 200: at most {one} from one UTxO, {parts} from 25");
    assert!((1..one).contains(&parts), "{parts} of {one}");
    // The figures architecture.md quotes (*Bootstrapping a pool*), at this file's parameters.
    assert_eq!((one, parts), (107, 101));
    assert!(bootstraps_from(&params(), &classic, true, parts, reserve, 25).is_some());
    assert!(bootstraps_from(&params(), &classic, true, parts + 1, reserve, 25).is_none());
    // The cap of one input, funded in 25 parts, doesn't build: the deposit 1.6.0's review saw fail.
    assert!(bootstraps_from(&params(), &classic, true, one, reserve, 25).is_none());
    // At what the wallet asks (one deposit's most), today's parameters leave room for every part.
    assert_eq!(
        lovejoin::bootstrap_most_from(&params(), &classic, true, 96, 25).unwrap(),
        96
    );
    let lj = lj_pool();
    let lj_parts = lovejoin::bootstrap_most_from(&params(), &lj, true, 64, 25).unwrap();
    assert_eq!(lj_parts, 64);
    assert!(bootstraps_from(&params(), &lj, true, lj_parts, reserve, 25).is_some());
    // More inputs never leave room for more boxes.
    let mut last = one;
    for inputs in [2, 5, 13, 25, 60] {
        let most = lovejoin::bootstrap_most_from(&params(), &classic, true, 200, inputs).unwrap();
        assert!(most <= last, "{inputs} inputs: {most}, after {last}");
        last = most;
    }
    // None asked is refused; more than a transaction's bytes hold has no room at all.
    assert!(lovejoin::bootstrap_most_from(&params(), &classic, true, 96, 0).is_err());
    assert_eq!(
        lovejoin::bootstrap_most_from(&params(), &classic, true, 96, 10_000).unwrap(),
        0
    );
}

/// A reference UTxO at the holder holding `quantity` of the token `name`
/// under the pool's policy and ADA alone, `datum` inline.
fn holding(name: &[u8], quantity: u64, datum: &[u8]) -> Resolved {
    let address: Address = ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Script(Hash::new(templates::REFERENCE_HOLDER_HASH)),
        ShelleyDelegationPart::Null,
    )
    .into();
    let output = Output::new(address, 2_000_000)
        .add_asset(Hash::new(LJ_POLICY), name.to_vec(), quantity)
        .unwrap()
        .set_inline_datum(datum.to_vec());
    Resolved {
        tx_hash: [0x45; 32],
        index: 0,
        output: output
            .build_babbage_raw()
            .unwrap()
            .encode_fragment()
            .unwrap(),
    }
}

/// Chunk 51, t1d#5: a pool's reference holds one token of its policy, named
/// lovejoin, as one_shot_mint mints it: two of them, or one under another
/// name, is no pool's reference.
#[test]
fn a_reference_holding_other_than_one_lovejoin_nft_is_no_pool() {
    let datum = lj_datum().encode();
    assert!(lovejoin::verify_pool(true, &holding(b"lovejoin", 1, &datum), LJ_SEED, &[]).is_ok());
    for (name, quantity) in [(&b"lovejoin"[..], 2u64), (&b"junk"[..], 1)] {
        let found = lovejoin::verify_pool(true, &holding(name, quantity, &datum), LJ_SEED, &[]);
        assert_eq!(
            found.err(),
            Some(Rejected::NotOneNft),
            "{quantity} of {}",
            String::from_utf8_lossy(name)
        );
    }
}

/// Chunk 51, t1d#6: a v2 pool whose datum names another mix_logic (L) isn't
/// one the wallet trusts. derive_for falls back to v2's scripts for an L it
/// doesn't know, whose M then matches, so only the L check refuses it.
#[test]
fn a_v2_datum_naming_another_mix_logic_is_wrong_scripts() {
    let derived = templates::derive_in(templates::Set::V2, &LJ_SEED.0, LJ_SEED.1).unwrap();
    let genuine = ReferenceDatum {
        mix_box_hash: derived.mix_box.hash,
        mix_logic_hash: derived.mix_logic.hash,
        fee_hash: derived.fee_contract.hash,
        ..lj_datum()
    };
    let holder = templates::REFERENCE_HOLDER_HASH;
    let verify = |d: &ReferenceDatum| {
        let reference = candidate_output(derived.policy(), &d.encode(), None, false, None, holder);
        lovejoin::verify_pool(true, &reference, LJ_SEED, &[])
    };
    assert_eq!(verify(&genuine).unwrap().version, Version::V2);
    let wrong = ReferenceDatum {
        mix_logic_hash: [1; 28],
        ..genuine
    };
    assert_eq!(verify(&wrong).err(), Some(Rejected::WrongScripts));
}

/// Chunk 51, t1d#7: a launch the wallet would sign publishes its two scripts
/// at the holder. Lovejoin's own preprod launch, whose scripts sit at a key
/// address, is a genuine pool but not a launch of the wallet's.
#[test]
fn a_launch_whose_scripts_arent_at_the_holder_isnt_the_wallets() {
    let doc = json(include_str!("fixtures/lovejoin-token-preprod.json"));
    let mint = hex::decode(doc["txs"][0]["cbor"].as_str().unwrap()).unwrap();
    let why = lovejoin::launched_pool(true, &mint, LJ_SEED).map(|pool| pool.id);
    assert!(
        matches!(&why, Err(e) if e.to_string().contains("doesn't publish its scripts at the holder")),
        "{why:?}"
    );
}
