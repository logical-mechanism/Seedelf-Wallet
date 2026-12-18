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
//! each kept a block. The names fall back to Kupo while db-sync is behind;
//! the parameters have db-sync alone, so the last ones read are sent then
//! (`LastParams`): the wallet reads Koios in that state, and a page can't.
//! **Preprod** has no chain here, so it's Koios's, read
//! by this server: `tip` and the contract's `credential_utxos` (1,000 rows a
//! request), and `epoch_params`. Each answer is kept [`Times::names`] /
//! [`Times::params`], read once at a time and to its end whoever still
//! waits, within [`KOIOS_BUDGET`] requests a day, paced through the day
//! (`due`): what the relay leaves of the public tier's 5,000 for this
//! address (its own 4,000, `messaging::view`), with room to spare. When
//! Koios can't be read (down, a 429, no request due yet), an answer up to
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

use crate::constants::{CONTRACT_HASH, epoch_at, epoch_start};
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

/// Koios requests a day (UTC) for preprod's answers. A names read is the tip
/// and a request a page of the contract, so [`Times::DEFAULT`]'s keeping
/// alone would make 1,400 and more a day were the names asked for all day
/// long. The budget is paced instead (`due`): a read waits its turn while
/// the kept answer is sent, so steady use, or a script's, slows the reads
/// and never spends the day.
pub const KOIOS_BUDGET: u32 = 600;

/// Of the day's budget, what may be spent at once however early in the day;
/// the rest comes due evenly as the day goes, a request every 160 seconds.
const BURST: u32 = 60;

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
    /// Mainnet's parameters as last read, for while db-sync can't give them.
    params: LastParams,
}

impl Pay {
    pub fn new(state: Arc<AppState>, preprod: Preprod) -> Self {
        Pay {
            state,
            preprod,
            params: LastParams::default(),
        }
    }

    /// Mainnet's routes alone: preprod's ask Koios nothing and answer 503,
    /// having no budget (a test's app).
    pub fn mainnet_only(state: Arc<AppState>) -> Self {
        let preprod = Preprod::with("http://127.0.0.1:1/api/v1", Times::DEFAULT, 0)
            .expect("a client with no TLS to set up");
        Pay::new(state, preprod)
    }
}

/// How long into an epoch the one before's parameters are still sent:
/// db-sync takes a while to reach a new epoch, and is behind until it has.
const INTO_NEXT_EPOCH: i64 = 60 * 60;

/// Mainnet's protocol parameters as last read, with their epoch. They change
/// only at an epoch's start, so while db-sync is behind or can't answer
/// (`params_answer` needs its fresh tip) the last ones read are still the
/// epoch's: sent for the rest of that epoch, and [`INTO_NEXT_EPOCH`] into
/// the next. Without them a payer found the Seedelf, its names from Kupo,
/// and every review failed for as long as db-sync was behind. Kept in
/// memory: a restart while db-sync is behind has none, and answers the 503.
#[derive(Default)]
struct LastParams(Mutex<Option<(i64, Bytes)>>);

impl LastParams {
    /// What the route sends at Unix second `now`: `read`, kept for later,
    /// when it's an answer; when db-sync couldn't give one, the last it gave
    /// while that's still good, else `read`'s own refusal.
    fn or_last(&self, read: Result<Bytes, ApiError>, now: i64) -> Result<Bytes, ApiError> {
        let mut last = self.0.lock().expect("params lock");
        match read {
            Ok(bytes) => {
                if last.as_ref().is_none_or(|(_, kept)| *kept != bytes)
                    && let Some(epoch) = epoch_of(&bytes)
                {
                    *last = Some((epoch, bytes.clone()));
                }
                Ok(bytes)
            }
            Err(error @ (ApiError::Behind | ApiError::Busy | ApiError::Unavailable(_))) => last
                .as_ref()
                .filter(|(epoch, _)| still_the_parameters(*epoch, now))
                .map(|(_, bytes)| bytes.clone())
                .ok_or(error),
            Err(error) => Err(error),
        }
    }
}

/// The epoch of a parameters answer, `[{"epoch_no": …, …}]`.
fn epoch_of(answer: &[u8]) -> Option<i64> {
    #[derive(Deserialize)]
    struct Row {
        epoch_no: i64,
    }
    serde_json::from_slice::<Vec<Row>>(answer)
        .ok()?
        .first()
        .map(|row| row.epoch_no)
}

/// Whether epoch `epoch`'s parameters are still sent at Unix second `now`:
/// in that epoch, or within [`INTO_NEXT_EPOCH`] of the next one's start.
fn still_the_parameters(epoch: i64, now: i64) -> bool {
    let current = epoch_at(now);
    current == epoch || (current == epoch + 1 && now - epoch_start(current) < INTO_NEXT_EPOCH)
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
    let read = params_answer(&pay.state).await;
    Ok(json(pay.params.or_last(read, unix_now())?))
}

async fn preprod_names(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    let preprod = &pay.preprod;
    let read = {
        let pay = pay.clone();
        move || async move { pay.preprod.read_names().await }
    };
    Ok(json(
        preprod
            .names
            .get(preprod.times.names, preprod.times.stale, read)
            .await?,
    ))
}

async fn preprod_params(
    State(pay): State<Arc<Pay>>,
    RawQuery(raw): RawQuery,
) -> Result<Response, ApiError> {
    Query::none(raw.as_deref())?;
    let preprod = &pay.preprod;
    let read = {
        let pay = pay.clone();
        move || async move { pay.preprod.read_params().await }
    };
    Ok(json(
        preprod
            .params
            .get(preprod.times.params, preprod.times.stale, read)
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
    /// parameters an hour, which change only at an epoch's start; either sent
    /// up to an hour old while Koios can't be read or no request is due yet.
    /// An hour, since the budget's pacing spaces the reads of a contract of
    /// `MAX_PAGES` pages 56 minutes apart, and a payment built on a tip an
    /// hour old still has an hour to land (the page's `VALID_FOR_SECONDS`).
    pub const DEFAULT: Times = Times {
        names: Duration::from_secs(2 * 60),
        params: Duration::from_secs(60 * 60),
        stale: Duration::from_secs(60 * 60),
    };
}

/// Preprod's answers, from Koios.
pub struct Preprod {
    http: reqwest::Client,
    base: String,
    times: Times,
    budget: u32,
    burst: u32,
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
            burst: BURST,
            names: Kept::default(),
            params: Kept::default(),
            koios: Mutex::new(Spend::default()),
        })
    }

    /// The names answer: Koios's tip, then every row at the contract, a page
    /// at a time, each starting after the last row of the one before.
    async fn read_names(&self) -> anyhow::Result<Bytes> {
        let tip: Vec<KoiosTip> = self.ask(Turn::First, "tip", "", None).await?;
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
            let page: Vec<KoiosRow> = self
                .ask(Turn::Begun, "credential_utxos", &query, Some(&body))
                .await?;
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
        let rows: Vec<serde_json::Value> = self
            .ask(Turn::First, "epoch_params", "limit=1", None)
            .await?;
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
        turn: Turn,
        route: &str,
        query: &str,
        body: Option<&[u8]>,
    ) -> anyhow::Result<T> {
        self.spend(turn, unix_now())?;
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

    /// Takes one request from today's budget at Unix second `now`, or says
    /// why not. A read's first request waits its turn in the day's pacing
    /// ([`due`], [`NotDue`]), which never passes the budget. The rest of a
    /// read once begun are never refused, so a read isn't left half made,
    /// its requests spent for nothing: a day takes at most [`MAX_PAGES`]
    /// requests past its budget, the last read's.
    fn spend(&self, turn: Turn, now: i64) -> anyhow::Result<()> {
        let mut spend = self.koios.lock().expect("koios lock");
        if let Some(until) = spend.resting_until {
            ensure!(Instant::now() >= until, "Koios is left alone for now");
            spend.resting_until = None;
        }
        let today = now.div_euclid(86_400);
        if spend.day != today {
            spend.day = today;
            spend.used = 0;
        }
        if turn == Turn::First && spend.used >= due(self.budget, self.burst, now.rem_euclid(86_400))
        {
            return Err(NotDue.into());
        }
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

/// Where a request to Koios comes in a read: its first, which waits for the
/// day's pacing, or one of a read already begun.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Turn {
    First,
    Begun,
}

/// No request to Koios is due yet today ([`due`]), or the day's are spent:
/// the kept answer is sent meanwhile, and nothing is wrong, so nothing is
/// logged.
#[derive(Debug)]
struct NotDue;

impl std::fmt::Display for NotDue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no Koios request is due yet")
    }
}

impl std::error::Error for NotDue {}

/// How many of a day's `budget` may have been spent `second` seconds into
/// the day: `burst` from its start, and the rest evenly as it goes, all of
/// it by the day's end. Spent as it comes due, the budget lasts the day
/// whatever is asked: the reads slow, and the kept answers are sent between.
fn due(budget: u32, burst: u32, second: i64) -> u32 {
    let burst = burst.min(budget);
    let second = second.clamp(0, 86_400) as u64;
    burst + (u64::from(budget - burst) * second / 86_400) as u32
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
    answer: Arc<Mutex<Option<(Instant, Bytes)>>>,
    reading: Arc<tokio::sync::Mutex<()>>,
}

impl Kept {
    /// The kept answer while it's younger than `fresh`; else a new one from
    /// `read`, one read at a time, with whoever waits on it taking what it
    /// made. A read that fails, or a wait past [`WAIT`], sends the kept
    /// answer while it's younger than `stale`, and a 503 with none.
    ///
    /// A read runs in a task of its own, to its end, and keeps what it made
    /// before the next may begin: the request that began it may be gone by
    /// then (a client that hung up, a proxy that stopped waiting), and
    /// dropped with it, the read's Koios requests were spent for nothing,
    /// one more read after another.
    async fn get<F, Fut>(
        &self,
        fresh: Duration,
        stale: Duration,
        read: F,
    ) -> Result<Bytes, ApiError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = anyhow::Result<Bytes>> + Send + 'static,
    {
        if let Some(bytes) = self.within(fresh) {
            return Ok(bytes);
        }
        let Ok(gate) = tokio::time::timeout(WAIT, self.reading.clone().lock_owned()).await else {
            return self.within(stale).ok_or(ApiError::Busy);
        };
        if let Some(bytes) = self.within(fresh) {
            return Ok(bytes);
        }
        let answer = self.answer.clone();
        let read = read();
        let made = tokio::spawn(async move {
            let made = read.await;
            if let Ok(bytes) = &made {
                *answer.lock().expect("kept lock") = Some((Instant::now(), bytes.clone()));
            }
            drop(gate);
            made
        })
        .await
        .unwrap_or_else(|stopped| Err(anyhow::anyhow!("the read stopped: {stopped}")));
        match made {
            Ok(bytes) => Ok(bytes),
            Err(error) => {
                // Throttled: while Koios rests, every read fails at once.
                static FAILED: Throttle = Throttle::new();
                if !error.is::<NotDue>() && FAILED.due() {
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

    #[test]
    fn the_days_budget_comes_due_as_the_day_goes() {
        assert_eq!(due(600, 60, 0), 60);
        assert_eq!(due(600, 60, 160), 61);
        assert_eq!(due(600, 60, 43_200), 330);
        assert_eq!(due(600, 60, 86_399), 599);
        assert_eq!(due(600, 60, 86_400), 600);
        // A budget under the burst is all due at once, and none of no budget.
        assert_eq!(due(2, 60, 0), 2);
        assert_eq!(due(0, 60, 43_200), 0);
    }

    /// A day's start, in Unix seconds.
    const DAY: i64 = 20_000 * 86_400;

    fn preprod() -> Preprod {
        Preprod::with("http://127.0.0.1:1/api/v1", Times::DEFAULT, KOIOS_BUDGET).unwrap()
    }

    #[test]
    fn a_reads_first_request_waits_its_turn_and_the_rest_dont() {
        let preprod = preprod();
        for _ in 0..BURST {
            preprod.spend(Turn::First, DAY).unwrap();
        }
        let refused = preprod.spend(Turn::First, DAY).unwrap_err();
        assert!(refused.is::<NotDue>(), "{refused}");
        // A read already begun goes on: it's never left half made.
        preprod.spend(Turn::Begun, DAY).unwrap();
        // One came due 160 seconds in, and that read's second request took it.
        assert!(preprod.spend(Turn::First, DAY + 160).is_err());
        preprod.spend(Turn::First, DAY + 320).unwrap();
        // A new day begins the count again.
        preprod.spend(Turn::First, DAY + 86_400).unwrap();
    }

    /// The names asked for every 30 seconds, all day: each read wanted once
    /// the kept answer is two minutes old, costing `cost` requests. What was
    /// spent, and the longest a kept answer waited for the next.
    fn asked_all_day(cost: u32) -> (u32, i64) {
        let preprod = preprod();
        let (mut used, mut last, mut longest) = (0, None::<i64>, 0);
        for second in (0..86_400).step_by(30) {
            let now = DAY + second;
            if last.is_some_and(|at| now - at < 120) {
                continue;
            }
            if preprod.spend(Turn::First, now).is_err() {
                continue;
            }
            for _ in 1..cost {
                preprod.spend(Turn::Begun, now).unwrap();
            }
            used += cost;
            longest = longest.max(last.map_or(0, |at| now - at));
            last = Some(now);
        }
        (used, longest)
    }

    // Unpaced, a names read every two minutes spent the day's 600 in ten
    // hours, and the page answered 503 until midnight.
    #[test]
    fn asked_for_all_day_the_budget_lasts_the_day() {
        // A contract of one page: the tip and the page. All of the budget
        // is used, and a kept answer is never six minutes old.
        let (used, longest) = asked_all_day(2);
        assert!(
            (KOIOS_BUDGET - 10..=KOIOS_BUDGET + 1).contains(&used),
            "{used}"
        );
        assert!(longest <= 6 * 60, "{longest}");
        // The most pages a read takes: the last read may pass the budget by
        // its pages, and the kept answer is still inside what's sent stale.
        let most = MAX_PAGES as u32 + 1;
        let (used, longest) = asked_all_day(most);
        assert!(used < KOIOS_BUDGET + most, "{used}");
        assert!(longest < Times::DEFAULT.stale.as_secs() as i64, "{longest}");
    }

    fn params(epoch: i64) -> Bytes {
        Bytes::from(format!(r#"[{{"epoch_no":{epoch},"min_fee_a":44}}]"#))
    }

    #[test]
    fn mainnets_last_parameters_are_sent_while_db_sync_cant_give_them() {
        // Epoch 600 began here, and 601 five days later.
        let began = epoch_start(600);
        assert_eq!(epoch_at(began), 600);
        let last = LastParams::default();
        // None read yet: db-sync's own refusal.
        assert!(matches!(
            last.or_last(Err(ApiError::Behind), began + 10),
            Err(ApiError::Behind)
        ));
        assert_eq!(
            last.or_last(Ok(params(600)), began + 10).unwrap(),
            params(600)
        );
        // Behind, busy or not answering: the epoch's parameters, to its end.
        for refusal in [
            ApiError::Behind,
            ApiError::Busy,
            ApiError::Unavailable(anyhow::anyhow!("no connection")),
        ] {
            assert_eq!(
                last.or_last(Err(refusal), began + 431_999).unwrap(),
                params(600)
            );
        }
        // And an hour into the next, which db-sync takes a while to reach.
        let next = began + 432_000;
        assert_eq!(
            last.or_last(Err(ApiError::Behind), next + 3_599).unwrap(),
            params(600)
        );
        assert!(matches!(
            last.or_last(Err(ApiError::Behind), next + 3_600),
            Err(ApiError::Behind)
        ));
        // A newer answer replaces it; a request this server doesn't take is still refused.
        assert_eq!(
            last.or_last(Ok(params(601)), next + 3_600).unwrap(),
            params(601)
        );
        assert_eq!(
            last.or_last(Err(ApiError::Behind), next + 4_000).unwrap(),
            params(601)
        );
        assert!(matches!(
            last.or_last(Err(ApiError::Bad("no query here")), next + 4_000),
            Err(ApiError::Bad(_))
        ));
        // An answer that isn't an epoch's parameters is passed on, and never kept.
        let odd = Bytes::from_static(b"[]");
        assert_eq!(last.or_last(Ok(odd.clone()), next + 4_000).unwrap(), odd);
        assert_eq!(
            last.or_last(Err(ApiError::Behind), next + 4_000).unwrap(),
            params(601)
        );
    }
}
