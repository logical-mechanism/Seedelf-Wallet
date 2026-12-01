//! How every Seedelf script spend the CLI makes ends: prove the inputs, have
//! Ogmios measure the draft, finish it, get giveme.my's collateral witness
//! (or, with `--own-collateral`, put up the External Wallet's instead),
//! sign with the one-time key, and submit.

use crate::commands::submit;
use anyhow::{Context, Result, anyhow};
use blstrs::Scalar;
use colored::Colorize;
use pallas_crypto::key::ed25519::{PublicKey, SecretKey};
use pallas_primitives::Hash;
use pallas_wallet::PrivateKey;
use rand_core::OsRng;
use seedelf_core::build::{self, Budgets, ScriptSpend};
use seedelf_core::constants::COLLATERAL_PUBLIC_KEY;
use seedelf_core::{address, utxos};
use seedelf_crypto::convert;
use seedelf_crypto::schnorr::create_proof;
use seedelf_koios::koios::{UtxoResponse, evaluate_transaction, witness_collateral};

/// A new one-time signing key: every proof in the spend is bound to its hash.
pub(crate) struct OneTimeKey {
    secret: SecretKey,
    pub hash: Hash<28>,
}

impl OneTimeKey {
    pub fn new() -> Self {
        let secret = SecretKey::new(OsRng);
        let hash = pallas_crypto::hash::Hasher::<224>::hash(
            PrivateKey::from(secret.clone()).public_key().as_ref(),
        );
        OneTimeKey { secret, hash }
    }
}

/// What a spend puts up as collateral with `--own-collateral`: an ADA-only
/// UTxO of at least this much at the External Wallet's address.
pub(crate) const OWN_COLLATERAL_LOVELACE: u64 = 5_000_000;

/// The External Wallet's key hash, and the smallest ADA-only UTxO of at least
/// [`OWN_COLLATERAL_LOVELACE`] at its address: the collateral `--own-collateral`
/// puts up instead of giveme.my's. Its key is `scalar`'s external address key.
async fn external_collateral(
    scalar: Scalar,
    network_flag: bool,
) -> Result<(Hash<28>, UtxoResponse)> {
    let vkey: String = convert::secret_key_to_public_key(scalar);
    let account: Hash<28> = Hash::new(
        hex::decode(&vkey)?
            .try_into()
            .map_err(|_| anyhow!("The External Wallet's key hash must be 28 bytes"))?,
    );
    let addr: String = address::dapp_address(vkey, network_flag)?
        .to_bech32()
        .map_err(|e| anyhow!("Failed to encode address: {e}"))?;
    let utxos = utxos::get_address_utxos(&addr, network_flag).await?;
    let lovelace = |u: &UtxoResponse| u.value.parse::<u64>().unwrap_or(0);
    let found = utxos
        .into_iter()
        .filter(|u| u.asset_list.as_ref().is_none_or(|a| a.is_empty()))
        .filter(|u| lovelace(u) >= OWN_COLLATERAL_LOVELACE)
        .min_by_key(lovelace)
        .ok_or_else(|| {
            anyhow!(
                "--own-collateral needs a UTxO of ADA alone, at least 5 ADA, at your External Wallet: {addr}"
            )
        })?;
    Ok((account, found))
}

/// Proves `spend` with `scalar`, has Ogmios measure it, finishes it, signs it
/// with `key` and giveme.my's witness, and submits it. With `own_collateral`,
/// the External Wallet puts up the collateral instead, and its key signs in
/// giveme.my's place (seedelf-messaging's joint-security.md, use 9).
pub(crate) async fn prove_and_submit(
    spend: ScriptSpend,
    scalar: Scalar,
    key: OneTimeKey,
    network_flag: bool,
    own_collateral: bool,
) -> Result<()> {
    let spend = if own_collateral {
        let (account, collateral) = external_collateral(scalar, network_flag).await?;
        println!(
            "{} {}#{} {}",
            "\nCollateral:".bright_blue(),
            collateral.tx_hash.bright_white(),
            collateral.tx_index.to_string().bright_white(),
            "from your External Wallet, not giveme.my: anyone can tie this spend to that address."
                .bright_yellow()
        );
        spend.with_account(account, &[], &collateral)?
    } else {
        spend
    };
    let spend =
        spend.proven(|register, vkh| create_proof(register.clone(), scalar, vkh.to_string()))?;
    let draft = spend.draft()?;
    let evaluation = evaluate_transaction(hex::encode(draft.tx_bytes.as_ref()), network_flag)
        .await
        .context("Failed to evaluate transaction")?;
    let built = spend.finalize(&Budgets::from_ogmios(&evaluation)?)?;

    println!(
        "{} {}",
        "\nTx Size Fee:".bright_blue(),
        built.fee.size.to_string().bright_white()
    );
    println!(
        "{} {}",
        "Compute Fee:".bright_blue(),
        built.fee.compute.to_string().bright_white()
    );
    println!(
        "{} {}",
        "Script Reference Fee:".bright_blue(),
        built.fee.script_reference.to_string().bright_white()
    );
    println!(
        "{} {}",
        "Total Fee:".bright_blue(),
        built.fee.total.to_string().bright_white()
    );

    let signed_tx_cbor = if own_collateral {
        // The External Wallet's key signs for its own collateral; giveme.my isn't asked.
        built
            .tx
            .sign(PrivateKey::from(key.secret))
            .context("Failed To Sign The Transaction")?
            .sign(convert::secret_key_to_private_key(scalar))
            .context("Failed To Sign For The Collateral")?
    } else {
        // need to witness it now
        let tx_cbor: String = hex::encode(built.tx.tx_bytes.as_ref());
        let witness = witness_collateral(tx_cbor, network_flag)
            .await
            .context("Collateral Service Request Failed")?;
        built
            .tx
            .sign(PrivateKey::from(key.secret))
            .context("Failed To Sign The Transaction")?
            .add_signature(
                PublicKey::from(COLLATERAL_PUBLIC_KEY),
                build::collateral_signature(&witness)?,
            )
            .context("Failed To Add The Collateral Witness")?
    };

    println!(
        "\nTx Cbor: {}",
        hex::encode(signed_tx_cbor.tx_bytes.clone()).white()
    );

    submit::submit(signed_tx_cbor.tx_bytes.as_ref(), network_flag).await
}
