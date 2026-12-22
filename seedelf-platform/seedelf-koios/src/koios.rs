use anyhow::{Context, Result, anyhow};
use hex;
use pallas_codec::minicbor::{Decoder, data::Type};
use reqwest::{Client, Error, Response, StatusCode};
use seedelf_crypto::register::Register;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use serde_json::value::RawValue;
use std::collections::HashSet;
use std::sync::{LazyLock, RwLock};

/// Shared HTTP client with sane timeouts. Reuses TCP connections across calls.
static HTTP_CLIENT: LazyLock<Client> = LazyLock::new(|| {
    let builder = Client::builder();
    // reqwest's browser client (wasm32, used by the web wallet) has no
    // connect or overall timeout; the browser applies its own.
    #[cfg(not(target_arch = "wasm32"))]
    let builder = builder
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(30));
    builder.build().expect("Failed to build reqwest client")
});

/// Optional base-URL overrides for the Koios REST host and the giveme.my
/// collateral service.
///
/// Both are `None` in production, so the real hosts are always used and
/// behavior is unchanged. The sole purpose of this seam is to let integration
/// tests redirect every network call at a local mock server — see
/// [`override_endpoints`].
#[derive(Default)]
struct EndpointOverride {
    koios: Option<String>,
    collateral: Option<String>,
}

static ENDPOINT_OVERRIDE: RwLock<EndpointOverride> = RwLock::new(EndpointOverride {
    koios: None,
    collateral: None,
});

/// Test seam: redirect the Koios REST base URL and/or the collateral-service
/// base URL at a different host (e.g. `http://127.0.0.1:PORT`).
///
/// Production code never calls this; with the defaults left in place the real
/// `https://{network}.koios.rest` and `https://www.giveme.my` hosts are used.
/// Pass `None` for an argument to restore its real host.
pub fn override_endpoints(koios_base: Option<String>, collateral_base: Option<String>) {
    let mut guard = ENDPOINT_OVERRIDE
        .write()
        .expect("endpoint override lock poisoned");
    guard.koios = koios_base;
    guard.collateral = collateral_base;
}

/// Build a Koios REST URL for `path` (no leading slash), honoring the test
/// override when one is set.
fn koios_url(network_flag: bool, path: &str) -> String {
    if let Some(base) = ENDPOINT_OVERRIDE
        .read()
        .expect("endpoint override lock poisoned")
        .koios
        .as_deref()
    {
        return format!("{base}/api/v1/{path}");
    }
    let network: &str = if network_flag { "preprod" } else { "api" };
    format!("https://{network}.koios.rest/api/v1/{path}")
}

/// Build the collateral-service URL, honoring the test override when one is set.
fn collateral_url(network_flag: bool) -> String {
    let network: &str = if network_flag { "preprod" } else { "mainnet" };
    if let Some(base) = ENDPOINT_OVERRIDE
        .read()
        .expect("endpoint override lock poisoned")
        .collateral
        .as_deref()
    {
        return format!("{base}/{network}/collateral/");
    }
    format!("https://www.giveme.my/{network}/collateral/")
}

/// Represents the latest blockchain tip information from Koios.
#[derive(Deserialize, Debug)]
pub struct BlockchainTip {
    pub hash: String,
    pub epoch_no: u64,
    pub abs_slot: u64,
    pub epoch_slot: u64,
    pub block_no: u64,
    pub block_time: u64,
}

/// Fetches the latest blockchain tip from the Koios API.
///
/// Queries the Koios API to retrieve the most recent block's details
/// for the specified network.
///
/// # Arguments
///
/// * `network_flag` - A boolean flag indicating the network:
///     - `true` for Preprod/Testnet.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Vec<BlockchainTip>)` - A vector containing the latest blockchain tip data.
/// * `Err(Error)` - If the API request or JSON parsing fails.
pub async fn tip(network_flag: bool) -> Result<Vec<BlockchainTip>, Error> {
    let url: String = koios_url(network_flag, "tip");

    let response: Vec<BlockchainTip> = HTTP_CLIENT
        .get(&url)
        .send()
        .await?
        .error_for_status()?
        .json::<Vec<BlockchainTip>>()
        .await?;

    Ok(response)
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct Asset {
    /// 0 when Koios has none: see [`zero_if_null`].
    #[serde(default, deserialize_with = "zero_if_null")]
    pub decimals: u8,
    pub quantity: String,
    pub policy_id: String,
    pub asset_name: String,
    pub fingerprint: String,
}

/// A token's decimals, or 0 where Koios lists `null`: it does for a token it
/// hasn't cached yet, one just minted, and anyone can pay one to any address,
/// so a row holding it must never make a whole response unreadable. A token
/// with no decimals registered has 0.
fn zero_if_null<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u8, D::Error> {
    Ok(Option::<u8>::deserialize(deserializer)?.unwrap_or(0))
}

/// An inline datum as Koios lists it: its CBOR, which is what's read (see
/// [`register_of_datum`]), and the same datum as JSON.
#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct InlineDatum {
    pub bytes: String,
    /// `null` when it's too deeply nested to read: see [`lenient_value`].
    #[serde(default, deserialize_with = "lenient_value")]
    pub value: Value,
}

/// Reads a datum's JSON on its own, or `null` when it's too deeply nested for
/// serde_json, which stops at 128 levels for a whole response. Taking it raw
/// first skips it without that limit, so anyone paying an address a deep
/// datum can't make every response listing that address unreadable.
fn lenient_value<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Value, D::Error> {
    let raw = Box::<RawValue>::deserialize(deserializer)?;
    Ok(serde_json::from_str(raw.get()).unwrap_or(Value::Null))
}

/// A reference script on a UTxO, as Koios lists it, less its JSON `value`: a
/// native script's nests two levels a level, so a deep one would make
/// serde_json refuse the whole response. A field that isn't kept is skipped
/// without the limit.
#[derive(Debug, Serialize, Deserialize, Clone, Default, PartialEq, Eq)]
pub struct ReferenceScript {
    #[serde(default)]
    pub hash: Option<String>,
    /// Its size in bytes.
    #[serde(default)]
    pub size: Option<u64>,
    /// `plutusV1`, `plutusV2`, `plutusV3`, `timelock` or `multisig`.
    #[serde(default, rename = "type")]
    pub kind: Option<String>,
    /// The script's CBOR, hex.
    #[serde(default)]
    pub bytes: Option<String>,
}

/// A row's reference script, if it has one. One in a shape this doesn't
/// expect still counts as a script, so it's never taken for none.
fn some_script<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<ReferenceScript>, D::Error> {
    let raw = Option::<Box<RawValue>>::deserialize(deserializer)?;
    Ok(raw.map(|raw| serde_json::from_str(raw.get()).unwrap_or_default()))
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct UtxoResponse {
    pub tx_hash: String,
    pub tx_index: u64,
    pub address: String,
    pub value: String,
    pub stake_address: Option<String>,
    pub payment_cred: String,
    pub epoch_no: u64,
    pub block_height: u64,
    pub block_time: u64,
    pub datum_hash: Option<String>,
    pub inline_datum: Option<InlineDatum>,
    #[serde(default, deserialize_with = "some_script")]
    pub reference_script: Option<ReferenceScript>,
    pub asset_list: Option<Vec<Asset>>,
    pub is_spent: bool,
}

/// The most rows Koios answers one request with (its PostgREST max-rows).
const PAGE_SIZE: usize = 1000;

/// Every UTxO a Koios query over UTxOs answers (`credential_utxos`,
/// `address_utxos`), each once, 1,000 a request. A page starts after the last
/// row of the one before, in a fixed order, never at an offset: the UTxOs
/// change between requests, and one spent ahead of an offset shifts the rest,
/// so the row at the page's edge is never read, as one added would repeat a
/// row (chunk 51, r1#1). The web wallet's koios.ts `paged` reads them the same
/// way.
async fn utxo_pages(url: &str, payload: &Value) -> Result<Vec<UtxoResponse>, Error> {
    let mut rows: Vec<UtxoResponse> = Vec::new();
    let mut seen: HashSet<(String, u64)> = HashSet::new();
    let mut last: Option<(String, u64)> = None;
    loop {
        // Written as koios.ts writes it, PostgREST's syntax unencoded: a
        // transaction's hash is hex.
        let mut query = format!("order=tx_hash.asc,tx_index.asc&limit={PAGE_SIZE}");
        if let Some((tx_hash, tx_index)) = &last {
            query.push_str(&format!(
                "&or=(tx_hash.gt.{tx_hash},and(tx_hash.eq.{tx_hash},tx_index.gt.{tx_index}))"
            ));
        }
        let page: Vec<UtxoResponse> = HTTP_CLIENT
            .post(format!("{url}?{query}"))
            .header("accept", "application/json")
            .header("content-type", "application/json")
            .json(payload)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let known = rows.len();
        let full = page.len() >= PAGE_SIZE;
        last = page.last().map(|row| (row.tx_hash.clone(), row.tx_index));
        for row in page {
            if seen.insert((row.tx_hash.clone(), row.tx_index)) {
                rows.push(row);
            }
        }
        // A short page is the last. One with nothing new can't lead anywhere either.
        if !full || rows.len() == known {
            return Ok(rows);
        }
    }
}

/// Fetches the UTXOs associated with a given payment credential from the Koios API.
///
/// This function collects all UTXOs (Unspent Transaction Outputs) related to the specified
/// payment credential, whatever their addresses' delegation parts, paging through the
/// Koios API results.
///
/// # Arguments
///
/// * `payment_credential` - A string slice representing the payment credential to search for.
/// * `network_flag` - A boolean flag specifying the network:
///     - `true` for Preprod/Testnet.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Vec<UtxoResponse>)` - A vector containing all UTXOs associated with the payment credential.
/// * `Err(Error)` - If the API request or JSON parsing fails.
///
/// # Behavior
///
/// The function pages through the UTXOs 1,000 at a time, each page after the last row
/// of the one before (see [`utxo_pages`]), so each UTxO is read once.
pub async fn credential_utxos(
    payment_credential: &str,
    network_flag: bool,
) -> Result<Vec<UtxoResponse>, Error> {
    // this is searching the wallet contract. We have to collect the entire utxo set to search it.
    let url: String = koios_url(network_flag, "credential_utxos");

    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "_payment_credentials": [payment_credential],
        "_extended": true
    });

    utxo_pages(&url, &payload).await
}

/// Fetches the UTXOs associated with a specific address from the Koios API.
///
/// This function retrieves every UTxO at the given address, paged as
/// [`credential_utxos`] is. The `_extended` flag is enabled in the payload to
/// include detailed UTXO information.
///
/// # Arguments
///
/// * `address` - A string slice representing the Cardano address to query.
/// * `network_flag` - A boolean flag specifying the network:
///     - `true` for Preprod/Testnet.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Vec<UtxoResponse>)` - A vector containing the UTXOs associated with the given address.
/// * `Err(Error)` - If the API request or JSON parsing fails.
pub async fn address_utxos(address: &str, network_flag: bool) -> Result<Vec<UtxoResponse>, Error> {
    addresses_utxos(&[address], network_flag).await
}

/// The UTxOs at several addresses, in one request: [`address_utxos`]'s, for
/// each of `addresses`.
pub async fn addresses_utxos(
    addresses: &[&str],
    network_flag: bool,
) -> Result<Vec<UtxoResponse>, Error> {
    let url: String = koios_url(network_flag, "address_utxos");

    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "_addresses": addresses,
        "_extended": true
    });

    utxo_pages(&url, &payload).await
}

/// Extracts the `Register` from an `InlineDatum` with logging.
///
/// The register is read from the datum's CBOR `bytes` (see
/// [`register_of_datum`]), never from its JSON `value`, which may be `null`
/// for a deep datum.
///
/// # Arguments
///
/// * `inline_datum` - An optional reference to an `InlineDatum`.
///
/// # Returns
///
/// * `Some(Register)` - The register: constructor 0 holding two 48-byte fields.
/// * `None` - If `inline_datum` is `None` or isn't a register.
///
/// # Behavior
///
/// Logs to `stderr` using `eprintln!` when it returns `None`.
pub fn extract_bytes_with_logging(inline_datum: &Option<InlineDatum>) -> Option<Register> {
    let Some(datum) = inline_datum else {
        eprintln!("Inline datum is None.");
        return None;
    };
    let register = hex::decode(&datum.bytes)
        .ok()
        .and_then(|cbor| register_of_datum(&cbor));
    if register.is_none() {
        eprintln!("The inline datum isn't a register.");
    }
    register
}

/// The register in a datum's CBOR: constructor 0 holding exactly two 48-byte
/// byte strings, with nothing after, however the CBOR spells them (a definite
/// or indefinite list, bytes whole or in chunks, constructor 0's general form
/// `102([0, fields])`, its pair definite or indefinite): the shapes Koios would
/// show as constructor 0 with two fields, as the node reads every one of them
/// alike. It's read token by token, never by a recursive decoder, so a deeply
/// nested datum is only "not a register". Whether the points are valid is left
/// to the caller.
pub fn register_of_datum(cbor: &[u8]) -> Option<Register> {
    let mut d = Decoder::new(cbor);
    // In the general form, whether its pair is an indefinite list, which a break must end after the fields: the node
    // takes `102([_ 0, fields])` too (chunk 51, r2sign#1).
    let open_pair = match d.tag().ok()?.as_u64() {
        121 => false,
        102 => {
            let pair = d.array().ok()?;
            if pair.is_some_and(|n| n != 2) || d.u64().ok()? != 0 {
                return None;
            }
            pair.is_none()
        }
        _ => return None,
    };
    let fields = d.array().ok()?;
    if fields.is_some_and(|n| n != 2) {
        return None;
    }
    let generator = point_bytes(&mut d)?;
    let public_value = point_bytes(&mut d)?;
    // An indefinite list, the fields or the pair: a break must end each, after the two fields.
    for open in [fields.is_none(), open_pair] {
        if open {
            if d.datatype().ok()? != Type::Break {
                return None;
            }
            d.set_position(d.position() + 1);
        }
    }
    (d.position() == cbor.len())
        .then(|| Register::new(hex::encode(generator), hex::encode(public_value)))
}

/// One of a register's fields: 48 bytes, whole or in chunks.
fn point_bytes(d: &mut Decoder) -> Option<Vec<u8>> {
    let mut bytes = Vec::with_capacity(48);
    for chunk in d.bytes_iter().ok()? {
        bytes.extend_from_slice(chunk.ok()?);
        if bytes.len() > 48 {
            return None;
        }
    }
    (bytes.len() == 48).then_some(bytes)
}

/// Checks if a target policy ID exists in the asset list.
///
/// This function checks whether a specified `target_policy_id` exists
/// within the provided `asset_list`. If the `asset_list` is `None`, the function
/// returns `false`.
///
/// # Arguments
///
/// * `asset_list` - An optional reference to a vector of `Asset` items.
/// * `target_policy_id` - A string slice representing the policy ID to search for.
///
/// # Returns
///
/// * `true` - If the target policy ID exists in the asset list.
/// * `false` - If the target policy ID does not exist or the asset list is `None`.
///
/// # Behavior
///
/// - Safely handles `None` values for `asset_list` using `map_or`.
/// - Uses `iter().any()` to efficiently search for a matching policy ID.
pub fn contains_policy_id(asset_list: &Option<Vec<Asset>>, target_policy_id: &str) -> bool {
    asset_list
        .as_ref() // Convert Option<Vec<Asset>> to Option<&Vec<Asset>>
        .is_some_and(|assets| {
            assets
                .iter()
                .any(|asset| asset.policy_id == target_policy_id)
        })
}

/// Evaluates a transaction using the Koios API.
///
/// This function sends a CBOR-encoded transaction to the Koios API for evaluation.
/// The API uses Ogmios to validate and evaluate the transaction. The target network
/// is determined by the `network_flag`.
///
/// # Arguments
///
/// * `tx_cbor` - A string containing the CBOR-encoded transaction.
/// * `network_flag` - A boolean flag specifying the network:
///     - `true` for Preprod/Testnet.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Value)` - A JSON response containing the evaluation result.
/// * `Err(Error)` - If the API request fails or the JSON parsing fails.
///
/// # Behavior
///
/// The function constructs a JSON-RPC request payload and sends a POST request
/// to the Koios Ogmios endpoint.
pub async fn evaluate_transaction(tx_cbor: String, network_flag: bool) -> Result<Value, Error> {
    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "jsonrpc": "2.0",
        "method": "evaluateTransaction",
        "params": {
            "transaction": {
                "cbor": tx_cbor
            }
        }
    });

    let url: String = koios_url(network_flag, "ogmios");

    // Make the POST request
    let response: Response = HTTP_CLIENT
        .post(url)
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .json(&payload)
        .send()
        .await?;

    // Ogmios answers a transaction it can't evaluate (a script fails, an
    // input is unknown) with 400 and a JSON-RPC `error` saying why. Pass
    // that on to the caller instead of a bare status.
    if response.status() == reqwest::StatusCode::BAD_REQUEST {
        return response.json().await;
    }
    response.error_for_status()?.json().await
}

/// Submits a transaction body to witness collateral using a specified API endpoint.
///
/// This function sends a CBOR-encoded transaction body to the collateral witnessing endpoint.
/// The target network (Preprod or Mainnet) is determined by the `network_flag`.
///
/// # Arguments
///
/// * `tx_cbor` - A string containing the CBOR-encoded transaction body.
/// * `network_flag` - A boolean flag specifying the network:
///     - `true` for Preprod.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Value)` - A JSON response from the API, containing collateral witnessing results.
/// * `Err(Error)` - If the API request fails or the response JSON parsing fails.
///
/// # Behavior
///
/// The function constructs a JSON payload containing the transaction body and sends
/// it to the specified API endpoint using a POST request.
pub async fn witness_collateral(tx_cbor: String, network_flag: bool) -> Result<Value, Error> {
    let url: String = collateral_url(network_flag);

    let payload: Value = serde_json::json!({
        "tx": tx_cbor,
    });

    // Make the POST request
    let response: Response = HTTP_CLIENT
        .post(url)
        .header("content-type", "application/json")
        .json(&payload)
        .send()
        .await?
        .error_for_status()?;

    response.json().await
}

/// Why a submit didn't go through, or may have: the error [`submit_tx`]
/// returns, to downcast to. Only [`SubmitError::MaybeSent`] means the
/// transaction may be on its way: sending it again is safe (the ledger takes
/// it once), but building and paying again, as running a command again does,
/// may pay twice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SubmitError {
    /// Nothing reached the network: the connection never opened, Koios asked
    /// to slow down (429), or its node was down.
    NotSent(String),
    /// Refused, in Koios's or the node's words: it didn't go.
    Refused(String),
    /// Refused because an input it spends is already spent: by an earlier
    /// copy of it that went through, maybe, or by another transaction.
    Spent(String),
    /// Koios had it and never said it went through: no answer in time, the
    /// connection lost, a server error (5xx), or an answer that isn't its id.
    /// It may have gone through (chunk 51, r4#4).
    MaybeSent(String),
}

impl std::fmt::Display for SubmitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SubmitError::NotSent(why) => write!(f, "Nothing was sent: {why}"),
            SubmitError::Refused(why) => write!(f, "The transaction was refused: {why}"),
            SubmitError::Spent(why) => write!(
                f,
                "The transaction was refused, as an input it spends is already spent: {why}"
            ),
            SubmitError::MaybeSent(why) => write!(
                f,
                "The transaction may have gone through, though Koios didn't confirm it: {why}"
            ),
        }
    }
}

impl std::error::Error for SubmitError {}

/// Whether a request that failed sent nothing: the connection never opened,
/// so the request never left. Anything else may have reached Koios.
fn never_sent(error: &Error) -> bool {
    // reqwest's browser client can't tell (it's never used to submit).
    #[cfg(not(target_arch = "wasm32"))]
    if error.is_connect() {
        return true;
    }
    error.is_builder()
}

/// An error with what caused it, on one line: reqwest's own words leave out
/// the cause ("operation timed out", "Connection refused").
fn with_causes(error: &Error) -> String {
    let mut line = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        line.push_str(&format!(": {cause}"));
        source = cause.source();
    }
    line
}

/// What Koios answered, for a message: its status, and its words unless
/// they're a gateway's page, at most 500 characters of them.
fn answered(status: StatusCode, body: &str) -> String {
    let words = body.trim();
    if words.is_empty() || words.starts_with('<') {
        return format!("Koios answered {status}");
    }
    let cut: String = words.chars().take(500).collect();
    format!("Koios answered {status}: {cut}")
}

/// Submits a CBOR-encoded transaction to the Koios API.
///
/// This function decodes the provided CBOR-encoded transaction from a hex string into binary
/// data and sends it to the Koios API for submission. The target network (Preprod or Mainnet)
/// is determined by the `network_flag`.
///
/// # Arguments
///
/// * `tx_cbor` - A string containing the hex-encoded CBOR transaction.
/// * `network_flag` - A boolean flag specifying the network:
///     - `true` for Preprod.
///     - `false` for Mainnet.
///
/// # Returns
///
/// * `Ok(Value)` - Koios's answer: the transaction's id, as a JSON string.
/// * `Err(Error)` - A [`SubmitError`] when it didn't go through, or may have:
///   only [`SubmitError::MaybeSent`] may have gone, so a caller must never
///   take a failed submit for one that wasn't sent.
///
/// # Behavior
///
/// - Decodes the transaction CBOR hex string into raw binary data.
/// - Sends the binary data as the body of a POST request with `Content-Type: application/cbor`.
pub async fn submit_tx(tx_cbor: String, network_flag: bool) -> Result<Value> {
    let url: String = koios_url(network_flag, "submittx");

    // Decode the hex string into binary data
    let data: Vec<u8> = hex::decode(&tx_cbor).context("Invalid hex in tx cbor")?;

    let response: Response = match HTTP_CLIENT
        .post(url)
        .header("Content-Type", "application/cbor")
        .body(data) // Send the raw binary data as the body of the request
        .send()
        .await
    {
        Ok(response) => response,
        Err(e) if never_sent(&e) => {
            let why = format!("Koios couldn't be reached: {}", with_causes(&e));
            return Err(SubmitError::NotSent(why).into());
        }
        // A timeout or a connection lost once the request went: Koios may
        // have passed it on.
        Err(e) => {
            let why = format!("no answer: {}", with_causes(&e));
            return Err(SubmitError::MaybeSent(why).into());
        }
    };
    let status: StatusCode = response.status();
    // Koios's gateway answers a 429 before passing anything on.
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(
            SubmitError::NotSent(format!("Koios answered {status}: try again later")).into(),
        );
    }
    if status.is_server_error() {
        let body = response.text().await.unwrap_or_default();
        return Err(SubmitError::MaybeSent(answered(status, &body)).into());
    }
    let text: String = match response.text().await {
        Ok(text) => text,
        Err(e) if !status.is_client_error() => {
            return Err(SubmitError::MaybeSent(format!(
                "Koios answered {status}, and its answer can't be read: {}",
                with_causes(&e)
            ))
            .into());
        }
        // A refusal whose words were lost is a refusal still.
        Err(_) => String::new(),
    };
    if status.is_client_error() {
        // A Koios instance whose node was down answered: it never reached
        // the network.
        if text.contains("TxSubmitConnectionError") {
            return Err(SubmitError::NotSent(answered(status, &text)).into());
        }
        // Newer nodes say so from their mempool, before the ledger would,
        // when every input is spent.
        if text.contains("BadInputsUTxO") || text.contains("All inputs are spent") {
            return Err(SubmitError::Spent(answered(status, &text)).into());
        }
        return Err(SubmitError::Refused(answered(status, &text)).into());
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(id) if status.is_success() && id.is_string() => Ok(id),
        // Taken, with an answer that isn't a transaction's id: it may well
        // be on its way.
        _ => Err(SubmitError::MaybeSent(answered(status, &text)).into()),
    }
}

/// The address holding the ADA Handle `asset_name` (no `$`), as Koios
/// reports it. A handle held at a script's address resolves like any other,
/// the Seedelf contract's own included: the ledger takes a payment there, so
/// the caller warns that it carries no datum rather than refusing it (chunk
/// 51, cli#2; the owner's B16 (2)). `_wallet_addr` is no longer read: it
/// stays so the signature doesn't change.
pub async fn ada_handle_address(
    asset_name: String,
    network_flag: bool,
    cip68_flag: bool,
    _variant: u64,
    _wallet_addr: String,
    ada_handle_policy_id: &str,
) -> Result<String, String> {
    // Candidate token-name encodings to try, in order. A non-CIP68 lookup
    // falls back to the CIP68 (000de140-prefixed) name — at most two attempts,
    // iterated rather than recursed so there is no unbounded call depth.
    let cip68_name: String = "000de140".to_string() + &hex::encode(&asset_name);
    let candidates: Vec<String> = if cip68_flag {
        vec![cip68_name]
    } else {
        vec![hex::encode(&asset_name), cip68_name]
    };

    for token_name in candidates {
        // Build query params via `.query()` so values are URL-encoded rather
        // than interpolated raw into the URL string.
        let url: String = koios_url(network_flag, "asset_nft_address");
        let response: Response = match HTTP_CLIENT
            .get(url)
            .query(&[
                ("_asset_policy", ada_handle_policy_id),
                ("_asset_name", token_name.as_str()),
            ])
            .header("Content-Type", "application/json")
            .send()
            .await
            .and_then(|r| r.error_for_status())
        {
            Ok(resp) => resp,
            Err(err) => return Err(format!("HTTP request failed: {err}")),
        };

        let outcome: Value = response
            .json()
            .await
            .map_err(|e| format!("Failed to parse ADA handle response: {e}"))?;
        let vec_outcome = serde_json::from_value::<Vec<serde_json::Value>>(outcome)
            .map_err(|e| format!("Failed to parse outcome as array: {e}"))?;

        if let Some(payment_address) = vec_outcome
            .first()
            .and_then(|obj| obj.get("payment_address"))
            .and_then(|val| val.as_str())
        {
            return Ok(payment_address.to_string());
        }
    }

    Err("Payment address not found".to_string())
}

pub async fn utxo_info(utxo: &str, network_flag: bool) -> Result<Vec<UtxoResponse>, Error> {
    // this will limit to 1000 utxos which is ok for an address as that is a cip30 wallet
    // if you have 1000 utxos in that wallets that cannot pay for anything then something
    // is wrong in that wallet
    let url: String = koios_url(network_flag, "utxo_info");

    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "_utxo_refs": [utxo],
        "_extended": true
    });

    // Make the POST request
    let response: Response = HTTP_CLIENT
        .post(url)
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .json(&payload)
        .send()
        .await?
        .error_for_status()?;

    let utxos: Vec<UtxoResponse> = response.json().await?;

    Ok(utxos)
}

// make it so it only works for nfts
pub async fn nft_utxo(
    policy_id: String,
    token_name: String,
    network_flag: bool,
) -> Result<Vec<UtxoResponse>, Error> {
    let url: String = koios_url(network_flag, "asset_utxos");

    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "_asset_list": [[policy_id, token_name]],
        "_extended": true
    });

    // Make the POST request
    let response: Response = HTTP_CLIENT
        .post(url)
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .json(&payload)
        .send()
        .await?
        .error_for_status()?;

    let utxos: Vec<UtxoResponse> = response.json().await?;

    if utxos.len() > 1 {
        return Ok(vec![]);
    }

    Ok(utxos)
}

#[derive(Deserialize)]
struct MintCount {
    policy_id: String,
    asset_name: String,
    mint_cnt: u64,
}

/// The names under a policy with exactly one positive mint in chain history.
/// Query the whole candidate set together rather than disclosing a payee.
/// A missing or malformed history answer is an error, never permission to pay.
pub async fn minted_once(
    policy_id: &str,
    names: &HashSet<String>,
    network_flag: bool,
) -> Result<HashSet<String>> {
    let mut ordered: Vec<&str> = names.iter().map(String::as_str).collect();
    ordered.sort();
    let mut once = HashSet::new();
    // 17 bytes of JSON plus 128 per policy and full name. A 40th exceeds Koios's 5,120 bytes.
    const NAMES_PER_REQUEST: usize = 39;
    for batch in ordered.chunks(NAMES_PER_REQUEST) {
        let body = serde_json::json!({
            "_asset_list": batch.iter().map(|name| [policy_id, name]).collect::<Vec<_>>()
        });
        let rows: Vec<MintCount> = HTTP_CLIENT
            .post(koios_url(
                network_flag,
                "asset_info?select=policy_id,asset_name,mint_cnt",
            ))
            .header("accept", "application/json")
            .json(&body)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        let mut seen = HashSet::new();
        for row in rows {
            if row.policy_id != policy_id
                || !batch.contains(&row.asset_name.as_str())
                || !seen.insert(row.asset_name.clone())
            {
                anyhow::bail!("Koios returned invalid Seedelf mint history");
            }
            if row.mint_cnt == 1 {
                once.insert(row.asset_name);
            }
        }
        if seen.len() != batch.len() {
            anyhow::bail!("Koios omitted a Seedelf's mint history");
        }
    }
    Ok(once)
}

#[derive(Debug, Deserialize, Clone, Default)]
pub struct ResolvedDatum {
    pub datum_hash: Option<String>,
    pub creation_tx_hash: String,
    pub value: Value,
    pub bytes: Option<String>,
}

pub async fn datum_from_datum_hash(
    datum_hash: String,
    network_flag: bool,
) -> Result<Vec<ResolvedDatum>, Error> {
    let url: String = koios_url(network_flag, "datum_info");

    // Prepare the request payload
    let payload: Value = serde_json::json!({
        "_datum_hashes": [datum_hash],
    });

    // Make the POST request
    let response: Response = HTTP_CLIENT
        .post(url)
        .header("accept", "application/json")
        .header("content-type", "application/json")
        .json(&payload)
        .send()
        .await?
        .error_for_status()?;

    let datums: Vec<ResolvedDatum> = response.json().await?;
    Ok(datums)
}

#[derive(Debug, Deserialize, Clone, Default)]
pub struct History {
    pub tx_hash: String,
    pub epoch_no: u64,
    pub block_height: Option<u64>,
    pub block_time: i64,
}

pub async fn asset_history(
    policy_id: String,
    token_name: String,
    network_flag: bool,
    limit: u64,
) -> Result<Vec<History>> {
    let url: String = koios_url(
        network_flag,
        &format!(
            "asset_txs?_asset_policy={policy_id}&_asset_name={token_name}&_after_block_height=50000&_history=true&limit={limit}"
        ),
    );

    let response: Response = HTTP_CLIENT
        .get(url)
        .header("content-type", "application/json")
        .send()
        .await
        .context("Failed to fetch asset history")?
        .error_for_status()
        .context("Koios returned an error for asset history")?;

    let data: Vec<History> = response
        .json()
        .await
        .context("Failed to parse asset history response")?;
    Ok(data)
}

#[derive(Debug, Deserialize, Clone, Default)]
struct TxInfoResponse {
    tx_hash: String,
    block_height: u64,
    inputs: Vec<TxInfoOutput>,
    outputs: Vec<TxInfoOutput>,
}

/// An input or output in `tx_info`: only its address and its inline datum are
/// kept. Every other field, a reference script's JSON among them, is skipped
/// unread, so its depth can't make the response unreadable.
#[derive(Debug, Deserialize, Clone, Default)]
struct TxInfoOutput {
    #[serde(default)]
    payment_addr: Option<PaymentAddr>,
    #[serde(default)]
    inline_datum: Option<InlineDatum>,
}

/// An input's or output's address in `tx_info`: bech32, and its payment
/// credential's hash, hex.
#[derive(Debug, Deserialize, Clone, Default)]
struct PaymentAddr {
    #[serde(default)]
    bech32: Option<String>,
    #[serde(default)]
    cred: Option<String>,
}

impl TxInfoOutput {
    /// The register it's under, if any; no datum is expected sometimes, so
    /// nothing is logged.
    fn register(&self) -> Option<Register> {
        let cbor = hex::decode(&self.inline_datum.as_ref()?.bytes).ok()?;
        register_of_datum(&cbor)
    }

    /// Whether it sits at the script whose hash is `script` (hex), with any
    /// stake part or none: its payment credential is those 28 bytes, and its
    /// address's header says a script holds them. A Shelley address's first
    /// bech32 character after the separator is its header's type, doubled
    /// (the network's bits follow): `z`, `x`, `2` and `w` are the four types
    /// whose payment part is a script's (base with a key's or a script's
    /// stake, pointer, enterprise), and `q`, `y`, `g` and `v` a key's. Koios
    /// lists the KEY address carrying a script's hash with the script's own
    /// (chunk 51, x2#2).
    fn at_script(&self, script: &str) -> bool {
        let Some(address) = &self.payment_addr else {
            return false;
        };
        let held_by_a_script = address
            .bech32
            .as_deref()
            .and_then(|bech32| bech32.rsplit_once('1'))
            .and_then(|(_, data)| data.chars().next())
            .is_some_and(|kind| matches!(kind, 'z' | 'x' | '2' | 'w'));
        held_by_a_script
            && address
                .cred
                .as_deref()
                .is_some_and(|cred| cred.eq_ignore_ascii_case(script))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TxResponse {
    pub tx_hash: String,
    pub block_height: u64,
    pub input_registers: Vec<Register>,
    pub output_registers: Vec<Register>,
}

impl TxResponse {
    /// The registers under `info`'s inputs and outputs, of those `kept` keeps.
    fn from_info_response(info: TxInfoResponse, kept: &impl Fn(&TxInfoOutput) -> bool) -> Self {
        let input_registers = info
            .inputs
            .iter()
            .filter(|input| kept(input))
            .filter_map(TxInfoOutput::register)
            .collect();

        let output_registers = info
            .outputs
            .iter()
            .filter(|output| kept(output))
            .filter_map(TxInfoOutput::register)
            .collect();

        TxResponse {
            tx_hash: info.tx_hash,
            block_height: info.block_height,
            input_registers,
            output_registers,
        }
    }
}

/// Return transaction history of some address.
pub async fn address_transactions(
    network_flag: bool,
    address: String,
) -> Result<Vec<TxResponse>, Error> {
    let payload: Value = serde_json::json!({
        "_addresses": [address],
    });
    transaction_pages(network_flag, "address_txs", &payload, &|_| true).await
}

/// Return the transaction history of a script (its hash, hex): every
/// transaction that made or spent an output at it, whatever its address's
/// delegation part, with the registers there alone. The wallet contract's is
/// what `util history` reads, so it finds what was paid to the contract's
/// staked form too, where every CLI up to 0.4.10 paid it (chunk 51). Koios
/// lists a credential's transactions by its 28 bytes, so the KEY address
/// carrying the script's hash comes too: no key spends from it, and a
/// register there is no one's receipt (chunk 51, x2#2).
pub async fn script_transactions(
    network_flag: bool,
    script_hash: &str,
) -> Result<Vec<TxResponse>, Error> {
    let payload: Value = serde_json::json!({
        "_payment_credentials": [script_hash],
    });
    let at_the_script = |place: &TxInfoOutput| place.at_script(script_hash);
    transaction_pages(network_flag, "credential_txs", &payload, &at_the_script).await
}

/// Every transaction a Koios transaction list (`address_txs`,
/// `credential_txs`) answers, newest first, each once, with the registers
/// under its inputs and outputs that `kept` keeps. The list is read 65 at a
/// time in a fixed order: a transaction that lands between two requests moves
/// the rest down one, so a page can repeat the last row of the one before,
/// and that row is kept once (chunk 51, r1#1).
async fn transaction_pages(
    network_flag: bool,
    list: &str,
    payload: &Value,
    kept: &impl Fn(&TxInfoOutput) -> bool,
) -> Result<Vec<TxResponse>, Error> {
    let address_tx_url: String = koios_url(network_flag, list);

    let tx_info_url: String = koios_url(network_flag, "tx_info");

    let mut all_txs: Vec<TxResponse> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut offset: usize = 0;
    let shift: usize = 65;

    loop {
        // The order koios.ts asks `credential_txs` for, written as it writes it.
        let address_response: Response = HTTP_CLIENT
            .post(format!(
                "{address_tx_url}?order=block_height.desc,tx_hash.asc&offset={offset}&limit={shift}"
            ))
            .header("accept", "application/json")
            .header("content-type", "application/json")
            .json(payload)
            .send()
            .await?
            .error_for_status()?;

        let history: Vec<History> = address_response.json().await?;
        // Each transaction once: one a page repeats is left out.
        let tx_hashes: Vec<String> = history
            .iter()
            .map(|h| h.tx_hash.clone())
            .filter(|tx_hash| seen.insert(tx_hash.clone()))
            .collect();

        if !tx_hashes.is_empty() {
            let tx_info_payload: Value = serde_json::json!({
                "_tx_hashes": tx_hashes,
                "_inputs": true,
                "_metadata": false,
                "_assets": false,
                "_withdrawals": false,
                "_certs": false,
                "_scripts": true,
                "_bytecode": false
            });

            let tx_info_response: Response = HTTP_CLIENT
                .post(tx_info_url.clone())
                .header("accept", "application/json")
                .header("content-type", "application/json")
                .json(&tx_info_payload)
                .send()
                .await?
                .error_for_status()?;

            let txs: Vec<TxInfoResponse> = tx_info_response.json().await?;
            let mut tx_responses: Vec<TxResponse> = txs
                .into_iter()
                .map(|info| TxResponse::from_info_response(info, kept))
                .collect();

            // Append the retrieved transactions to the main list
            all_txs.append(&mut tx_responses);
        }

        // A short page is the last.
        if history.len() < shift {
            break;
        }
        offset += shift;
    }

    Ok(all_txs)
}

/// Current-epoch protocol parameters used to price transactions.
///
/// Gov can change cost models and unit prices independently per network now,
/// so we fetch these per command rather than baking them in.
#[derive(Debug, Clone)]
pub struct ProtocolParameters {
    /// The linear fee: `min_fee_a` lovelace per byte plus `min_fee_b`.
    pub min_fee_a: u64,
    pub min_fee_b: u64,
    pub coins_per_utxo_size: u64,
    /// What registering a stake key locks up, returned when it's unregistered.
    pub key_deposit: u64,
    /// What registering a DRep locks up, returned when it retires. `None`
    /// when Koios leaves it out, or gives one that isn't a lovelace amount up
    /// to [`MAX_DREP_DEPOSIT`]: only registering a DRep needs it, and that
    /// refuses to guess, so no other build fails over it.
    pub drep_deposit: Option<u64>,
    pub price_mem: f64,
    pub price_step: f64,
    pub cost_model_v3: Vec<i64>,
    /// Plutus V1's and V2's cost models: empty when Koios leaves them out, so
    /// only what runs a V1 or V2 script (a DEX order's cancel) fails over it.
    pub cost_model_v1: Vec<i64>,
    pub cost_model_v2: Vec<i64>,
    /// What a byte of reference script costs, before Conway's tiers (see
    /// `seedelf_core::build::reference_script_fee`): a fraction, exactly as
    /// the ledger keeps it.
    pub min_fee_ref_script_cost_per_byte: Ratio,
}

/// A fraction, `numerator / denominator`, as the ledger keeps a price.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ratio {
    pub numerator: u64,
    pub denominator: u64,
}

impl Ratio {
    /// A whole number.
    pub const fn whole(n: u64) -> Self {
        Ratio {
            numerator: n,
            denominator: 1,
        }
    }

    /// A number as Koios writes it, a JSON number or a string, exactly:
    /// `12.5` is 25/2. `None` for anything else, a negative number too.
    fn exact(value: &Value) -> Option<Self> {
        let text = match value {
            Value::Number(n) => n.to_string(),
            Value::String(s) => s.clone(),
            _ => return None,
        };
        let (mantissa, exponent) = match text.split_once(['e', 'E']) {
            Some((m, e)) => (m, e.parse::<i32>().ok()?),
            None => (text.as_str(), 0),
        };
        let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
        let digits = format!("{whole}{fraction}");
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let scale = exponent.checked_sub(i32::try_from(fraction.len()).ok()?)?;
        let mut numerator: u128 = digits.parse().ok()?;
        let mut denominator: u128 = 1;
        if scale >= 0 {
            numerator = numerator.checked_mul(10u128.checked_pow(scale.unsigned_abs())?)?;
        } else {
            denominator = 10u128.checked_pow(scale.unsigned_abs())?;
        }
        let (mut a, mut b) = (numerator, denominator);
        while b != 0 {
            (a, b) = (b, a % b);
        }
        Some(Ratio {
            numerator: u64::try_from(numerator / a.max(1)).ok()?,
            denominator: u64::try_from(denominator / a.max(1)).ok()?,
        })
    }
}

impl std::fmt::Display for Ratio {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.denominator == 1 {
            write!(f, "{}", self.numerator)
        } else {
            write!(f, "{}/{}", self.numerator, self.denominator)
        }
    }
}

/// The most [`ProtocolParameters::from_koios`] takes for each parameter,
/// generously above mainnet's and preprod's in 2026 (44 and 155,381 lovelace,
/// 4,310 a byte, a 2 ₳ deposit, a 500 ₳ DRep deposit, prices of 0.0577 and
/// 0.0000721, 15 lovelace a byte of reference script). The ledger takes any overpayment, so a wrong
/// answer from Koios would otherwise raise every fee, minimum and deposit the
/// wallet pays, unseen.
pub const MAX_MIN_FEE_A: u64 = 1_000;
pub const MAX_MIN_FEE_B: u64 = 2_000_000;
pub const MAX_COINS_PER_UTXO_SIZE: u64 = 20_000;
pub const MAX_KEY_DEPOSIT: u64 = 10_000_000;
pub const MAX_DREP_DEPOSIT: u64 = 5_000_000_000;
pub const MAX_PRICE_MEM: f64 = 0.577;
pub const MAX_PRICE_STEP: f64 = 0.000721;
pub const MAX_MIN_FEE_REF_SCRIPT_COST_PER_BYTE: u64 = 150;

impl ProtocolParameters {
    /// Reads the parameters from one row of Koios's `epoch_params` response.
    /// Split from [`epoch_params`] so callers that fetch Koios JSON
    /// themselves (the web wallet, through WebAssembly) parse it the same way.
    /// Refuses any parameter over its limit (see [`MAX_MIN_FEE_A`] and the
    /// rest), but `drep_deposit`, which reads as unknown instead.
    pub fn from_koios(params: &Value) -> Result<Self> {
        // Koios gives lovelace amounts as numbers or as strings.
        let lovelace = |field: &str, most: u64| -> Result<u64> {
            let value: u64 = params[field]
                .as_u64()
                .or_else(|| params[field].as_str().and_then(|s| s.parse().ok()))
                .ok_or_else(|| anyhow!("Missing {field}"))?;
            if value > most {
                return Err(looks_wrong(field, value, most));
            }
            Ok(value)
        };
        let price = |field: &str, most: f64| -> Result<f64> {
            let value: f64 = params[field]
                .as_f64()
                .ok_or_else(|| anyhow!("Missing {field}"))?;
            if !(0.0..=most).contains(&value) {
                return Err(looks_wrong(field, value, most));
            }
            Ok(value)
        };
        let min_fee_a: u64 = lovelace("min_fee_a", MAX_MIN_FEE_A)?;
        let min_fee_b: u64 = lovelace("min_fee_b", MAX_MIN_FEE_B)?;
        let coins_per_utxo_size: u64 = lovelace("coins_per_utxo_size", MAX_COINS_PER_UTXO_SIZE)?;
        let key_deposit: u64 = lovelace("key_deposit", MAX_KEY_DEPOSIT)?;
        // Every build parses these, and only a DRep's registration needs this
        // one: off the network's, it's unknown and the registration refuses,
        // where every payment failed (release review C34). The ledger takes
        // only the exact deposit anyway.
        let drep_deposit = lovelace("drep_deposit", MAX_DREP_DEPOSIT).ok();
        let price_mem: f64 = price("price_mem", MAX_PRICE_MEM)?;
        let price_step: f64 = price("price_step", MAX_PRICE_STEP)?;
        let per_byte = "min_fee_ref_script_cost_per_byte";
        if params[per_byte].as_f64().is_some_and(|v| v < 0.0) {
            return Err(looks_wrong(
                per_byte,
                &params[per_byte],
                MAX_MIN_FEE_REF_SCRIPT_COST_PER_BYTE,
            ));
        }
        let min_fee_ref_script_cost_per_byte =
            Ratio::exact(&params[per_byte]).ok_or_else(|| anyhow!("Missing {per_byte}"))?;
        if u128::from(min_fee_ref_script_cost_per_byte.numerator)
            > u128::from(MAX_MIN_FEE_REF_SCRIPT_COST_PER_BYTE)
                * u128::from(min_fee_ref_script_cost_per_byte.denominator)
        {
            return Err(looks_wrong(
                per_byte,
                min_fee_ref_script_cost_per_byte,
                MAX_MIN_FEE_REF_SCRIPT_COST_PER_BYTE,
            ));
        }
        let cost_model_v3: Vec<i64> = params["cost_models"]["PlutusV3"]
            .as_array()
            .ok_or_else(|| anyhow!("Missing PlutusV3 cost model"))?
            .iter()
            .map(|v| v.as_i64().ok_or_else(|| anyhow!("Non-integer cost entry")))
            .collect::<Result<Vec<_>>>()?;
        let older = |version: &str| -> Result<Vec<i64>> {
            params["cost_models"][version]
                .as_array()
                .map_or(&[][..], Vec::as_slice)
                .iter()
                .map(|v| v.as_i64().ok_or_else(|| anyhow!("Non-integer cost entry")))
                .collect()
        };
        let cost_model_v1 = older("PlutusV1")?;
        let cost_model_v2 = older("PlutusV2")?;

        Ok(ProtocolParameters {
            min_fee_a,
            min_fee_b,
            coins_per_utxo_size,
            key_deposit,
            drep_deposit,
            price_mem,
            price_step,
            cost_model_v3,
            cost_model_v1,
            cost_model_v2,
            min_fee_ref_script_cost_per_byte,
        })
    }
}

/// A parameter from Koios over its limit, in words.
fn looks_wrong(
    field: &str,
    value: impl std::fmt::Display,
    most: impl std::fmt::Display,
) -> anyhow::Error {
    anyhow!(
        "The network's {field} from Koios looks wrong: {value}, where at most {most} is expected. Nothing was built; try again later"
    )
}

/// Fetch the current epoch's protocol parameters from Koios.
pub async fn epoch_params(network_flag: bool) -> Result<ProtocolParameters> {
    let url: String = koios_url(network_flag, "epoch_params?limit=1");

    let response: Vec<Value> = HTTP_CLIENT
        .get(&url)
        .send()
        .await
        .context("Failed To Fetch Epoch Params")?
        .error_for_status()
        .context("Koios returned an error for epoch_params")?
        .json()
        .await
        .context("Failed To Parse Epoch Params")?;
    let params: Value = response
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("Empty Epoch Params Response"))?;

    ProtocolParameters::from_koios(&params)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_deep_datum_or_script_in_a_transaction_leaves_the_history_readable() {
        let register = Register::create(seedelf_crypto::schnorr::random_scalar()).unwrap();
        let levels = 100_000;
        let deep_datum = format!(
            r#"{{"bytes":"{}00","value":{}{{"int":0}}{}}}"#,
            "81".repeat(levels),
            r#"{"list":["#.repeat(levels),
            "]}".repeat(levels),
        );
        let deep_script = format!(
            r#"{{"hash":"ab","size":1,"type":"timelock","bytes":"00","value":{}{{"type":"sig"}}{}}}"#,
            r#"{"type":"all","scripts":["#.repeat(levels),
            "]}".repeat(levels),
        );
        let ours = format!(
            r#"{{"bytes":"{}","value":{{"constructor":0}}}}"#,
            hex::encode(register.to_vec().unwrap())
        );
        // As `tx_info` lists a transaction, with `_scripts`.
        let page = format!(
            r#"[{{"tx_hash":"00","block_height":7,"inputs":[{{"inline_datum":{deep_datum},"reference_script":null}},{{"inline_datum":null}}],"outputs":[{{"inline_datum":{ours},"reference_script":{deep_script}}}],"plutus_contracts":[{{"input":{{"redeemer":{{"datum":{{"value":{deep_datum}}}}}}}}}]}}]"#
        );
        let txs: Vec<TxInfoResponse> = serde_json::from_str(&page).unwrap();
        let tx = TxResponse::from_info_response(txs.into_iter().next().unwrap(), &|_| true);
        assert!(tx.input_registers.is_empty());
        assert_eq!(tx.output_registers, vec![register]);
    }

    /// `tx_info` gives an input's or output's address and its payment
    /// credential: it's at a script only where its address's header is one
    /// of the four types whose payment part is a script's, and the credential
    /// is that script's. Koios lists the KEY address carrying a script's hash
    /// with the script's (chunk 51, x2#2).
    #[test]
    fn a_place_is_at_a_script_only_where_a_script_holds_its_credential() {
        let script = "94bca9c099e84ffd90d150316bb44c31a78702239076a0a80ea4a469";
        let place = |bech32: &str, cred: &str| TxInfoOutput {
            payment_addr: Some(PaymentAddr {
                bech32: Some(bech32.to_string()),
                cred: Some(cred.to_string()),
            }),
            inline_datum: None,
        };
        // The wallet contract on preprod, and the KEY address with its hash.
        let contract = "addr_test1wz2te2wqn85yllvs69grz6a5fsc60pczywg8dg9gp6j2g6g7mzn9f";
        let key = "addr_test1vz2te2wqn85yllvs69grz6a5fsc60pczywg8dg9gp6j2g6ghn7njf";
        assert!(place(contract, script).at_script(script));
        assert!(place(contract, &script.to_uppercase()).at_script(script));
        assert!(!place(key, script).at_script(script));
        // Each header type by its address's first character: a script's
        // payment part, then a key's.
        for kind in ['z', 'x', '2', 'w'] {
            assert!(
                place(&format!("addr1{kind}2te2wq"), script).at_script(script),
                "{kind}"
            );
        }
        for kind in ['q', 'y', 'g', 'v'] {
            assert!(
                !place(&format!("addr1{kind}2te2wq"), script).at_script(script),
                "{kind}"
            );
        }
        // Another script's credential, and no address at all.
        assert!(!place(contract, &"ab".repeat(28)).at_script(script));
        assert!(!TxInfoOutput::default().at_script(script));
    }
}
