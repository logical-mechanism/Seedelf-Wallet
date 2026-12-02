//! A transaction's total collateral: the body's key 17, what its collateral
//! stakes if a script fails.
//!
//! Pallas's builder can't stage it (`pallas-txbuilder` 0.35 writes none), so,
//! as with [`crate::staking`], a built transaction is decoded, given it, and
//! encoded again with its new hash: patched first, signed after.
//!
//! Why it's stated. Without it the ledger takes whatever the collateral input
//! really holds, less what the collateral return gives back, and that return
//! is worked out from what a data source said the input holds. A source that
//! lies can then cost a key far more than the 3/2 of the fee its transaction
//! shows: it calls a large UTxO a small one, has the wallet prove against a
//! datum that isn't the chain's so the scripts fail there, and sends the
//! signed transaction on marked invalid (that mark is outside the body, so no
//! signature covers it). With it stated, the ledger refuses, before any
//! script runs, a transaction whose collateral input doesn't hold exactly
//! what its builder was told: the most a key can lose is the figure it signed.
//!
//! Stated for a key's own collateral: a Seedelf spend's under an account
//! ([`crate::build::ScriptSpend::with_account`]), an account-paid mint's or
//! pool start's, a Lovejoin mix's or way back's, an order's cancel. giveme.my's
//! is left as it was: giveme.my checks a transaction against the chain itself
//! before it signs, and the collateral is its own.

use anyhow::{Context, Result, anyhow, bail};
use pallas_primitives::Fragment;
use pallas_primitives::conway::{self, PseudoTransactionOutput, Value};
use pallas_txbuilder::BuiltTransaction;

use crate::build::tx_id;

/// States in `built`, an unsigned transaction whose one collateral input
/// holds `lovelace` as its builder read it, what that collateral stakes:
/// `lovelace` less what its collateral return gives back (all of it with no
/// return). Returns it with its new hash.
pub fn patch(mut built: BuiltTransaction, lovelace: u64) -> Result<BuiltTransaction> {
    if built.signatures.is_some() {
        bail!("A transaction is patched before it's signed, not after");
    }
    let mut tx = conway::Tx::decode_fragment(&built.tx_bytes.0)
        .map_err(|e| anyhow!("The built transaction isn't a Conway transaction: {e}"))?;
    let body = &mut tx.transaction_body;
    if body.total_collateral.is_some() {
        bail!("The transaction already states its total collateral");
    }
    // One input: `lovelace` is what that one holds, and each builder puts up one.
    let inputs = body.collateral.iter().flat_map(|c| c.iter()).count();
    if inputs != 1 {
        bail!(
            "A total collateral is stated for one collateral input, and this transaction has {inputs}"
        );
    }
    let back = match &body.collateral_return {
        None => 0,
        Some(PseudoTransactionOutput::PostAlonzo(output)) => match &output.value {
            Value::Coin(coin) | Value::Multiasset(coin, _) => *coin,
        },
        Some(PseudoTransactionOutput::Legacy(_)) => {
            bail!("The collateral return isn't an output this wallet builds")
        }
    };
    body.total_collateral = Some(
        lovelace
            .checked_sub(back)
            .context("The collateral return holds more than the collateral")?,
    );
    let bytes = tx
        .encode_fragment()
        .map_err(|e| anyhow!("Failed to encode the transaction: {e}"))?;
    // Pallas doesn't export its byte types, but their fields are public.
    built.tx_hash.0 = *tx_id(&bytes)?;
    built.tx_bytes.0 = bytes;
    Ok(built)
}

/// The total collateral a transaction states, if it states one.
pub fn stated(tx_cbor: &[u8]) -> Result<Option<u64>> {
    let tx = conway::Tx::decode_fragment(tx_cbor)
        .map_err(|e| anyhow!("The transaction isn't a Conway transaction: {e}"))?;
    Ok(tx.transaction_body.total_collateral)
}
