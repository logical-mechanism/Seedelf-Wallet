//! The pay page's preprod reads (`pay.rs`), against a Koios on loopback:
//! the names answer made from the contract's rows, read a page at a time;
//! kept, and sent stale while Koios can't be read; read to its end whoever
//! still waits; within a day's budget; a 429 rests it. Mainnet's routes are
//! the index's own answers (and CORS for the page's origin is `edge.rs`'s
//! test); the budget's pacing and mainnet's last parameters are `pay.rs`'s
//! own tests.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{RawQuery, State};
use axum::http::{Request, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use seedelf_data_api::chain::Chain;
use seedelf_data_api::pay::{Budget, Pay, Preprod, Times};
use seedelf_data_api::state::AppState;
use serde_json::{Value, json};
use tower::ServiceExt;

const CONTRACT: &str = "94bca9c099e84ffd90d150316bb44c31a78702239076a0a80ea4a469";
const POLICY: &str = "84967d911e1a10d5b4a38441879f374a07f340945bcf9e7697485255";
const ADDRESS: &str = "addr_test1wz2te2wqn85yllvs69grz6a5fsc60pczywg8dg9gp6j2g6g7mzn9f";
const TIP_HASH: &str = "a1170bce77424a2b0a5875887cc72314dfe40b7b6c0d1cff30cb2fdd118a7bbc";

#[derive(Default)]
struct Fake {
    rows: Vec<Value>,
    mint_counts: HashMap<String, u64>,
    params: Vec<Value>,
    /// Every request, `<route>?<query>`, in order.
    asked: Vec<String>,
    bodies: Vec<Value>,
    /// What every request is answered with instead, and its Retry-After.
    status: Option<(u16, Option<&'static str>)>,
    /// How long the tip takes to answer.
    slow: Option<Duration>,
}

type Shared = Arc<Mutex<Fake>>;

struct Koios {
    url: String,
    fake: Shared,
}

impl Koios {
    async fn start(rows: Vec<Value>) -> Self {
        let fake: Shared = Arc::new(Mutex::new(Fake {
            rows,
            params: vec![json!({ "epoch_no": 331, "min_fee_a": 44, "min_fee_b": 155381 })],
            ..Fake::default()
        }));
        let app = Router::new()
            .route("/api/v1/tip", get(tip))
            .route("/api/v1/credential_utxos", post(credential_utxos))
            .route("/api/v1/asset_info", post(asset_info))
            .route("/api/v1/epoch_params", get(epoch_params))
            .with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/api/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        Koios { url, fake }
    }

    fn asked(&self) -> Vec<String> {
        self.fake.lock().unwrap().asked.clone()
    }

    fn answer(&self, status: Option<(u16, Option<&'static str>)>) {
        self.fake.lock().unwrap().status = status;
    }
}

/// Counts the request, and answers its status instead when one is set.
fn asked(fake: &Shared, route: &str, query: Option<String>) -> Option<Response> {
    let mut fake = fake.lock().unwrap();
    fake.asked
        .push(format!("{route}?{}", query.unwrap_or_default()));
    fake.status.map(|(status, after)| {
        let mut response = StatusCode::from_u16(status).unwrap().into_response();
        if let Some(after) = after {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, after.parse().unwrap());
        }
        response
    })
}

async fn tip(State(fake): State<Shared>, RawQuery(query): RawQuery) -> Response {
    if let Some(refused) = asked(&fake, "tip", query) {
        return refused;
    }
    let slow = fake.lock().unwrap().slow;
    if let Some(slow) = slow {
        tokio::time::sleep(slow).await;
    }
    axum::Json(json!([{
        "hash": TIP_HASH, "epoch_no": 331, "abs_slot": 141_733_873,
        "block_height": 5_535_621, "block_time": 1_797_417_073
    }]))
    .into_response()
}

/// Koios's paging: 1,000 rows from after the keyset `or=(…)` names, in order.
async fn credential_utxos(
    State(fake): State<Shared>,
    RawQuery(query): RawQuery,
    body: Bytes,
) -> Response {
    if let Some(refused) = asked(&fake, "credential_utxos", query.clone()) {
        return refused;
    }
    let mut fake = fake.lock().unwrap();
    fake.bodies.push(serde_json::from_slice(&body).unwrap());
    let query = query.unwrap_or_default();
    let after = query.split_once("tx_hash.gt.").map(|(_, rest)| {
        let hash = rest.split(',').next().unwrap().to_string();
        let index: u64 = rest
            .split("tx_index.gt.")
            .nth(1)
            .unwrap()
            .split(')')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        (hash, index)
    });
    let page: Vec<Value> = fake
        .rows
        .iter()
        .filter(|row| match &after {
            None => true,
            Some((hash, index)) => {
                let (h, i) = (
                    row["tx_hash"].as_str().unwrap(),
                    row["tx_index"].as_u64().unwrap(),
                );
                (h, i) > (hash.as_str(), *index)
            }
        })
        .take(1000)
        .cloned()
        .collect();
    axum::Json(Value::Array(page)).into_response()
}

async fn epoch_params(State(fake): State<Shared>, RawQuery(query): RawQuery) -> Response {
    if let Some(refused) = asked(&fake, "epoch_params", query) {
        return refused;
    }
    axum::Json(Value::Array(fake.lock().unwrap().params.clone())).into_response()
}

async fn asset_info(
    State(fake): State<Shared>,
    RawQuery(query): RawQuery,
    body: Bytes,
) -> Response {
    if let Some(refused) = asked(&fake, "asset_info", query) {
        return refused;
    }
    if body.len() > 5120 {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    }
    let assets: Value = serde_json::from_slice(&body).unwrap();
    let fake = fake.lock().unwrap();
    let rows: Vec<Value> = assets["_asset_list"]
        .as_array()
        .unwrap()
        .iter()
        .map(|asset| {
            let name = asset[1].as_str().unwrap();
            json!({ "policy_id": POLICY, "asset_name": name,
            "mint_cnt": fake.mint_counts.get(name).copied().unwrap_or(1) })
        })
        .collect();
    axum::Json(rows).into_response()
}

/// A contract row as Koios gives it: `n` names its transaction.
fn row(n: u32, assets: Value) -> Value {
    json!({
        "tx_hash": format!("{n:064x}"), "tx_index": 0, "address": ADDRESS, "value": "5000000",
        "inline_datum": { "bytes": "d8799f4100ff", "value": {} }, "asset_list": assets,
        "reference_script": null, "block_time": 1_797_400_000
    })
}

fn seedelf(name: &str) -> Value {
    json!([{ "policy_id": POLICY, "asset_name": name, "quantity": "1", "decimals": 0, "fingerprint": "asset1" }])
}

fn name(n: u32) -> String {
    format!("5eed0e1f{n:056x}")
}

/// The routes over `koios`, with `budget` requests a day for the names and as
/// many for the parameters.
fn pay(koios: &Koios, times: Times, budget: u32) -> Router {
    let state = Arc::new(AppState::new(
        Chain::connect("postgresql://nobody@127.0.0.1:1/nothing").unwrap(),
    ));
    let budget = Budget {
        names: budget,
        params: budget,
    };
    let preprod = Preprod::with(&koios.url, times, budget).unwrap();
    seedelf_data_api::pay::routes().with_state(Arc::new(Pay::new(state, preprod)))
}

async fn read(app: &Router, path: &str) -> (StatusCode, Value) {
    let request = Request::get(path).body(Body::empty()).unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 64 << 20).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

const KEEP: Times = Times {
    names: Duration::from_secs(3600),
    params: Duration::from_secs(3600),
    stale: Duration::from_secs(3600),
    stale_params: Duration::from_secs(3600),
};

const NEVER_KEPT: Times = Times {
    names: Duration::ZERO,
    params: Duration::ZERO,
    stale: Duration::from_secs(3600),
    stale_params: Duration::from_secs(3600),
};

#[tokio::test]
async fn preprods_names_are_the_contracts_rows_that_hold_a_seedelf() {
    let mut script = row(5, seedelf(&name(5)));
    script["reference_script"] =
        json!({ "hash": "00", "size": 1, "type": "plutusV3", "bytes": "00" });
    let mut two_tokens = row(6, seedelf(&name(6)));
    two_tokens["asset_list"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "policy_id": "ab".repeat(28), "asset_name": "", "quantity": "7" }));
    let mut not_hex = row(7, seedelf(&name(7)));
    not_hex["inline_datum"] = json!({ "bytes": "zz" });
    let mut coheld = row(8, seedelf(&name(8)));
    coheld["asset_list"]
        .as_array_mut()
        .unwrap()
        .push(seedelf(&name(1))[0].clone());
    let mut doubled = row(9, seedelf(&name(9)));
    doubled["asset_list"][0]["quantity"] = json!("2");
    let koios = Koios::start(vec![
        row(1, seedelf(&name(1))),
        // ADA alone, and a token that isn't a Seedelf: no name.
        row(2, json!([])),
        row(
            3,
            json!([{ "policy_id": "ab".repeat(28), "asset_name": "5eed0e1f00", "quantity": "1" }]),
        ),
        // The same name again: neither holder may be offered for payment.
        row(4, seedelf(&name(1))),
        script,
        two_tokens,
        not_hex,
        // Even another name must not expose the duplicate in its row.
        coheld,
        doubled,
    ])
    .await;
    let app = pay(&koios, KEEP, 100);

    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["network"], "preprod");
    assert_eq!(answer["complete"], true);
    assert_eq!(answer["ambiguous"], json!([name(1), name(9)]));
    assert_eq!(
        answer["tip"],
        json!({ "slot": 141_733_873, "hash": TIP_HASH, "time": 1_797_417_073 })
    );
    let names: Vec<&str> = answer["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, [name(5), name(6)]);
    assert_eq!(
        answer["names"][0]["row"],
        json!({
            "ref": format!("{:064x}#0", 5), "address": ADDRESS, "lovelace": "5000000",
            "assets": [[POLICY, name(5), "1", 0]], "datum": "d8799f4100ff",
            "script": true,
            "created": { "slot": 141_716_800, "time": 1_797_400_000 }
        })
    );
    assert_eq!(
        answer["names"][1]["row"]["assets"][1],
        json!(["ab".repeat(28), "", "7", 0])
    );

    // Koios was asked for the tip, the contract and mint history.
    let asked = koios.asked();
    assert_eq!(asked.len(), 3, "{asked:?}");
    assert_eq!(asked[0], "tip?");
    assert_eq!(
        asked[1],
        "credential_utxos?select=tx_hash,tx_index,address,value,inline_datum,asset_list,reference_script,block_time\
         &order=tx_hash.asc,tx_index.asc&limit=1000"
    );
    assert_eq!(
        koios.fake.lock().unwrap().bodies[0],
        json!({ "_payment_credentials": [CONTRACT], "_extended": true })
    );
    assert_eq!(asked[2], "asset_info?select=policy_id,asset_name,mint_cnt");
}

#[tokio::test]
async fn a_name_minted_twice_stays_unpayable_with_one_live_holder() {
    let old_link = name(10);
    let koios = Koios::start(vec![row(10, seedelf(&old_link))]).await;
    koios
        .fake
        .lock()
        .unwrap()
        .mint_counts
        .insert(old_link.clone(), 2);
    let app = pay(&koios, KEEP, 100);
    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["ambiguous"], json!([old_link]));
    assert_eq!(answer["names"], json!([]));
}

#[tokio::test]
async fn mint_history_fits_koios_requests_and_checks_the_last_batch() {
    let rows = (1..=58).map(|n| row(n, seedelf(&name(n)))).collect();
    let koios = Koios::start(rows).await;
    koios.fake.lock().unwrap().mint_counts.insert(name(58), 2);
    let app = pay(&koios, KEEP, 100);
    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(answer["names"].as_array().unwrap().len(), 57);
    assert_eq!(answer["ambiguous"], json!([name(58)]));
    assert_eq!(koios.asked().len(), 4, "tip, one page and two batches");
}

#[tokio::test]
async fn too_many_names_fail_before_spending_the_relay_s_koios_budget() {
    let rows = (1..=781).map(|n| row(n, seedelf(&name(n)))).collect();
    let koios = Koios::start(rows).await;
    let app = pay(&koios, KEEP, 100);
    let (status, _) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(koios.asked().len(), 2, "tip and one contract page");
    assert!(
        koios
            .asked()
            .iter()
            .all(|request| !request.starts_with("asset_info"))
    );
}

#[tokio::test]
async fn the_contract_is_read_a_page_at_a_time_each_after_the_last_row() {
    let rows: Vec<Value> = (1..=1500)
        .map(|n| {
            row(
                n,
                if n % 500 == 0 {
                    seedelf(&name(n))
                } else {
                    json!([])
                },
            )
        })
        .collect();
    let koios = Koios::start(rows).await;
    let app = pay(&koios, KEEP, 100);
    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK);
    let names: Vec<&str> = answer["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, [name(500), name(1000), name(1500)]);
    let asked = koios.asked();
    assert_eq!(asked.len(), 4, "{asked:?}");
    let last = format!("{:064x}", 1000);
    assert!(
        asked[2].starts_with(&format!(
            "credential_utxos?or=(tx_hash.gt.{last},and(tx_hash.eq.{last},tx_index.gt.0))&select="
        )),
        "{}",
        asked[2]
    );
}

#[tokio::test]
async fn an_answer_is_kept_and_koios_asked_once() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, KEEP, 100);
    let first = read(&app, "/pay/v1/preprod/names").await;
    let second = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(first, second);
    read(&app, "/pay/v1/preprod/params").await;
    read(&app, "/pay/v1/preprod/params").await;
    assert_eq!(koios.asked().len(), 4, "{:?}", koios.asked());
}

// The read ran inside the request that began it. A client that hung up, or a
// proxy that stopped waiting, dropped it there: its Koios requests were spent,
// nothing was kept, and the next request began the read over.
#[tokio::test]
async fn a_read_goes_on_to_its_end_when_the_request_that_began_it_is_gone() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, KEEP, 100);
    koios.fake.lock().unwrap().slow = Some(Duration::from_millis(400));
    // Gone once Koios has its tip request, with the answer still on its way.
    let request = tokio::spawn({
        let app = app.clone();
        async move { read(&app, "/pay/v1/preprod/names").await }
    });
    for _ in 0..500 {
        if !koios.asked().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(koios.asked(), ["tip?"]);
    assert!(
        !request.is_finished(),
        "the request should still be waiting"
    );
    request.abort();
    assert!(request.await.unwrap_err().is_cancelled());

    // The next waits for that same read, and takes what it made.
    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK, "{answer}");
    assert_eq!(answer["names"][0]["name"], name(1));
    let asked = koios.asked();
    assert_eq!(asked.len(), 3, "{asked:?}");
    assert!(asked[1].starts_with("credential_utxos?"), "{asked:?}");
}

#[tokio::test]
async fn while_koios_fails_the_kept_answer_is_sent_until_its_stale() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, NEVER_KEPT, 100);
    let (status, kept) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK);
    koios.answer(Some((500, None)));
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await,
        (StatusCode::OK, kept)
    );

    // Kept no time at all: the page hears it couldn't be read, and can ask again.
    let stale = Times {
        stale: Duration::ZERO,
        ..NEVER_KEPT
    };
    let app = pay(&koios, stale, 100);
    koios.answer(None);
    assert_eq!(read(&app, "/pay/v1/preprod/names").await.0, StatusCode::OK);
    koios.answer(Some((500, None)));
    let (status, answer) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(
        (status, &answer["error"]),
        (StatusCode::SERVICE_UNAVAILABLE, &json!("unavailable"))
    );
}

// The parameters the same, for as long as theirs are sent, which isn't the
// names' time: they carry no tip. (That each is kept for less time than it's
// sent stale, so there's a while to send it in, is `pay.rs`'s own test.)
#[tokio::test]
async fn while_koios_fails_the_kept_parameters_are_sent_for_their_own_time() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    // The names sent stale no time at all, the parameters an hour.
    let times = Times {
        stale: Duration::ZERO,
        ..NEVER_KEPT
    };
    let app = pay(&koios, times, 100);
    let (status, kept) = read(&app, "/pay/v1/preprod/params").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(read(&app, "/pay/v1/preprod/names").await.0, StatusCode::OK);
    koios.answer(Some((500, None)));
    assert_eq!(
        read(&app, "/pay/v1/preprod/params").await,
        (StatusCode::OK, kept)
    );
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

// A `Retry-After` of nothing was no rest at all: the next request asked again.
#[tokio::test]
async fn a_429_that_asks_for_no_wait_still_leaves_koios_alone_a_while() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, NEVER_KEPT, 100);
    koios.answer(Some((429, Some("0"))));
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    koios.answer(None);
    for path in ["/pay/v1/preprod/names", "/pay/v1/preprod/params"] {
        assert_eq!(
            read(&app, path).await.0,
            StatusCode::SERVICE_UNAVAILABLE,
            "{path}"
        );
    }
    assert_eq!(koios.asked(), ["tip?"]);
}

#[tokio::test]
async fn past_whats_due_the_kept_answer_is_sent_and_each_answer_has_turns_of_its_own() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    // The tip, one page and mint counts: all of a day's three for the names.
    let app = pay(&koios, NEVER_KEPT, 3);
    let (status, kept) = read(&app, "/pay/v1/preprod/names").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await,
        (StatusCode::OK, kept.clone())
    );
    assert_eq!(koios.asked().len(), 3, "{:?}", koios.asked());
    // The parameters have turns of their own: in one budget, names reads
    // taking each turn as it came due left a review's parameters none.
    let (status, params) = read(&app, "/pay/v1/preprod/params").await;
    assert_eq!(status, StatusCode::OK);
    read(&app, "/pay/v1/preprod/params").await;
    assert_eq!(
        koios.asked()[3..],
        ["epoch_params?limit=1", "epoch_params?limit=1"],
        "{:?}",
        koios.asked()
    );
    // The parameters still have their own third turn, while the names wait.
    assert_eq!(
        read(&app, "/pay/v1/preprod/params").await,
        (StatusCode::OK, params)
    );
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await,
        (StatusCode::OK, kept)
    );
    assert_eq!(koios.asked().len(), 6, "{:?}", koios.asked());
}

// A parameters read can fail after Koios answered it: an answer that isn't an
// epoch's parameters. Nothing is kept then, so every request tries again; not
// held to a share, they asked Koios as fast as they came, past any budget.
#[tokio::test]
async fn a_read_that_keeps_failing_asks_koios_no_more_than_its_share() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    koios.fake.lock().unwrap().params = vec![];
    let app = pay(&koios, NEVER_KEPT, 3);
    for _ in 0..40 {
        assert_eq!(
            read(&app, "/pay/v1/preprod/params").await.0,
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
    assert_eq!(koios.asked(), ["epoch_params?limit=1"; 3]);
    // And the names' turns are still theirs.
    assert_eq!(read(&app, "/pay/v1/preprod/names").await.0, StatusCode::OK);
}

// With nothing kept and no names read due, the page hears to ask again, and
// Koios is asked nothing: a 503 that's no failure of anyone's.
#[tokio::test]
async fn with_no_budget_koios_is_asked_nothing() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, NEVER_KEPT, 0);
    for path in ["/pay/v1/preprod/names", "/pay/v1/preprod/params"] {
        let (status, answer) = read(&app, path).await;
        assert_eq!(
            (status, &answer["error"]),
            (StatusCode::SERVICE_UNAVAILABLE, &json!("busy")),
            "{path}"
        );
    }
    assert!(koios.asked().is_empty());
}

#[tokio::test]
async fn a_429_leaves_koios_alone() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, NEVER_KEPT, 100);
    koios.answer(Some((429, Some("120"))));
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    koios.answer(None);
    assert_eq!(
        read(&app, "/pay/v1/preprod/names").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(
        read(&app, "/pay/v1/preprod/params").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(koios.asked(), ["tip?"]);
}

#[tokio::test]
async fn preprods_parameters_are_koioss_newest_row() {
    let koios = Koios::start(vec![]).await;
    let app = pay(&koios, NEVER_KEPT, 100);
    let (status, answer) = read(&app, "/pay/v1/preprod/params").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        answer,
        json!([{ "epoch_no": 331, "min_fee_a": 44, "min_fee_b": 155381 }])
    );
    assert_eq!(koios.asked(), ["epoch_params?limit=1"]);

    // A row that isn't an epoch's parameters isn't passed on.
    koios.fake.lock().unwrap().params = vec![json!({ "error": "no" })];
    let app = pay(
        &koios,
        Times {
            stale_params: Duration::ZERO,
            ..NEVER_KEPT
        },
        100,
    );
    assert_eq!(
        read(&app, "/pay/v1/preprod/params").await.0,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[tokio::test]
async fn a_query_is_refused_and_asks_nothing() {
    let koios = Koios::start(vec![row(1, seedelf(&name(1)))]).await;
    let app = pay(&koios, KEEP, 100);
    for path in [
        "/pay/v1/preprod/names?limit=1",
        "/pay/v1/preprod/params?x",
        "/pay/v1/mainnet/names?a=b",
    ] {
        assert_eq!(read(&app, path).await.0, StatusCode::BAD_REQUEST, "{path}");
    }
    assert!(koios.asked().is_empty());
}
