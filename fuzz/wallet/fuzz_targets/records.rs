//! The wallet's stored records read from arbitrary bytes (docs/protocol.md
//! §16.5): a conversation's state, the requests and the tombstones. The
//! wallet seals them, so these are its own bytes unless storage is corrupt;
//! a record that reads must write and read again as itself.
#![no_main]

use seedelf_fuzz_wallet::fuzz;
use seedelf_messaging::session::{Conversation, Requests, Tombstones};

fuzz!(|data: &[u8]| {
    if let Ok(conversation) = Conversation::from_bytes(data) {
        let written = conversation.to_bytes();
        let again = Conversation::from_bytes(&written).expect("a state written reads");
        assert_eq!(again.to_bytes()[..], written[..]);
        let _ = conversation.max_text_len();
        let _ = conversation.first_contact_left();
    }
    if let Ok(requests) = Requests::from_bytes(data) {
        let written = requests.to_bytes();
        let again = Requests::from_bytes(&written).expect("requests written read");
        assert_eq!(again.to_bytes(), written);
        let _ = requests.stored_len();
    }
    if let Ok(mut tombstones) = Tombstones::from_bytes(data) {
        let written = tombstones.to_bytes();
        let again = Tombstones::from_bytes(&written).expect("tombstones written read");
        assert_eq!(again.to_bytes(), written);
        tombstones.expire(u64::MAX);
    }
});
