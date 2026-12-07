//! The relay's own files read from arbitrary bytes: a pool's snapshot, a
//! list's, and the withdrawn digests' (seedelf-data's api/src/messaging/
//! pool.rs and list.rs). The relay wrote them, so these are its own bytes
//! unless a disk or a crash broke one: a broken file must read as none,
//! never stop the start.
#![no_main]

use seedelf_data_api::messaging::{list, pool};
use seedelf_fuzz_relay::fuzz;

fuzz!(|data: &[u8]| {
    let _ = pool::Snapshot::decode(data);
    let _ = list::Snapshot::decode(data);
    let _ = list::Withdrawals::decode(data);
});
