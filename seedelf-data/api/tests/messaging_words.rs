//! The words the wallet tells the relay's answers apart by, held to the
//! relay's own (the AI pass before mainnet). The wallet's worker sorts a 409,
//! a 404, a 429 and a 503 by the exact `error` of its body
//! (seedelf-web-wallet's extension/src/background/relay.ts), and
//! docs/protocol.md §20 freezes those words. Each side's tests held only its
//! own copy: the relay could reword one, its test with it, and both suites
//! passed, the wallet then waiting for good on a withdrawal's 404 it no
//! longer read as done.
//!
//! A word the wallet comes to match goes in `WORDS` too, and a word the relay
//! must change is a new route, never a change to this list (§20).

/// The wallet's relay client.
const WALLET: &str =
    include_str!("../../../seedelf-platform/seedelf-web-wallet/extension/src/background/relay.ts");

/// The relay's routes, and the edge in front of them.
const ROUTES: &str = include_str!("../src/messaging/mod.rs");
const EDGE: &str = include_str!("../src/edge.rs");

/// Each constant of the wallet's as it's declared there, its words, and where
/// the relay answers them: the file, and the words as that file's code hands
/// them to an answer. The short ones are held by their call, never by the
/// bare word: `"withdrawn"` is also a 200's field and `"busy"` a test's own
/// assertion, and a word matched there would go on matching after the answer
/// was reworded (the merged fixes' review). An `Answer` is one such place: a
/// file's source, and the words as its code gives them.
type Answer = (&'static str, &'static str);
const WORDS: [(&str, &str, &[Answer]); 9] = [
    (
        "const TWO_HELD = ",
        "two certificates for this Seedelf already",
        &[(
            ROUTES,
            "conflict(\"two certificates for this Seedelf already\")",
        )],
    ),
    (
        "const TOO_OFTEN = ",
        "this Seedelf was withdrawn too often at this register: move it to list it again",
        &[(
            ROUTES,
            "\"this Seedelf was withdrawn too often at this register: move it to list it again\"",
        )],
    ),
    (
        "const WITHDRAWN = ",
        "withdrawn",
        &[(ROUTES, "conflict(\"withdrawn\")")],
    ),
    (
        "const NOT_NOW = ",
        "not this Seedelf's register now",
        &[(ROUTES, "\"error\": \"not this Seedelf's register now\"")],
    ),
    (
        "const NO_SUCH_CERTIFICATE = ",
        "no such certificate",
        &[(ROUTES, "\"error\": \"no such certificate\"")],
    ),
    // The relay's own, for an address new to a full table of windows, and
    // the edge's, for one new to its full buckets or past its totals.
    (
        "const SERVER_BUSY = ",
        "busy",
        &[
            (ROUTES, "refuse(StatusCode::SERVICE_UNAVAILABLE, \"busy\","),
            (EDGE, "refuse(StatusCode::SERVICE_UNAVAILABLE, \"busy\","),
        ],
    ),
    (
        "const EDGE_SLOW_DOWN = ",
        "slow down",
        &[(EDGE, "refuse(StatusCode::TOO_MANY_REQUESTS, \"slow down\",")],
    ),
    (
        "const EDGE_BUSY = ",
        "too many requests at once",
        &[(EDGE, "\"too many requests at once\"")],
    ),
    (
        "const DAY_READ = ",
        "this address has read its share of the pool for the day",
        &[(
            ROUTES,
            "const DAY_READ: &str = \"this address has read its share of the pool for the day\";",
        )],
    ),
];

/// The edge's two allowance words, which the wallet holds as one list.
const ALLOWANCES: [&str; 2] = [
    "over the traffic allowance",
    "messaging is over its traffic allowance",
];

/// A file's code without its tests: a word a test asserts isn't one the
/// relay answers.
fn code(source: &str) -> &str {
    source.split("#[cfg(test)]").next().unwrap_or(source)
}

#[test]
fn every_word_the_wallet_matches_is_one_the_relay_answers() {
    for (constant, words, answers) in WORDS {
        assert!(
            WALLET.contains(&format!("{constant}\"{words}\";")),
            "relay.ts no longer declares `{constant}\"{words}\"`"
        );
        for (source, answered) in answers {
            assert!(answered.contains(words), "{answered}");
            assert!(
                code(source).contains(answered),
                "the relay no longer answers `{words}` as `{answered}`, which the wallet matches"
            );
        }
    }
    assert!(
        WALLET.contains(&format!(
            "const OVER_ALLOWANCE = [\"{}\", \"{}\"];",
            ALLOWANCES[0], ALLOWANCES[1]
        )),
        "relay.ts no longer declares the two allowance words"
    );
    for words in ALLOWANCES {
        assert!(
            code(EDGE).contains(&format!("\"{words}\"")),
            "the edge no longer answers `{words}`"
        );
    }
    // The day's words are a constant: held where a 429 answers with it, at a
    // page and at a list page, not by its declaration alone.
    assert_eq!(
        code(ROUTES)
            .matches("refuse(StatusCode::TOO_MANY_REQUESTS, DAY_READ, secs)")
            .count(),
        2,
        "a page's 429 for the day's reading no longer answers DAY_READ"
    );
}

/// And the fields of the answers the wallet reads, each held by the answer
/// that carries it: an envelope's 200 (`kept`, `expires`), a certificate's
/// (`kept`, `digest`), a 402's `price`, a withdrawal's `withdrawn`, and a
/// refusal's `error`. By the whole answer, never the bare field: `withdrawn`
/// is a field of the health answer too.
#[test]
fn the_answers_fields_are_the_ones_the_wallet_reads() {
    for answer in [
        "json!({ \"kept\": kept, \"expires\": expires })",
        "json!({ \"kept\": kept, \"digest\": digest })",
        "json!({ \"error\": \"more proof of work\", \"price\": bits })",
        "json!({ \"withdrawn\": true })",
        "json!({ \"error\": error })",
    ] {
        assert!(
            code(ROUTES).contains(answer),
            "the relay's routes no longer answer `{answer}`"
        );
    }
}
