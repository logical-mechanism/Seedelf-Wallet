// The third review of chunk 55's 55e (2026-11-27): the worker's certificate list, its own certificates and their
// withdrawals, held to what the round's reviewers found. Each test fails on the worker before its fix, but those that
// say they hold what was already so, and those that measure what was left as it is (the known turn-on lock case): a
// change to it shows here. A turned-off made Seedelf after Start again, once measured here too, stays off since the 55h
// gate's W8 (a Seedelf takes first messages only by its own switch).
//
// W-A: a withdrawals' pass on a copy that's part of the list (a gap, then a read that stopped part way) isn't full: its
// mark stays, and the list is read on to its end, with the switch off too. W-B: the copy's room never takes a Seedelf
// of the wallet's own, known from its own list of them, nor steps over one as let go. W-C: a first message and a
// reveal's check never decide on part of the list. W-D: a withdrawal never waits a certificate's wait. W-E: Start
// Messages again keeps the list record and the mark where they are. W-F: a Seedelf's turn-off writes its mark in its
// own step. W-G: a Remove's withdrawal is never dropped as a turn-on. W-H: the test relay answers as the relay does.
// Review 4 of those fixes (2026-11-28) added three: a copy never read isn't whole where the wallet may hold listings,
// Start again stops before anything goes where the list record's read fails, and the edge's traffic allowances hold
// a withdrawal too. And its #5, the owner's call to fix at once: no read of the list depends on which Seedelfs are the
// wallet's (a copy reads nothing until they're known, and every switch off reads the whole list once).
import type * as WasmTypes from "@seedelf/wasm";
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { RateLimit } from "../src/background/koios";
import { ListBehind, MOVED_BACKOFF_MS, NoCertificate } from "../src/background/messaging";
import { LIST_PAGE_UNITS, PAGE_UNITS } from "../src/background/relay";
import { forgetRegisters, rememberRegister } from "../src/background/minted-by";
import { WalletLocked } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import { listingDigest, work } from "./fake-relay";
import { loadTestWasm } from "./fakes";
import {
  ALICE_SEEDELF,
  another,
  BOB_SEEDELF,
  busyFor,
  CAROL_SEEDELF,
  certificateOf,
  checkedRelay,
  clock,
  type Directory,
  pair,
  party,
  type Party,
  PASSWORD,
  synced,
  talking,
  turnOn,
} from "./messaging-harness";

const CERTIFICATES = "/messaging/v1/preprod/certificates";
const WITHDRAWALS = "/messaging/v1/preprod/withdrawals";
const INBOX_KEY = "seedelf.private.messaging.preprod";
const LIST_KEY = "seedelf.private.messagingList.preprod";
const MARK_KEY = "seedelf.private.messagingWithdraw.preprod";
const HOUR_MS = 3600_000;

/** Turns of the event loop, with nothing timed: what a held request lets run meanwhile. */
const turns = async (n = 200) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** The certificate posts, the withdrawals' posts and the list's reads `p`'s worker made, and every request of its. */
const posted = (p: Party) => p.trace.filter((s) => s === `POST ${CERTIFICATES}`).length;
const withdrawn = (p: Party) => p.trace.filter((s) => s === `POST ${WITHDRAWALS}`).length;
const listReads = (p: Party) => p.trace.filter((s) => s.startsWith(`GET ${CERTIFICATES}`));
const requests = (p: Party) => p.trace.filter((s) => s.startsWith("GET ") || s.startsWith("POST "));

/** Whether `p` holds the withdrawals' mark (messaging.ts `markWithdrawals`). */
const marked = (p: Party, network: NetworkName = "preprod") => p.local.data.has(`seedelf.private.messagingWithdraw.${network}`);

/** The list record as stored, its certificates and queue in hex. */
async function listOf(p: Pick<Party, "store">) {
  const stored = await p.store.get<{
    cursor?: string;
    certificates?: string[];
    queue?: Array<{ certificate: string; after: number; withdraw?: true; tries?: number }>;
    trimmed?: true;
    behind?: true;
    evicted?: string;
    intents?: string[];
  }>("messagingList.preprod");
  const hex = (b64: string) => Buffer.from(b64, "base64").toString("hex");
  return {
    cursor: stored?.cursor,
    certificates: (stored?.certificates ?? []).map(hex),
    queue: (stored?.queue ?? []).map((q) => ({ ...q, certificate: hex(q.certificate) })),
    trimmed: stored?.trimmed === true,
    behind: stored?.behind === true,
    evicted: stored?.evicted ?? "",
    intents: stored?.intents ?? [],
  };
}

/** What a certificate names, as the WebAssembly checks it. */
function named(certificate: string): { name: string; register: RegisterHex; messaging: string } | undefined {
  const answer = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate }))) as {
    name: string;
    register: RegisterHex;
    messaging: string;
    refused?: string;
  };
  return answer.refused ? undefined : answer;
}

/** The certificates the relay's list holds for the Seedelf `name`. */
const onList = (relay: ReturnType<typeof checkedRelay>, name: string) => relay.certificatesIn("preprod").filter((c) => named(c)?.name === name);

/** A register of `seedelf`'s, re-randomized. */
function registerOf(wasm: ReturnType<typeof loadTestWasm>, seedelf: WasmTypes.SeedelfKey): RegisterHex {
  const base = seedelf.baseRegister();
  const r = wasm.rerandomize(base);
  try {
    return { generator: r.generator, publicValue: r.publicValue };
  } finally {
    r.free();
    base.free();
  }
}

/**
 * A stranger's Seedelf `name` at a register of a fresh key, and `keys` certificates of it there, each naming a messaging
 * key of its own: one, an ordinary Seedelf's; two, one whose key another holds too.
 */
function strangers(name: string, keys = 1): { register: RegisterHex; certificates: string[] } {
  const wasm = loadTestWasm();
  const seedelf = wasm.SeedelfKey.random();
  try {
    const register = registerOf(wasm, seedelf);
    const certificates = Array.from({ length: keys }, () => {
      const messaging = wasm.MessagingKey.random("preprod");
      try {
        return (JSON.parse(wasm.messagingCertificate(seedelf, messaging, JSON.stringify({ network: "preprod", name, register }))) as { certificate: string })
          .certificate;
      } finally {
        messaging.free();
      }
    });
    return { register, certificates };
  } finally {
    seedelf.free();
  }
}

/** A stranger's Seedelf's name, the `i`th of a test's `tag`. */
const strange = (tag: string, i: number) => "5eed0e1f00" + tag + i.toString(16).padStart(2, "0");

/** A run of the alarm's, and everything it started. */
async function alarm(p: Party) {
  await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
  await p.messaging.whenIdle();
}

/** Holds `relay`'s next request that `holds` picks until the returned release is called. */
function holdNext(relay: ReturnType<typeof checkedRelay>, holds: (url: string, init: RequestInit) => boolean): () => void {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const real = relay.fetch;
  let holding = true;
  relay.fetch = async (url, init) => {
    if (holding && holds(url, init)) {
      holding = false;
      await held;
    }
    return real(url, init);
  };
  return release;
}

/** Whether a request is a read of the list. */
const readsList = (url: string, init: RequestInit) => init.method === "GET" && new URL(url).pathname === CERTIFICATES;

describe("W-A: a withdrawals' pass on part of the list (protocol.md §21.7)", { timeout: 180_000 }, () => {
  /**
   * Bob, Messages on, three strangers' certificates listed before his, a page each. Then the relay renumbers its list (a
   * compaction), and Bob's next unlock's read gets the gap's page and no more: his copy is part of the list, and says
   * so, his own certificate not on it.
   */
  /**
   * `second`: a second Seedelf of Bob's on too, which stays on, so Messages stay on when his first is turned off (the
   * owner, 2026-12-04: the last one off turns them off).
   */
  async function partial({ second = false } = {}) {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    relay.listPageCount = 1;
    for (let i = 0; i < 3; i++) relay.putCertificate("preprod", strangers(strange("7a00", i)).certificates[0]!);
    await turnOn(bob);
    if (second) {
      const SECOND = BOB_SEEDELF + "02";
      const register = await another(bob);
      bob.own.push({ name: SECOND, register });
      directory.set(SECOND, register);
      await bob.messaging.answerAt("preprod", SECOND, register, true);
      await bob.messaging.whenIdle();
    }
    const [own] = onList(relay, BOB_SEEDELF);
    relay.renumberList("preprod");
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    const real = relay.fetch;
    let pages = 0;
    relay.fetch = async (url, init) => {
      if (readsList(url, init) && pages++ >= 1) throw new TypeError("Failed to fetch");
      return real(url, init);
    };
    await alarm(bob);
    relay.fetch = real;
    const copy = await listOf(bob);
    expect(copy.behind).toBe(true);
    expect(copy.certificates).toHaveLength(1);
    expect(copy.certificates).not.toContain(own);
    bob.trace.length = 0;
    return { relay, bob, own: own! };
  }

  it("a switch off there keeps its mark, reads the list on to its end with the switch off, and withdraws the wallet's own", async () => {
    const { relay, bob, own } = await partial();
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    // Read on, the switch off: the pages after the gap's.
    expect(listReads(bob).length).toBeGreaterThan(0);
    expect((await listOf(bob)).behind).toBe(false);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
    expect(marked(bob)).toBe(false);
    // Done: nothing more is asked with the switch off, whatever runs.
    bob.trace.length = 0;
    for (let i = 0; i < 3; i++) {
      await busyFor(20 * 60_000, bob);
      await alarm(bob);
    }
    expect(requests(bob)).toEqual([]);
    expect(bob.alarm.on).toBe(false);
  });

  it("with the relay out of reach at the switch off, the mark stays through a lock, and the next unlock's run reads on and withdraws", async () => {
    const { relay, bob, own } = await partial();
    relay.up = false;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    expect(bob.alarm.on).toBe(true);
    expect(withdrawn(bob)).toBe(0);
    await bob.wallet.lock();
    relay.up = true;
    await bob.wallet.unlock(PASSWORD);
    // A new worker: only the records say what's left to do.
    bob.restart();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(await bob.messaging.isOn("preprod")).toBe(false);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
    expect(marked(bob)).toBe(false);
  });

  it("a Seedelf's turn-off there, the switch on: its mark stays, the next sync reads on, and its withdrawal goes", async () => {
    const { relay, bob, own } = await partial({ second: true });
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    expect(withdrawn(bob)).toBe(0);
    await synced(bob);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
    expect(marked(bob)).toBe(false);
  });

  it("the same where the copy waits for the bytes the relay's `already` named: a switch off before that read withdraws them after it", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const [mine] = relay.certificatesIn("preprod");
    // The copy without it, its cursor at the list's end: the next pass makes one, and the relay answers `already`.
    const stored = (await bob.store.get<{ certificates: string[] }>("messagingList.preprod"))!;
    const last = relay.lists.get("preprod")!.entries.at(-1)!.number;
    await bob.store.set("messagingList.preprod", { ...stored, certificates: [], cursor: String(last) });
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    bob.restart();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(posted(bob)).toBe(1);
    expect((await listOf(bob)).certificates).toEqual([]);
    // Off before the read from the list's start, the relay out of reach: nothing found to withdraw yet, the mark kept.
    relay.up = false;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    relay.up = true;
    await busyFor(2 * 60_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(mine);
    expect(marked(bob)).toBe(false);
  });

  it("a copy never read here (the same phrase in a second browser, the relay out of reach at the turn-on) isn't whole: the switch off reads the list and withdraws the other browser's listing", async () => {
    // Review 4's #1: a list record never written counted as the whole list, so the pass called itself full on nothing.
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(bob);
    const [own] = relay.certificatesIn("preprod");
    expect(own).toBeDefined();
    const restored = await party(24, relay, directory, undefined);
    const register = bob.own[0]!.register;
    restored.own.push({ name: BOB_SEEDELF, register });
    relay.up = false;
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    await restored.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await restored.messaging.whenIdle();
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    expect(marked(restored)).toBe(true);
    relay.up = true;
    for (let i = 0; i < 4; i++) {
      await busyFor(11 * 60_000, restored);
      await alarm(restored);
    }
    await restored.wallet.lock();
    await restored.wallet.unlock(PASSWORD);
    await restored.messaging.syncAll(["preprod", "mainnet"]);
    await restored.messaging.whenIdle();
    expect(withdrawn(restored)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
    expect(marked(restored)).toBe(false);
  });

  it("off, the whole list is read once from its start, whatever the copy holds, as every wallet's switch off reads it; and a Remove with Messages never on asks nothing", async () => {
    // Review 4's #5: a read the wallet's own Seedelfs decide on tells the relay which are its; the switch off's is
    // every wallet's, and finds the withdrawals on the whole list whatever the copy let go.
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    bob.trace.length = 0;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    for (let i = 0; i < 3; i++) {
      await busyFor(20 * 60_000, bob);
      await alarm(bob);
    }
    expect(requests(bob).filter((r) => r.startsWith("GET "))).toEqual([`GET ${CERTIFICATES}`]);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(marked(bob)).toBe(false);
    // Carol never turned Messages on: her Seedelf's Remove marks, passes and asks the relay nothing.
    const carol = await party(15, relay, new Map(), CAROL_SEEDELF);
    await forgetRegisters(carol.store, "preprod", CAROL_SEEDELF);
    await carol.messaging.seedelfRemoved("preprod", CAROL_SEEDELF, carol.own[0]!.register);
    await carol.messaging.whenIdle();
    await alarm(carol);
    await alarm(carol);
    expect(requests(carol)).toEqual([]);
    expect(marked(carol)).toBe(false);
    expect(carol.alarm.on).toBe(false);
  });
});

describe("W-B: the copy's room and the wallet's own Seedelfs (protocol.md §21.7)", { timeout: 180_000 }, () => {
  /** Bob's certificate the list's oldest, eight strangers' after it: more than a copy of 2,400 bytes holds. */
  async function crowded() {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(bob);
    const [own] = relay.certificatesIn("preprod");
    for (let i = 0; i < 8; i++) relay.putCertificate("preprod", strangers(strange("7b00", i)).certificates[0]!);
    return { relay, directory, bob, own: own! };
  }

  it("a wallet restored in another browser keeps its Seedelf's certificate on a copy past its room: turned on it posts none, turned off it withdraws it", async () => {
    const { relay, directory, bob, own } = await crowded();
    // The same phrase, another browser: the Seedelf isn't one it made, so it takes nothing there until it's turned on.
    const restored = await party(24, relay, directory, undefined, { listRoomBytes: 2400 });
    const register = bob.own[0]!.register;
    restored.own.push({ name: BOB_SEEDELF, register });
    await turnOn(restored);
    // Its first read, before any pass named a pair: strangers' went past the room, never its own Seedelf's.
    const first = await listOf(restored);
    expect(first.trimmed).toBe(true);
    expect(first.certificates).toContain(own);
    restored.trace.length = 0;
    await restored.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await restored.messaging.whenIdle();
    await synced(restored);
    // The listed one is its own: nothing made, nothing posted, no read from the list's start.
    expect(posted(restored)).toBe(0);
    expect(restored.trace).not.toContain(`GET ${CERTIFICATES}`);
    expect((await listOf(restored)).certificates).toContain(own);
    await restored.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await restored.messaging.whenIdle();
    expect(withdrawn(restored)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
  });

  it("after Start Messages again, which turns its Seedelf off with its choice (the 55h gate's W8), its own is withdrawn from a copy past its room, and nothing is made for it", async () => {
    const { relay, bob, own } = await crowded();
    bob.restart(undefined, { listRoomBytes: 2400 });
    bob.trace.length = 0;
    await bob.messaging.clear("preprod");
    await bob.messaging.whenIdle();
    // Messages off with it (the owner, 2026-12-04): the alarm's runs work the withdrawal, as for any switch off.
    expect((await bob.messaging.overview("preprod")).on).toBe(false);
    for (let i = 0; i < 3; i++) await alarm(bob);
    expect((await listOf(bob)).trimmed).toBe(true);
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
    expect(posted(bob)).toBe(0);
    // And at every unlock after, in a new worker: no certificate made again, none posted.
    for (let i = 0; i < 2; i++) {
      await bob.wallet.lock();
      bob.restart();
      await bob.wallet.unlock(PASSWORD);
      await alarm(bob);
      await synced(bob);
      expect(posted(bob)).toBe(0);
    }
    // Turned on again by its own switch: made afresh, and posted at the press.
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, true);
    await bob.messaging.whenIdle();
    expect(posted(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
  });

  it("a copy reads nothing until the wallet has learned its own Seedelfs, so its first read keeps them, and nothing is read from the start for them", async () => {
    // Review 4's #5: a first read before the view let the wallet's own go, and the read from the start that fetched it
    // back told the relay this address held one of the Seedelfs a copy lets go.
    const { relay, directory, bob, own } = await crowded();
    const restored = await party(24, relay, directory, undefined, { listRoomBytes: 2400 });
    const register = bob.own[0]!.register;
    restored.own.push({ name: BOB_SEEDELF, register });
    // No view of the contract kept yet (a restore, a sync right after an unlock): the list waits for one.
    restored.keptView = false;
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    await synced(restored);
    expect(listReads(restored)).toEqual([]);
    restored.keptView = true;
    await synced(restored);
    const first = await listOf(restored);
    expect(first.trimmed).toBe(true);
    expect(first.certificates).toContain(own);
    restored.trace.length = 0;
    await restored.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await restored.messaging.whenIdle();
    for (let i = 0; i < 2; i++) await synced(restored);
    expect(posted(restored)).toBe(0);
    expect(restored.trace).not.toContain(`GET ${CERTIFICATES}`);
    // And once learned, a lock's empty view waits for nothing: what was learned stands.
    restored.keptView = false;
    await restored.wallet.lock();
    await restored.wallet.unlock(PASSWORD);
    await synced(restored);
    expect(listReads(restored).length).toBeGreaterThan(0);
    expect(restored.trace).not.toContain(`GET ${CERTIFICATES}`);
    await restored.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await restored.messaging.whenIdle();
    expect(withdrawn(restored)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(own);
  });

  it("a first message pressed before the wallet has learned its Seedelfs says so, in its own words, and reads no list", async () => {
    // 55f: the refusal named the server, which nothing had asked (review 4's #5 left it so).
    const { relay, directory, bob } = await crowded();
    await party(15, relay, directory, CAROL_SEEDELF);
    const restored = await party(24, relay, directory, undefined, { listRoomBytes: 2400 });
    restored.own.push({ name: BOB_SEEDELF, register: bob.own[0]!.register });
    restored.keptView = false;
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    restored.trace.length = 0;
    await expect(restored.messaging.start("preprod", CAROL_SEEDELF, "hello Carol")).rejects.toThrow("Still finding your Seedelfs. Try again shortly.");
    expect(listReads(restored)).toEqual([]);
    expect(posted(restored)).toBe(0);
  });

  it("one learned only after the copy let it go is found by the next read from the list's start, however many reads that takes, and none is made for it", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(bob);
    const [own] = relay.certificatesIn("preprod");
    for (let i = 0; i < 20; i++) relay.putCertificate("preprod", strangers(strange("7b10", i)).certificates[0]!);
    const restored = await party(24, relay, directory, undefined, { listRoomBytes: 2400 });
    restored.own.push({ name: BOB_SEEDELF, register: bob.own[0]!.register });
    const missing = async () => (await restored.store.get<{ missing?: true }>("messagingList.preprod"))?.missing === true;
    // A view that doesn't show the Seedelf yet (its data source behind): the copy's first read lets it go.
    restored.kept = [];
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    for (let i = 0; i < 2; i++) await synced(restored);
    expect((await listOf(restored)).certificates).not.toContain(own);
    // The view shows it now, at the next unlock's read: the copy is missing it, and nothing is read from the list's start
    // for it.
    restored.kept = undefined;
    await restored.wallet.lock();
    await restored.wallet.unlock(PASSWORD);
    restored.trace.length = 0;
    for (let i = 0; i < 2; i++) await synced(restored);
    expect(listReads(restored).length).toBeGreaterThan(0);
    expect(restored.trace).not.toContain(`GET ${CERTIFICATES}`);
    expect(await missing()).toBe(true);
    // The switch off reads the whole list from its start, 16 pages a read and one entry a page here: two reads.
    relay.listPageCount = 1;
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    for (let i = 0; i < 4; i++) {
      await busyFor(11 * 60_000, restored);
      await alarm(restored);
    }
    expect(restored.trace.filter((r) => r === `GET ${CERTIFICATES}`)).toHaveLength(1);
    expect(listReads(restored).length).toBeGreaterThan(16);
    expect(await missing()).toBe(false);
    expect(marked(restored)).toBe(false);
    expect(restored.alarm.on).toBe(false);
  });

  it("the list's reads don't depend on whose Seedelfs it holds: a wallet holding its oldest and one holding none of it ask the same", async () => {
    const { relay, directory, bob } = await crowded();
    const shapes = async (words: number, owner: boolean) => {
      const p = await party(words, relay, directory, undefined, { listRoomBytes: 2400 });
      if (owner) p.own.push({ name: BOB_SEEDELF, register: bob.own[0]!.register });
      p.keptView = false;
      await p.messaging.switch("preprod", true);
      await p.messaging.whenIdle();
      await synced(p);
      p.keptView = true;
      for (let i = 0; i < 3; i++) await synced(p);
      await p.wallet.lock();
      await p.wallet.unlock(PASSWORD);
      for (let i = 0; i < 2; i++) await synced(p);
      expect(posted(p)).toBe(0);
      return listReads(p).map((r) => (r === `GET ${CERTIFICATES}` ? "from the start" : "on"));
    };
    const holding = await shapes(24, true);
    expect(holding).toContain("from the start");
    expect(holding).toEqual(await shapes(15, false));
  });
});

describe("W-C: a press never decides on part of the list (protocol.md §21.8, §21.9)", { timeout: 180_000 }, () => {
  /**
   * As `p`'s press reads the list (its first read of it from here), the relay renumbers its entries (a compaction) and
   * a sync of `p`'s begins (the unlock's first, or a grid tick's): that sync's own read of the list gets the gap's page,
   * and its next page never comes. Returns that sync, and what puts the relay back.
   */
  function between(relay: ReturnType<typeof checkedRelay>, p: Party): { lane: () => Promise<void> | undefined; restore: () => void } {
    const real = relay.fetch;
    let reads = 0;
    let lane: Promise<void> | undefined;
    relay.fetch = async (url, init) => {
      if (readsList(url, init)) {
        reads++;
        if (reads === 1) {
          const answer = await real(url, init);
          relay.renumberList("preprod");
          lane = p.messaging.sync("preprod");
          return answer;
        }
        if (reads === 3) throw new TypeError("Failed to fetch");
      }
      return real(url, init);
    };
    return { lane: () => lane, restore: () => void (relay.fetch = real) };
  }

  it("a first message isn't written on the part a lane's read left of the list: it says to try again, and the next press decides on the whole", async () => {
    const { relay, directory, alice } = await pair();
    // Carol's Seedelf, two keys' certificates: it takes no first message.
    const carol = strangers(CAROL_SEEDELF, 2);
    directory.set(CAROL_SEEDELF, carol.register);
    for (const c of carol.certificates) relay.putCertificate("preprod", c);
    await expect(alice.messaging.start("preprod", CAROL_SEEDELF, "hello")).rejects.toThrow(NoCertificate);
    await alice.messaging.whenIdle();
    // A new unlock, whose first sync hasn't read the list yet; pages of three entries, so the gap's page holds one of
    // Carol's two and the page that fails the other.
    await alice.wallet.lock();
    await alice.wallet.unlock(PASSWORD);
    relay.listPageCount = 3;
    const race = between(relay, alice);
    await expect(alice.messaging.start("preprod", CAROL_SEEDELF, "hello again")).rejects.toThrow(ListBehind);
    await race.lane();
    await alice.messaging.whenIdle();
    expect((await listOf(alice)).behind).toBe(true);
    expect((await alice.messaging.overview("preprod")).conversations).toEqual([]);
    // Pressed again, the relay answering: the list read on to its end, and refused for what's true of Carol's Seedelf.
    race.restore();
    await expect(alice.messaging.start("preprod", CAROL_SEEDELF, "and again")).rejects.toThrow(NoCertificate);
    expect((await listOf(alice)).behind).toBe(false);
    expect((await alice.messaging.overview("preprod")).conversations).toEqual([]);
  });

  it("a reveal's check leaves it unchecked there, never failed: the next press, on the whole list, verifies it", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    // Bob's certificate first on the list, then Alice's: a page of one holds Bob's alone.
    await turnOn(bob, alice);
    const cid = await talking(alice, bob);
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    await synced(bob);
    await bob.messaging.whenIdle();
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    relay.listPageCount = 1;
    const race = between(relay, bob);
    await expect(bob.messaging.checkReveals("preprod", cid)).rejects.toThrow(ListBehind);
    await race.lane();
    await bob.messaging.whenIdle();
    expect((await bob.messaging.thread("preprod", cid)).messages.at(-1)).toMatchObject({ dir: "in", reveal: { status: "unchecked" } });
    race.restore();
    await bob.messaging.checkReveals("preprod", cid);
    expect((await bob.messaging.thread("preprod", cid)).conversation.revealed?.name).toBe(ALICE_SEEDELF);
  });
});

describe("W-D: a withdrawal never waits a certificate's wait (protocol.md §21.7)", { timeout: 180_000 }, () => {
  /**
   * Bob, his Seedelf listed; then a second Seedelf made here and turned on by its own switch (the 55h gate's W8), whose
   * certificate's post at the press the relay answers 503 `can't check the chain now` with a day's Retry-After, as
   * preprod's does once its day of Koios is spent.
   */
  async function chainDown(options: Parameters<typeof party>[4] = {}) {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, options);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
    const SECOND = BOB_SEEDELF + "02";
    const second = await another(bob);
    bob.own.push({ name: SECOND, register: second });
    directory.set(SECOND, second);
    relay.chain = () => "down";
    relay.chainRetryAfter = 86_400;
    await rememberRegister(bob.store, "preprod", SECOND, second);
    bob.trace.length = 0;
    await bob.messaging.answerAt("preprod", SECOND, second, true);
    await bob.messaging.whenIdle();
    return { relay, bob, SECOND };
  }

  it("a switch off while a certificate waits a day for the chain: the listed Seedelf's withdrawal goes at once", async () => {
    const { relay, bob } = await chainDown();
    for (let i = 0; i < 3; i++) await synced(bob);
    expect(posted(bob)).toBe(1);
    expect((await listOf(bob)).queue).toMatchObject([{ after: expect.any(Number) }]);
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect((await listOf(bob)).queue).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("a Seedelf's turn-off, the switch on, in the same worker: withdrawn at once, and the certificate that waits isn't posted again for it", async () => {
    const { relay, bob } = await chainDown();
    for (let i = 0; i < 3; i++) await synced(bob);
    expect(posted(bob)).toBe(1);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    // The second Seedelf's certificate waits its day, here and in a new worker.
    for (let i = 0; i < 3; i++) {
      await busyFor(HOUR_MS, bob);
      await alarm(bob);
    }
    bob.restart();
    await busyFor(HOUR_MS, bob);
    await alarm(bob);
    expect(posted(bob)).toBe(1);
    expect((await listOf(bob)).queue).toMatchObject([{ certificate: expect.any(String) }]);
    expect((await listOf(bob)).queue[0]!.withdraw).toBeUndefined();
  });

  it("withdrawals keep their own spacing, the first at once and the next a wait after it, whatever a certificate waits", async () => {
    const { relay, bob } = await chainDown({ certificateSpacing: () => 5 * 60_000 });
    // A second listed Seedelf, posted before the chain went: put on the list as another browser of the phrase would.
    relay.chain = undefined;
    const THIRD = BOB_SEEDELF + "03";
    const third = await another(bob);
    bob.own.push({ name: THIRD, register: third });
    await rememberRegister(bob.store, "preprod", THIRD, third);
    relay.putCertificate("preprod", await certificateOf(bob, THIRD, third));
    relay.chain = (_pool, name) => (name === BOB_SEEDELF + "02" ? "down" : true);
    for (let i = 0; i < 4; i++) {
      await busyFor(6 * 60_000, bob);
      await alarm(bob);
    }
    // Two listed, the third waiting its day.
    expect(relay.certificatesIn("preprod")).toHaveLength(2);
    expect((await listOf(bob)).queue).toHaveLength(1);
    bob.trace.length = 0;
    await busyFor(6 * 60_000, bob);
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    await busyFor(4 * 60_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(1);
    await busyFor(2 * 60_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(2);
    expect(relay.certificatesIn("preprod")).toEqual([]);
  });
});

describe("W-E: Start Messages again keeps its withdrawals where they are (protocol.md §21.7)", { timeout: 180_000 }, () => {
  /** Bob, his made Seedelf and one he turned on by choice (not made here), both listed. */
  async function withTurned(options: Parameters<typeof party>[4] = {}) {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, options);
    const TURNED = BOB_SEEDELF + "02";
    const turned = await another(bob);
    bob.own.push({ name: TURNED, register: turned });
    directory.set(TURNED, turned);
    await turnOn(bob);
    await bob.messaging.answerAt("preprod", TURNED, turned, true);
    await bob.messaging.whenIdle();
    expect(onList(relay, TURNED)).toHaveLength(1);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    bob.trace.length = 0;
    return { relay, bob, TURNED };
  }

  /** Bob, two made Seedelfs listed, then Messages off: the first withdrawal gone, the second waiting its turn. */
  async function offAndWaiting() {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, { certificateSpacing: () => 5 * 60_000 });
    const SECOND = BOB_SEEDELF + "02";
    const second = await another(bob);
    bob.own.push({ name: SECOND, register: second });
    directory.set(SECOND, second);
    await rememberRegister(bob.store, "preprod", SECOND, second);
    await turnOn(bob);
    for (let i = 0; i < 3; i++) {
      await busyFor(6 * 60_000, bob);
      await alarm(bob);
    }
    expect(relay.certificatesIn("preprod")).toHaveLength(2);
    bob.trace.length = 0;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
    expect(marked(bob)).toBe(true);
    return { relay, bob };
  }

  /** Runs `then` once, right after Start again's removal of the inbox's record from the area. */
  function afterInboxRemoved(p: Party, then: () => Promise<void> | void) {
    const remove = p.local.remove.bind(p.local);
    let done = false;
    p.local.remove = async (...keys: string[]) => {
      await remove(...keys);
      if (!done && keys.includes(INBOX_KEY)) {
        done = true;
        await then();
      }
    };
  }

  /** The unlock's run, then an hour of the alarm's. */
  async function later(p: Party) {
    await p.wallet.unlock(PASSWORD);
    await p.messaging.syncAll(["preprod", "mainnet"]);
    await p.messaging.whenIdle();
    for (let i = 0; i < 6; i++) {
      await busyFor(11 * 60_000, p);
      await alarm(p);
    }
  }

  it("a lock right after its records are deleted loses nothing: the Seedelfs turned on by deleted choices, the made one too (W8), are withdrawn after the unlock", async () => {
    const { relay, bob, TURNED } = await withTurned();
    afterInboxRemoved(bob, () => bob.wallet.lock());
    await expect(bob.messaging.clear("preprod")).rejects.toBeInstanceOf(WalletLocked);
    await bob.messaging.whenIdle();
    await later(bob);
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === TURNED)?.on).toBe(false);
    expect(withdrawn(bob)).toBe(2);
    expect(onList(relay, TURNED)).toEqual([]);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("Messages off, a withdrawal still waiting its turn, and the same lock: it goes after the unlock", async () => {
    const { relay, bob } = await offAndWaiting();
    afterInboxRemoved(bob, () => bob.wallet.lock());
    await expect(bob.messaging.clear("preprod")).rejects.toBeInstanceOf(WalletLocked);
    await bob.messaging.whenIdle();
    await later(bob);
    expect(await bob.messaging.isOn("preprod")).toBe(false);
    expect(withdrawn(bob)).toBe(2);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("a sync's lane that begins as the records are deleted finds the list record there, its withdrawal in it", async () => {
    const { relay, bob, TURNED } = await withTurned();
    let lane: Promise<void> | undefined;
    afterInboxRemoved(bob, () => {
      lane = bob.messaging.sync("preprod");
    });
    await bob.messaging.clear("preprod");
    await lane;
    await bob.messaging.whenIdle();
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect(lane).toBeDefined();
    // Both: the made one's choice went too (the 55h gate's W8).
    expect(withdrawn(bob)).toBe(2);
    expect(onList(relay, TURNED)).toEqual([]);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("an inbox that won't open: the switch off's mark stays through Start again, and the made Seedelf's certificate is withdrawn after it", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    // The inbox as a later version left it.
    await bob.store.set("messaging.preprod", { v: 99 });
    bob.restart();
    bob.trace.length = 0;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    await alarm(bob);
    // Nothing withdrawn while it won't open: every pass needs the inbox. The mark stays.
    expect(withdrawn(bob)).toBe(0);
    expect(marked(bob)).toBe(true);
    await bob.messaging.clear("preprod");
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect(await bob.messaging.isOn("preprod")).toBe(false);
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("a read of the list record that fails during it drops neither the withdrawal waiting nor its mark", async () => {
    const { relay, bob } = await offAndWaiting();
    // A new worker, which holds nothing in memory, and an area that errors on the list record's read meanwhile: the
    // clear stops before anything goes (review 4's #2), and pressed again it starts again.
    bob.restart();
    const get = bob.local.get.bind(bob.local) as (key: string) => Promise<unknown>;
    let failing = true;
    (bob.local as unknown as { get: (key: string) => Promise<unknown> }).get = async (key: string) => {
      if (failing && key === LIST_KEY) throw new Error("the area failed");
      return get(key);
    };
    await expect(bob.messaging.clear("preprod")).rejects.toThrow("the area failed");
    failing = false;
    expect(bob.local.data.has(INBOX_KEY)).toBe(true);
    expect(marked(bob)).toBe(true);
    await bob.messaging.clear("preprod");
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    expect((await listOf(bob)).queue).toMatchObject([{ withdraw: true }]);
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect(withdrawn(bob)).toBe(2);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("a failed read of the list record leaves a Seedelf turned on by the inbox's choice as it was, and the clear pressed again withdraws it", async () => {
    // Review 4's #2: the clear went on past that failure and deleted the choice naming the pair, so nothing withdrew it.
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    const TURNED = BOB_SEEDELF + "02";
    const turned = await another(bob);
    bob.own.push({ name: TURNED, register: turned });
    directory.set(TURNED, turned);
    await turnOn(bob);
    await bob.messaging.answerAt("preprod", TURNED, turned, true);
    await bob.messaging.whenIdle();
    expect(onList(relay, TURNED)).toHaveLength(1);
    bob.restart();
    const get = bob.local.get.bind(bob.local) as (key: string) => Promise<unknown>;
    let failing = true;
    (bob.local as unknown as { get: (key: string) => Promise<unknown> }).get = async (key: string) => {
      if (failing && key === LIST_KEY) throw new Error("the area failed");
      return get(key);
    };
    await expect(bob.messaging.clear("preprod")).rejects.toThrow("the area failed");
    failing = false;
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === TURNED)?.on).toBe(true);
    await bob.messaging.clear("preprod");
    await bob.messaging.whenIdle();
    for (let i = 0; i < 6; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === TURNED)?.on).toBe(false);
    expect(onList(relay, TURNED)).toEqual([]);
  });

  it("leaves a made Seedelf turned off as it was after Start again: off, and not listed again (the 55h gate's W8)", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    // Its choice was the inbox's, which Start again deletes: made here, it takes first messages only by its own switch.
    await bob.messaging.clear("preprod");
    await bob.messaging.whenIdle();
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === BOB_SEEDELF)?.on).toBe(false);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
  });
});

describe("the known turn-on lock case, left as it is: a stop between a turn-on's choice and its drop, measured", { timeout: 120_000 }, () => {
  /**
   * Bob: turned off (its withdrawal waiting, the relay out of reach for it: a press's goes at once otherwise, the 55h
   * gate's W8), then on, the list record and the mark left as before the turn-on's drop.
   */
  async function stoppedBetween() {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF, { certificateSpacing: () => 5 * 60_000 });
    await turnOn(bob);
    const register = bob.own[0]!.register;
    const real = relay.fetch;
    relay.fetch = async (url, init) => (url.endsWith("/withdrawals") ? Promise.reject(new TypeError("Failed to fetch")) : real(url, init));
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await bob.messaging.whenIdle();
    const before = (await bob.store.get<Record<string, unknown>>("messagingList.preprod"))!;
    const mark = bob.local.data.get(MARK_KEY);
    expect(before.queue as unknown[]).toHaveLength(1);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await bob.messaging.whenIdle();
    relay.fetch = real;
    await bob.store.set("messagingList.preprod", before);
    bob.local.data.set(MARK_KEY, mark);
    bob.trace.length = 0;
    return { relay, bob };
  }

  it("after a lock: the next unlock's first lane posts the withdrawal, and the certificate is listed again a spacing later", async () => {
    const { relay, bob } = await stoppedBetween();
    await bob.wallet.lock();
    await busyFor(6 * 60_000, bob);
    await bob.wallet.unlock(PASSWORD);
    bob.restart();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    expect(posted(bob)).toBe(0);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    await busyFor(6 * 60_000, bob);
    await alarm(bob);
    expect(posted(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
  });

  it("after a worker stop in the same unlock: the withdrawal goes, and nothing lists the certificate again until the next unlock", async () => {
    const { relay, bob } = await stoppedBetween();
    bob.restart();
    await busyFor(6 * 60_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    for (let i = 0; i < 6; i++) {
      await busyFor(10 * 60_000, bob);
      await alarm(bob);
    }
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === BOB_SEEDELF)?.on).toBe(true);
    expect(posted(bob)).toBe(0);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    bob.restart();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
  });
});

describe("W-F: a Seedelf's turn-off and a pass asked before it", { timeout: 120_000 }, () => {
  it("holds what was so: its mark is written before its choice, so a lock right after the choice leaves it, and the next unlock withdraws", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF, { certificateSpacing: () => 5 * 60_000 });
    await turnOn(bob);
    const set = bob.local.set.bind(bob.local);
    let locking = true;
    bob.local.set = async (key, value) => {
      await set(key, value);
      if (locking && key === INBOX_KEY) {
        locking = false;
        await bob.wallet.lock();
      }
    };
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false).catch(() => undefined);
    await bob.messaging.whenIdle();
    expect(locking).toBe(false);
    expect(marked(bob)).toBe(true);
    expect(withdrawn(bob)).toBe(0);
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("off, on, off, the last while the turn-on's pass waits at the gate, then a lock after its choice: its mark stays, and the next unlock withdraws", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF, { certificateSpacing: () => 5 * 60_000 });
    await turnOn(bob);
    const register = bob.own[0]!.register;
    // Off: its withdrawal waits, the relay out of reach for it (a press's goes at once otherwise, the 55h gate's W8),
    // under the mark.
    const original = relay.fetch;
    relay.fetch = async (url, init) => (url.endsWith("/withdrawals") ? Promise.reject(new TypeError("Failed to fetch")) : original(url, init));
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await bob.messaging.whenIdle();
    expect(marked(bob)).toBe(true);
    bob.trace.length = 0;
    // On again. As its own step ends (its choice written) and it looks for a mark, a lane begins (a grid tick's sync)
    // and holds the gate: the pass it then asks for waits there. The step's own look, before its drop (56e), isn't it.
    const get = bob.local.get.bind(bob.local) as (key: string) => Promise<unknown>;
    const chosen = bob.local.set.bind(bob.local);
    let stepDone = false;
    bob.local.set = async (key, value) => {
      await chosen(key, value);
      if (key === INBOX_KEY) stepDone = true;
    };
    let release: (() => void) | undefined;
    let lane: Promise<void> | undefined;
    let armed = true;
    (bob.local as unknown as { get: (key: string) => Promise<unknown> }).get = async (key: string) => {
      if (armed && stepDone && key === MARK_KEY) {
        armed = false;
        release = holdNext(relay, (url, init) => init.method === "GET" && url.includes("/envelopes"));
        lane = bob.messaging.sync("preprod");
      }
      return get(key);
    };
    const on = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await turns();
    expect(release).toBeDefined();
    // Off again, pressed while that pass waits; the wallet locks right after this turn-off's choice is written.
    const set = bob.local.set.bind(bob.local);
    let locking = true;
    bob.local.set = async (key, value) => {
      await set(key, value);
      if (locking && key === INBOX_KEY) {
        locking = false;
        await bob.wallet.lock();
      }
    };
    const off = bob.messaging.answerAt("preprod", BOB_SEEDELF, register, false).catch((e: unknown) => e);
    await turns();
    release!();
    await lane;
    await on.catch(() => undefined);
    await off;
    await bob.messaging.whenIdle();
    expect(locking).toBe(false);
    // The pass that waited cleared the mark it was asked for; the turn-off's own was written after it, in its step.
    expect(marked(bob)).toBe(true);
    relay.fetch = original;
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    for (let i = 0; i < 3; i++) {
      await busyFor(11 * 60_000, bob);
      await alarm(bob);
    }
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === BOB_SEEDELF)?.on).toBe(false);
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });
});

describe("W-G: a Remove's withdrawal is never dropped as a turn-on", { timeout: 120_000 }, () => {
  it("a sync's lane between its queuing and the inbox's look at the Seedelfs posts it", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const register = bob.own[0]!.register;
    bob.trace.length = 0;
    // A grid tick's sync begins as the Remove's step is about to write the list record it changed.
    let lane: Promise<void> | undefined;
    bob.beforeWrite = (name) => {
      if (name === "messagingList.preprod" && !lane) lane = bob.messaging.sync("preprod");
    };
    // The Remove as withdraw.ts `submitRemove` sends it: the pair forgotten, the chain without it, Messages told.
    await forgetRegisters(bob.store, "preprod", BOB_SEEDELF);
    bob.own.length = 0;
    await bob.messaging.seedelfRemoved("preprod", BOB_SEEDELF, register);
    await bob.messaging.whenIdle();
    await lane;
    await bob.messaging.whenIdle();
    await alarm(bob);
    expect(lane).toBeDefined();
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(marked(bob)).toBe(false);
  });
});

describe("W-H: the test relay answers as the relay does (protocol.md §21.7)", { timeout: 120_000 }, () => {
  /** A certificate's post's bytes for `relay`'s preprod list, its stamp solved at the relay's price. */
  function postOf(relay: ReturnType<typeof checkedRelay>, certificate: string): Uint8Array {
    const bytes = Uint8Array.from(Buffer.from(certificate, "hex"));
    const digest = listingDigest("preprod", bytes);
    const body = new Uint8Array(8 + bytes.length);
    body.set(bytes, 8);
    for (let nonce = 0; ; nonce++) {
      new DataView(body.buffer).setBigUint64(0, BigInt(nonce));
      if (work(digest, body.subarray(0, 8)) >= relay.price) return body;
    }
  }

  it("a withdrawal the relay couldn't save (503 `can't save now`, its certificate put back) is kept, and taken a minute on", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const [own] = relay.certificatesIn("preprod");
    const numbered = relay.lists.get("preprod")!.entries.at(-1)!.number;
    relay.saveFails = 1;
    bob.trace.length = 0;
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    // Posted, and answered 503: kept, its mark too, the certificate listed again after its removal, at a new number.
    expect(withdrawn(bob)).toBe(1);
    expect((await listOf(bob)).queue).toMatchObject([{ withdraw: true }]);
    expect(marked(bob)).toBe(true);
    expect(relay.certificatesIn("preprod")).toEqual([own]);
    expect(relay.lists.get("preprod")!.entries.map((e) => e.kind)).toEqual([2, 1]);
    expect(relay.lists.get("preprod")!.entries.at(-1)!.number).toBeGreaterThan(numbered);
    // A read of the list meanwhile: the removal, then the certificate again. The copy holds it in the end.
    await (bob.messaging as unknown as { readList(n: NetworkName): Promise<unknown> }).readList("preprod");
    await bob.messaging.whenIdle();
    expect((await listOf(bob)).certificates).toEqual([own]);
    // Not before its minute; then again, and taken.
    await busyFor(30_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(1);
    await busyFor(31_000, bob);
    await alarm(bob);
    expect(withdrawn(bob)).toBe(2);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect((await listOf(bob)).queue).toEqual([]);
    expect(marked(bob)).toBe(false);
  });

  it("its check 3″ counts a Seedelf's withdrawn and listed certificates together, as the relay's (list.rs `too_often`)", async () => {
    const relay = checkedRelay();
    relay.withdrawnMost = 2;
    const wasm = loadTestWasm();
    const seedelf = wasm.SeedelfKey.random();
    const name = strange("7c00", 0);
    const register = registerOf(wasm, seedelf);
    const made = () => {
      const messaging = wasm.MessagingKey.random("preprod");
      try {
        return (JSON.parse(wasm.messagingCertificate(seedelf, messaging, JSON.stringify({ network: "preprod", name, register }))) as { certificate: string })
          .certificate;
      } finally {
        messaging.free();
      }
    };
    const client = relay.client("preprod");
    try {
      // One listed, none withdrawn: a second key's is taken. Then two listed: check 3″ comes before the room's two.
      expect(await client.postCertificate(postOf(relay, made()))).toMatchObject({ kind: "kept", fresh: true });
      expect(await client.postCertificate(postOf(relay, made()))).toMatchObject({ kind: "kept", fresh: true });
      expect(await client.postCertificate(postOf(relay, made()))).toMatchObject({ kind: "refused", status: 409, conflict: "tooOften" });
    } finally {
      seedelf.free();
    }
  });

  it("bounds a Seedelf's name whatever its registers, its certificates, removals and withdrawn registers together, as the relay (the 55h gate's R1)", async () => {
    const relay = checkedRelay();
    const wasm = loadTestWasm();
    const seedelf = wasm.SeedelfKey.random();
    const name = strange("7f00", 0);
    /** A certificate of `name` at a register of its own: one spend moves many Seedelfs, each to a register check 3″ counts afresh. */
    const made = () => {
      const messaging = wasm.MessagingKey.random("preprod");
      try {
        const register = registerOf(wasm, seedelf);
        return (JSON.parse(wasm.messagingCertificate(seedelf, messaging, JSON.stringify({ network: "preprod", name, register }))) as { certificate: string })
          .certificate;
      } finally {
        messaging.free();
      }
    };
    const client = relay.client("preprod");
    try {
      // Listed, then dropped for the chain, four times, each at a register of its own: a removal in its place, and a
      // withdrawn record at that register, two each (R2); then eight listed and kept, the last the sixteenth.
      for (let i = 0; i < 4; i++) {
        const certificate = made();
        expect(await client.postCertificate(postOf(relay, certificate))).toMatchObject({ kind: "kept", fresh: true });
        relay.removeCertificate("preprod", certificate);
      }
      for (let i = 0; i < 8; i++) expect(await client.postCertificate(postOf(relay, made()))).toMatchObject({ kind: "kept", fresh: true });
      // Sixteen for the name: a new register's is refused in check 3″'s words, which the wallet reads as too often.
      expect(await client.postCertificate(postOf(relay, made()))).toEqual({ kind: "refused", status: 409, conflict: "tooOften" });
      // Another name's is taken.
      expect(await client.postCertificate(postOf(relay, strangers(strange("7f00", 1)).certificates[0]!))).toMatchObject({ kind: "kept", fresh: true });
    } finally {
      seedelf.free();
    }
  });

  it("retires a certificate it drops for the chain as a withdrawal's: those bytes are never listed again (the 55h gate's R2)", async () => {
    const relay = checkedRelay();
    const client = relay.client("preprod");
    const [certificate] = strangers(strange("7f01", 0)).certificates;
    expect(await client.postCertificate(postOf(relay, certificate!))).toMatchObject({ kind: "kept", fresh: true });
    relay.removeCertificate("preprod", certificate!);
    expect(await client.postCertificate(postOf(relay, certificate!))).toEqual({ kind: "refused", status: 409, conflict: "withdrawn" });
  });

  it("says an hour for a full list, and for the chain not read now as long as the test sets, each a wait of certificates alone", async () => {
    const relay = checkedRelay();
    const client = relay.client("preprod");
    relay.chain = () => "down";
    expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 0)).certificates[0]!))).toEqual({ kind: "wait", scope: "listing", retryAfterMs: 60_000 });
    relay.chainRetryAfter = 86_400;
    expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 1)).certificates[0]!))).toEqual({ kind: "wait", scope: "listing", retryAfterMs: 86_400_000 });
    relay.chain = undefined;
    relay.listCap = 0;
    expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 2)).certificates[0]!))).toEqual({ kind: "wait", scope: "listing", retryAfterMs: HOUR_MS });
    // The relay's own words for the rest, as relay.ts reads them (W-D): `busy` holds every post, a withdrawal's too; the
    // address's window, a 429 whose words are check 4's (preprod's chain look past it among them), that post's own wait.
    const real = relay.fetch;
    const answering = (status: number, error: string, retryAfter: string) => {
      relay.fetch = async (url, init) =>
        init.method === "POST" ? new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "retry-after": retryAfter } }) : real(url, init);
    };
    answering(503, "busy", "60");
    expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 3)).certificates[0]!))).toEqual({ kind: "wait", scope: "network", retryAfterMs: 60_000 });
    answering(429, "this address's share of the pool is full for now", String(37 * 3600));
    expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 4)).certificates[0]!))).toEqual({ kind: "wait", scope: "size", retryAfterMs: 37 * HOUR_MS });
    // The edge's traffic allowances (edge.rs, protocol.md §17.4) hold every request, a withdrawal's too (review 4's #4).
    for (const [i, words] of ["over the traffic allowance", "messaging is over its traffic allowance"].entries()) {
      answering(503, words, "3600");
      expect(await client.postCertificate(postOf(relay, strangers(strange("7d00", 5 + i)).certificates[0]!))).toEqual({ kind: "wait", scope: "network", retryAfterMs: HOUR_MS });
    }
    relay.fetch = real;
  });

  it("its cap counts a withdrawn digest as 8 bytes with its Seedelf's record once, and check 3′ looks at that Seedelf and register, as list.rs", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const [own] = relay.certificatesIn("preprod");
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(relay.certificatesIn("preprod")).toEqual([]);
    // The removal's 32 bytes, the withdrawn digest's first 8, and its Seedelf's record: its name's length, its name and
    // its 96-byte register.
    const used = 32 + 8 + 1 + BOB_SEEDELF.length / 2 + 96;
    const client = relay.client("preprod");
    const next = strangers(strange("7e00", 0)).certificates[0]!;
    relay.listCap = used + next.length / 2 - 1;
    expect(await client.postCertificate(postOf(relay, next))).toEqual({ kind: "wait", scope: "listing", retryAfterMs: HOUR_MS });
    relay.listCap = used + next.length / 2;
    expect(await client.postCertificate(postOf(relay, next))).toMatchObject({ kind: "kept", fresh: true });
    // The withdrawn bytes again: never listed again (check 3′).
    relay.listCap = 1 << 20;
    expect(await client.postCertificate(postOf(relay, own!))).toEqual({ kind: "refused", status: 409, conflict: "withdrawn" });
  });
});

describe("the wallet's own rate limit, which no lane waits on (chunk 54's *Before Messages opens on mainnet*; chunk 56's 56e)", () => {
  it("a list read the limit would hold back stops there, part of the list, with no wait; the next reads on to the end", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    relay.listPageCount = 1;
    const theirs = Array.from({ length: 3 }, (_, i) => strangers(strange("7c00", i)).certificates[0]!);
    for (const c of theirs) relay.putCertificate("preprod", c);
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    // One pool page and two list pages a window: the third list page would wait.
    let slept = 0;
    relay.limit = new RateLimit(PAGE_UNITS + 2 * LIST_PAGE_UNITS, 30_000, () => clock.now, async (ms) => {
      slept += ms;
      clock.now += ms;
    });
    const listReads = () => bob.trace.filter((s) => s.startsWith(`GET ${CERTIFICATES}`)).length;
    bob.trace.length = 0;
    await alarm(bob);
    expect(slept).toBe(0);
    expect(listReads()).toBe(2);
    let copy = await listOf(bob);
    expect(copy.behind).toBe(true);
    expect(theirs.filter((c) => copy.certificates.includes(c)).length).toBeLessThan(theirs.length);
    // The window's 30 s on: the next run reads on from there, to the list's end.
    clock.now += 30_000;
    await bob.wallet.touch();
    await alarm(bob);
    expect(slept).toBe(0);
    copy = await listOf(bob);
    expect(copy.behind).toBe(false);
    expect(theirs.every((c) => copy.certificates.includes(c))).toBe(true);
    delete relay.limit;
  });

  it("one held back at its first page leaves a whole copy whole, and the next run reads it (56e's review)", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const theirs = strangers(strange("7d00", 0)).certificates[0]!;
    relay.putCertificate("preprod", theirs);
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    expect((await listOf(bob)).behind).toBe(false);
    // One pool page a window: the list's first page would wait.
    relay.limit = new RateLimit(PAGE_UNITS, 30_000, () => clock.now, async (ms) => {
      clock.now += ms;
    });
    const listReads = () => bob.trace.filter((s) => s.startsWith(`GET ${CERTIFICATES}`)).length;
    bob.trace.length = 0;
    await alarm(bob);
    expect(listReads()).toBe(0);
    expect((await listOf(bob)).behind).toBe(false);
    delete relay.limit;
    clock.now += 30_000;
    await bob.wallet.touch();
    await alarm(bob);
    expect(listReads()).toBeGreaterThan(0);
    expect((await listOf(bob)).certificates).toContain(theirs);
  });

  it("a press waits for the limit before its lane, then reads the list to its end", async () => {
    const relay = checkedRelay();
    const directory = new Map<string, RegisterHex>();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(alice, bob);
    let slept = 0;
    // The window used up by a sync just now: a press's list page waits its 30 s, outside the lane.
    relay.limit = new RateLimit(PAGE_UNITS, 30_000, () => clock.now, async (ms) => {
      slept += ms;
      clock.now += ms;
    });
    await relay.limit.take(PAGE_UNITS);
    const cid = await alice.messaging.start("preprod", BOB_SEEDELF, "hello");
    expect(cid).toBeTruthy();
    expect(slept).toBe(30_000);
    delete relay.limit;
    await alice.messaging.whenIdle();
  });
});

// A withdrawal the maker itself refused (the 56h gate's review of its fixes). Since that gate the crate reads a
// withdrawal back, as the relay does, before it returns it, and refuses one that doesn't check (`invalid_withdrawal`):
// a fault while making it, which says nothing of the certificate. The posting run took every refusal of the binding's
// for a certificate that isn't the key's, and dropped the entry, the mark going with it: the certificate stayed listed,
// with nothing left to take it down, and the Seedelf, turned off, read to every writer as taking messages.
describe("a withdrawal its own maker refused once", { timeout: 120_000 }, () => {
  it("stays queued, and a later run makes and posts it", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
    const wasm = loadTestWasm();
    let faults = 1;
    bob.restart({
      ...wasm,
      messagingWithdrawal: (key, request) => (faults-- > 0 ? JSON.stringify({ refused: "invalid_withdrawal" }) : wasm.messagingWithdrawal(key, request)),
    });
    bob.trace.length = 0;
    // Bob turns his Seedelf off: its withdrawal is made at once, and the maker refuses it this once.
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(faults).toBeLessThanOrEqual(0);
    // Still to go: in the stored queue, its mark standing, to be made again a first wait on (MOVED_BACKOFF_MS).
    const stored = await bob.store.get<{ queue?: Array<{ withdraw?: true; tries?: number; after: number }> }>("messagingList.preprod");
    const waiting = (stored?.queue ?? []).filter((q) => q.withdraw);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ tries: 1, after: clock.now + MOVED_BACKOFF_MS[0]! });
    expect(bob.local.data.has("seedelf.private.messagingWithdraw.preprod")).toBe(true);
    // His only Seedelf, so Messages are off with it (the owner, 2026-12-04): the alarm's runs work the withdrawals.
    expect((await bob.preferences.get()).messaging.preprod).toBe(false);
    // Not before then: a run meanwhile posts nothing, and holds nothing behind it up.
    await alarm(bob);
    expect(bob.trace.filter((s) => s === `POST ${WITHDRAWALS}`)).toEqual([]);
    // Then a run of the alarm's.
    await busyFor(MOVED_BACKOFF_MS[0]! + 1000, bob);
    await alarm(bob);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(bob.trace.filter((s) => s === `POST ${WITHDRAWALS}`)).toHaveLength(1);
  });

  it("control: one the bindings refuse for its certificate still leaves the queue", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const wasm = loadTestWasm();
    bob.restart({ ...wasm, messagingWithdrawal: () => JSON.stringify({ refused: "not_for_this_key" }) });
    bob.trace.length = 0;
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    const stored = await bob.store.get<{ queue?: Array<{ withdraw?: true }> }>("messagingList.preprod");
    expect((stored?.queue ?? []).filter((q) => q.withdraw)).toEqual([]);
    expect(bob.trace.filter((s) => s === `POST ${WITHDRAWALS}`)).toEqual([]);
  });
});

