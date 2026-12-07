// Which of the wallet's Seedelfs take first messages (the 1.10.0 gate's W8).
// A handle is a (name, register) pair the user turned on by its own switch,
// one this browser minted included (the 55h gate's W8: none takes first
// messages by itself), never a Seedelf merely found under the key; a pair this
// browser put a Seedelf under when it minted it is its own to show. Anyone can mint a Seedelf under a register that is the sum of
// two of a wallet's own: the wallet's scan owns it exactly when both are its,
// so a reply at it, or showing it, would tell the minter that the two are one
// wallet's. No chain read for any of it.
import { describe, expect, it } from "vitest";

import { NoCertificate } from "../src/background/messaging";
import { SESSION_MINT } from "../src/background/mint";
import { mintedAt, rememberMint, rememberRegister } from "../src/background/minted-by";
import { PRIVATE_PREFIX } from "../src/background/private-store";
import type { RegisterHex } from "../src/background/chain";
import type { TxDetail } from "../src/shared/rpc";
import { accountMintPreprod, testBalances } from "./fakes";
import {
  ALICE_SEEDELF,
  another,
  BOB_SEEDELF,
  CAROL_SEEDELF,
  clock,
  cursorOf,
  type Directory,
  fakeRelay,
  type FakeRelay,
  listed,
  loadTestWasm,
  pair,
  party,
  type Party,
  PASSWORD,
  phrase,
  records,
  synced,
  talking,
  texts,
  turnOn,
  turns,
} from "./messaging-harness";

/** A Seedelf someone else minted, its name ("planted"). */
const PLANTED = "5eed0e1f00" + "706c616e746564";

const requestsOf = async (p: Awaited<ReturnType<typeof pair>>["bob"]) =>
  (await p.messaging.overview("preprod")).requests.map((r) => r.cid).sort();

// Each test bounded: one that fails mid-take fails here, never hangs the run.
describe("which Seedelfs take first messages (W8)", { timeout: 30_000 }, () => {
  it("takes no first message at a Seedelf under the key that this browser didn't make, and lists it, off (reveal#1, first-contact#3, assumptions-vs-code#3, spec-cryptanalysis#6)", async () => {
    const { relay, directory, alice, bob } = await pair();
    // A Seedelf someone else minted under a register of Bob's key: to his wallet, a sum of two of its registers looks
    // like any other.
    const planted = await another(bob);
    bob.own.push({ name: PLANTED, register: planted });
    directory.set(PLANTED, planted);
    await synced(bob);
    // Its certificate on the list, which no wallet of Bob's posts (it takes none, chunk 55's 55e), so a writer can write
    // to it at all: the take's refusal is what's held here.
    await listed(relay, bob, PLANTED, planted);
    const cid = await alice.messaging.start("preprod", PLANTED, "who holds this one?");
    await alice.messaging.whenIdle();
    bob.changed.length = 0;
    bob.trace.length = 0;
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([]);
    expect(JSON.stringify(await records(bob))).not.toContain(cid);
    expect(bob.changed).toEqual([]);
    expect(bob.trace.filter((s) => /^(POST|chain)/.test(s))).toEqual([]);
    // The page lists both, each with its switch: the one this browser made on, the other off.
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([
      { name: BOB_SEEDELF, register: bob.own[0]!.register, on: true },
      { name: PLANTED, register: planted, on: false },
    ]);
  });

  it("takes first messages at a Seedelf the user turns on, and none at one turned off, this browser's own included", async () => {
    const { directory, alice, bob } = await pair();
    const planted = await another(bob);
    bob.own.push({ name: PLANTED, register: planted });
    directory.set(PLANTED, planted);
    await synced(bob);
    // On, as the kept view shows it now.
    await bob.messaging.answerAt("preprod", PLANTED, planted, true);
    const toPlanted = await alice.messaging.start("preprod", PLANTED, "now you take them");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([toPlanted]);
    // Off, the one this browser made: no more first messages at it, and what began there stays.
    const before = await alice.messaging.start("preprod", BOB_SEEDELF, "before it's off");
    await alice.messaging.whenIdle();
    await synced(bob);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    // Its certificate withdrawn at the turn-off (chunk 55's call 9): a writer's next read of the list finds none.
    await expect(alice.messaging.start("preprod", BOB_SEEDELF, "after it's off")).rejects.toThrow(NoCertificate);
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([toPlanted, before].sort());
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([
      { name: BOB_SEEDELF, register: bob.own[0]!.register, on: false },
      { name: PLANTED, register: planted, on: true },
    ]);
    // Only a Seedelf the kept view has, at the register it has it: a stale page's press changes nothing.
    await expect(bob.messaging.answerAt("preprod", PLANTED, await another(bob), true)).rejects.toThrow(/isn't this wallet's/);
    expect(bob.trace.filter((s) => s.startsWith("chain"))).toEqual([]);
  });

  it("takes first messages at none of a restored wallet's Seedelfs until the user turns them on", async () => {
    const relay = fakeRelay(clock);
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    // Bob's phrase restored in this browser: his Seedelf is in the contract, minted in another.
    const bob = await party(24, relay, directory);
    const register = await another(bob);
    bob.own.push({ name: BOB_SEEDELF, register });
    directory.set(BOB_SEEDELF, register);
    // Its certificate on the list, posted by the browser it was minted in.
    await listed(relay, bob, BOB_SEEDELF, register);
    await turnOn(alice, bob);
    const first = await alice.messaging.start("preprod", BOB_SEEDELF, "anyone there?");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([]);
    // Off here, its own certificate listed all the same: its row says so (the 55h gate's W3).
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: false, listed: true }]);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "and now?");
    await alice.messaging.whenIdle();
    await synced(bob);
    // Turned on, the pool is read again from its oldest (W12): the first message that came while it was off is taken.
    expect(await requestsOf(bob)).toEqual([first, second].sort());
  });

  it("stops taking first messages at a Seedelf once the kept view has it at another register, or not at all, and keeps what began there", async () => {
    const { directory, alice, bob } = await pair();
    const first = await alice.messaging.start("preprod", BOB_SEEDELF, "to your Seedelf");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([first]);
    // Locked again under another register of Bob's key: the kept view says so, Alice's lookup still the old one.
    bob.own.splice(0, 1, { name: BOB_SEEDELF, register: await another(bob) });
    await alice.messaging.start("preprod", BOB_SEEDELF, "to its old register");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([first]);
    // Gone from the contract: none either.
    bob.own.length = 0;
    await alice.messaging.start("preprod", BOB_SEEDELF, "and now it's gone");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([first]);
    expect(directory.size).toBeGreaterThan(0);
  });

  it("offers to show only a Seedelf that takes messages, and reveal() refuses any other, by its register", async () => {
    const { directory, alice, bob } = await pair();
    const planted = await another(alice);
    alice.own.push({ name: PLANTED, register: planted });
    directory.set(PLANTED, planted);
    const cid = await talking(alice, bob);
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
    await expect(alice.messaging.reveal("preprod", cid, PLANTED)).rejects.toThrow(/isn't this wallet's/);
    // Alice's own, at a register other than the one this browser put it under: a read that finds it so is refused.
    alice.own.splice(0, 1, { name: ALICE_SEEDELF, register: await another(alice) });
    await expect(alice.messaging.reveal("preprod", cid, ALICE_SEEDELF)).rejects.toThrow(/isn't this wallet's/);
    expect(await texts(alice, cid)).toEqual(["out:hello Bob", "in:hi Alice"]);
  });

  it("shows a Seedelf only while it has a certificate: one whose first messages the user turned off had it withdrawn (chunk 55's call 9)", async () => {
    const { alice, bob } = await pair();
    const cid = await talking(alice, bob);
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
    // Turned off: its certificate withdrawn from the list, so a reveal of it could never verify (protocol.md §21.8).
    await alice.messaging.answerAt("preprod", ALICE_SEEDELF, alice.own[0]!.register, false);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toBeUndefined();
    // Her last one off, so Messages are off: the press is refused before anything is asked, as a first message's is.
    await expect(alice.messaging.reveal("preprod", cid, ALICE_SEEDELF)).rejects.toThrow("Turn on one of your Seedelfs to use Messages.");
    // On again: a certificate made and posted, and it's shown, and verifies at the reader's press.
    await alice.messaging.answerAt("preprod", ALICE_SEEDELF, alice.own[0]!.register, true);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    await synced(bob);
    await bob.messaging.checkReveals("preprod", cid);
    expect((await bob.messaging.thread("preprod", cid)).conversation.revealed?.name).toBe(ALICE_SEEDELF);
  });
});

describe("which Seedelfs take first messages, over time (W12)", { timeout: 30_000 }, () => {
  it("drops a pair only when a kept view that showed it no longer does: never on an absent view, nor one older than the mint (handles-lifecycle#1)", async () => {
    const { alice, bob } = await pair();
    // (a) Minted here, then locked; a first message comes while locked; the unlock has no view kept.
    await bob.wallet.lock();
    const whileLocked = await alice.messaging.start("preprod", BOB_SEEDELF, "while you were away");
    await alice.messaging.whenIdle();
    await bob.wallet.unlock(PASSWORD);
    bob.keptView = false;
    bob.restart();
    await bob.messaging.syncAll(["preprod"]);
    await bob.messaging.whenIdle();
    expect(await requestsOf(bob)).toEqual([whileLocked]);
    // (c) Locked and unlocked again with no view: nothing dropped.
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    bob.restart();
    const again = await alice.messaging.start("preprod", BOB_SEEDELF, "and again");
    await alice.messaging.whenIdle();
    await bob.messaging.syncAll(["preprod"]);
    await bob.messaging.whenIdle();
    expect(await requestsOf(bob)).toEqual([whileLocked, again].sort());
    // (b) A view that shows it, then one that doesn't: its pair is gone.
    bob.keptView = true;
    await synced(bob);
    bob.own.length = 0;
    const gone = await alice.messaging.start("preprod", BOB_SEEDELF, "after it moved");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([whileLocked, again].sort());
    expect(JSON.stringify(await records(bob))).not.toContain(gone);
  });

  it("takes no first message at a Seedelf minted here until its own switch is on, which waits for a view that shows it (handles-lifecycle#1 d, #2; the 55h gate's W8)", async () => {
    const { directory, alice, bob } = await pair();
    // Minted here a moment ago: the kept view, read before, doesn't have it.
    const SECOND = BOB_SEEDELF + "32";
    const second = await another(bob);
    bob.kept = [...bob.own];
    await rememberRegister(bob.store, "preprod", SECOND, second);
    bob.own.push({ name: SECOND, register: second });
    directory.set(SECOND, second);
    // Listed at no mint (W8): the take's look at the Seedelfs and the syncs after it post nothing for it.
    await synced(bob);
    await synced(bob);
    await expect(alice.messaging.start("preprod", SECOND, "already?")).rejects.toThrow(NoCertificate);
    // Nor turned on before a view shows it at that register.
    await expect(bob.messaging.answerAt("preprod", SECOND, second, true)).rejects.toThrow(/isn't this wallet's/);
    // The view shows it: turned on, listed at the press, and a first message to it taken.
    bob.kept = undefined;
    await bob.messaging.answerAt("preprod", SECOND, second, true);
    await bob.messaging.whenIdle();
    const cid = await alice.messaging.start("preprod", SECOND, "to your new Seedelf");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([cid]);
  });

  it("adopts a Seedelf minted here before 1.10.0, at the register the first kept view shows, off until its switch is on (handles-lifecycle#4)", async () => {
    const relay = fakeRelay(clock);
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    // Bob minted his Seedelf here with 1.9: who paid is kept (mintedBy), its register isn't (mintedAt is new).
    const bob = await party(24, relay, directory);
    const register = await another(bob);
    bob.own.push({ name: BOB_SEEDELF, register });
    directory.set(BOB_SEEDELF, register);
    await rememberMint(bob.store, "preprod", BOB_SEEDELF, "account", 0);
    await turnOn(alice);
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    // Made here, its own to show; off, as every Seedelf is until its own switch is turned on (the 55h gate's W8).
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: false }]);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await bob.messaging.whenIdle();
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: true }]);
    const cid = await alice.messaging.start("preprod", BOB_SEEDELF, "an old friend");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([cid]);
    // Once: a name kept later without its register (a 1.10 mint whose pair couldn't be written) isn't adopted.
    const LATER = BOB_SEEDELF + "33";
    const later = await another(bob);
    bob.own.push({ name: LATER, register: later });
    await rememberMint(bob.store, "preprod", LATER, "account", 0);
    await synced(bob);
    expect((await bob.messaging.overview("preprod")).seedelfs).toContainEqual({ name: LATER, register: later, on: false });
  });

  it("reads the pool again from its oldest when the user turns a Seedelf on: the first messages to it still there are taken (two-browsers#2)", async () => {
    const relay = fakeRelay(clock);
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    // Bob's phrase restored here: his Seedelf takes no first message until he turns it on.
    const bob = await party(24, relay, directory);
    const register = await another(bob);
    bob.own.push({ name: BOB_SEEDELF, register });
    directory.set(BOB_SEEDELF, register);
    // Its certificate on the list, posted by the browser it was minted in.
    await listed(relay, bob, BOB_SEEDELF, register);
    await turnOn(alice, bob);
    const waiting = await alice.messaging.start("preprod", BOB_SEEDELF, "from before the restore");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect(await requestsOf(bob)).toEqual([]);
    relay.calls.length = 0;
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await bob.messaging.whenIdle();
    await synced(bob);
    // A fresh read, from the pool's start: what came while it was off is taken, once. The turn-on's read of the
    // certificate list (chunk 55's 55e) aside.
    expect(relay.calls.find((c) => c.startsWith("GET ") && c.includes("/envelopes"))).toBe("GET /messaging/v1/preprod/envelopes");
    expect(await requestsOf(bob)).toEqual([waiting]);
    expect((await bob.messaging.overview("preprod")).requests[0]!.messages).toBe(1);
  });

  // A take that began before a Seedelf was turned on never undoes the read from the oldest (the 1.10.0 gate's f1): each
  // of the take's queued steps looks at the epoch first, the press rewinds the read in the take record's own chain and
  // forgets what's in memory in the same step, and the choice is written before anything it finds is taken. Each asserts
  // what W12 promises: after the press no cursor is written back, the next page is asked from the pool's start, and the
  // first messages that waited at the Seedelf are taken.
  it("A, another press holds the queue, the press waits behind it, the take's last step behind the press: the read from the oldest holds (f1)", async () => {
    let planted!: RegisterHex;
    let third!: RegisterHex;
    const THIRD = BOB_SEEDELF + "03";
    const { relay, alice, bob, register } = await restored(async (bob, directory) => {
      planted = await another(bob);
      bob.own.push({ name: PLANTED, register: planted });
      directory.set(PLANTED, planted);
      third = await another(bob);
      bob.own.push({ name: THIRD, register: third });
      directory.set(THIRD, third);
    });
    // Before: Bob takes first messages at the other Seedelf, the one he turned on. And at a third, which stays on, so
    // Messages stay on through the presses below (the owner, 2026-12-04: the last one off turns them off).
    await bob.messaging.answerAt("preprod", PLANTED, planted, true);
    await bob.messaging.answerAt("preprod", THIRD, third, true);
    await bob.messaging.whenIdle();
    await synced(bob);
    const waiting = await waitingAt(alice, bob);
    // Another first message to Bob's Seedelf, still off: his next read keeps it, and a take runs for it.
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "while the take runs");
    await alice.messaging.whenIdle();
    let release!: () => void;
    const hold = { next: false, holding: false, held: new Promise<void>((r) => (release = r)), on: INBOX };
    const written = logCursors(bob, hold);
    let blocker: Promise<unknown> | undefined;
    let turnedOn: Promise<unknown> | undefined;
    bob.trace.length = 0;
    // The take's turn of the event loop after its envelope (W10): the user moves first messages from one Seedelf to the
    // other, the other one off (its inbox write still on its way), then his own on.
    bob.onWait = async () => {
      if (turnedOn || !bob.trace.includes("receive")) return;
      hold.next = true;
      blocker = bob.messaging.answerAt("preprod", PLANTED, planted, false);
      turnedOn = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    };
    try {
      await bob.messaging.sync("preprod");
      await within(until(() => hold.holding), "the other switch's write held");
      await turns();
    } finally {
      release();
    }
    await within(Promise.all([blocker, turnedOn]), "both presses answered");
    await bob.messaging.whenIdle();
    bob.onWait = undefined;
    bob.beforeWrite = undefined;
    await rewindHeld(relay, bob, written, [waiting, second]);
  });

  it("B, nothing delayed: the press lands while the take's look at the Seedelfs is in the queue, for a read that found none of the key's envelopes (f1)", async () => {
    const { relay, directory, alice, bob, register } = await restored();
    // Carol, only so the pool holds an envelope that isn't Bob's: her certificate on the list, so Alice can write to her.
    const carol = await party(15, relay, directory, CAROL_SEEDELF);
    await listed(relay, carol, CAROL_SEEDELF, carol.own[0]!.register);
    const waiting = await waitingAt(alice, bob);
    // A first message to Carol: Bob's next read moves his cursor and keeps none of his envelopes. Its take looks at which
    // Seedelfs take first messages all the same (noteOwn), as after any read that moved the cursor.
    await alice.messaging.start("preprod", CAROL_SEEDELF, "to Carol");
    await alice.messaging.whenIdle();
    const written = logCursors(bob);
    // The take's noteOwn reads which Seedelfs this browser made (handlesNow): the only read of mintedAt in a sync.
    const hold = holdRead(bob, MINTED_AT_KEY);
    hold.arm();
    bob.trace.length = 0;
    let turnedOn: Promise<unknown> | undefined;
    try {
      const sync = bob.messaging.sync("preprod");
      await within(hold.reached, "the take's noteOwn reading mintedAt");
      // The user turns his Seedelf on while noteOwn is in the queue: the press queues behind it, and nothing delays it.
      turnedOn = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
      await turns();
      hold.release();
      await sync;
      await within(turnedOn, "the press answered");
      await bob.messaging.whenIdle();
    } finally {
      hold.release();
      hold.restore();
      bob.beforeWrite = undefined;
    }
    await rewindHeld(relay, bob, written, [waiting]);
  });

  it("C, nothing else in the queue: the press's own read of the inbox outlasts the take's turn of the event loop (f1)", async () => {
    const { relay, alice, bob, register } = await restored();
    const waiting = await waitingAt(alice, bob);
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "while the take runs");
    await alice.messaging.whenIdle();
    const written = logCursors(bob);
    const hold = holdRead(bob, PRIVATE_PREFIX + INBOX);
    let turnedOn: Promise<unknown> | undefined;
    bob.trace.length = 0;
    // The take's turn of the event loop after its envelope: the user presses then, and the press's first read (the
    // inbox) is still on its way when the take looks at its epoch.
    bob.onWait = async () => {
      if (turnedOn || !bob.trace.includes("receive")) return;
      hold.arm();
      turnedOn = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    };
    try {
      await bob.messaging.sync("preprod");
      await within(hold.reached, "the press's read of the inbox");
      await turns();
      hold.release();
      await within(turnedOn!, "the press answered");
      await bob.messaging.whenIdle();
    } finally {
      hold.release();
      hold.restore();
      bob.onWait = undefined;
      bob.beforeWrite = undefined;
    }
    await rewindHeld(relay, bob, written, [waiting, second]);
  });

  it("D, the read side: a sync that starts while the press's rewind is still being written writes nothing, and the next reads from the oldest (f1)", async () => {
    const { relay, alice, bob, register } = await restored();
    const waiting = await waitingAt(alice, bob);
    // An envelope after Bob's cursor, anyone's: a read from the old cursor moves it.
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "while the press is written");
    await alice.messaging.whenIdle();
    let release!: () => void;
    // The press's rewind (its write of the read record, the first after this) still on its way.
    const hold = { next: true, holding: false, held: new Promise<void>((r) => (release = r)), on: READ };
    const written = logCursors(bob, hold);
    let turnedOn: Promise<unknown> | undefined;
    try {
      turnedOn = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
      await within(until(() => hold.holding), "the press's rewind held");
      // The next tick's sync, meanwhile: it reads from the old cursor, and its end waits in the chain behind the rewind.
      await turns();
      const sync = bob.messaging.sync("preprod");
      await turns();
      release();
      await within(sync, "the tick's sync");
    } finally {
      release();
    }
    await within(turnedOn!, "the press answered");
    await bob.messaging.whenIdle();
    bob.beforeWrite = undefined;
    await rewindHeld(relay, bob, written, [waiting, second]);
  });

  it("D′, the read side after the rewind: a sync that starts while the press's choice is still being written reads from the oldest, and its take waits for the choice (f1)", async () => {
    const { relay, alice, bob, register } = await restored();
    const waiting = await waitingAt(alice, bob);
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "while the choice is written");
    await alice.messaging.whenIdle();
    let release!: () => void;
    // The press's inbox write (its choice), after its rewind: held.
    const hold = { next: true, holding: false, held: new Promise<void>((r) => (release = r)), on: INBOX };
    logCursors(bob, hold);
    let turnedOn: Promise<unknown> | undefined;
    relay.calls.length = 0;
    try {
      turnedOn = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
      await within(until(() => hold.holding), "the press's choice held");
      await within(bob.messaging.sync("preprod"), "the tick's sync");
    } finally {
      release();
    }
    await within(turnedOn!, "the press answered");
    await bob.messaging.whenIdle();
    bob.beforeWrite = undefined;
    // That sync read from the pool's start, and what it found was taken with the Seedelf on.
    expect(gets(relay)[0]).toBe(POOL_START);
    expect(await requestsOf(bob)).toEqual([waiting, second].sort());
  });

  it("control: the same press with no take running holds its rewind (f1)", async () => {
    const { relay, alice, bob, register } = await restored();
    const waiting = await waitingAt(alice, bob);
    const second = await alice.messaging.start("preprod", BOB_SEEDELF, "before the press");
    await alice.messaging.whenIdle();
    await synced(bob);
    const written = logCursors(bob);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await bob.messaging.whenIdle();
    bob.beforeWrite = undefined;
    await rewindHeld(relay, bob, written, [waiting, second]);
  });
});

const INBOX = "messaging.preprod";
// Where the next read goes on from is the read record's since round 5 (round 4: the take record's, finding 8).
const READ = "messagingRead.preprod";
const MINTED_AT_KEY = PRIVATE_PREFIX + "mintedAt.preprod";
const POOL_START = "GET /messaging/v1/preprod/envelopes";
/** The pool's pages asked: a turn-on's read of the certificate list beside them (chunk 55's 55e) is no page of it. */
const gets = (relay: FakeRelay) => relay.calls.filter((c) => c.startsWith("GET /messaging/v1/preprod/envelopes"));

/** `promise`, or a failure naming `what` after `ms`: a hold that's never reached fails, never hangs. */
async function within<T>(promise: Promise<T>, what: string, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`never happened: ${what}`)), ms)));
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves once `what()` holds, a turn of the event loop at a time. */
async function until(what: () => boolean): Promise<void> {
  while (!what()) await turns(1);
}

/**
 * Holds the first read of `key` from `p`'s area after `arm()` until `release()`: a chrome.storage read still on its
 * way (in Chrome every one is a message to the browser process).
 */
function holdRead(p: Party, key: string) {
  const get = p.local.get.bind(p.local);
  let armed = false;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const hit = new Promise<void>((r) => (reached = r));
  p.local.get = (async (k: string) => {
    if (armed && k === key) {
      armed = false;
      reached();
      await held;
    }
    return get(k);
  }) as Party["local"]["get"];
  return { arm: () => void (armed = true), release, reached: hit, restore: () => void (p.local.get = get) };
}

/**
 * Logs every cursor `p` writes as where its next read goes on from (the read record's, round 5) as the write lands
 * ("none": one with no cursor, a rewind); with `hold`, holds the next write of the record `hold.on` names.
 */
function logCursors(p: Party, hold?: { next: boolean; held: Promise<void>; holding: boolean; on: string }): string[] {
  const out: string[] = [];
  p.beforeWrite = async (name, value) => {
    if (hold?.next && name === hold.on) {
      hold.next = false;
      hold.holding = true;
      await hold.held;
    }
    if (name === READ) out.push((value as { cursor?: string }).cursor ?? "none");
  };
  return out;
}

/**
 * Alice, and Bob's phrase restored here (his Seedelf minted in another browser, so it takes no first message until he
 * turns it on: W8), Messages on.
 */
async function restored(extra?: (bob: Party, directory: Directory) => Promise<void>) {
  const relay = fakeRelay(clock);
  const directory: Directory = new Map();
  const alice = await party(12, relay, directory, ALICE_SEEDELF);
  const bob = await party(24, relay, directory);
  const register = await another(bob);
  bob.own.push({ name: BOB_SEEDELF, register });
  directory.set(BOB_SEEDELF, register);
  // Its certificate on the list, posted by the browser it was minted in (chunk 55's 55e): a writer can write to it.
  await listed(relay, bob, BOB_SEEDELF, register);
  await extra?.(bob, directory);
  await turnOn(alice, bob);
  return { relay, directory, alice, bob, register };
}

/** Alice writes first to Bob's Seedelf while it's off: his read keeps it, the take refuses it, his cursor passes it. */
async function waitingAt(alice: Party, bob: Party): Promise<string> {
  const waiting = await alice.messaging.start("preprod", BOB_SEEDELF, "from before it was on");
  await alice.messaging.whenIdle();
  await synced(bob);
  expect(await requestsOf(bob)).toEqual([]);
  expect(await cursorOf(bob)).toBeDefined();
  return waiting;
}

/** What W12 promises after the press, each said on its own (soft), so a failure shows all of what went wrong. */
async function rewindHeld(relay: FakeRelay, bob: Party, written: string[], expected: string[]) {
  const reset = written.lastIndexOf("none");
  expect.soft(reset, "a read record written with no cursor (the press's rewind)").toBeGreaterThanOrEqual(0);
  expect.soft(written.slice(reset + 1).filter((c) => c !== "none"), "cursors written after the press's rewind").toEqual([]);
  expect.soft(await cursorOf(bob), "the cursor once everything settled").toBeUndefined();
  relay.calls.length = 0;
  await synced(bob);
  expect.soft(gets(relay)[0], "the first page asked after the press").toBe(POOL_START);
  expect.soft(await requestsOf(bob), "the requests after the next sync").toEqual([...expected].sort());
}

describe("a mint (W8)", { timeout: 30_000 }, () => {
  it("keeps the register it puts its Seedelf under, read from the transaction it built, when it's sent", async () => {
    const t = testBalances();
    await t.wallet.create(phrase(12), PASSWORD);
    t.koios.evaluation = accountMintPreprod.evaluation;
    const summary = await t.mint.build("preprod", "first", "account");
    const { txCbor } = (await t.wallet.withKeys(() => t.session.get<{ txCbor: string }>(SESSION_MINT)))!;
    expect(await mintedAt(t.store, "preprod")).toEqual({});
    await t.mint.submit("preprod", summary.txHash);
    // The output the transaction puts its token in, at the contract: its datum's register.
    const wasm = loadTestWasm();
    const detail = JSON.parse(wasm.decodeTx(wasm.Network.Preprod, txCbor)) as TxDetail;
    const output = detail.outputs.find((o) => o.address.seedelf && o.assets.some((a) => a.assetName === summary.tokenName))!;
    expect(await mintedAt(t.store, "preprod")).toEqual({
      [summary.tokenName]: [{ generator: output.register!.generator, publicValue: output.register!.publicValue }],
    });
    expect(await mintedAt(t.store, "mainnet")).toEqual({});
    // Sealed: neither the name nor the register is on the device in the clear.
    const sealed = JSON.stringify(await t.local.get(`${PRIVATE_PREFIX}mintedAt.preprod`));
    expect(sealed).not.toContain(summary.tokenName);
    expect(sealed).not.toContain(output.register!.generator);
  });

  it("goes on when its pair can't be written, and that Seedelf takes no first message by itself (W12, quota-outside#11)", async () => {
    const t = testBalances();
    await t.wallet.create(phrase(12), PASSWORD);
    t.koios.evaluation = accountMintPreprod.evaluation;
    const summary = await t.mint.build("preprod", "first", "account");
    // The browser refuses the pair's write, as on a full area; every other write goes.
    const set = t.store.set.bind(t.store);
    t.store.set = async (name, value) => {
      if (name === "mintedAt.preprod") throw new Error("QUOTA_BYTES quota exceeded");
      return set(name, value);
    };
    const sent = await t.mint.submit("preprod", summary.txHash);
    expect(sent.txHash).toBe(summary.txHash);
    // No pair made: Messages lists the Seedelf as one this browser didn't make, its switch off (W8's overview).
    expect(await mintedAt(t.store, "preprod")).toEqual({});
  });
});
