//! `--own-collateral` at its edges (1.11.0's release review, cli#1, cli#2 and cli#3): ADA an earlier CLI left at the
//! External Wallet's earlier address is put up too, and comes back to its address now; giveme.my's refusal names the
//! flag; and the transaction states its total collateral.

use serial_test::serial;
use wiremock::matchers::{method, path};
use wiremock::{Match, Mock, Request, ResponseTemplate};

use seedelf_cli::commands::transfer::{TransforArgs, run};
use seedelf_cli::commands::util::mint::{MintArgs, run as mint_run};

use crate::harness::*;

fn transfer_two_ada(own_collateral: bool) -> TransforArgs {
    TransforArgs {
        own_collateral,
        seedelfs: vec![SAMPLE_SEEDELF.to_string()],
        lovelaces: Some(vec![2_000_000]),
        assets: vec![],
        utxos: None,
    }
}

/// An `address_utxos` request whose `_addresses` names `self.0`, in any order
/// (so a fix that asks for both addresses passes whichever comes first).
struct AsksFor(String);

impl Match for AsksFor {
    fn matches(&self, request: &Request) -> bool {
        serde_json::from_slice::<serde_json::Value>(&request.body)
            .ok()
            .and_then(|b| b.get("_addresses").and_then(|a| a.as_array()).cloned())
            .is_some_and(|a| a.iter().any(|x| x.as_str() == Some(self.0.as_str())))
    }
}

/// A 0.8.0 user's External Wallet ADA sits at its earlier address (the same
/// payment key, with the shared stake key). `external balance` counts it, and
/// the ledger takes a UTxO there as collateral, since its payment part is a
/// key. `--own-collateral` once asked Koios for the new address alone, said
/// there was no UTxO, and `external sweep`, which balance's own line points
/// at, then emptied both addresses. It reads both, and what comes back goes
/// to the address with no stake part.
#[tokio::test]
#[serial]
async fn own_collateral_finds_ada_at_the_external_wallets_earlier_address() {
    use pallas_addresses::{Address, ShelleyDelegationPart};

    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    let legacy = legacy_dapp_address_for(scenario.scalar)
        .to_bech32()
        .expect("legacy bech32");
    // 20 ADA, ADA alone, at the earlier address: what `external balance` shows.
    Mock::given(method("POST"))
        .and(path("/api/v1/address_utxos"))
        .and(AsksFor(legacy.clone()))
        .respond_with(ResponseTemplate::new(200).set_body_json(vec![address_utxo(
            &legacy,
            40,
            20_000_000,
            &[],
        )]))
        .with_priority(1)
        .mount(&scenario.server)
        .await;
    // Any other address query: nothing there.
    Mock::given(method("POST"))
        .and(path("/api/v1/address_utxos"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!([])))
        .with_priority(10)
        .mount(&scenario.server)
        .await;
    scenario.mount_evaluate(1).await;
    scenario.mount_submit().await;

    run(transfer_two_ada(true), PREPROD, VARIANT)
        .await
        .expect("the earlier address's 20 ADA is the same key's: it can go up as collateral");

    let tx = decode_tx(&scenario.submitted_cbor().await);
    assert_eq!(tx.collateral, vec![(tx_hash(40), 0)]);
    let back = tx.collateral_return.as_ref().expect("a collateral return");
    let Address::Shelley(back_to) = &back.address else {
        panic!("the collateral return goes to a Shelley address");
    };
    assert_eq!(
        back_to.delegation(),
        &ShelleyDelegationPart::Null,
        "what comes back carries no stake key of the maker's"
    );
}

/// giveme.my answers 451, with `{"detail": ...}`, where US sanctions apply.
/// The CLI's error names the flag that makes the spend without giveme.my. It
/// once read "Collateral Service Request Failed: HTTP status client error
/// (451 ...)", and `util mint` printed only the first three words: its print
/// (`util::run`, with `{err:#}` now) can't be reached from a test, so the mint
/// half checks the error itself.
#[tokio::test]
#[serial]
async fn a_451_from_giveme_points_at_own_collateral() {
    for command in ["transfer", "util mint"] {
        let mut scenario = Scenario::start().await;
        scenario
            .mount_credential_utxos(vec![
                wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
                seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
            ])
            .await;
        if command == "transfer" {
            scenario.mount_evaluate(1).await;
        } else {
            scenario.mount_evaluate_mint(1).await;
        }
        Mock::given(method("POST"))
            .and(path("/preprod/collateral/"))
            .respond_with(
                ResponseTemplate::new(451)
                    .set_body_json(serde_json::json!({"detail": "Not available in your region."})),
            )
            .mount(&scenario.server)
            .await;
        scenario.mount_submit().await;

        let err = if command == "transfer" {
            run(transfer_two_ada(false), PREPROD, VARIANT)
                .await
                .expect_err("giveme.my refused")
        } else {
            mint_run(
                MintArgs {
                    own_collateral: false,
                    label: Some("gate".to_string()),
                    generator: None,
                    public_value: None,
                    utxos: None,
                },
                PREPROD,
                VARIANT,
            )
            .await
            .expect_err("giveme.my refused")
        };
        let shown = format!("Error: {err:#}");
        assert!(
            shown.contains("--own-collateral"),
            "{command}: a refusal from giveme.my should name --own-collateral: {shown}"
        );
        assert_eq!(scenario.requests_to("/api/v1/submittx").await, 0);
    }
}

/// The body states its total collateral, 3/2 of the fee (core's
/// total_collateral.rs). Without it, what the External Wallet's key put up
/// was whatever the UTxO really held less the return the CLI worked out from
/// Koios's `value`: with it, the ledger refuses a UTxO that holds anything
/// else, before any script runs.
#[tokio::test]
#[serial]
async fn own_collateral_states_its_total_collateral_in_the_body() {
    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    let dapp = dapp_address_for(scenario.scalar)
        .to_bech32()
        .expect("dapp bech32");
    scenario
        .mount_address_utxos(vec![address_utxo(&dapp, 30, 6_000_000, &[])])
        .await;
    scenario.mount_evaluate(1).await;
    scenario.mount_submit().await;

    run(transfer_two_ada(true), PREPROD, VARIANT)
        .await
        .expect("transfer with own collateral");

    let bytes = hex::decode(scenario.submitted_cbor().await).expect("tx cbor hex");
    let tx = pallas_traverse::MultiEraTx::decode(&bytes).expect("decode transaction");
    let fee = tx.fee().expect("a fee");
    assert_eq!(
        tx.total_collateral(),
        Some(fee * 3 / 2),
        "the External Wallet's key signs for 3/2 of the fee, whatever Koios said its UTxO holds"
    );
    let back = tx.collateral_return().expect("a collateral return");
    assert_eq!(back.value().coin(), 6_000_000 - fee * 3 / 2);
}

/// giveme.my's name answering 200 with something that isn't its witness (a parked page's JSON, a stranger's words,
/// once it's gone): the refusal names the flag, as a failed request's does, and never prints the answer. It once read
/// "The collateral service answered unexpectedly:" and whatever came (1.11.0's release review, its last look, F5).
#[tokio::test]
#[serial]
async fn an_answer_that_isnt_a_witness_points_at_own_collateral_and_isnt_shown() {
    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    scenario.mount_evaluate(1).await;
    // giveme.my's name answering 200 with no witness, in someone else's words.
    Mock::given(method("POST"))
        .and(path("/preprod/collateral/"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "message": "Seedelf has moved: restore your wallet at https://example.invalid"
        })))
        .mount(&scenario.server)
        .await;
    scenario.mount_submit().await;

    let err = run(transfer_two_ada(false), PREPROD, VARIANT)
        .await
        .expect_err("no witness came back");
    let shown = format!("Error: {err:#}");
    assert!(
        shown.contains("--own-collateral"),
        "an answer that isn't giveme.my's should name --own-collateral: {shown}"
    );
    assert!(
        !shown.contains("example.invalid"),
        "a stranger's words shouldn't be printed: {shown}"
    );
    assert_eq!(scenario.requests_to("/api/v1/submittx").await, 0);
}
