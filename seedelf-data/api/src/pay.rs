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
//! each kept a block. The names require db-sync's mint history and return a
//! 503 when it is behind; the parameters have db-sync alone, so the last ones
//! read are sent then
//! (`public::ledger`'s `LastParams`): the wallet reads Koios in that state,
//! and a page can't.
//! **Preprod** has no chain here, so it's Koios's, read
//! by this server: `tip`, the contract's `credential_utxos` (1,000 rows a
//! request), `asset_info` mint counts for every current name, and
//! `epoch_params`. Each answer is kept [`Times::names`] /
//! [`Times::params`], read once at a time and to its end whoever still
//! waits, within [`KOIOS_BUDGET`] requests a day, each answer's own share
//! paced through the day ([`Budget`], `due`): what the relay leaves of the
//! public tier's 5,000 for this address (its own 4,000, `messaging::view`),
//! with room to spare. When Koios can't be read (down, a 429, no read due
//! yet), the names are sent up to [`Times::stale`] old and the parameters up
//! to [`Times::stale_params`]; with none, a 503.
//!
//! CORS lets [`ORIGINS`] read these routes and nothing else of the server's
//! (`edge::cors`). What the server learns from a read: that someone has the
//! page open, from the address every request comes from; never a name, an
//! address of theirs or a payment. What Koios learns: that this server read
//! the contract, as anyone may.

use std::collections::HashMap;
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
use crate::private::{TipView, names_answer, names_json, seedelf_names};
use crate::public::ledger::params_answer;
use crate::public::query::Query;
use crate::row::{Asset, Point, Row};
use crate::state::{ApiError, AppState, Throttle, failure, json};

/// The pages that may read these routes: the pay page's own address.
pub const ORIGINS: [&str; 1] = ["https://logical-mechanism.github.io"];

/// Where these routes start, and all CORS opens to [`ORIGINS`].
pub const PREFIX: &str = "/pay/v1/";

/// Koios requests a day (UTC) for preprod's answers: [`Budget::DEFAULT`]'s
/// two shares together.
pub const KOIOS_BUDGET: u32 = Budget::DEFAULT.names + Budget::DEFAULT.params;

/// A day's Koios requests (UTC), a share for each answer, each paced through
/// the day on its own (`due`): a tenth at once, and the rest evenly as the
/// day goes. A turn not taken is lost once a tenth are saved up, so a day
/// left idle can't be spent in its last hour.
///
/// A names read is the tip, a request per page of the contract and one mint
/// history request per 39 names, so
/// [`Times::DEFAULT`]'s keeping alone would make 1,400 and more a day were
/// the names asked for all day long. Paced, a read waits its turn while the
/// kept answer is sent, so steady use, or a script's, slows the reads and
/// never spends the day.
///
/// Two shares, so neither answer waits on the other: in one, names reads
/// taking each turn as it came due left a review's parameters none. And
/// every request is counted before it's sent and held to its share, a read
/// that fails as one that answers, so whatever is asked and whatever fails,
/// a day takes at most the two shares and one read's remaining pages and
/// history batches (`MAX_PAGES` + `MAX_HISTORY_BATCHES`).
#[derive(Clone, Copy, Debug)]
pub struct Budget {
    /// For the names. A read's first request, the tip, waits its turn; its
    /// pages and history batches don't, so the pacing never holds a read up half made, its
    /// requests spent for nothing: the last read of a day may take its pages
    /// past this.
    pub names: u32,
    /// For the parameters: every request waits its turn.
    pub params: u32,
}

impl Budget {
    /// The names 540, one every 178 seconds after the first 54; the
    /// parameters 60, one every 27 minutes after the first 6, which is as
    /// often as they're read ([`Times::DEFAULT`]).
    pub const DEFAULT: Budget = Budget {
        names: 540,
        params: 60,
    };

    /// Of a share, what may be spent at once however early in the day: a
    /// tenth, and six of a share that small.
    fn burst(share: u32) -> u32 {
        (share / 10).max(share.min(6))
    }
}

/// One request to Koios: a page of the contract is about 1.4 MB.
const KOIOS_DEADLINE: Duration = Duration::from_secs(15);

/// The most a Koios answer may be.
const MAX_ANSWER: usize = 16 << 20;

/// Koios's most rows to one request.
const PAGE: usize = 1000;

/// The most pages the contract is read in: more rows than this is refused.
const MAX_PAGES: usize = 20;

/// 17 bytes of JSON plus 128 per policy and full name. A 40th exceeds Koios's 5,120 bytes.
const NAMES_PER_REQUEST: usize = 39;

/// One names read cannot consume the relay's share of Koios's public tier.
/// A larger contract needs a different source before it can serve pay links.
const MAX_HISTORY_BATCHES: usize = 20;

/// How long a request waits for the read another started.
const WAIT: Duration = Duration::from_secs(20);

/// Failures in a row before Koios is left alone for [`REST`]; a 429 rests
/// for its `Retry-After`, or [`REST_429`], whichever is less.
const FAILURES: u32 = 5;
const REST: Duration = Duration::from_secs(10 * 60);
const REST_429: Duration = Duration::from_secs(60 * 60);
/// And a minute at least: a `Retry-After` of nothing is no rest at all.
const REST_429_LEAST: Duration = Duration::from_secs(60);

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
        let none = Budget {
            names: 0,
            params: 0,
        };
        let preprod = Preprod::with("http://127.0.0.1:1/api/v1", Times::DEFAULT, none)
            .expect("a client with no TLS to set up");
        Pay::new(state, preprod)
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
    // While db-sync can't give them, the last ones read (`LastParams`): the
    // wallet reads Koios then, and a page can't.
    let answer = match params_answer(&pay.state).await {
        Ok(answer) => answer,
        Err(refusal) => {
            let tip_epoch = pay.state.tip().map(|tip| tip.epoch);
            pay.state
                .last_params
                .instead_of(refusal, unix_now(), tip_epoch)?
        }
    };
    Ok(json(answer))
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
            .get(preprod.times.params, preprod.times.stale_params, read)
            .await?,
    ))
}

/// How long preprod's answers are kept: fresh, then sent only when Koios
/// can't be read, the names up to `stale` and the parameters up to
/// `stale_params`.
#[derive(Clone, Copy, Debug)]
pub struct Times {
    pub names: Duration,
    pub params: Duration,
    pub stale: Duration,
    pub stale_params: Duration,
}

impl Times {
    /// Names two minutes, so a Seedelf made just now is found soon; the
    /// parameters half an hour, which change only at an epoch's start.
    ///
    /// Each is sent for a good while past that when Koios can't be read, or
    /// no read is due yet. Kept as long as it's sent stale, an answer due a
    /// read had nothing behind it: one read that failed, or wasn't due, was
    /// a 503 at once.
    ///
    /// The names an hour and a half. Their limit is the tip they carry: a
    /// payment built on a tip that old still has about half an hour to land
    /// (the page's `VALID_FOR_SECONDS`, two hours past the tip). And the
    /// pacing spaces reads of one page and two history batches about 12
    /// minutes apart. A read taking over 30 requests can outlast this limit.
    ///
    /// The parameters half a day. They carry no tip, and an epoch is five
    /// days. Sent only as long as the names, a read that failed for an hour
    /// left every review without them, and for up to 27 minutes more once
    /// Koios was back: each try takes a turn, and the next came that late.
    pub const DEFAULT: Times = Times {
        names: Duration::from_secs(2 * 60),
        params: Duration::from_secs(30 * 60),
        stale: Duration::from_secs(90 * 60),
        stale_params: Duration::from_secs(12 * 60 * 60),
    };
}

/// Preprod's answers, from Koios.
pub struct Preprod {
    http: reqwest::Client,
    base: String,
    times: Times,
    budget: Budget,
    names: Kept,
    params: Kept,
    koios: Mutex<Koios>,
}

/// Koios's use today, by each answer's share, and whether it's resting.
#[derive(Default)]
struct Koios {
    day: i64,
    names: u32,
    params: u32,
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
        Self::build(base, true, Times::DEFAULT, Budget::DEFAULT)
    }

    /// A test's: over plain HTTP too, with its own times and day's budget.
    pub fn with(base: &str, times: Times, budget: Budget) -> anyhow::Result<Self> {
        Self::build(base, false, times, budget)
    }

    fn build(base: &str, https: bool, times: Times, budget: Budget) -> anyhow::Result<Self> {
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
            koios: Mutex::new(Koios::default()),
        })
    }

    /// The names answer: Koios's tip, then every row at the contract, a page
    /// at a time, each starting after the last row of the one before.
    async fn read_names(&self) -> anyhow::Result<Bytes> {
        let tip: Vec<KoiosTip> = self.ask(Turn::Names, "tip", "", None).await?;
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
                .ask(Turn::Page, "credential_utxos", &query, Some(&body))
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
                let mut names: Vec<String> = seedelf_names(&rows).into_iter().collect();
                names.sort();
                ensure!(
                    names.len() <= MAX_HISTORY_BATCHES * NAMES_PER_REQUEST,
                    "too many Seedelf names for the preprod pay-page budget"
                );
                let mut counts = HashMap::new();
                for batch in names.chunks(NAMES_PER_REQUEST) {
                    let body = serde_json::to_vec(&serde_json::json!({
                        "_asset_list": batch.iter().map(|name| [crate::constants::SEEDELF_POLICY, name]).collect::<Vec<_>>()
                    }))?;
                    let mints: Vec<KoiosMint> = self
                        .ask(
                            Turn::Page,
                            "asset_info",
                            "select=policy_id,asset_name,mint_cnt",
                            Some(&body),
                        )
                        .await?;
                    for mint in mints {
                        ensure!(
                            mint.policy_id == crate::constants::SEEDELF_POLICY
                                && batch.contains(&mint.asset_name),
                            "Koios returned another Seedelf's mint count"
                        );
                        ensure!(
                            counts.insert(mint.asset_name, mint.mint_cnt).is_none(),
                            "Koios returned two mint counts for a Seedelf"
                        );
                    }
                }
                ensure!(
                    counts.len() == names.len(),
                    "Koios omitted a Seedelf's mint count"
                );
                let tip = TipView::at(tip.abs_slot, tip.hash, tip.block_time);
                return names_json("preprod", tip, rows, &counts)
                    .map_err(|_| anyhow::anyhow!("the names answer couldn't be written"));
            }
        }
        bail!("the contract holds more than {} rows", MAX_PAGES * PAGE)
    }

    /// The newest epoch's parameters, as the wallet asks Koios for them.
    async fn read_params(&self) -> anyhow::Result<Bytes> {
        let rows: Vec<serde_json::Value> = self
            .ask(Turn::Params, "epoch_params", "limit=1", None)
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

    /// Takes one request from its share of today's budget at Unix second
    /// `now`, or says why not: Koios is resting, or the request waits its
    /// turn and none is due yet ([`due`], [`NotDue`]). The pacing never
    /// passes a share, nor saves up more turns than its burst. A page of a
    /// names read once begun is the one request that doesn't wait its turn:
    /// counted with the names, including the mint history batches.
    fn spend(&self, turn: Turn, now: i64) -> anyhow::Result<()> {
        let mut koios = self.koios.lock().expect("koios lock");
        if let Some(until) = koios.resting_until {
            ensure!(Instant::now() >= until, "Koios is left alone for now");
            koios.resting_until = None;
        }
        let today = now.div_euclid(86_400);
        if koios.day != today {
            koios.day = today;
            koios.names = 0;
            koios.params = 0;
        }
        let second = now.rem_euclid(86_400);
        let (used, share) = match turn {
            Turn::Names | Turn::Page => (&mut koios.names, self.budget.names),
            Turn::Params => (&mut koios.params, self.budget.params),
        };
        let burst = Budget::burst(share);
        let due = due(share, burst, second);
        // Turns not taken are lost past the burst: a share left idle all day
        // isn't there to spend in a few minutes of the evening, on reads
        // that fail as fast as they're asked for.
        *used = (*used).max(due.saturating_sub(burst));
        if turn != Turn::Page && *used >= due {
            return Err(NotDue.into());
        }
        *used += 1;
        Ok(())
    }

    /// A failure: a 429 rests for `after`; [`FAILURES`] in a row, for [`REST`].
    fn rest(&self, after: Option<Duration>) {
        let mut koios = self.koios.lock().expect("koios lock");
        koios.failures += 1;
        let rest = after.or((koios.failures >= FAILURES).then_some(REST));
        if let Some(rest) = rest {
            // The later of two stands: a second 429, still on its way when
            // the first came, mustn't cut an hour's rest to its own minute.
            let until = Instant::now() + rest;
            koios.resting_until = Some(koios.resting_until.map_or(until, |was| was.max(until)));
            koios.failures = 0;
        }
    }
}

/// A request to Koios: which answer's share of the day it's counted in, and
/// whether it waits its turn there ([`Budget`]).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Turn {
    /// A names read's first request, the tip: it waits its turn.
    Names,
    /// A page of a names read once begun: counted with the names, and never
    /// made to wait.
    Page,
    /// The parameters' one request: it waits its turn, in its own share.
    Params,
}

/// No read of this answer is due yet today ([`due`]): the kept answer is
/// sent meanwhile, a 503 with none, and nothing is wrong, so nothing is
/// logged.
#[derive(Debug)]
struct NotDue;

impl std::fmt::Display for NotDue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("no Koios request is due yet")
    }
}

impl std::error::Error for NotDue {}

/// How many of a day's `share` may have been spent `second` seconds into the
/// day: `burst` from its start, and the rest evenly as it goes, the last as
/// the day ends. Spent as it comes due, a share lasts the day whatever is
/// asked: the reads slow, and the kept answers are sent between.
fn due(share: u32, burst: u32, second: i64) -> u32 {
    let burst = burst.min(share);
    let second = second.clamp(0, 86_400) as u64;
    burst + (u64::from(share - burst) * second / 86_400) as u32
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
            .map_or(REST_429, |s| {
                Duration::from_secs(s).clamp(REST_429_LEAST, REST_429)
            });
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
            // Not a failure: asked again in a while, it's read.
            Err(error) if error.is::<NotDue>() => self.within(stale).ok_or(ApiError::Busy),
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
struct KoiosMint {
    policy_id: String,
    asset_name: String,
    mint_cnt: u64,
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
    fn a_share_comes_due_as_the_day_goes() {
        assert_eq!(due(600, 60, 0), 60);
        assert_eq!(due(600, 60, 160), 61);
        assert_eq!(due(600, 60, 43_200), 330);
        assert_eq!(due(600, 60, 86_399), 599);
        assert_eq!(due(600, 60, 86_400), 600);
        // A share under its burst is all due at once, and none of no share.
        assert_eq!(due(2, 60, 0), 2);
        assert_eq!(due(0, 60, 43_200), 0);
        // A tenth at once, and six of a share that small.
        assert_eq!(
            [540, 60, 100, 6, 2, 0].map(Budget::burst),
            [54, 6, 10, 6, 2, 0]
        );
        assert_eq!(KOIOS_BUDGET, 600);
    }

    /// A day's start, in Unix seconds.
    const DAY: i64 = 20_000 * 86_400;

    /// Preprod's routes as the server runs them, asked nothing here.
    fn preprod() -> Preprod {
        Preprod::new("https://preprod.koios.rest/api/v1").unwrap()
    }

    #[test]
    fn a_read_waits_its_turn_in_its_own_share_and_a_page_doesnt() {
        let preprod = preprod();
        for _ in 0..54 {
            preprod.spend(Turn::Names, DAY).unwrap();
        }
        let refused = preprod.spend(Turn::Names, DAY).unwrap_err();
        assert!(refused.is::<NotDue>(), "{refused}");
        // A read already begun goes on: its pages are counted, and don't wait.
        preprod.spend(Turn::Page, DAY).unwrap();
        // One came due 178 seconds in, and that page took it.
        assert!(preprod.spend(Turn::Names, DAY + 178).is_err());
        preprod.spend(Turn::Names, DAY + 356).unwrap();
        // The parameters have turns of their own, whatever the names took.
        for _ in 0..6 {
            preprod.spend(Turn::Params, DAY).unwrap();
        }
        assert!(preprod.spend(Turn::Params, DAY).unwrap_err().is::<NotDue>());
        assert!(preprod.spend(Turn::Params, DAY + 1_599).is_err());
        preprod.spend(Turn::Params, DAY + 1_600).unwrap();
        // A new day begins both counts again.
        preprod.spend(Turn::Names, DAY + 86_400).unwrap();
        preprod.spend(Turn::Params, DAY + 86_400).unwrap();
    }

    // Saved up all day, a share was there to spend in the evening as fast as
    // it was asked for: hundreds of requests in a minute, for reads that fail.
    #[test]
    fn a_share_left_idle_saves_up_no_more_turns_than_its_burst() {
        let preprod = preprod();
        let evening = DAY + 20 * 3_600;
        let granted = |turn| {
            (0..600)
                .filter(|_| preprod.spend(turn, evening).is_ok())
                .count()
        };
        assert_eq!(granted(Turn::Names), 54);
        assert_eq!(granted(Turn::Params), 6);
        // And one more as each comes due.
        assert!(preprod.spend(Turn::Names, evening + 177).is_err());
        preprod.spend(Turn::Names, evening + 178).unwrap();
    }

    #[test]
    fn the_later_of_two_rests_stands() {
        let preprod = preprod();
        preprod.rest(Some(REST_429));
        preprod.rest(Some(REST_429_LEAST));
        let until = preprod.koios.lock().unwrap().resting_until.unwrap();
        assert!(until > Instant::now() + REST_429 - Duration::from_secs(5));
    }

    #[test]
    fn no_budget_is_no_koios_at_all() {
        let none = Budget {
            names: 0,
            params: 0,
        };
        let preprod = Preprod::with("http://127.0.0.1:1/api/v1", Times::DEFAULT, none).unwrap();
        for turn in [Turn::Names, Turn::Params] {
            let refused = preprod.spend(turn, DAY + 43_200).unwrap_err();
            assert!(refused.is::<NotDue>(), "{refused}");
        }
    }

    /// A day of both answers asked for every `every` seconds. A names read
    /// is wanted once its kept answer is past [`Times::DEFAULT`]'s keeping,
    /// and costs `cost` requests. The parameters' read is wanted the same
    /// way, or at every asking when `params_fail`: a read that fails keeps
    /// nothing, so the next request tries again at once.
    struct Asked {
        /// Requests the names took, and the parameters.
        names: u32,
        params: u32,
        /// The oldest a kept names answer got before the next was read: the
        /// day's end counts, where reads that stopped by mid-morning show.
        oldest: i64,
    }

    fn asked_all_day(every: usize, cost: u32, params_fail: bool) -> Asked {
        let preprod = preprod();
        let times = Times::DEFAULT;
        let (fresh, params_fresh) = (times.names.as_secs() as i64, times.params.as_secs() as i64);
        let mut asked = Asked {
            names: 0,
            params: 0,
            oldest: 0,
        };
        let (mut names_at, mut params_at) = (None::<i64>, None::<i64>);
        for second in (0..86_400).step_by(every) {
            let now = DAY + second;
            if params_at.is_none_or(|at| now - at >= params_fresh)
                && preprod.spend(Turn::Params, now).is_ok()
            {
                asked.params += 1;
                if !params_fail {
                    params_at = Some(now);
                }
            }
            if names_at.is_some_and(|at| now - at < fresh) {
                continue;
            }
            if preprod.spend(Turn::Names, now).is_err() {
                continue;
            }
            for _ in 1..cost {
                preprod.spend(Turn::Page, now).unwrap();
            }
            asked.names += cost;
            asked.oldest = asked.oldest.max(names_at.map_or(0, |at| now - at));
            names_at = Some(now);
        }
        let last = names_at.expect("the names were read");
        asked.oldest = asked.oldest.max(DAY + 86_400 - last);
        asked
    }

    // Unpaced, a names read every two minutes spent the day's 600 in ten
    // hours, and the page answered 503 until midnight.
    #[test]
    fn asked_for_all_day_the_budget_lasts_the_day() {
        // The tip, one page and two history batches (58 names).
        let one = asked_all_day(30, 4, false);
        assert!((530..=543).contains(&one.names), "{}", one.names);
        assert_eq!(one.params, 48);
        assert!(one.oldest <= 13 * 60, "{}", one.oldest);
        // Even with the maximum history batches, a one-page contract fits
        // the stale window. At both limits together the budget still holds,
        // but the server must refuse expired answers between reads.
        let batches = asked_all_day(30, MAX_HISTORY_BATCHES as u32 + 2, false);
        assert!(batches.oldest + 15 * 60 < Times::DEFAULT.stale.as_secs() as i64);
        let most = (MAX_PAGES + MAX_HISTORY_BATCHES) as u32 + 1;
        let many = asked_all_day(30, most, false);
        assert!(many.names < Budget::DEFAULT.names + most, "{}", many.names);
    }

    // Unheld, a parameters read that failed was tried again by every request
    // that came, past any budget: thousands of requests in an hour, the
    // relay's share of the address's day with them, and the names left
    // waiting for turns that had been spent.
    #[test]
    fn a_read_that_keeps_failing_is_held_to_its_share_and_costs_the_names_nothing() {
        let failing = asked_all_day(1, 4, true);
        // All of its share but the one that comes due as the day ends.
        assert_eq!(failing.params, Budget::DEFAULT.params - 1);
        let working = asked_all_day(1, 4, false);
        assert_eq!(failing.names, working.names);
        assert_eq!(failing.oldest, working.oldest);
        // One read may still finish its pages and history batches.
        assert!(
            failing.names + failing.params
                <= KOIOS_BUDGET + (MAX_PAGES + MAX_HISTORY_BATCHES) as u32
        );
    }

    // Kept as long as it's sent stale, an answer due a read had nothing
    // behind it: one read that failed, or wasn't due, was a 503 at once.
    #[test]
    fn an_answer_due_a_read_is_still_sent_for_a_while() {
        let times = Times::DEFAULT;
        let minutes = |m: u64| Duration::from_secs(m * 60);
        // The names, read about every twelve minutes when asked for all day
        // (the test above): past that by as long as Koios is ever left
        // alone, a 429's hour, and a while more.
        assert!(
            times.stale >= minutes(13) + REST_429 + minutes(15),
            "{times:?}"
        );
        // And a payment built on the oldest tip sent still has time to land:
        // the page's payments are valid two hours past the tip.
        assert!(times.stale + minutes(30) <= minutes(2 * 60));
        // The parameters: hours past their keeping, since each try at a read
        // that fails takes a turn and the next is 27 minutes on; inside an
        // epoch's five days by far.
        assert!(
            times.stale_params >= times.params + 4 * REST_429,
            "{times:?}"
        );
        assert!(times.stale_params <= minutes(24 * 60));
        // The parameters are read no more often than their share comes due.
        let share = Budget::DEFAULT.params;
        let turns = u64::from(share - Budget::burst(share));
        assert!(times.params.as_secs() * turns >= 86_400 - times.params.as_secs());
    }
}
