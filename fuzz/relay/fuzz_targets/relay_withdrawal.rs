//! A withdrawal post's bytes at the relay, checked against a certificate
//! (docs/protocol.md §21.7): by the relay's own check, held to the crate's
//! on the same bytes. The input: one byte for the two networks, the
//! withdrawal's 98 bytes, then the certificate.
#![no_main]

use seedelf_data_api::messaging::certificate;
use seedelf_fuzz_relay::{code, fuzz, policy};
use seedelf_messaging::session::{Certificate, Chain, WITHDRAWAL_LEN, Withdrawal};

fuzz!(|data: &[u8]| {
    let Some((&which, rest)) = data.split_first() else {
        return;
    };
    let cut = rest.len().min(WITHDRAWAL_LEN);
    let (withdrawal, held) = rest.split_at(cut);
    let read_under = which & 1;
    let held_under = (which >> 1) & 1;
    let pool = if held_under == certificate::NETWORK_MAINNET {
        "mainnet"
    } else {
        "preprod"
    };
    // The relay's shape check, alone, is the crate's reader.
    let shape = certificate::check_withdrawal_shape(withdrawal, read_under)
        .err()
        .map(certificate::Unwithdrawn::name);
    let chain = Chain::new(read_under, policy()).expect("a pool's chain");
    let read = Withdrawal::from_bytes(&chain, withdrawal);
    assert_eq!(
        shape.map(str::to_owned),
        read.as_ref().err().map(code),
        "the relay and the crate read a withdrawal differently"
    );
    // Against a certificate that checks, the whole check is the crate's too.
    let held_chain = Chain::new(held_under, policy()).expect("a pool's chain");
    let Ok(listed) = Certificate::from_bytes(&held_chain, held) else {
        return;
    };
    let relays = certificate::check_withdrawal(withdrawal, read_under, held, held_under, pool)
        .err()
        .map(certificate::Unwithdrawn::name);
    let crates = match &read {
        Ok(read) => read.check(&listed).err().map(|e| code(&e)),
        Err(e) => Some(code(e)),
    };
    assert_eq!(
        relays.map(str::to_owned),
        crates,
        "the relay and the crate check a withdrawal differently"
    );
});
