//! The certificate list read as a wallet's worker reads it (messaging.ts
//! `listNow`, restated in `Reader`): pages after its cursor, 16 a read; a
//! gap drops the copy; a certificate joins it by its listing digest; a
//! removal takes one out. And what withdrawn digests cost its cap.
//!
//! - **Renumbering's edges** (chunk 55's 55c review, H1, from round 3's
//!   review): a cursor exactly at `forgotten`, one below, one past the end,
//!   a removal between two page reads, a compaction mid-read, an unclean
//!   restore, a clean one: every reader ends with the list.
//! - **A list lost** (round 3's R-D, from the same review's repro): a list
//!   started again because its file won't read numbers above every cursor
//!   an earlier life gave, through a clean restart after it.
//! - **Withdrawn digests** (round 3's R-B): 8 bytes each, a Seedelf's 128 at
//!   its register 1 KiB of the cap and its record, for as long as it stays
//!   there.

use std::collections::BTreeMap;

use seedelf_data_api::messaging::certificate::{
    NETWORK_PREPROD, POLICY, check_shape, listing_digest,
};
use seedelf_data_api::messaging::list::{
    Item, Key, List, Listed, MOST_FOR_A_NAME, MOST_WITHDRAWN, REMOVALS_KEPT_DAYS, Snapshot,
    Unlisted, seedelf_key,
};
use seedelf_data_api::messaging::pool::{GAP, MORE};

const POOL: &str = "preprod";
const CAP: usize = 8 << 20;
const MICROS: u64 = 1_800_000_000_000_000;
const DAY: u32 = 20_833;
/// One certificate a page.
const ONE: usize = 300;
/// The worker's LIST_PAGES_A_READ.
const PAGES_A_READ: usize = 16;

/// A certificate's shape for preprod, a 4-byte name: what the list reads.
fn shaped(seedelf: u32, value: u32) -> Vec<u8> {
    let mut out = vec![1, NETWORK_PREPROD, 0];
    out.extend_from_slice(&POLICY);
    out.push(4);
    out.extend_from_slice(&seedelf.to_be_bytes());
    out.extend_from_slice(&[0x11; 96]);
    let mut m = [0x22u8; 48];
    m[..4].copy_from_slice(&value.to_be_bytes());
    out.extend_from_slice(&m);
    out.extend_from_slice(&[0x33; 96]);
    out
}

fn key_of(bytes: &[u8]) -> Key {
    Key::of(&check_shape(bytes, NETWORK_PREPROD, &POLICY).unwrap())
}

fn keep(list: &mut List, seedelf: u32) -> [u8; 32] {
    let bytes = shaped(seedelf, 0);
    let digest = listing_digest(POOL, &bytes);
    assert_eq!(
        list.insert(digest, key_of(&bytes), &bytes, CAP),
        Ok(Listed::New)
    );
    digest
}

/// Drops the Seedelf's certificates, as the chain check does.
fn drop_seedelf(list: &mut List, seedelf: u32, today: u32, view: u64) {
    let key = key_of(&shaped(seedelf, 0)).seedelf;
    assert_eq!(list.judge(POOL, &key, false, today, view), 1);
}

/// The worker's copy and cursor, and how it reads (`listNow`).
#[derive(Default)]
struct Reader {
    cursor: Option<u64>,
    copy: BTreeMap<[u8; 32], Vec<u8>>,
    gaps: usize,
    pages: usize,
}

impl Reader {
    /// One page. Whether another follows.
    fn page(&mut self, list: &List, limit: usize) -> bool {
        let page = list.page(self.cursor, limit);
        self.pages += 1;
        let asked = self.cursor;
        if page.flags & GAP != 0 {
            self.copy.clear();
            self.gaps += 1;
        }
        for item in &page.entries {
            match item {
                Item::Certificate(bytes) => {
                    self.copy
                        .entry(listing_digest(POOL, bytes))
                        .or_insert_with(|| bytes.to_vec());
                }
                Item::Removal(digest) => {
                    self.copy.remove(digest);
                }
            }
        }
        self.cursor = Some(page.cursor);
        page.flags & MORE != 0 && Some(page.cursor) != asked
    }

    /// One read, 16 pages at most. Whether it reached the end.
    fn read(&mut self, list: &List, limit: usize) -> bool {
        for _ in 0..PAGES_A_READ {
            if !self.page(list, limit) {
                return true;
            }
        }
        false
    }

    /// Reads until the end, at most `most` reads.
    fn read_to_end(&mut self, list: &List, limit: usize, most: usize) {
        for _ in 0..most {
            if self.read(list, limit) {
                return;
            }
        }
        panic!("not at the end after {most} reads");
    }
}

/// What the list holds, read from its oldest by a reader with no cursor.
fn held(list: &List) -> BTreeMap<[u8; 32], Vec<u8>> {
    let mut fresh = Reader::default();
    fresh.read_to_end(list, 64 * 1024, 4);
    assert_eq!(fresh.gaps, 0);
    fresh.copy
}

fn saved(list: &mut List) -> Snapshot {
    Snapshot::decode(&list.snapshot().encode()).expect("a snapshot")
}

#[test]
fn the_edges_of_renumbering_leave_every_reader_with_the_list() {
    let mut list = List::new(MICROS);
    for seedelf in 0..40 {
        keep(&mut list, seedelf);
    }
    // One at the end, one mid-list (16 of 40 pages), one who never read.
    let mut ended = Reader::default();
    ended.read_to_end(&list, ONE, 4);
    let mut mid = Reader::default();
    assert!(!mid.read(&list, ONE));
    assert_eq!(mid.copy.len(), 16);

    // Removals on DAY; a week and a day on, they go and the list renumbers.
    drop_seedelf(&mut list, 3, DAY, 1);
    drop_seedelf(&mut list, 30, DAY, 1);
    assert_eq!(list.compact(DAY + 7), 0);
    assert_eq!(list.compact(DAY + 8), 2);
    assert_eq!(list.len(), 38);

    // `forgotten` is one below the oldest entry's number now.
    let whole = list.page(None, 64 * 1024);
    let last_given = whole.cursor;
    let forgotten = last_given - 38;
    // Exactly at it: no gap, everything from the oldest.
    let at = list.page(Some(forgotten), 64 * 1024);
    assert_eq!((at.flags, at.entries.len()), (0, 38));
    // One below: a gap, from the oldest. One past the end: the same.
    for strange in [forgotten - 1, last_given + 1, u64::MAX, 0] {
        let page = list.page(Some(strange), 64 * 1024);
        assert_eq!((page.flags, page.entries.len()), (GAP, 38), "{strange}");
        assert_eq!(page.cursor, last_given);
    }
    // At the end: nothing, no gap, the same cursor.
    let end = list.page(Some(last_given), 64 * 1024);
    assert_eq!(
        (end.flags, end.entries.len(), end.cursor),
        (0, 0, last_given)
    );

    // Each older reader: one gap, then forward to the end, and the list.
    for reader in [&mut ended, &mut mid] {
        let before = reader.pages;
        reader.read_to_end(&list, ONE, 4);
        assert_eq!(reader.gaps, 1);
        assert_eq!(reader.pages - before, 38);
        assert_eq!(reader.copy, held(&list));
        // And nothing more after it.
        assert!(reader.read(&list, ONE));
        assert_eq!(reader.gaps, 1);
    }

    // A removal between two page reads, of one already read and of one not.
    let mut reader = Reader::default();
    for _ in 0..10 {
        assert!(reader.page(&list, ONE));
    }
    drop_seedelf(&mut list, 0, DAY + 8, 2);
    drop_seedelf(&mut list, 39, DAY + 8, 2);
    reader.read_to_end(&list, ONE, 4);
    assert_eq!(reader.gaps, 0);
    assert_eq!(reader.copy, held(&list));
    assert_eq!(reader.copy.len(), 36);

    // A compaction between two page reads: one gap, and the list in the end.
    let mut reader = Reader::default();
    for _ in 0..10 {
        assert!(reader.page(&list, ONE));
    }
    assert_eq!(list.compact(DAY + 16), 2);
    reader.read_to_end(&list, ONE, 4);
    assert_eq!(reader.gaps, 1);
    assert_eq!(reader.copy, held(&list));

    // An unclean restore: every older cursor one gap, then the list.
    let mut mid = Reader::default();
    assert!(!mid.read(&list, ONE));
    let snapshot = saved(&mut list);
    keep(&mut list, 100);
    ended.read_to_end(&list, ONE, 4);
    let mut list =
        List::restore(snapshot, false, POOL, NETWORK_PREPROD, MICROS + 60_000_000).expect("a list");
    for reader in [&mut ended, &mut mid] {
        let gaps = reader.gaps;
        reader.read_to_end(&list, ONE, 4);
        assert_eq!(reader.gaps, gaps + 1);
        assert_eq!(reader.copy, held(&list));
    }

    // A clean one: no gap for a reader at the end, and what came after.
    let snapshot = saved(&mut list);
    let mut list =
        List::restore(snapshot, true, POOL, NETWORK_PREPROD, MICROS + 120_000_000).expect("a list");
    keep(&mut list, 101);
    let gaps = ended.gaps;
    ended.read_to_end(&list, ONE, 4);
    assert_eq!(ended.gaps, gaps);
    assert_eq!(ended.copy, held(&list));
}

/// A list started again because its file won't read (`List::lost`, as
/// mod.rs's `load_list` starts one), soon after a crash: an unclean restore
/// 10 minutes on, whose numbers run some 71 minutes of microseconds ahead
/// of the clock, a wallet that reads it to the end and goes away, the file
/// unreadable a minute later, other wallets' certificates, then a clean
/// restart two hours on, the clock past the wallet's cursor. Its cursor is
/// a gap throughout, so it drops its copy of a list that's gone and reads
/// the one there is: whether the file's first bytes give the restored life's
/// `next` (it saved), only the crash's (it never did), or nothing.
#[test]
fn a_list_lost_after_a_crash_numbers_above_every_cursor_through_a_clean_restart() {
    const MINUTE: u64 = 60_000_000;
    for file in ["saved", "unsaved", "none"] {
        let mut list = List::new(MICROS);
        for seedelf in 0..3 {
            keep(&mut list, seedelf);
        }
        let before = list.snapshot().encode();
        let snapshot = Snapshot::decode(&before).unwrap();
        let mut list = List::restore(snapshot, false, POOL, NETWORK_PREPROD, MICROS + 10 * MINUTE)
            .expect("a list");
        let own = keep(&mut list, 7);
        let mut wallet = Reader::default();
        wallet.read_to_end(&list, 64 * 1024, 2);
        assert!(wallet.copy.contains_key(&own));
        let cursor = wallet.cursor.unwrap();
        // The file the start finds, its first entry's kind one no list has.
        let mut bytes = match file {
            "saved" => list.snapshot().encode(),
            _ => before.clone(),
        };
        bytes[21 + 8] = 9;
        assert!(Snapshot::decode(&bytes).is_none());
        let found = (file != "none").then_some(&bytes[..]);
        let mut list = List::lost(found, MICROS + 11 * MINUTE);
        for seedelf in 10..13 {
            keep(&mut list, seedelf);
        }
        assert_eq!(list.page(Some(cursor), 64 * 1024).flags, GAP, "{file}");
        let snapshot = saved(&mut list);
        let list = List::restore(snapshot, true, POOL, NETWORK_PREPROD, MICROS + 120 * MINUTE)
            .expect("a list");
        // The wallet comes back: a gap, and the list as it is.
        wallet.read_to_end(&list, 64 * 1024, 2);
        assert_eq!(wallet.gaps, 1, "{file}");
        assert_eq!(wallet.copy, held(&list), "{file}");
        assert!(!wallet.copy.contains_key(&own), "{file}");
    }
}

/// A Seedelf held where it is keeps its withdrawn digests against the cap,
/// and nothing frees them but its moving: compaction and the chain check
/// (it's present) don't. Each is 8 bytes (round 3's R-B), so a Seedelf's
/// most, 128, is 1 KiB, and its record (name and register) once: about a
/// quarter of what 32-byte digests made it, so filling a list for good takes
/// four times the Seedelfs. Its name takes 15 a week beside its record
/// (55h's relay F1), so 128 take nine.
#[test]
fn a_seedelfs_withdrawn_digests_take_8_bytes_each_and_its_record_once() {
    let seedelfs = 3u32;
    let mut list = List::new(MICROS);
    // Each Seedelf's owner posts and withdraws, a fresh m_S each time,
    // until the relay takes no more for it there: 15 a week, its record the
    // name's 16th, each week's removals gone by the next.
    let mut day = DAY;
    for value in 0..MOST_WITHDRAWN as u32 {
        if value > 0 && value % (MOST_FOR_A_NAME as u32 - 1) == 0 {
            day += REMOVALS_KEPT_DAYS + 1;
            list.compact(day);
        }
        for seedelf in 0..seedelfs {
            let bytes = shaped(seedelf, value);
            let digest = listing_digest(POOL, &bytes);
            assert_eq!(
                list.insert(digest, key_of(&bytes), &bytes, CAP),
                Ok(Listed::New)
            );
            assert!(list.withdraw(&digest, day));
        }
    }
    assert_eq!(list.certificates(), 0);
    assert_eq!(list.withdrawals(), seedelfs as usize * MOST_WITHDRAWN);
    // A week and a day: the removals go, the digests stay.
    list.compact(day + REMOVALS_KEPT_DAYS + 1);
    // 8 bytes a digest (`list::WITHDRAWN_LEN`), and `shaped`'s 4-byte name:
    // a record of 1 + 4 + 96.
    let each = MOST_WITHDRAWN * 8 + 1 + 4 + 96;
    assert_eq!(list.bytes(), seedelfs as usize * each);
    // The chain check finds each where it is: nothing goes, nor in a year.
    let held = list.bytes();
    for seedelf in 0..seedelfs {
        let bytes = shaped(seedelf, 0);
        let shape = check_shape(&bytes, NETWORK_PREPROD, &POLICY).unwrap();
        let key = seedelf_key(shape.name(), shape.register());
        for view in 1..=10 {
            list.judge(POOL, &key, true, DAY + 400, view);
        }
    }
    list.compact(DAY + 400);
    assert_eq!(list.bytes(), held);
    // A cap of what they hold and a certificate less a byte: another
    // Seedelf's certificate is refused while they stay.
    let other = shaped(999, 0);
    let cap = held + other.len() - 1;
    assert_eq!(
        list.insert(listing_digest(POOL, &other), key_of(&other), &other, cap),
        Err(Unlisted::Full)
    );
    // They're refused again, and survive a snapshot as 8 bytes each.
    let back = List::restore(saved(&mut list), true, POOL, NETWORK_PREPROD, MICROS).unwrap();
    assert_eq!(back.bytes(), held);
    let mut back = back;
    for seedelf in 0..seedelfs {
        let bytes = shaped(seedelf, 0);
        let digest = listing_digest(POOL, &bytes);
        assert_eq!(
            back.insert(digest, key_of(&bytes), &bytes, CAP),
            Err(Unlisted::Withdrawn)
        );
    }
}

/// A version 1 list file, as the build before 55h's fixes wrote it, part by
/// part: `shaped(3, 0)` listed, `shaped(1, 0)` withdrawn on `DAY`,
/// `shaped(2, 0)` dropped by the chain check on the day after (which kept
/// no digest then), the re-check after a key of 7s, and Koios's next day
/// with 9 asks. Its SHA-256 is that of the bytes that build's
/// `Snapshot::encode` wrote for that list.
fn version_1_file() -> Vec<u8> {
    let number = |n: u64| (0x0006_6517_2898_8000u64 + n).to_be_bytes();
    let removal = |n: u64, seedelf: u32, day: u32| {
        [
            &number(n)[..],
            &[2, 0, 36],
            &listing_digest(POOL, &shaped(seedelf, 0)),
            &day.to_be_bytes(),
        ]
        .concat()
    };
    let file = [
        // Version 1, next, forgotten, 3 entries.
        &[1][..],
        &number(5),
        &(u64::from_be_bytes(number(0)) - 1).to_be_bytes(),
        &3u32.to_be_bytes(),
        // The certificate, kind 1, 276 bytes.
        &number(2),
        &[1, 1, 20],
        &shaped(3, 0),
        &removal(3, 1, DAY),
        &removal(4, 2, DAY + 1),
        // One withdrawn Seedelf: its 4-byte name, its register, one digest.
        &1u32.to_be_bytes(),
        &[4, 0, 0, 0, 1],
        &[0x11; 96],
        &[1],
        &listing_digest(POOL, &shaped(1, 0))[..8],
        // The re-check began at 1,800,000,000 and is after the 7s' key.
        &1_800_000_000i64.to_be_bytes(),
        &[2],
        &[7; 32],
        // Koios's day and its asks.
        &i64::from(DAY + 1).to_be_bytes(),
        &9u32.to_be_bytes(),
    ]
    .concat();
    use sha2::{Digest, Sha256};
    let sum: String = Sha256::digest(&file)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(
        sum,
        "eec0d27d00a0aec9d20eab934755245d6eb0160025a56d8fac7fa24202714406"
    );
    file
}

/// A version 1 file is read, never set aside (55h's fixes): the relay ran
/// on one, and setting it aside forgets its withdrawals. Its certificate is
/// listed, its withdrawn digest refused, its re-check's place and Koios's
/// day kept, its removals there, counting for no name, and its withdrawn
/// record counting for its own, a record holding its name in version 1
/// too; a save writes it as version 2, which reads back the same. Read from the state directory by
/// the relay, it's restored in place, nothing moved aside, and a restart
/// that changed nothing reads it again.
#[test]
fn a_version_1_file_is_read_and_its_withdrawals_kept() {
    use seedelf_data_api::messaging::list::{KoiosDay, Recheck, RoundAt};
    let file = version_1_file();
    for clean in [true, false] {
        let snapshot = Snapshot::decode(&file).expect("a version 1 snapshot");
        let mut list = List::restore(snapshot, clean, POOL, NETWORK_PREPROD, MICROS).unwrap();
        assert_eq!(
            (list.certificates(), list.len(), list.withdrawals()),
            (1, 3, 1)
        );
        assert_eq!(
            held(&list).into_values().collect::<Vec<_>>(),
            vec![shaped(3, 0)]
        );
        assert_eq!(
            list.recheck(),
            Recheck {
                began: 1_800_000_000,
                at: RoundAt::After([7; 32])
            }
        );
        assert_eq!(
            list.koios_day(),
            KoiosDay {
                day: i64::from(DAY + 1),
                asked: 9,
                rechecked: 0
            }
        );
        // Seedelf 1 its record, 2 nothing (its removal names none), 3 its
        // certificate.
        for (seedelf, named) in [(1u32, 1), (2, 0), (3, 1)] {
            assert_eq!(list.named(&seedelf.to_be_bytes()), named, "{seedelf}");
        }
        let withdrawn = shaped(1, 0);
        assert_eq!(
            list.insert(
                listing_digest(POOL, &withdrawn),
                key_of(&withdrawn),
                &withdrawn,
                CAP
            ),
            Err(Unlisted::Withdrawn)
        );
        // Saved again, as version 2: the same list.
        let again = list.snapshot().encode();
        assert_eq!(again[0], 2);
        let back = List::restore(
            Snapshot::decode(&again).unwrap(),
            true,
            POOL,
            NETWORK_PREPROD,
            MICROS,
        )
        .unwrap();
        assert_eq!(held(&back), held(&list));
        assert_eq!((back.len(), back.withdrawals()), (3, 1));
        assert_eq!(back.koios_day(), list.koios_day());
        // Its removals go in their week, as ever.
        let mut back = back;
        assert_eq!(back.compact(DAY + 1 + REMOVALS_KEPT_DAYS + 1), 2);
    }
    // From the state directory: restored in place, nothing moved aside.
    let dir = std::env::temp_dir().join(format!("seedelf-relay-list-v1-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("messaging-preprod.list"), &file).unwrap();
    std::fs::write(dir.join("messaging-preprod.list.clean"), b"").unwrap();
    for _ in 0..2 {
        let relay = seedelf_data_api::messaging::Relay::new(Some(&dir));
        let health = relay.health();
        assert_eq!(
            (
                &health["preprod"]["certificates"],
                &health["preprod"]["withdrawn"]
            ),
            (&1.into(), &1.into())
        );
        relay.save(true);
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        assert!(
            !names.iter().any(|name| name.contains("unreadable")),
            "{names:?}"
        );
        // Nothing changed, so nothing was written over it.
        assert_eq!(
            std::fs::read(dir.join("messaging-preprod.list")).unwrap(),
            file
        );
    }
    std::fs::remove_dir_all(&dir).unwrap();
}
