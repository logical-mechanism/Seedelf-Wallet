//! A stranger's plaintext, sealed validly to a reader that holds an answered
//! conversation: `0x02` session messages reach the ratchet's header, its
//! skipping and its bounds, and `0x01` ones the stored F's comparison
//! (docs/protocol.md §4, §16.4). At either side, by the first byte.
#![no_main]

use seedelf_fuzz_wallet::{answered, fuzz, initiator, responder};
use seedelf_messaging::session::{Inbox, Requests, Tombstones};
use seedelf_messaging::{MAX_PLAINTEXT_LEN, encrypt_message};

fuzz!(|data: &[u8]| {
    if data.is_empty() || data.len() - 1 > MAX_PLAINTEXT_LEN {
        return;
    }
    let fixed = answered();
    let (key, conversation) = if data[0] & 1 == 0 {
        (&fixed.responder_key, responder())
    } else {
        (&fixed.initiator_key, initiator())
    };
    let before = conversation.to_bytes();
    // Sealed to the key's root register: any register of the key passes the scan.
    let Ok(envelope) = encrypt_message(&key.register(), &data[1..]) else {
        return;
    };
    let mut inbox = Inbox::from_parts(vec![conversation], Requests::new(), Tombstones::new())
        .expect("one conversation");
    inbox.set_first_contact_bits(0);
    let now = 1_800_000_000 + u64::from(data[0] >> 1) * 3600;
    let taken = inbox.receive(key, &[], &envelope.to_bytes(), now);
    // A stranger's envelope isn't the one any message key gives: nothing it
    // seals is ever taken, and a refusal changes no record.
    assert!(taken.is_err(), "a stranger's sealed plaintext was taken");
    let after = inbox.conversations().next().expect("still held").to_bytes();
    assert_eq!(before[..], after[..], "a refusal changed the conversation");
});
