//! The relay's table of prices never refuses a sender (the AI pass before
//! mainnet; api/src/messaging/price.rs). A post refused at its points is
//! counted against its address for about 66 minutes and costs its sender one
//! stamp at the base, so some 50 of them a second, each from another address,
//! held the table at its 200,000: every address new to it then got a 503
//! `busy` on every post, an envelope's, a certificate's and a turn-off's
//! withdrawal alike.

use std::net::{IpAddr, Ipv6Addr};
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use blstrs::G1Projective;
use group::{Curve, Group};
use seedelf_data_api::edge::Client;
use seedelf_data_api::messaging::certificate::NETWORK_MAINNET;
use seedelf_data_api::messaging::price::Prices;
use seedelf_data_api::messaging::window::Limits;
use seedelf_data_api::messaging::{Config, Listing, Relay, routes};
use serde_json::Value;
use tower::ServiceExt;

/// The table's size (price.rs's `MAX_ADDRESSES`, private).
const TABLE: u32 = 200_000;

/// The `i`th /56 of 2001:db8::/32: 2^24 of them, each an address of its own
/// to the relay (`address_key`).
fn slash56(i: u32) -> IpAddr {
    IpAddr::V6(Ipv6Addr::new(
        0x2001,
        0x0db8,
        (i >> 8) as u16,
        ((i & 0xff) << 8) as u16,
        0,
        0,
        0,
        1,
    ))
}

/// A pool that prices nothing (base 0), so the test solves no stamps; its
/// tables are the relay's own, as mainnet's are.
static FREE: [Config; 1] = [Config {
    name: "mainnet",
    cap: 64 << 20,
    prices: Prices {
        base: 0,
        per_bit: 32.0,
        quiet: 1000.0,
        ceiling: 24,
        half_life: Duration::from_secs(600),
    },
    window: Limits {
        envelopes: 1000,
        units: 4096,
    },
    list: Listing {
        network: NETWORK_MAINNET,
        cap: 64 << 20,
    },
}];

/// A 512-byte version 1 envelope with `p` and `c` where they go.
fn envelope(p: [u8; 48], c: [u8; 48]) -> Vec<u8> {
    let mut bytes = vec![0u8; 512];
    bytes[0] = 1;
    bytes[1..49].copy_from_slice(&p);
    bytes[81..129].copy_from_slice(&c);
    bytes
}

/// Posts `envelope` with nonce 0 from `ip`, as the edge names the client.
async fn post(app: &axum::Router, ip: IpAddr, envelope: &[u8]) -> (StatusCode, Value) {
    let body = [&0u64.to_be_bytes()[..], envelope].concat();
    let mut request = Request::post("/messaging/v1/mainnet/envelopes")
        .body(Body::from(body))
        .unwrap();
    request.extensions_mut().insert(Client(ip));
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

/// Through the route: 200,000 posts refused at their points, one from each
/// /56, then a good envelope from an address new to the relay. It's kept:
/// the address counted least recently made room for it. Where a full table
/// refused instead, it was a 503 `busy`, as every post of every kind from
/// every new address was until the flood's counts decayed, about 66 minutes
/// after its last round.
#[tokio::test]
async fn a_new_address_is_never_refused_its_post_for_a_full_table_of_prices() {
    let relay = Arc::new(Relay::with_pools(None, &FREE));
    let app = routes().with_state(relay);
    // No point at all (no compression flag): refused at check 7, and
    // counted against its own address alone (`count_refused`).
    let bad = envelope([0u8; 48], [0u8; 48]);
    for i in 0..TABLE {
        let (status, json) = post(&app, slash56(i), &bad).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{i}: {json}");
    }
    let g = G1Projective::generator().to_affine().to_compressed();
    let (status, json) = post(&app, "203.0.113.7".parse().unwrap(), &envelope(g, g)).await;
    assert_eq!(status, StatusCode::OK, "{json}");
}
