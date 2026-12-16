//! Mainnet's chain check (§21.7's check 8) on real data, through
//! `seedelf-data/.env` (56f): the relay's view of every Seedelf's register,
//! read from the private index's names answer, against each source's own
//! rows at the contract, and a made-up register under a real Seedelf's name
//! refused through the route. Ignored by default: `cargo test --test
//! live_messaging -- --ignored --test-threads=1`, from `seedelf-data/`.
//! What's on chain moves, so a name the reads disagree on is read again
//! before it fails.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::ConnectInfo;
use axum::http::{Method, Request, StatusCode, header};
use seedelf_data_api::chain::Chain;
use seedelf_data_api::constants::{CONTRACT_HASH, SEEDELF_POLICY, SHELLEY_OFFSET};
use seedelf_data_api::edge::{Edge, Egress};
use seedelf_data_api::kupo::Kupo;
use seedelf_data_api::lovejoin::datum::register_of;
use seedelf_data_api::messaging::certificate::listing_digest;
use seedelf_data_api::messaging::check::stamp_bits;
use seedelf_data_api::messaging::price::Prices;
use seedelf_data_api::messaging::view::{Post, Register, View};
use seedelf_data_api::messaging::window::Limits;
use seedelf_data_api::messaging::{Config, POOLS, Relay};
use seedelf_data_api::pay::Pay;
use seedelf_data_api::source::Source;
use seedelf_data_api::state::{AppState, watch_kupo, watch_tip};
use seedelf_data_api::submit::Submit;
use serde_json::Value;
use tower::ServiceExt;

mod common;
use common::Made;

const WALLET: &str = "chrome-extension://jfekiogplaamnceifeehipmomhojngcb";

/// Mainnet's list, with prices a test solves at once.
static CHEAP_MAINNET: [Config; 1] = [Config {
    name: "mainnet",
    cap: 64 << 20,
    prices: Prices {
        base: 1,
        per_bit: 1e9,
        quiet: 1e12,
        ceiling: 24,
        half_life: Duration::from_secs(600),
    },
    window: Limits {
        envelopes: 1000,
        units: 4096,
    },
    list: POOLS[0].list,
}];

fn env(name: &str) -> String {
    let _ = dotenvy::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/../.env"));
    std::env::var(name).expect("seedelf-data/.env")
}

/// The real sources, both fresh: the private index as the server reads it.
async fn live_state() -> Arc<AppState> {
    let state = Arc::new(
        AppState::new(Chain::connect(&env("MAINNET_DATABASE_URL")).unwrap())
            .with_kupo(Some(Kupo::new(&env("MAINNET_KUPO_URL")).unwrap())),
    );
    tokio::spawn(watch_tip(state.clone()));
    tokio::spawn(watch_kupo(state.clone()));
    for _ in 0..100 {
        if state.private_sources().len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(state.private_sources().len(), 2, "both sources fresh");
    state
}

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

/// Every Seedelf the source holds at the contract now, by name, with its
/// row's inline datum read as a register: none where it isn't one, or two
/// rows hold the name.
async fn seedelfs(source: &Source) -> HashMap<Vec<u8>, Option<Register>> {
    let rows = source.unspent_now(CONTRACT_HASH, false).await.unwrap();
    let mut by_name = HashMap::new();
    for row in rows {
        let register = row
            .datum
            .as_deref()
            .map(hex)
            .and_then(|datum| register_of(&datum));
        for asset in &row.assets {
            if asset.0 != SEEDELF_POLICY {
                continue;
            }
            let name = hex(&asset.1);
            let held = match by_name.contains_key(&name) {
                true => None,
                false => register,
            };
            by_name.insert(name, held);
        }
    }
    by_name
}

/// What check 8 reads for `name` now.
async fn checked(view: &View, name: &[u8]) -> Option<Register> {
    let charge = || Ok(());
    let post = Post {
        address: "203.0.113.7".parse().unwrap(),
        charge: &charge,
    };
    view.register(name, post).await.unwrap()
}

/// The relay's view of every Seedelf's register is what each source holds
/// at the contract: the names answer the chain check reads, made at a fresh
/// tip, gives every Seedelf of db-sync's and of Kupo's its row's register.
/// A name a read disagrees on (a block between the reads) is read again,
/// and fails only if it still disagrees.
#[tokio::test]
#[ignore = "live db-sync and Kupo"]
async fn the_chain_check_gives_each_seedelf_its_register_now_on_both_sources() {
    let state = live_state().await;
    let view = View::index(state.clone());
    let registers = view.every().await.unwrap().unwrap();
    let now_slot = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
        - SHELLEY_OFFSET;
    assert!(
        now_slot - registers.slot() < 600,
        "the names answer's tip is {} slots old",
        now_slot - registers.slot()
    );
    for source in [
        Source::DbSync(Chain::connect(&env("MAINNET_DATABASE_URL")).unwrap()),
        Source::Kupo(Kupo::new(&env("MAINNET_KUPO_URL")).unwrap()),
    ] {
        let held = seedelfs(&source).await;
        assert!(held.len() > 10, "{} Seedelfs", held.len());
        let registered = held.values().filter(|register| register.is_some()).count();
        assert!(registered > 10, "{registered} with a register");
        let mut differ = Vec::new();
        for (name, register) in &held {
            if registers.of(name) != *register {
                differ.push(name.clone());
            }
        }
        if !differ.is_empty() {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let again = seedelfs(&source).await;
            for name in &differ {
                assert_eq!(
                    checked(&view, name).await,
                    again.get(name).copied().flatten(),
                    "{} still differs",
                    String::from_utf8_lossy(name)
                );
            }
        }
        // Through check 8's own call too, for a sample.
        for (name, register) in held.iter().filter(|(_, r)| r.is_some()).take(20) {
            if !differ.contains(name) {
                assert_eq!(checked(&view, name).await, *register);
            }
        }
    }
}

fn request(client: &str, body: Vec<u8>) -> Request<Body> {
    let mut request = Request::builder()
        .method(Method::POST)
        .uri("/messaging/v1/mainnet/certificates")
        .header("x-forwarded-for", client)
        .header(header::ORIGIN, WALLET)
        .header("sec-fetch-mode", "cors")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .body(Body::from(body))
        .unwrap();
    request.extensions_mut().insert(ConnectInfo(
        "127.0.0.1:50000".parse::<SocketAddr>().unwrap(),
    ));
    request
}

/// A certificate post: its status and its JSON.
async fn post(app: &Router, client: &str, certificate: &[u8]) -> (StatusCode, Value) {
    let digest = listing_digest("mainnet", certificate);
    let nonce = (0u64..).find(|&n| stamp_bits(&digest, n) >= 1).unwrap();
    let body = [&nonce.to_be_bytes()[..], certificate].concat();
    let response = app.clone().oneshot(request(client, body)).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

/// A certificate whose proof checks, for a real Seedelf's name at a
/// register its owner never made, is refused by the chain check, 409 `not
/// this Seedelf's register now`, and so is one for a name no Seedelf has:
/// nothing is listed.
#[tokio::test]
#[ignore = "live db-sync and Kupo"]
async fn a_made_up_register_under_a_real_name_is_refused_by_the_chain_check() {
    let state = live_state().await;
    let view = View::index(state.clone());
    let registers = view.every().await.unwrap().unwrap();
    let held = seedelfs(&Source::Kupo(Kupo::new(&env("MAINNET_KUPO_URL")).unwrap())).await;
    let (name, register) = held
        .iter()
        .find_map(|(name, register)| {
            register
                .filter(|r| registers.holds(name, r))
                .map(|r| (name.clone(), r))
        })
        .expect("a Seedelf at its register");
    let relay =
        Relay::with_pools(None, &CHEAP_MAINNET).with_view("mainnet", View::index(state.clone()));
    let submit = Arc::new(Submit::new(None, None).unwrap());
    let edge = Arc::new(
        Edge::new(true, vec![WALLET.to_string()], Egress::new(None, None))
            .with_messaging_egress(Egress::with_share_today(10_000_000)),
    );
    let relay = Arc::new(relay);
    let pay = Arc::new(Pay::mainnet_only(state.clone()));
    let app = seedelf_data_api::app(
        state,
        submit,
        edge,
        relay.clone(),
        pay,
        &[WALLET.to_string()],
    );
    let made_up = Made::mainnet(&name, 2, 3);
    assert_ne!(made_up.register(), register.to_vec());
    let mut nobody = vec![0x5e, 0xed, 0x0e, 0x1f];
    nobody.extend_from_slice(b"no-such-seedelf");
    assert!(!held.contains_key(&nobody));
    for (made, client) in [
        (made_up, "203.0.113.7"),
        (Made::mainnet(&nobody, 2, 3), "203.0.113.8"),
    ] {
        let (status, body) = post(&app, client, &made.bytes()).await;
        assert_eq!(
            (status, &body["error"]),
            (
                StatusCode::CONFLICT,
                &"not this Seedelf's register now".into()
            ),
            "{}",
            String::from_utf8_lossy(&made.name)
        );
    }
    assert_eq!(relay.health()["mainnet"]["certificates"], 0);
}
