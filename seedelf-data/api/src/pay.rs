//! The pay page's reads (web wallet chunk 60): the static page on GitHub
//! Pages where anyone pays Seedelfs from their own browser wallet
//! (`seedelf-platform/seedelf-web-wallet/pay/`). Koios's public tier sends a
//! page on another site no `Access-Control-Allow-Origin`, only its preflight
//! does (its tiers page: CORS restricted without a key), so a browser can't
//! read it from there. This server answers the page instead, on both
//! networks, with two routes:
//!
//! - `GET /pay/v1/{network}/names`: every Seedelf name unspent at the
//!   contract with the row that holds it, and the tip, in the names answer's
//!   shape (`/seedelf/v1/mainnet/names`). The page finds the Seedelf it pays
//!   among them on its own device, so no request names one.
//! - `GET /pay/v1/{network}/params`: the newest epoch's protocol parameters,
//!   one `epoch_params` row.
//!
//! **Mainnet** is the private index's names answer and `epoch_params`' own,
//! each kept a block. **Preprod** has no chain here, so it's Koios's, read
//! by this server: `tip` and the contract's `credential_utxos` (1,000 rows a
//! request), and `epoch_params`. Each answer is kept [`Times::names`] /
//! [`Times::params`], read once at a time, within [`KOIOS_BUDGET`] requests
//! a day: what the relay leaves of the public tier's 5,000 for this address
//! (its own 4,000, `messaging::view`), with room to spare. When Koios can't
//! be read (down, a 429, the day's budget spent), an answer up to
//! [`Times::stale`] old is sent; with none, a 503.
//!
//! CORS lets [`ORIGINS`] read these routes and nothing else of the server's
//! (`edge::cors`). What the server learns from a read: that someone has the
//! page open, from the address every request comes from; never a name, an
//! address of theirs or a payment. What Koios learns: that this server read
//! the contract, as anyone may.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, bail, ensure};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{RawQuery, State};
use axum::response::Response;
use axum::routing::get;
use reqwest::header::{ACCEPT, CONTENT_TYPE, RETRY_AFTER};
use serde::Deserialize;
use serde::de::{DeserializeOwned, IgnoredAny};
use tracing::warn;

use crate::constants::CONTRACT_HASH;
use crate::ids::hex_bytes;
use crate::private::{TipView, names_answer, names_json};
use crate::public::ledger::params_answer;
use crate::public::query::Query;
use crate::row::{Asset, Point, Row};
use crate::state::{ApiError, AppState, Throttle, failure, json};

/// The pages that may read these routes: the pay page's own address.
pub const ORIGINS: [&str; 1] = ["https://logical-mechanism.github.io"];

/// Where these routes start, and all CORS opens to [`ORIGINS`].
pub const PREFIX: &str = "/pay/v1/";

/// Koios requests a day (UTC) for preprod's answers: [`Times::DEFAULT`]'s
/// keeping makes about 1,000 at most if the page were open all day long;
/// past these, kept answers are sent until the day ends.
pub const KOIOS_BUDGET: u32 = 600;

/// One request to Koios: a page of the contract is about 1.4 MB.
const KOIOS_DEADLINE: Duration = Duration::from_secs(15);

/// The most a Koios answer may be.
const MAX_ANSWER: usize = 16 << 20;

/// Koios's most rows to one request.
const PAGE: usize = 1000;

/// The most pages the contract is read in: more rows than this is refused.
const MAX_PAGES: usize = 20;

/// How long a request waits for the read another started.
const WAIT: Duration = Duration::from_secs(20);

/// Failures in a row before Koios is left alone for [`REST`]; a 429 rests
/// for its `Retry-After`, or [`REST_429`], whichever is less.
const FAILURES: u32 = 5;
const REST: Duration = Duration::from_secs(10 * 60);
const REST_429: Duration = Duration::from_secs(60 * 60);

/// Preprod's slots: Shelley's first, 86,400, began 2022-06-21 00:00 UTC, one
/// a second (the wallet's `networks.ts`, `SHELLEY.preprod`).
const PREPROD_SHELLEY_OFFSET: i64 = 1_655_683_200;

/// A preprod slot, from its time.
pub fn preprod_slot(time: i64) -> i64 {
    time - PREPROD_SHELLEY_OFFSET
}

/// The pay page's routes' state: mainnet's from the index, preprod's from Koios.
pub struct Pay {
    state: Arc<AppState>,
    preprod: Preprod,
}

impl Pay {
    pub fn new(state: Arc<AppState>, preprod: Preprod) -> Self {
        Pay { state, preprod }
    }

    /// Mainnet's routes alone: preprod's ask Koios nothing and answer 503,
    /// having no budget (a test's app).
    pub fn mainnet_only(state: Arc<AppState>) -> Self {
        let preprod = Preprod::with("http://127.0.0.1:1/api/v1", Times::DEFAULT, 0)
            .expect("a client with no TLS to set up");
        Pay { state, preprod }
    }
}

pub fn routes() -> Router<Arc<Pay>> {
    Router::new()
        .route("/pay/v1/mainnet/names", get(mainnet_names))
        .route("/pay/v1/mainnet/params", get(mainnet_params))
        .route("/pay/v1/preprod/names", get(preprod_names))
        .route("/pay/v1/preprod/params", get(preprod_params))
}

async fn mainnet_names(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    Ok(json(names_answer(&pay.state).await?))
}

async fn mainnet_params(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    Ok(json(params_answer(&pay.state).await?))
}

async fn preprod_names(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    let preprod = &pay.preprod;
    Ok(json(
        preprod
            .names
            .get(preprod.times.names, preprod.times.stale, || {
                preprod.read_names()
            })
            .await?,
    ))
}

async fn preprod_params(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    let preprod = &pay.preprod;
    Ok(json(
        preprod
            .params
            .get(preprod.times.params, preprod.times.stale, || {
                preprod.read_params()
            })
            .await?,
    ))
}

/// How long preprod's answers are kept: fresh, then sent only when Koios
/// can't be read, up to `stale`.
#[derive(Clone, Copy, Debug)]
pub struct Times {
    pub names: Duration,
    pub params: Duration,
    pub stale: Duration,
}

impl Times {
    /// Names two minutes, so a Seedelf made just now is found soon; the
    /// parameters ten, which change only at an epoch's start; either sent up
    /// to half an hour old while Koios can't answer.
    pub const DEFAULT: Times = Times {
        names: Duration::from_secs(2 * 60),
        params: Duration::from_secs(10 * 60),
        stale: Duration::from_secs(30 * 60),
    };
}

/// Preprod's answers, from Koios.
pub struct Preprod {
    http: reqwest::Client,
    base: String,
    times: Times,
    budget: u32,
    names: Kept,
    params: Kept,
    koios: Mutex<Spend>,
}

/// Koios's use today, and whether it's resting.
#[derive(Default)]
struct Spend {
    day: i64,
    used: u32,
    failures: u32,
    resting_until: Option<Instant>,
}

impl Preprod {
    /// Koios at `base` (`…/api/v1`), `https://` alone, no redirect followed.
    pub fn new(base: &str) -> anyhow::Result<Self> {
        ensure!(
            base.starts_with("https://"),
            "Koios is reached over https:// alone"
        );
        Self::build(base, true, Times::DEFAULT, KOIOS_BUDGET)
    }

    /// A test's: over plain HTTP too, with its own times and day's budget.
    pub fn with(base: &str, times: Times, budget: u32) -> anyhow::Result<Self> {
        Self::build(base, false, times, budget)
    }

    fn build(base: &str, https: bool, times: Times, budget: u32) -> anyhow::Result<Self> {
        Ok(Preprod {
            http: reqwest::Client::builder()
                .connect_timeout(KOIOS_DEADLINE)
                .timeout(KOIOS_DEADLINE)
                .redirect(reqwest::redirect::Policy::none())
                .https_only(https)
                .build()?,
            base: base.trim_end_matches('/').to_string(),
            times,
            budget,
            names: Kept::default(),
            params: Kept::default(),
            koios: Mutex::new(Spend::default()),
        })
    }

    /// The names answer: Koios's tip, then every row at the contract, a page
    /// at a time, each starting after the last row of the one before.
    async fn read_names(&self) -> anyhow::Result<Bytes> {
        let tip: Vec<KoiosTip> = self.ask("tip", "", None).await?;
        let tip = tip.into_iter().next().context("Koios gave no tip")?;
        ensure!(
            hex_bytes(&tip.hash, 32).is_some(),
            "Koios's tip has no block hash"
        );
        let body = serde_json::to_vec(&serde_json::json!({
            "_payment_credentials": [CONTRACT_HASH],
            "_extended": true,
        }))?;
        let mut rows = Vec::new();
        let mut after = String::new();
        for _ in 0..MAX_PAGES {
            let query =
                format!("{after}select={COLUMNS}&order=tx_hash.asc,tx_index.asc&limit={PAGE}");
            let page: Vec<KoiosRow> = self.ask("credential_utxos", &query, Some(&body)).await?;
            let full = page.len() == PAGE;
            if let Some(last) = page.last() {
                // Into the next page's query: a hash, or nothing more is read.
                ensure!(
                    hex_bytes(&last.tx_hash, 32).is_some(),
                    "a row of Koios's has no hash"
                );
                let (hash, index) = (&last.tx_hash, last.tx_index);
                after =
                    format!("or=(tx_hash.gt.{hash},and(tx_hash.eq.{hash},tx_index.gt.{index}))&");
            }
            rows.extend(page.into_iter().filter_map(KoiosRow::row));
            if !full {
                let tip = TipView::at(tip.abs_slot, tip.hash, tip.block_time);
                return names_json("preprod", tip, rows)
                    .map_err(|_| anyhow::anyhow!("the names answer couldn't be written"));
            }
        }
        bail!("the contract holds more than {} rows", MAX_PAGES * PAGE)
    }

    /// The newest epoch's parameters, as the wallet asks Koios for them.
    async fn read_params(&self) -> anyhow::Result<Bytes> {
        let rows: Vec<serde_json::Value> = self.ask("epoch_params", "limit=1", None).await?;
        let row = rows
            .into_iter()
            .next()
            .context("Koios gave no protocol parameters")?;
        ensure!(
            row.get("epoch_no").is_some_and(serde_json::Value::is_u64),
            "Koios's protocol parameters have no epoch"
        );
        Ok(Bytes::from(serde_json::to_vec(&[row])?))
    }

    /// One request to Koios, a GET or with `body` a POST, within the day's
    /// budget and unless it's resting; its JSON, read to at most [`MAX_ANSWER`].
    async fn ask<T: DeserializeOwned>(
        &self,
        route: &str,
        query: &str,
        body: Option<&[u8]>,
    ) -> anyhow::Result<T> {
        self.spend()?;
        let url = match query {
            "" => format!("{}/{route}", self.base),
            query => format!("{}/{route}?{query}", self.base),
        };
        let request = match body {
            None => self.http.get(url),
            Some(body) => self
                .http
                .post(url)
                .header(CONTENT_TYPE, "application/json")
                .body(body.to_vec()),
        };
        match answered::<T>(request.header(ACCEPT, "application/json")).await {
            Ok(Ok(value)) => {
                self.koios.lock().expect("koios lock").failures = 0;
                Ok(value)
            }
            Ok(Err(after)) => {
                self.rest(Some(after));
                bail!("Koios answered 429")
            }
            Err(error) => {
                self.rest(None);
                Err(error)
            }
        }
    }

    /// Takes one request from today's budget, or says why not.
    fn spend(&self) -> anyhow::Result<()> {
        let mut spend = self.koios.lock().expect("koios lock");
        if let Some(until) = spend.resting_until {
            ensure!(Instant::now() >= until, "Koios is left alone for now");
            spend.resting_until = None;
        }
        let today = unix_now().div_euclid(86_400);
        if spend.day != today {
            spend.day = today;
            spend.used = 0;
        }
        ensure!(
            spend.used < self.budget,
            "today's {} Koios requests are spent",
            self.budget
        );
        spend.used += 1;
        Ok(())
    }

    /// A failure: a 429 rests for `after`; [`FAILURES`] in a row, for [`REST`].
    fn rest(&self, after: Option<Duration>) {
        let mut spend = self.koios.lock().expect("koios lock");
        spend.failures += 1;
        let rest = after.or((spend.failures >= FAILURES).then_some(REST));
        if let Some(rest) = rest {
            spend.resting_until = Some(Instant::now() + rest);
            spend.failures = 0;
        }
    }
}

/// Koios's answer to `request`: its JSON, read to at most [`MAX_ANSWER`], or
/// how long a 429 asks it be left alone.
async fn answered<T: DeserializeOwned>(
    request: reqwest::RequestBuilder,
) -> anyhow::Result<Result<T, Duration>> {
    let mut response = request.send().await?;
    let status = response.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        let after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|v| v.to_str().ok()?.trim().parse::<u64>().ok())
            .map_or(REST_429, |s| Duration::from_secs(s).min(REST_429));
        return Ok(Err(after));
    }
    ensure!(status.is_success(), "Koios answered {status}");
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(
            bytes.len() + chunk.len() <= MAX_ANSWER,
            "Koios's answer is too large"
        );
        bytes.extend_from_slice(&chunk);
    }
    Ok(Ok(serde_json::from_slice(&bytes)?))
}

/// An answer kept, and the gate one read at a time goes through.
#[derive(Default)]
struct Kept {
    answer: Mutex<Option<(Instant, Bytes)>>,
    reading: tokio::sync::Mutex<()>,
}

impl Kept {
    /// The kept answer while it's younger than `fresh`; else a new one from
    /// `read`, one read at a time, with whoever waits on it taking what it
    /// made. A read that fails, or a wait past [`WAIT`], sends the kept
    /// answer while it's younger than `stale`, and a 503 with none.
    async fn get<F, Fut>(
        &self,
        fresh: Duration,
        stale: Duration,
        read: F,
    ) -> Result<Bytes, ApiError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = anyhow::Result<Bytes>>,
    {
        if let Some(bytes) = self.within(fresh) {
            return Ok(bytes);
        }
        let Ok(gate) = tokio::time::timeout(WAIT, self.reading.lock()).await else {
            return self.within(stale).ok_or(ApiError::Busy);
        };
        if let Some(bytes) = self.within(fresh) {
            return Ok(bytes);
        }
        let read = read().await;
        drop(gate);
        match read {
            Ok(bytes) => {
                *self.answer.lock().expect("kept lock") = Some((Instant::now(), bytes.clone()));
                Ok(bytes)
            }
            Err(error) => {
                // Throttled: while Koios rests, every read fails at once.
                static FAILED: Throttle = Throttle::new();
                if FAILED.due() {
                    warn!(
                        error = failure(&error),
                        "the pay page's read of preprod's Koios failed"
                    );
                }
                self.within(stale).ok_or(ApiError::Unavailable(error))
            }
        }
    }

    fn within(&self, age: Duration) -> Option<Bytes> {
        let answer = self.answer.lock().expect("kept lock");
        answer
            .as_ref()
            .filter(|(at, _)| at.elapsed() < age)
            .map(|(_, bytes)| bytes.clone())
    }
}

/// What's asked of each contract row: what a row of the names answer holds.
const COLUMNS: &str =
    "tx_hash,tx_index,address,value,inline_datum,asset_list,reference_script,block_time";

#[derive(Deserialize)]
struct KoiosTip {
    hash: String,
    abs_slot: i64,
    block_time: i64,
}

#[derive(Deserialize)]
struct KoiosRow {
    tx_hash: String,
    tx_index: u64,
    address: String,
    value: String,
    inline_datum: Option<KoiosDatum>,
    asset_list: Option<Vec<KoiosAsset>>,
    reference_script: Option<IgnoredAny>,
    block_time: i64,
}

#[derive(Deserialize)]
struct KoiosDatum {
    bytes: String,
}

#[derive(Deserialize)]
struct KoiosAsset {
    policy_id: String,
    asset_name: String,
    quantity: String,
}

impl KoiosRow {
    /// The names answer's row, as the private index makes one; none for a
    /// row that isn't one Koios would give (a hash that isn't 32 bytes, an
    /// amount that isn't a number, a datum or a token that isn't hex).
    fn row(self) -> Option<Row> {
        let digits =
            |s: &str| !s.is_empty() && s.len() <= 39 && s.bytes().all(|b| b.is_ascii_digit());
        let hex = |s: &str| {
            s.len().is_multiple_of(2)
                && s.bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        };
        hex_bytes(&self.tx_hash, 32)?;
        if !digits(&self.value) || self.address.is_empty() || self.address.len() > 200 {
            return None;
        }
        let datum = match self.inline_datum {
            Some(KoiosDatum { bytes }) if hex(&bytes) => Some(bytes),
            Some(_) => return None,
            None => None,
        };
        let assets = self
            .asset_list
            .unwrap_or_default()
            .into_iter()
            .map(|a| {
                let ok = hex_bytes(&a.policy_id, 28).is_some()
                    && a.asset_name.len() <= 64
                    && hex(&a.asset_name)
                    && digits(&a.quantity);
                ok.then(|| Asset::new(a.policy_id, a.asset_name, a.quantity))
            })
            .collect::<Option<Vec<_>>>()?;
        Some(Row {
            reference: format!("{}#{}", self.tx_hash, self.tx_index),
            address: self.address,
            lovelace: self.value,
            assets,
            datum,
            script: self.reference_script.is_some(),
            created: Point {
                slot: preprod_slot(self.block_time),
                time: self.block_time,
            },
            spent: None,
            made_by: None,
        })
    }
}

fn unix_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_preprod_slot_is_its_time_past_shelleys_start() {
        // Shelley's first preprod slot, and a tip Koios gave (2026-12-16):
        // block 5,535,621, slot 141,733,873.
        assert_eq!(preprod_slot(1_655_769_600), 86_400);
        assert_eq!(preprod_slot(1_797_417_073), 141_733_873);
    }

    #[test]
    fn koios_is_https_alone() {
        assert!(Preprod::new("http://preprod.koios.rest/api/v1").is_err());
        assert!(Preprod::new("https://preprod.koios.rest/api/v1").is_ok());
    }
}
