//! WebAssembly for the pay page (chunk 60): anyone pays Seedelfs from their
//! own browser wallet (CIP-30), in one transaction.
//!
//! Three exports, each a thin wrapper over the wallet's own code in
//! `seedelf-wasm`, which this crate takes without its exports: the payer's
//! UTxOs read from the wallet's bytes (`cip30::utxo_row`), the payment built
//! as the wallet's Send builds one to a Seedelf (`api::pay_seedelfs`), and
//! the wallet's signature added to it (`cip30::attach_witnesses`). Nothing
//! here holds a key: the payer's wallet signs. The plain-Rust functions in
//! [`api`] are what the exports call, testable off-wasm.

use wasm_bindgen::prelude::*;

/// Plain-Rust implementations behind the exports, as JSON in and out.
pub mod api {
    use seedelf_wasm::api::{PayRequest, pay_seedelfs};
    use seedelf_wasm::cip30;
    use serde::Serialize;

    type Result<T> = std::result::Result<T, String>;

    /// A browser wallet's UTxOs as the page can spend them.
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Utxos {
        /// Each as the builders take it.
        pub rows: Vec<seedelf_koios::koios::UtxoResponse>,
        /// How many the payer's key can't spend alone (a script's or a
        /// Byron address's), which the page leaves out and says so.
        pub left_out: usize,
        /// How many `cip30::utxo_row` can't read, which the page leaves out
        /// too and says apart: anyone can send a wallet a UTxO, so one the
        /// reader refuses (data nested past its limit, an amount naming
        /// more tokens than it counts) must never cost the payer the rest.
        pub unread: usize,
    }

    fn network_flag(network: &str) -> Result<bool> {
        match network {
            "preprod" => Ok(true),
            "mainnet" => Ok(false),
            _ => Err(format!("unknown network {network:?}")),
        }
    }

    /// `cbors`: CIP-30's `getUtxos` answer, a JSON array of hex strings.
    /// Refused whole only when one is on another network, which says the
    /// wallet is ([`cip30::OtherNetwork`]).
    pub fn read_utxos(cbors: &str, network: &str) -> Result<String> {
        let flag = network_flag(network)?;
        let cbors: Vec<String> = serde_json::from_str(cbors)
            .map_err(|e| format!("the wallet's UTxOs aren't a list: {e}"))?;
        let mut rows = Vec::with_capacity(cbors.len());
        let mut left_out = 0;
        let mut unread = 0;
        for cbor in &cbors {
            match cip30::utxo_row(cbor, flag) {
                Ok(Some(row)) => rows.push(row),
                Ok(None) => left_out += 1,
                Err(e) if e.is::<cip30::OtherNetwork>() => return Err(format!("{e:#}")),
                Err(_) => unread += 1,
            }
        }
        serde_json::to_string(&Utxos {
            rows,
            left_out,
            unread,
        })
        .map_err(|e| e.to_string())
    }

    /// `request`: a [`PayRequest`] as JSON. Returns its `PayResult`.
    pub fn build_payment(request: &str) -> Result<String> {
        let request: PayRequest =
            serde_json::from_str(request).map_err(|e| format!("the payment can't be read: {e}"))?;
        let built = pay_seedelfs(request).map_err(|e| format!("{e:#}"))?;
        serde_json::to_string(&built).map_err(|e| e.to_string())
    }

    pub fn attach_witnesses(tx: &str, witness_set: &str) -> Result<String> {
        cip30::attach_witnesses(tx, witness_set).map_err(|e| format!("{e:#}"))
    }
}

fn js_error(e: String) -> JsError {
    JsError::new(&e)
}

/// The payer's UTxOs from their wallet's `getUtxos` (a JSON array of hex),
/// read on this device: `{ rows, leftOut, unread }`, as JSON.
#[wasm_bindgen(js_name = readUtxos)]
pub fn read_utxos(cbors: &str, network: &str) -> Result<String, JsError> {
    api::read_utxos(cbors, network).map_err(js_error)
}

/// The payment, unsigned, and what it does, as JSON.
#[wasm_bindgen(js_name = buildPayment)]
pub fn build_payment(request: &str) -> Result<String, JsError> {
    api::build_payment(request).map_err(js_error)
}

/// The transaction with the wallet's `signTx` witnesses added, ready for its
/// `submitTx`; the body byte for byte, so its id doesn't change.
#[wasm_bindgen(js_name = attachWitnesses)]
pub fn attach_witnesses(tx: &str, witness_set: &str) -> Result<String, JsError> {
    api::attach_witnesses(tx, witness_set).map_err(js_error)
}
