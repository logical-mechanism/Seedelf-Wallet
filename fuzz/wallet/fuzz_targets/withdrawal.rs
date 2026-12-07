//! A withdrawal's bytes, read and then checked against a certificate
//! (docs/protocol.md §21.7). The input: one byte for the two chains, the
//! withdrawal's 98 bytes, then the certificate it's checked against.
#![no_main]

use seedelf_fuzz_wallet::{chains, fuzz};
use seedelf_messaging::session::{Certificate, WITHDRAWAL_LEN, Withdrawal};

fuzz!(|data: &[u8]| {
    let Some((&which, rest)) = data.split_first() else {
        return;
    };
    let cut = rest.len().min(WITHDRAWAL_LEN);
    let (withdrawal, certificate) = rest.split_at(cut);
    let read_under = &chains()[usize::from(which & 1)];
    let held_under = &chains()[usize::from((which >> 1) & 1)];
    let withdrawal = Withdrawal::from_bytes(read_under, withdrawal);
    let certificate = Certificate::from_bytes(held_under, certificate);
    if let (Ok(withdrawal), Ok(certificate)) = (&withdrawal, &certificate) {
        assert_eq!(withdrawal.to_bytes().len(), WITHDRAWAL_LEN);
        if withdrawal.check(certificate).is_ok() {
            // Only a withdrawal of that very certificate, on its own network.
            assert_eq!(withdrawal.digest(), &certificate.listing_digest());
            assert_eq!(read_under.network(), held_under.network());
        }
    }
});
