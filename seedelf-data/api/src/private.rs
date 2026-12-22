//! The private index's routes, `/seedelf/v1/mainnet/…`. Every answer is the
//! same for whoever asks: none names a UTxO, a register or an owner, and the
//! wallet keeps deciding for itself which rows are its own.
//!
//! How a wallet reads it, with every cursor from the server ([`crate::cursor`]):
//!
//! 1. **First time, or a restore:** `…/snapshot` gives the rows unspent as of
//!    a stable cursor `C`. They are the wallet's settled view.
//! 2. **Every read after:** `…/since/{C}` gives `created`, the rows made after
//!    `C` (each with its `spent` if it's gone since), and `spent`, the rows
//!    made by `C` and spent after it. The settled view plus `created` minus
//!    every spend is the view at the tip.
//! 3. Its `cursor` is the new stable point `C'`. Applying only the entries
//!    at or below `C'` to the settled view gives the settled view as of `C'`.
//!    Everything above `C'` is recomputed from the next answer, so a fork
//!    above a cursor never needs undoing.
//! 4. `reset: true` means the cursor's own block was rolled back: start again at 1.
//!
//! Contract and Lovejoin answers read db-sync or Kupo when db-sync is down or
//! behind ([`crate::source`]). Names require db-sync's mint history; they
//! return unavailable if that source cannot answer safely.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::response::Response;
use axum::routing::get;
use serde::Serialize;
use tracing::warn;

use crate::chain::Block;
use crate::constants::{CONTRACT_HASH, MIXBOX_HASH, SEEDELF_POLICY, SEEDELF_PREFIX, slot_time};
use crate::cursor::{Cursor, CursorError, stable_slot};
use crate::ids::hex_bytes;
use crate::row::{Row, Spent};
use crate::source::Source;
use crate::state::{ApiError, AppState, Throttle, failure, json, to_json};

/// The two credentials the private index watches.
#[derive(Clone, Copy)]
enum Watched {
    Contract,
    Lovejoin,
}

impl Watched {
    fn cred(self) -> &'static str {
        match self {
            Watched::Contract => CONTRACT_HASH,
            Watched::Lovejoin => MIXBOX_HASH,
        }
    }

    /// A Lovejoin box carries its making; a contract row doesn't need one.
    fn provenance(self) -> bool {
        matches!(self, Watched::Lovejoin)
    }

    fn key(self) -> &'static str {
        match self {
            Watched::Contract => "contract",
            Watched::Lovejoin => "lovejoin",
        }
    }
}

pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/seedelf/v1/mainnet/contract/snapshot",
            get(contract_snapshot),
        )
        .route(
            "/seedelf/v1/mainnet/contract/since/{cursor}",
            get(contract_since),
        )
        .route("/seedelf/v1/mainnet/names", get(names))
        .route("/seedelf/v1/mainnet/lovejoin/pool", get(lovejoin_pool))
        .route(
            "/seedelf/v1/mainnet/lovejoin/since/{cursor}",
            get(lovejoin_since),
        )
        .merge(crate::lovejoin::routes::routes())
}

#[derive(Serialize)]
pub(crate) struct TipView {
    slot: i64,
    hash: String,
    time: i64,
}

impl TipView {
    /// A tip read elsewhere than this server's own chain: preprod's, from
    /// Koios (the pay page's names, `pay.rs`).
    pub(crate) fn at(slot: i64, hash: String, time: i64) -> Self {
        TipView { slot, hash, time }
    }
}

impl From<&Block> for TipView {
    fn from(tip: &Block) -> Self {
        TipView {
            slot: tip.slot,
            hash: tip.hash.clone(),
            time: slot_time(tip.slot),
        }
    }
}

#[derive(Serialize)]
struct Snapshot {
    network: &'static str,
    tip: TipView,
    cursor: String,
    rows: Vec<Row>,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Since {
    Changes {
        network: &'static str,
        tip: TipView,
        from: String,
        cursor: String,
        created: Vec<Row>,
        spent: Vec<Spent>,
    },
    /// No cursor: the wallet starts again from a snapshot, which gives one.
    Reset {
        network: &'static str,
        tip: TipView,
        reset: bool,
    },
}

#[derive(Serialize)]
struct Name {
    name: String,
    row: Row,
}

#[derive(Serialize)]
struct Names {
    network: &'static str,
    tip: TipView,
    /// Clients must refuse an older names answer that cannot report collisions.
    complete: bool,
    /// Current holders alone cannot detect a copy held elsewhere or a burn.
    #[serde(rename = "mintHistoryComplete")]
    mint_history_complete: bool,
    ambiguous: Vec<String>,
    names: Vec<Name>,
}

async fn contract_snapshot(State(state): State<Arc<AppState>>) -> Result<Response, ApiError> {
    snapshot(&state, Watched::Contract).await
}

async fn lovejoin_pool(State(state): State<Arc<AppState>>) -> Result<Response, ApiError> {
    snapshot(&state, Watched::Lovejoin).await
}

async fn contract_since(
    State(state): State<Arc<AppState>>,
    Path(cursor): Path<String>,
) -> Result<Response, ApiError> {
    since(&state, Watched::Contract, &cursor).await
}

async fn lovejoin_since(
    State(state): State<Arc<AppState>>,
    Path(cursor): Path<String>,
) -> Result<Response, ApiError> {
    since(&state, Watched::Lovejoin, &cursor).await
}

/// How long one source has to answer before the other is asked: a read takes
/// milliseconds, so one that takes seconds is stuck behind a dead connection.
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(5);

/// `make`'s answer from the first source that gives one, kept in that
/// source's cache until its tip moves. A source that fails passes the request
/// on: a 400 is the request's own fault, and goes back at once.
async fn from_sources<F, Fut>(state: &AppState, key: &str, make: F) -> Result<Bytes, ApiError>
where
    F: Fn(Source, Block) -> Fut,
    Fut: Future<Output = Result<Bytes, ApiError>>,
{
    static PASSED_ON: Throttle = Throttle::new();
    let sources = state.private_sources();
    let count = sources.len();
    for (i, (source, tip)) in sources.into_iter().enumerate() {
        let upstream = source.upstream();
        let read = state.cached_in(upstream, &tip.hash, key, || make(source, tip.clone()));
        let answer = tokio::time::timeout(READ_TIMEOUT, read)
            .await
            .unwrap_or_else(|_| Err(ApiError::Unavailable(anyhow::anyhow!("timed out"))));
        match answer {
            Ok(answer) => return Ok(answer),
            Err(ApiError::Bad(why)) => return Err(ApiError::Bad(why)),
            Err(error) if i + 1 < count => {
                if let ApiError::Unavailable(error) = &error
                    && PASSED_ON.due()
                {
                    let error = failure(error);
                    warn!(
                        source = upstream.name(),
                        error, "a private read failed, so the other source answers"
                    );
                }
            }
            Err(error) => return Err(error),
        }
    }
    Err(ApiError::Behind)
}

/// The stable cursor for `tip`: its grid slot, and the block there.
pub(crate) async fn stable(source: &Source, tip: &Block) -> Result<(Cursor, Block), ApiError> {
    let slot = stable_slot(tip.slot);
    let block = source
        .block_before(slot)
        .await?
        .ok_or_else(|| anyhow::anyhow!("no block at or before the stable slot {slot}"))?;
    Ok((
        Cursor {
            slot,
            hash: block.hash.clone(),
        },
        block,
    ))
}

async fn snapshot(state: &AppState, watched: Watched) -> Result<Response, ApiError> {
    let key = format!("{}/snapshot", watched.key());
    let answer = from_sources(state, &key, |source, tip| async move {
        let (cursor, block) = stable(&source, &tip).await?;
        let rows = source
            .unspent_as_of(watched.cred(), block.slot, watched.provenance())
            .await?
            .into_iter()
            .map(|row| row.with_decimals(&state.decimals))
            .collect();
        to_json(&Snapshot {
            network: "mainnet",
            tip: (&tip).into(),
            cursor: cursor.to_string(),
            rows,
        })
    })
    .await?;
    Ok(json(answer))
}

async fn since(state: &AppState, watched: Watched, cursor: &str) -> Result<Response, ApiError> {
    let from: Cursor = cursor.parse().map_err(|error| {
        ApiError::Bad(match error {
            CursorError::Malformed => "a cursor is <slot>.<block hash>",
            CursorError::NotQuantised => "not a cursor this server hands out",
        })
    })?;
    let key = format!("{}/since/{from}", watched.key());
    let answer = from_sources(state, &key, |source, tip| {
        let from = from.clone();
        async move {
            // A source that hasn't reached the cursor can't say what's after it.
            if tip.slot <= from.slot {
                return Err(ApiError::Behind);
            }
            let (stable, block) = tokio::try_join!(stable(&source, &tip), async {
                Ok(source.block_before(from.slot).await?)
            })?;
            let Some(block) = block.filter(|block| block.hash == from.hash) else {
                return to_json(&Since::Reset {
                    network: "mainnet",
                    tip: (&tip).into(),
                    reset: true,
                });
            };
            // Never back: a source a little behind the one that handed out
            // `from` has a stable cursor below it. Nothing at or below `from`
            // is in the answer, so `from` stays the settled point.
            let cursor = if stable.0.slot < from.slot {
                from.clone()
            } else {
                stable.0
            };
            let (created, spent) = source
                .since(watched.cred(), block.slot, watched.provenance())
                .await?;
            let created = created
                .into_iter()
                .map(|row| row.with_decimals(&state.decimals))
                .collect();
            to_json(&Since::Changes {
                network: "mainnet",
                tip: (&tip).into(),
                from: from.to_string(),
                cursor: cursor.to_string(),
                created,
                spent,
            })
        }
    })
    .await?;
    Ok(json(answer))
}

/// Every Seedelf name unspent at the tip, with the row that holds it. One
/// bucket, the whole list, while it's small (the plan's `names/{bucket}`).
async fn names(State(state): State<Arc<AppState>>) -> Result<Response, ApiError> {
    Ok(json(names_answer(&state).await?))
}

/// The names answer's JSON, made once a tip and kept with the source's tip
/// (`state::ALWAYS_KEPT`): what the names route sends, and what the relay
/// reads every Seedelf's register from for its chain check (messaging's
/// `view`), so the check adds no read of its own.
pub(crate) async fn names_answer(state: &AppState) -> Result<Bytes, ApiError> {
    // Kupo has current holders but no mint history. Do not serve its names
    // when db-sync is unavailable or behind it: a burned original could
    // leave an attacker's copy as the only live holder.
    let tip = state.fresh_tip()?;
    if state.kupo_tip().is_some_and(|kupo| kupo.slot > tip.slot) {
        return Err(ApiError::Behind);
    }
    state
        .cached_bytes(&tip, "names", || async {
            let rows = state
                .chain
                .unspent_now(&crate::constants::bytes(CONTRACT_HASH), false)
                .await?;
            let names = seedelf_names(&rows);
            let bytes: Vec<Vec<u8>> = names.iter().filter_map(|n| hex_bytes(n, 32)).collect();
            let counts = state
                .chain
                .seedelf_mint_counts(&crate::constants::bytes(SEEDELF_POLICY), &bytes)
                .await?;
            let rows = rows
                .into_iter()
                .map(|row| row.with_decimals(&state.decimals));
            names_json(
                "mainnet",
                TipView::at(tip.slot, tip.hash.clone(), tip.time),
                rows,
                &counts,
            )
        })
        .await
}

pub(crate) fn seedelf_names(rows: &[Row]) -> HashSet<String> {
    rows.iter()
        .flat_map(|row| &row.assets)
        .filter(|asset| asset.0 == SEEDELF_POLICY && asset.1.starts_with(SEEDELF_PREFIX))
        .map(|asset| asset.1.clone())
        .collect()
}

/// The names answer of `network` at `tip`. A duplicate name is reported but
/// none of its rows is offered for payment, including through another token
/// in the same row. Mainnet's from the private index, preprod's from Koios.
pub(crate) fn names_json(
    network: &'static str,
    tip: TipView,
    rows: impl IntoIterator<Item = Row>,
    mint_counts: &HashMap<String, u64>,
) -> Result<Bytes, ApiError> {
    let rows: Vec<Row> = rows.into_iter().collect();
    let mut seen = HashSet::new();
    let mut ambiguous = HashSet::new();
    for row in &rows {
        for crate::row::Asset(policy, name, quantity, _) in &row.assets {
            if policy == SEEDELF_POLICY
                && name.starts_with(SEEDELF_PREFIX)
                && (!seen.insert(name.clone()) || quantity != "1")
            {
                ambiguous.insert(name.clone());
            }
        }
    }
    for name in seedelf_names(&rows) {
        if mint_counts.get(&name) != Some(&1) {
            ambiguous.insert(name);
        }
    }
    let names = rows
        .into_iter()
        .filter_map(|row| {
            let name = row.seedelf_name()?.to_string();
            // A row that also carries a duplicate must not leak that token
            // through another name's entry to an older pay-page client.
            (!row
                .assets
                .iter()
                .any(|asset| asset.0 == SEEDELF_POLICY && ambiguous.contains(&asset.1)))
            .then_some(Name { name, row })
        })
        .collect();
    let mut ambiguous: Vec<String> = ambiguous.into_iter().collect();
    ambiguous.sort();
    to_json(&Names {
        network,
        tip,
        complete: true,
        mint_history_complete: true,
        ambiguous,
        names,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::row::{Asset, Point};

    #[test]
    fn a_single_live_holder_is_unpayable_after_a_second_mint() {
        let name = format!("{SEEDELF_PREFIX}{}", "ab".repeat(28));
        // The first token has already left the contract. Only the second
        // holder remains in the snapshot, but chain history still has 2 mints.
        let row = Row {
            reference: format!("{}#0", "cd".repeat(32)),
            address: "addr1attacker".into(),
            lovelace: "2000000".into(),
            assets: vec![Asset(SEEDELF_POLICY.into(), name.clone(), "1".into(), 0)],
            datum: Some("00".into()),
            script: false,
            created: Point::at(1),
            spent: None,
            made_by: None,
        };
        for (counts, payable) in [
            (HashMap::from([(name.clone(), 1)]), true),
            (HashMap::from([(name.clone(), 2)]), false),
            (HashMap::new(), false),
        ] {
            let answer = names_json(
                "mainnet",
                TipView::at(2, "ab".repeat(32), 1_700_000_000),
                [row.clone()],
                &counts,
            )
            .unwrap();
            let answer: serde_json::Value = serde_json::from_slice(&answer).unwrap();
            assert_eq!(answer["mintHistoryComplete"], true);
            assert_eq!(answer["names"].as_array().unwrap().len() == 1, payable);
            assert_eq!(answer["ambiguous"].as_array().unwrap().is_empty(), payable);
        }
    }
}
