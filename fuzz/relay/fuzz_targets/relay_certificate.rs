//! A certificate post's bytes at the relay (docs/protocol.md §21.7, rows 2
//! and 7): its shape, its three points, its scalars, the hash to the curve
//! and the proof, by the relay's own check under each pool's network, held
//! to the crate's on the same bytes, refusal for refusal.
#![no_main]

use seedelf_data_api::messaging::certificate;
use seedelf_fuzz_relay::{code, fuzz, policy};
use seedelf_messaging::session::{Certificate, Chain};

fuzz!(|data: &[u8]| {
    for (network, pool) in [
        (certificate::NETWORK_PREPROD, "preprod"),
        (certificate::NETWORK_MAINNET, "mainnet"),
    ] {
        let relays = certificate::check_certificate(data, network, &policy())
            .err()
            .map(certificate::Refused::name);
        let chain = Chain::new(network, policy()).expect("a pool's chain");
        let read = Certificate::from_bytes(&chain, data);
        let crates = read.as_ref().err().map(code);
        assert_eq!(
            relays.map(str::to_owned),
            crates,
            "the relay and the crate disagree under network {network}"
        );
        if let Ok(read) = read {
            // The digest a removal and a withdrawal name it by.
            assert_eq!(
                certificate::listing_digest(pool, data),
                read.listing_digest()
            );
        }
    }
});
