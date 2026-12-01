//! One network's list of certificates (docs/protocol.md §21.7; web wallet
//! chunk 55's 55c), beside its pool of envelopes: the certificates posted
//! to it, in the order it took them, and a removal for each it no longer
//! holds. Every wallet reads it whole, never by name, so no read tells the
//! relay whom a wallet will write to.
//!
//! **Never an eviction.** A certificate is never pushed out, by age or by a
//! fuller list: a full list refuses the next one instead (`Unlisted::Full`).
//! One leaves the list only for a removal entry (kind 2, its listing
//! digest): withdrawn by its own messaging key (`withdraw`, §21.7's
//! withdrawals), or no longer good on the relay's view of the chain
//! (`judge`: mainnet's sweep, preprod's slow re-check).
//!
//! **Removals stay a whole week** (`compact`): one goes once 7 whole days
//! have passed since the day it was made, so between 7 and 8 days after it
//! came. A reader who read the list in that time has read each one; one
//! away longer reads the list again (a gap). Each removal keeps the day it
//! was made, Unix days, for this and nothing else, and the name of the
//! Seedelf its certificate named, for the bound below.
//!
//! **At most [`MOST_FOR_A_NAME`] entries name one Seedelf name** (55h's
//! relay F1), whatever their registers: its certificates listed, its
//! removals still in the list, a withdrawal's and the chain check's alike,
//! and each register it has withdrawn digests at, once. At that many, a new
//! certificate for the name is refused (`Unlisted::TooOften`) until its
//! oldest removal goes or a record is forgotten. Removals count against the
//! cap as every reader downloads them, and so do records; a move (one spend
//! can move many Seedelf tokens) starts a register's count fresh but not
//! its name's, and leaves a record behind that counts, so a loop of listing
//! and withdrawing fills the list only with thousands of real Seedelfs.
//!
//! **A withdrawal lasts** (§21.7, check 3′): each withdrawn digest is kept,
//! as its first [`WITHDRAWN_LEN`] bytes, with the Seedelf and register its
//! certificate named, so those bytes are never listed again while that
//! register stands. So is the digest of each certificate the chain check
//! drops (55h's relay F2): every reader had its bytes, and the Seedelf may
//! be at its register still (a view that passed) or again, its wallet's
//! fresh certificate withdrawn since. At most [`MOST_WITHDRAWN`] for one
//! Seedelf at one register: a certificate is listed for it there only while
//! its withdrawn and its listed together are fewer (`Unlisted::TooOften`),
//! until it moves. They go once the relay's view of the
//! chain has found the Seedelf elsewhere [`ABSENT_TO_FORGET`] times in a
//! row, each on a view that's changed since the last (a new tip, a new
//! answer), so one passing view forgets nothing however often it's read.
//! Bytes a list never saved (a listing a crash lost before the minute's
//! save) leave no digest, and neither do those of a list both of whose
//! files won't read: those can be listed again. A list file that won't read
//! by itself (`List::lost`) forgets none: its withdrawn digests stand from
//! their own file (`List::adopt`, 56f).
//!
//! **Cursors** are the pool's (pool.rs): each entry gets the next number,
//! starting from the Unix time in microseconds when the list was loaded, so
//! a number says nothing of when its entry came; a page's cursor is its last
//! entry's while another page follows, and the last number given out once
//! none does. A cursor below `forgotten` may have missed entries (lost to a
//! crash between saves, or removals compacted), and one above the last
//! number given isn't the list's: either is a gap, and since its reader
//! drops its copy and reads the list again (§21.7), the page then starts
//! from the oldest entry. So a compaction and a restore after a crash
//! number every entry again (`renumber`), in order, from above a new
//! `forgotten` that's above every number given out: each cursor from before
//! is a gap once, and the read that follows it gets cursors above
//! `forgotten`, so it reads on to the end. (Kept numbers below `forgotten`
//! made every page of that read a gap again, its reader stuck on the
//! first: 55c's review, H1.)
//!
//! **No times but a removal's day,** and no address: a certificate's entry
//! is its bytes and its number.
//!
//! **Keyed by hashes:** what the list knows a certificate by, its Seedelf
//! (N and its register) and its listing (those and m_S), is SHA-256 of
//! those bytes, which stands for them as the pool's stamp digest stands for
//! an envelope's.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

use axum::body::Bytes;
use sha2::{Digest, Sha256};

use super::certificate::{self, Shape};
use super::pool::{GAP, MORE};

/// A page holds whole entries up to this many bytes, their kinds and
/// lengths aside, as the pool's 256 KiB counts envelopes alone [choice].
pub const PAGE_BYTES: usize = 64 * 1024;

/// A page's bytes before its entries: version, flags, cursor, price and
/// count.
pub const PAGE_HEADER: usize = 1 + 1 + 8 + 1 + 2;

/// And before each entry: its kind and its length.
pub const FRAME_LEN: usize = 1 + 2;

/// The page's format version.
pub const PAGE_VERSION: u8 = 1;

/// An entry's kind: a certificate, 273 to 304 bytes.
pub const CERTIFICATE: u8 = 0x01;

/// An entry's kind: a removal, the 32-byte listing digest of a certificate
/// the list no longer holds.
pub const REMOVAL: u8 = 0x02;

/// A listing digest's bytes.
pub const DIGEST_LEN: usize = 32;

/// A datum register's bytes, `g_S ‖ u_S`.
const REGISTER_LEN: usize = 96;

/// A withdrawn digest as the list keeps and counts it: the listing digest's
/// first 8 bytes (round 3's R-B), 8 of the cap's bytes where the whole was
/// 32, so a Seedelf's [`MOST_WITHDRAWN`] take 1 KiB, not 4. Enough for
/// check 3′: the same bytes posted again have the same digest, all 32 bytes
/// of it, so they're refused as ever; and a digest is looked for only among
/// its own Seedelf's at its register (`Withdrawn`), where only a holder of
/// that register's x lists a certificate (its proof, and the chain check)
/// and only that certificate's x_m withdraws one, so nobody else adds a
/// digest there. A fresh certificate of the owner's whose digest starts
/// with one of those 128 (about 2^-57 a post) is refused as withdrawn, and
/// the wallet's next, with a new aux (`remake`, messaging.ts), is listed;
/// nobody else's certificate is ever refused by it. The withdrawal's own
/// bytes still name the whole digest.
pub const WITHDRAWN_LEN: usize = 8;

/// A withdrawn digest, as [`WITHDRAWN_LEN`] keeps it.
type Short = [u8; WITHDRAWN_LEN];

fn short(digest: &[u8; DIGEST_LEN]) -> Short {
    digest[..WITHDRAWN_LEN].try_into().expect("8 bytes")
}

/// What a withdrawn Seedelf's own record costs the cap, its digests aside:
/// its name, with its length, and its register, as the snapshot holds them.
fn record_len(name: &[u8]) -> usize {
    1 + name.len() + REGISTER_LEN
}

/// At most this many certificates name one Seedelf at one register, each
/// with its own m_S (§21.7's check 6): two good ones already mean two
/// holders of x, and a writer takes neither (§21.5).
pub const MOST_FOR_A_SEEDELF: usize = 2;

/// A removal stays at least this many whole days [choice]: it goes once
/// more than this many Unix days separate today from its own, so between 7
/// and 8 days after it came, never fewer. A wallet that reads the list
/// within them reads it, and one away longer reads the list again.
pub const REMOVALS_KEPT_DAYS: u32 = 7;

/// At most this many withdrawn digests for one Seedelf at one register
/// [choice]: a certificate is listed for it there only while its withdrawn
/// and its listed together are fewer, so two listed at 127 withdrawn never
/// make 129; past them, none is listed for it there until it moves. A
/// wallet withdraws at a switch off, so 128 are 128 turns off; with at most
/// [`MOST_FOR_A_NAME`] for its name at once, its record among them, they
/// take 9 weeks.
pub const MOST_WITHDRAWN: usize = 128;

/// The most digests a record's files hold, its count being one byte:
/// [`MOST_WITHDRAWN`] holds a record under it but for what a withdrawn file
/// brings back at a start (`List::adopt`), which may pass it, and never
/// this.
const MOST_ENCODED: usize = u8::MAX as usize;

/// At most this many entries name one Seedelf name, whatever their
/// registers [choice] (55h's relay F1): its certificates listed, its
/// removals still in the list, and the registers it has a withdrawn record
/// at, each once whatever its digests. A certificate is listed for the name
/// only while they're fewer, so at 15 one more is listed and a second
/// isn't; each it lists can go for a removal, which stays its week, and a
/// record at its register if it has none there, so a name's records never
/// pass this many, however it moves. A wallet withdraws at a switch off, so
/// a Seedelf that stays where it is takes 15 turns off in a week, its
/// register's record the 16th.
pub const MOST_FOR_A_NAME: usize = 16;

/// A Seedelf found elsewhere this many checks in a row, each on a view of
/// the chain that's changed since the last, has its withdrawn digests
/// forgotten [choice]: one view that passes (a rollback, a source that's
/// behind) forgets nothing, however often it's read.
pub const ABSENT_TO_FORGET: u8 = 3;

/// The snapshot's format version: 2 since 55h's fixes, a removal's entry
/// naming its Seedelf ([`MOST_FOR_A_NAME`]'s count, across a restore) and
/// Koios's day the re-check's own asks (`KoiosDay::rechecked`).
const SNAPSHOT_VERSION: u8 = 2;

/// The version before, which a relay ran on (1.10.0's preprod): still read,
/// never set aside, since setting one aside forgets its withdrawals. Its
/// removals name no Seedelf, so they count for no name, and go within the
/// week; its re-check's asks are taken as none.
const SNAPSHOT_V1: u8 = 1;

/// The withdrawn file's format version (56f): `version (1) = 1 ‖ count (4)
/// ‖ count × record`, each record as the snapshot holds it (`name length
/// (1) ‖ name ‖ register (96) ‖ digests (1) ‖ digests × 8`). The relay's
/// own, beside the list's file: a withdrawal writes it before its answer,
/// and the list catches up at the minute's save.
const WITHDRAWN_FILE_VERSION: u8 = 1;

/// More numbers than a list gives out between two saves, many times over:
/// mainnet's cap holds about 2^21 entries at most, and a save comes every
/// minute. After a crash the numbering goes on this far above the last
/// save's `next`, so it stays above every cursor given out since, whatever
/// the clock says (as pool.rs's).
const UNSAVED: u64 = 1 << 32;

/// How far above the clock a list numbers, at least, when its file couldn't
/// be read, so its last `next` is unknown or not to be trusted
/// (`List::lost`): 1,024 unclean restores' [`UNSAVED`], about 51 days of
/// microseconds. Past an earlier such start's own lead, a list's numbering
/// runs ahead of the clock only by the [`UNSAVED`] each unclean restore
/// adds, and the clock gains a second a second on it, so only a crash loop
/// of more than 1,024 restores, each saved, in less than that leaves a
/// cursor above it.
const LOST_LEAD: u64 = UNSAVED << 10;

/// What an entry holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    Certificate(Bytes),
    Removal([u8; DIGEST_LEN]),
}

impl Item {
    pub fn kind(&self) -> u8 {
        match self {
            Item::Certificate(_) => CERTIFICATE,
            Item::Removal(_) => REMOVAL,
        }
    }

    pub fn bytes(&self) -> &[u8] {
        match self {
            Item::Certificate(bytes) => bytes,
            Item::Removal(digest) => digest,
        }
    }
}

struct Entry {
    number: u64,
    item: Item,
    /// A removal's day and name; none for a certificate, which keeps
    /// neither, so its entry is no longer for them.
    removed: Option<Box<Removed>>,
}

/// What a removal keeps beside its digest.
struct Removed {
    /// Its day, Unix days: when it goes (`compact`).
    day: u32,
    /// Its Seedelf's name, shared with `List::named`'s key, for its count
    /// to drop when it goes. None for a removal a version 1 file held,
    /// which counts for none.
    name: Option<Arc<[u8]>>,
}

impl Entry {
    /// A removal's day, or 0 for a certificate.
    fn day(&self) -> u32 {
        self.removed.as_ref().map_or(0, |removed| removed.day)
    }
}

/// What the list knows a certificate by (see the module).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key {
    /// Its Seedelf: `len(N) ‖ N ‖ g_S ‖ u_S`.
    pub seedelf: [u8; 32],
    /// Its listing: the same, and m_S.
    pub listing: [u8; 32],
}

impl Key {
    pub fn of(shape: &Shape) -> Self {
        Key {
            seedelf: Sha256::digest(shape.seedelf()).into(),
            listing: Sha256::digest(shape.listing()).into(),
        }
    }
}

/// `Key::seedelf` for the Seedelf `name` at `register`, `g_S ‖ u_S`.
pub fn seedelf_key(name: &[u8], register: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update([name.len() as u8])
        .chain_update(name)
        .chain_update(register)
        .finalize()
        .into()
}

/// The listings held for one Seedelf at its register, with their entries'
/// numbers: one or two, inline, so a Seedelf costs the list no allocation
/// of its own.
#[derive(Debug, Clone, Copy, Default)]
struct Listings([Option<([u8; 32], u64)>; MOST_FOR_A_SEEDELF]);

impl Listings {
    fn count(&self) -> usize {
        self.0.iter().flatten().count()
    }

    fn holds(&self, listing: &[u8; 32]) -> bool {
        self.0.iter().flatten().any(|(held, _)| held == listing)
    }

    /// Adds one, where `count` is below two.
    fn add(&mut self, listing: [u8; 32], number: u64) {
        if let Some(free) = self.0.iter_mut().find(|held| held.is_none()) {
            *free = Some((listing, number));
        }
    }

    /// Takes one off: whether any is left.
    fn remove(&mut self, listing: &[u8; 32]) -> bool {
        for held in &mut self.0 {
            if held.is_some_and(|(l, _)| l == *listing) {
                *held = None;
            }
        }
        self.count() > 0
    }

    fn numbers(&self) -> impl Iterator<Item = u64> + '_ {
        self.0.iter().flatten().map(|(_, number)| *number)
    }
}

/// A Seedelf at a register some of whose certificates were withdrawn: its
/// record is [`record_len`] bytes of the cap, and each digest
/// [`WITHDRAWN_LEN`] more.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Withdrawn {
    name: Vec<u8>,
    register: [u8; REGISTER_LEN],
    /// Each one once.
    digests: Vec<Short>,
    /// Checks in a row that found the Seedelf elsewhere: in memory alone.
    absent: u8,
    /// The view of the chain the last of them was counted on (`judge`'s
    /// `view`), 0 for none: the same view again counts nothing.
    counted: u64,
}

/// Where preprod's slow re-check stands (`Relay::recheck_step`), saved with
/// the list, so a restart neither starts a round again before its day nor
/// loses its place in one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Recheck {
    /// When the round began, Unix seconds: 0 for none yet.
    pub began: i64,
    pub at: RoundAt,
}

/// The relay's day of asks to Koios as the list saves it (`view::Koios`'s
/// budget): its Unix day, how many asks went that day, and how many of them
/// were the re-check's. No address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct KoiosDay {
    pub day: i64,
    pub asked: u32,
    pub rechecked: u32,
}

/// A round's place: it walks the Seedelfs the list knows by key, smallest
/// first (`List::seedelf_after`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum RoundAt {
    /// Over, or none yet: the next begins a day after this one began.
    #[default]
    Done,
    /// Begun, none asked about yet.
    Start,
    /// Asked about every Seedelf up to this key.
    After([u8; 32]),
}

/// What a post did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listed {
    New,
    /// A certificate for the same Seedelf, register and m_S was held.
    Already,
}

/// Why a certificate isn't listed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unlisted {
    /// Its Seedelf, at its register, has two certificates already.
    Two,
    /// The list holds its most.
    Full,
    /// A withdrawal took these bytes down, or the chain check did (§21.7's
    /// check 3′).
    Withdrawn,
    /// Its Seedelf, at its register, has [`MOST_WITHDRAWN`] withdrawn, or
    /// its name [`MOST_FOR_A_NAME`] entries and records (check 3″).
    TooOften,
}

/// What follows a cursor.
#[derive(Debug, PartialEq, Eq)]
pub struct Page {
    pub flags: u8,
    /// The cursor to ask from next.
    pub cursor: u64,
    pub entries: Vec<Item>,
}

pub struct List {
    entries: VecDeque<Entry>,
    /// The listings held for each Seedelf at its register: at most two.
    seedelfs: HashMap<[u8; 32], Listings>,
    /// Each certificate held, by its listing digest: its number, so a
    /// removal finds it.
    by_digest: HashMap<[u8; DIGEST_LEN], u64>,
    /// Each Seedelf at a register whose certificates were withdrawn, or
    /// dropped by the chain check, by its key, with their digests: check
    /// 3′'s.
    withdrawn: HashMap<[u8; 32], Withdrawn>,
    /// How many entries name each Seedelf name, certificates and removals,
    /// and its withdrawn records (`MOST_FOR_A_NAME`): one shared copy of the
    /// name, which its removals hold too. In memory alone; a restore counts
    /// them again.
    named: HashMap<Arc<[u8]>, usize>,
    /// How many withdrawn digests they hold.
    withdrawals: usize,
    /// Each listed Seedelf the mainnet sweep last found away from its
    /// register, with the view it was found on and that view's tip slot:
    /// its certificates go only once a view at a newer tip finds it away
    /// too (`sweep`). In memory alone.
    doubted: HashMap<[u8; 32], (u64, i64)>,
    /// The slot of the newest tip the relay's view of the chain has read,
    /// for a sweep or a post's chain check (`saw`): a sweep's view behind it
    /// counts nothing. In memory alone.
    swept: i64,
    /// The withdrawn records forgotten (`judged`) that no write of the
    /// list's own file holds yet: the withdrawn file keeps them until one
    /// does (`list_saved`), since until then the list's file on disk may
    /// still list a certificate one of them withdrew (56f's review). In
    /// memory alone.
    forgotten_records: Vec<SavedWithdrawn>,
    /// The withdrawals taken that no save holds yet, each with the
    /// certificate it took (round 3's R-C): a save that holds them settles
    /// them (`saved`), one that fails puts each back (`not_saved`), and until
    /// then a post of one is answered as its own will be. In memory alone.
    unsaved: HashMap<[u8; DIGEST_LEN], Bytes>,
    /// Its entries' bytes, and each withdrawn Seedelf's record and digests:
    /// what the cap counts.
    bytes: usize,
    next: u64,
    forgotten: u64,
    /// Preprod's re-check's place, saved with the list.
    recheck: Recheck,
    /// The relay's day of asks to Koios, saved with the list (round 3's
    /// R-E): its Unix day and how many went, so a restart within it doesn't
    /// give the day again. Preprod's; 0 for none.
    koios: KoiosDay,
    /// Changed since the last snapshot.
    pub changed: bool,
    /// How many times `take_out` has rebuilt the entries: a test's.
    #[cfg(test)]
    passes: usize,
}

impl List {
    /// An empty list, numbering from `now_micros`. Every cursor given out
    /// before is below it, so each one's reader is told of a gap.
    pub fn new(now_micros: u64) -> Self {
        let next = now_micros.max(1);
        List {
            entries: VecDeque::new(),
            seedelfs: HashMap::new(),
            by_digest: HashMap::new(),
            withdrawn: HashMap::new(),
            named: HashMap::new(),
            withdrawals: 0,
            doubted: HashMap::new(),
            swept: i64::MIN,
            forgotten_records: Vec::new(),
            unsaved: HashMap::new(),
            bytes: 0,
            next,
            forgotten: next - 1,
            recheck: Recheck::default(),
            koios: KoiosDay::default(),
            changed: false,
            #[cfg(test)]
            passes: 0,
        }
    }

    /// An empty list started because its file wouldn't read (round 3's
    /// R-D), numbered above every cursor an earlier life may have given out:
    /// [`UNSAVED`] above the `next` the file's first bytes still give (a
    /// file cut short, or one whose entries don't read), as an unclean
    /// restore numbers, and [`LOST_LEAD`] above the clock in any case, since
    /// those bytes may be as broken as the rest, and a life since the save
    /// may have numbered past them. A `next` at 2^62 or more, which no
    /// list reaches (some 146,000 years of microseconds), is taken for
    /// garbage, so the numbering never runs out. Every cursor from before
    /// is a gap, and stays one after a restart, clean or not.
    pub fn lost(saved: Option<&[u8]>, now_micros: u64) -> Self {
        let next = saved
            .filter(|bytes| matches!(bytes.first(), Some(&(SNAPSHOT_V1 | SNAPSHOT_VERSION))))
            .and_then(|bytes| bytes.get(1..9))
            .map(|next| u64::from_be_bytes(next.try_into().expect("8 bytes")))
            .filter(|next| *next < 1 << 62);
        let start = next
            .map_or(0, |next| next + UNSAVED)
            .max(now_micros.saturating_add(LOST_LEAD));
        let mut list = List::new(start);
        list.changed = true;
        list
    }

    /// Whether a withdrawal took down the certificate of the Seedelf
    /// `seedelf` (`Key::seedelf`) with this listing digest: its bytes are
    /// never listed again (§21.7's check 3′). Only that Seedelf's withdrawn
    /// digests are looked at ([`WITHDRAWN_LEN`]).
    pub fn withdrawn(&self, seedelf: &[u8; 32], digest: &[u8; DIGEST_LEN]) -> bool {
        self.withdrawn
            .get(seedelf)
            .is_some_and(|withdrawn| withdrawn.digests.contains(&short(digest)))
    }

    /// The certificate a withdrawal of this digest took that no save holds
    /// yet (`unsaved`).
    pub fn pending(&self, digest: &[u8; DIGEST_LEN]) -> Option<Bytes> {
        self.unsaved.get(digest).cloned()
    }

    /// Whether a withdrawal of this certificate, of the Seedelf `seedelf`,
    /// stands and a save holds it: what a withdrawal's 200 says.
    pub fn withdrawal_saved(&self, seedelf: &[u8; 32], digest: &[u8; DIGEST_LEN]) -> bool {
        self.withdrawn(seedelf, digest) && !self.unsaved.contains_key(digest)
    }

    /// Whether this Seedelf, at its register (`Key::seedelf`), has
    /// [`MOST_WITHDRAWN`] certificates withdrawn and listed together: no
    /// more is listed for it there until it moves, so every one listed can
    /// be withdrawn and its withdrawn never pass [`MOST_WITHDRAWN`].
    pub fn too_often(&self, seedelf: &[u8; 32]) -> bool {
        let withdrawn = self.withdrawn.get(seedelf).map_or(0, |w| w.digests.len());
        let listed = self.seedelfs.get(seedelf).map_or(0, Listings::count);
        withdrawn + listed >= MOST_WITHDRAWN
    }

    /// Whether the Seedelf name `name` has [`MOST_FOR_A_NAME`] entries in
    /// the list, certificates and removals, and withdrawn records, whatever
    /// their registers: no more is listed for it until its oldest removal
    /// goes or a record is forgotten (55h's relay F1).
    pub fn name_too_often(&self, name: &[u8]) -> bool {
        self.named(name) >= MOST_FOR_A_NAME
    }

    /// How many entries and withdrawn records name the Seedelf name
    /// `name`.
    pub fn named(&self, name: &[u8]) -> usize {
        self.named.get(name).copied().unwrap_or(0)
    }

    /// One more entry names `name`: its shared copy, for a removal to hold.
    fn name_one_more(&mut self, name: &[u8]) -> Arc<[u8]> {
        if let Some(count) = self.named.get_mut(name) {
            *count += 1;
            let (held, _) = self.named.get_key_value(name).expect("just found");
            return held.clone();
        }
        let held: Arc<[u8]> = Arc::from(name);
        self.named.insert(held.clone(), 1);
        held
    }

    /// The withdrawn digests it keeps.
    pub fn withdrawals(&self) -> usize {
        self.withdrawals
    }

    /// The certificates it holds.
    pub fn certificates(&self) -> usize {
        self.by_digest.len()
    }

    /// Its entries: certificates and removals.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Its entries' bytes, certificates' and removals', framing aside, and
    /// each withdrawn Seedelf's record and [`WITHDRAWN_LEN`] a digest: what
    /// the cap counts.
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// Whether a certificate for this Seedelf, register and m_S is held.
    pub fn already(&self, key: &Key) -> bool {
        self.seedelfs
            .get(&key.seedelf)
            .is_some_and(|held| held.holds(&key.listing))
    }

    /// Whether a new certificate of `size` bytes for `key` fits: fewer than
    /// two held for its Seedelf at its register, then `size` more bytes
    /// under `cap`.
    pub fn room(&self, key: &Key, size: usize, cap: usize) -> Result<(), Unlisted> {
        let held = self.seedelfs.get(&key.seedelf).map_or(0, Listings::count);
        if held >= MOST_FOR_A_SEEDELF {
            return Err(Unlisted::Two);
        }
        if self.bytes + size > cap {
            return Err(Unlisted::Full);
        }
        Ok(())
    }

    /// Lists a certificate whose checks have passed, unless one for the
    /// same key is held, its bytes were withdrawn, its Seedelf was withdrawn
    /// too often at its register or its name has its most entries, or it
    /// has no room. Never pushes one out.
    ///
    /// What's kept is a copy with an allocation of its own, as the pool's
    /// is (`Held::insert`), never a view of the request's buffer.
    pub fn insert(
        &mut self,
        digest: [u8; DIGEST_LEN],
        key: Key,
        bytes: &[u8],
        cap: usize,
    ) -> Result<Listed, Unlisted> {
        if self.already(&key) {
            return Ok(Listed::Already);
        }
        if self.withdrawn(&key.seedelf, &digest) {
            return Err(Unlisted::Withdrawn);
        }
        let name = listed_shape(bytes).name();
        if self.too_often(&key.seedelf) || self.name_too_often(name) {
            return Err(Unlisted::TooOften);
        }
        self.room(&key, bytes.len(), cap)?;
        let number = self.next;
        self.next += 1;
        self.index(number, digest, key, name, bytes.len());
        // Its chain check just found the Seedelf at its register.
        self.doubted.remove(&key.seedelf);
        self.entries.push_back(Entry {
            number,
            item: Item::Certificate(Bytes::copy_from_slice(bytes)),
            removed: None,
        });
        self.changed = true;
        Ok(Listed::New)
    }

    fn index(&mut self, number: u64, digest: [u8; DIGEST_LEN], key: Key, name: &[u8], size: usize) {
        self.seedelfs
            .entry(key.seedelf)
            .or_default()
            .add(key.listing, number);
        self.by_digest.insert(digest, number);
        self.name_one_more(name);
        self.bytes += size;
    }

    fn entry(&self, number: u64) -> Option<&Entry> {
        let at = self.entries.partition_point(|e| e.number < number);
        self.entries.get(at).filter(|e| e.number == number)
    }

    /// The certificate held for this Seedelf, register and m_S, if any: an
    /// `already` answer names it by its listing digest, since the poster's
    /// bytes may be another posting's (a fresh aux) and a withdrawal must
    /// name the bytes held.
    pub fn held(&self, key: &Key) -> Option<Bytes> {
        let listings = self.seedelfs.get(&key.seedelf)?;
        let (_, number) = listings
            .0
            .iter()
            .flatten()
            .find(|(listing, _)| *listing == key.listing)?;
        match &self.entry(*number)?.item {
            Item::Certificate(bytes) => Some(bytes.clone()),
            Item::Removal(_) => None,
        }
    }

    /// The certificate held under this listing digest, if any: what a
    /// withdrawal of it is checked against.
    pub fn certificate(&self, digest: &[u8; DIGEST_LEN]) -> Option<Bytes> {
        match self.entry(*self.by_digest.get(digest)?)? {
            Entry {
                item: Item::Certificate(bytes),
                ..
            } => Some(bytes.clone()),
            _ => None,
        }
    }

    /// A withdrawal (§21.7) on `today`, Unix days: takes the certificate
    /// with this listing digest off the list, for a removal entry naming it,
    /// at the next number, so its readers drop their copies and its Seedelf
    /// has room for another; and keeps the digest, [`WITHDRAWN_LEN`] bytes
    /// in the cap's count, with its Seedelf and register, so the same bytes
    /// are never listed again. It's unsaved until a save holds it
    /// (`unsaved`). Whether it was held.
    pub fn withdraw(&mut self, digest: &[u8; DIGEST_LEN], today: u32) -> bool {
        let Some(bytes) = self.certificate(digest) else {
            return false;
        };
        let number = self.by_digest[digest];
        self.retire(&listed_shape(&bytes), digest);
        self.take_out(vec![(number, *digest)], today);
        self.unsaved.insert(*digest, bytes);
        true
    }

    /// Keeps `digest`, a certificate of `shape`'s Seedelf that's leaving the
    /// list, withdrawn or dropped by the chain check, among that Seedelf's
    /// at its register: [`WITHDRAWN_LEN`] bytes in the cap's count, and its
    /// record's once, so those bytes are never listed again while that
    /// register stands (check 3′). The certificate was listed, so its
    /// Seedelf's withdrawn and listed together never pass [`MOST_WITHDRAWN`].
    /// A new record counts once for its name, as an entry does, until it's
    /// forgotten or put back (`MOST_FOR_A_NAME`).
    fn retire(&mut self, shape: &Shape<'_>, digest: &[u8; DIGEST_LEN]) {
        let seedelf = Key::of(shape).seedelf;
        if !self.withdrawn.contains_key(&seedelf) {
            self.bytes += record_len(shape.name());
            self.name_one_more(shape.name());
            self.withdrawn.insert(
                seedelf,
                Withdrawn {
                    name: shape.name().to_vec(),
                    register: shape.register().try_into().expect("96 bytes"),
                    digests: Vec::new(),
                    absent: 0,
                    counted: 0,
                },
            );
        }
        let withdrawn = self.withdrawn.get_mut(&seedelf).expect("just made");
        if !withdrawn.digests.contains(&short(digest)) {
            withdrawn.digests.push(short(digest));
            self.withdrawals += 1;
            self.bytes += WITHDRAWN_LEN;
        }
    }

    /// Every withdrawn record, as the withdrawn file holds them
    /// (`Withdrawals`): what a withdrawal writes before its answer (56f),
    /// the records forgotten since the list's own file was last written
    /// among them.
    pub fn withdrawals_file(&self) -> Vec<u8> {
        encode_withdrawals(&self.file_records())
    }

    /// The withdrawn file's records: the list's, and those forgotten that
    /// no write of its own file holds yet, a Seedelf's digests merged.
    fn file_records(&self) -> Vec<SavedWithdrawn> {
        let mut records = self.saved_withdrawn();
        if self.forgotten_records.is_empty() {
            return records;
        }
        let mut at: HashMap<[u8; 32], usize> = records
            .iter()
            .enumerate()
            .map(|(i, (name, register, _))| (seedelf_key(name, register), i))
            .collect();
        for (name, register, digests) in &self.forgotten_records {
            let key = seedelf_key(name, register);
            let i = *at.entry(key).or_insert_with(|| {
                records.push((name.clone(), *register, Vec::new()));
                records.len() - 1
            });
            for digest in digests {
                if !records[i].2.contains(digest) {
                    records[i].2.push(*digest);
                }
            }
        }
        records.sort();
        records
    }

    /// The list's own file now holds a snapshot that was taken with this
    /// many records forgotten (`Snapshot::forgets`): the withdrawn file
    /// needn't keep them any more.
    pub fn list_saved(&mut self, forgets: usize) {
        self.forgotten_records
            .drain(..forgets.min(self.forgotten_records.len()));
    }

    /// The newest tip's slot the relay's view of the chain has read, a
    /// post's chain check's included: a sweep's view behind it counts
    /// nothing.
    pub fn saw(&mut self, slot: i64) {
        self.swept = self.swept.max(slot);
    }

    fn saved_withdrawn(&self) -> Vec<SavedWithdrawn> {
        let mut withdrawn: Vec<SavedWithdrawn> = self
            .withdrawn
            .values()
            .map(|w| (w.name.clone(), w.register, w.digests.clone()))
            .collect();
        withdrawn.sort();
        withdrawn
    }

    /// Takes in what the withdrawn file held at start (56f): each of its
    /// digests is kept withdrawn, beside the list's own, and a certificate
    /// the list still holds under one of them goes for a removal entry on
    /// `today`, as its withdrawal took it, named under `pool`. A withdrawal
    /// writes that file before its answer, and the list's own only at the
    /// minute's save, so this is what keeps a withdrawal through a crash
    /// before that save, and through a list file that won't read. A record
    /// keeps at most [`MOST_ENCODED`] digests. How many certificates went.
    pub fn adopt(&mut self, pool: &str, saved: Withdrawals, today: u32) -> usize {
        let mut gone = Vec::new();
        for (name, register, digests) in saved.0 {
            let seedelf = seedelf_key(&name, &register);
            if !self.withdrawn.contains_key(&seedelf) {
                self.bytes += record_len(&name);
                self.name_one_more(&name);
                self.withdrawn.insert(
                    seedelf,
                    Withdrawn {
                        name,
                        register,
                        digests: Vec::new(),
                        absent: 0,
                        counted: 0,
                    },
                );
                self.changed = true;
            }
            let record = self.withdrawn.get_mut(&seedelf).expect("just made");
            for digest in digests {
                if record.digests.len() < MOST_ENCODED && !record.digests.contains(&digest) {
                    record.digests.push(digest);
                    self.withdrawals += 1;
                    self.bytes += WITHDRAWN_LEN;
                    self.changed = true;
                }
            }
            let Some(listings) = self.seedelfs.get(&seedelf) else {
                continue;
            };
            for number in listings.numbers() {
                let Some(Entry {
                    item: Item::Certificate(bytes),
                    ..
                }) = self.entry(number)
                else {
                    continue;
                };
                let digest = certificate::listing_digest(pool, bytes);
                if self.withdrawn[&seedelf].digests.contains(&short(&digest)) {
                    gone.push((number, digest));
                }
            }
        }
        let count = gone.len();
        if count > 0 {
            self.take_out(gone, today);
        }
        count
    }

    /// The withdrawals taken that no save holds yet.
    pub fn unsaved(&self) -> Vec<[u8; DIGEST_LEN]> {
        self.unsaved.keys().copied().collect()
    }

    /// The unsaved withdrawals a snapshot holds, now saved: they stand, and
    /// their posts are answered 200.
    pub fn saved(&mut self, digests: &[[u8; DIGEST_LEN]]) {
        for digest in digests {
            self.unsaved.remove(digest);
        }
    }

    /// The unsaved withdrawals a snapshot held whose save failed, each put
    /// back (`unwithdraw`) unless it can't be, under `pool`: then it stays
    /// unsaved, for the next save to settle. So a withdrawal stands only once
    /// a save holds it, whether or not its own post is still waiting.
    pub fn not_saved(&mut self, pool: &str, digests: &[[u8; DIGEST_LEN]]) {
        for digest in digests {
            let Some(certificate) = self.unsaved.get(digest).cloned() else {
                continue;
            };
            if self.unwithdraw(pool, &certificate) {
                self.unsaved.remove(digest);
            }
        }
    }

    /// Puts back a certificate a withdrawal took whose save then failed, so
    /// its answer is a 503 (§21.7's withdrawals): its digest no longer
    /// kept, and its bytes, `certificate` under `pool`, listed again at the
    /// next number, after the removal, so a reader who read the removal
    /// reads it again, and one who reads from the oldest holds it in the
    /// end. Whether it's back: not if its listing is held again (a fresh
    /// posting), or its Seedelf has two again, which only its owner's x can
    /// have done meanwhile; the withdrawal then stands, saved with the next
    /// save. Back, it counts for its name beside its removal, whatever the
    /// name's count: one more for each save of the relay's own that failed.
    fn unwithdraw(&mut self, pool: &str, certificate: &Bytes) -> bool {
        let shape = listed_shape(certificate);
        let key = Key::of(&shape);
        let held = self.seedelfs.get(&key.seedelf).map_or(0, Listings::count);
        if self.already(&key) || held >= MOST_FOR_A_SEEDELF {
            return false;
        }
        let digest = certificate::listing_digest(pool, certificate);
        if let Some(withdrawn) = self.withdrawn.get_mut(&key.seedelf)
            && let Some(at) = withdrawn.digests.iter().position(|d| *d == short(&digest))
        {
            withdrawn.digests.remove(at);
            self.withdrawals -= 1;
            self.bytes -= WITHDRAWN_LEN;
            if withdrawn.digests.is_empty() {
                self.bytes -= record_len(&withdrawn.name);
                name_one_less(&mut self.named, &withdrawn.name);
                self.withdrawn.remove(&key.seedelf);
            }
        }
        let number = self.next;
        self.next += 1;
        self.index(number, digest, key, shape.name(), certificate.len());
        self.entries.push_back(Entry {
            number,
            item: Item::Certificate(certificate.clone()),
            removed: None,
        });
        self.changed = true;
        true
    }

    /// Every Seedelf at a register the list knows, listed or withdrawn, by
    /// its key: what the relay's view of the chain checks (`judge`).
    pub fn seedelfs(&self) -> Vec<[u8; 32]> {
        let mut keys: Vec<[u8; 32]> = self.seedelfs.keys().copied().collect();
        keys.extend(
            self.withdrawn
                .keys()
                .filter(|key| !self.seedelfs.contains_key(*key)),
        );
        keys
    }

    /// The name and register of a Seedelf the list knows, by its key.
    pub fn seedelf(&self, key: &[u8; 32]) -> Option<(Vec<u8>, [u8; REGISTER_LEN])> {
        if let Some(withdrawn) = self.withdrawn.get(key) {
            return Some((withdrawn.name.clone(), withdrawn.register));
        }
        let number = self.seedelfs.get(key)?.numbers().next()?;
        let Item::Certificate(bytes) = &self.entry(number)?.item else {
            return None;
        };
        let shape = listed_shape(bytes);
        Some((
            shape.name().to_vec(),
            shape.register().try_into().expect("96 bytes"),
        ))
    }

    /// The smallest key of a Seedelf the list knows, listed or withdrawn,
    /// above `after` (from the smallest without one): preprod's re-check
    /// walks them so, its place saved with the list (`Recheck`).
    pub fn seedelf_after(&self, after: Option<&[u8; 32]>) -> Option<[u8; 32]> {
        self.seedelfs
            .keys()
            .chain(self.withdrawn.keys())
            .filter(|key| after.is_none_or(|after| *key > after))
            .min()
            .copied()
    }

    /// Where preprod's re-check stands.
    pub fn recheck(&self) -> Recheck {
        self.recheck
    }

    /// Its new place, saved with the list.
    pub fn set_recheck(&mut self, recheck: Recheck) {
        if self.recheck != recheck {
            self.recheck = recheck;
            self.changed = true;
        }
    }

    /// What the relay's view of the chain, `view`, found of the Seedelf
    /// `key`, as preprod's re-check judges it, a second ask having found
    /// it away already: `present` if it's at the register still. Not, its
    /// listed certificates go for removal entries (each named under `pool`,
    /// on `today`), their digests kept with its withdrawn ones (55h's relay
    /// F2), and those go once it's been found elsewhere
    /// [`ABSENT_TO_FORGET`] times in a row, this view the first for digests
    /// it just kept, each counted only on a view other than the last one
    /// counted; present, that count starts again. How many certificates
    /// went.
    pub fn judge(
        &mut self,
        pool: &str,
        key: &[u8; 32],
        present: bool,
        today: u32,
        view: u64,
    ) -> usize {
        let gone = self.judged(pool, key, present, view, 0, true);
        let count = gone.len();
        if count > 0 {
            self.take_out(gone, today);
        }
        count
    }

    /// `judge`, but the certificates that go are only named, by number and
    /// digest: `sweep` takes them all out at once. `confirmed`: whether an
    /// absence is confirmed already (preprod's re-check asks twice), so
    /// its certificates go now. Else (mainnet's sweep) the first view that
    /// finds a listed Seedelf away only doubts it, and its certificates go
    /// once another view, at a tip newer than `slot` was then, finds it away
    /// too (56f): a view that passes drops nothing, nor the same tip read
    /// again.
    fn judged(
        &mut self,
        pool: &str,
        key: &[u8; 32],
        present: bool,
        view: u64,
        slot: i64,
        confirmed: bool,
    ) -> Vec<(u64, [u8; DIGEST_LEN])> {
        if present {
            self.doubted.remove(key);
            if let Some(withdrawn) = self.withdrawn.get_mut(key) {
                withdrawn.absent = 0;
                withdrawn.counted = 0;
            }
            return Vec::new();
        }
        let numbers: Vec<u64> = self
            .seedelfs
            .get(key)
            .map(|held| held.numbers().collect())
            .unwrap_or_default();
        let held: Vec<(u64, Bytes)> = numbers
            .into_iter()
            .filter_map(|number| match &self.entry(number)?.item {
                Item::Certificate(bytes) => Some((number, bytes.clone())),
                Item::Removal(_) => None,
            })
            .collect();
        // Doubted on this view or this tip, or only on them so far: held.
        let doubt = !confirmed
            && !held.is_empty()
            && match self.doubted.get(key).copied() {
                Some((first, at)) => first == view || slot <= at,
                None => {
                    self.doubted.insert(*key, (view, slot));
                    true
                }
            };
        // Every reader had these bytes, and a view that passes, or the
        // Seedelf back at its register, would list them again after its
        // owner withdrew the fresh certificate its wallet makes in their
        // place: kept as a withdrawal's are.
        let mut gone = Vec::with_capacity(held.len());
        if !doubt {
            self.doubted.remove(key);
            for (number, bytes) in &held {
                let digest = certificate::listing_digest(pool, bytes);
                self.retire(&listed_shape(bytes), &digest);
                gone.push((*number, digest));
            }
        }
        if let Some(withdrawn) = self.withdrawn.get_mut(key)
            && withdrawn.counted != view
        {
            withdrawn.absent = withdrawn.absent.saturating_add(1);
            withdrawn.counted = view;
            if withdrawn.absent >= ABSENT_TO_FORGET {
                let withdrawn = self.withdrawn.remove(key).expect("just found");
                self.withdrawals -= withdrawn.digests.len();
                self.bytes -= record_len(&withdrawn.name) + withdrawn.digests.len() * WITHDRAWN_LEN;
                name_one_less(&mut self.named, &withdrawn.name);
                self.forgotten_records.push((
                    withdrawn.name,
                    withdrawn.register,
                    withdrawn.digests,
                ));
                self.changed = true;
            }
        }
        gone
    }

    /// Every Seedelf the list knows judged at once on the view `view`, made
    /// at the tip at `slot`, `present` saying for each name and register
    /// whether it's there still: the mainnet sweep's. A listed Seedelf's
    /// certificates go only on the second view in a row that finds it away
    /// (`judged`), and a view whose tip is behind the newest a sweep has
    /// read counts nothing at all, absences and presences alike: so a
    /// source behind the other, db-sync and Kupo trading places, or a
    /// rollback, never drops a good certificate (56f). What goes is taken
    /// out in one pass, so a sweep that drops many rebuilds the list once.
    /// How many certificates went.
    pub fn sweep(
        &mut self,
        pool: &str,
        today: u32,
        view: u64,
        slot: i64,
        mut present: impl FnMut(&[u8], &[u8; REGISTER_LEN]) -> bool,
    ) -> usize {
        if slot < self.swept {
            return 0;
        }
        self.swept = slot;
        let mut gone = Vec::new();
        for key in self.seedelfs() {
            if let Some((name, register)) = self.seedelf(&key) {
                let here = present(&name, &register);
                gone.extend(self.judged(pool, &key, here, view, slot, false));
            }
        }
        let count = gone.len();
        if count > 0 {
            self.take_out(gone, today);
        }
        count
    }

    /// Drops every removal made more than [`REMOVALS_KEPT_DAYS`] Unix days
    /// before `today`, so each has stayed at least that many whole days, and
    /// its name's count with it, and numbers what's left again
    /// (`renumber`): a cursor from before is a gap, and its reader reads the
    /// list again, once. How many went.
    pub fn compact(&mut self, today: u32) -> usize {
        let before = self.entries.len();
        let named = &mut self.named;
        self.entries.retain(|entry| {
            let Some(removed) = &entry.removed else {
                return true;
            };
            let goes = today.saturating_sub(removed.day) > REMOVALS_KEPT_DAYS;
            if goes && let Some(name) = &removed.name {
                name_one_less(named, name);
            }
            !goes
        });
        let gone = before - self.entries.len();
        if gone > 0 {
            self.bytes -= gone * DIGEST_LEN;
            self.renumber();
        }
        gone
    }

    /// Numbers every entry again, in order, from just above a new
    /// `forgotten` that's the next number not given out: every cursor
    /// given out so far is below it, a gap, and every one given from now on
    /// is above it, so the read a gap starts goes on to the end. Each
    /// certificate's index follows its entry. A compaction's and a restore
    /// after a crash's (see the module).
    fn renumber(&mut self) {
        self.forgotten = self.next;
        let first = self.next + 1;
        let old: Vec<u64> = self.entries.iter().map(|entry| entry.number).collect();
        let new = |number: &mut u64| {
            *number = first + old.binary_search(number).expect("an entry's number") as u64;
        };
        for number in self.by_digest.values_mut() {
            new(number);
        }
        for listings in self.seedelfs.values_mut() {
            for (_, number) in listings.0.iter_mut().flatten() {
                new(number);
            }
        }
        for (at, entry) in self.entries.iter_mut().enumerate() {
            entry.number = first + at as u64;
        }
        self.next = first + self.entries.len() as u64;
        self.changed = true;
    }

    /// Takes these certificates' entries out, by number, their indexes and
    /// bytes with them, and puts a removal entry for each at the end, in
    /// order, made on `today`, naming its Seedelf as the certificate did, so
    /// its name's count stays. A removal is a removal's bytes in the cap's
    /// count, as every reader downloads it, until it goes (`compact`).
    fn take_out(&mut self, gone: Vec<(u64, [u8; DIGEST_LEN])>, today: u32) {
        #[cfg(test)]
        {
            self.passes += 1;
        }
        let numbers: HashSet<u64> = gone.iter().map(|(n, _)| *n).collect();
        let mut names: HashMap<u64, Arc<[u8]>> = HashMap::with_capacity(gone.len());
        let mut kept = VecDeque::with_capacity(self.entries.len());
        for entry in self.entries.drain(..) {
            if !numbers.contains(&entry.number) {
                kept.push_back(entry);
                continue;
            }
            let Item::Certificate(bytes) = &entry.item else {
                continue;
            };
            self.bytes -= bytes.len();
            let shape = listed_shape(bytes);
            let key = Key::of(&shape);
            if let Some(held) = self.seedelfs.get_mut(&key.seedelf)
                && !held.remove(&key.listing)
            {
                self.seedelfs.remove(&key.seedelf);
                self.doubted.remove(&key.seedelf);
            }
            if let Some((name, _)) = self.named.get_key_value(shape.name()) {
                names.insert(entry.number, name.clone());
            }
        }
        self.entries = kept;
        for (number, digest) in gone {
            self.by_digest.remove(&digest);
            let at = self.next;
            self.next += 1;
            self.bytes += DIGEST_LEN;
            self.entries.push_back(Entry {
                number: at,
                item: Item::Removal(digest),
                removed: Some(Box::new(Removed {
                    day: today,
                    name: names.remove(&number),
                })),
            });
        }
        self.changed = true;
    }

    /// Whole entries after `after` (from the oldest without one, or after a
    /// gap), at most `limit` bytes of them but always one, and the cursor
    /// to ask from next.
    pub fn page(&self, after: Option<u64>, limit: usize) -> Page {
        self.page_while(after, |count, bytes| count == 1 || bytes <= limit)
    }

    /// [`List::page`] whose encoding, [`PAGE_HEADER`] bytes and [`FRAME_LEN`]
    /// before each entry, is at most `most` bytes: messaging's reserve
    /// (`edge::Reserved`), as the pool's `Held::page_within`. An entry is at
    /// most 307 bytes framed, so any reserve's page holds one.
    pub fn page_within(&self, after: Option<u64>, most: usize) -> Page {
        self.page_while(after, |count, bytes| {
            count == 1 || (bytes <= PAGE_BYTES && PAGE_HEADER + count * FRAME_LEN + bytes <= most)
        })
    }

    fn page_while(&self, after: Option<u64>, fits: impl Fn(usize, usize) -> bool) -> Page {
        let last_given = self.next - 1;
        let (start, mut flags) = match after {
            None => (0, 0),
            // A cursor this list didn't give, or one that may have missed
            // entries: the reader starts again, from the oldest.
            Some(after) if after > last_given || after < self.forgotten => (0, GAP),
            Some(after) => (self.entries.partition_point(|e| e.number <= after), 0),
        };
        let mut entries = Vec::new();
        let mut size = 0;
        let mut cursor = last_given;
        for entry in self.entries.iter().skip(start) {
            let len = entry.item.bytes().len();
            if !fits(entries.len() + 1, size + len) {
                flags |= MORE;
                break;
            }
            size += len;
            cursor = entry.number;
            entries.push(entry.item.clone());
        }
        // Nothing follows: the last number given out, as an empty page's
        // cursor (pool.rs, the 1.10.0 gate's FI-8).
        if flags & MORE == 0 {
            cursor = last_given;
        }
        Page {
            flags,
            cursor,
            entries,
        }
    }

    /// The snapshot, version 2: `version (1) | next (8) | forgotten (8) |
    /// count (4) | count × (number (8) | kind (1) | length (2) | entry) |
    /// withdrawn (4) | withdrawn × (len(N) (1) | N | register (96) | digests
    /// (1) | digests × digest (8)) | began (8) | at (1) | key (32, when at is
    /// 2) | Koios's day (8) | its asks (4) | the re-check's (4)`,
    /// big-endian, a removal's entry its digest, its day (4) and its
    /// Seedelf's name, `len(N) (1) | N`, a length of 0 for none (one a
    /// version 1 file held), a withdrawn digest its first 8 bytes
    /// ([`WITHDRAWN_LEN`]), `began` to `key` the re-check's place (`Recheck`:
    /// at 0 done, 1 begun, 2 after the key), and the last three the relay's
    /// day of asks to Koios (`KoiosDay`). Version 1 was the same but for a
    /// removal's name and the re-check's asks. Its parts are copied out under
    /// the lock (the certificates and names are shared, not copied); the
    /// bytes are made after. It names the unsaved withdrawals it holds, for
    /// its save to settle (`saved`, `not_saved`).
    pub fn snapshot(&mut self) -> Snapshot {
        self.changed = false;
        let withdrawn = self.saved_withdrawn();
        let withdrawn_file = self.file_records();
        let forgets = self.forgotten_records.len();
        Snapshot {
            next: self.next,
            forgotten: self.forgotten,
            entries: self
                .entries
                .iter()
                .map(|e| {
                    let name = e.removed.as_ref().and_then(|r| r.name.clone());
                    (e.number, e.item.clone(), e.day(), name)
                })
                .collect(),
            withdrawn,
            withdrawn_file,
            forgets,
            recheck: self.recheck,
            koios: self.koios,
            unsaved: self.unsaved(),
        }
    }

    /// The relay's day of asks to Koios, as saved.
    pub fn koios_day(&self) -> KoiosDay {
        self.koios
    }

    /// Its day of asks to Koios now, saved with the list.
    pub fn set_koios_day(&mut self, koios: KoiosDay) {
        if self.koios != koios {
            self.koios = koios;
            self.changed = true;
        }
    }

    /// The list a snapshot held, for the pool `pool` whose certificates
    /// name `network`, as pool.rs's `Held::restore`: a snapshot from a
    /// clean shutdown held everything; any other may have missed the
    /// entries taken after it, so the numbers given out since are taken to
    /// run up to [`UNSAVED`] past its `next`, and every entry is numbered
    /// again above them (`renumber`): every cursor given out before is told
    /// of a gap, once. Not clean, the list is changed from the start, so
    /// the first save writes where its numbering now stands.
    ///
    /// Each certificate's shape is read again, to index it, but not its
    /// proof: the file is the relay's own, written from certificates it
    /// checked, and some 200,000 proofs would hold a start for minutes.
    /// Each name's entries are counted again, a removal's by the name it
    /// holds (none from a version 1 file). Nothing, if the snapshot isn't
    /// one this list could have written: a certificate whose shape isn't
    /// this pool's, one held twice, a third for one Seedelf, or a withdrawn
    /// digest twice for one Seedelf. Never cut to the cap, nor to a name's
    /// most: a cap lowered since refuses new certificates, and pushes out
    /// none.
    pub fn restore(
        snapshot: Snapshot,
        clean: bool,
        pool: &str,
        network: u8,
        now_micros: u64,
    ) -> Option<Self> {
        let saved = if clean {
            snapshot.next
        } else {
            snapshot.next.saturating_add(UNSAVED)
        };
        let next = saved.max(now_micros).max(1);
        let mut list = List {
            entries: VecDeque::with_capacity(snapshot.entries.len()),
            seedelfs: HashMap::new(),
            by_digest: HashMap::new(),
            withdrawn: HashMap::with_capacity(snapshot.withdrawn.len()),
            named: HashMap::new(),
            withdrawals: 0,
            doubted: HashMap::new(),
            swept: i64::MIN,
            forgotten_records: Vec::new(),
            unsaved: HashMap::new(),
            bytes: 0,
            next,
            forgotten: snapshot.forgotten,
            recheck: snapshot.recheck,
            koios: snapshot.koios,
            changed: !clean,
            #[cfg(test)]
            passes: 0,
        };
        for (name, register, digests) in snapshot.withdrawn {
            let seedelf = seedelf_key(&name, &register);
            if digests.is_empty() || list.withdrawn.contains_key(&seedelf) {
                return None;
            }
            let mut seen = HashSet::with_capacity(digests.len());
            if !digests.iter().all(|digest| seen.insert(*digest)) {
                return None;
            }
            list.withdrawals += digests.len();
            list.bytes += record_len(&name) + digests.len() * WITHDRAWN_LEN;
            list.name_one_more(&name);
            list.withdrawn.insert(
                seedelf,
                Withdrawn {
                    name,
                    register,
                    digests,
                    absent: 0,
                    counted: 0,
                },
            );
        }
        for (number, item, day, name) in snapshot.entries {
            let removed = match &item {
                Item::Certificate(bytes) => {
                    let shape =
                        certificate::check_shape(bytes, network, &certificate::POLICY).ok()?;
                    let key = Key::of(&shape);
                    if list.already(&key) || list.room(&key, 0, usize::MAX).is_err() {
                        return None;
                    }
                    let digest = certificate::listing_digest(pool, bytes);
                    list.index(number, digest, key, shape.name(), bytes.len());
                    None
                }
                Item::Removal(_) => {
                    list.bytes += DIGEST_LEN;
                    let name = name.map(|name| list.name_one_more(&name));
                    Some(Box::new(Removed { day, name }))
                }
            };
            list.entries.push_back(Entry {
                number,
                item,
                removed,
            });
        }
        if !clean {
            list.renumber();
        }
        Some(list)
    }
}

/// A listed certificate's shape, read again: it was checked under its own
/// network byte and the policy as it was listed.
fn listed_shape(bytes: &[u8]) -> Shape<'_> {
    certificate::check_shape(bytes, bytes[1], &certificate::POLICY)
        .expect("a listed certificate's shape")
}

/// One entry fewer names `name`: none, and it's forgotten.
fn name_one_less(named: &mut HashMap<Arc<[u8]>, usize>, name: &[u8]) {
    if let Some(count) = named.get_mut(name) {
        *count -= 1;
        if *count == 0 {
            named.remove(name);
        }
    }
}

/// A page's bytes, big-endian (§21.7):
///
/// ```text
/// version (1) = 1 | flags (1) | cursor (8) | price (1) | count (2)
///   | count × (kind (1) | length (2) | entry)
/// ```
///
/// Flags: 1, another page follows now; 2, a gap, after which the page
/// starts from the oldest entry. Price: the bits a certificate post from
/// the reader's address would be asked now; 0, refused for now.
pub fn encode(page: &Page, price: u8) -> Vec<u8> {
    let size: usize = page
        .entries
        .iter()
        .map(|e| FRAME_LEN + e.bytes().len())
        .sum();
    let mut out = Vec::with_capacity(PAGE_HEADER + size);
    out.push(PAGE_VERSION);
    out.push(page.flags);
    out.extend_from_slice(&page.cursor.to_be_bytes());
    out.push(price);
    // At most 2,048 entries fit a page: 64 KiB of removals.
    out.extend_from_slice(&(page.entries.len() as u16).to_be_bytes());
    for entry in &page.entries {
        out.push(entry.kind());
        // At most 304 bytes.
        out.extend_from_slice(&(entry.bytes().len() as u16).to_be_bytes());
        out.extend_from_slice(entry.bytes());
    }
    out
}

/// A withdrawn Seedelf as a snapshot holds it: its name, its register and
/// its withdrawn digests.
type SavedWithdrawn = (Vec<u8>, [u8; REGISTER_LEN], Vec<Short>);

/// An entry as a snapshot holds it: its number, what it holds, and a
/// removal's day and Seedelf name.
type SavedEntry = (u64, Item, u32, Option<Arc<[u8]>>);

/// What a snapshot holds.
pub struct Snapshot {
    next: u64,
    forgotten: u64,
    /// Each entry, and a removal's day and name.
    entries: Vec<SavedEntry>,
    /// Each withdrawn Seedelf's name, register and digests.
    withdrawn: Vec<SavedWithdrawn>,
    /// And the withdrawn file's, the records forgotten that no write of the
    /// list's own file holds among them: not in the list's encoding.
    withdrawn_file: Vec<SavedWithdrawn>,
    /// How many records were forgotten so when it was taken.
    forgets: usize,
    recheck: Recheck,
    koios: KoiosDay,
    /// The unsaved withdrawals it holds: not encoded.
    unsaved: Vec<[u8; DIGEST_LEN]>,
}

/// A removal's entry in a snapshot: its digest, then its day; in version 2,
/// then its name's length and its name.
const SAVED_REMOVAL_LEN: usize = DIGEST_LEN + 4;

/// A snapshot's withdrawn records, as it and the withdrawn file encode
/// them: their count, then each one.
fn put_withdrawn(out: &mut Vec<u8>, withdrawn: &[SavedWithdrawn]) {
    out.extend_from_slice(&(withdrawn.len() as u32).to_be_bytes());
    for (name, register, digests) in withdrawn {
        let digests = &digests[..digests.len().min(MOST_ENCODED)];
        out.push(name.len() as u8);
        out.extend_from_slice(name);
        out.extend_from_slice(register);
        out.push(digests.len() as u8);
        for digest in digests {
            out.extend_from_slice(digest);
        }
    }
}

/// The withdrawn file's bytes for these records.
fn encode_withdrawals(withdrawn: &[SavedWithdrawn]) -> Vec<u8> {
    let size: usize = withdrawn
        .iter()
        .map(|(name, _, digests)| {
            record_len(name) + 1 + digests.len().min(MOST_ENCODED) * WITHDRAWN_LEN
        })
        .sum();
    let mut out = Vec::with_capacity(5 + size);
    out.push(WITHDRAWN_FILE_VERSION);
    put_withdrawn(&mut out, withdrawn);
    out
}

/// What a withdrawn file held (56f): every withdrawn Seedelf's name,
/// register and digests, for `List::adopt`.
pub struct Withdrawals(Vec<SavedWithdrawn>);

impl Withdrawals {
    /// A withdrawn file's bytes, or nothing if they aren't one: each record
    /// a name of 1 to 32 bytes, at least one digest, none twice, no Seedelf
    /// twice, and nothing after.
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let (&version, mut at) = bytes.split_first()?;
        if version != WITHDRAWN_FILE_VERSION {
            return None;
        }
        let mut take = |n: usize| -> Option<&[u8]> {
            let (head, rest) = at.split_at_checked(n)?;
            at = rest;
            Some(head)
        };
        let count = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
        let mut records = Vec::with_capacity(count.min(1 << 16));
        let mut seedelfs = HashSet::with_capacity(count.min(1 << 16));
        for _ in 0..count {
            let len = usize::from(take(1)?[0]);
            if !(1..=certificate::MAX_NAME_LEN).contains(&len) {
                return None;
            }
            let name = take(len)?.to_vec();
            let register: [u8; REGISTER_LEN] = take(REGISTER_LEN)?.try_into().ok()?;
            let many = usize::from(take(1)?[0]);
            if many == 0 {
                return None;
            }
            let digests = (0..many)
                .map(|_| take(WITHDRAWN_LEN)?.try_into().ok())
                .collect::<Option<Vec<Short>>>()?;
            let mut seen = HashSet::with_capacity(many);
            if !digests.iter().all(|digest| seen.insert(*digest))
                || !seedelfs.insert(seedelf_key(&name, &register))
            {
                return None;
            }
            records.push((name, register, digests));
        }
        at.is_empty().then_some(Withdrawals(records))
    }
}

impl Snapshot {
    /// Its withdrawn records, as the withdrawn file holds them: what the
    /// minute's save writes beside the list.
    pub fn withdrawals_file(&self) -> Vec<u8> {
        encode_withdrawals(&self.withdrawn_file)
    }

    /// How many records were forgotten when it was taken: a write of it
    /// settles them (`List::list_saved`).
    pub fn forgets(&self) -> usize {
        self.forgets
    }

    /// The unsaved withdrawals it holds (`List::snapshot`).
    pub fn unsaved(&self) -> &[[u8; DIGEST_LEN]] {
        &self.unsaved
    }

    pub fn encode(&self) -> Vec<u8> {
        let size: usize = self
            .entries
            .iter()
            .map(|(_, item, _, name)| {
                8 + FRAME_LEN
                    + match item {
                        Item::Certificate(bytes) => bytes.len(),
                        Item::Removal(_) => {
                            SAVED_REMOVAL_LEN + 1 + name.as_ref().map_or(0, |n| n.len())
                        }
                    }
            })
            .sum();
        let mut out = Vec::with_capacity(25 + size);
        out.push(SNAPSHOT_VERSION);
        out.extend_from_slice(&self.next.to_be_bytes());
        out.extend_from_slice(&self.forgotten.to_be_bytes());
        out.extend_from_slice(&(self.entries.len() as u32).to_be_bytes());
        for (number, item, day, name) in &self.entries {
            out.extend_from_slice(&number.to_be_bytes());
            out.push(item.kind());
            match item {
                Item::Certificate(bytes) => {
                    out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
                    out.extend_from_slice(bytes);
                }
                Item::Removal(digest) => {
                    let name = name.as_deref().unwrap_or_default();
                    let len = SAVED_REMOVAL_LEN + 1 + name.len();
                    out.extend_from_slice(&(len as u16).to_be_bytes());
                    out.extend_from_slice(digest);
                    out.extend_from_slice(&day.to_be_bytes());
                    // At most 32 bytes.
                    out.push(name.len() as u8);
                    out.extend_from_slice(name);
                }
            }
        }
        put_withdrawn(&mut out, &self.withdrawn);
        out.extend_from_slice(&self.recheck.began.to_be_bytes());
        match self.recheck.at {
            RoundAt::Done => out.push(0),
            RoundAt::Start => out.push(1),
            RoundAt::After(key) => {
                out.push(2);
                out.extend_from_slice(&key);
            }
        }
        out.extend_from_slice(&self.koios.day.to_be_bytes());
        out.extend_from_slice(&self.koios.asked.to_be_bytes());
        out.extend_from_slice(&self.koios.rechecked.to_be_bytes());
        out
    }

    /// A snapshot from its bytes, version 2's or version 1's, or nothing if
    /// they aren't one: numbers in order and below `next`, every entry a
    /// certificate of 273 to 304 bytes or a removal of a digest and a day
    /// (and in version 2 a name of 0 to 32 bytes), each withdrawn Seedelf a
    /// name of 1 to 32 bytes, a register and at least one digest, the
    /// re-check's place one of its three, then Koios's day, and no byte left
    /// over. The certificates' shapes are `List::restore`'s to read.
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut at = bytes;
        let mut take = |n: usize| -> Option<&[u8]> {
            let (head, rest) = at.split_at_checked(n)?;
            at = rest;
            Some(head)
        };
        let u64_ = |b: &[u8]| u64::from_be_bytes(b.try_into().expect("8 bytes"));
        let version = take(1)?[0];
        if version != SNAPSHOT_V1 && version != SNAPSHOT_VERSION {
            return None;
        }
        // A removal's length: its digest and day, and in version 2 its name.
        let removal = |len: usize| match version {
            SNAPSHOT_V1 => len == SAVED_REMOVAL_LEN,
            _ => (SAVED_REMOVAL_LEN + 1..=SAVED_REMOVAL_LEN + 1 + certificate::MAX_NAME_LEN)
                .contains(&len),
        };
        let next = u64_(take(8)?);
        let forgotten = u64_(take(8)?);
        let count = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
        let mut entries = Vec::with_capacity(count.min(1 << 16));
        let mut last = None;
        for _ in 0..count {
            let number = u64_(take(8)?);
            let kind = take(1)?[0];
            let len = usize::from(u16::from_be_bytes(take(2)?.try_into().ok()?));
            if number >= next || last.is_some_and(|last| number <= last) {
                return None;
            }
            last = Some(number);
            let entry = match kind {
                CERTIFICATE if (certificate::MIN_LEN..=certificate::MAX_LEN).contains(&len) => (
                    Item::Certificate(Bytes::copy_from_slice(take(len)?)),
                    0,
                    None,
                ),
                REMOVAL if removal(len) => {
                    let digest = take(DIGEST_LEN)?.try_into().ok()?;
                    let day = u32::from_be_bytes(take(4)?.try_into().ok()?);
                    let name = match version {
                        SNAPSHOT_V1 => None,
                        _ => {
                            let name_len = usize::from(take(1)?[0]);
                            if name_len != len - SAVED_REMOVAL_LEN - 1 {
                                return None;
                            }
                            let name = take(name_len)?;
                            (!name.is_empty()).then(|| Arc::from(name))
                        }
                    };
                    (Item::Removal(digest), day, name)
                }
                _ => return None,
            };
            entries.push((number, entry.0, entry.1, entry.2));
        }
        let count = u32::from_be_bytes(take(4)?.try_into().ok()?) as usize;
        let mut withdrawn = Vec::with_capacity(count.min(1 << 16));
        for _ in 0..count {
            let len = usize::from(take(1)?[0]);
            if !(1..=certificate::MAX_NAME_LEN).contains(&len) {
                return None;
            }
            let name = take(len)?.to_vec();
            let register: [u8; REGISTER_LEN] = take(REGISTER_LEN)?.try_into().ok()?;
            let digests = usize::from(take(1)?[0]);
            let digests = (0..digests)
                .map(|_| take(WITHDRAWN_LEN)?.try_into().ok())
                .collect::<Option<Vec<Short>>>()?;
            withdrawn.push((name, register, digests));
        }
        let began = i64::from_be_bytes(take(8)?.try_into().ok()?);
        let round = match take(1)?[0] {
            0 => RoundAt::Done,
            1 => RoundAt::Start,
            2 => RoundAt::After(take(32)?.try_into().ok()?),
            _ => return None,
        };
        let day = i64::from_be_bytes(take(8)?.try_into().ok()?);
        let asked = u32::from_be_bytes(take(4)?.try_into().ok()?);
        let rechecked = match version {
            SNAPSHOT_V1 => 0,
            _ => u32::from_be_bytes(take(4)?.try_into().ok()?),
        };
        let koios = KoiosDay {
            day,
            asked,
            rechecked,
        };
        if !at.is_empty() || forgotten >= next {
            return None;
        }
        Some(Snapshot {
            next,
            forgotten,
            entries,
            withdrawn_file: withdrawn.clone(),
            withdrawn,
            forgets: 0,
            recheck: Recheck { began, at: round },
            koios,
            unsaved: Vec::new(),
        })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::messaging::certificate::{MIN_LEN, NETWORK_PREPROD, POLICY, check_shape};

    const MICROS: u64 = 1_800_000_000_000_000;
    const CAP: usize = 1 << 20;
    /// A day, in Unix days.
    const DAY: u32 = 20_833;

    /// A certificate's shape, for preprod, with a 1-byte name: what the list
    /// reads of one. Its points and proof are garbage, which the list never
    /// looks at: the route checks them before it lists one. `seedelf` picks
    /// the name, its low byte, and the register, `value` m_S, and `proof`
    /// the rest.
    pub(crate) fn shaped(seedelf: u32, value: u32, proof: u32) -> Vec<u8> {
        shaped_at(seedelf as u8, seedelf, value, proof)
    }

    /// The same, for the Seedelf named `name` at the register `register`.
    pub(crate) fn shaped_at(name: u8, register: u32, value: u32, proof: u32) -> Vec<u8> {
        let mut bytes = vec![0u8; MIN_LEN];
        bytes[0] = certificate::VERSION;
        bytes[1] = NETWORK_PREPROD;
        bytes[2] = certificate::GENERATION;
        bytes[3..31].copy_from_slice(&POLICY);
        bytes[31] = 1;
        bytes[32] = name;
        // g_S at 33, u_S at 81, m_S at 129, c at 177.
        bytes[33..37].copy_from_slice(&register.to_be_bytes());
        bytes[129..133].copy_from_slice(&value.to_be_bytes());
        bytes[177..181].copy_from_slice(&proof.to_be_bytes());
        bytes
    }

    pub(crate) fn listed(list: &mut List, bytes: &[u8], cap: usize) -> Result<Listed, Unlisted> {
        let shape = check_shape(bytes, NETWORK_PREPROD, &POLICY).unwrap();
        let digest = certificate::listing_digest("preprod", bytes);
        list.insert(digest, Key::of(&shape), bytes, cap)
    }

    fn keep(list: &mut List, seedelf: u32, value: u32) -> Listed {
        listed(list, &shaped(seedelf, value, 0), CAP).unwrap()
    }

    /// Which (Seedelf, m_S) a page's certificates are, and its removals'
    /// digests.
    fn ids(page: &Page) -> Vec<(u32, u32)> {
        page.entries
            .iter()
            .filter_map(|item| match item {
                Item::Certificate(bytes) => Some((
                    u32::from_be_bytes(bytes[33..37].try_into().unwrap()),
                    u32::from_be_bytes(bytes[129..133].try_into().unwrap()),
                )),
                Item::Removal(_) => None,
            })
            .collect()
    }

    fn removals(page: &Page) -> Vec<[u8; 32]> {
        page.entries
            .iter()
            .filter_map(|item| match item {
                Item::Removal(digest) => Some(*digest),
                Item::Certificate(_) => None,
            })
            .collect()
    }

    #[test]
    fn a_certificate_is_listed_once_by_its_seedelf_register_and_value() {
        let mut list = List::new(MICROS);
        assert_eq!(keep(&mut list, 1, 1), Listed::New);
        // The same key with another proof: other bytes, the same listing.
        let again = shaped(1, 1, 9);
        assert_eq!(listed(&mut list, &again, CAP), Ok(Listed::Already));
        assert_eq!((list.certificates(), list.len(), list.bytes()), (1, 1, 273));
        // Another m_S for the same Seedelf: its second.
        assert_eq!(keep(&mut list, 1, 2), Listed::New);
        assert_eq!(list.certificates(), 2);
    }

    #[test]
    fn a_seedelf_has_at_most_two_values_and_the_rest_wait_for_room() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 1);
        keep(&mut list, 1, 2);
        // A third m_S is refused, whatever room the list has...
        assert_eq!(listed(&mut list, &shaped(1, 3, 0), CAP), Err(Unlisted::Two));
        // ...while either held one is still "already".
        assert_eq!(
            listed(&mut list, &shaped(1, 2, 7), CAP),
            Ok(Listed::Already)
        );
        // Another Seedelf has room of its own.
        assert_eq!(keep(&mut list, 2, 3), Listed::New);
        assert_eq!(list.certificates(), 3);
    }

    /// The cap refuses the next certificate, never pushes out a held one:
    /// what's held stays, in order, however many posts are refused.
    #[test]
    fn a_full_list_refuses_and_pushes_out_nothing() {
        let mut list = List::new(MICROS);
        let cap = 3 * 273;
        for i in 0..3 {
            assert_eq!(listed(&mut list, &shaped(i, 0, 0), cap), Ok(Listed::New));
        }
        for i in 3..100 {
            assert_eq!(
                listed(&mut list, &shaped(i, 0, 0), cap),
                Err(Unlisted::Full)
            );
        }
        let page = list.page(None, PAGE_BYTES);
        assert_eq!(ids(&page), vec![(0, 0), (1, 0), (2, 0)]);
        assert_eq!(list.bytes(), cap);
        // Held ones are still "already" when the list is full.
        assert_eq!(
            listed(&mut list, &shaped(2, 0, 5), cap),
            Ok(Listed::Already)
        );
        // A Seedelf's two is said before the cap.
        let mut two = List::new(MICROS);
        keep(&mut two, 1, 1);
        keep(&mut two, 1, 2);
        assert_eq!(listed(&mut two, &shaped(1, 3, 0), 0), Err(Unlisted::Two));
    }

    #[test]
    fn a_reader_pages_through_in_order_and_keeps_up() {
        let mut list = List::new(MICROS);
        // 300 certificates of 273 bytes: 81,900, more than a page.
        for i in 0..300 {
            keep(&mut list, i, 0);
        }
        let first = list.page(None, PAGE_BYTES);
        assert_eq!(first.flags, MORE);
        let per_page = PAGE_BYTES / 273;
        assert_eq!(first.entries.len(), per_page);
        assert_eq!(first.cursor, MICROS + per_page as u64 - 1);
        let second = list.page(Some(first.cursor), PAGE_BYTES);
        assert_eq!(second.flags, 0);
        let both: Vec<_> = ids(&first).into_iter().chain(ids(&second)).collect();
        assert_eq!(both, (0..300).map(|i| (i, 0)).collect::<Vec<_>>());
        // Caught up: nothing, and the same cursor.
        let third = list.page(Some(second.cursor), PAGE_BYTES);
        assert_eq!((third.flags, third.cursor), (0, second.cursor));
        assert!(third.entries.is_empty());
        // Then only what's new.
        keep(&mut list, 300, 0);
        let fourth = list.page(Some(third.cursor), PAGE_BYTES);
        assert_eq!((fourth.flags, ids(&fourth)), (0, vec![(300, 0)]));
        // A page holds at least one entry, however small its limit.
        let one = list.page(None, 1);
        assert_eq!((one.flags, one.entries.len()), (MORE, 1));
    }

    #[test]
    fn an_empty_lists_cursor_is_where_it_starts_and_a_strange_one_is_a_gap() {
        let mut list = List::new(MICROS);
        let page = list.page(None, PAGE_BYTES);
        assert_eq!((page.flags, page.cursor), (0, MICROS - 1));
        keep(&mut list, 1, 0);
        keep(&mut list, 2, 0);
        let page = list.page(Some(MICROS - 1), PAGE_BYTES);
        assert_eq!((page.flags, ids(&page)), (0, vec![(1, 0), (2, 0)]));
        // A cursor the list never gave: everything, from the oldest, a gap.
        let page = list.page(Some(MICROS + 1_000_000), PAGE_BYTES);
        assert_eq!((page.flags, ids(&page)), (GAP, vec![(1, 0), (2, 0)]));
        // One from before the list was loaded: the same.
        let page = list.page(Some(MICROS - 2), PAGE_BYTES);
        assert_eq!((page.flags, ids(&page)), (GAP, vec![(1, 0), (2, 0)]));
    }

    /// A removal entry, through the test-only drop: it comes at the next
    /// number, so a reader who read the certificate is told to drop it; one
    /// who didn't read it no longer gets it; its Seedelf has room again;
    /// and the cap counts the removal's 32 bytes in its place.
    #[test]
    fn a_dropped_certificate_leaves_a_removal_that_every_reader_after_it_reads() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 1);
        keep(&mut list, 1, 2);
        keep(&mut list, 2, 0);
        let read = list.page(None, PAGE_BYTES).cursor;
        let second = shaped(1, 2, 0);
        let digest = certificate::listing_digest("preprod", &second);
        assert!(list.withdraw(&digest, DAY));
        assert!(!list.withdraw(&digest, DAY));
        assert!(was_withdrawn(&list, &second) && list.withdrawals() == 1);
        // Its removal's 32 bytes, its Seedelf's record and the withdrawn
        // digest's 8.
        assert_eq!(
            (list.certificates(), list.len(), list.bytes()),
            (2, 3, 2 * 273 + 32 + RECORD + 8)
        );
        // The reader who held it is told to drop it, and nothing more.
        let page = list.page(Some(read), PAGE_BYTES);
        assert_eq!(
            (page.flags, ids(&page), removals(&page)),
            (0, vec![], vec![digest])
        );
        // A fresh reader never sees it: the certificates held, then the
        // removal, which names nothing it holds.
        let fresh = list.page(None, PAGE_BYTES);
        assert_eq!(ids(&fresh), vec![(1, 1), (2, 0)]);
        assert_eq!(removals(&fresh), vec![digest]);
        assert_eq!(fresh.entries.last().unwrap().kind(), REMOVAL);
        // Its Seedelf has room for another m_S, and the same one again is new.
        assert_eq!(keep(&mut list, 1, 3), Listed::New);
        assert_eq!(listed(&mut list, &shaped(1, 4, 0), CAP), Err(Unlisted::Two));
        // Its exact bytes are never listed again; the same listing made with
        // a fresh aux, other bytes, is.
        let mut again = List::new(MICROS);
        keep(&mut again, 1, 2);
        assert!(again.withdraw(&digest, DAY));
        assert_eq!(listed(&mut again, &second, CAP), Err(Unlisted::Withdrawn));
        assert_eq!(listed(&mut again, &shaped(1, 2, 1), CAP), Ok(Listed::New));
        let page = again.page(None, PAGE_BYTES);
        assert_eq!(
            page.entries.iter().map(Item::kind).collect::<Vec<_>>(),
            [REMOVAL, CERTIFICATE]
        );
    }

    #[test]
    fn a_clean_snapshot_restores_everything_and_no_gap() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 1);
        keep(&mut list, 1, 2);
        keep(&mut list, 2, 0);
        let digest = certificate::listing_digest("preprod", &shaped(2, 0, 0));
        list.withdraw(&digest, DAY);
        let cursor = list.page(None, PAGE_BYTES).cursor;
        let bytes = list.snapshot().encode();
        assert!(!list.changed);
        let snapshot = Snapshot::decode(&bytes).unwrap();
        let mut back = List::restore(
            snapshot,
            true,
            "preprod",
            NETWORK_PREPROD,
            MICROS + 20_000_000,
        )
        .unwrap();
        assert!(!back.changed);
        // The removal's 32 bytes, the record and the withdrawn digest's.
        assert_eq!(
            (back.certificates(), back.len(), back.bytes()),
            (2, 3, 2 * 273 + 32 + RECORD + 8)
        );
        // The withdrawal lasts across it.
        assert!(was_withdrawn(&back, &shaped(2, 0, 0)));
        assert_eq!(
            listed(&mut back, &shaped(2, 0, 0), CAP),
            Err(Unlisted::Withdrawn)
        );
        // The same entries, and numbering on from the later of the file's
        // and the clock, as a pool's.
        let (old, new) = (list.page(None, PAGE_BYTES), back.page(None, PAGE_BYTES));
        assert_eq!((new.flags, &new.entries), (old.flags, &old.entries));
        assert_eq!(new.cursor, MICROS + 20_000_000 - 1);
        // Held across: "already", and the Seedelf at its two.
        assert_eq!(keep(&mut back, 1, 1), Listed::Already);
        assert_eq!(listed(&mut back, &shaped(1, 3, 0), CAP), Err(Unlisted::Two));
        let page = back.page(Some(cursor), PAGE_BYTES);
        assert_eq!((page.flags, page.entries.len()), (0, 0));
        // Numbering goes on above everything given out.
        keep(&mut back, 3, 0);
        let page = back.page(Some(cursor), PAGE_BYTES);
        assert_eq!((page.flags, ids(&page)), (0, vec![(3, 0)]));
        assert!(page.cursor >= MICROS + 20_000_000);
        // The same bytes again.
        assert_eq!(back.snapshot().encode().len(), bytes.len() + 8 + 3 + 273);
    }

    /// After a crash, a reader who read what the last save missed is told
    /// of a gap, and its page starts from the oldest entry, since it drops
    /// its copy and reads the list again; a reader who starts now is told
    /// of none.
    #[test]
    fn after_a_crash_every_earlier_cursor_reads_the_list_again() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 0);
        keep(&mut list, 2, 0);
        let saved_cursor = list.page(None, PAGE_BYTES).cursor;
        let bytes = list.snapshot().encode();
        keep(&mut list, 3, 0);
        let lost_cursor = list.page(None, PAGE_BYTES).cursor;
        let snapshot = Snapshot::decode(&bytes).unwrap();
        let mut back = List::restore(
            snapshot,
            false,
            "preprod",
            NETWORK_PREPROD,
            MICROS + 40_000_000,
        )
        .unwrap();
        assert!(back.changed);
        keep(&mut back, 4, 0);
        for cursor in [saved_cursor, lost_cursor] {
            let page = back.page(Some(cursor), PAGE_BYTES);
            assert_eq!(
                (page.flags, ids(&page)),
                (GAP, vec![(1, 0), (2, 0), (4, 0)])
            );
            assert!(page.cursor > lost_cursor);
            // Read on from it: no gap again.
            let on = back.page(Some(page.cursor), PAGE_BYTES);
            assert_eq!((on.flags, on.entries.len()), (0, 0));
        }
        let page = back.page(None, PAGE_BYTES);
        assert_eq!(page.flags, 0);
        // The lost one is new again.
        assert_eq!(keep(&mut back, 3, 0), Listed::New);
    }

    #[test]
    fn a_snapshot_that_isnt_one_is_refused() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 0);
        keep(&mut list, 2, 0);
        list.withdraw(
            &certificate::listing_digest("preprod", &shaped(1, 0, 0)),
            DAY,
        );
        let good = list.snapshot().encode();
        assert!(Snapshot::decode(&good).is_some());
        assert!(Snapshot::decode(&[]).is_none());
        for len in 0..good.len() {
            assert!(Snapshot::decode(&good[..len]).is_none(), "{len}");
        }
        let mut longer = good.clone();
        longer.push(0);
        assert!(Snapshot::decode(&longer).is_none());
        for other in [0, 3, 255] {
            let mut version = good.clone();
            version[0] = other;
            assert!(Snapshot::decode(&version).is_none(), "{other}");
        }
        // The certificate at 21, the removal after it: its digest, its day,
        // and its name, 1 byte long.
        let first = 21;
        let second = first + 11 + 273;
        assert_eq!(
            &good[second + 9..second + 11],
            &(32u16 + 4 + 1 + 1).to_be_bytes()
        );
        assert_eq!(&good[second + 11 + 36..second + 11 + 38], &[1, 1]);
        // A removal's day cut, a name's length that isn't its own, or a
        // version 1 removal in a version 2 file: not one.
        let mut short_removal = good.clone();
        short_removal[second + 9..second + 11].copy_from_slice(&32u16.to_be_bytes());
        assert!(Snapshot::decode(&short_removal).is_none());
        let mut name_len = good.clone();
        name_len[second + 11 + 36] = 2;
        assert!(Snapshot::decode(&name_len).is_none());
        let v1_removal = [
            &good[..second + 9],
            &36u16.to_be_bytes(),
            &good[second + 11..second + 11 + 36],
            &good[second + 11 + 38..],
        ]
        .concat();
        assert!(Snapshot::decode(&v1_removal).is_none());
        // The re-check's place, then Koios's day, last: none yet, a 0 time
        // and a 0, then a 0 day, 0 asks and 0 of them the re-check's. Any
        // other place than its three isn't one, nor a key cut short.
        let koios = good.len() - 16;
        let place = koios - 1;
        assert_eq!(&good[place - 8..], &[0; 25]);
        let mut round = good.clone();
        round[place] = 3;
        assert!(Snapshot::decode(&round).is_none());
        round[place] = 2;
        assert!(Snapshot::decode(&round).is_none());
        let keyed = |key: &[u8]| [&round[..=place], key, &good[koios..]].concat();
        assert!(Snapshot::decode(&keyed(&[7; 31])).is_none());
        assert!(Snapshot::decode(&keyed(&[7; 32])).is_some());
        // Koios's day is read back as it was written.
        list.set_koios_day(KoiosDay {
            day: 20_000,
            asked: 7,
            rechecked: 3,
        });
        let back = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let back = List::restore(back, false, "preprod", NETWORK_PREPROD, MICROS).unwrap();
        assert_eq!(
            back.koios_day(),
            KoiosDay {
                day: 20_000,
                asked: 7,
                rechecked: 3,
            }
        );
        // A withdrawn Seedelf with no name, or none of its digests.
        let tail = place - 8 - (4 + 1 + 1 + 96 + 1 + WITHDRAWN_LEN);
        let mut nameless = good.clone();
        nameless[tail + 4] = 0;
        assert!(Snapshot::decode(&nameless).is_none());
        let mut none = good.clone();
        none[tail + 4 + 1 + 1 + 96] = 0;
        none.drain(tail + 4 + 1 + 1 + 96 + 1..place - 8);
        let none = Snapshot::decode(&none).unwrap();
        assert!(List::restore(none, true, "preprod", NETWORK_PREPROD, MICROS).is_none());
        let mut kind = good.clone();
        kind[first + 8] = 3;
        assert!(Snapshot::decode(&kind).is_none());
        let mut swapped = good.clone();
        swapped[first + 8] = REMOVAL;
        assert!(Snapshot::decode(&swapped).is_none());
        let mut order = good.clone();
        let (a, b) = (
            good[first..first + 8].to_vec(),
            good[second..second + 8].to_vec(),
        );
        order[first..first + 8].copy_from_slice(&b);
        order[second..second + 8].copy_from_slice(&a);
        assert!(Snapshot::decode(&order).is_none());
        let mut count = good.clone();
        count[17..21].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(Snapshot::decode(&count).is_none());
        // A certificate whose shape isn't this pool's, read back: nothing.
        let snapshot = Snapshot::decode(&good).unwrap();
        assert!(List::restore(snapshot, true, "mainnet", 0x01, MICROS).is_none());
        // One held twice, or a third for one Seedelf: never a save's.
        let twice = Snapshot {
            next: MICROS + 2,
            forgotten: MICROS - 1,
            entries: vec![
                (MICROS, Item::Certificate(shaped(1, 0, 0).into()), 0, None),
                (
                    MICROS + 1,
                    Item::Certificate(shaped(1, 0, 1).into()),
                    0,
                    None,
                ),
            ],
            withdrawn: vec![],
            withdrawn_file: vec![],
            forgets: 0,
            recheck: Recheck::default(),
            koios: KoiosDay::default(),
            unsaved: vec![],
        };
        assert!(List::restore(twice, true, "preprod", NETWORK_PREPROD, MICROS).is_none());
        let three = Snapshot {
            next: MICROS + 3,
            forgotten: MICROS - 1,
            entries: (0..3)
                .map(|i| {
                    (
                        MICROS + i,
                        Item::Certificate(shaped(1, i as u32, 0).into()),
                        0,
                        None,
                    )
                })
                .collect(),
            withdrawn: vec![],
            withdrawn_file: vec![],
            forgets: 0,
            recheck: Recheck::default(),
            koios: KoiosDay::default(),
            unsaved: vec![],
        };
        assert!(List::restore(three, true, "preprod", NETWORK_PREPROD, MICROS).is_none());
        // A withdrawn digest twice for one Seedelf: never a save's either.
        let register = [7u8; 96];
        let doubled = Snapshot {
            next: MICROS,
            forgotten: MICROS - 1,
            entries: vec![],
            withdrawn: vec![(vec![0x5e], register, vec![[1; 8], [1; 8]])],
            withdrawn_file: vec![],
            forgets: 0,
            recheck: Recheck::default(),
            koios: KoiosDay::default(),
            unsaved: vec![],
        };
        assert!(List::restore(doubled, true, "preprod", NETWORK_PREPROD, MICROS).is_none());
    }

    fn seedelf_of(bytes: &[u8]) -> [u8; 32] {
        Key::of(&check_shape(bytes, NETWORK_PREPROD, &POLICY).unwrap()).seedelf
    }

    fn digest(bytes: &[u8]) -> [u8; 32] {
        certificate::listing_digest("preprod", bytes)
    }

    /// Whether the certificate `bytes` was withdrawn (check 3′, by its
    /// Seedelf).
    fn was_withdrawn(list: &List, bytes: &[u8]) -> bool {
        list.withdrawn(&seedelf_of(bytes), &digest(bytes))
    }

    /// A withdrawn Seedelf's record in the cap: `shaped`'s 1-byte name and
    /// its register.
    const RECORD: usize = 1 + 1 + 96;

    /// Withdrawn digests count 8 bytes each against the cap, and their
    /// Seedelf's record once, and survive a snapshot with the Seedelf and
    /// register they name;
    /// `judge` forgets them only once the Seedelf has been found elsewhere
    /// three times in a row, a time it's found there starting the count
    /// again, and gives their bytes back.
    #[test]
    fn withdrawn_digests_count_against_the_cap_last_and_go_after_three_absences() {
        let mut list = List::new(MICROS);
        let (a, b) = (shaped(1, 1, 0), shaped(2, 1, 0));
        for bytes in [&a, &b] {
            listed(&mut list, bytes, CAP).unwrap();
        }
        assert!(list.withdraw(&digest(&a), DAY));
        assert_eq!(list.bytes(), 273 + 32 + RECORD + 8);
        // A cap of what's held now: no room for one more.
        let cap = list.bytes() + 272;
        assert_eq!(
            listed(&mut list, &shaped(3, 1, 0), cap),
            Err(Unlisted::Full)
        );
        let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let mut back = List::restore(snapshot, true, "preprod", NETWORK_PREPROD, MICROS).unwrap();
        assert_eq!(
            (back.withdrawals(), back.bytes()),
            (1, 273 + 32 + RECORD + 8)
        );
        assert_eq!(listed(&mut back, &a, CAP), Err(Unlisted::Withdrawn));
        // The withdrawn Seedelf is known by name and register, listed or not.
        let here = seedelf_of(&a);
        assert!(back.seedelfs().contains(&here));
        let (name, register) = back.seedelf(&here).unwrap();
        assert_eq!((name, &register[..]), (vec![1], &a[33..129]));
        // Found elsewhere twice, then there: kept, the count starts again.
        for (view, present) in [false, false, true, false, false].into_iter().enumerate() {
            assert_eq!(
                back.judge("preprod", &here, present, DAY, view as u64 + 1),
                0
            );
            assert!(was_withdrawn(&back, &a), "{present}");
        }
        // A third time in a row: forgotten, its 32 bytes back.
        back.changed = false;
        assert_eq!(back.judge("preprod", &here, false, DAY, 6), 0);
        assert!(!was_withdrawn(&back, &a) && back.changed);
        assert_eq!(back.bytes(), 273 + 32);
        assert!(!back.seedelfs().contains(&here));
        // A listed certificate found elsewhere goes at once, for a removal,
        // and its digest is kept as a withdrawal's is (55h's relay F2): its
        // bytes are never listed again while the Seedelf is there, though a
        // fresh posting is, and they go after three absences as the rest.
        assert_eq!(back.judge("preprod", &seedelf_of(&b), false, DAY, 7), 1);
        assert_eq!((back.withdrawals(), back.certificates()), (1, 0));
        // Two removals, and b's record and digest.
        assert_eq!(back.bytes(), 32 + 32 + RECORD + 8);
        assert_eq!(listed(&mut back, &b, CAP), Err(Unlisted::Withdrawn));
        let fresh = shaped(2, 1, 9);
        assert_eq!(listed(&mut back, &fresh, CAP), Ok(Listed::New));
        // Elsewhere again: the fresh one goes and is kept too; a third time,
        // both are forgotten.
        let there = seedelf_of(&b);
        assert_eq!(back.judge("preprod", &there, false, DAY, 8), 1);
        assert!(was_withdrawn(&back, &b) && was_withdrawn(&back, &fresh));
        assert_eq!(back.judge("preprod", &there, false, DAY, 9), 0);
        assert!(!was_withdrawn(&back, &b) && !was_withdrawn(&back, &fresh));
        assert_eq!(back.withdrawals(), 0);
    }

    /// Lists and withdraws `count` certificates of the Seedelf `seedelf` at
    /// its register, a fresh m_S each from `first`, 15 a week, as its name's
    /// most allows beside its register's record, each week's removals gone at
    /// the next (`compact`). The last week's day.
    fn withdrawn_weekly(list: &mut List, seedelf: u32, first: u32, count: u32) -> u32 {
        let mut day = DAY;
        for i in 0..count {
            if i > 0 && i % (MOST_FOR_A_NAME as u32 - 1) == 0 {
                day += REMOVALS_KEPT_DAYS + 1;
                list.compact(day);
            }
            let bytes = shaped(seedelf, first + i, 0);
            assert_eq!(listed(list, &bytes, CAP), Ok(Listed::New), "{i}");
            assert!(list.withdraw(&digest(&bytes), day));
        }
        day
    }

    /// At most 128 withdrawn for one Seedelf at one register, 15 a week for
    /// nine weeks: then no certificate is listed for it there, whatever its
    /// m_S or bytes, its name's removals gone, and every withdrawn one stays
    /// refused; another Seedelf, or the same at another register, is listed
    /// as ever.
    #[test]
    fn a_seedelf_withdrawn_too_often_at_its_register_takes_no_more() {
        let mut list = List::new(MICROS);
        let day = withdrawn_weekly(&mut list, 1, 0, MOST_WITHDRAWN as u32);
        list.compact(day + REMOVALS_KEPT_DAYS + 1);
        // Its removals gone, its name has its register's record alone.
        assert_eq!(list.named(&[1]), 1);
        assert!(list.too_often(&seedelf_of(&shaped(1, 0, 0))));
        assert_eq!(list.withdrawals(), MOST_WITHDRAWN);
        for bytes in [shaped(1, 999, 0), shaped(1, 0, 0), shaped(1, 0, 7)] {
            let refused = listed(&mut list, &bytes, CAP).unwrap_err();
            assert!(matches!(refused, Unlisted::TooOften | Unlisted::Withdrawn));
        }
        assert_eq!(
            listed(&mut list, &shaped(1, 999, 0), CAP),
            Err(Unlisted::TooOften)
        );
        assert_eq!(listed(&mut list, &shaped(2, 0, 0), CAP), Ok(Listed::New));
        // Each loop left a digest, 128 then no more, and the Seedelf's record
        // once; their removals have gone.
        assert_eq!(list.bytes(), 273 + MOST_WITHDRAWN * WITHDRAWN_LEN + RECORD);
        // Forgotten after three absences: the Seedelf at that register is
        // new again, as when it's moved.
        let key = seedelf_of(&shaped(1, 0, 0));
        for view in 0..ABSENT_TO_FORGET {
            list.judge("preprod", &key, false, DAY, u64::from(view) + 1);
        }
        assert!(!list.too_often(&key) && list.named(&[1]) == 0);
        assert_eq!(listed(&mut list, &shaped(1, 999, 0), CAP), Ok(Listed::New));
    }

    /// At most 16 entries name one Seedelf name, whatever their registers
    /// (55h's relay F1): its certificates listed, its removals, a
    /// withdrawal's and the chain check's, and each register it has a
    /// withdrawn record at, once. At 15 one more is listed and a second
    /// isn't, at its register or another, whatever its m_S; another name is
    /// listed as ever. The count goes down as its removals go, a week and a
    /// day on, and as its records are forgotten, never as its Seedelf moves;
    /// and it lasts through a restore, clean or not.
    #[test]
    fn a_name_has_at_most_16_entries_and_registers_until_they_go() {
        let mut list = List::new(MICROS);
        let name = 7u8;
        // Withdrawn 9 times over 3 registers, moved each third time: 9
        // removals and 3 records.
        for i in 0..9u32 {
            let bytes = shaped_at(name, 100 + i / 3, i, 0);
            assert_eq!(listed(&mut list, &bytes, CAP), Ok(Listed::New), "{i}");
            assert!(list.withdraw(&digest(&bytes), DAY));
        }
        assert_eq!(list.named(&[name]), 12);
        // Dropped by the chain check at a register of its own: a removal and
        // a record more.
        let dropped = shaped_at(name, 200, 0, 0);
        listed(&mut list, &dropped, CAP).unwrap();
        assert_eq!(
            list.judge("preprod", &seedelf_of(&dropped), false, DAY, 1),
            1
        );
        assert_eq!(list.named(&[name]), 14);
        // One listed: 15. One more, at another register: 16.
        listed(&mut list, &shaped_at(name, 300, 0, 0), CAP).unwrap();
        assert!(!list.name_too_often(&[name]));
        assert_eq!(
            listed(&mut list, &shaped_at(name, 301, 0, 0), CAP),
            Ok(Listed::New)
        );
        assert_eq!(list.named(&[name]), MOST_FOR_A_NAME);
        assert!(list.name_too_often(&[name]));
        // A second m_S at its register now, a fresh register, a fresh aux
        // after a withdrawal: each refused; held, it's "already" still.
        for bytes in [shaped_at(name, 301, 1, 0), shaped_at(name, 302, 0, 0)] {
            assert_eq!(listed(&mut list, &bytes, CAP), Err(Unlisted::TooOften));
        }
        assert_eq!(
            listed(&mut list, &shaped_at(name, 301, 0, 9), CAP),
            Ok(Listed::Already)
        );
        // Withdrawn, at a register of its own: its removal, and its record
        // one more.
        assert!(list.withdraw(&digest(&shaped_at(name, 301, 0, 0)), DAY + 1));
        assert_eq!(list.named(&[name]), MOST_FOR_A_NAME + 1);
        assert_eq!(
            listed(&mut list, &shaped_at(name, 301, 0, 9), CAP),
            Err(Unlisted::TooOften)
        );
        // Another name: listed as ever.
        assert_eq!(
            listed(&mut list, &shaped_at(8, 100, 0, 0), CAP),
            Ok(Listed::New)
        );
        // Its count lasts through a restore, clean or not: a removal's name
        // and a record's with them.
        for clean in [true, false] {
            let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
            let mut back =
                List::restore(snapshot, clean, "preprod", NETWORK_PREPROD, MICROS).unwrap();
            assert_eq!(back.named(&[name]), MOST_FOR_A_NAME + 1, "{clean}");
            assert_eq!(
                listed(&mut back, &shaped_at(name, 400, 0, 0), CAP),
                Err(Unlisted::TooOften)
            );
            // A week on, the removals of DAY go and the name has room: its 5
            // records, the removal of DAY + 1 and the one listed stay.
            assert_eq!(back.compact(DAY + REMOVALS_KEPT_DAYS + 1), 10);
            assert_eq!(back.named(&[name]), 7);
            assert_eq!(
                listed(&mut back, &shaped_at(name, 400, 0, 0), CAP),
                Ok(Listed::New)
            );
            assert_eq!(back.compact(DAY + REMOVALS_KEPT_DAYS + 2), 1);
            assert_eq!(back.named(&[name]), 7);
            // A record forgotten, its Seedelf found elsewhere three times,
            // counts no more.
            let left = seedelf_of(&shaped_at(name, 100, 0, 0));
            for view in 10..13 {
                assert_eq!(back.judge("preprod", &left, false, DAY + 9, view), 0);
            }
            assert_eq!(back.named(&[name]), 6);
        }
    }

    /// Removals stay a whole week: one made on a day goes on the eighth
    /// day after it, never the seventh, from the oldest, giving its bytes
    /// back; what's left is numbered again, so every cursor from before is
    /// one gap, whose reader reads the list again from the oldest and then
    /// reads on with none. Their days survive a snapshot.
    #[test]
    fn removals_stay_a_whole_week_and_every_older_cursor_is_then_one_gap() {
        let mut list = List::new(MICROS);
        for i in 0..4 {
            keep(&mut list, i, 0);
        }
        let before = list.page(None, PAGE_BYTES).cursor;
        list.withdraw(&digest(&shaped(0, 0, 0)), DAY);
        let between = list.page(Some(before), PAGE_BYTES).cursor;
        list.withdraw(&digest(&shaped(1, 0, 0)), DAY + 3);
        let after = list.page(Some(between), PAGE_BYTES).cursor;
        let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let mut list = List::restore(snapshot, true, "preprod", NETWORK_PREPROD, MICROS).unwrap();
        let bytes = list.bytes();
        // Seven days on, nothing goes: one made late on its day has stayed
        // only six whole days and a bit.
        assert_eq!(list.compact(DAY + 7), 0);
        assert_eq!(list.page(Some(before), PAGE_BYTES).flags, 0);
        // The eighth: the first goes.
        assert_eq!(list.compact(DAY + 8), 1);
        assert_eq!(list.bytes(), bytes - 32);
        for cursor in [before, between, after] {
            let page = list.page(Some(cursor), PAGE_BYTES);
            assert_eq!(
                (page.flags, ids(&page), removals(&page)),
                (GAP, vec![(2, 0), (3, 0)], vec![digest(&shaped(1, 0, 0))])
            );
            let on = list.page(Some(page.cursor), PAGE_BYTES);
            assert_eq!((on.flags, on.entries.len()), (0, 0));
        }
        // The second, a week and a day after its own.
        assert_eq!(list.compact(DAY + 3 + 7), 0);
        assert_eq!(list.compact(DAY + 3 + 8), 1);
        assert_eq!(list.certificates(), 2);
        assert_eq!(list.compact(DAY + 100), 0);
        assert!(removals(&list.page(None, PAGE_BYTES)).is_empty());
    }

    /// A wallet's read from `after`: page after page until none follows, its
    /// copy dropped at each gap, each removal taking out what it names,
    /// within `most` bytes a page when given (messaging's reserve). What it
    /// holds then, by (Seedelf, m_S) in the order read, the gaps it met, and
    /// the cursor it ends on. A read that takes more pages than the list
    /// could fill is stuck.
    fn read_through(
        list: &List,
        after: Option<u64>,
        most: Option<usize>,
    ) -> (Vec<(u32, u32)>, usize, u64) {
        let (mut after, mut held, mut gaps) = (after, Vec::<([u8; 32], (u32, u32))>::new(), 0);
        for _ in 0..=list.len() {
            let page = match most {
                Some(most) => list.page_within(after, most),
                None => list.page(after, PAGE_BYTES),
            };
            if page.flags & GAP != 0 {
                held.clear();
                gaps += 1;
            }
            for item in &page.entries {
                match item {
                    Item::Certificate(bytes) => held.push((
                        digest(bytes),
                        (
                            u32::from_be_bytes(bytes[33..37].try_into().unwrap()),
                            u32::from_be_bytes(bytes[129..133].try_into().unwrap()),
                        ),
                    )),
                    Item::Removal(gone) => held.retain(|(digest, _)| digest != gone),
                }
            }
            after = Some(page.cursor);
            if page.flags & MORE == 0 {
                return (
                    held.into_iter().map(|(_, id)| id).collect(),
                    gaps,
                    page.cursor,
                );
            }
        }
        panic!("a read from {after:?} is stuck");
    }

    /// 55c's review, H1: a list of many pages, compacted, or restored after
    /// a crash, is read from any cursor given out before, whole pages or
    /// the reserve's, to its end: one gap, then every page on, holding what
    /// the list holds; a reader who read up to the moment it was numbered
    /// again meets one gap too, and nothing after it.
    #[test]
    fn after_a_compaction_or_a_crash_every_older_cursor_reads_a_long_list_to_its_end() {
        let mut list = List::new(MICROS);
        // 600 certificates: more than two pages.
        for i in 0..600 {
            keep(&mut list, i, 0);
        }
        let stale = Some(MICROS + 10);
        let before = read_through(&list, None, None).2;
        assert!(list.withdraw(&digest(&shaped(599, 0, 0)), DAY));
        // Up to the moment before it's numbered again.
        let (_, gaps, latest) = read_through(&list, Some(before), None);
        assert_eq!(gaps, 0);
        let want: Vec<(u32, u32)> = (0..599).map(|i| (i, 0)).collect();
        assert_eq!(list.compact(DAY + 8), 1);
        let readers = |list: &List, cursors: &[Option<u64>]| {
            for &cursor in cursors {
                for most in [None, Some(16 * 1024), Some(400)] {
                    let (held, gaps, end) = read_through(list, cursor, most);
                    assert_eq!(held, want, "{cursor:?} {most:?}");
                    assert_eq!(gaps, usize::from(cursor.is_some()), "{cursor:?} {most:?}");
                    let on = list.page(Some(end), PAGE_BYTES);
                    assert_eq!((on.flags, on.entries.len()), (0, 0));
                }
            }
        };
        readers(&list, &[None, stale, Some(before), Some(latest)]);
        // Read to its end since: the same after a crash.
        let since = read_through(&list, Some(latest), None).2;
        let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let back = List::restore(
            snapshot,
            false,
            "preprod",
            NETWORK_PREPROD,
            MICROS + 60_000_000,
        )
        .unwrap();
        readers(
            &back,
            &[None, stale, Some(before), Some(latest), Some(since)],
        );
        assert!(back.page(None, PAGE_BYTES).cursor > since);
        // A clean restore numbers nothing again: a reader who'd read to the
        // end reads nothing new.
        let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let clean = List::restore(snapshot, true, "preprod", NETWORK_PREPROD, MICROS).unwrap();
        let on = clean.page(Some(since), PAGE_BYTES);
        assert_eq!((on.flags, on.entries.len()), (0, 0));
        // And its index follows: a renumbered certificate is still found,
        // withdrawn, and its Seedelf's two counted.
        let mut back = back;
        assert!(back.withdraw(&digest(&shaped(5, 0, 0)), DAY + 8));
        assert_eq!(keep(&mut back, 6, 0), Listed::Already);
        assert_eq!(keep(&mut back, 6, 1), Listed::New);
        assert_eq!(listed(&mut back, &shaped(6, 2, 0), CAP), Err(Unlisted::Two));
    }

    /// 127 withdrawn, over nine weeks: one more is listed, a second isn't,
    /// since it too could be withdrawn; so its withdrawn never pass 128.
    #[test]
    fn two_listed_at_127_withdrawn_never_make_129() {
        let mut list = List::new(MICROS);
        let day = withdrawn_weekly(&mut list, 1, 0, MOST_WITHDRAWN as u32 - 1);
        let day = day + REMOVALS_KEPT_DAYS + 1;
        list.compact(day);
        let key = seedelf_of(&shaped(1, 0, 0));
        assert!(!list.too_often(&key) && !list.name_too_often(&[1]));
        assert_eq!(listed(&mut list, &shaped(1, 500, 0), CAP), Ok(Listed::New));
        assert!(list.too_often(&key));
        assert_eq!(
            listed(&mut list, &shaped(1, 501, 0), CAP),
            Err(Unlisted::TooOften)
        );
        // Held, it's "already" still.
        assert_eq!(keep(&mut list, 1, 500), Listed::Already);
        assert!(list.withdraw(&digest(&shaped(1, 500, 0)), day));
        assert_eq!(list.withdrawals(), MOST_WITHDRAWN);
        assert_eq!(
            listed(&mut list, &shaped(1, 501, 0), CAP),
            Err(Unlisted::TooOften)
        );
    }

    /// An absence counts once a view: a view read again, the same tip's
    /// answer or a kept one, counts nothing more, so a source stuck on one
    /// tip forgets no withdrawn digest however often it's read.
    #[test]
    fn an_absence_counts_once_a_view_of_the_chain() {
        let mut list = List::new(MICROS);
        let a = shaped(1, 1, 0);
        listed(&mut list, &a, CAP).unwrap();
        assert!(list.withdraw(&digest(&a), DAY));
        let here = seedelf_of(&a);
        for _ in 0..10 {
            list.judge("preprod", &here, false, DAY, 7);
        }
        assert!(was_withdrawn(&list, &a));
        for _ in 0..10 {
            list.judge("preprod", &here, false, DAY, 8);
        }
        assert!(was_withdrawn(&list, &a));
        // Found there on another: the count starts again, and the view seen
        // before counts once more.
        list.judge("preprod", &here, true, DAY, 9);
        list.judge("preprod", &here, false, DAY, 8);
        list.judge("preprod", &here, false, DAY, 10);
        assert!(was_withdrawn(&list, &a));
        list.judge("preprod", &here, false, DAY, 11);
        assert!(!was_withdrawn(&list, &a));
        // The sweep's views count so too.
        let b = shaped(2, 1, 0);
        listed(&mut list, &b, CAP).unwrap();
        assert!(list.withdraw(&digest(&b), DAY));
        for view in [20, 20, 20, 21, 21] {
            list.sweep("preprod", DAY, view, 1, |_, _| false);
        }
        assert!(was_withdrawn(&list, &b));
        list.sweep("preprod", DAY, 22, 1, |_, _| false);
        assert!(!was_withdrawn(&list, &b));
    }

    /// A withdrawal whose save failed is put back: its digest no longer
    /// kept, and its certificate listed again after the removal, so a reader
    /// who read the removal reads it again and one from the oldest holds
    /// it. Not when its Seedelf has two again: it stays unsaved, for the
    /// next save. One a save holds stands (round 3's R-C).
    #[test]
    fn a_withdrawal_put_back_lists_its_certificate_again_after_its_removal() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 1);
        keep(&mut list, 2, 0);
        let read = list.page(None, PAGE_BYTES).cursor;
        let bytes = Bytes::from(shaped(1, 1, 0));
        let gone = digest(&bytes);
        assert!(list.withdraw(&gone, DAY));
        // Taken, unsaved: its certificate is the one it took.
        assert_eq!(list.pending(&gone), Some(bytes.clone()));
        assert!(!list.withdrawal_saved(&seedelf_of(&bytes), &gone));
        let removal = list.page(Some(read), PAGE_BYTES);
        assert_eq!(removals(&removal), vec![gone]);
        let unsaved = list.snapshot().unsaved().to_vec();
        assert_eq!(unsaved, vec![gone]);
        list.not_saved("preprod", &unsaved);
        assert!(!was_withdrawn(&list, &bytes) && list.pending(&gone).is_none());
        assert_eq!(list.certificate(&gone), Some(bytes.clone()));
        // Its removal's bytes stay until it goes; its record goes with its
        // last digest.
        assert_eq!(list.bytes(), 2 * 273 + 32);
        let page = list.page(Some(removal.cursor), PAGE_BYTES);
        assert_eq!((page.flags, ids(&page)), (0, vec![(1, 1)]));
        assert_eq!(
            list.page(Some(read), PAGE_BYTES)
                .entries
                .iter()
                .map(Item::kind)
                .collect::<Vec<_>>(),
            [REMOVAL, CERTIFICATE]
        );
        assert_eq!(read_through(&list, None, None).0, vec![(2, 0), (1, 1)]);
        assert_eq!(keep(&mut list, 1, 1), Listed::Already);
        // Withdrawn again; then its Seedelf lists two more, and it can't
        // come back: the withdrawal stays unsaved until a save holds it.
        assert!(list.withdraw(&gone, DAY));
        keep(&mut list, 1, 2);
        keep(&mut list, 1, 3);
        let unsaved = list.snapshot().unsaved().to_vec();
        list.not_saved("preprod", &unsaved);
        assert!(was_withdrawn(&list, &bytes) && list.certificate(&gone).is_none());
        assert_eq!(list.pending(&gone), Some(bytes.clone()));
        list.saved(&unsaved);
        assert!(list.withdrawal_saved(&seedelf_of(&bytes), &gone));
        assert!(list.pending(&gone).is_none());
        // A withdrawal taken after a snapshot isn't settled by its save.
        keep(&mut list, 2, 1);
        let snapshot = list.snapshot();
        let later = digest(&shaped(2, 1, 0));
        assert!(list.withdraw(&later, DAY));
        list.saved(snapshot.unsaved());
        assert!(list.pending(&later).is_some());
    }

    /// The re-check walks the Seedelfs the list knows by key, smallest
    /// first, and its place is saved with the list, clean or not.
    #[test]
    fn the_rechecks_place_is_saved_with_the_list() {
        let mut list = List::new(MICROS);
        for i in 0..3 {
            keep(&mut list, i, 0);
        }
        let mut keys: Vec<[u8; 32]> = (0..3).map(|i| seedelf_of(&shaped(i, 0, 0))).collect();
        keys.sort();
        assert_eq!(list.seedelf_after(None), Some(keys[0]));
        assert_eq!(list.seedelf_after(Some(&keys[0])), Some(keys[1]));
        assert_eq!(list.seedelf_after(Some(&keys[2])), None);
        // A withdrawn Seedelf, listed no more, is walked too.
        let mut walked = vec![];
        let withdrawn = shaped(9, 0, 0);
        listed(&mut list, &withdrawn, CAP).unwrap();
        list.withdraw(&digest(&withdrawn), DAY);
        let mut at = None;
        while let Some(key) = list.seedelf_after(at.as_ref()) {
            walked.push(key);
            at = Some(key);
        }
        assert_eq!(walked.len(), 4);
        assert!(walked.contains(&seedelf_of(&withdrawn)));
        for place in [
            Recheck::default(),
            Recheck {
                began: 1_800_000_000,
                at: RoundAt::Start,
            },
            Recheck {
                began: 1_800_000_000,
                at: RoundAt::After(keys[1]),
            },
        ] {
            list.changed = false;
            list.set_recheck(place);
            assert_eq!(list.changed, place != Recheck::default());
            let bytes = list.snapshot().encode();
            for clean in [true, false] {
                let snapshot = Snapshot::decode(&bytes).unwrap();
                let back =
                    List::restore(snapshot, clean, "preprod", NETWORK_PREPROD, MICROS).unwrap();
                assert_eq!(back.recheck(), place);
            }
        }
    }

    /// The sweep judges every Seedelf the list knows at once: what isn't
    /// there on two views in a row goes, each for a removal entry in the
    /// list's order, and the rest stay.
    #[test]
    fn the_sweep_drops_what_isnt_there_for_removals_in_order() {
        let mut list = List::new(MICROS);
        for i in 0..6 {
            keep(&mut list, i, 0);
        }
        let read = list.page(None, PAGE_BYTES).cursor;
        let odd = |register: &[u8; 96]| register[3] % 2 == 1;
        let passes = list.passes;
        assert_eq!(
            list.sweep("preprod", DAY, 1, 1, |_, register| !odd(register)),
            0
        );
        assert_eq!(list.passes, passes);
        assert_eq!(
            list.sweep("preprod", DAY, 2, 2, |_, register| !odd(register)),
            3
        );
        // Taken out in one pass, however many go.
        assert_eq!(list.passes, passes + 1);
        assert_eq!(list.certificates(), 3);
        let page = list.page(Some(read), PAGE_BYTES);
        let mut gone = removals(&page);
        gone.sort();
        let mut expected: Vec<[u8; 32]> = [1, 3, 5].map(|i| digest(&shaped(i, 0, 0))).to_vec();
        expected.sort();
        assert_eq!((ids(&page), gone), (vec![], expected));
        assert_eq!(
            ids(&list.page(None, PAGE_BYTES)),
            vec![(0, 0), (2, 0), (4, 0)]
        );
        assert_eq!(list.sweep("preprod", DAY, 3, 3, |_, _| true), 0);
        assert_eq!(list.passes, passes + 1);
    }

    /// The withdrawn file holds the list's withdrawn records as its snapshot
    /// does, and a list that takes it in holds them again, the certificates
    /// listed under them taken out; a file that isn't one is refused whole.
    #[test]
    fn the_withdrawn_file_round_trips_and_refuses_what_isnt_one() {
        let mut list = List::new(MICROS);
        for i in 0..3 {
            keep(&mut list, i, 0);
        }
        for i in 0..2 {
            assert!(list.withdraw(&digest(&shaped(i, 0, 0)), DAY));
        }
        let file = list.withdrawals_file();
        assert_eq!(file, list.snapshot().withdrawals_file());
        // Into a list that still lists all three, as a crash before the
        // list's save leaves it: the two go, and their digests are kept.
        let mut before = List::new(MICROS);
        for i in 0..3 {
            keep(&mut before, i, 0);
        }
        let read = before.page(None, PAGE_BYTES).cursor;
        assert_eq!(
            before.adopt("preprod", Withdrawals::decode(&file).unwrap(), DAY),
            2
        );
        assert_eq!((before.certificates(), before.withdrawals()), (1, 2));
        assert_eq!(removals(&before.page(Some(read), PAGE_BYTES)).len(), 2);
        assert_eq!(before.withdrawals_file(), file);
        // Taken in again: nothing more.
        assert_eq!(
            before.adopt("preprod", Withdrawals::decode(&file).unwrap(), DAY),
            0
        );
        assert_eq!(before.withdrawals(), 2);
        // An empty one, and what isn't one.
        let empty = List::new(MICROS).withdrawals_file();
        assert_eq!(empty, [WITHDRAWN_FILE_VERSION, 0, 0, 0, 0]);
        assert!(Withdrawals::decode(&empty).is_some());
        let record = |name: &[u8], digests: &[[u8; 8]]| {
            let mut out = vec![name.len() as u8];
            out.extend_from_slice(name);
            out.extend_from_slice(&[7; 96]);
            out.push(digests.len() as u8);
            digests.iter().for_each(|d| out.extend_from_slice(d));
            out
        };
        let file_of = |version: u8, records: &[Vec<u8>]| {
            let mut out = vec![version];
            out.extend_from_slice(&(records.len() as u32).to_be_bytes());
            records.iter().for_each(|r| out.extend_from_slice(r));
            out
        };
        let one = record(b"a", &[[1; 8]]);
        assert!(Withdrawals::decode(&file_of(1, std::slice::from_ref(&one))).is_some());
        let most: Vec<[u8; 8]> = (0..=u8::MAX).map(|i| [i; 8]).collect();
        assert!(Withdrawals::decode(&file_of(1, &[record(b"a", &most[1..])])).is_some());
        for bad in [
            file_of(2, std::slice::from_ref(&one)),
            file_of(1, &[record(b"a", &[])]),
            file_of(1, &[record(b"", &[[1; 8]])]),
            file_of(1, &[record(&[b'a'; 33], &[[1; 8]])]),
            file_of(1, &[record(b"a", &[[1; 8], [1; 8]])]),
            file_of(1, &[one.clone(), record(b"a", &[[2; 8]])]),
            [file_of(1, std::slice::from_ref(&one)), vec![0]].concat(),
            file_of(1, std::slice::from_ref(&one))[..10].to_vec(),
            vec![],
        ] {
            assert!(Withdrawals::decode(&bad).is_none(), "{bad:?}");
        }
    }

    /// A withdrawn record the sweep forgets stays in the withdrawn file until
    /// a write of the list's own file holds the forget, and goes from it then
    /// (56f's review): until then the list's file on disk may still list the
    /// certificate it withdrew.
    #[test]
    fn a_forgotten_record_stays_in_the_withdrawn_file_until_the_lists_is_written() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 0);
        assert!(list.withdraw(&digest(&shaped(1, 0, 0)), DAY));
        let held = list.withdrawals_file();
        for view in 1..=ABSENT_TO_FORGET as u64 {
            list.sweep("preprod", DAY, view, view as i64, |_, _| false);
        }
        assert_eq!(list.withdrawals(), 0);
        assert_eq!(list.withdrawals_file(), held);
        // A snapshot whose write failed settles nothing.
        let first = list.snapshot();
        assert_eq!(first.forgets(), 1);
        assert_eq!(first.withdrawals_file(), held);
        // One whose write held it does.
        list.list_saved(first.forgets());
        assert_eq!(
            list.withdrawals_file(),
            List::new(MICROS).withdrawals_file()
        );
    }

    /// A doubt ends where the Seedelf is found at its register: on a view
    /// that holds it, or at a listing of another of its certificates, whose
    /// chain check just found it there. Then only a second view in a row
    /// away drops what it holds.
    #[test]
    fn a_doubt_ends_at_a_view_that_holds_the_seedelf_or_a_listing() {
        let mut list = List::new(MICROS);
        keep(&mut list, 1, 0);
        assert_eq!(list.sweep("preprod", DAY, 1, 1, |_, _| false), 0);
        // Listed again, another m_S: its chain check found it there.
        assert_eq!(keep(&mut list, 1, 1), Listed::New);
        assert_eq!(list.sweep("preprod", DAY, 2, 2, |_, _| false), 0);
        assert_eq!(list.sweep("preprod", DAY, 3, 3, |_, _| false), 2);
        // Withdrawn or dropped, a Seedelf's doubt goes with its listings.
        keep(&mut list, 2, 0);
        assert_eq!(list.sweep("preprod", DAY, 4, 4, |_, _| false), 0);
        assert!(list.withdraw(&digest(&shaped(2, 0, 0)), DAY));
        assert!(list.doubted.is_empty());
        keep(&mut list, 2, 1);
        assert_eq!(list.sweep("preprod", DAY, 5, 5, |_, _| false), 0);
        assert_eq!(list.sweep("preprod", DAY, 6, 6, |_, _| false), 1);
    }

    /// An `already` names the bytes held: another posting of the same
    /// listing, a fresh aux, is other bytes.
    #[test]
    fn the_certificate_held_for_a_listing_is_found_by_its_key() {
        let mut list = List::new(MICROS);
        let (first, fresh) = (shaped(1, 1, 0), shaped(1, 1, 9));
        listed(&mut list, &first, CAP).unwrap();
        let key = Key::of(&check_shape(&fresh, NETWORK_PREPROD, &POLICY).unwrap());
        assert_eq!(list.held(&key).unwrap(), first);
        assert!(
            list.held(&Key::of(
                &check_shape(&shaped(1, 2, 0), NETWORK_PREPROD, &POLICY).unwrap()
            ))
            .is_none()
        );
    }

    /// A restore never cuts a list to its cap: a cap lowered since refuses
    /// what comes next, and pushes out nothing held.
    #[test]
    fn a_restore_past_the_cap_keeps_everything_and_refuses_the_next() {
        let mut list = List::new(MICROS);
        for i in 0..4 {
            keep(&mut list, i, 0);
        }
        let snapshot = Snapshot::decode(&list.snapshot().encode()).unwrap();
        let mut back = List::restore(snapshot, true, "preprod", NETWORK_PREPROD, MICROS).unwrap();
        assert_eq!(back.certificates(), 4);
        assert_eq!(
            listed(&mut back, &shaped(9, 0, 0), 273),
            Err(Unlisted::Full)
        );
        assert_eq!(back.certificates(), 4);
    }

    #[test]
    fn a_page_is_its_header_then_its_entries() {
        let page = Page {
            flags: MORE | GAP,
            cursor: 0x0102_0304_0506_0708,
            entries: vec![
                Item::Certificate(Bytes::from_static(&[9; 3])),
                Item::Removal([7; 32]),
            ],
        };
        let bytes = encode(&page, 16);
        assert_eq!(
            bytes,
            [
                &[1, 3, 1, 2, 3, 4, 5, 6, 7, 8, 16, 0, 2][..],
                &[1, 0, 3, 9, 9, 9],
                &[2, 0, 32],
                &[7; 32],
            ]
            .concat()
        );
        assert_eq!(bytes.len(), PAGE_HEADER + 2 * FRAME_LEN + 3 + 32);
        let empty = Page {
            flags: 0,
            cursor: 0,
            entries: vec![],
        };
        assert_eq!(encode(&empty, 0).len(), PAGE_HEADER);
    }

    /// In messaging's reserve, a page is never longer than the reserve
    /// sends, its framing counted, and the pages hold every entry once.
    #[test]
    fn a_page_in_the_reserve_is_never_longer_than_the_reserve_sends() {
        let mut list = List::new(MICROS);
        for i in 0..300 {
            keep(&mut list, i, 0);
        }
        for most in [400, 1024, 16 * 1024, 64 * 1024, 70 * 1024, 1 << 20] {
            let page = list.page_within(None, most);
            let len = encode(&page, 0).len();
            assert!(
                len <= most.max(PAGE_HEADER + FRAME_LEN + 273),
                "{most}: {len}"
            );
            assert_eq!(page.flags, MORE, "{most}");
            assert!(page.entries.len() * 273 <= PAGE_BYTES, "{most}");
        }
        let (mut after, mut seen) = (None, vec![]);
        loop {
            let page = list.page_within(after, 16 * 1024);
            assert!(encode(&page, 0).len() <= 16 * 1024);
            seen.extend(ids(&page));
            after = Some(page.cursor);
            if page.flags & MORE == 0 {
                break;
            }
        }
        assert_eq!(seen, (0..300).map(|i| (i, 0)).collect::<Vec<_>>());
    }

    /// A measure, not a test (56f): a list at mainnet's cap, 64 MiB of
    /// 276-byte certificates, each a Seedelf of its own with a 4-byte name,
    /// and what the relay does to it whole: the process's resident memory
    /// it takes, a sweep that finds every Seedelf there (under the list's
    /// lock), the minute's save (its snapshot under the lock, its encoding,
    /// and a write synced to disk), and the withdrawn file's with 2,000
    /// withdrawn. Run alone, in release:
    /// `cargo test --release --locked --lib -- --ignored --nocapture a_list_at_mainnets_cap`.
    #[test]
    #[ignore = "a measure, run alone in release"]
    fn a_list_at_mainnets_cap() {
        use std::io::Write;
        use std::time::Instant;
        fn resident() -> usize {
            let statm = std::fs::read_to_string("/proc/self/statm").unwrap();
            statm
                .split_whitespace()
                .nth(1)
                .unwrap()
                .parse::<usize>()
                .unwrap()
                * 4096
        }
        fn long(i: u32) -> Vec<u8> {
            let short = shaped_at(0, i, i, i);
            let mut bytes = short[..32].to_vec();
            bytes[31] = 4;
            bytes.extend_from_slice(&i.to_be_bytes());
            bytes.extend_from_slice(&short[33..]);
            bytes
        }
        fn synced(bytes: &[u8]) -> std::time::Duration {
            let path =
                std::env::temp_dir().join(format!("seedelf-list-measure-{}", std::process::id()));
            let t = Instant::now();
            let mut file = std::fs::File::create(&path).unwrap();
            file.write_all(bytes).unwrap();
            file.sync_all().unwrap();
            let took = t.elapsed();
            std::fs::remove_file(&path).unwrap();
            took
        }
        let cap = 64 << 20;
        let before = resident();
        let mut list = List::new(MICROS);
        let mut i = 0u32;
        loop {
            match listed(&mut list, &long(i), cap) {
                Ok(Listed::New) => i += 1,
                Err(Unlisted::Full) => break,
                other => panic!("{other:?}"),
            }
        }
        let filled = resident();
        let t = Instant::now();
        assert_eq!(list.sweep("preprod", DAY, 1, 1, |_, _| true), 0);
        let sweep = t.elapsed();
        let t = Instant::now();
        let snapshot = list.snapshot();
        let snap = t.elapsed();
        let t = Instant::now();
        let encoded = snapshot.encode();
        let encode = t.elapsed();
        drop(snapshot);
        let write = synced(&encoded);
        for n in 0..2000 {
            assert!(list.withdraw(&certificate::listing_digest("preprod", &long(n)), DAY));
        }
        let t = Instant::now();
        let withdrawn = list.withdrawals_file();
        let withdrawn_encode = t.elapsed();
        let withdrawn_write = synced(&withdrawn);
        println!(
            "{i} certificates, {} counted bytes; resident {} MiB more ({} bytes a certificate); \
             a sweep {sweep:?}; the save's snapshot {snap:?} under the lock, encoded {encode:?}, \
             {} MiB written and synced {write:?}; the withdrawn file of 2,000: {} bytes, \
             encoded {withdrawn_encode:?}, written and synced {withdrawn_write:?}",
            list.bytes(),
            (filled - before) >> 20,
            (filled - before) / i as usize,
            encoded.len() >> 20,
            withdrawn.len(),
        );
    }

    /// A list that takes in a withdrawn file counts as the list that withdrew
    /// them: bytes, each name's count, certificates, withdrawals (56f's
    /// review).
    #[test]
    fn adopt_counts_as_the_withdrawals_did() {
        let fill = |list: &mut List| {
            for i in 0..3 {
                keep(list, i, 0);
            }
            keep(list, 0, 1);
        };
        let mut list = List::new(MICROS);
        fill(&mut list);
        assert!(list.withdraw(&digest(&shaped(0, 0, 0)), DAY));
        assert!(list.withdraw(&digest(&shaped(1, 0, 0)), DAY));
        let file = list.withdrawals_file();
        let mut before = List::new(MICROS);
        fill(&mut before);
        assert_eq!(
            before.adopt("preprod", Withdrawals::decode(&file).unwrap(), DAY),
            2
        );
        assert_eq!(before.bytes(), list.bytes());
        for i in 0..3u8 {
            assert_eq!(before.named(&[i]), list.named(&[i]), "name {i}");
        }
        assert_eq!(before.certificates(), list.certificates());
        assert_eq!(before.withdrawals(), list.withdrawals());
        assert_eq!(before.len(), list.len());
        assert_eq!(
            before.too_often(&seedelf_of(&shaped(0, 0, 0))),
            list.too_often(&seedelf_of(&shaped(0, 0, 0)))
        );
        // And what it saves restores.
        let bytes = before.snapshot().encode();
        let back = List::restore(
            Snapshot::decode(&bytes).unwrap(),
            false,
            "preprod",
            NETWORK_PREPROD,
            MICROS,
        )
        .unwrap();
        assert_eq!(back.withdrawals(), 2);
        assert_eq!(back.bytes(), list.bytes());
    }
}
