//! Lovejoin through the web wallet's WebAssembly layer (`seedelf_wasm::lovejoin`):
//! a session's chain, signed by its key and measured against the deployed
//! preprod scripts, and the later withdraw of its boxes. Mainnet's are in
//! `lovejoin_mainnet_test.rs`.

use blstrs::Scalar;
use pallas_addresses::Address;
use pallas_codec::minicbor;
use pallas_crypto::key::ed25519::SecretKey;
use pallas_primitives::conway::{ScriptRef, TransactionOutput};
use pallas_traverse::MultiEraTx;
use rand_core::OsRng;
use seedelf_core::eval::{self, Resolved};
use seedelf_core::lovejoin::{
    BoxValue, PoolBox, Protocol, ReferenceDatum, holder_address, mix_datum, templates,
};
use seedelf_crypto::cardano::{CardanoAccount, ONE_TIME_ACCOUNT, Role};
use seedelf_crypto::register::Register;
use seedelf_koios::koios::UtxoResponse;
use seedelf_wasm::api;
use seedelf_wasm::lovejoin::{
    self, AccountChainRequest, BootstrapMostRequest, ChainRequest, FinishRequest, FundingRequest,
    OutRef, OwnedRequest, PlanRequest, PoolRef, WithdrawRequest,
};
use serde_json::{Value, json};

mod deep;

const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const MIN_POLICY: &str = "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed72";

fn accounts() -> CardanoAccount {
    CardanoAccount::from_phrase(PHRASE, ONE_TIME_ACCOUNT).unwrap()
}

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../seedelf-core/tests/fixtures/eval-preprod.json"
    ))
    .unwrap()
}

/// Preprod's parameters at epoch 315, with its 350-entry V3 cost model.
fn params() -> Value {
    let cases = fixture()["cases"].as_array().unwrap().clone();
    let seedelf = cases
        .iter()
        .find(|c| c["name"].as_str().unwrap().starts_with("seedelf"))
        .unwrap();
    json!({
        "min_fee_a": 44, "min_fee_b": 155381, "coins_per_utxo_size": "4310",
        "key_deposit": "2000000", "price_mem": 0.0577, "price_step": 0.0000721,
        "min_fee_ref_script_cost_per_byte": 15,
        "cost_models": { "PlutusV3": seedelf["cost_model_v3"] },
    })
}

fn session() -> String {
    api::one_time_address(&accounts(), true, 0)
        .unwrap()
        .to_bech32()
        .unwrap()
}

fn row(
    tx: u8,
    index: u64,
    address: &str,
    lovelace: u64,
    tokens: &[(&str, &str, u64)],
) -> UtxoResponse {
    let assets: Vec<Value> = tokens
        .iter()
        .map(|(p, n, q)| json!({ "policy_id": p, "asset_name": n, "quantity": q.to_string(), "decimals": 0, "fingerprint": "" }))
        .collect();
    serde_json::from_value(json!({
        "tx_hash": hex::encode([tx; 32]), "tx_index": index, "address": address,
        "value": lovelace.to_string(), "stake_address": null, "payment_cred": "",
        "epoch_no": 0, "block_height": 0, "block_time": 0, "datum_hash": null,
        "inline_datum": null, "reference_script": null, "asset_list": assets, "is_spent": false,
    }))
    .unwrap()
}

/// A box as Koios lists it at `mix_box`.
fn box_row(b: &PoolBox, protocol: &Protocol) -> UtxoResponse {
    serde_json::from_value(json!({
        "tx_hash": hex::encode(b.utxo.tx_hash), "tx_index": b.utxo.index,
        "address": protocol.mix_box_address().to_bech32().unwrap(),
        "value": protocol.denom.to_string(), "stake_address": null,
        "payment_cred": hex::encode(protocol.mix_box_hash),
        "epoch_no": 0, "block_height": 0, "block_time": 0, "datum_hash": null,
        "inline_datum": { "bytes": hex::encode(mix_datum(&b.a, &b.b)), "value": {} },
        "reference_script": null, "asset_list": [], "is_spent": false,
    }))
    .unwrap()
}

/// Every box the recorded Lovejoin transactions spent, as pool rows.
fn pool(protocol: &Protocol) -> Vec<UtxoResponse> {
    let mut seen: Vec<PoolBox> = Vec::new();
    for case in fixture()["cases"].as_array().unwrap() {
        for u in case["utxos"].as_array().unwrap() {
            let r = Resolved {
                tx_hash: hex::decode(u["tx_hash"].as_str().unwrap())
                    .unwrap()
                    .try_into()
                    .unwrap(),
                index: u["index"].as_u64().unwrap(),
                output: hex::decode(u["output"].as_str().unwrap()).unwrap(),
            };
            if let Some(b) = PoolBox::from_resolved(r, protocol)
                && !seen.iter().any(|s| s.utxo == b.utxo)
            {
                seen.push(b);
            }
        }
    }
    seen.iter().map(|b| box_row(b, protocol)).collect()
}

fn holdings() -> Vec<UtxoResponse> {
    let at = session();
    vec![
        row(1, 0, &at, 30_000_000, &[]),
        row(2, 1, &at, 5_000_000, &[]),
        row(3, 0, &at, 2_000_000, &[(MIN_POLICY, "4d494e", 500)]),
    ]
}

fn collateral() -> OutRef {
    OutRef {
        tx_hash: hex::encode([2u8; 32]),
        tx_index: 1,
    }
}

fn spends(tx: &MultiEraTx, hash: [u8; 32], index: u64) -> bool {
    tx.inputs()
        .iter()
        .any(|i| **i.hash() == hash && i.index() == index)
}

#[test]
fn a_session_plans_its_boxes_on_its_spare_ada() {
    let plan = |depth| {
        lovejoin::plan(
            &accounts(),
            PlanRequest {
                network: "preprod".into(),
                index: 0,
                utxos: holdings(),
                collateral: Some(collateral()),
                depth,
                again: false,
                collateral_reserve: false,
            },
        )
        .unwrap()
    };
    // 30 ₳ spare (the collateral and the token UTxO aside).
    let one = plan(1);
    assert_eq!(
        (one.boxes, one.mixes, one.spare.as_str()),
        (2, 2, "30000000")
    );
    let two = plan(2);
    assert_eq!((two.boxes, two.mixes), (2, 8));
}

#[test]
fn a_sessions_chain_is_signed_in_order_and_spends_its_collateral_last() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(1234u64);
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: holdings(),
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: None,
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "mix", "mix", "back"]);
    assert_eq!(result.boxes, 2);
    assert_eq!(result.leaves.len(), 2);

    let key = accounts().key_hash(Role::Receive, 0).unwrap();
    let txs: Vec<Vec<u8>> = result
        .txs
        .iter()
        .map(|t| hex::decode(&t.tx_cbor).unwrap())
        .collect();
    for (i, bytes) in txs.iter().enumerate() {
        let tx = MultiEraTx::decode(bytes).unwrap();
        assert_eq!(hex::encode(tx.hash()), result.txs[i].tx_hash);
        // Signed by the session's key, once.
        let witnesses = tx.vkey_witnesses();
        assert_eq!(witnesses.len(), 1, "{}", result.txs[i].kind);
        let signer = pallas_crypto::hash::Hasher::<224>::hash(&witnesses[0].vkey);
        assert_eq!(signer, key);
        // The collateral is spent only by the return.
        assert_eq!(spends(&tx, [2; 32], 1), result.txs[i].kind == "back");
        // Each transaction after the deposit spends the one before's change.
        if i > 0 {
            let before = MultiEraTx::decode(&txs[i - 1]).unwrap();
            assert!(tx.inputs().iter().any(|inp| *inp.hash() == before.hash()));
        }
    }
    // The return takes the token UTxO too, and everything lands in Seedelf.
    let back = MultiEraTx::decode(txs.last().unwrap()).unwrap();
    assert!(spends(&back, [3; 32], 0));
    for output in back.outputs() {
        let address = Address::from_bytes(&output.address().unwrap().to_vec()).unwrap();
        assert!(address.has_script(), "into the wallet contract");
    }
}

/// The change a session's funding made: a Seedelf UTxO under a fresh copy
/// of `sk`'s register.
fn funding_change(sk: Scalar) -> UtxoResponse {
    let config = seedelf_core::constants::get_config(1, true).unwrap();
    let wallet = seedelf_core::address::wallet_contract(true, config.contract.wallet_contract_hash);
    let register = Register::create(sk).unwrap().rerandomize().unwrap();
    let mut change = row(9, 2, &wallet.to_bech32().unwrap(), 12_000_000, &[]);
    change.inline_datum = serde_json::from_value(json!({
        "bytes": hex::encode(register.to_vec().unwrap()),
        "value": { "constructor": 0, "fields": [
            { "bytes": register.generator }, { "bytes": register.public_value },
        ]},
    }))
    .unwrap();
    change
}

#[test]
fn a_chains_return_merges_into_the_funding_change() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4321u64);
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: holdings(),
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(1),
            merge: vec![funding_change(sk)],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert_eq!(result.merged, 1);
    let back = result.txs.last().unwrap();
    assert_eq!(back.kind, "back");
    let bytes = hex::decode(&back.tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&bytes).unwrap();
    // The funding's change, the chain's last change, the collateral (also
    // the collateral) and the token UTxO.
    assert!(spends(&tx, [9; 32], 2));
    assert!(spends(&tx, [2; 32], 1));
    assert!(spends(&tx, [3; 32], 0));
    assert_eq!(tx.inputs().len(), 4);
    let collaterals: Vec<_> = tx
        .collateral()
        .iter()
        .map(|i| (**i.hash(), i.index()))
        .collect();
    assert_eq!(collaterals, vec![([2; 32], 1)]);
    // One Seedelf spend, its proof bound to a one-time key, which signs with the session's.
    assert_eq!(tx.redeemers().len(), 1);
    let signers: Vec<_> = tx
        .vkey_witnesses()
        .iter()
        .map(|w| pallas_crypto::hash::Hasher::<224>::hash(&w.vkey))
        .collect();
    let session_key = accounts().key_hash(Role::Receive, 0).unwrap();
    assert_eq!(signers.len(), 2);
    assert!(signers.contains(&session_key));
    let required = seedelf_core::build::required_signers(&bytes).unwrap();
    assert_eq!(required.len(), 1);
    assert_ne!(required[0], session_key, "never the session's key");
    assert!(signers.contains(&required[0]));
    // What comes back at once is the account's ADA less the return's fee, with the token.
    let fee: u64 = back.fee.parse().unwrap();
    let into: u64 = tx.outputs().iter().map(|o| o.value().coin()).sum();
    assert_eq!(into, 12_000_000 + result.returned.parse::<u64>().unwrap());
    assert_eq!(result.tokens.len(), 1);
    assert!(fee > 0);
}

/// A Bootstrap's session (depth 0) is funded with no collateral (the owner,
/// 2026-10-23): its deposit runs no script, and its return is a sweep, never
/// merged, since a merge needs one to put up. Funded exactly as the worker funds
/// it, one UTxO of its boxes, the deposit's reserve and its way back's (1.6.0's
/// release review, 318-rust#0), its whole chain builds, at one box and at the
/// most the private balance may put in. A chain that mixes still can't go
/// without one.
#[test]
fn a_bootstrap_with_no_collateral_deposits_and_sweeps_back() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4321u64);
    let at = session();
    let most = lovejoin::bootstrap_most_in(
        BootstrapMostRequest {
            network: "preprod".into(),
            params: params(),
            most: 96,
            inputs: None,
        },
        None,
    )
    .unwrap();
    let config = seedelf_core::constants::get_config(1, true).unwrap();
    let least = seedelf_core::build::minimum_seedelf_payment(
        &seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap(),
        &seedelf_core::assets::Assets::new(),
    )
    .unwrap();
    // The way back's reserve, priced from the parameters as the worker's lovejoinBootstrapReserve is (1.7.0's release
    // review, x-mut-rs#4).
    let back_reserve = seedelf_core::lovejoin::bootstrap_back_reserve(
        &seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap(),
    )
    .unwrap();
    for boxes in [1, most] {
        let funding = lovejoin::funding(FundingRequest {
            network: "preprod".into(),
            boxes,
            depth: 0,
            again: false,
        })
        .unwrap();
        let lovelace = funding.lovelace.parse::<u64>().unwrap() + back_reserve;
        let funded = vec![row(1, 0, &at, lovelace, &[])];
        let plan = lovejoin::plan(
            &accounts(),
            PlanRequest {
                network: "preprod".into(),
                index: 0,
                utxos: funded.clone(),
                collateral: None,
                depth: 0,
                again: false,
                collateral_reserve: false,
            },
        )
        .unwrap();
        // The way back's reserve never pays for a box more.
        assert_eq!(plan.boxes, boxes);
        let request = |depth| ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: funded.clone(),
            collateral: None,
            pool: pool(&protocol),
            depth,
            boxes: Some(boxes),
            merge: vec![funding_change(sk)],
            again: false,
            own: vec![hex::encode([1u8; 32])],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        };
        let result = lovejoin::chain(&accounts(), sk, request(0))
            .unwrap_or_else(|e| panic!("{boxes} boxes, funded {lovelace}: {e}"));
        let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
        assert_eq!(kinds, vec!["deposit", "back"]);
        assert_eq!(result.boxes, boxes);
        assert_eq!(result.merged, 0, "swept: nothing to put up for a merge");
        let bytes: Vec<Vec<u8>> = result
            .txs
            .iter()
            .map(|t| hex::decode(&t.tx_cbor).unwrap())
            .collect();
        let txs: Vec<MultiEraTx> = bytes
            .iter()
            .map(|b| MultiEraTx::decode(b).unwrap())
            .collect();
        for (tx, out) in txs.iter().zip(&result.txs) {
            assert!(tx.collateral().is_empty(), "{} puts up nothing", out.kind);
            assert!(tx.redeemers().is_empty(), "{} runs no script", out.kind);
        }
        // Every box goes in, and the deposit's change stays at the session's own address.
        let boxed = txs[0]
            .outputs()
            .iter()
            .filter(|o| o.value().coin() == protocol.denom)
            .count();
        assert_eq!(boxed, boxes);
        let change: Vec<String> = txs[0]
            .outputs()
            .iter()
            .map(|o| Address::from_bytes(&o.address().unwrap().to_vec()).unwrap())
            .filter(|a| !a.has_script())
            .map(|a| a.to_bech32().unwrap())
            .collect();
        assert_eq!(change, vec![at.clone()]);
        // The return spends that change alone, leaves the funding's change where it is, and pays the wallet
        // contract all the rest: what the fees didn't use, at least a Seedelf output's least.
        assert!(spends(&txs[1], *txs[0].hash(), boxes as u64));
        assert!(!spends(&txs[1], [9; 32], 2));
        assert_eq!(txs[1].inputs().len(), 1);
        let wallet =
            seedelf_core::address::wallet_contract(true, config.contract.wallet_contract_hash);
        for output in txs[1].outputs() {
            let address = Address::from_bytes(&output.address().unwrap().to_vec()).unwrap();
            assert_eq!(address, wallet, "into the wallet contract");
        }
        let returned: u64 = result.returned.parse().unwrap();
        let fees: u64 = result.fees.parse().unwrap();
        assert_eq!(returned + fees + boxes as u64 * protocol.denom, lovelace);
        assert!(returned >= least, "{returned}");
        println!("{boxes} boxes, funded {lovelace}: fees {fees}, {returned} back");
        let refused = lovejoin::chain(&accounts(), sk, request(1)).unwrap_err();
        assert!(
            refused
                .to_string()
                .contains("needs the session's collateral"),
            "{refused}"
        );
    }
}

/// A Bootstrap whose funding went in parts: each part pays the session one
/// UTxO, and the deposit spends them all. At the most the cap says for that
/// many UTxOs (`inputs`), the deposit puts every box in and its way back
/// sweeps the change into the wallet contract, as a funding of one UTxO does.
/// The cap for more UTxOs is never above the cap for one.
#[test]
fn a_bootstrap_funded_in_parts_deposits_every_part_and_sweeps_back() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4_322u64);
    let at = session();
    let cap = |inputs: Option<usize>| {
        lovejoin::bootstrap_most_in(
            BootstrapMostRequest {
                network: "preprod".into(),
                params: params(),
                most: 96,
                inputs,
            },
            None,
        )
        .unwrap()
    };
    let one = cap(None);
    assert_eq!(cap(Some(1)), one);
    let back_reserve = seedelf_core::lovejoin::bootstrap_back_reserve(
        &seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap(),
    )
    .unwrap();
    for parts in [2usize, 25] {
        let boxes = cap(Some(parts));
        assert!(
            (1..=one).contains(&boxes),
            "{parts} parts: {boxes} of {one}"
        );
        let funding = lovejoin::funding(FundingRequest {
            network: "preprod".into(),
            boxes,
            depth: 0,
            again: false,
        })
        .unwrap();
        let lovelace = funding.lovelace.parse::<u64>().unwrap() + back_reserve;
        // Each part's output, its own transaction's: the last pays what doesn't divide.
        let share = lovelace / parts as u64;
        let funded: Vec<UtxoResponse> = (0..parts)
            .map(|i| {
                let paid = if i + 1 == parts {
                    lovelace - share * (parts as u64 - 1)
                } else {
                    share
                };
                row(0x40 + i as u8, 0, &at, paid, &[])
            })
            .collect();
        let request = ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: funded.clone(),
            collateral: None,
            pool: pool(&protocol),
            depth: 0,
            boxes: Some(boxes),
            merge: vec![funding_change(sk)],
            again: false,
            own: (0..parts)
                .map(|i| hex::encode([0x40 + i as u8; 32]))
                .collect(),
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        };
        let result = lovejoin::chain(&accounts(), sk, request)
            .unwrap_or_else(|e| panic!("{parts} parts, {boxes} boxes, funded {lovelace}: {e}"));
        let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
        assert_eq!(kinds, vec!["deposit", "back"]);
        assert_eq!(result.boxes, boxes);
        let bytes: Vec<Vec<u8>> = result
            .txs
            .iter()
            .map(|t| hex::decode(&t.tx_cbor).unwrap())
            .collect();
        let deposit = MultiEraTx::decode(&bytes[0]).unwrap();
        // Every part's UTxO goes into the deposit.
        assert_eq!(deposit.inputs().len(), parts);
        for i in 0..parts {
            assert!(spends(&deposit, [0x40 + i as u8; 32], 0), "part {i}");
        }
        let back = MultiEraTx::decode(&bytes[1]).unwrap();
        assert!(spends(&back, *deposit.hash(), boxes as u64));
        let returned: u64 = result.returned.parse().unwrap();
        let fees: u64 = result.fees.parse().unwrap();
        assert_eq!(returned + fees + boxes as u64 * protocol.denom, lovelace);
        println!("{parts} parts, {boxes} boxes (one UTxO: {one}): fees {fees}, {returned} back");
    }
}

/// A Bootstrap funded in 25 parts, asked 200 of the classic pool, past one
/// deposit's most so the deposit's size binds: the binding passes `inputs` on
/// (25 UTxOs leave room for fewer boxes than one), and the real chain from 25
/// parts builds at that cap, every box in and its change swept back, and not
/// one box past it. The test above asks 96, where 25 inputs fit as many boxes
/// as one, so it passed with `inputs` dropped on the way to core (1.11.3's
/// gate, money#4): here the cap's model is held to the chain the wallet
/// builds, where size binds.
#[test]
fn a_bootstrap_in_parts_is_held_by_the_binding_to_what_its_chain_builds() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4_323u64);
    let at = session();
    let parts = 25usize;
    let cap = |inputs: Option<usize>| {
        lovejoin::bootstrap_most_in(
            BootstrapMostRequest {
                network: "preprod".into(),
                params: params(),
                most: 200,
                inputs,
            },
            None,
        )
        .unwrap()
    };
    let one = cap(None);
    let most = cap(Some(parts));
    assert!((1..one).contains(&most), "{parts} parts: {most} of {one}");
    let back_reserve = seedelf_core::lovejoin::bootstrap_back_reserve(
        &seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap(),
    )
    .unwrap();
    let chain_of = |boxes: usize| {
        let funding = lovejoin::funding(FundingRequest {
            network: "preprod".into(),
            boxes,
            depth: 0,
            again: false,
        })
        .unwrap();
        let lovelace = funding.lovelace.parse::<u64>().unwrap() + back_reserve;
        let share = lovelace / parts as u64;
        let funded: Vec<UtxoResponse> = (0..parts)
            .map(|i| {
                let paid = if i + 1 == parts {
                    lovelace - share * (parts as u64 - 1)
                } else {
                    share
                };
                row(0x40 + i as u8, 0, &at, paid, &[])
            })
            .collect();
        let result = lovejoin::chain(
            &accounts(),
            sk,
            ChainRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos: funded,
                collateral: None,
                pool: pool(&protocol),
                depth: 0,
                boxes: Some(boxes),
                merge: vec![funding_change(sk)],
                again: false,
                own: (0..parts)
                    .map(|i| hex::encode([0x40 + i as u8; 32]))
                    .collect(),
                collateral_pool: None,
                collateral_boxes: vec![],
                collateral_reserve: false,
                rewards: Default::default(),
            },
        );
        (result, lovelace)
    };
    let (built, lovelace) = chain_of(most);
    let built = built.unwrap_or_else(|e| panic!("{most} boxes from {parts} parts: {e}"));
    let kinds: Vec<&str> = built.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "back"]);
    assert_eq!(built.boxes, most);
    let bytes = hex::decode(&built.txs[0].tx_cbor).unwrap();
    let deposit = MultiEraTx::decode(&bytes).unwrap();
    assert_eq!(deposit.inputs().len(), parts);
    let returned: u64 = built.returned.parse().unwrap();
    let fees: u64 = built.fees.parse().unwrap();
    assert_eq!(returned + fees + most as u64 * protocol.denom, lovelace);
    // One box past the cap from that many parts doesn't build: the cap is the chain's own bound there.
    assert!(
        chain_of(most + 1).0.is_err(),
        "{} boxes from {parts} parts built",
        most + 1
    );
}

/// Chunk 51, t1f#6: a chain's change goes to the collateral's address, else to
/// one the session's own transactions paid (its funding), never first to a
/// stranger's row: anyone can pay the session's key under a stake key of their
/// own, and the change would sit under that stake key until the return swept
/// it. A Bootstrap has no collateral to go by.
#[test]
fn a_bootstraps_change_goes_to_its_funding_never_a_strangers_stake() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(5_106u64);
    let at = session();
    let pallas_addresses::Address::Shelley(ours) = Address::from_bech32(&at).unwrap() else {
        unreachable!("the session's base address")
    };
    let staked_elsewhere =
        pallas_addresses::Address::Shelley(pallas_addresses::ShelleyAddress::new(
            ours.network(),
            ours.payment().clone(),
            pallas_addresses::ShelleyDelegationPart::Key(pallas_crypto::hash::Hash::new([9; 28])),
        ))
        .to_bech32()
        .unwrap();
    let funding = lovejoin::funding(FundingRequest {
        network: "preprod".into(),
        boxes: 1,
        depth: 0,
        again: false,
    })
    .unwrap();
    let back_reserve = seedelf_core::lovejoin::bootstrap_back_reserve(
        &seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap(),
    )
    .unwrap();
    let lovelace = funding.lovelace.parse::<u64>().unwrap() + back_reserve;
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            // The stranger's first.
            utxos: vec![
                row(0x5e, 0, &staked_elsewhere, 2_000_000, &[]),
                row(1, 0, &at, lovelace, &[]),
            ],
            collateral: None,
            pool: pool(&protocol),
            depth: 0,
            boxes: Some(1),
            merge: vec![],
            again: false,
            own: vec![hex::encode([1u8; 32])],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    let deposit = hex::decode(&result.txs[0].tx_cbor).unwrap();
    let change: Vec<String> = MultiEraTx::decode(&deposit)
        .unwrap()
        .outputs()
        .iter()
        .map(|o| Address::from_bytes(&o.address().unwrap().to_vec()).unwrap())
        .filter(|a| !a.has_script())
        .map(|a| a.to_bech32().unwrap())
        .collect();
    assert_eq!(change, vec![at]);
}

/// Chunk 51, t1f#8: a session's plan and chain take only UTxOs at its own
/// account: one under another key would be a deposit's input the session's
/// key can't sign for.
#[test]
fn a_plan_or_a_chain_takes_nothing_at_another_accounts_address() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(5_108u64);
    let elsewhere = CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap();
    let mut utxos = holdings();
    utxos.push(row(4, 0, &elsewhere, 20_000_000, &[]));
    let plan = lovejoin::plan(
        &accounts(),
        PlanRequest {
            network: "preprod".into(),
            index: 0,
            utxos: utxos.clone(),
            collateral: Some(collateral()),
            depth: 1,
            again: false,
            collateral_reserve: false,
        },
    )
    .map(|p| format!("planned {} boxes", p.boxes))
    .unwrap_or_else(|e| e.to_string());
    let chain = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos,
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: None,
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .map(|c| format!("built {} transactions", c.txs.len()))
    .unwrap_or_else(|e| e.to_string());
    let foreign = format!(
        "UTxO {}#0 isn't at session 0's account",
        hex::encode([4u8; 32])
    );
    assert_eq!(
        [plan.as_str(), chain.as_str()],
        [foreign.as_str(), foreign.as_str()]
    );
}

#[test]
fn a_chains_return_leaves_out_what_would_overflow_a_token() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4322u64);
    let at = session();
    // A stranger's three UTxOs of 2^63 − 1 of one token at the session.
    let junk = (1u64 << 63) - 1;
    let mut utxos = holdings();
    for tx in 7..10 {
        utxos.push(row(
            tx,
            0,
            &at,
            1_500_000,
            &[(&"ab".repeat(28), "6a756e6b", junk)],
        ));
    }
    let chain = |merge: Vec<UtxoResponse>| {
        lovejoin::chain(
            &accounts(),
            sk,
            ChainRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos: utxos.clone(),
                collateral: Some(collateral()),
                pool: pool(&protocol),
                depth: 1,
                boxes: Some(1),
                merge,
                again: false,
                own: vec![],
                collateral_pool: None,
                collateral_boxes: vec![],
                collateral_reserve: false,
                rewards: Default::default(),
            },
        )
        .unwrap()
    };
    for (merge, merged) in [(vec![], 0), (vec![funding_change(sk)], 1)] {
        let result = chain(merge);
        assert_eq!(result.merged, merged);
        let back = result.txs.last().unwrap();
        let bytes = hex::decode(&back.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        // The session's token UTxO and two of the three come back; one waits.
        assert!(spends(&tx, [3; 32], 0));
        assert!(spends(&tx, [7; 32], 0) && spends(&tx, [8; 32], 0));
        assert!(!spends(&tx, [9; 32], 0));
        assert_eq!(result.left_out.len(), 1);
        assert_eq!(result.left_out[0].tx_hash, hex::encode([9u8; 32]));
        assert_eq!(result.tokens.len(), 2);
    }
}

/// The recorded Koios row's reference script: the Seedelf policy, 519 bytes.
fn recorded_script() -> Option<seedelf_koios::koios::ReferenceScript> {
    let rows: Vec<UtxoResponse> = serde_json::from_str(include_str!(
        "../../../seedelf-core/tests/fixtures/reference_script_utxo.json"
    ))
    .unwrap();
    rows[0].reference_script.clone()
}

#[test]
fn a_utxo_with_a_reference_script_pays_no_mix_and_comes_back_swept() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(4323u64);
    // A stranger's ADA-only UTxO at the session, carrying a reference script:
    // the wallet's evaluator can't take it.
    let mut utxos = holdings();
    utxos.push(UtxoResponse {
        reference_script: recorded_script(),
        ..row(8, 0, &session(), 40_000_000, &[])
    });
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos,
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(1),
            merge: vec![funding_change(sk)],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    let deposit = MultiEraTx::decode(&hex::decode(&result.txs[0].tx_cbor).unwrap())
        .unwrap()
        .inputs()
        .iter()
        .map(|i| **i.hash())
        .collect::<Vec<_>>();
    assert_eq!(
        deposit,
        vec![[1; 32]],
        "the deposit is paid from the session's own"
    );
    // The return takes it, swept into new registers: no script runs, and the
    // fee pays for its 519 bytes.
    assert_eq!(result.merged, 0);
    let back = result.txs.last().unwrap();
    let bytes = hex::decode(&back.tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&bytes).unwrap();
    assert!(spends(&tx, [8; 32], 0) && spends(&tx, [2; 32], 1) && spends(&tx, [3; 32], 0));
    assert!(tx.redeemers().is_empty());
    let fee: u64 = back.fee.parse().unwrap();
    assert!(fee >= 44 * bytes.len() as u64 + 155_381 + 519 * 15);
    assert!(result.left_out.is_empty());
}

#[test]
fn the_boxes_come_back_one_by_one_through_giveme_my() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(5678u64);
    let chain = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: holdings(),
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(1),
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();

    // The pool, as Koios would list it once the chain is in: our leaf among others.
    // Koios lists only what's unspent: what a later transaction of the chain
    // spends is gone.
    let txs: Vec<Vec<u8>> = chain
        .txs
        .iter()
        .map(|t| hex::decode(&t.tx_cbor).unwrap())
        .collect();
    let spent: Vec<([u8; 32], u64)> = txs
        .iter()
        .flat_map(|b| {
            MultiEraTx::decode(b)
                .unwrap()
                .inputs()
                .iter()
                .map(|i| (**i.hash(), i.index()))
                .collect::<Vec<_>>()
        })
        .collect();
    let mut rows: Vec<UtxoResponse> = pool(&protocol)
        .into_iter()
        .filter(|r| {
            let hash: [u8; 32] = hex::decode(&r.tx_hash).unwrap().try_into().unwrap();
            !spent.contains(&(hash, r.tx_index))
        })
        .collect();
    for bytes in &txs {
        for r in eval::resolve_outputs(bytes).unwrap() {
            if spent.contains(&(r.tx_hash, r.index)) {
                continue;
            }
            if let Some(b) = PoolBox::from_resolved(r, &protocol) {
                rows.push(box_row(&b, &protocol));
            }
        }
    }
    let owned = lovejoin::owned(
        sk,
        OwnedRequest {
            network: "preprod".into(),
            pool: rows.clone(),
        },
    )
    .unwrap();
    assert_eq!(owned.boxes, chain.leaves);
    assert_eq!(owned.lovelace, "10000000");

    let built = lovejoin::withdraw(
        sk,
        WithdrawRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            pool: rows,
            box_ref: None,
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert_eq!(built.box_ref, chain.leaves[0]);
    let fee: u64 = built.fee.parse().unwrap();
    assert_eq!(built.lovelace.parse::<u64>().unwrap(), 10_000_000 - fee);

    // giveme.my's signature is checked, then added: the only witness.
    let giveme = SecretKey::new(OsRng);
    let hash = seedelf_core::build::tx_id(&hex::decode(&built.tx_cbor).unwrap()).unwrap();
    let signature = giveme.sign(hash);
    let answer = json!({ "witness": format!("8258{}", hex::encode([0u8; 32])) + &hex::encode(signature.as_ref()) });
    let finished = lovejoin::finish_with_collateral_key(
        FinishRequest {
            tx_cbor: built.tx_cbor.clone(),
            collateral: answer.clone(),
        },
        giveme.public_key(),
    )
    .unwrap();
    assert_eq!(finished.tx_hash, built.tx_hash);
    let signed = hex::decode(&finished.tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&signed).unwrap();
    assert_eq!(tx.vkey_witnesses().len(), 1);
    // A signature from anyone else isn't added.
    let stranger = SecretKey::new(OsRng).public_key();
    assert!(
        lovejoin::finish_with_collateral_key(
            FinishRequest {
                tx_cbor: built.tx_cbor,
                collateral: answer
            },
            stranger
        )
        .is_err()
    );
}

#[test]
fn a_session_without_a_box_of_spare_ada_is_refused() {
    let protocol = Protocol::of(true).unwrap();
    let at = session();
    let err = lovejoin::chain(
        &accounts(),
        Scalar::from(1u64),
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: vec![
                row(1, 0, &at, 8_000_000, &[]),
                row(2, 1, &at, 5_000_000, &[]),
            ],
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 2,
            boxes: None,
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("doesn't pay for a Lovejoin box"),
        "{err}"
    );
}

/// A UTxO of the public account (account 0) at `role/index`'s base address, with its path.
fn public_utxo(tx: u8, role: Role, index: u32, lovelace: u64) -> api::PathedUtxo {
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let at = public
        .base_address(true, role, index)
        .unwrap()
        .to_bech32()
        .unwrap();
    api::PathedUtxo {
        utxo: row(tx, 0, &at, lovelace, &[]),
        role: role as u32,
        index,
    }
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

/// Each of `txs`, signed as the wallet sends it, pays the ledger's minimum
/// fee, worked out from its own bytes: its size with every signature in it,
/// its redeemers' budgets at preprod's prices as exact rationals (one ceiling
/// over the total), and 15 lovelace a byte of every reference script it spends
/// or reads. Who signs is in the bytes, so no count of keys comes from the
/// code (1.8.1's round-two review, r2-rust#1). What each spends or reads is
/// among `rows`, `protocol`'s references and the outputs of those before it.
fn each_pays_the_ledgers_minimum<'a>(
    txs: impl IntoIterator<Item = &'a String>,
    rows: &[UtxoResponse],
    protocol: &Protocol,
) {
    let p = seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap();
    assert_eq!((p.min_fee_a, p.min_fee_b), (44, 155_381));
    assert_eq!((p.price_mem, p.price_step), (0.0577, 0.0000721));
    assert_eq!(
        p.min_fee_ref_script_cost_per_byte,
        seedelf_koios::koios::Ratio::whole(15)
    );
    // A row the wallet never spends, as one carrying a reference script,
    // stays unknown.
    let mut known: Vec<Resolved> = rows
        .iter()
        .filter_map(|r| eval::resolve_row(r).ok())
        .collect();
    known.extend(protocol.references.iter().cloned());
    // A Seedelf UTxO spent beside a box reads the wallet contract's script by reference.
    known.extend(eval::seedelf_references(true).unwrap());
    for cbor in txs {
        let signed = hex::decode(cbor).unwrap();
        let tx = MultiEraTx::decode(&signed).unwrap();
        let (mem, steps) = tx.redeemers().iter().fold((0u128, 0u128), |(m, s), r| {
            (m + r.ex_units().mem as u128, s + r.ex_units().steps as u128)
        });
        let units = (577 * mem * 1_000 + 721 * steps).div_ceil(10_000_000) as u64;
        let scripts: u64 = tx
            .inputs()
            .iter()
            .chain(tx.reference_inputs().iter())
            .map(|i| {
                let utxo = known
                    .iter()
                    .find(|r| r.tx_hash == **i.hash() && r.index == i.index())
                    .unwrap_or_else(|| {
                        panic!("{}#{} isn't known", hex::encode(i.hash()), i.index())
                    });
                script_size(&utxo.output)
            })
            .sum();
        let needed = 44 * signed.len() as u64 + 155_381 + units + 15 * scripts;
        let fee = tx.fee().unwrap();
        assert!(
            fee >= needed,
            "{} signing: fee {fee} for {needed}",
            tx.vkey_witnesses().len()
        );
        known.extend(eval::resolve_outputs(&signed).unwrap());
    }
}

#[test]
fn the_tile_funds_exactly_the_boxes_asked_for() {
    let funded = lovejoin::funding(FundingRequest {
        network: "preprod".into(),
        boxes: 2,
        depth: 2,
        again: false,
    })
    .unwrap();
    assert_eq!((funded.lovelace.as_str(), funded.mixes), ("29100000", 8));
    assert!(
        lovejoin::funding(FundingRequest {
            network: "preprod".into(),
            boxes: 0,
            depth: 2,
            again: false,
        })
        .is_err()
    );
    // Mainnet's boxes hold the same 10 ₳.
    let mainnet = lovejoin::funding(FundingRequest {
        network: "mainnet".into(),
        boxes: 2,
        depth: 2,
        again: false,
    })
    .unwrap();
    assert_eq!((mainnet.lovelace, mainnet.mixes), (funded.lovelace, 8));
}

#[test]
fn the_public_account_mixes_straight_in_signed_by_the_keys_it_spends() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(2468u64);
    let key = |role: Role, index: u32| public.key_hash(role, index).unwrap();
    // Two boxes at depth 1 take 23.4 ₳: the two largest ADA-only UTxOs, under
    // two keys; the small one and the token one stay.
    let utxos = vec![
        public_utxo(0x51, Role::Receive, 1, 15_000_000),
        public_utxo(0x52, Role::Change, 0, 12_000_000),
        public_utxo(0x53, Role::Receive, 2, 3_000_000),
        // The largest, but carrying a reference script: never a coin.
        api::PathedUtxo {
            utxo: UtxoResponse {
                reference_script: recorded_script(),
                ..public_utxo(0x54, Role::Receive, 3, 50_000_000).utxo
            },
            ..public_utxo(0x54, Role::Receive, 3, 50_000_000)
        },
    ];
    let build = |collateral: api::PathedUtxo| {
        lovejoin::chain_from_account(
            &public,
            sk,
            AccountChainRequest {
                network: "preprod".into(),
                params: params(),
                utxos: utxos.clone(),
                collateral: Some(collateral),
                pool: pool(&protocol),
                depth: 1,
                boxes: 2,
                rewards: Default::default(),
            },
        )
        .unwrap()
    };
    // What a chain spends: the account's UTxOs and the pool's boxes.
    let rows: Vec<UtxoResponse> = utxos
        .iter()
        .map(|p| p.utxo.clone())
        .chain(pool(&protocol))
        .collect();
    let signers = |t: &lovejoin::ChainTxOut| -> Vec<pallas_crypto::hash::Hash<28>> {
        let bytes = hex::decode(&t.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let mut keys: Vec<_> = tx
            .vkey_witnesses()
            .iter()
            .map(|w| pallas_crypto::hash::Hasher::<224>::hash(&w.vkey))
            .collect();
        keys.sort();
        keys
    };
    let sorted = |mut v: Vec<pallas_crypto::hash::Hash<28>>| {
        v.sort();
        v
    };

    // The collateral at 0/0, where the change goes: one key signs each mix.
    let result = build(public_utxo(0x5c, Role::Receive, 0, 5_000_000));
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec!["deposit", "mix", "mix"],
        "no return: the change stays"
    );
    assert_eq!(result.leaves.len(), 2);
    assert_eq!(
        signers(&result.txs[0]),
        sorted(vec![key(Role::Receive, 1), key(Role::Change, 0)])
    );
    for mix in &result.txs[1..] {
        assert_eq!(signers(mix), vec![key(Role::Receive, 0)]);
    }
    let deposit_bytes = hex::decode(&result.txs[0].tx_cbor).unwrap();
    let deposit = MultiEraTx::decode(&deposit_bytes).unwrap();
    assert!(spends(&deposit, [0x51; 32], 0) && spends(&deposit, [0x52; 32], 0));
    assert!(!spends(&deposit, [0x53; 32], 0));
    // Each fee pays for the keys that signed: the deposit's two, each mix's one.
    each_pays_the_ledgers_minimum(result.txs.iter().map(|t| &t.tx_cbor), &rows, &protocol);

    // The collateral elsewhere: its key signs each mix too, and each fee pays for both.
    let result = build(public_utxo(0x5d, Role::Receive, 7, 5_000_000));
    for mix in &result.txs[1..] {
        assert_eq!(
            signers(mix),
            sorted(vec![key(Role::Receive, 0), key(Role::Receive, 7)])
        );
    }
    each_pays_the_ledgers_minimum(result.txs.iter().map(|t| &t.tx_cbor), &rows, &protocol);
    assert!(result.returned.parse::<u64>().unwrap() > 1_000_000);

    // Too little ADA says so.
    let err = lovejoin::chain_from_account(
        &public,
        sk,
        AccountChainRequest {
            network: "preprod".into(),
            params: params(),
            utxos: vec![public_utxo(0x51, Role::Receive, 1, 15_000_000)],
            collateral: Some(public_utxo(0x5c, Role::Receive, 0, 5_000_000)),
            pool: pool(&protocol),
            depth: 1,
            boxes: 2,
            rewards: Default::default(),
        },
    )
    .unwrap_err();
    assert!(err.to_string().contains("doesn't pay for 2 boxes"), "{err}");
}

/// `count` boxes of `sk`'s in the pool, as Koios lists them (a deposit's,
/// not on chain: the evaluator reads them from their rows).
fn our_box_rows(sk: Scalar, count: usize, protocol: &Protocol) -> Vec<UtxoResponse> {
    let params = seedelf_koios::koios::ProtocolParameters::from_koios(&params()).unwrap();
    let base = Register::create(sk).unwrap();
    let owners: Vec<Register> = (0..count)
        .map(|_| base.clone().rerandomize().unwrap())
        .collect();
    let at = Address::from_bech32(&session()).unwrap();
    let paying =
        seedelf_core::lovejoin::Coin::from_row(&row(7, 0, &session(), 50_000_000, &[])).unwrap();
    seedelf_core::lovejoin::deposit(&params, protocol, &[paying], &owners, &at, 1)
        .unwrap()
        .boxes
        .iter()
        .map(|b| box_row(b, protocol))
        .collect()
}

#[test]
fn a_strangers_deep_utxos_at_mix_box_leave_the_pool_readable() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(1357u64);
    let ours = our_box_rows(sk, 2, &protocol);
    let mut rows: Vec<Value> = pool(&protocol)
        .iter()
        .chain(&ours)
        .map(|r| serde_json::to_value(r).unwrap())
        .collect();
    rows.extend([json!("datum"), json!("script")]);
    let mix_box = protocol.mix_box_address().to_bech32().unwrap();
    let cred = hex::encode(protocol.mix_box_hash);
    // A box-sized UTxO under a deep datum, and a box of ours but for its deep
    // reference script.
    let deep_datum = deep::row(
        0xd1,
        &mix_box,
        &cred,
        protocol.denom,
        &deep::datum(200),
        "null",
    );
    let scripted = deep::row(
        0xd2,
        &mix_box,
        &cred,
        protocol.denom,
        &serde_json::to_string(&ours[0].inline_datum).unwrap(),
        &deep::script(100_000),
    );
    let strangers = [
        ("datum", deep_datum.as_str()),
        ("script", scripted.as_str()),
    ];

    // What `lovejoinOwned` does with the worker's JSON: both are skipped.
    let request: OwnedRequest = serde_json::from_str(&deep::splice(
        &json!({ "network": "preprod", "pool": rows }),
        &strangers,
    ))
    .unwrap();
    let owned = lovejoin::owned(sk, request).unwrap();
    assert_eq!(owned.boxes.len(), 2);
    assert_eq!(owned.lovelace, "20000000");

    // `buildLovejoinWithdraw` takes one of ours back.
    let request: WithdrawRequest = serde_json::from_str(&deep::splice(
        &json!({ "network": "preprod", "params": params(), "pool": rows }),
        &strangers,
    ))
    .unwrap();
    let built = lovejoin::withdraw(sk, request).unwrap();
    assert!(owned.boxes.contains(&built.box_ref));
}

#[test]
fn a_mix_session_mixes_the_wallets_boxes_again_with_no_deposit() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(2468u64);
    let ours = our_box_rows(sk, 3, &protocol);
    let mut every = pool(&protocol);
    every.extend(ours.iter().cloned());
    let at = session();
    // The funding for two boxes at depth 1, a small ADA UTxO sent to the
    // account since, the collateral, and a token UTxO.
    let funded = seedelf_core::lovejoin::again_funding(2, 1);
    let utxos = vec![
        row(1, 0, &at, funded, &[]),
        row(4, 0, &at, 1_500_000, &[]),
        row(2, 1, &at, 5_000_000, &[]),
        row(3, 0, &at, 2_000_000, &[(MIN_POLICY, "4d494e", 500)]),
    ];
    let plan = lovejoin::plan(
        &accounts(),
        PlanRequest {
            network: "preprod".into(),
            index: 0,
            utxos: utxos.clone(),
            collateral: Some(collateral()),
            depth: 1,
            again: true,
            collateral_reserve: false,
        },
    )
    .unwrap();
    // The mixes alone, paid from the largest UTxO: the funding.
    assert_eq!((plan.boxes, plan.mixes), (2, 2));

    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos,
            collateral: Some(collateral()),
            pool: every,
            depth: 1,
            boxes: Some(2),
            merge: vec![],
            again: true,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["mix", "mix", "back"]);
    assert_eq!((result.boxes, result.leaves.len()), (2, 2));

    let key = accounts().key_hash(Role::Receive, 0).unwrap();
    let bytes: Vec<Vec<u8>> = result
        .txs
        .iter()
        .map(|t| hex::decode(&t.tx_cbor).unwrap())
        .collect();
    let txs: Vec<MultiEraTx> = bytes
        .iter()
        .map(|b| MultiEraTx::decode(b).unwrap())
        .collect();
    for tx in &txs {
        let witnesses = tx.vkey_witnesses();
        assert_eq!(witnesses.len(), 1);
        assert_eq!(
            pallas_crypto::hash::Hasher::<224>::hash(&witnesses[0].vkey),
            key
        );
    }
    // The first mix pays from the funding and takes a box of ours; nothing
    // else of ours is spent twice, and the third box is left alone.
    assert!(spends(&txs[0], [1; 32], 0));
    let ours_spent = |tx: &MultiEraTx| {
        ours.iter()
            .filter(|r| {
                spends(
                    tx,
                    hex::decode(&r.tx_hash).unwrap().try_into().unwrap(),
                    r.tx_index,
                )
            })
            .count()
    };
    assert_eq!(ours_spent(&txs[0]), 1);
    assert_eq!(ours_spent(&txs[1]), 1);
    // The return takes the chain's change, the collateral, the ADA the chain
    // left alone and the token UTxO, all into the wallet contract.
    let back = &txs[2];
    assert!(spends(back, *txs[1].hash(), 3), "the last mix's change");
    assert!(spends(back, [2; 32], 1));
    assert!(spends(back, [4; 32], 0));
    assert!(spends(back, [3; 32], 0));
    for output in back.outputs() {
        let address = Address::from_bytes(&output.address().unwrap().to_vec()).unwrap();
        assert!(address.has_script(), "into the wallet contract");
    }
    assert_eq!(result.tokens.len(), 1);

    // None of the wallet's boxes in the pool: nothing to mix again.
    let err = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: vec![row(1, 0, &at, funded, &[]), row(2, 1, &at, 5_000_000, &[])],
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(2),
            merge: vec![],
            again: true,
            own: vec![],
            collateral_pool: None,
            collateral_boxes: vec![],
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("None of this wallet's boxes"),
        "{err}"
    );
}

#[test]
fn the_public_account_mixes_its_own_boxes_again_signed_by_the_keys_it_spends() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(2468u64);
    let key = |role: Role, index: u32| public.key_hash(role, index).unwrap();
    let ours = our_box_rows(sk, 3, &protocol);
    let mut every = pool(&protocol);
    every.extend(ours.iter().cloned());
    let funded = seedelf_core::lovejoin::again_funding(2, 1);
    let build = |utxos: Vec<api::PathedUtxo>, pool: Vec<UtxoResponse>| {
        lovejoin::again_from_account(
            &public,
            sk,
            AccountChainRequest {
                network: "preprod".into(),
                params: params(),
                utxos,
                collateral: Some(public_utxo(0x5d, Role::Receive, 7, 5_000_000)),
                pool,
                depth: 1,
                boxes: 2,
                rewards: Default::default(),
            },
        )
    };
    let signers = |t: &lovejoin::ChainTxOut| -> Vec<pallas_crypto::hash::Hash<28>> {
        let bytes = hex::decode(&t.tx_cbor).unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let mut keys: Vec<_> = tx
            .vkey_witnesses()
            .iter()
            .map(|w| pallas_crypto::hash::Hasher::<224>::hash(&w.vkey))
            .collect();
        keys.sort();
        keys
    };
    let sorted = |mut v: Vec<pallas_crypto::hash::Hash<28>>| {
        v.sort();
        v
    };

    // The largest ADA-only UTxO pays, at 0/4; the smaller one stays.
    let utxos = vec![
        public_utxo(0x61, Role::Receive, 4, funded + 1_000_000),
        public_utxo(0x62, Role::Change, 0, 3_000_000),
    ];
    let result = build(utxos.clone(), every.clone()).unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec!["mix", "mix"],
        "no deposit, and no return: the change stays"
    );
    assert_eq!((result.boxes, result.leaves.len()), (2, 2));
    // The first mix is signed by the paying UTxO's key and the collateral's, the next by the change's (0/0) and the collateral's.
    assert_eq!(
        signers(&result.txs[0]),
        sorted(vec![key(Role::Receive, 4), key(Role::Receive, 7)])
    );
    assert_eq!(
        signers(&result.txs[1]),
        sorted(vec![key(Role::Receive, 0), key(Role::Receive, 7)])
    );
    let bytes: Vec<Vec<u8>> = result
        .txs
        .iter()
        .map(|t| hex::decode(&t.tx_cbor).unwrap())
        .collect();
    let txs: Vec<MultiEraTx> = bytes
        .iter()
        .map(|b| MultiEraTx::decode(b).unwrap())
        .collect();
    let ours_spent = |tx: &MultiEraTx| {
        ours.iter()
            .filter(|r| {
                spends(
                    tx,
                    hex::decode(&r.tx_hash).unwrap().try_into().unwrap(),
                    r.tx_index,
                )
            })
            .count()
    };
    assert!(spends(&txs[0], [0x61; 32], 0));
    assert!(spends(&txs[1], *txs[0].hash(), 3), "the first mix's change");
    assert_eq!((ours_spent(&txs[0]), ours_spent(&txs[1])), (1, 1));
    for tx in &txs {
        assert!(!spends(tx, [0x62; 32], 0) && !spends(tx, [0x5d; 32], 0));
    }
    // Each fee pays for both keys that signed it.
    let rows: Vec<UtxoResponse> = utxos
        .iter()
        .map(|p| p.utxo.clone())
        .chain(every.clone())
        .collect();
    each_pays_the_ledgers_minimum(result.txs.iter().map(|t| &t.tx_cbor), &rows, &protocol);
    assert!(result.returned.parse::<u64>().unwrap() > 1_000_000);

    // Chunk 51, gap-g2#1: no one UTxO pays for both, though two together would. As many go as the largest pays
    // for, paid from it alone, the rest left for another press, where the whole press was refused.
    let one = seedelf_core::lovejoin::again_funding(1, 1);
    let fewer = build(
        vec![
            public_utxo(0x61, Role::Receive, 4, one + 100_000),
            public_utxo(0x62, Role::Change, 0, one),
        ],
        every.clone(),
    )
    .unwrap();
    assert_eq!(
        (fewer.boxes, fewer.leaves.len(), fewer.txs.len()),
        (1, 1, 1)
    );
    let mix = hex::decode(&fewer.txs[0].tx_cbor).unwrap();
    let mix = MultiEraTx::decode(&mix).unwrap();
    assert!(spends(&mix, [0x61; 32], 0) && !spends(&mix, [0x62; 32], 0));
    // None pays for even one box: it says so, of one box.
    let err = build(
        vec![
            public_utxo(0x61, Role::Receive, 4, funded / 2 + 1),
            public_utxo(0x62, Role::Change, 0, funded / 2 + 1),
        ],
        every.clone(),
    )
    .unwrap_err();
    assert!(
        err.to_string()
            .contains("doesn't pay for mixing a box again"),
        "{err}"
    );
    // None of the wallet's boxes in the pool: nothing to mix again.
    let err = build(
        vec![public_utxo(0x61, Role::Receive, 4, funded + 1_000_000)],
        pool(&protocol),
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("None of this wallet's boxes"),
        "{err}"
    );
}

/// Chunk 51, t1f#11: the public account's collateral never pays for what it's
/// put up for. Listed among the UTxOs too, with the other ADA short, a public
/// mix's deposit, Mix again's payer and a paid withdraw's payer each say the
/// account's ADA doesn't pay "besides the collateral": spent, the mixes that
/// name it as collateral would be refused once the deposit landed.
#[test]
fn the_public_accounts_collateral_never_pays_for_its_own_mixes() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(5_111u64);
    let put_up = public_utxo(0x6c, Role::Receive, 0, 5_000_000);
    let mut pool_and_ours = pool(&protocol);
    pool_and_ours.extend(our_box_rows(sk, 1, &protocol));
    let said = |r: anyhow::Result<String>| r.unwrap_or_else(|e| e.to_string());
    let request = |utxos: Vec<api::PathedUtxo>, pool: Vec<UtxoResponse>| AccountChainRequest {
        network: "preprod".into(),
        params: params(),
        utxos,
        collateral: Some(put_up.clone()),
        pool,
        depth: 1,
        boxes: 1,
        rewards: Default::default(),
    };
    // A box takes 12.45 ₳: 10 ₳ beside the collateral is short, with it it isn't.
    let deposit = said(
        lovejoin::chain_from_account(
            &public,
            sk,
            request(
                vec![
                    put_up.clone(),
                    public_utxo(0x6d, Role::Change, 0, 10_000_000),
                ],
                pool(&protocol),
            ),
        )
        .map(|c| format!("built {} transactions", c.txs.len())),
    );
    // Mixing again pays from one UTxO: the collateral is the only one.
    let again = said(
        lovejoin::again_from_account(
            &public,
            sk,
            request(vec![put_up.clone()], pool_and_ours.clone()),
        )
        .map(|c| format!("built {} transactions", c.txs.len())),
    );
    let withdraw = said(
        lovejoin::withdraw_paid_in(
            &public,
            sk,
            lovejoin::WithdrawPaidRequest {
                network: "preprod".into(),
                params: params(),
                pool: pool_and_ours,
                box_ref: None,
                utxos: vec![put_up.clone()],
                collateral: put_up.clone(),
                rewards: Default::default(),
            },
            None,
        )
        .map(|w| format!("built, paid {}", w.paid)),
    );
    let not_besides: Vec<(&str, &String)> = [
        ("deposit", &deposit),
        ("again", &again),
        ("withdraw", &withdraw),
    ]
    .into_iter()
    .filter(|(_, said)| !said.contains("besides"))
    .collect();
    assert!(
        not_besides.is_empty(),
        "paid with the collateral: {not_besides:?}"
    );
}

/// Mix again's first mix is signed by the paying UTxO's key and the
/// collateral's, each after it by the change's (0/0) and the collateral's, and
/// every one is priced on the most of those. They differ when the collateral
/// sits at 0/0, or the paying UTxO at the collateral's key: each fee still
/// pays for the keys that sign it (1.8.1's round-two review, r2-rust#1).
#[test]
fn mixing_again_pays_for_the_keys_that_sign_each_mix() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(2468u64);
    let mut every = pool(&protocol);
    every.extend(our_box_rows(sk, 2, &protocol));
    let funded = seedelf_core::lovejoin::again_funding(2, 1);
    // Where the paying UTxO and the collateral sit (0/n), and how many keys
    // sign each mix.
    for (paying_at, collateral_at, signing) in [(4, 0, [2, 1]), (7, 7, [1, 2])] {
        let utxos = vec![public_utxo(
            0x61,
            Role::Receive,
            paying_at,
            funded + 1_000_000,
        )];
        let result = lovejoin::again_from_account(
            &public,
            sk,
            AccountChainRequest {
                network: "preprod".into(),
                params: params(),
                utxos: utxos.clone(),
                collateral: Some(public_utxo(0x5d, Role::Receive, collateral_at, 5_000_000)),
                pool: every.clone(),
                depth: 1,
                boxes: 2,
                rewards: Default::default(),
            },
        )
        .unwrap();
        let witnesses: Vec<usize> = result
            .txs
            .iter()
            .map(|t| {
                MultiEraTx::decode(&hex::decode(&t.tx_cbor).unwrap())
                    .unwrap()
                    .vkey_witnesses()
                    .len()
            })
            .collect();
        assert_eq!(witnesses, signing);
        let rows: Vec<UtxoResponse> = utxos
            .iter()
            .map(|p| p.utxo.clone())
            .chain(every.clone())
            .collect();
        each_pays_the_ledgers_minimum(result.txs.iter().map(|t| &t.tx_cbor), &rows, &protocol);
    }
}

#[test]
fn mixing_again_is_funded_for_the_mixes_alone() {
    let funded = lovejoin::funding(FundingRequest {
        network: "preprod".into(),
        boxes: 2,
        depth: 2,
        again: true,
    })
    .unwrap();
    assert_eq!((funded.lovelace.as_str(), funded.mixes), ("9100000", 8));
}

/// What else anyone can leave at `mix_box`, none of it a box: a token beside
/// the 10 ₳, no datum, a datum whose points aren't on the curve, and a box's
/// datum on 12 ₳.
fn junk(protocol: &Protocol) -> Vec<UtxoResponse> {
    let like = |tx: u8| UtxoResponse {
        tx_hash: hex::encode([tx; 32]),
        ..pool(protocol)[0].clone()
    };
    vec![
        UtxoResponse {
            asset_list: Some(
                serde_json::from_value(json!([{ "policy_id": MIN_POLICY, "asset_name": "4d494e",
                    "quantity": "1", "decimals": 0, "fingerprint": "" }]))
                .unwrap(),
            ),
            ..like(0xe1)
        },
        UtxoResponse {
            inline_datum: None,
            ..like(0xe2)
        },
        UtxoResponse {
            inline_datum: serde_json::from_value(json!({
                "bytes": hex::encode(mix_datum(&[0xaa; 48], &[0xbb; 48])), "value": {},
            }))
            .unwrap(),
            ..like(0xe3)
        },
        UtxoResponse {
            value: "12000000".into(),
            ..like(0xe4)
        },
    ]
}

#[test]
fn junk_at_mix_box_is_not_counted_among_the_boxes_to_mix_with() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(1357u64);
    let ours = our_box_rows(sk, 2, &protocol);
    let boxes = pool(&protocol);
    let mut rows = boxes.clone();
    rows.extend(junk(&protocol));
    rows.extend(ours.iter().cloned());
    let owned = lovejoin::owned(
        sk,
        OwnedRequest {
            network: "preprod".into(),
            pool: rows,
        },
    )
    .unwrap();
    assert_eq!(owned.boxes.len(), 2);
    // Only the other boxes, never the junk: what a mix may take.
    assert_eq!(owned.others, boxes.len());
    let refs: Vec<OutRef> = boxes
        .iter()
        .map(|r| OutRef {
            tx_hash: r.tx_hash.clone(),
            tx_index: r.tx_index,
        })
        .collect();
    assert_eq!(owned.other_boxes, refs);
    let answer = serde_json::to_value(&owned).unwrap();
    assert_eq!(answer["others"], boxes.len());
    assert_eq!(answer["otherBoxes"].as_array().unwrap().len(), boxes.len());
}

#[test]
fn a_pool_too_small_for_a_sessions_chain_skips_lovejoin() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(2469u64);
    // One box to mix with, and four UTxOs the worker counted as boxes too: a
    // box one wave deep takes two.
    let mut rows = pool(&protocol)[..1].to_vec();
    rows.extend(junk(&protocol));
    let request = |pool: Vec<UtxoResponse>, again: bool, utxos: Vec<UtxoResponse>| ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos,
        collateral: Some(collateral()),
        pool,
        depth: 1,
        boxes: Some(1),
        merge: vec![],
        again,
        own: vec![],
        collateral_pool: None,
        collateral_boxes: vec![],
        collateral_reserve: false,
        rewards: Default::default(),
    };
    let result =
        lovejoin::chain(&accounts(), sk, request(rows.clone(), false, holdings())).unwrap();
    assert!(result.txs.is_empty());
    assert_eq!(result.boxes, 0);
    assert_eq!(
        result.skipped.as_deref(),
        Some("Lovejoin's pool has 1 boxes to mix with, and this needs 2")
    );
    let answer = serde_json::to_value(&result).unwrap();
    assert_eq!(answer["skipped"], json!(result.skipped));

    // Mixing the wallet's boxes again is skipped the same way.
    let at = session();
    let funded = seedelf_core::lovejoin::again_funding(1, 1);
    let mut again = rows.clone();
    again.extend(our_box_rows(sk, 1, &protocol));
    let utxos = vec![row(1, 0, &at, funded, &[]), row(2, 1, &at, 5_000_000, &[])];
    let result = lovejoin::chain(&accounts(), sk, request(again, true, utxos)).unwrap();
    assert!(result.txs.is_empty());
    assert!(result.skipped.is_some());

    // One more box and it's built, and says nothing of a skip.
    rows.extend(pool(&protocol)[1..2].iter().cloned());
    let result =
        lovejoin::chain(&accounts(), sk, request(rows.clone(), false, holdings())).unwrap();
    assert_eq!(result.boxes, 1);
    assert!(result.skipped.is_none());
    assert!(
        serde_json::to_value(&result)
            .unwrap()
            .get("skipped")
            .is_none()
    );

    // The public account's mix is reviewed by hand: too few boxes is an error.
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let err = lovejoin::chain_from_account(
        &public,
        sk,
        AccountChainRequest {
            network: "preprod".into(),
            params: params(),
            utxos: vec![public_utxo(0x51, Role::Receive, 1, 30_000_000)],
            collateral: Some(public_utxo(0x5c, Role::Receive, 0, 5_000_000)),
            pool: rows[..1].to_vec(),
            depth: 1,
            boxes: 1,
            rewards: Default::default(),
        },
    )
    .unwrap_err();
    assert!(err.to_string().contains("pool has 1 boxes"), "{err}");
}

/// An ADA pool of `lovelace` boxes as the worker names one: a 5 ₳ pool takes
/// a session's collateral (the owner, 2026-10-22). Lovejoin's own preprod
/// token pool's seed stands in for its launch.
fn ada_pool_ref(lovelace: u64) -> PoolRef {
    const SEED: &str = "5c6f327e511818805adb6b4e055a6b222f9f8706cfda3540bdb0e9bb0f6acc0b";
    const NFT_POLICY: &str = "c5852bb700034b0b259c9e237e58ffc5d022ce8f67600fbf32736e69";
    let d = templates::derive(&hex::decode(SEED).unwrap().try_into().unwrap(), 2).unwrap();
    let datum = ReferenceDatum {
        box_value: BoxValue::ada(lovelace),
        max_fee: lovelace * 3 / 4,
        mix_box_hash: d.mix_box.hash,
        mix_logic_hash: d.mix_logic.hash,
        fee_hash: d.fee_contract.hash,
    };
    let holder = holder_address(true).to_bech32().unwrap();
    let at_holder = |mut row: UtxoResponse| {
        row.payment_cred = hex::encode(templates::REFERENCE_HOLDER_HASH);
        row
    };
    let mut reference = at_holder(row(
        0x7f,
        0,
        &holder,
        1_698_140,
        &[(NFT_POLICY, &hex::encode("lovejoin"), 1)],
    ));
    reference.inline_datum =
        serde_json::from_value(json!({ "bytes": hex::encode(datum.encode()), "value": {} }))
            .unwrap();
    let script = |tx: u8, s: &templates::Script| {
        let mut row = at_holder(row(tx, 0, &holder, 20_000_000, &[]));
        row.reference_script = serde_json::from_value(json!({
            "hash": hex::encode(s.hash), "size": s.cbor.len(), "type": "plutusV3",
            "bytes": hex::encode(&s.cbor),
        }))
        .unwrap();
        row
    };
    PoolRef {
        reference,
        seed: OutRef {
            tx_hash: SEED.to_string(),
            tx_index: 2,
        },
        scripts: vec![script(0x7d, &d.mix_box), script(0x17, &d.mix_logic)],
    }
}

/// The 5 ₳ pool [`ada_pool_ref`] names, verified.
fn five() -> Protocol {
    lovejoin::protocol_of(true, Some(&ada_pool_ref(5_000_000))).unwrap()
}

/// `n` strangers' boxes in the 5 ₳ pool, as Koios lists them at its
/// `mix_box`, their transactions' hashes starting `first`.
fn strangers(first: u8, n: u8) -> Vec<UtxoResponse> {
    strangers_in(&five(), first, n)
}

/// [`strangers`] in `pool`'s pool.
fn strangers_in(pool: &Protocol, first: u8, n: u8) -> Vec<UtxoResponse> {
    (0..n)
        .map(|i| {
            let owner = Register::create(Scalar::from(9_000u64 + u64::from(i)))
                .unwrap()
                .rerandomize()
                .unwrap();
            let point = |p: &str| -> [u8; 48] { hex::decode(p).unwrap().try_into().unwrap() };
            let mut hash = [first; 32];
            hash[31] = i;
            let b = PoolBox {
                utxo: Resolved {
                    tx_hash: hash,
                    index: 0,
                    output: vec![],
                },
                a: point(&owner.generator),
                b: point(&owner.public_value),
            };
            box_row(&b, pool)
        })
        .collect()
}

fn spends_ref(tx: &MultiEraTx, at: &OutRef) -> bool {
    tx.inputs()
        .iter()
        .any(|i| hex::encode(**i.hash()) == at.tx_hash && i.index() == at.tx_index)
}

/// A session's collateral's tail, as a chain's or a direct return's
/// transactions have it: the deposit spends the session's 5 ₳ collateral and
/// pays one box of 5 ₳ alone into the 5 ₳ pool, the wallet's own; the mix
/// takes that box, two of `others`, and the deposit's change, under
/// giveme.my's collateral, signed by the session's key alone for now, its
/// leaf the wallet's. Returns the mix, whose change the return takes.
fn the_tail(
    deposit: &lovejoin::ChainTxOut,
    mix: &lovejoin::ChainTxOut,
    tail: &lovejoin::TailOut,
    others: &[UtxoResponse],
    sk: Scalar,
) -> Vec<u8> {
    let pool = five();
    assert_eq!(
        (deposit.kind.as_str(), mix.kind.as_str()),
        ("deposit", "mix")
    );
    assert!(deposit.tail && !deposit.giveme);
    assert!(mix.tail && mix.giveme);
    let deposited = hex::decode(&deposit.tx_cbor).unwrap();
    let d = MultiEraTx::decode(&deposited).unwrap();
    assert!(spends(&d, [2; 32], 1), "the session's collateral");
    assert_eq!(tail.boxed.tx_hash, hex::encode(d.hash()));
    // It reads the 5 ₳ pool's reference UTxO, so the ledger refuses it if that
    // pool isn't on chain (1.6.0's release review, 317-wallet#0).
    let reference = &ada_pool_ref(5_000_000).reference;
    let read: Vec<(String, u64)> = d
        .reference_inputs()
        .iter()
        .map(|i| (hex::encode(i.hash()), i.index()))
        .collect();
    assert_eq!(read, vec![(reference.tx_hash.clone(), reference.tx_index)]);
    let outputs = eval::resolve_outputs(&deposited).unwrap();
    let boxed = PoolBox::from_resolved(outputs[tail.boxed.tx_index as usize].clone(), &pool)
        .expect("a box of the 5 ₳ pool");
    assert!(boxed.is_owned(&sk));
    let out = &d.outputs()[tail.boxed.tx_index as usize];
    assert_eq!(out.value().coin(), 5_000_000);
    assert!(out.value().assets().is_empty());
    assert_eq!(
        d.outputs()
            .iter()
            .filter(|o| o.address().unwrap().to_vec() == pool.mix_box_address().to_vec())
            .count(),
        1,
        "one box"
    );

    let mixed = hex::decode(&mix.tx_cbor).unwrap();
    let m = MultiEraTx::decode(&mixed).unwrap();
    assert!(spends_ref(&m, &tail.boxed));
    assert!(m.inputs().iter().any(|i| *i.hash() == d.hash()));
    let drawn = others
        .iter()
        .filter(|r| {
            spends_ref(
                &m,
                &OutRef {
                    tx_hash: r.tx_hash.clone(),
                    tx_index: r.tx_index,
                },
            )
        })
        .count();
    assert_eq!(drawn, 2, "two of the others");
    assert_eq!(m.inputs().len(), 4);
    let giveme = seedelf_core::transaction::collateral_input(true);
    assert_eq!(
        m.collateral()
            .iter()
            .map(|i| (**i.hash(), i.index()))
            .collect::<Vec<_>>(),
        vec![(giveme.tx_hash.0, giveme.txo_index)]
    );
    let required = seedelf_core::build::required_signers(&mixed).unwrap();
    assert!(
        required
            .iter()
            .any(|h| **h == seedelf_core::constants::COLLATERAL_HASH)
    );
    assert_eq!(m.fee().unwrap() % 2, 0);
    let key = accounts().key_hash(Role::Receive, 0).unwrap();
    let witnesses = m.vkey_witnesses();
    assert_eq!(witnesses.len(), 1, "giveme.my signs later");
    assert_eq!(
        pallas_crypto::hash::Hasher::<224>::hash(&witnesses[0].vkey),
        key
    );
    let made = eval::resolve_outputs(&mixed).unwrap();
    let leaf = PoolBox::from_resolved(made[tail.leaf.tx_index as usize].clone(), &pool)
        .expect("the leaf, a box of the 5 ₳ pool");
    assert_eq!(tail.leaf.tx_hash, hex::encode(m.hash()));
    assert!(leaf.is_owned(&sk));
    let ours = made
        .iter()
        .filter_map(|r| PoolBox::from_resolved(r.clone(), &pool))
        .filter(|b| b.is_owned(&sk))
        .count();
    assert_eq!(ours, 1);
    assert_eq!(
        tail.fee.parse::<u64>().unwrap(),
        deposit.fee.parse::<u64>().unwrap() + mix.fee.parse::<u64>().unwrap()
    );
    mixed
}

/// The return after a tail: a sweep of the mix's change into Seedelf, never
/// the collateral, never merged. What it pays into Seedelf.
fn swept_after(back: &str, mix: &[u8]) -> u64 {
    let bytes = hex::decode(back).unwrap();
    let tx = MultiEraTx::decode(&bytes).unwrap();
    let mix = MultiEraTx::decode(mix).unwrap();
    assert!(tx.inputs().iter().any(|i| *i.hash() == mix.hash()));
    assert!(!spends(&tx, [2; 32], 1));
    assert!(tx.collateral().is_empty(), "a sweep runs no script");
    tx.outputs()
        .iter()
        .map(|o| {
            let address = Address::from_bytes(&o.address().unwrap().to_vec()).unwrap();
            assert!(address.has_script(), "into the wallet contract");
            o.value().coin()
        })
        .sum()
}

#[test]
fn a_chains_collateral_is_mixed_once_on_its_way_into_the_5_ada_pool() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(5151u64);
    // Strangers' boxes, and one of the wallet's own, which is never drawn.
    let mut others = strangers(0xa1, 3);
    let mut rows = others.clone();
    rows.extend(our_box_rows(sk, 1, &five()));
    others.truncate(3);
    let request = |merge: Vec<UtxoResponse>| ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: holdings(),
        collateral: Some(collateral()),
        pool: pool(&protocol),
        depth: 1,
        boxes: Some(1),
        merge,
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: rows.clone(),
        collateral_reserve: false,
        rewards: Default::default(),
    };
    // Even with the funding's change to merge into: the collateral a merge puts up is in the box.
    for merge in [vec![funding_change(sk)], vec![]] {
        let result = lovejoin::chain(&accounts(), sk, request(merge)).unwrap();
        let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
        assert_eq!(kinds, vec!["deposit", "mix", "deposit", "mix", "back"]);
        assert!(result.txs[..2].iter().all(|t| !t.tail && !t.giveme));
        let tail = result
            .collateral_tail
            .clone()
            .expect("the collateral's tail");
        // The tail's deposit is paid from the chain's change.
        let chain_mix_bytes = hex::decode(&result.txs[1].tx_cbor).unwrap();
        let chain_mix = MultiEraTx::decode(&chain_mix_bytes).unwrap();
        let deposit_bytes = hex::decode(&result.txs[2].tx_cbor).unwrap();
        let deposit = MultiEraTx::decode(&deposit_bytes).unwrap();
        assert!(
            deposit
                .inputs()
                .iter()
                .any(|i| *i.hash() == chain_mix.hash())
        );
        let mixed = the_tail(&result.txs[2], &result.txs[3], &tail, &others, sk);
        let back = &result.txs[4];
        let seedelf = swept_after(&back.tx_cbor, &mixed);
        assert_eq!(result.merged, 0);
        assert_eq!(seedelf, result.returned.parse::<u64>().unwrap());
        // Every fee counted, the tail's too; the chain's leaves are its own boxes alone.
        let fees: u64 = result
            .txs
            .iter()
            .map(|t| t.fee.parse::<u64>().unwrap())
            .sum();
        assert_eq!(result.fees, fees.to_string());
        assert_eq!(result.leaves.len(), 1);
        assert!(result.leaves.iter().all(|l| *l != tail.leaf));
        // The worker reads the tail's marks and its boxes by these names.
        let answer = serde_json::to_value(&result).unwrap();
        assert_eq!(answer["txs"][3]["giveme"], json!(true));
        assert!(answer["txs"][1].get("tail").is_none());
        assert_eq!(answer["collateralTail"]["box"], json!(tail.boxed));
        assert_eq!(answer["collateralTail"]["leaf"], json!(tail.leaf));
    }
}

#[test]
fn a_direct_return_mixes_the_collateral_once_on_its_way_into_the_5_ada_pool() {
    let sk = Scalar::from(6262u64);
    let at = session();
    let others = strangers(0xa2, 2);
    let utxos = vec![
        row(1, 0, &at, 20_000_000, &[]),
        row(2, 1, &at, 5_000_000, &[]),
    ];
    for merge in [vec![funding_change(sk)], vec![]] {
        let result = api::session_return(
            &accounts(),
            sk,
            api::SessionReturnRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos: utxos.clone(),
                merge,
                own: vec![],
                collateral_pool: Some(ada_pool_ref(5_000_000)),
                collateral_boxes: others.clone(),
                rewards: Default::default(),
            },
        )
        .unwrap();
        let tail = result.tail.as_ref().expect("the collateral's tail");
        let mixed = the_tail(&tail.txs[0], &tail.txs[1], &tail.tail, &others, sk);
        let seedelf = swept_after(&result.tx_cbor, &mixed);
        assert_eq!(result.merged, 0);
        let fee: u64 = result.fee.parse().unwrap();
        let tail_fee: u64 = tail.tail.fee.parse().unwrap();
        // Everything but the box's 5 ₳ and the fees comes back.
        assert_eq!(result.lovelace, (20_000_000 - tail_fee - fee).to_string());
        assert_eq!(seedelf, 20_000_000 - tail_fee - fee);
        assert_eq!(result.inputs, 1, "the mix's change alone");
    }
}

#[test]
fn the_collateral_comes_back_with_the_rest_where_its_mix_cant_be_built() {
    let sk = Scalar::from(7373u64);
    let at = session();
    let ask = |utxos: Vec<UtxoResponse>,
               lovelace: u64,
               boxes: Vec<UtxoResponse>,
               merge: Vec<UtxoResponse>| {
        api::session_return(
            &accounts(),
            sk,
            api::SessionReturnRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos,
                merge,
                own: vec![],
                collateral_pool: Some(ada_pool_ref(lovelace)),
                collateral_boxes: boxes,
                rewards: Default::default(),
            },
        )
        .unwrap()
    };
    let as_before = |r: &api::SessionReturnResult, total: u64| {
        assert!(r.tail.is_none());
        let fee: u64 = r.fee.parse().unwrap();
        assert_eq!(r.lovelace, (total - fee).to_string());
    };
    let both = || {
        vec![
            row(1, 0, &at, 20_000_000, &[]),
            row(2, 1, &at, 5_000_000, &[]),
        ]
    };
    // The collateral alone: nothing else pays for its mix.
    as_before(
        &ask(
            vec![row(2, 1, &at, 5_000_000, &[])],
            5_000_000,
            strangers(0xa3, 2),
            vec![],
        ),
        5_000_000,
    );
    // A pool of other boxes isn't the collateral's.
    as_before(
        &ask(both(), 25_000_000, strangers(0xa3, 2), vec![]),
        25_000_000,
    );
    // An account whose collateral is spent puts none of its other ADA in a box.
    as_before(
        &ask(
            vec![row(1, 0, &at, 20_000_000, &[])],
            5_000_000,
            strangers(0xa3, 2),
            vec![],
        ),
        20_000_000,
    );
    // One stranger's box and the wallet's own: too few to draw two.
    let mut few = strangers(0xa3, 1);
    few.extend(our_box_rows(sk, 1, &five()));
    as_before(&ask(both(), 5_000_000, few, vec![]), 25_000_000);
    // Merged as before, the collateral put up and spent with the rest.
    let merged = ask(both(), 5_000_000, vec![], vec![funding_change(sk)]);
    as_before(&merged, 25_000_000);
    assert_eq!(merged.merged, 1);
    assert!(spends(
        &MultiEraTx::decode(&hex::decode(&merged.tx_cbor).unwrap()).unwrap(),
        [2; 32],
        1
    ));

    // A chain whose change can't pay for the tail: its return as before.
    let protocol = Protocol::of(true).unwrap();
    let funded = seedelf_core::lovejoin::funding_for(1, 1, 10_000_000).unwrap();
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: vec![row(1, 0, &at, funded, &[]), row(2, 1, &at, 5_000_000, &[])],
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(1),
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: Some(ada_pool_ref(5_000_000)),
            collateral_boxes: strangers(0xa3, 2),
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert!(result.collateral_tail.is_none());
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "mix", "back"]);
    let back_bytes = hex::decode(&result.txs[2].tx_cbor).unwrap();
    let back = MultiEraTx::decode(&back_bytes).unwrap();
    assert!(
        spends(&back, [2; 32], 1),
        "the collateral comes back with the rest"
    );
}

/// Chunk 51, t1f#5: only a session's own 5 ₳ of ADA alone, with no datum and
/// no script, is its collateral, as the worker's collateralFits has it
/// (independent review L20). Anyone can pay the session's address a 5 ₳ UTxO
/// holding a token, one with a datum, or one of 6 ₳: none of those is boxed as
/// the collateral. A chain's named collateral that isn't 5 ₳ of ADA alone
/// comes back with the rest.
#[test]
fn only_the_sessions_own_5_ada_of_ada_alone_is_boxed_as_its_collateral() {
    let sk = Scalar::from(5_105u64);
    let at = session();
    let others = strangers(0xa5, 2);
    let back = |utxos: Vec<UtxoResponse>| {
        api::session_return(
            &accounts(),
            sk,
            api::SessionReturnRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos,
                merge: vec![],
                own: vec![],
                collateral_pool: Some(ada_pool_ref(5_000_000)),
                collateral_boxes: others.clone(),
                rewards: Default::default(),
            },
        )
        .unwrap()
    };
    let funding = row(1, 0, &at, 20_000_000, &[]);
    let own = row(2, 1, &at, 5_000_000, &[]);
    let token = row(0x5a, 0, &at, 5_000_000, &[(MIN_POLICY, "4d494e", 1)]);
    let mut with_datum = row(0x5b, 0, &at, 5_000_000, &[]);
    with_datum.inline_datum =
        serde_json::from_value(json!({ "bytes": "d87980", "value": {} })).unwrap();
    let six = row(0x5c, 0, &at, 6_000_000, &[]);

    // A 5 ₳ UTxO holding a token, listed first: the session's own is boxed.
    let r = back(vec![token, own, funding.clone()]);
    let tail = r
        .tail
        .as_ref()
        .expect("the session's own collateral's tail");
    the_tail(&tail.txs[0], &tail.txs[1], &tail.tail, &others, sk);
    // One with a datum, or of 6 ₳, and no collateral of the session's: nothing is boxed.
    let boxed: Vec<bool> = [with_datum, six]
        .into_iter()
        .map(|stranger| back(vec![stranger, funding.clone()]).tail.is_some())
        .collect();
    assert_eq!(boxed, [false, false], "a datum's, then 6 ₳");

    // A chain naming 10 ₳ as its collateral: the chain mixes, and the 10 ₳ comes back.
    let protocol = Protocol::of(true).unwrap();
    let mut utxos = holdings();
    utxos[1].value = "10000000".into();
    let result = lovejoin::chain(
        &accounts(),
        sk,
        ChainRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos,
            collateral: Some(collateral()),
            pool: pool(&protocol),
            depth: 1,
            boxes: Some(1),
            merge: vec![],
            again: false,
            own: vec![],
            collateral_pool: Some(ada_pool_ref(5_000_000)),
            collateral_boxes: strangers(0xa5, 3),
            collateral_reserve: false,
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert!(result.collateral_tail.is_none());
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "mix", "back"]);
    let back_bytes = hex::decode(&result.txs[2].tx_cbor).unwrap();
    assert!(spends(
        &MultiEraTx::decode(&back_bytes).unwrap(),
        [2; 32],
        1
    ));
}

/// Chunk 51, t1f#7: the collateral goes only into a pool of 5 ₳ boxes of ADA,
/// whatever pool a request names: a verified pool of 20 ₳ boxes the session
/// could pay for takes none of it, and it comes back with the rest. (A 10 ₳
/// one is a copy of the classic pool's value, refused before it's read.)
#[test]
fn the_collateral_goes_into_no_pool_but_one_of_5_ada_boxes() {
    let sk = Scalar::from(5_107u64);
    let at = session();
    let twenty = lovejoin::protocol_of(true, Some(&ada_pool_ref(20_000_000))).unwrap();
    let r = api::session_return(
        &accounts(),
        sk,
        api::SessionReturnRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: vec![
                row(1, 0, &at, 40_000_000, &[]),
                row(2, 1, &at, 5_000_000, &[]),
            ],
            merge: vec![],
            own: vec![],
            collateral_pool: Some(ada_pool_ref(20_000_000)),
            collateral_boxes: strangers_in(&twenty, 0xa7, 2),
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert!(r.tail.is_none(), "no tail into a pool of 20 ₳ boxes");
    let fee: u64 = r.fee.parse().unwrap();
    assert_eq!(r.lovelace, (45_000_000 - fee).to_string());
    assert!(spends(
        &MultiEraTx::decode(&hex::decode(&r.tx_cbor).unwrap()).unwrap(),
        [2; 32],
        1
    ));
}

#[test]
fn the_collateral_never_draws_a_box_its_chain_drew() {
    let sk = Scalar::from(4343u64);
    // A chain into the 5 ₳ pool itself, which its collateral's mix draws from too.
    let request = |others: Vec<UtxoResponse>| ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: holdings(),
        collateral: Some(collateral()),
        pool: others.clone(),
        depth: 1,
        boxes: Some(1),
        merge: vec![],
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: others,
        collateral_reserve: false,
        rewards: Default::default(),
    };
    let chain = |others| {
        lovejoin::chain_in(
            &accounts(),
            sk,
            request(others),
            Some(&ada_pool_ref(5_000_000)),
        )
        .unwrap()
    };
    // Three: the chain's mix takes two, which leaves one, too few for the collateral's.
    let three = chain(strangers(0xa6, 3));
    assert_eq!(three.boxes, 1);
    assert!(three.collateral_tail.is_none());
    // Four: it takes the other two.
    let others = strangers(0xa6, 4);
    let four = chain(others.clone());
    let tail = four.collateral_tail.clone().expect("the collateral's tail");
    let mixed = the_tail(&four.txs[2], &four.txs[3], &tail, &others, sk);
    let drew = |bytes: &[u8]| -> Vec<String> {
        let tx = MultiEraTx::decode(bytes).unwrap();
        others
            .iter()
            .filter(|r| {
                spends_ref(
                    &tx,
                    &OutRef {
                        tx_hash: r.tx_hash.clone(),
                        tx_index: r.tx_index,
                    },
                )
            })
            .map(|r| r.tx_hash.clone())
            .collect()
    };
    let chains = drew(&hex::decode(&four.txs[1].tx_cbor).unwrap());
    let tails = drew(&mixed);
    assert_eq!((chains.len(), tails.len()), (2, 2));
    assert!(tails.iter().all(|t| !chains.contains(t)));
}

#[test]
fn a_session_funded_for_its_collateral_counts_its_boxes_after_the_reserve() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(8484u64);
    let at = session();
    let reserve = seedelf_core::lovejoin::COLLATERAL_TAIL_RESERVE;
    let funded = seedelf_core::lovejoin::funding_for(1, 1, 10_000_000).unwrap() + reserve;
    let request = |reserved: bool| ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: vec![row(1, 0, &at, funded, &[]), row(2, 1, &at, 5_000_000, &[])],
        collateral: Some(collateral()),
        pool: pool(&protocol),
        depth: 1,
        boxes: None,
        merge: vec![],
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: strangers(0xa4, 2),
        collateral_reserve: reserved,
        rewards: Default::default(),
    };
    // One box, and the reserve pays for the collateral's mix and the sweep after it.
    let result = lovejoin::chain(&accounts(), sk, request(true)).unwrap();
    assert_eq!(result.boxes, 1);
    assert!(result.collateral_tail.is_some());
    // The plan counts the same way.
    let plan = |reserved: bool, lovelace: u64| {
        lovejoin::plan(
            &accounts(),
            PlanRequest {
                network: "preprod".into(),
                index: 0,
                utxos: vec![
                    row(1, 0, &at, lovelace, &[]),
                    row(2, 1, &at, 5_000_000, &[]),
                ],
                collateral: Some(collateral()),
                depth: 1,
                again: false,
                collateral_reserve: reserved,
            },
        )
        .unwrap()
        .boxes
    };
    let two = seedelf_core::lovejoin::funding_for(2, 1, 10_000_000).unwrap();
    assert_eq!(plan(false, two), 2);
    assert_eq!(plan(true, two), 1, "the reserve comes out first");
    assert_eq!(plan(true, two + reserve), 2);
}

#[test]
fn the_collateral_mix_is_built_again_from_what_the_chain_left() {
    let sk = Scalar::from(9595u64);
    let at = session();
    let pool = five();
    // The tail's deposit is on chain: the box at the pool, its change at the account.
    let boxed = our_box_rows(sk, 1, &pool).remove(0);
    let others = strangers(0xa5, 3);
    let mut rows = others.clone();
    rows.push(boxed.clone());
    let utxos = vec![
        row(0x31, 1, &at, 3_000_000, &[]),
        row(3, 0, &at, 2_000_000, &[(MIN_POLICY, "4d494e", 500)]),
    ];
    let request = |boxed: &UtxoResponse| lovejoin::CollateralMixRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: utxos.clone(),
        boxed: OutRef {
            tx_hash: boxed.tx_hash.clone(),
            tx_index: boxed.tx_index,
        },
        pool_ref: ada_pool_ref(5_000_000),
        pool: rows.clone(),
        own: vec![],
        rewards: Default::default(),
    };
    let result = lovejoin::collateral_mix(&accounts(), sk, request(&boxed)).unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["mix", "back"]);
    assert!(result.txs[0].giveme && result.txs[0].tail);
    let tail = result.collateral_tail.clone().unwrap();
    let mixed = hex::decode(&result.txs[0].tx_cbor).unwrap();
    let m = MultiEraTx::decode(&mixed).unwrap();
    assert!(spends_ref(&m, &tail.boxed));
    assert!(spends(&m, [0x31; 32], 1), "the deposit's change pays");
    assert_eq!(m.inputs().len(), 4);
    let made = eval::resolve_outputs(&mixed).unwrap();
    assert!(
        PoolBox::from_resolved(made[tail.leaf.tx_index as usize].clone(), &pool)
            .unwrap()
            .is_owned(&sk)
    );
    let seedelf = swept_after(&result.txs[1].tx_cbor, &mixed);
    assert_eq!(seedelf, result.returned.parse::<u64>().unwrap());
    let back_bytes = hex::decode(&result.txs[1].tx_cbor).unwrap();
    let back = MultiEraTx::decode(&back_bytes).unwrap();
    assert!(spends(&back, [3; 32], 0), "the rest comes back with it");

    // giveme.my's signature goes on beside the session's.
    let giveme = SecretKey::new(OsRng);
    let hash = seedelf_core::build::tx_id(&mixed).unwrap();
    let answer = json!({ "witness": format!("8258{}", hex::encode([0u8; 32])) + &hex::encode(giveme.sign(hash).as_ref()) });
    let finished = lovejoin::finish_with_collateral_key(
        FinishRequest {
            tx_cbor: result.txs[0].tx_cbor.clone(),
            collateral: answer,
        },
        giveme.public_key(),
    )
    .unwrap();
    assert_eq!(finished.tx_hash, result.txs[0].tx_hash);
    let signed_bytes = hex::decode(&finished.tx_cbor).unwrap();
    let signed = MultiEraTx::decode(&signed_bytes).unwrap();
    assert_eq!(signed.vkey_witnesses().len(), 2);

    // A stranger's box isn't the collateral's.
    let err = lovejoin::collateral_mix(&accounts(), sk, request(&others[0])).unwrap_err();
    assert!(err.to_string().contains("isn't this wallet's"), "{err}");
}

/// The session's payment key under a stake key of a stranger's choosing: an
/// address anyone can pay, which the session's key spends.
fn staked_by_a_stranger() -> String {
    let pallas_addresses::Address::Shelley(ours) = Address::from_bech32(&session()).unwrap() else {
        unreachable!("the session's base address")
    };
    pallas_addresses::Address::Shelley(pallas_addresses::ShelleyAddress::new(
        ours.network(),
        ours.payment().clone(),
        pallas_addresses::ShelleyDelegationPart::Key(pallas_crypto::hash::Hash::new([0x5a; 28])),
    ))
    .to_bech32()
    .unwrap()
}

/// Where a transaction's change goes: each output's address that isn't a script's.
fn change_addresses(tx_cbor: &str) -> Vec<String> {
    let bytes = hex::decode(tx_cbor).unwrap();
    MultiEraTx::decode(&bytes)
        .unwrap()
        .outputs()
        .iter()
        .map(|o| Address::from_bytes(&o.address().unwrap().to_vec()).unwrap())
        .filter(|a| !a.has_script())
        .map(|a| a.to_bech32().unwrap())
        .collect()
}

/// Chunk 51 (W1b's note, the part of lead#1 its verifier confirmed): a direct
/// return's tail sends its deposit's change and its mix's change where a
/// chain's change goes (`holdings_of`): the collateral's address, else one the
/// session's own transactions paid, never first a stranger's. Anyone can pay
/// the session's key under a stake key of their own, and a stranger's 5 ₳
/// there, listed first, was taken as the collateral, both changes sitting
/// under the stranger's stake key until the return swept them. The session's
/// own 5 ₳ (its funding's) is the collateral now, and its address comes before
/// that of a site's transaction the session's key signed, which a site may pay
/// under a stake key of its own.
#[test]
fn a_direct_returns_tail_keeps_its_change_at_the_sessions_own_address() {
    let sk = Scalar::from(51_001u64);
    let at = session();
    let stranger = row(0xef, 0, &staked_by_a_stranger(), 5_000_000, &[]);
    // The funding paid the account its amount and its 5 ₳ collateral.
    let (funding, site) = (0x11u8, 0x22u8);
    let cases = [
        (
            "its own 5 ₳ behind a stranger's and a site's",
            vec![
                stranger.clone(),
                row(site, 0, &staked_by_a_stranger(), 20_000_000, &[]),
                row(funding, 1, &at, 5_000_000, &[]),
            ],
        ),
        (
            "no 5 ₳ of its own",
            vec![stranger.clone(), row(funding, 0, &at, 20_000_000, &[])],
        ),
    ];
    for (case, utxos) in cases {
        let result = api::session_return(
            &accounts(),
            sk,
            api::SessionReturnRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos,
                merge: vec![],
                own: vec![hex::encode([funding; 32]), hex::encode([site; 32])],
                collateral_pool: Some(ada_pool_ref(5_000_000)),
                collateral_boxes: strangers(0xa8, 2),
                rewards: Default::default(),
            },
        )
        .unwrap();
        let tail = result.tail.as_ref().expect("the collateral's tail");
        assert_eq!(
            [
                change_addresses(&tail.txs[0].tx_cbor),
                change_addresses(&tail.txs[1].tx_cbor)
            ],
            [vec![at.clone()], vec![at.clone()]],
            "{case}: the deposit's change, then the mix's"
        );
    }
}

/// The same for the collateral's mix built again: its change goes to a UTxO
/// under the session's key that its own transactions paid, not to wherever the
/// UTxO paying its fee sits, which can be a stranger's larger one under the
/// session's key, nor to another key's.
#[test]
fn the_collateral_mix_built_again_keeps_its_change_at_the_sessions_own_address() {
    let sk = Scalar::from(9_696u64);
    let at = session();
    let elsewhere = CardanoAccount::from_phrase(PHRASE, 0)
        .unwrap()
        .base_address(true, Role::Receive, 0)
        .unwrap()
        .to_bech32()
        .unwrap();
    let boxed = our_box_rows(sk, 1, &five()).remove(0);
    let mut rows = strangers(0xa9, 3);
    rows.push(boxed.clone());
    // The tail's deposit is on chain: its change at the account, the session's own transaction's.
    let deposit = 0x31u8;
    let result = lovejoin::collateral_mix(
        &accounts(),
        sk,
        lovejoin::CollateralMixRequest {
            network: "preprod".into(),
            params: params(),
            index: 0,
            utxos: vec![
                row(deposit, 0, &elsewhere, 3_000_000, &[]),
                row(deposit, 1, &at, 3_000_000, &[]),
                row(0xef, 0, &staked_by_a_stranger(), 9_000_000, &[]),
            ],
            boxed: OutRef {
                tx_hash: boxed.tx_hash.clone(),
                tx_index: boxed.tx_index,
            },
            pool_ref: ada_pool_ref(5_000_000),
            pool: rows,
            own: vec![hex::encode([deposit; 32])],
            rewards: Default::default(),
        },
    )
    .unwrap();
    assert_eq!(result.txs[0].kind, "mix");
    assert_eq!(change_addresses(&result.txs[0].tx_cbor), vec![at]);
}

/// A direct return's collateral tail with nothing else at the account to pay
/// for it (a site's session whose site spent all but the reserve) is built
/// from `direct_tail_reserve` alone, at today's price of a byte and a dearer
/// one, where the chain's 1.5 ₳ never built it. A swap's is built from the
/// chain's 1.5 ₳ and what its 2 ₳ margin leaves after the order's fee, its
/// fill carrying the sweep's least: why a swap's funding keeps 1.5 ₳ (1.6.0's
/// release review, 323-rust#1).
#[test]
fn a_direct_returns_collateral_tail_is_paid_by_its_reserve_alone() {
    let sk = Scalar::from(6363u64);
    let at = session();
    let others = strangers(0xa7, 2);
    let chain_reserve = seedelf_core::lovejoin::COLLATERAL_TAIL_RESERVE;
    for (byte, sized) in [("4310", 2_800_000), ("6465", 3_600_000)] {
        let mut p = params();
        p["coins_per_utxo_size"] = json!(byte);
        let reserve = seedelf_core::lovejoin::direct_tail_reserve(
            &seedelf_koios::koios::ProtocolParameters::from_koios(&p).unwrap(),
        )
        .unwrap();
        let back = |utxos: Vec<UtxoResponse>| {
            api::session_return(
                &accounts(),
                sk,
                api::SessionReturnRequest {
                    network: "preprod".into(),
                    params: p.clone(),
                    index: 0,
                    utxos,
                    merge: vec![],
                    own: vec![],
                    collateral_pool: Some(ada_pool_ref(5_000_000)),
                    collateral_boxes: others.clone(),
                    rewards: Default::default(),
                },
            )
            .unwrap()
        };
        let alone = |lovelace: u64| {
            vec![
                row(1, 0, &at, lovelace, &[]),
                row(2, 1, &at, 5_000_000, &[]),
            ]
        };
        let result = back(alone(reserve));
        let tail = result
            .tail
            .as_ref()
            .unwrap_or_else(|| panic!("no tail built from {reserve} at {byte}"));
        let mixed = the_tail(&tail.txs[0], &tail.txs[1], &tail.tail, &others, sk);
        let seedelf = swept_after(&result.tx_cbor, &mixed);
        // What its deposit, its mix and the sweep don't spend comes back.
        let fees = tail.tail.fee.parse::<u64>().unwrap() + result.fee.parse::<u64>().unwrap();
        assert_eq!(seedelf, reserve - fees);
        assert!(
            back(alone(chain_reserve)).tail.is_none(),
            "the chain's reserve alone built a direct return's tail at {byte}"
        );
        // Priced from the parameters, and rounded up: the least that builds is
        // 2.663 ₳ at 4,310 lovelace a byte, 3.392 ₳ at 6,465.
        assert_eq!(reserve, sized, "at {byte}");
        // A swap's, back directly: the reserve and its margin less an order's
        // fee (0.2 to 0.4 ₳), its fill holding MIN.
        let swap = vec![
            row(1, 0, &at, chain_reserve + 2_000_000 - 400_000, &[]),
            row(2, 1, &at, 5_000_000, &[]),
            row(3, 0, &at, 2_000_000, &[(MIN_POLICY, "4d494e", 500)]),
        ];
        let result = back(swap);
        let tail = result
            .tail
            .as_ref()
            .unwrap_or_else(|| panic!("no tail for a swap's direct return at {byte}"));
        the_tail(&tail.txs[0], &tail.txs[1], &tail.tail, &others, sk);
    }
}

// ---------------------------------------------------------------------------
// The reward balance (chunk 43): what sits in each pool's mix_logic account
// ---------------------------------------------------------------------------

/// What a transaction withdraws: each reward account in hex, and its lovelace.
fn withdrawn(tx_cbor: &str) -> Vec<(String, u64)> {
    let bytes = hex::decode(tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&bytes).unwrap();
    tx.as_conway()
        .unwrap()
        .transaction_body
        .withdrawals
        .as_ref()
        .map(|w| {
            w.iter()
                .map(|(a, l)| (hex::encode(a.as_slice()), *l))
                .collect()
        })
        .unwrap_or_default()
}

/// `protocol`'s `mix_logic` reward account in hex, and `lovelace` from it.
fn from_account(protocol: &Protocol, lovelace: u64) -> Vec<(String, u64)> {
    vec![(
        hex::encode(seedelf_core::withdraw_zero::reward_account(
            &protocol.mix_logic_hash,
            true,
        )),
        lovelace,
    )]
}

/// A request's `rewards`, from `(pool, lovelace)` pairs.
fn rewards(balances: &[(&Protocol, u64)]) -> lovejoin::RewardsIn {
    let map: serde_json::Map<String, Value> = balances
        .iter()
        .map(|(p, l)| (hex::encode(p.mix_logic_hash), json!(l.to_string())))
        .collect();
    serde_json::from_value(Value::Object(map)).unwrap()
}

#[test]
fn a_chains_first_mix_in_each_pool_takes_its_balance_and_the_return_brings_it_back() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(8181u64);
    let others = strangers(0xa3, 3);
    let request = |rewards: lovejoin::RewardsIn| ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: holdings(),
        collateral: Some(collateral()),
        pool: pool(&protocol),
        depth: 1,
        boxes: Some(1),
        merge: vec![],
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: others.clone(),
        collateral_reserve: false,
        rewards,
    };
    let plain = lovejoin::chain(&accounts(), sk, request(Default::default())).unwrap();
    let lucky = lovejoin::chain(
        &accounts(),
        sk,
        request(rewards(&[(&protocol, 500_000_000), (&five(), 3_000_000)])),
    )
    .unwrap();
    let kinds: Vec<&str> = lucky.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "mix", "deposit", "mix", "back"]);
    // The chain's mix takes the classic pool's, the tail's mix the 5 ₳ pool's.
    assert!(withdrawn(&lucky.txs[0].tx_cbor).is_empty());
    assert_eq!(
        withdrawn(&lucky.txs[1].tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    assert_eq!(
        withdrawn(&lucky.txs[3].tx_cbor),
        from_account(&five(), 3_000_000)
    );
    for t in &plain.txs[1..4] {
        if t.kind == "mix" {
            assert_eq!(withdrawn(&t.tx_cbor)[0].1, 0);
        }
    }
    let tail = lucky
        .collateral_tail
        .clone()
        .expect("the collateral's tail");
    let mixed = the_tail(&lucky.txs[2], &lucky.txs[3], &tail, &others, sk);
    // The return sweeps it all into Seedelf, and `returned` counts it: what
    // went in and came out is the same but for what was taken.
    let seedelf = swept_after(&lucky.txs[4].tx_cbor, &mixed);
    assert_eq!(seedelf, lucky.returned.parse::<u64>().unwrap());
    let total = |r: &lovejoin::ChainResult| {
        r.returned.parse::<u64>().unwrap() + r.fees.parse::<u64>().unwrap()
    };
    assert_eq!(total(&lucky), total(&plain) + 503_000_000);
}

#[test]
fn a_tail_in_the_chains_own_pool_takes_nothing_once_the_chain_took_it() {
    let five = five();
    let sk = Scalar::from(8282u64);
    // Strangers' boxes for the chain's two draws and the tail's two.
    let others = strangers(0xa4, 4);
    let request = ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: holdings(),
        collateral: Some(collateral()),
        pool: others.clone(),
        depth: 1,
        boxes: Some(1),
        merge: vec![],
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: others.clone(),
        collateral_reserve: false,
        rewards: rewards(&[(&five, 3_000_000)]),
    };
    let result =
        lovejoin::chain_in(&accounts(), sk, request, Some(&ada_pool_ref(5_000_000))).unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["deposit", "mix", "deposit", "mix", "back"]);
    assert_eq!(
        withdrawn(&result.txs[1].tx_cbor),
        from_account(&five, 3_000_000)
    );
    assert_eq!(withdrawn(&result.txs[3].tx_cbor), from_account(&five, 0));
}

/// Across pools too: each pool's first mix takes its own balance, and the
/// collateral's tail, in a pool the chain mixed in, takes none, since the
/// chain and its tail share one `Rewards` (1.8.1's release review,
/// mutants#3).
#[test]
fn a_chain_across_pools_takes_each_pools_balance_once() {
    let protocol = Protocol::of(true).unwrap();
    let five = five();
    let sk = Scalar::from(8383u64);
    // Strangers' boxes for the 5 ₳ leg's draw and the tail's.
    let others = strangers(0xa8, 4);
    let request = ChainRequest {
        network: "preprod".into(),
        params: params(),
        index: 0,
        utxos: holdings(),
        collateral: Some(collateral()),
        pool: vec![],
        depth: 1,
        boxes: None,
        merge: vec![],
        again: false,
        own: vec![],
        collateral_pool: Some(ada_pool_ref(5_000_000)),
        collateral_boxes: others.clone(),
        collateral_reserve: false,
        rewards: rewards(&[(&protocol, 500_000_000), (&five, 3_000_000)]),
    };
    let across = lovejoin::Across {
        legs: vec![
            lovejoin::LegRequest {
                pool_ref: None,
                pool: pool(&protocol),
                most: Some(1),
            },
            lovejoin::LegRequest {
                pool_ref: Some(ada_pool_ref(5_000_000)),
                pool: others,
                most: Some(1),
            },
        ],
        fills: vec![],
        params: Some(params()),
    };
    let result = lovejoin::chain_across_pools(&accounts(), sk, request, &across, 3).unwrap();
    let kinds: Vec<&str> = result.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(
        kinds,
        vec!["deposit", "mix", "mix", "deposit", "mix", "back"]
    );
    assert_eq!(result.legs, vec![1, 1]);
    assert_eq!(
        withdrawn(&result.txs[1].tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    assert_eq!(
        withdrawn(&result.txs[2].tx_cbor),
        from_account(&five, 3_000_000)
    );
    assert!(result.txs[4].tail && result.txs[4].giveme);
    assert_eq!(withdrawn(&result.txs[4].tx_cbor), from_account(&five, 0));
}

/// A direct return's tail takes the 5 ₳ pool's balance into its mix's change,
/// and the return sweeps it into the private balance (1.8.1's release
/// review, money#2).
#[test]
fn a_direct_returns_tail_takes_the_balance_and_the_return_brings_it_back() {
    let five = five();
    let sk = Scalar::from(6464u64);
    let at = session();
    let others = strangers(0xa9, 2);
    let back = |rewards: lovejoin::RewardsIn| {
        api::session_return(
            &accounts(),
            sk,
            api::SessionReturnRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos: vec![
                    row(1, 0, &at, 20_000_000, &[]),
                    row(2, 1, &at, 5_000_000, &[]),
                ],
                merge: vec![],
                own: vec![],
                collateral_pool: Some(ada_pool_ref(5_000_000)),
                collateral_boxes: others.clone(),
                rewards,
            },
        )
        .unwrap()
    };
    let fees = |r: &api::SessionReturnResult| {
        r.fee.parse::<u64>().unwrap() + r.tail.as_ref().unwrap().tail.fee.parse::<u64>().unwrap()
    };
    let plain = back(Default::default());
    let lucky = back(rewards(&[(&five, 500_000_000)]));
    let tail = lucky.tail.as_ref().expect("the collateral's tail");
    let mixed = the_tail(&tail.txs[0], &tail.txs[1], &tail.tail, &others, sk);
    assert!(withdrawn(&tail.txs[0].tx_cbor).is_empty());
    assert_eq!(
        withdrawn(&tail.txs[1].tx_cbor),
        from_account(&five, 500_000_000)
    );
    let seedelf = swept_after(&lucky.tx_cbor, &mixed);
    assert_eq!(seedelf, 20_000_000 + 500_000_000 - fees(&lucky));
    assert_eq!(lucky.lovelace, seedelf.to_string());
    let total = |r: &api::SessionReturnResult| r.lovelace.parse::<u64>().unwrap() + fees(r);
    assert_eq!(total(&lucky), total(&plain) + 500_000_000);
}

/// The collateral's mix built again takes the balance too, and the return
/// after it sweeps it (1.8.1's release review, money#2).
#[test]
fn the_collateral_mix_built_again_takes_the_balance_and_its_return_brings_it_back() {
    let five = five();
    let sk = Scalar::from(9696u64);
    let at = session();
    let boxed = our_box_rows(sk, 1, &five).remove(0);
    let mut rows = strangers(0xaa, 3);
    rows.push(boxed.clone());
    let build = |rewards: lovejoin::RewardsIn| {
        lovejoin::collateral_mix(
            &accounts(),
            sk,
            lovejoin::CollateralMixRequest {
                network: "preprod".into(),
                params: params(),
                index: 0,
                utxos: vec![row(0x31, 1, &at, 3_000_000, &[])],
                boxed: OutRef {
                    tx_hash: boxed.tx_hash.clone(),
                    tx_index: boxed.tx_index,
                },
                pool_ref: ada_pool_ref(5_000_000),
                pool: rows.clone(),
                own: vec![],
                rewards,
            },
        )
        .unwrap()
    };
    let plain = build(Default::default());
    let lucky = build(rewards(&[(&five, 500_000_000)]));
    assert_eq!(
        withdrawn(&lucky.txs[0].tx_cbor),
        from_account(&five, 500_000_000)
    );
    let mixed = hex::decode(&lucky.txs[0].tx_cbor).unwrap();
    let seedelf = swept_after(&lucky.txs[1].tx_cbor, &mixed);
    assert_eq!(seedelf, lucky.returned.parse::<u64>().unwrap());
    let fees: u64 = lucky.fees.parse().unwrap();
    assert_eq!(seedelf, 3_000_000 + 500_000_000 - fees);
    let total = |r: &lovejoin::ChainResult| {
        r.returned.parse::<u64>().unwrap() + r.fees.parse::<u64>().unwrap()
    };
    assert_eq!(total(&lucky), total(&plain) + 500_000_000);
}

#[test]
fn a_public_chain_leaves_the_balance_it_took_in_the_account() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(2468u64);
    let build = |rewards: lovejoin::RewardsIn| {
        lovejoin::chain_from_account(
            &public,
            sk,
            AccountChainRequest {
                network: "preprod".into(),
                params: params(),
                utxos: vec![
                    public_utxo(0x51, Role::Receive, 1, 15_000_000),
                    public_utxo(0x52, Role::Change, 0, 12_000_000),
                ],
                collateral: Some(public_utxo(0x55, Role::Receive, 0, 5_000_000)),
                pool: pool(&protocol),
                depth: 1,
                boxes: 2,
                rewards,
            },
        )
        .unwrap()
    };
    let plain = build(Default::default());
    let lucky = build(rewards(&[(&protocol, 500_000_000)]));
    // Two mixes: the first takes it, the second withdraws 0.
    assert_eq!(
        withdrawn(&lucky.txs[1].tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    assert_eq!(withdrawn(&lucky.txs[2].tx_cbor), from_account(&protocol, 0));
    let total = |r: &lovejoin::ChainResult| {
        r.returned.parse::<u64>().unwrap() + r.fees.parse::<u64>().unwrap()
    };
    assert_eq!(total(&lucky), total(&plain) + 500_000_000);
}

/// Mixing the wallet's boxes again from the public account: its first mix
/// takes the balance, and the change that stays in the account carries it
/// (1.8.1's release review, mutants#3).
#[test]
fn mixing_again_from_the_public_account_leaves_the_balance_it_took_there() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(2468u64);
    let mut every = pool(&protocol);
    every.extend(our_box_rows(sk, 2, &protocol));
    let funded = seedelf_core::lovejoin::again_funding(2, 1);
    let build = |rewards: lovejoin::RewardsIn| {
        lovejoin::again_from_account(
            &public,
            sk,
            AccountChainRequest {
                network: "preprod".into(),
                params: params(),
                utxos: vec![public_utxo(0x61, Role::Receive, 4, funded + 1_000_000)],
                collateral: Some(public_utxo(0x5d, Role::Receive, 7, 5_000_000)),
                pool: every.clone(),
                depth: 1,
                boxes: 2,
                rewards,
            },
        )
        .unwrap()
    };
    let plain = build(Default::default());
    let lucky = build(rewards(&[(&protocol, 500_000_000)]));
    let kinds: Vec<&str> = lucky.txs.iter().map(|t| t.kind.as_str()).collect();
    assert_eq!(kinds, vec!["mix", "mix"]);
    assert_eq!(
        withdrawn(&lucky.txs[0].tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    assert_eq!(withdrawn(&lucky.txs[1].tx_cbor), from_account(&protocol, 0));
    let total = |r: &lovejoin::ChainResult| {
        r.returned.parse::<u64>().unwrap() + r.fees.parse::<u64>().unwrap()
    };
    assert_eq!(total(&lucky), total(&plain) + 500_000_000);
}

#[test]
fn a_box_comes_back_with_the_pools_balance_in_its_register() {
    let protocol = Protocol::of(true).unwrap();
    let sk = Scalar::from(9393u64);
    let mut rows = our_box_rows(sk, 1, &protocol);
    rows.extend(pool(&protocol));
    let built = lovejoin::withdraw(
        sk,
        WithdrawRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            pool: rows,
            box_ref: None,
            rewards: rewards(&[(&protocol, 500_000_000)]),
        },
    )
    .unwrap();
    assert_eq!(
        withdrawn(&built.tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    let fee: u64 = built.fee.parse().unwrap();
    assert_eq!(
        built.lovelace.parse::<u64>().unwrap(),
        10_000_000 + 500_000_000 - fee
    );
}

/// A box brought back paid by the public account, or by the private balance:
/// its register takes the pool's balance either way (1.8.1's release review,
/// mutants#3).
#[test]
fn a_box_brought_back_paid_takes_the_pools_balance_into_its_register() {
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(9494u64);
    let mut rows = our_box_rows(sk, 1, &protocol);
    rows.extend(pool(&protocol));

    let paying = public_utxo(0x71, Role::Receive, 2, 12_000_000);
    let paid = lovejoin::withdraw_paid_in(
        &public,
        sk,
        lovejoin::WithdrawPaidRequest {
            network: "preprod".into(),
            params: params(),
            pool: rows.clone(),
            box_ref: None,
            utxos: vec![paying.clone()],
            collateral: public_utxo(0x7c, Role::Receive, 0, 5_000_000),
            rewards: rewards(&[(&protocol, 500_000_000)]),
        },
        None,
    )
    .unwrap();
    assert_eq!(
        withdrawn(&paid.tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    // The box's 10 ₳ and the balance, with nothing to make up: the account
    // pays the fee alone.
    assert_eq!(paid.lovelace, (10_000_000 + 500_000_000).to_string());
    assert_eq!(paid.paid, paid.fee);
    // Signed by the paying UTxO's key and the collateral's, its fee pays for
    // both.
    let signed = hex::decode(&paid.tx_cbor).unwrap();
    assert_eq!(
        MultiEraTx::decode(&signed).unwrap().vkey_witnesses().len(),
        2
    );
    let mut spent = rows.clone();
    spent.push(paying.utxo);
    each_pays_the_ledgers_minimum([&paid.tx_cbor], &spent, &protocol);

    let private = lovejoin::withdraw_private_in(
        sk,
        lovejoin::WithdrawPrivateRequest {
            own_collateral: None,
            network: "preprod".into(),
            params: params(),
            pool: rows,
            box_ref: None,
            utxos: vec![funding_change(sk)],
            rewards: rewards(&[(&protocol, 500_000_000)]),
        },
        None,
    )
    .unwrap();
    assert_eq!(
        withdrawn(&private.tx_cbor),
        from_account(&protocol, 500_000_000)
    );
    let fee: u64 = private.fee.parse().unwrap();
    assert_eq!(
        private.lovelace.parse::<u64>().unwrap(),
        10_000_000 + 12_000_000 + 500_000_000 - fee
    );
}

/// Chunk 58: a box brought back with the public account's set-aside collateral in place of giveme.my's, paid by the
/// box or by a private UTxO. The account's 5 ₳ goes up and comes back less 3/2 of the fee, giveme.my's key is no
/// required signer, and, signed, each pays the ledger's minimum. A box's own way back is signed by the account's key
/// as it's built, with no one-time key to bind a later signature to; a private UTxO's at Send, by
/// `signScriptSpendOwn`, as any Seedelf spend with the account's collateral.
#[test]
fn a_box_comes_back_with_the_accounts_collateral_in_place_of_givemes() {
    use pallas_crypto::hash::{Hash, Hasher};
    use pallas_crypto::key::ed25519::{PublicKey, Signature};
    let protocol = Protocol::of(true).unwrap();
    let public = CardanoAccount::from_phrase(PHRASE, 0).unwrap();
    let sk = Scalar::from(9595u64);
    let mut rows = our_box_rows(sk, 1, &protocol);
    rows.extend(pool(&protocol));
    let own = public_utxo(0x5a, Role::Receive, 0, 5_000_000);
    let set_aside = (Hash::new([0x5a; 32]), 0u64);
    let puts_it_up = |tx_cbor: &str, fee: &str| {
        let bytes = hex::decode(tx_cbor).unwrap();
        let (collateral, inputs) = seedelf_core::build::collateral_and_inputs(&bytes).unwrap();
        assert_eq!(collateral, vec![set_aside]);
        assert!(!inputs.contains(&set_aside));
        let giveme = Hash::new(seedelf_core::constants::COLLATERAL_HASH);
        assert!(
            !seedelf_core::build::required_signers(&bytes)
                .unwrap()
                .contains(&giveme)
        );
        let fee: u64 = fee.parse().unwrap();
        let tx = MultiEraTx::decode(&bytes).unwrap();
        let back = tx.collateral_return().unwrap();
        assert_eq!(
            back.address().unwrap().to_bech32().unwrap(),
            own.utxo.address
        );
        assert_eq!(back.value().coin(), 5_000_000 - fee * 3 / 2);
    };
    let request = || WithdrawRequest {
        own_collateral: Some(own.clone()),
        network: "preprod".into(),
        params: params(),
        pool: rows.clone(),
        box_ref: None,
        rewards: Default::default(),
    };

    let boxed = lovejoin::withdraw_own_in(&public, sk, request(), None).unwrap();
    puts_it_up(&boxed.tx_cbor, &boxed.fee);
    assert_eq!(
        boxed.lovelace.parse::<u64>().unwrap(),
        10_000_000 - boxed.fee.parse::<u64>().unwrap()
    );
    // Signed already, by the account's key at the collateral's path alone: ready to submit.
    let bytes = hex::decode(&boxed.tx_cbor).unwrap();
    let tx = MultiEraTx::decode(&bytes).unwrap();
    let [w] = tx.vkey_witnesses() else {
        panic!("one signature")
    };
    let key: [u8; 32] = w.vkey.to_vec().try_into().unwrap();
    let sig: [u8; 64] = w.signature.to_vec().try_into().unwrap();
    assert_eq!(
        Hasher::<224>::hash(&key),
        public.key_hash(Role::Receive, 0).unwrap()
    );
    assert!(PublicKey::from(key).verify(tx.hash(), &Signature::from(sig)));
    each_pays_the_ledgers_minimum([&boxed.tx_cbor], &rows, &protocol);
    // Never handed back unsigned for a signature later, and never under another key's path.
    let err = lovejoin::withdraw_in(sk, request(), None)
        .unwrap_err()
        .to_string();
    assert!(err.contains("withdraw_own_in"), "{err}");
    let mut wrong = request();
    wrong.own_collateral.as_mut().unwrap().index = 1;
    let err = lovejoin::withdraw_own_in(&public, sk, wrong, None)
        .unwrap_err()
        .to_string();
    assert!(
        err.contains("is not under the account's payment key"),
        "{err}"
    );

    let paying = funding_change(sk);
    let private = lovejoin::withdraw_private_in(
        sk,
        lovejoin::WithdrawPrivateRequest {
            own_collateral: Some(own.clone()),
            network: "preprod".into(),
            params: params(),
            pool: rows.clone(),
            box_ref: None,
            utxos: vec![paying.clone()],
            rewards: Default::default(),
        },
        None,
    )
    .unwrap();
    puts_it_up(&private.tx_cbor, &private.fee);
    let signed = api::sign_script_spend_own(
        sk,
        &public,
        api::SignOwnRequest {
            network: "preprod".into(),
            tx_cbor: private.tx_cbor.clone(),
            seed: private.seed.clone(),
            collateral: own,
        },
    )
    .unwrap();
    assert_eq!(signed.tx_hash, private.tx_hash);
    let mut spent = rows;
    spent.push(paying);
    each_pays_the_ledgers_minimum([&signed.tx_cbor], &spent, &protocol);
}

#[test]
fn a_reward_balance_is_read_in_words_or_refused() {
    let read = |v: Value| {
        serde_json::from_value::<lovejoin::RewardsIn>(v)
            .unwrap()
            .read()
    };
    let hash = hex::encode([0x42; 28]);
    // None, or 0, is what every request built before.
    assert_eq!(
        read(json!({})).unwrap(),
        seedelf_core::lovejoin::Rewards::none()
    );
    assert_eq!(
        read(json!({ hash.clone(): "0" })).unwrap(),
        seedelf_core::lovejoin::Rewards::none()
    );
    let err = read(json!({ "abcd": "1" })).unwrap_err().to_string();
    assert!(err.contains("isn't a script's hash"), "{err}");
    for amount in ["-1", "1.5", "18446744073709551616", ""] {
        let err = read(json!({ hash.clone(): amount }))
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("isn't a whole number of lovelace"),
            "{amount}: {err}"
        );
    }
}

#[test]
fn a_pools_mix_logic_and_its_reward_account_are_named() {
    let classic = lovejoin::mix_logic(
        lovejoin::MixLogicRequest {
            network: "preprod".into(),
        },
        None,
    )
    .unwrap();
    let protocol = Protocol::of(true).unwrap();
    assert_eq!(classic.hash, hex::encode(protocol.mix_logic_hash));
    let account = Address::from_bech32(&classic.stake).unwrap();
    assert!(classic.stake.starts_with("stake_test1"));
    assert_eq!(
        account.to_vec(),
        seedelf_core::withdraw_zero::reward_account(&protocol.mix_logic_hash, true)
    );
    let pool = lovejoin::mix_logic(
        lovejoin::MixLogicRequest {
            network: "preprod".into(),
        },
        Some(&ada_pool_ref(5_000_000)),
    )
    .unwrap();
    assert_eq!(pool.hash, hex::encode(five().mix_logic_hash));
    let mainnet = lovejoin::mix_logic(
        lovejoin::MixLogicRequest {
            network: "mainnet".into(),
        },
        None,
    )
    .unwrap();
    assert_eq!(
        mainnet.hash,
        hex::encode(Protocol::of(false).unwrap().mix_logic_hash)
    );
    assert!(mainnet.stake.starts_with("stake1"));
}
