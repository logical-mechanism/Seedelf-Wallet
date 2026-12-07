//! An envelope's bytes as a reader's scan and the relay's check meet them
//! (docs/protocol.md §16.1, §17.2; construction.md §4): the parser, both
//! points' decoding in blst, the scan's tag, and `open`'s decryption.
#![no_main]

use seedelf_fuzz_wallet::{fuzz, readers};
use seedelf_messaging::session::open;
use seedelf_messaging::{Envelope, matches_envelope, relay};

fuzz!(|data: &[u8]| {
    let key = &readers()[0].key;
    let parsed = Envelope::from_bytes(data);
    if let Ok(envelope) = &parsed {
        assert_eq!(envelope.to_bytes(), data, "an envelope read is its bytes");
        let _ = envelope.is_for(key);
    }
    // What the relay keeps, every reader parses.
    if relay::check_envelope(data).is_ok() {
        assert!(
            parsed.is_ok(),
            "the relay's check took what a reader refuses"
        );
    }
    // The scan reads the version, the length and p, and leaves c alone
    // (`matches_envelope`), so it answers for everything that parses, and
    // for an envelope whose c alone is bad.
    let scanned = matches_envelope(key, data);
    if parsed.is_ok() {
        assert!(scanned.is_ok(), "the scan refused an envelope that parses");
    }
    // Whatever the scan said, opening checks c before the key touches it.
    let opened = open(key, data);
    if parsed.is_err() {
        assert!(opened.is_err(), "an envelope that doesn't parse was opened");
    }
});
