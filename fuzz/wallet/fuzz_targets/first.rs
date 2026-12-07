//! A stranger's plaintext, sealed validly to a reader's handle: past the
//! envelope's authentication to the padding, the parsers of the inner
//! message, of F and its two proofs and of the ratchet header, and
//! `Inbox::receive` with nothing held (docs/protocol.md §3, §16.4). Anyone
//! who knows a Seedelf's messaging register can send these bytes.
//!
//! The input: one byte for the reader, one for the clock, then the
//! plaintext. The seeds are the session vectors' first messages, which each
//! reader takes.
#![no_main]

use seedelf_fuzz_wallet::{fuzz, readers};
use seedelf_messaging::session::Inbox;
use seedelf_messaging::{MAX_PLAINTEXT_LEN, encrypt_message};

/// The reader's clock against the conversation's t, around the window's
/// ends (48 hours after, an hour before).
const CLOCKS: [i64; 8] = [0, 1, 3600, -3600, -3601, 172_800, 172_801, 600_000];

fuzz!(|data: &[u8]| {
    if data.len() < 2 || data.len() - 2 > MAX_PLAINTEXT_LEN {
        return;
    }
    let reader = &readers()[usize::from(data[0]) % readers().len()];
    let now = reader
        .t
        .saturating_add_signed(CLOCKS[usize::from(data[1]) % CLOCKS.len()]);
    let Ok(envelope) = encrypt_message(reader.handle.register(), &data[2..]) else {
        return;
    };
    let mut inbox = Inbox::new();
    // No stamp's work asked, so a changed F reaches its proofs.
    inbox.set_first_contact_bits(0);
    let handles = [reader.handle.clone()];
    let bytes = envelope.to_bytes();
    if inbox.receive(&reader.key, &handles, &bytes, now).is_ok() {
        // What was taken is written and read again, as the wallet does.
        let requests = inbox.requests().to_bytes();
        seedelf_messaging::session::Requests::from_bytes(&requests)
            .expect("the requests just written read");
    }
});
