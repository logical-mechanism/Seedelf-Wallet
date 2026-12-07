//! A reveal's bytes out of a session message (docs/protocol.md §19.3,
//! §19.4): parsed under each chain, then checked at the side that was
//! written to and at the side that wrote first.
#![no_main]

use seedelf_fuzz_wallet::{answered, chains, fuzz, initiator, responder};
use seedelf_messaging::session::Reveal;

fuzz!(|data: &[u8]| {
    for chain in [&answered().chain, &chains()[1]] {
        if let Ok(reveal) = Reveal::from_bytes(chain, data) {
            assert_eq!(reveal.to_bytes(), data, "a reveal read is its bytes");
            let _ = responder().verify_reveal(&reveal);
            // At the writer's side nothing is checked: never verified there.
            assert!(initiator().verify_reveal(&reveal).is_err());
        }
    }
});
