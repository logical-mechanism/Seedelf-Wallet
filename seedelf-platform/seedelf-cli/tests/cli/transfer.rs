//! `transfer` — a seedelf spends wallet UTxOs to pay one or more seedelfs.
//! Signs with a one-time key plus the collateral service and submits directly.

use blstrs::Scalar;
use serial_test::serial;

use seedelf_cli::commands::transfer::{TransforArgs, run};

use crate::harness::*;

#[tokio::test]
#[serial]
async fn transfer_refuses_a_name_held_by_two_contract_outputs() {
    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
            seedelf_utxo(Scalar::from(42u64), 3, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    let result = run(
        TransforArgs {
            own_collateral: false,
            seedelfs: vec![SAMPLE_SEEDELF.to_string()],
            lovelaces: Some(vec![2_000_000]),
            assets: vec![],
            utxos: None,
        },
        PREPROD,
        VARIANT,
    )
    .await;
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("More than one Seedelf")
    );
}

#[tokio::test]
#[serial]
async fn transfer_refuses_a_sole_holder_after_a_duplicate_mint() {
    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 3, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    scenario.mount_mint_count(SAMPLE_SEEDELF, 2).await;
    let result = run(
        TransforArgs {
            own_collateral: false,
            seedelfs: vec![SAMPLE_SEEDELF.to_string()],
            lovelaces: Some(vec![2_000_000]),
            assets: vec![],
            utxos: None,
        },
        PREPROD,
        VARIANT,
    )
    .await;
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("unique mint history")
    );
    assert_eq!(scenario.requests_to("/api/v1/asset_info").await, 1);
    assert_eq!(scenario.requests_to("/api/v1/ogmios").await, 0);
}

/// A single-recipient transfer must conserve value and leave both the
/// recipient output and the change output owned, datum-bearing, and at the
/// wallet contract.
#[tokio::test]
#[serial]
async fn transfer_single_recipient_is_sound() {
    let mut scenario = Scenario::start().await;

    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    scenario.mount_evaluate(1).await;
    scenario.mount_collateral().await;
    scenario.mount_submit().await;

    run(
        TransforArgs {
            own_collateral: false,
            seedelfs: vec![SAMPLE_SEEDELF.to_string()],
            lovelaces: Some(vec![2_000_000]),
            assets: vec![],
            utxos: None,
        },
        PREPROD,
        VARIANT,
    )
    .await
    .expect("transfer should succeed");

    let params = protocol_params().await;
    let tx = decode_tx(&scenario.submitted_cbor().await);
    assert_sound_transaction(&tx, &scenario, &params);

    // One recipient output + one change output, both at the wallet contract.
    assert_eq!(tx.outputs.len(), 2, "recipient + change");
    assert_eq!(tx.outputs_to(&wallet_address()).len(), 2);
    assert!(tx.mint.is_empty(), "transfer mints nothing");
}

/// Transferring a wallet UTxO that also carries an unrelated native token
/// exercises the token change-output path.
#[tokio::test]
#[serial]
async fn transfer_returns_token_change() {
    let mut scenario = Scenario::start().await;
    let token = ("bb".repeat(28), hex::encode("XTOKEN"), 42);

    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, std::slice::from_ref(&token)),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    scenario.mount_evaluate(1).await;
    scenario.mount_collateral().await;
    scenario.mount_submit().await;

    run(
        TransforArgs {
            own_collateral: false,
            seedelfs: vec![SAMPLE_SEEDELF.to_string()],
            lovelaces: Some(vec![2_000_000]),
            assets: vec![],
            utxos: None,
        },
        PREPROD,
        VARIANT,
    )
    .await
    .expect("transfer should succeed");

    let params = protocol_params().await;
    let tx = decode_tx(&scenario.submitted_cbor().await);
    assert_sound_transaction(&tx, &scenario, &params);

    // The token the recipient was not sent must return as change.
    let change_token: u64 = tx
        .outputs
        .iter()
        .filter_map(|o| o.assets.get(&(token.0.clone(), token.1.clone())))
        .sum();
    assert_eq!(change_token, 42, "unsent token must be fully returned");
}

/// With `--own-collateral` the External Wallet's smallest ADA-only UTxO of at
/// least 5 ADA is the collateral, its key signs for it, and giveme.my isn't
/// asked: none is mounted, so a request there would fail the run. What's
/// left of the collateral, should a script fail, goes back to that address.
#[tokio::test]
#[serial]
async fn transfer_with_own_collateral_asks_no_giveme() {
    use pallas_traverse::MultiEraTx;
    use seedelf_core::constants::COLLATERAL_HASH;

    let mut scenario = Scenario::start().await;
    scenario
        .mount_credential_utxos(vec![
            wallet_utxo(scenario.scalar, 1, 10_000_000, &[]),
            seedelf_utxo(scenario.scalar, 2, 1_500_000, SAMPLE_SEEDELF),
        ])
        .await;
    let dapp = dapp_address_for(scenario.scalar);
    let dapp_bech32 = dapp.to_bech32().expect("dapp bech32");
    let token = ("cc".repeat(28), hex::encode("NOTADA"), 1);
    scenario
        .mount_address_utxos_for(
            std::slice::from_ref(&dapp_bech32),
            vec![
                address_utxo(&dapp_bech32, 30, 20_000_000, &[]),
                address_utxo(&dapp_bech32, 31, 6_000_000, &[]),
                address_utxo(&dapp_bech32, 32, 4_000_000, &[]),
                address_utxo(&dapp_bech32, 33, 5_500_000, std::slice::from_ref(&token)),
            ],
        )
        .await;
    scenario.mount_evaluate(1).await;
    scenario.mount_submit().await;

    run(
        TransforArgs {
            own_collateral: true,
            seedelfs: vec![SAMPLE_SEEDELF.to_string()],
            lovelaces: Some(vec![2_000_000]),
            assets: vec![],
            utxos: None,
        },
        PREPROD,
        VARIANT,
    )
    .await
    .expect("transfer with own collateral should succeed");

    let cbor = scenario.submitted_cbor().await;
    let tx = decode_tx(&cbor);
    assert_eq!(
        tx.collateral,
        vec![(tx_hash(31), 0)],
        "the smallest ADA-only UTxO of at least 5 ADA"
    );
    let back = tx.collateral_return.as_ref().expect("a collateral return");
    assert_eq!(
        back.address, dapp,
        "what's left goes back to the External Wallet"
    );
    assert!(back.lovelace < 6_000_000 && back.assets.is_empty());

    let bytes = hex::decode(&cbor).expect("tx cbor hex");
    let decoded = MultiEraTx::decode(&bytes).expect("decode transaction");
    let signers: Vec<String> = decoded
        .required_signers()
        .collect::<Vec<_>>()
        .into_iter()
        .map(|s| s.to_string())
        .collect();
    let external = seedelf_crypto::convert::secret_key_to_public_key(scenario.scalar);
    assert!(
        !signers.contains(&hex::encode(COLLATERAL_HASH)),
        "giveme.my isn't a signer: {signers:?}"
    );
    assert_eq!(
        decoded.vkey_witnesses().len(),
        2,
        "the one-time key and the External Wallet's"
    );
    let witnesses: Vec<String> = decoded
        .vkey_witnesses()
        .iter()
        .map(|w| pallas_crypto::hash::Hasher::<224>::hash(&w.vkey).to_string())
        .collect();
    assert!(
        witnesses.contains(&external),
        "the External Wallet's key signs: {witnesses:?}"
    );
}
