//! An envelope post's bytes at the relay (docs/protocol.md §17.2, rows 2
//! and 7): its shape and its two points, by the relay's own check, held to
//! the crate's on the same bytes, refusal for refusal.
#![no_main]

use seedelf_data_api::messaging::check;
use seedelf_fuzz_relay::{code, fuzz};
use seedelf_messaging::relay;

fuzz!(|data: &[u8]| {
    let relays = check::check_envelope(data).err().map(check::Refused::name);
    // The two halves the route runs apart agree with the whole.
    let halves = check::check_shape(data).and_then(|()| check::check_points(data));
    assert_eq!(halves.err().map(check::Refused::name), relays);
    let crates = relay::check_envelope(data).err().map(|e| code(&e));
    assert_eq!(
        relays.map(str::to_owned),
        crates,
        "the relay and the crate disagree"
    );
    if relays.is_none() {
        // A kept envelope has a stamp digest in each pool, and they differ.
        assert_ne!(
            check::stamp_digest("mainnet", data),
            check::stamp_digest("preprod", data)
        );
        assert_eq!(
            check::stamp_digest("mainnet", data),
            relay::stamp_digest("mainnet", data).expect("a pool's name is short")
        );
    }
});
