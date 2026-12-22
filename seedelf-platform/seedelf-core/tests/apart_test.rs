//! Coin selection keeping histories apart, when merging is the only way
//! (independent review M6, L39, L40): a payment the CLI's order pays is
//! never refused for having too many small UTxOs ahead of the boxes, merging
//! follows the purpose's order, and money with no history is kept apart by
//! the transaction that made it once the extension says so.

use pallas_addresses::{
    Address, Network, PaymentKeyHash, ShelleyAddress, ShelleyDelegationPart, ShelleyPaymentPart,
};
use pallas_crypto::hash::{Hash, Hasher};
use pallas_crypto::key::ed25519::SecretKey;
use pallas_txbuilder::Output;
use pallas_wallet::PrivateKey;
use rand_core::OsRng;
use seedelf_core::address::wallet_contract;
use seedelf_core::assets::{Asset, Assets};
use seedelf_core::build::{
    self, AddressPayment, Chain, Class, Histories, Origin, Payment, Purpose,
};
use seedelf_core::constants::get_config;
use seedelf_core::transaction::calculate_min_required_utxo;
use seedelf_crypto::register::Register;
use seedelf_crypto::schnorr::random_scalar;
use seedelf_koios::koios::{Asset as KoiosAsset, InlineDatum, ProtocolParameters, UtxoResponse};
use serde_json::{Value, json};

const TOKEN_POLICY: &str = "c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0";
/// About what a box back from Lovejoin brings: 10 ₳ less the withdraw's fee.
const BOX: u64 = 9_710_000;
const ADA: u64 = 1_000_000;

fn chain() -> Chain {
    let rows: Value = serde_json::from_str(include_str!("fixtures/epoch_params.json")).unwrap();
    Chain {
        params: ProtocolParameters::from_koios(&rows[0]).unwrap(),
        network_flag: true,
        config: get_config(1, true).unwrap(),
    }
}

struct World {
    chain: Chain,
    owner: Register,
    wallet: Address,
    signer: Hash<28>,
}

fn world() -> World {
    let chain = chain();
    let key = SecretKey::new(OsRng);
    World {
        wallet: wallet_contract(true, chain.config.contract.wallet_contract_hash),
        chain,
        owner: Register::create(random_scalar()).unwrap(),
        signer: Hasher::<224>::hash(PrivateKey::from(key).public_key().as_ref()),
    }
}

/// A wallet-contract UTxO owned by `w`, made by the transaction `[a, b; 32]`
/// (two bytes, so a test can make hundreds), as Koios returns it.
fn owned(w: &World, a: u8, b: u8, lovelace: u64, tokens: &[(&str, u64)]) -> UtxoResponse {
    let register = w.owner.clone().rerandomize().unwrap();
    let mut hash = [a; 32];
    hash[31] = b;
    UtxoResponse {
        tx_hash: hex::encode(hash),
        tx_index: 0,
        address: w.wallet.to_bech32().unwrap(),
        value: lovelace.to_string(),
        payment_cred: hex::encode(w.chain.config.contract.wallet_contract_hash),
        inline_datum: Some(InlineDatum {
            bytes: hex::encode(register.to_vec().unwrap()),
            value: json!({
                "constructor": 0,
                "fields": [{"bytes": register.generator}, {"bytes": register.public_value}]
            }),
        }),
        asset_list: Some(
            tokens
                .iter()
                .map(|(name, quantity)| KoiosAsset {
                    decimals: 0,
                    quantity: quantity.to_string(),
                    policy_id: TOKEN_POLICY.to_string(),
                    asset_name: hex::encode(name),
                    fingerprint: String::new(),
                })
                .collect(),
        ),
        ..Default::default()
    }
}

fn class(id: &str, origin: Origin) -> Class {
    Class {
        id: id.into(),
        origin,
    }
}

/// Each UTxO its own received payment, as the extension classes them.
fn received(u: &UtxoResponse) -> Class {
    class(&format!("received:{}", u.tx_hash), Origin::Received)
}

fn a_box(u: &UtxoResponse) -> Class {
    class(&format!("box:{}", u.tx_hash), Origin::Lovejoin)
}

fn histories(purpose: Purpose, utxos: &[(&UtxoResponse, Class)]) -> Histories {
    utxos.iter().fold(Histories::new(purpose), |h, (u, c)| {
        h.with(&u.tx_hash, u.tx_index, c.clone())
    })
}

fn key_address() -> Address {
    ShelleyAddress::new(
        Network::Testnet,
        ShelleyPaymentPart::Key(PaymentKeyHash::new([7; 28])),
        ShelleyDelegationPart::Null,
    )
    .into()
}

fn pay(lovelace: u64) -> Vec<AddressPayment> {
    vec![AddressPayment {
        to: key_address(),
        lovelace,
        tokens: Assets::new(),
    }]
}

#[test]
fn a_send_preserves_the_larger_history_and_avoids_incidental_tokens() {
    let w = world();
    let small = owned(&w, 1, 0, 4 * ADA, &[]);
    let sibling = owned(&w, 2, 0, 10 * ADA, &[]);
    let other = owned(&w, 3, 0, 6 * ADA, &[]);
    let h = histories(
        Purpose::Pay,
        &[
            (&small, received(&small)),
            (&sibling, received(&small)),
            (&other, received(&other)),
        ],
    );
    let outputs = pay(2 * ADA);
    for available in [
        [small.clone(), sibling.clone(), other.clone()],
        [other.clone(), sibling.clone(), small.clone()],
    ] {
        let (guarded, blind) = both(&w, &available, &h, &outputs);
        let spend = guarded.unwrap();
        assert_eq!(
            outpoints(&spend.inputs()),
            outpoints(std::slice::from_ref(&other))
        );
        assert_eq!(
            outpoints(&blind.unwrap().inputs()),
            outpoints(std::slice::from_ref(&sibling))
        );
        let estimate = spend.estimate().unwrap();
        assert_eq!(
            estimate.change_lovelace + estimate.fee.total + 2 * ADA,
            6 * ADA
        );
    }
    let bundled = owned(&w, 4, 0, 5 * ADA, &[("nft", 1)]);
    let h = histories(
        Purpose::Pay,
        &[(&bundled, received(&bundled)), (&other, received(&other))],
    );
    let spend = both(&w, &[bundled, other.clone()], &h, &outputs).0.unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&[other]));
    assert!(spend.estimate().unwrap().change_tokens.is_empty());
}

#[test]
fn graph_links_across_an_unspent_bridge_beat_largest_first() {
    let w = world();
    let a = owned(&w, 1, 0, 9 * ADA, &[]);
    let b = owned(&w, 2, 0, 8 * ADA, &[]);
    let c = owned(&w, 3, 0, 7 * ADA, &[]);
    let bridge = owned(&w, 4, 0, 2 * ADA, &[]);
    let h = histories(
        Purpose::Pay,
        &[
            (&a, class("received:a", Origin::Received)),
            (&b, class("received:b", Origin::Received)),
            (&c, class("received:c", Origin::Received)),
            (
                &bridge,
                class("received:a+received:c+change:x", Origin::Change),
            ),
        ],
    );
    let available = [a.clone(), b, c.clone(), bridge];
    // a+b joins b to two other sources. a+c is already public through
    // the unspent change. The two received inputs still appear in review.
    let spend = both(&w, &available, &h, &pay(13 * ADA)).0.unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&[a, c]));
    assert_eq!(h.merged(&spend.inputs()).len(), 2);
    let draft = spend.estimate().unwrap();
    assert_eq!(draft.change_lovelace + draft.fee.total + 13 * ADA, 16 * ADA);
}

#[test]
fn reviews_that_would_add_a_class_do_not_use_up_the_six_builds() {
    let w = world();
    // A's two outputs cover the payment. B also covers it with fewer event
    // links. The four C outputs are connected but have distinct review
    // classes. All six pairs from C score ahead of B and fail the class cap.
    let rows = [
        (
            8,
            "change:a1+change:a2+change:a3+change:a4+change:a5+change:a6+received:a",
        ),
        (
            8,
            "change:a1+change:a2+change:a3+change:a4+change:a5+change:a6+received:a",
        ),
        (
            7,
            "change:b1+change:b2+change:b3+change:b4+change:b5+received:b",
        ),
        (
            7,
            "change:b1+change:b2+change:b3+change:b4+change:b5+received:b",
        ),
        (6, "change:c1+received:c"),
        (6, "change:c2+received:c"),
        (6, "change:c3+received:c"),
        (6, "change:c4+received:c"),
    ];
    let mut h = Histories::new(Purpose::Pay);
    let mut available = Vec::new();
    for (i, (ada, id)) in rows.into_iter().enumerate() {
        let u = owned(&w, i as u8, 0, ada * ADA, &[]);
        h = h.with(&u.tx_hash, u.tx_index, class(id, Origin::Change));
        available.push(u);
    }
    let spend = both(&w, &available, &h, &pay(10 * ADA)).0.unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&available[2..4]));
    assert_eq!(h.ties(&spend.inputs()), 0);
}

#[test]
fn an_equal_score_never_prefers_two_independent_histories_to_one() {
    let w = world();
    // Both choices have zero new source pairs and three event links.
    // A+B are already linked. C and D are separate change events with
    // no recorded source. A merge mustn't look like a zero balance.
    let a = owned(&w, 1, 0, 8 * ADA, &[]);
    let b = owned(&w, 2, 0, 8 * ADA, &[]);
    let c = owned(&w, 3, 0, 6 * ADA, &[]);
    let d = owned(&w, 4, 0, 6 * ADA, &[]);
    let h = histories(
        Purpose::Pay,
        &[
            (&a, class("change:a+received:x", Origin::Change)),
            (&b, class("change:b+received:x", Origin::Change)),
            (&c, class("change:c", Origin::Change)),
            (&d, class("change:d", Origin::Change)),
        ],
    );
    let rows = [a, b, c, d];
    let spend = both(&w, &rows, &h, &pay(10 * ADA)).0.unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&rows[..2]));
}

#[test]
fn missing_history_does_not_link_change_from_separate_spends() {
    let w = world();
    let rows = [
        owned(&w, 1, 0, 8 * ADA, &[]),
        owned(&w, 2, 0, 8 * ADA, &[]),
        owned(&w, 3, 0, 6 * ADA, &[]),
        owned(&w, 4, 0, 6 * ADA, &[]),
    ];
    // A and B share a receipt. C and D each spent money whose history
    // was unavailable. Only a specific common source links C and D.
    for (source, expected) in [("unknown", 0..2), ("unknown:x", 2..4)] {
        let h = histories(
            Purpose::Pay,
            &[
                (&rows[0], class("change:a+received:x", Origin::Change)),
                (&rows[1], class("change:b+received:x", Origin::Change)),
                (
                    &rows[2],
                    class(&format!("change:c+{source}"), Origin::Change),
                ),
                (
                    &rows[3],
                    class(&format!("change:d+{source}"), Origin::Change),
                ),
            ],
        );
        let spend = both(&w, &rows, &h, &pay(10 * ADA)).0.unwrap();
        assert_eq!(
            outpoints(&spend.inputs()),
            outpoints(&rows[expected]),
            "{source}"
        );
    }
}

#[test]
fn a_token_top_up_uses_a_receipt_already_linked_to_that_session() {
    let w = world();
    let holder = owned(&w, 1, 0, 2 * ADA, &[("tok", 5)]);
    let independent = owned(&w, 2, 0, 10 * ADA, &[]);
    let linked = owned(&w, 3, 0, 12 * ADA, &[]);
    // The earlier funding's change can't pay, but links the 12 ADA
    // receipt to session 3. Its history matters even when left alone.
    let change = owned(&w, 4, 0, 2 * ADA, &[]);
    let rows = [holder, independent, linked, change];
    let prior = class(
        &format!("received:{}+session:3", rows[2].tx_hash),
        Origin::Session,
    );
    for (session, companion) in [("session:3", 2), ("session:4", 1)] {
        let h = histories(
            Purpose::Fund {
                session: Some(session.into()),
            },
            &[
                (&rows[0], received(&rows[0])),
                (&rows[1], received(&rows[1])),
                (&rows[2], received(&rows[2])),
                (&rows[3], prior.clone()),
            ],
        );
        let spend = both(&w, &rows, &h, &funding(3 * ADA, token("tok", 5)))
            .0
            .unwrap();
        assert_eq!(
            outpoints(&spend.inputs()),
            outpoints(&[rows[0].clone(), rows[companion].clone()]),
            "{session}"
        );
        assert!(spend.estimate().unwrap().change_tokens.is_empty());
    }
}

#[test]
fn a_token_send_returns_exactly_the_change_that_fits() {
    use pallas_traverse::MultiEraTx;

    let w = world();
    let mut payments = pay(2 * ADA);
    payments[0].tokens = token("A", 1);
    for kinds in [20u8, 21] {
        // Sending A leaves either a full change output or one more token
        // than fits in it. Price the boundary with the actual output builder.
        let names: Vec<_> = (b'A'..=b'A' + kinds).map(|n| vec![n]).collect();
        let mut u = holding_names(owned(&w, 1, 0, 15 * ADA, &[]), &names);
        let h = histories(Purpose::Pay, &[(&u, received(&u))]);
        let send = |row: &UtxoResponse| {
            build::sweep_many_apart(
                &w.chain,
                std::slice::from_ref(row),
                &h,
                &payments,
                &w.owner,
                w.signer,
            )
        };
        let draft = send(&u).unwrap().estimate().unwrap();
        let least = build::minimum_deposit(&w.chain.params, &draft.change_tokens).unwrap();
        let exact = 2 * ADA + draft.fee.total + least;
        u.value = exact.to_string();
        let built = send(&u).unwrap().estimate().unwrap();
        assert_eq!(built.change_lovelace, least);
        assert_eq!(built.change_outputs, usize::from(kinds).div_ceil(20));
        let tx = MultiEraTx::decode(&built.tx.tx_bytes.0).unwrap();
        assert_eq!(tx.fee(), Some(draft.fee.total));
        let mut returned = Vec::new();
        let mut paid = Vec::new();
        let mut total = 0;
        for output in tx.outputs() {
            total += output.value().coin();
            let tokens = if output.address().unwrap() == key_address() {
                assert_eq!(output.value().coin(), 2 * ADA);
                &mut paid
            } else {
                assert_eq!(output.address().unwrap(), w.wallet);
                &mut returned
            };
            for policy in output.value().assets() {
                assert_eq!(hex::encode(*policy.policy()), TOKEN_POLICY);
                for a in policy.assets() {
                    assert_eq!(a.output_coin(), Some(1));
                    tokens.push(a.name().to_vec());
                }
            }
        }
        returned.sort();
        assert_eq!(paid, names[..1]);
        assert_eq!(returned, names[1..]);
        assert_eq!(total + built.fee.total, exact);

        u.value = (exact - 1).to_string();
        assert!(build::is_short(&send(&u).err().unwrap()));
    }
}

#[test]
fn a_costlier_draft_does_not_displace_a_working_payment() {
    let w = world();
    let small = owned(&w, 1, 0, 4 * ADA, &[]);
    let sibling = owned(&w, 2, 0, 8 * ADA, &[]);
    let mut other = owned(&w, 3, 0, 5 * ADA, &[]);
    other.tx_index = 24; // A wider index costs an extra byte.
    let h = histories(
        Purpose::Pay,
        &[
            (&small, received(&small)),
            (&sibling, received(&small)),
            (&other, received(&other)),
        ],
    );
    let spend = both(&w, &[small.clone(), sibling, other], &h, &pay(2 * ADA))
        .0
        .unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&[small]));
}

#[test]
fn a_fragmented_wallet_prices_up_to_six_alternatives_and_keeps_a_fallback() {
    let w = world();
    let first = owned(&w, 1, 0, 4 * ADA, &[]);
    let other = owned(&w, 2, 0, 6 * ADA, &[]);
    for wider in [5, 6] {
        let mut available = vec![first.clone(), other.clone()];
        let mut h = histories(
            Purpose::Pay,
            &[(&first, received(&first)), (&other, received(&other))],
        );
        for i in 1..=32 {
            let sibling = owned(&w, 1, i, 10 * ADA, &[]);
            h = h.with(&sibling.tx_hash, sibling.tx_index, received(&first));
            available.push(sibling);
        }
        // Each of these distinct histories would be better than the
        // 6 ADA one, but the wider index raises the estimated fee.
        for i in 0..wider {
            let mut u = owned(&w, 3, i, 5 * ADA, &[]);
            u.tx_index = 24;
            h = h.with(&u.tx_hash, u.tx_index, received(&u));
            available.push(u);
        }
        let spend = both(&w, &available, &h, &pay(2 * ADA)).0.unwrap();
        let expected = if wider == 5 { &other } else { &first };
        assert_eq!(
            outpoints(&spend.inputs()),
            outpoints(std::slice::from_ref(expected))
        );
    }
}

/// A session's funding: `lovelace` and `tokens`, and its 5 ₳ collateral.
fn funding(lovelace: u64, tokens: Assets) -> Vec<AddressPayment> {
    vec![
        AddressPayment {
            to: key_address(),
            lovelace,
            tokens,
        },
        AddressPayment {
            to: key_address(),
            lovelace: 5 * ADA,
            tokens: Assets::new(),
        },
    ]
}

fn token(name: &str, amount: u64) -> Assets {
    Assets::new()
        .add(Asset::new(TOKEN_POLICY.to_string(), hex::encode(name), amount).unwrap())
        .unwrap()
}

fn same(a: &UtxoResponse, b: &UtxoResponse) -> bool {
    a.tx_hash == b.tx_hash && a.tx_index == b.tx_index
}

/// How many of `boxes` `spent` spends.
fn boxes_in(boxes: &[UtxoResponse], spent: &[UtxoResponse]) -> usize {
    spent
        .iter()
        .filter(|u| boxes.iter().any(|b| same(b, u)))
        .count()
}

fn outpoints(utxos: &[UtxoResponse]) -> Vec<String> {
    let mut v: Vec<String> = utxos
        .iter()
        .map(|u| format!("{}#{}", u.tx_hash, u.tx_index))
        .collect();
    v.sort();
    v
}

/// What paying `payments` from `available` spends, by the extension's
/// classes and by the CLI's order.
fn both(
    w: &World,
    available: &[UtxoResponse],
    h: &Histories,
    payments: &[AddressPayment],
) -> (
    anyhow::Result<build::ScriptSpend>,
    anyhow::Result<build::ScriptSpend>,
) {
    (
        build::sweep_many_apart(&w.chain, available, h, payments, &w.owner, w.signer),
        build::sweep_many(&w.chain, available, payments, &w.owner, w.signer),
    )
}

/// 30 received payments of 1.5 ₳ and 5 boxes: the small ones come first in
/// the history's order, and 27 of them are more computation than a
/// transaction may use (independent review M6). What pays then spends as few
/// boxes as it can, one more at a time, where the CLI's order spends them
/// all.
#[test]
fn many_small_utxos_ahead_of_the_boxes_never_block_what_the_cli_order_pays() {
    let w = world();
    let small: Vec<UtxoResponse> = (0..30)
        .map(|i| owned(&w, 0x30, i, 1_500_000, &[]))
        .collect();
    let boxes: Vec<UtxoResponse> = (0..5).map(|i| owned(&w, 0xb0, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = small.iter().chain(&boxes).cloned().collect();
    let mut known: Vec<(&UtxoResponse, Class)> = small.iter().map(|u| (u, received(u))).collect();
    known.extend(boxes.iter().map(|u| (u, a_box(u))));

    for purpose in [Purpose::Pay, Purpose::Mint, Purpose::Fund { session: None }] {
        let h = histories(purpose.clone(), &known);
        // 40 ₳: the CLI's order pays with the 5 boxes, the largest.
        let (apart, blind) = both(&w, &available, &h, &pay(40 * ADA));
        assert_eq!(outpoints(&blind.unwrap().inputs()), outpoints(&boxes));
        let spent = apart
            .unwrap_or_else(|e| panic!("{purpose:?}: {e}"))
            .inputs();
        // One box and the most small ones a transaction takes are short:
        // two boxes, and the small ones that make up the rest.
        assert_eq!(boxes_in(&boxes, &spent), 2, "{purpose:?}");
        assert!(spent.len() <= 22, "{purpose:?}: {} inputs", spent.len());
        // And it says what it merged: each is a history of its own.
        assert_eq!(h.merged(&spent).len(), spent.len());

        // 35 ₳: one box pays with the small ones, where the CLI's order
        // spends four.
        let (apart, blind) = both(&w, &available, &h, &pay(35 * ADA));
        assert_eq!(boxes_in(&boxes, &blind.unwrap().inputs()), 4);
        let spent = apart
            .unwrap_or_else(|e| panic!("{purpose:?}: {e}"))
            .inputs();
        assert_eq!(boxes_in(&boxes, &spent), 1, "{purpose:?}");
    }
}

/// The same with a token in each small UTxO: they're merged before a second
/// box is, as pure ADA is, where the CLI's order spends the five
/// (independent review M6).
#[test]
fn token_utxos_are_merged_before_a_second_box_when_merging_fails() {
    let w = world();
    let small: Vec<UtxoResponse> = (0..24)
        .map(|i| owned(&w, 0x31, i, 1_700_000, &[("nft", 1)]))
        .collect();
    let boxes: Vec<UtxoResponse> = (0..5).map(|i| owned(&w, 0xb1, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = small.iter().chain(&boxes).cloned().collect();
    let mut known: Vec<(&UtxoResponse, Class)> = small.iter().map(|u| (u, received(u))).collect();
    known.extend(boxes.iter().map(|u| (u, a_box(u))));
    let h = histories(Purpose::Pay, &known);
    let (apart, blind) = both(&w, &available, &h, &pay(40 * ADA));
    assert_eq!(outpoints(&blind.unwrap().inputs()), outpoints(&boxes));
    let spent = apart.unwrap().inputs();
    assert_eq!(boxes_in(&boxes, &spent), 1);
    assert!(spent.len() <= 22, "{} inputs", spent.len());
}

/// When the purpose's order runs into the limit, merging pays as it did
/// before the purpose's order came in: here own pure ADA and the one large
/// payment, no box, where the next order would take all three
/// (independent review M6, L39).
#[test]
fn a_failed_purpose_order_pays_as_merging_did_before_it() {
    let w = world();
    // The user's own money, which a Send takes first: 10 ₳ in 1 ₳ UTxOs and
    // 15 of 1.2 ₳, each holding an NFT; a received payment of 35 ₳ holding
    // one; three boxes.
    let own_ada: Vec<UtxoResponse> = (0..10).map(|i| owned(&w, 0x34, i, ADA, &[])).collect();
    let own_nfts: Vec<UtxoResponse> = (0..15)
        .map(|i| owned(&w, 0x35, i, 1_200_000, &[("own", 1)]))
        .collect();
    let rec = owned(&w, 0x36, 0, 35 * ADA, &[("rec", 1)]);
    let boxes: Vec<UtxoResponse> = (0..3).map(|i| owned(&w, 0xb4, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = own_ada
        .iter()
        .chain(&own_nfts)
        .chain(std::slice::from_ref(&rec))
        .chain(&boxes)
        .cloned()
        .collect();
    let mut known: Vec<(&UtxoResponse, Class)> = own_ada
        .iter()
        .chain(&own_nfts)
        .map(|u| (u, class("public", Origin::Own)))
        .collect();
    known.push((&rec, received(&rec)));
    known.extend(boxes.iter().map(|u| (u, a_box(u))));
    let h = histories(Purpose::Pay, &known);
    let spent =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(38 * ADA), &w.owner, w.signer)
            .unwrap()
            .inputs();
    let before: Vec<UtxoResponse> = own_ada.iter().chain([&rec]).cloned().collect();
    assert_eq!(outpoints(&spent), outpoints(&before));
    assert_eq!(boxes_in(&boxes, &spent), 0);
}

/// Many small UTxOs of the user's own, and two received payments holding
/// an NFT each: when the small ones run into the limit, the two payments
/// pay alone, never tying the user's money to boxes (independent review M6).
#[test]
fn received_token_utxos_pay_before_any_box_when_small_ones_hit_the_limit() {
    let w = world();
    let own: Vec<UtxoResponse> = (0..30).map(|i| owned(&w, 0x37, i, ADA, &[])).collect();
    let nfts: Vec<UtxoResponse> = (0..2)
        .map(|i| owned(&w, 0x38, i, 20 * ADA, &[("nft", 1)]))
        .collect();
    let boxes: Vec<UtxoResponse> = (0..5).map(|i| owned(&w, 0xb5, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = own.iter().chain(&nfts).chain(&boxes).cloned().collect();
    let mut known: Vec<(&UtxoResponse, Class)> = own
        .iter()
        .map(|u| (u, class("public", Origin::Own)))
        .collect();
    known.extend(nfts.iter().map(|u| (u, received(u))));
    known.extend(boxes.iter().map(|u| (u, a_box(u))));
    let h = histories(Purpose::Pay, &known);
    let spent =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(35 * ADA), &w.owner, w.signer)
            .unwrap()
            .inputs();
    assert_eq!(outpoints(&spent), outpoints(&nfts));
}

/// A stranger's UTxO whose tokens make any transaction spending it too large
/// is left for the boxes, and costs no box more than paying without it
/// needs (independent review M6).
#[test]
fn a_token_utxo_too_large_to_merge_is_left_for_the_fewest_boxes() {
    let w = world();
    let names: Vec<String> = (0..400).map(|i| format!("{i:032}")).collect();
    let tokens: Vec<(&str, u64)> = names.iter().map(|n| (n.as_str(), 1)).collect();
    let junk = owned(&w, 0x39, 0, 200 * ADA, &tokens);
    let boxes: Vec<UtxoResponse> = (0..5).map(|i| owned(&w, 0xb6, i, BOX, &[])).collect();
    for (small, lovelace, want_boxes) in [(30, 35 * ADA, 2), (10, 30 * ADA, 3)] {
        let own: Vec<UtxoResponse> = (0..small).map(|i| owned(&w, 0x3a, i, ADA, &[])).collect();
        let available: Vec<UtxoResponse> =
            own.iter().chain([&junk]).chain(&boxes).cloned().collect();
        let mut known: Vec<(&UtxoResponse, Class)> = own
            .iter()
            .map(|u| (u, class("public", Origin::Own)))
            .collect();
        known.push((&junk, received(&junk)));
        known.extend(boxes.iter().map(|u| (u, a_box(u))));
        let h = histories(Purpose::Pay, &known);
        let spent =
            build::sweep_many_apart(&w.chain, &available, &h, &pay(lovelace), &w.owner, w.signer)
                .unwrap_or_else(|e| panic!("{small}: {e}"))
                .inputs();
        assert!(!spent.iter().any(|u| same(u, &junk)), "{small}");
        assert_eq!(boxes_in(&boxes, &spent), want_boxes, "{small}");
    }
}

/// When the purpose's order runs into the limit, the largest pure ADA of the
/// allowed tiers goes first, and the boxes still wait (independent review M6).
#[test]
fn a_failed_merge_tries_the_largest_first_before_the_boxes() {
    let w = world();
    // 25 ₳ of the user's own in 1 ₳ UTxOs, which a Send takes first, and two
    // received payments of 20 ₳.
    let own: Vec<UtxoResponse> = (0..25).map(|i| owned(&w, 0x32, i, ADA, &[])).collect();
    let big: Vec<UtxoResponse> = (0..2).map(|i| owned(&w, 0x42, i, 20 * ADA, &[])).collect();
    let boxes: Vec<UtxoResponse> = (0..3).map(|i| owned(&w, 0xb2, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = own.iter().chain(&big).chain(&boxes).cloned().collect();
    let mut known: Vec<(&UtxoResponse, Class)> = own
        .iter()
        .map(|u| (u, class("public", Origin::Own)))
        .collect();
    known.extend(big.iter().map(|u| (u, received(u))));
    known.extend(boxes.iter().map(|u| (u, a_box(u))));
    let h = histories(Purpose::Pay, &known);
    let (apart, blind) = both(&w, &available, &h, &pay(45 * ADA));
    let spent = apart.unwrap().inputs();
    // No box: both payments and as few of the 1 ₳ UTxOs as pay.
    assert!(spent.len() <= 12, "{} inputs", spent.len());
    for b in &big {
        assert!(outpoints(&spent).contains(&format!("{}#0", b.tx_hash)));
    }
    assert!(
        !spent
            .iter()
            .any(|u| boxes.iter().any(|b| b.tx_hash == u.tx_hash))
    );
    // The CLI's order would have taken a box.
    assert!(
        blind
            .unwrap()
            .inputs()
            .iter()
            .any(|u| u.value == BOX.to_string())
    );
}

/// More than everything can pay stays "not enough", and more inputs than a
/// transaction can spend, in every order, still says so.
#[test]
fn what_no_order_pays_is_still_refused() {
    let w = world();
    let small: Vec<UtxoResponse> = (0..30)
        .map(|i| owned(&w, 0x33, i, 1_500_000, &[]))
        .collect();
    let known: Vec<(&UtxoResponse, Class)> = small.iter().map(|u| (u, received(u))).collect();
    let h = histories(Purpose::Pay, &known);
    let e = build::sweep_many_apart(&w.chain, &small, &h, &pay(100 * ADA), &w.owner, w.signer)
        .err()
        .unwrap();
    assert!(e.to_string().contains("Not enough ADA"), "{e}");
    // 40 ₳ from 1.5 ₳ UTxOs needs 27 of them: too many for any order.
    let e = build::sweep_many_apart(&w.chain, &small, &h, &pay(40 * ADA), &w.owner, w.signer)
        .err()
        .unwrap();
    assert!(e.to_string().contains("more computation"), "{e}");
    // Typed, so a payment can go as several transactions instead (the web wallet's split).
    assert!(build::is_too_many(&e), "{e}");
    assert!(!build::is_short(&e));
}

/// `u` holding one each of the tokens named `names` (raw bytes), as a
/// stranger's payment of them comes.
fn holding_names(mut u: UtxoResponse, names: &[Vec<u8>]) -> UtxoResponse {
    u.asset_list = Some(
        names
            .iter()
            .map(|name| KoiosAsset {
                decimals: 0,
                quantity: "1".to_string(),
                policy_id: TOKEN_POLICY.to_string(),
                asset_name: hex::encode(name),
                fingerprint: String::new(),
            })
            .collect(),
    );
    u
}

/// The least the ledger takes for an output at the contract's address holding
/// one each of `names` under an inline register: what a stranger pays the
/// Seedelf with them at the least.
fn least_on_chain(w: &World, names: &[Vec<u8>]) -> u64 {
    let policy: [u8; 28] = hex::decode(TOKEN_POLICY).unwrap().try_into().unwrap();
    let register = w.owner.clone().rerandomize().unwrap();
    let mut output =
        Output::new(w.wallet.clone(), 5_000_000).set_inline_datum(register.to_vec().unwrap());
    for name in names {
        output = output
            .add_asset(Hash::new(policy), name.clone(), 1)
            .unwrap();
    }
    calculate_min_required_utxo(output, &w.chain.params).unwrap()
}

/// Chunk 51, r2a#2: a UTxO whose tokens need more change than it holds costs
/// more than it adds. With one, everything together is short while fewer UTxOs
/// pay, so a short order grown whole no longer ends the search (it did, on
/// "short with everything is short in any order", independent review M6): the
/// orders after it run, the CLI's own among them, so what the CLI's order pays
/// is paid. Here a stranger's 200 tokens at their least on chain, received; 20
/// ₳ made private; two boxes back from Lovejoin; and 35 ₳ made public.
#[test]
fn a_bundle_that_costs_more_than_it_adds_never_stops_what_the_clis_order_pays() {
    let w = world();
    let names: Vec<Vec<u8>> = (0..200u16).map(|i| vec![i as u8]).collect();
    let o1 = owned(&w, 0x01, 0, 20 * ADA, &[]);
    let b1 = owned(&w, 0xb0, 0, BOX, &[]);
    let b2 = owned(&w, 0xb0, 1, BOX, &[]);
    let d = holding_names(owned(&w, 0xd0, 0, least_on_chain(&w, &names), &[]), &names);
    let available = vec![o1.clone(), b1.clone(), b2.clone(), d.clone()];
    let h = histories(
        Purpose::Pay,
        &[
            (&o1, class("public", Origin::Own)),
            (&b1, a_box(&b1)),
            (&b2, a_box(&b2)),
            (&d, received(&d)),
        ],
    );

    // Its tokens back as change, 20 an output, need more than it holds.
    let tokens = names.iter().fold(Assets::new(), |all, n| {
        all.add(Asset::new(TOKEN_POLICY.to_string(), hex::encode(n), 1).unwrap())
            .unwrap()
    });
    let held: u64 = d.value.parse().unwrap();
    assert!(build::minimum_deposit(&w.chain.params, &tokens).unwrap() > held);
    // So all four together are short, and the money made private and the two
    // boxes pay, with change of ADA alone: the CLI's order spends just those.
    let payment = pay(35 * ADA);
    let all = build::sweep_many_from(&w.chain, &available, &payment, &w.owner, w.signer)
        .unwrap()
        .estimate()
        .err()
        .expect("all four together are short");
    assert!(build::is_short(&all), "{all}");
    let paying = vec![o1.clone(), b1.clone(), b2.clone()];
    let blind = build::sweep_many(&w.chain, &available, &payment, &w.owner, w.signer).unwrap();
    assert_eq!(outpoints(&blind.inputs()), outpoints(&paying));
    assert!(blind.estimate().unwrap().change_tokens.is_empty());

    // Keeping histories apart pays it too: the only set that does.
    let spent = build::sweep_many_apart(&w.chain, &available, &h, &payment, &w.owner, w.signer)
        .unwrap_or_else(|e| panic!("refused what the CLI's order pays: {e}"))
        .inputs();
    assert_eq!(outpoints(&spent), outpoints(&paying));

    // What nothing pays is still refused as short, after every order: 39.3 ₳
    // is more than the three pay with the fee, and the four are short.
    let e = build::sweep_many_apart(
        &w.chain,
        &available,
        &h,
        &pay(39_300_000),
        &w.owner,
        w.signer,
    )
    .err()
    .expect("nothing pays 39.3 ₳");
    assert!(build::is_short(&e), "{e}");
    assert!(build::sweep_many(&w.chain, &available, &pay(39_300_000), &w.owner, w.signer).is_err());
}

/// Chunk 51, r2tests#5 (r2a#2's other half), as r2a#3 leaves it. Short with
/// everything is refused as short, whatever another order ran into, as when the
/// search ended there: a caller moves on only on a shortfall (the web wallet's
/// build_transfer and withdraw try with more), and splits a payment in parts on
/// one too large. Here 20 ₳ of the user's own and a bundle of 200 tokens at its
/// least on chain made public too, and a stranger's pile of 400 tokens with 200
/// ₳, which makes any transaction spending it too large. The purpose's order
/// took the bundle before the pile and was short at every step, so the payment
/// was refused as short. The bundle adds less than nothing, so every order now
/// takes it last, after the ADA and the pile, which pay but are too large: the
/// refusal is their size, and the web wallet goes on to parts. With such a UTxO
/// last, an order is short whole only where every choice is short, so this
/// rule now matters only for rows no honest index gives.
#[test]
fn a_payment_only_too_large_isnt_called_short_for_a_utxo_that_adds_less_than_nothing() {
    let w = world();
    let a = owned(&w, 0x01, 0, 20 * ADA, &[]);
    let names: Vec<Vec<u8>> = (0..200u16).map(|i| vec![i as u8]).collect();
    let bundle = holding_names(owned(&w, 0xd0, 0, least_on_chain(&w, &names), &[]), &names);
    let pile_names: Vec<String> = (0..400).map(|i| format!("{i:032}")).collect();
    let pile_tokens: Vec<(&str, u64)> = pile_names.iter().map(|n| (n.as_str(), 1)).collect();
    let pile = owned(&w, 0x39, 0, 200 * ADA, &pile_tokens);
    let available = vec![a.clone(), bundle.clone(), pile.clone()];
    let h = histories(
        Purpose::Pay,
        &[
            (&a, class("public", Origin::Own)),
            (&bundle, class("public", Origin::Own)),
            (&pile, received(&pile)),
        ],
    );

    // What the change needs for the pile's tokens, and for them with the
    // bundle's: the bundle costs more than it adds beside the pile too.
    let assets = |u: &UtxoResponse| {
        u.asset_list.iter().flatten().fold(Assets::new(), |all, t| {
            all.add(Asset::new(t.policy_id.clone(), t.asset_name.clone(), 1).unwrap())
                .unwrap()
        })
    };
    let pile_least = build::minimum_deposit(&w.chain.params, &assets(&pile)).unwrap();
    let both_least = build::minimum_deposit(
        &w.chain.params,
        &assets(&pile).merge(assets(&bundle)).unwrap(),
    )
    .unwrap();
    let held: u64 = bundle.value.parse().unwrap();
    let cost = both_least - pile_least - held;
    assert!(cost > 2 * ADA, "{cost}");
    assert!(build::adds(&w.chain.params, &bundle).unwrap() < 0);
    // So the user's ADA and the pile pay with half of that to spare, and all
    // three are short by the other half.
    let payment = pay(20 * ADA + 200 * ADA - pile_least - cost / 2);
    let all = build::sweep_many_from(&w.chain, &available, &payment, &w.owner, w.signer)
        .unwrap()
        .estimate()
        .err()
        .expect("all three together are short");
    assert!(build::is_short(&all), "{all}");
    let paying = [a.clone(), pile.clone()];
    let large = build::sweep_many_from(&w.chain, &paying, &payment, &w.owner, w.signer)
        .unwrap()
        .estimate()
        .err()
        .expect("the ADA and the pile are too large");
    assert!(build::is_too_large(&large), "{large}");

    let e = build::sweep_many_apart(&w.chain, &available, &h, &payment, &w.owner, w.signer)
        .err()
        .expect("nothing pays in one transaction");
    assert!(build::is_too_large(&e), "{e}");
    assert!(!build::is_short(&e), "{e}");
}

/// Chunk 51, r2a#3 (its verifier's test, kept as stranger_token_pile_test.rs): a UTxO whose
/// tokens need more change than it holds adds less than nothing (`build::adds`:
/// its ADA less what its tokens need back in the Seedelf balance, 20 to an
/// output), so every order takes it after everything else, boxes included. A
/// stranger's 200 tokens at their least on chain (received, 4.07 ₳), 20 ₳ made
/// private and four boxes back from Lovejoin, and 35 ₳ made public: the
/// purpose's order put the payment received ahead of the boxes and spent all
/// six, holding back 14.5 ₳ of the user's own ADA as the least of the
/// stranger's tokens in 10 outputs, and merging four boxes where two pay. A
/// session's funding ranks received money higher still, and did the same.
#[test]
fn a_utxo_that_adds_less_than_nothing_is_spent_after_everything_else() {
    let w = world();
    let names: Vec<Vec<u8>> = (0..200u16).map(|i| vec![i as u8]).collect();
    let o1 = owned(&w, 0x01, 0, 20 * ADA, &[]);
    let d = holding_names(owned(&w, 0xd0, 0, least_on_chain(&w, &names), &[]), &names);
    let boxes: Vec<UtxoResponse> = (0..4).map(|i| owned(&w, 0xb0, i, BOX, &[])).collect();
    let available: Vec<UtxoResponse> = [o1.clone(), d.clone()]
        .into_iter()
        .chain(boxes.iter().cloned())
        .collect();
    let mut known = vec![(&o1, class("public", Origin::Own)), (&d, received(&d))];
    known.extend(boxes.iter().map(|b| (b, a_box(b))));
    assert!(build::adds(&w.chain.params, &d).unwrap() < 0);
    assert_eq!(
        build::adds(&w.chain.params, &o1).unwrap(),
        i128::from(20 * ADA)
    );

    for (purpose, payment) in [
        (Purpose::Pay, pay(35 * ADA)),
        (
            Purpose::Fund { session: None },
            funding(30 * ADA, Assets::new()),
        ),
    ] {
        let h = histories(purpose.clone(), &known);
        let spend = build::sweep_many_apart(&w.chain, &available, &h, &payment, &w.owner, w.signer)
            .unwrap_or_else(|e| panic!("{purpose:?}: {e}"));
        let spent = spend.inputs();
        // The money made private and two boxes pay it, with change of ADA alone.
        assert!(!spent.iter().any(|u| same(u, &d)), "{purpose:?}");
        assert!(spent.iter().any(|u| same(u, &o1)), "{purpose:?}");
        assert_eq!(boxes_in(&boxes, &spent), 2, "{purpose:?}");
        let built = spend.estimate().unwrap();
        assert!(built.change_tokens.is_empty(), "{purpose:?}");
    }

    // Still spent where its tokens are sent: it holds them.
    let one: Vec<AddressPayment> = vec![AddressPayment {
        to: key_address(),
        lovelace: 30 * ADA,
        tokens: Assets::new()
            .add(Asset::new(TOKEN_POLICY.to_string(), hex::encode([7u8]), 1).unwrap())
            .unwrap(),
    }];
    let spent = build::sweep_many_apart(
        &w.chain,
        &available,
        &histories(Purpose::Pay, &known),
        &one,
        &w.owner,
        w.signer,
    )
    .unwrap()
    .inputs();
    assert!(spent.iter().any(|u| same(u, &d)));
}

/// Chunk 51, r2a#3, the CLI's order (nothing known of any UTxO's history, a
/// restored wallet's too): ADA alone first, then UTxOs holding tokens, the
/// most ADA first, so a stranger's pile at more ADA than a UTxO holding one
/// token came before it. With the pile, no set paid what 20 ₳ and that UTxO
/// pay, and the payment was refused; keeping histories apart, the same. Now
/// the pile comes last in both.
#[test]
fn the_clis_order_takes_a_utxo_that_adds_less_than_nothing_last() {
    let w = world();
    let names: Vec<Vec<u8>> = (0..200u16).map(|i| vec![i as u8]).collect();
    let o1 = owned(&w, 0x01, 0, 20 * ADA, &[]);
    let one_token = owned(&w, 0x02, 0, 3 * ADA, &[("nft", 1)]);
    let d = holding_names(owned(&w, 0xd0, 0, least_on_chain(&w, &names), &[]), &names);
    assert!(d.value.parse::<u64>().unwrap() > 3 * ADA);
    let available = vec![o1.clone(), d.clone(), one_token.clone()];
    let payment = pay(21 * ADA);
    let paying = vec![o1.clone(), one_token.clone()];
    build::sweep_many_from(&w.chain, &paying, &payment, &w.owner, w.signer)
        .unwrap()
        .estimate()
        .expect("20 ₳ and the UTxO holding one token pay 21 ₳");

    let blind = build::sweep_many(&w.chain, &available, &payment, &w.owner, w.signer)
        .unwrap_or_else(|e| panic!("the CLI's order refused what two UTxOs pay: {e}"));
    assert_eq!(outpoints(&blind.inputs()), outpoints(&paying));

    let h = histories(
        Purpose::Pay,
        &[
            (&o1, class("public", Origin::Own)),
            (&d, received(&d)),
            (&one_token, received(&one_token)),
        ],
    );
    let apart = build::sweep_many_apart(&w.chain, &available, &h, &payment, &w.owner, w.signer)
        .unwrap_or_else(|e| panic!("keeping histories apart refused what two UTxOs pay: {e}"));
    assert_eq!(outpoints(&apart.inputs()), outpoints(&paying));
}

/// Merging follows the purpose's order, not the size alone (independent
/// review L39).
#[test]
fn merging_takes_the_purposes_order_first() {
    let w = world();
    // A Send no single UTxO pays: own money first, then received.
    let own = owned(&w, 0x01, 0, 30 * ADA, &[]);
    let rec = owned(&w, 0x02, 0, 45 * ADA, &[]);
    let other = owned(&w, 0x03, 0, 30 * ADA, &[]);
    let available = [own.clone(), rec.clone(), other.clone()];
    let h = histories(
        Purpose::Pay,
        &[
            (&own, class("public", Origin::Own)),
            (&rec, received(&rec)),
            (&other, class("session:4", Origin::Session)),
        ],
    );
    // Before, the 45 ₳ received payment went first, as the largest.
    let spend =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(50 * ADA), &w.owner, w.signer)
            .unwrap();
    assert_eq!(
        outpoints(&spend.inputs()),
        outpoints(&[own.clone(), other.clone()])
    );
}

/// With a token sent, its UTxO and one UTxO of another class, by the
/// purpose's order, before three histories (independent review L39).
#[test]
fn a_token_send_merges_one_more_history_by_the_purposes_order() {
    let w = world();
    let tok = owned(&w, 0x01, 0, 2 * ADA, &[("tok", 5)]);
    let moved_in = owned(&w, 0x02, 0, 500 * ADA, &[]);
    let rec = owned(&w, 0x03, 0, 100 * ADA, &[]);
    let available = [tok.clone(), moved_in.clone(), rec.clone()];
    let of = [
        (&tok, received(&tok)),
        (&moved_in, class("public", Origin::Own)),
        (&rec, received(&rec)),
    ];

    // A swap's funding takes received money: the 100 ₳, never the move-in.
    let h = histories(Purpose::Fund { session: None }, &of);
    let spend = build::sweep_many_apart(
        &w.chain,
        &available,
        &h,
        &funding(50 * ADA, token("tok", 5)),
        &w.owner,
        w.signer,
    )
    .unwrap();
    assert_eq!(
        outpoints(&spend.inputs()),
        outpoints(&[tok.clone(), rec.clone()])
    );

    // A Send takes the user's own money first.
    let h = histories(Purpose::Pay, &of);
    let payment = Payment {
        register: Register::create(random_scalar())
            .unwrap()
            .rerandomize()
            .unwrap(),
        lovelace: 20 * ADA,
        tokens: token("tok", 5),
    };
    let spend =
        build::transfer_apart(&w.chain, &available, &h, &[payment], &w.owner, w.signer).unwrap();
    assert_eq!(
        outpoints(&spend.inputs()),
        outpoints(&[tok.clone(), moved_in.clone()])
    );

    // Two histories rather than more: its UTxO and the move-in, when each of
    // the received payments is short alone.
    let smalls: Vec<UtxoResponse> = (0..3).map(|i| owned(&w, 0x04, i, 4 * ADA, &[])).collect();
    let available: Vec<UtxoResponse> = [tok.clone(), moved_in.clone()]
        .into_iter()
        .chain(smalls.iter().cloned())
        .collect();
    let mut known = vec![
        (&tok, received(&tok)),
        (&moved_in, class("public", Origin::Own)),
    ];
    known.extend(smalls.iter().map(|u| (u, received(u))));
    let h = histories(Purpose::Fund { session: None }, &known);
    let spend = build::sweep_many_apart(
        &w.chain,
        &available,
        &h,
        &funding(3 * ADA, token("tok", 5)),
        &w.owner,
        w.signer,
    )
    .unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&[tok, moved_in]));
}

/// The extension gives money with no history a class per transaction once
/// something else's history is known (independent review L40): two such are
/// kept apart like two payments received, and merging them is said. With
/// nothing known, however they're named, it picks as the CLI does.
#[test]
fn unknown_money_of_different_transactions_is_kept_apart_once_anything_is_known() {
    let w = world();
    let aged: Vec<UtxoResponse> = (0..2).map(|i| owned(&w, 0x0a, i, BOX, &[])).collect();
    let own = owned(&w, 0x01, 0, 10 * ADA, &[]);
    let rec = owned(&w, 0x02, 0, 10 * ADA, &[]);
    let available: Vec<UtxoResponse> = aged
        .iter()
        .cloned()
        .chain([own.clone(), rec.clone()])
        .collect();
    let unknown = |u: &UtxoResponse| class(&format!("unknown:{}", u.tx_hash), Origin::Unknown);

    // One "unknown" class: step 2 spends the two together, and nothing is merged.
    let mut one: Vec<(&UtxoResponse, Class)> =
        vec![(&own, class("public", Origin::Own)), (&rec, received(&rec))];
    let h = histories(Purpose::Pay, &one);
    let spend =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(15 * ADA), &w.owner, w.signer)
            .unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&aged));
    assert!(h.merged(&spend.inputs()).is_empty());

    // One class each: they're two histories, merged no sooner than the rest, and said.
    one.extend(aged.iter().map(|u| (u, unknown(u))));
    let h = histories(Purpose::Pay, &one);
    let spend =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(15 * ADA), &w.owner, w.signer)
            .unwrap();
    assert_eq!(
        outpoints(&spend.inputs()),
        outpoints(&[own.clone(), rec.clone()])
    );
    let only_aged =
        build::sweep_many_apart(&w.chain, &aged, &h, &pay(15 * ADA), &w.owner, w.signer).unwrap();
    assert_eq!(h.merged(&only_aged.inputs()).len(), 2);

    // Nothing known, one class a transaction or none: the CLI's inputs.
    let blind =
        build::sweep_many(&w.chain, &available, &pay(15 * ADA), &w.owner, w.signer).unwrap();
    let named: Vec<(&UtxoResponse, Class)> = available.iter().map(|u| (u, unknown(u))).collect();
    let h = histories(Purpose::Pay, &named);
    let spend =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(15 * ADA), &w.owner, w.signer)
            .unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&blind.inputs()));
}

/// A session's funding change carries what paid for it, a box say, with the
/// session's history (independent review L41): selection still takes it as
/// the session's money, never as a box.
#[test]
fn a_funding_change_carrying_a_box_is_still_the_sessions_money() {
    let w = world();
    let change = owned(&w, 0x01, 0, 20 * ADA, &[]);
    let rec = owned(&w, 0x02, 0, 20 * ADA, &[]);
    let later_box = owned(&w, 0x03, 0, 30 * ADA, &[]);
    let available = [change.clone(), rec.clone(), later_box.clone()];
    let of = |purpose: Purpose| {
        histories(
            purpose,
            &[
                (
                    &change,
                    class(
                        &format!("box:{}+session:3", "0a".repeat(32)),
                        Origin::Session,
                    ),
                ),
                (&rec, received(&rec)),
                (&later_box, a_box(&later_box)),
            ],
        )
    };
    let fund = |purpose: Purpose| {
        let spend = build::sweep_many_apart(
            &w.chain,
            &available,
            &of(purpose),
            &funding(5 * ADA, Assets::new()),
            &w.owner,
            w.signer,
        )
        .unwrap();
        outpoints(&spend.inputs())
    };
    // Session 3's top-up takes what its funding left first.
    let top_up = Purpose::Fund {
        session: Some("session:3".into()),
    };
    assert_eq!(fund(top_up), outpoints(std::slice::from_ref(&change)));
    // Another session's funding takes received money, leaving it for last.
    let other = Purpose::Fund {
        session: Some("session:4".into()),
    };
    assert_eq!(fund(other), outpoints(std::slice::from_ref(&rec)));
    // A Send takes it as a session's, before received money and boxes.
    let spend = build::sweep_many_apart(
        &w.chain,
        &available,
        &of(Purpose::Pay),
        &pay(15 * ADA),
        &w.owner,
        w.signer,
    )
    .unwrap();
    assert_eq!(outpoints(&spend.inputs()), outpoints(&[change]));
}

/// All of a session's money is one class, whatever paid for each funding
/// (independent review L41): a Send that no single UTxO pays spends the
/// funding's change and the top-up's together, tying nothing new, before it
/// merges the user's own money with either.
#[test]
fn a_sessions_fundings_changes_are_spent_together_before_anything_is_merged() {
    let w = world();
    let own = owned(&w, 0x01, 0, 10 * ADA, &[]);
    let funding_change = owned(&w, 0x02, 0, 12 * ADA, &[]);
    let top_up_change = owned(&w, 0x03, 0, 12 * ADA, &[]);
    let available = [own.clone(), funding_change.clone(), top_up_change.clone()];
    let session = class(
        &format!(
            "box:{}+received:{}+session:3",
            "aa".repeat(32),
            "bb".repeat(32)
        ),
        Origin::Session,
    );
    let h = histories(
        Purpose::Pay,
        &[
            (&own, class("public", Origin::Own)),
            (&funding_change, session.clone()),
            (&top_up_change, session),
        ],
    );
    let spend =
        build::sweep_many_apart(&w.chain, &available, &h, &pay(20 * ADA), &w.owner, w.signer)
            .unwrap();
    assert_eq!(
        outpoints(&spend.inputs()),
        outpoints(&[funding_change, top_up_change])
    );
    assert!(h.merged(&spend.inputs()).is_empty());
}

/// Lovelace an index reports past what the chain holds (a u64 holds 400 times
/// all the ADA there is: a data layer that lies, or a bug in one) is compared
/// while choosing, never summed into an overflow. Since #332 the store's
/// module traps on one, which locks the wallet (1.7.0's release review,
/// x-overflow#0). What can't pay is refused in words.
#[test]
fn lovelace_past_what_a_u64_holds_is_never_summed_into_a_trap_when_choosing() {
    let w = world();
    let half = 1u64 << 63;
    let spend = |available: &[UtxoResponse], h: &Histories, payments: &[AddressPayment]| {
        build::sweep_many_apart(&w.chain, available, h, payments, &w.owner, w.signer)
    };
    let of = |utxos: &[UtxoResponse]| {
        let known: Vec<(&UtxoResponse, Class)> = utxos.iter().map(|u| (u, received(u))).collect();
        histories(Purpose::Pay, &known)
    };
    let paying_tokens = |lovelace: u64, amount: u64| {
        vec![AddressPayment {
            to: key_address(),
            lovelace,
            tokens: token("nft", amount),
        }]
    };
    let mut refusals = Vec::new();

    // The UTxOs holding the tokens sent, together.
    let tokens = [
        owned(&w, 0x41, 0, half, &[("nft", 1)]),
        owned(&w, 0x41, 1, half, &[("nft", 1)]),
    ];
    refusals.push(spend(&tokens, &of(&tokens), &paying_tokens(2 * ADA, 2)));

    // Theirs and one more UTxO.
    let short = [
        owned(&w, 0x42, 0, 2 * ADA, &[("nft", 1)]),
        owned(&w, 0x42, 1, u64::MAX, &[]),
    ];
    refusals.push(spend(&short, &of(&short), &paying_tokens(10 * ADA, 1)));

    // UTxOs of one class, none paying alone, ranked among the classes.
    let classes = [
        owned(&w, 0x43, 0, half, &[]),
        owned(&w, 0x43, 1, half, &[]),
        owned(&w, 0x43, 2, 2 * ADA, &[]),
    ];
    let mut known: Vec<(&UtxoResponse, Class)> = classes[..2]
        .iter()
        .map(|u| (u, class("public", Origin::Own)))
        .collect();
    known.push((&classes[2], received(&classes[2])));
    refusals.push(spend(
        &classes,
        &histories(Purpose::Pay, &known),
        &pay(half + 1),
    ));

    // The spend's own checked sum refuses them.
    for refused in refusals {
        let err = refused.err().expect("refused").to_string();
        assert_eq!(err, "Lovelace sum overflow");
    }
}
