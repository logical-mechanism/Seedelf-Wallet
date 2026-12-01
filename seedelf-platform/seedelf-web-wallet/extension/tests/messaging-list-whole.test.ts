// The certificate list read whole at a press (chunk 56's 56h gate; the seams and worker lenses' finding).
//
// A wallet's copy of a pool's list has a room (LIST_ROOM_BYTES, some 600 certificates) and the relay's list holds far
// more. Past the room the copy lets whole Seedelfs go, the oldest listed first, and can no longer say that a Seedelf
// has no certificate: a first message to one it let go was refused "That Seedelf doesn't take messages." with its good
// certificate on the relay's list, and whoever listed a few hundred Seedelfs after it made that so for every writer.
//
// So a press whose copy let certificates go reads the relay's whole list again, from its start to its end
// (`wholeList`), and decides on that: whichever Seedelf the press is about, and whether the copy holds its certificates
// or not, so the relay learns nothing of it.
import type * as WasmTypes from "@seedelf/wasm";
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { RateLimit } from "../src/background/koios";
import { NoCertificate, WHOLE_LIST_WAITS } from "../src/background/messaging";
import { LIST_PAGE_UNITS } from "../src/background/relay";
import type { NetworkName } from "../src/networks";
import { loadTestWasm } from "./fakes";
import {
  ALICE_SEEDELF,
  BOB_SEEDELF,
  CAROL_SEEDELF,
  checkedRelay,
  clock,
  type Directory,
  type FakeRelay,
  pair,
  party,
  type Party,
  relist,
  synced,
  talking,
  turnOn,
} from "./messaging-harness";

const CERTIFICATES = "/messaging/v1/preprod/certificates";
const ENVELOPES = "/messaging/v1/preprod/envelopes";

/** A register of `seedelf`'s key, as a Seedelf's datum holds one. */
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
 * A stranger's Seedelf `name` at a register of a fresh key, and `keys` good certificates of it there, each naming a
 * messaging key of its own.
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

/** A short Seedelf name of the tests' own, and a real one's 32 bytes (token_name.ak). */
const short = (tag: string, i: number) => "5eed0e1f00" + tag + i.toString(16).padStart(2, "0");
const name32 = (tag: string, i: number) => "5eed0e1f" + tag + i.toString(16).padStart(54, "0");

/** The list record's copy as stored: its certificates in hex, and whether its room let some go. */
async function copyOf(p: Pick<Party, "store">) {
  const stored = await p.store.get<{ certificates?: string[]; trimmed?: true }>("messagingList.preprod");
  return { certificates: (stored?.certificates ?? []).map((b) => Buffer.from(b, "base64").toString("hex")), trimmed: stored?.trimmed === true };
}

/** `p`'s worker again, its copy's room holding what it stores now and `more` bytes: a couple of certificates. */
async function roomFor(p: Party, more: number): Promise<void> {
  const stored = await p.store.get<object>("messagingList.preprod");
  expect(stored).toBeDefined();
  p.restart(undefined, { listRoomBytes: JSON.stringify(stored).length + more });
}

/** `count` strangers' Seedelfs listed now, one good certificate each: what fills a small room. */
function fill(relay: ReturnType<typeof checkedRelay>, tag: string, count = 6) {
  return Array.from({ length: count }, (_, i) => {
    const made = strangers(short(tag, i));
    relay.putCertificate("preprod", made.certificates[0]!);
    return { name: short(tag, i), ...made };
  });
}

/** `p`'s first message to `name`: its cid, or what refused it. */
async function startTo(p: Party, name: string): Promise<{ cid: string } | { refused: string }> {
  try {
    const cid = await p.messaging.start("preprod", name, "hello");
    await p.messaging.whenIdle();
    return { cid };
  } catch (e) {
    await p.messaging.whenIdle();
    return { refused: e instanceof NoCertificate ? `NoCertificate: ${e.message}` : String(e) };
  }
}

type Whole = { read: "ended"; certificates: Map<string, string> } | { read: "more" | "failed" };
/** The service's own read of the relay's whole list for `wanted`. */
const wholeList = (p: Party, wanted: string[], mayAsk: () => Promise<boolean> = async () => true) =>
  (p.messaging as unknown as { wholeList(network: NetworkName, wanted: Set<string>, mayAsk: () => Promise<boolean>): Promise<Whole> }).wholeList(
    "preprod",
    new Set(wanted),
    mayAsk,
  );
const pairKey = (name: string, register: RegisterHex) => `${name}:${register.generator}${register.publicValue}`;

/** The relay's requests that say what a press asked of the list and posted, in order. */
const asked = (relay: ReturnType<typeof checkedRelay>) => relay.calls.filter((c) => c.includes(CERTIFICATES) || c.startsWith("POST "));

describe("a first message where the copy's room let certificates go (the 56h gate)", { timeout: 600_000 }, () => {
  it("reaches a Seedelf the copy let go: the press reads the relay's whole list again, and writes on its one certificate", async () => {
    const { relay, alice, bob } = await pair();
    await roomFor(alice, 1200);
    fill(relay, "73");
    relay.calls.length = 0;
    const started = await startTo(alice, BOB_SEEDELF);
    expect(started).toEqual({ cid: expect.any(String) });
    // Her copy holds none of Bob's: it was read from the list's start, with no cursor, before the message went.
    const copy = await copyOf(alice);
    expect(copy.trimmed).toBe(true);
    expect(copy.certificates.some((c) => c.includes(BOB_SEEDELF))).toBe(false);
    expect(asked(relay)).toEqual([expect.stringMatching(/^GET .*\/certificates\?after=\d+$/), `GET ${CERTIFICATES}`, `POST ${ENVELOPES}`]);
    // And it's one Bob reads.
    await synced(bob);
    expect((await bob.messaging.overview("preprod")).requests.map((r) => r.cid)).toEqual(["cid" in started ? started.cid : ""]);
  });

  it("the room as it is: 330 Seedelfs listed after her, two keys' certificates each, don't take away a Seedelf a writer reached", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const carol = strangers(CAROL_SEEDELF);
    directory.set(CAROL_SEEDELF, carol.register);
    relay.putCertificate("preprod", carol.certificates[0]!);
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    await turnOn(alice);
    expect((await copyOf(alice)).certificates).toContain(carol.certificates[0]);
    // 660 entries after Carol's, the most a Seedelf at one register is listed with (list.rs MOST_FOR_A_SEEDELF), each a
    // real Seedelf's 32-byte name: past LIST_ROOM_BYTES, so hers goes from the copy.
    for (let i = 0; i < 330; i++) for (const c of strangers(name32("b2", i), 2).certificates) relay.putCertificate("preprod", c);
    const started = await startTo(alice, CAROL_SEEDELF);
    expect((await copyOf(alice)).certificates).not.toContain(carol.certificates[0]);
    expect(started).toEqual({ cid: expect.any(String) });
  });

  it("still refuses what the relay's whole list refuses: no certificate, two keys' certificates, and one the relay took off", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    await turnOn(alice);
    const none = strangers(short("a0", 0));
    const two = strangers(short("a0", 1), 2);
    const gone = strangers(short("a0", 2));
    for (const [name, made] of [
      [short("a0", 0), none],
      [short("a0", 1), two],
      [short("a0", 2), gone],
    ] as const)
      directory.set(name, made.register);
    for (const c of [...two.certificates, ...gone.certificates]) relay.putCertificate("preprod", c);
    await roomFor(alice, 1200);
    fill(relay, "74");
    relay.removeCertificate("preprod", gone.certificates[0]!);
    for (const name of [short("a0", 0), short("a0", 1), short("a0", 2)]) {
      expect(await startTo(alice, name), name).toEqual({ refused: "NoCertificate: That Seedelf doesn't take messages." });
    }
    expect((await copyOf(alice)).trimmed).toBe(true);
    expect((await alice.messaging.overview("preprod")).conversations).toEqual([]);
  });

  it("asks the relay the same whichever Seedelf is written to, one the copy let go or one it holds", async () => {
    const { relay, directory, alice } = await pair();
    await roomFor(alice, 1200);
    const filled = fill(relay, "75");
    const newest = filled.at(-1)!;
    directory.set(newest.name, newest.register);
    await relist(alice);
    const copy = await copyOf(alice);
    expect(copy.trimmed).toBe(true);
    expect(copy.certificates).toContain(newest.certificates[0]);
    expect(copy.certificates.some((c) => c.includes(BOB_SEEDELF))).toBe(false);

    relay.calls.length = 0;
    expect(await startTo(alice, BOB_SEEDELF)).toEqual({ cid: expect.any(String) });
    const toOneLetGo = asked(relay);
    await relist(alice);
    relay.calls.length = 0;
    expect(await startTo(alice, newest.name)).toEqual({ cid: expect.any(String) });
    const toOneHeld = asked(relay);

    expect(toOneLetGo).toEqual([expect.stringMatching(/^GET .*\/certificates\?after=\d+$/), `GET ${CERTIFICATES}`, `POST ${ENVELOPES}`]);
    expect(toOneHeld).toEqual(toOneLetGo);
  });

  it("asks nothing more where the copy holds the whole list", async () => {
    const { relay, alice } = await pair();
    expect((await copyOf(alice)).trimmed).toBe(false);
    relay.calls.length = 0;
    expect(await startTo(alice, BOB_SEEDELF)).toEqual({ cid: expect.any(String) });
    expect(asked(relay)).toEqual([expect.stringMatching(/^GET .*\/certificates\?after=\d+$/), `POST ${ENVELOPES}`]);
  });
});

describe("a reveal's check where the copy's room let certificates go (the 56h gate)", { timeout: 120_000 }, () => {
  it("fails a reveal whose Seedelf has no certificate on the relay's whole list, never leaving it to be pressed for good", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    await synced(bob);
    const hers = relay.certificatesIn("preprod").find((c) => c.includes(ALICE_SEEDELF))!;
    fill(relay, "76");
    await roomFor(bob, 600);
    // The relay takes hers off, as its chain check does for a Seedelf that moved.
    relay.removeCertificate("preprod", hers);
    relay.calls.length = 0;
    await bob.messaging.checkReveals("preprod", cid);
    expect((await copyOf(bob)).trimmed).toBe(true);
    expect(asked(relay)).toEqual([expect.stringMatching(/^GET .*\/certificates\?after=\d+$/), `GET ${CERTIFICATES}`]);
    expect((await bob.messaging.thread("preprod", cid)).messages.at(-1)).toMatchObject({ reveal: { status: "failed" } });
  });
});

describe("the read of the relay's whole list (`wholeList`)", { timeout: 120_000 }, () => {
  it("reads page after page to the end, takes out what a removal names, and starts again from a gap's page", async () => {
    const { relay, alice, bob } = await pair();
    const bobs = pairKey(BOB_SEEDELF, bob.own[0]!.register);
    const filled = fill(relay, "77", 9);
    const taken = filled[3]!;
    relay.removeCertificate("preprod", taken.certificates[0]!);
    // Two entries a page, and the second page asked says the list was renumbered: it starts from the oldest again.
    relay.listPageCount = 2;
    const fetch = relay.fetch.bind(relay);
    relay.fetch = async (url, init) => {
      const answer = await fetch(url, init);
      if (init.method === "GET" && url.endsWith(CERTIFICATES)) relay.listGapOnce = true;
      return answer;
    };
    relay.calls.length = 0;
    const whole = await wholeList(alice, [bobs, pairKey(taken.name, taken.register), pairKey(filled[8]!.name, filled[8]!.register)]);
    expect(whole.read).toBe("ended");
    const found = whole.read === "ended" ? [...whole.certificates.values()] : [];
    expect(found.filter((c) => c.includes(BOB_SEEDELF))).toHaveLength(1);
    expect(found).toContain(filled[8]!.certificates[0]);
    expect(found).not.toContain(taken.certificates[0]);
    expect(found).toHaveLength(2);
    // From the start, with no cursor; every page after it by the cursor the last gave.
    const pages = relay.calls.filter((c) => c.includes(CERTIFICATES));
    expect(pages[0]).toBe(`GET ${CERTIFICATES}`);
    // The gap was met, on the second page, and the list read through after it: more pages than its entries fill.
    expect(relay.listGapOnce).toBe(false);
    expect(pages.length).toBeGreaterThan(Math.ceil(relay.lists.get("preprod")!.entries.length / 2));
    for (const page of pages.slice(1)) expect(page).toMatch(/\/certificates\?after=\d+$/);
    // Nothing of it is kept: the copy is as it was.
    expect((await copyOf(alice)).certificates.some((c) => c.includes(short("77", 8)))).toBe(false);
  });

  it("waits for the wallet's own rate limit between its lanes, and reads on from where it stopped", async () => {
    const { relay, alice, bob } = await pair();
    fill(relay, "78", 9);
    relay.listPageCount = 1;
    let slept = 0;
    // Three list pages a window.
    relay.limit = new RateLimit(3 * LIST_PAGE_UNITS, 30_000, () => clock.now, async (ms) => {
      slept += ms;
      clock.now += ms;
    });
    try {
      relay.calls.length = 0;
      const whole = await wholeList(alice, [pairKey(BOB_SEEDELF, bob.own[0]!.register)]);
      expect(whole.read).toBe("ended");
      expect(whole.read === "ended" ? whole.certificates.size : 0).toBe(1);
      expect(slept).toBeGreaterThanOrEqual(60_000);
      // No page asked twice: each lane went on from the last one's cursor.
      const pages = relay.calls.filter((c) => c.includes(CERTIFICATES));
      expect(new Set(pages).size).toBe(pages.length);
    } finally {
      delete relay.limit;
    }
  });

  it("reads a long list to its end at a page a lane, however many lanes the limit makes of it", async () => {
    const { relay, alice, bob } = await pair();
    // More pages than the read may wait idle in a row (WHOLE_LIST_WAITS), each a lane of its own: the limit lets one
    // list page go in a window.
    expect(WHOLE_LIST_WAITS).toBeLessThan(70);
    fill(relay, "7a", 70);
    relay.listPageCount = 1;
    relay.limit = new RateLimit(LIST_PAGE_UNITS, 30_000, () => clock.now, async (ms) => {
      clock.now += ms;
    });
    try {
      relay.calls.length = 0;
      const whole = await wholeList(alice, [pairKey(BOB_SEEDELF, bob.own[0]!.register)]);
      expect(whole.read).toBe("ended");
      expect(whole.read === "ended" ? whole.certificates.size : 0).toBe(1);
      expect(relay.calls.filter((c) => c.includes(CERTIFICATES)).length).toBeGreaterThan(70);
    } finally {
      delete relay.limit;
    }
  });

  it("leaves the gate a turn between its lanes: a screen's read gets through while a long list is read", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    // Three lanes' worth of pages, each answered with no wait: nothing but the read's own gap spaces them.
    fill(relay, "7b", 40);
    relay.listPageCount = 1;
    relay.calls.length = 0;
    const pagesNow = () => relay.calls.filter((c) => c.includes(CERTIFICATES)).length;
    const whole = wholeList(alice, [pairKey(BOB_SEEDELF, bob.own[0]!.register)]);
    // A thread's read, which waits at the gate while a lane runs.
    let readAt = -1;
    const thread = alice.messaging.thread("preprod", cid).then((t) => {
      readAt = pagesNow();
      return t;
    });
    expect((await whole).read).toBe("ended");
    expect((await thread).conversation.cid).toBe(cid);
    const pages = pagesNow();
    expect(pages).toBeGreaterThan(40);
    // Answered between two lanes, not after the last.
    expect(readAt).toBeGreaterThan(0);
    expect(readAt).toBeLessThan(pages);
  });

  it("never has a lane wait for the take of the wallet's own message: its pages' times say nothing of what a sync found", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    fill(relay, "7e", 40);
    // Her copy at the list's end, so no list read of hers but the whole one asks a page it asks.
    await relist(alice);
    const list = relay.lists.get("preprod")!;
    const entries = list.entries.length;
    const copyCursor = String(list.next - 1n);
    // A message for her in the pool, not taken yet.
    await bob.messaging.send("preprod", cid, "while you read the list");
    await bob.messaging.whenIdle();

    relay.listPageCount = 1;
    alice.trace.length = 0;
    const real: FakeRelay["fetch"] = relay.fetch;
    let wholePages = 0;
    let syncDone: Promise<void> | undefined;
    relay.fetch = async (url, init) => {
      const u = new URL(url);
      if (init.method === "GET" && u.pathname === CERTIFICATES && u.searchParams.get("after") !== copyCursor) {
        wholePages++;
        // Lane 1's first page: a sync lane of hers starts beside it, as a page's poll at a tick starts one.
        if (wholePages === 1) syncDone = alice.messaging.sync("preprod");
        // Lane 1's last page: once that sync lane has ended, its batch due to the runner.
        if (wholePages === 16) await syncDone;
      }
      return real(url, init);
    };
    let whole: Whole = { read: "failed" };
    try {
      whole = await wholeList(alice, [pairKey(BOB_SEEDELF, bob.own[0]!.register)]);
    } finally {
      relay.fetch = real;
      relay.listPageCount = 1000;
    }
    await alice.messaging.whenIdle();
    expect(whole.read).toBe("ended");
    // The whole read's own pages, one entry a page (a sync's read of her copy, at its end, asks `after` its cursor).
    const pages = alice.trace.flatMap((s, i) => (s.startsWith(`GET ${CERTIFICATES}`) && !s.endsWith(`after=${copyCursor}`) ? [i] : []));
    expect(pages.length).toBe(entries);
    const take = alice.trace.findIndex((s) => s === "open" || s === "receive");
    expect(take, "her message was taken").toBeGreaterThan(0);
    // The second lane's first page came before the take, which the gate's turn let begin and never waited for.
    expect(pages[16]!).toBeLessThan(take);
  });

  it("is `failed` where the relay doesn't answer or the wallet may not ask, and a press then says why", async () => {
    const { relay, alice, bob } = await pair();
    const bobs = pairKey(BOB_SEEDELF, bob.own[0]!.register);
    expect((await wholeList(alice, [bobs], async () => false)).read).toBe("failed");
    relay.up = false;
    expect((await wholeList(alice, [bobs])).read).toBe("failed");
    relay.up = true;
    // A press: the copy's own read answers, then the whole list's read doesn't.
    await roomFor(alice, 1200);
    fill(relay, "79");
    await relist(alice);
    const fetch = relay.fetch.bind(relay);
    relay.fetch = async (url, init) => {
      if (init.method === "GET" && url.endsWith(CERTIFICATES)) throw new TypeError("Failed to fetch");
      return fetch(url, init);
    };
    expect(await startTo(alice, BOB_SEEDELF)).toEqual({
      refused: expect.stringContaining("Can't reach the server to see whether that Seedelf takes messages."),
    });
    expect((await alice.messaging.overview("preprod")).conversations).toEqual([]);
  });
});
