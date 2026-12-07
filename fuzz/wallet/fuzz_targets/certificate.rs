//! A certificate's bytes off the relay's public list (docs/protocol.md
//! §21.4), read under each pool's chain: the shape, three points through
//! blst, the hash to the curve, and the proof's two multiplications.
#![no_main]

use seedelf_fuzz_wallet::{chains, fuzz};
use seedelf_messaging::session::Certificate;

fuzz!(|data: &[u8]| {
    for chain in chains() {
        if let Ok(certificate) = Certificate::from_bytes(chain, data) {
            assert_eq!(
                certificate.to_bytes(),
                data,
                "a certificate read is its bytes"
            );
            let _ = certificate.listing_digest();
            assert_eq!(certificate.seedelf().chain().network(), chain.network());
        }
    }
});
