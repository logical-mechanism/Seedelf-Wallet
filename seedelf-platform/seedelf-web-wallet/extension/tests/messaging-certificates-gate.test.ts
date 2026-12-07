// Chunk 55's gate (55h, 2026-11-29): the worker's own certificates and their withdrawals, held to what the gate's
// reviewers found and the owner's calls on them. Each test fails on the worker before its fix.
//
// W1: what the relay said it held of a certificate of the wallet's own is so for one unlock, and only until the list
// says otherwise. W2: withdrawals still waiting are counted for Remove wallet and said on the Messages page, and where
// only their mark stands it says the wallet is still making sure. W3: Messages off withdraws every certificate of the
// wallet's own, whichever browser listed it (a pass with no kept view of the contract isn't done), and a Seedelf off
// here whose own certificate is listed says so. W4: a 409 `withdrawn` makes the certificate again a while after, a few
// times an unlock. W5: a clock set back holds no post longer than the wait it was given. Round 2 of the merged
// review's items (G1, G2, G4, G5) sits with the item it fixes. W6: Show my Seedelf offers only a Seedelf taking messages, a reveal's check says
// why it couldn't read the list, and a Remove with Messages never on writes nothing. W8 (the owner, 2026-11-29): a
// Seedelf is listed at its own switch's press alone, at once; nothing is listed at the switch or at a mint.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { CERTIFICATE_SPACING_MS, QUIET_BACKOFF_MS, SESSION_READ_AFTER, UNKNOWN_ANSWERS, VIEW_AGAIN_MS } from "../src/background/messaging";
import { forgetRegisters, rememberRegister } from "../src/background/minted-by";
import { loadTestWasm } from "./fakes";
import {
  another,
  ALICE_SEEDELF,
  BOB_SEEDELF,
  busyFor,
  CAROL_SEEDELF,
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
  turns,
  type Wasm,
} from "./messaging-harness";

const CERTIFICATES = "/messaging/v1/preprod/certificates";
const WITHDRAWALS = "/messaging/v1/preprod/withdrawals";
const ENVELOPES = "/messaging/v1/preprod/envelopes";
const HOUR_MS = 3600_000;

/** The certificate posts and the withdrawals' posts `p`'s worker made. */
const posted = (p: Party) => p.trace.filter((s) => s === `POST ${CERTIFICATES}`).length;
const withdrawn = (p: Party) => p.trace.filter((s) => s === `POST ${WITHDRAWALS}`).length;

/** A run of the alarm's, and everything it started. */
async function alarm(p: Party) {
  await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
  await p.messaging.whenIdle();
}

/** What a certificate names, checked by the WebAssembly's own check: undefined for one that doesn't check. */
function named(certificate: string): { name: string; register: RegisterHex; messaging: string } | undefined {
  const answer = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate }))) as {
    name: string;
    register: RegisterHex;
    messaging: string;
    refused?: string;
  };
  return answer.refused ? undefined : answer;
}

/** The certificates the relay's list holds for the pair, each checked. */
function onList(relay: ReturnType<typeof checkedRelay>, name: string, register: RegisterHex): Array<{ certificate: string; messaging: string }> {
  return relay.certificatesIn("preprod").flatMap((certificate) => {
    const n = named(certificate);
    return n && n.name === name && n.register.generator === register.generator && n.register.publicValue === register.publicValue
      ? [{ certificate, messaging: n.messaging }]
      : [];
  });
}

/** The list record's queue as stored, its certificates in hex. */
async function queueOf(p: Pick<Party, "store">) {
  const stored = await p.store.get<{ queue?: Array<{ certificate: string; after: number; withdraw?: true }> }>("messagingList.preprod");
  return (stored?.queue ?? []).map((q) => ({ ...q, certificate: Buffer.from(q.certificate, "base64").toString("hex") }));
}

/** `p` holding two more Seedelfs it made here, beside its first: three in all, none turned on yet. */
async function threeMade(p: Party, directory: Directory): Promise<string[]> {
  const names = [BOB_SEEDELF + "02", BOB_SEEDELF + "03"];
  for (const name of names) {
    const register = await another(p);
    p.own.push({ name, register });
    directory.set(name, register);
    await rememberRegister(p.store, "preprod", name, register);
  }
  return [BOB_SEEDELF, ...names];
}

/** The `i`th stranger's Seedelf, at a register of a fresh key, and its certificate there from a messaging key of its own. */
async function strangerCertificate(i: number): Promise<{ name: string; certificate: string }> {
  const wasm = loadTestWasm();
  const seedelf = wasm.SeedelfKey.random();
  const messaging = wasm.MessagingKey.random("preprod");
  const base = seedelf.baseRegister();
  const r = wasm.rerandomize(base);
  try {
    const name = "5eed0e1f00" + "7c" + i.toString(16).padStart(2, "0");
    const register = { generator: r.generator, publicValue: r.publicValue };
    const { certificate } = JSON.parse(wasm.messagingCertificate(seedelf, messaging, JSON.stringify({ network: "preprod", name, register }))) as {
      certificate: string;
    };
    return { name, certificate };
  } finally {
    r.free();
    base.free();
    messaging.free();
    seedelf.free();
  }
}

describe("W1: what the relay said it held of a certificate of the wallet's own", { timeout: 120_000 }, () => {
  it("is that unlock's alone: one the relay dropped is posted again at the next unlock by a worker that lived through the lock", async () => {
    const { relay, bob } = await pair();
    const register = bob.own[0]!.register;
    const [mine] = onList(relay, BOB_SEEDELF, register);
    expect(mine).toBeDefined();
    // The relay drops it (its chain check, a second browser's withdrawal, a list it lost), and the same worker, as one
    // whose page stays open through the lock, locks and unlocks: no restart.
    relay.removeCertificate("preprod", mine!.certificate);
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod"]);
    await bob.messaging.whenIdle();
    const now = onList(relay, BOB_SEEDELF, register);
    expect(now).toHaveLength(1);
    expect(now[0]!.certificate).not.toBe(mine!.certificate);
    expect(now[0]!.messaging).toBe(mine!.messaging);
  });

  for (const [how, renumber] of [
    ["a read takes it off the copy", false],
    ["a gap's read of the whole list finds it gone", true],
  ] as const) {
    it(`is so no more once ${how}: Show my Seedelf posts it first in the same unlock, and the reader's check verifies it`, async () => {
      const { relay, alice, bob } = await pair();
      const cid = await talking(alice, bob);
      const register = alice.own[0]!.register;
      const [mine] = onList(relay, ALICE_SEEDELF, register);
      relay.removeCertificate("preprod", mine!.certificate);
      // A compaction or an unclean restore: Alice's cursor is a gap, and her next read starts again from the oldest.
      if (renumber) relay.renumberList("preprod");
      // A press that reads the list to its end (a first message) brings that onto Alice's copy.
      await alice.messaging.start("preprod", BOB_SEEDELF, "again");
      await alice.messaging.whenIdle();
      alice.trace.length = 0;
      await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
      await alice.messaging.whenIdle();
      expect(alice.trace.filter((s) => s.startsWith("POST "))).toEqual([`POST ${CERTIFICATES}`, `POST ${ENVELOPES}`]);
      expect(onList(relay, ALICE_SEEDELF, register)).toHaveLength(1);
      await synced(bob);
      await bob.messaging.checkReveals("preprod", cid);
      expect((await bob.messaging.thread("preprod", cid)).conversation.revealed?.name).toBe(ALICE_SEEDELF);
    });
  }

  it("is so no more in another unlock, whatever is read: Show my Seedelf right after the unlock posts it first (G5, `listFor`)", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    const register = alice.own[0]!.register;
    const [mine] = onList(relay, ALICE_SEEDELF, register);
    relay.removeCertificate("preprod", mine!.certificate);
    // Locked; the copy holds none for the pair, as some read has left it. The same worker unlocks and reads nothing of the
    // list before the press: only the unlock says that what the relay held is no longer known.
    const hex = (b64: string) => Buffer.from(b64, "base64").toString("hex");
    const stored = (await alice.store.get<{ certificates?: string[] }>("messagingList.preprod")) ?? {};
    await alice.wallet.lock();
    await alice.wallet.unlock(PASSWORD);
    await alice.store.set("messagingList.preprod", { ...stored, certificates: (stored.certificates ?? []).filter((c) => hex(c) !== mine!.certificate) });
    alice.trace.length = 0;
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    expect(alice.trace.filter((s) => s.startsWith("POST "))).toEqual([`POST ${CERTIFICATES}`, `POST ${ENVELOPES}`]);
    expect(onList(relay, ALICE_SEEDELF, register)).toHaveLength(1);
  });

  it("is so no more once a read takes it off the copy, the read stopping short of the list's end: Show my Seedelf posts it first (G5, the removal)", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    const register = alice.own[0]!.register;
    const [mine] = onList(relay, ALICE_SEEDELF, register);
    relay.removeCertificate("preprod", mine!.certificate);
    // More after it than one read takes (a page an entry): the read that finds the removal ends part way, the copy
    // `behind`, so nothing but the removal itself says it's gone.
    relay.listPageCount = 1;
    for (let i = 0; i < 20; i++) relay.putCertificate("preprod", (await strangerCertificate(i)).certificate);
    await (alice.messaging as unknown as { readList(n: string): Promise<string> }).readList("preprod").then((read) => expect(read).toBe("more"));
    await alice.messaging.whenIdle();
    relay.listPageCount = 1000;
    alice.trace.length = 0;
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    expect(alice.trace.filter((s) => s.startsWith("POST "))).toEqual([`POST ${CERTIFICATES}`, `POST ${ENVELOPES}`]);
    expect(onList(relay, ALICE_SEEDELF, register)).toHaveLength(1);
  });
});

describe("W2: withdrawals still waiting", { timeout: 120_000 }, () => {
  it("are counted for Remove wallet and said on the Messages page while any waits, and nothing once they've gone", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await threeMade(bob, directory);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(3);
    expect(await bob.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
    expect((await bob.messaging.overview("preprod")).withdrawalsWaiting).toBeUndefined();
    // The worker's own spacing from here, the last post long past; then Messages off: the first withdrawal at once.
    bob.restart(undefined, { certificateSpacing: undefined });
    await busyFor(CERTIFICATE_SPACING_MS.most + 60_000, bob);
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(relay.certificatesIn("preprod")).toHaveLength(2);
    expect(await bob.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 2, checking: false });
    expect((await bob.messaging.overview("preprod")).withdrawalsWaiting).toBe(2);
    expect((await bob.messaging.overview("preprod")).withdrawalsChecking).toBeUndefined();
    expect(await bob.messaging.withdrawalsAtStake("mainnet")).toEqual({ waiting: 0, checking: false });
    // Each a run apart, then none: nothing is said.
    for (let i = 0; i < 3; i++) {
      await busyFor(CERTIFICATE_SPACING_MS.most + 60_000, bob);
      await alarm(bob);
    }
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(await bob.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
    expect((await bob.messaging.overview("preprod")).withdrawalsWaiting).toBeUndefined();
  });

  it("say the wallet is still making sure, never a count, where only their mark stands, the list not read to its end yet (G4)", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const old = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(old);
    // The phrase restored in another browser, the relay out of reach from its switch on: its copy holds nothing yet,
    // so its switch off queues nothing, and its mark stands for the read that finds the listing.
    const restored = await party(24, relay, directory);
    restored.own.push({ name: BOB_SEEDELF, register: old.own[0]!.register });
    relay.up = false;
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    expect(await queueOf(restored)).toEqual([]);
    expect(await restored.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: true });
    const overview = await restored.messaging.overview("preprod");
    expect(overview.withdrawalsWaiting).toBeUndefined();
    expect(overview.withdrawalsChecking).toBe(true);
    relay.up = true;
    // Off, a relay that gave no answer is asked again only after a wait (SESSION_QUIET).
    await busyFor(QUIET_BACKOFF_MS[0]! + 1000, restored);
    await alarm(restored);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(await restored.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
    expect((await restored.messaging.overview("preprod")).withdrawalsChecking).toBeUndefined();
  });
});

describe("W3: Messages off withdraws all of the wallet's own (the owner, 2026-11-29)", { timeout: 120_000 }, () => {
  it("takes down its Seedelf's listing another browser of the phrase posted, the Seedelf off here, whose row says it's listed", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    // The old browser: made Bob's Seedelf, turned it on, its certificate listed; then gone.
    const old = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(old);
    const [there] = relay.certificatesIn("preprod");
    expect(there).toBeDefined();
    // The phrase restored in another browser: the Seedelf the wallet's own, not made here, off.
    const restored = await party(24, relay, directory);
    const register = old.own[0]!.register;
    restored.own.push({ name: BOB_SEEDELF, register });
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    expect((await restored.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: false, listed: true }]);
    restored.trace.length = 0;
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    expect(withdrawn(restored)).toBe(1);
    expect(relay.certificatesIn("preprod")).not.toContain(there);
  });

  /** A wallet that listed BOB_SEEDELF, restored elsewhere, its switch on; then locked and unlocked, its view gone. */
  async function viewless() {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const old = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(old);
    const [there] = relay.certificatesIn("preprod");
    const restored = await party(24, relay, directory);
    const register = old.own[0]!.register;
    restored.own.push({ name: BOB_SEEDELF, register });
    await restored.messaging.switch("preprod", true);
    await restored.messaging.whenIdle();
    // A lock clears the kept view with the session; the unlock's reading of the contract hasn't kept one yet (a page
    // left on Messages, so Home hasn't read) as Messages are turned off.
    await restored.wallet.lock();
    await restored.wallet.unlock(PASSWORD);
    restored.keptView = false;
    restored.trace.length = 0;
    return { relay, restored, there: there! };
  }

  const chainReads = (p: Party) => p.trace.filter((s) => s.startsWith("chain"));

  it("with no kept view of the contract, the switch off's pass asks for the contract's reading itself, and the listing goes (G1; 56e)", async () => {
    const { relay, restored, there } = await viewless();
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    // One read, the same Home makes, which keeps the view: the pass then finds the Seedelf of the wallet's own.
    expect(chainReads(restored)).toEqual(["chain own"]);
    expect(restored.keptView).toBe(true);
    await busyFor(CERTIFICATE_SPACING_MS.most, restored);
    await alarm(restored);
    expect(relay.certificatesIn("preprod")).not.toContain(there);
    expect(await restored.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
    expect(chainReads(restored)).toEqual(["chain own"]);
  });

  it("a reading that keeps no view leaves the mark and says so, and is asked again no sooner than VIEW_AGAIN_MS (G1; 56e)", async () => {
    const { relay, restored, there } = await viewless();
    restored.readFails = new Error("Koios is down");
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    expect(chainReads(restored)).toEqual(["chain own"]);
    expect(relay.certificatesIn("preprod")).toContain(there);
    expect(restored.local.data.has("seedelf.private.messagingWithdraw.preprod")).toBe(true);
    expect(await restored.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: true });
    // Runs of the alarm before VIEW_AGAIN_MS is up: their passes find no view, and ask nothing.
    for (let i = 0; i < 3; i++) {
      await busyFor(60_000, restored);
      await alarm(restored);
    }
    expect(chainReads(restored)).toEqual(["chain own"]);
    // A read that answers but keeps nothing (the session full) counts as one that failed.
    delete restored.readFails;
    restored.readKeeps = false;
    await busyFor(VIEW_AGAIN_MS, restored);
    await alarm(restored);
    expect(chainReads(restored)).toEqual(["chain own", "chain own"]);
    expect(relay.certificatesIn("preprod")).toContain(there);
    await alarm(restored);
    expect(chainReads(restored)).toEqual(["chain own", "chain own"]);
    // Then one that keeps it: the listing goes.
    delete restored.readKeeps;
    await busyFor(VIEW_AGAIN_MS, restored);
    await alarm(restored);
    expect(chainReads(restored)).toEqual(["chain own", "chain own", "chain own"]);
    await busyFor(CERTIFICATE_SPACING_MS.most, restored);
    await alarm(restored);
    expect(relay.certificatesIn("preprod")).not.toContain(there);
    expect(await restored.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
  });

  it("asks for no reading with the switch on, nor once the view is kept (56e)", async () => {
    const { restored } = await viewless();
    await alarm(restored);
    await restored.messaging.overview("preprod");
    expect(chainReads(restored)).toEqual([]);
    restored.keptView = true;
    await restored.messaging.switch("preprod", false);
    await restored.messaging.whenIdle();
    expect(chainReads(restored)).toEqual([]);
  });

  it("holds what was so: the wallet's own m_S is worked out for its own Seedelfs alone, never one a stranger's certificate names", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    const carol = await party(15, relay, directory, CAROL_SEEDELF);
    await turnOn(carol, bob);
    const asked: string[] = [];
    const wasm = loadTestWasm();
    bob.restart({
      ...wasm,
      messagingValue: (key, request) => {
        asked.push((JSON.parse(request) as { name: string }).name);
        return wasm.messagingValue(key, request);
      },
    } as Wasm);
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([BOB_SEEDELF]));
    expect(onList(relay, BOB_SEEDELF, bob.own[0]!.register)).toEqual([]);
    expect(onList(relay, CAROL_SEEDELF, carol.own[0]!.register)).toHaveLength(1);
  });
});

describe("W4: a certificate whose bytes the relay answers withdrawn (check 3′)", { timeout: 120_000 }, () => {
  it("is made again a spacing after the refusal, at most a few times an unlock, and again in a later one", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    // The worker's own spacing (2 to 10 minutes after the last post), not the harness's none.
    const bob = await party(24, relay, directory, BOB_SEEDELF, { certificateSpacing: undefined });
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    const real = relay.fetch.bind(relay);
    let posts = 0;
    relay.fetch = async (url, init) => {
      // A macrotask each, as a network is, so the test's own turns run; and down after 50 posts, so a loop ends.
      await new Promise((r) => setTimeout(r, 0));
      if (posts >= 50) throw new TypeError("Failed to fetch");
      if (init.method === "POST" && url.endsWith("/certificates")) {
        posts++;
        return new Response(JSON.stringify({ error: "withdrawn" }), { status: 409, headers: { "content-type": "application/json" } });
      }
      return real(url, init);
    };
    await busyFor(20 * 60_000, bob);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, true);
    // A few seconds of the worker's own turns, the clock standing still: no alarm, no page, no press.
    for (let i = 0; i < 200; i++) await turns(1);
    await bob.messaging.whenIdle();
    expect(posts).toBe(1);
    // A run each spacing posts it again, made anew, until the unlock's few are used; then nothing more in it.
    for (let i = 0; i < UNKNOWN_ANSWERS + 3; i++) {
      await busyFor(CERTIFICATE_SPACING_MS.most + 1000, bob);
      await alarm(bob);
    }
    expect(posts).toBe(UNKNOWN_ANSWERS);
    // A later unlock tries again.
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod"]);
    await bob.messaging.whenIdle();
    expect(posts).toBe(UNKNOWN_ANSWERS + 1);
  });
});

describe("W5: a device clock set back after the wallet's own post", { timeout: 120_000 }, () => {
  for (const [what, ahead] of [
    ["right all along", 0],
    ["a day ahead at the post", 24 * HOUR_MS],
  ] as const) {
    it(`holds the switch off's withdrawal no longer than its spacing: the clock ${what}`, async () => {
      const relay = checkedRelay();
      const bob = await party(24, relay, new Map(), BOB_SEEDELF, { certificateSpacing: undefined });
      bob.skew = ahead;
      await turnOn(bob);
      expect(relay.certificatesIn("preprod")).toHaveLength(1);
      // The clock set right; then Messages off, and an hour of the alarm's runs, the user busy all along.
      bob.skew = 0;
      bob.trace.length = 0;
      await bob.messaging.switch("preprod", false);
      await bob.messaging.whenIdle();
      for (let i = 0; i < 6; i++) {
        await busyFor(10 * 60_000, bob);
        await alarm(bob);
      }
      expect(withdrawn(bob)).toBe(1);
      expect(relay.certificatesIn("preprod")).toEqual([]);
    });
  }

  it("holds no withdrawal queued past the longest wait the queue sets, the clock two days ahead as it was queued", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, { certificateSpacing: undefined });
    await threeMade(bob, directory);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(3);
    // Messages off two days ahead: the first goes, the rest queued on that clock.
    await busyFor(CERTIFICATE_SPACING_MS.most + 60_000, bob);
    bob.skew = 48 * HOUR_MS;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(relay.certificatesIn("preprod")).toHaveLength(2);
    // Set right: the next runs post them, apart, within the hour.
    bob.skew = 0;
    for (let i = 0; i < 6; i++) {
      await busyFor(CERTIFICATE_SPACING_MS.most + 1000, bob);
      await alarm(bob);
    }
    expect(relay.certificatesIn("preprod")).toEqual([]);
  });
});

describe("W5, G2: a clock set back by less than the queue's longest wait", { timeout: 120_000 }, () => {
  it("holds a queued withdrawal no longer than the wait it was given: the clock a day ahead as the switch off queued them", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, { certificateSpacing: undefined });
    await threeMade(bob, directory);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(3);
    await busyFor(CERTIFICATE_SPACING_MS.most + 60_000, bob);
    // Messages off with the device clock a day ahead (a timezone off): the first goes, the rest queued on that clock.
    bob.skew = 24 * HOUR_MS;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(relay.certificatesIn("preprod")).toHaveLength(2);
    // Set right: within the hour, apart as they were given.
    bob.skew = 0;
    for (let i = 0; i < 6; i++) {
      await busyFor(CERTIFICATE_SPACING_MS.most + 1000, bob);
      await alarm(bob);
    }
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect(await bob.messaging.withdrawalsAtStake("preprod")).toEqual({ waiting: 0, checking: false });
  });

  it("posts a press's own withdrawal at the next run once the clock is set right, the press made a day ahead", async () => {
    const { relay, bob } = await pair();
    const register = bob.own[0]!.register;
    // Its withdrawal can't go at the press, the clock a day ahead then.
    const real = relay.fetch;
    relay.fetch = async (url, init) => (url.endsWith("/withdrawals") ? Promise.reject(new TypeError("Failed to fetch")) : real(url, init));
    bob.skew = 24 * HOUR_MS;
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await bob.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF, register)).toHaveLength(1);
    relay.fetch = real;
    bob.skew = 0;
    await busyFor(60_000, bob);
    await alarm(bob);
    expect(onList(relay, BOB_SEEDELF, register)).toEqual([]);
  });
});

describe("W6: the gate's small ones", { timeout: 120_000 }, () => {
  it("Show my Seedelf offers only a Seedelf taking messages: one turned off isn't offered while its withdrawal waits", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
    // Its withdrawal can't go now: the certificate stays listed meanwhile.
    const real = relay.fetch;
    relay.fetch = async (url, init) => (url.endsWith("/withdrawals") ? Promise.reject(new TypeError("Failed to fetch")) : real(url, init));
    await alice.messaging.answerAt("preprod", ALICE_SEEDELF, alice.own[0]!.register, false);
    await alice.messaging.whenIdle();
    expect(onList(relay, ALICE_SEEDELF, alice.own[0]!.register)).toHaveLength(1);
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toBeUndefined();
  });

  for (const [why, words, setUp] of [
    [
      "the relay's Messages stopped",
      "Messages are paused. An update of Seedelf Wallet is on its way.",
      async (p: Party, relay: ReturnType<typeof checkedRelay>) => {
        const real = relay.fetch;
        relay.fetch = async (url, init) =>
          url.includes("/certificates") ? new Response(JSON.stringify({ error: "stopped" }), { status: 410 }) : real(url, init);
        void p;
      },
    ],
    [
      "this address's day of reading used up",
      "This connection has reached its reading limit for the day. Try again later.",
      async (p: Party) => {
        await p.session.set(SESSION_READ_AFTER, { preprod: clock.now + HOUR_MS });
      },
    ],
  ] as const) {
    it(`a reveal's check whose read of the list fails says why: ${why}`, async () => {
      const { relay, alice, bob } = await pair();
      const cid = await talking(alice, bob);
      await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
      await alice.messaging.whenIdle();
      await synced(bob);
      await setUp(bob, relay);
      await expect(bob.messaging.checkReveals("preprod", cid)).rejects.toThrow(words);
      expect((await bob.messaging.thread("preprod", cid)).messages.at(-1)).toMatchObject({ reveal: { status: "unchecked" } });
    });
  }

  it("a Remove on a network Messages was never turned on writes nothing and asks nothing", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    const second = BOB_SEEDELF + "02";
    const register = await another(bob);
    bob.own.push({ name: second, register });
    directory.set(second, register);
    await rememberRegister(bob.store, "preprod", second, register);
    // As submitRemove does: the pair forgotten, then Messages told.
    const removed = bob.own[0]!;
    await forgetRegisters(bob.store, "preprod", removed.name);
    const forgotten = new Set(await bob.local.keys("seedelf."));
    bob.trace.length = 0;
    await bob.messaging.seedelfRemoved("preprod", removed.name, removed.register);
    await bob.messaging.whenIdle();
    await alarm(bob);
    expect((await bob.local.keys("seedelf.")).filter((k) => !forgotten.has(k))).toEqual([]);
    expect(bob.trace.filter((s) => s.startsWith("set ") || s.startsWith("remove "))).toEqual([]);
    expect(bob.trace.filter((s) => s.startsWith("GET ") || s.startsWith("POST "))).toEqual([]);
    expect(relay.calls).toEqual([]);
    expect(bob.alarm.on).toBe(false);
  });
});

describe("W8: a Seedelf is listed at its own switch's press alone (the owner, 2026-11-29)", { timeout: 120_000 }, () => {
  it("lists nothing at the switch: one made here takes no messages until its own switch is on, and is posted at that press", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF, { certificateSpacing: undefined });
    const register = bob.own[0]!.register;
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    expect(posted(bob)).toBe(0);
    expect(relay.certificatesIn("preprod")).toEqual([]);
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: false }]);
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await bob.messaging.whenIdle();
    expect(posted(bob)).toBe(1);
    expect(onList(relay, BOB_SEEDELF, register)).toHaveLength(1);
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: true }]);
  });

  it("posts each press at once, whatever the last post: two turned on a moment apart, then one turned off", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF, { certificateSpacing: undefined });
    const [first, second] = await threeMade(bob, directory);
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    const at = (name: string) => bob.own.find((s) => s.name === name)!.register;
    await bob.messaging.answerAt("preprod", first!, at(first!), true);
    await bob.messaging.whenIdle();
    await busyFor(5_000, bob);
    await bob.messaging.answerAt("preprod", second!, at(second!), true);
    await bob.messaging.whenIdle();
    expect(posted(bob)).toBe(2);
    expect(onList(relay, second!, at(second!))).toHaveLength(1);
    await busyFor(5_000, bob);
    await bob.messaging.answerAt("preprod", first!, at(first!), false);
    await bob.messaging.whenIdle();
    expect(withdrawn(bob)).toBe(1);
    expect(onList(relay, first!, at(first!))).toEqual([]);
    expect(await queueOf(bob)).toEqual([]);
  });

  it("lists nothing at a mint while Messages are on", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(bob);
    const SECOND = BOB_SEEDELF + "02";
    const register = await another(bob);
    directory.set(SECOND, register);
    // Minted here, its pair kept, then on the chain the kept view reads.
    await rememberRegister(bob.store, "preprod", SECOND, register);
    bob.own.push({ name: SECOND, register });
    for (let i = 0; i < 3; i++) {
      await synced(bob);
      await busyFor(CERTIFICATE_SPACING_MS.most, bob);
      await alarm(bob);
    }
    expect(posted(bob)).toBe(0);
    expect(onList(relay, SECOND, register)).toEqual([]);
    expect((await bob.messaging.overview("preprod")).seedelfs?.find((s) => s.name === SECOND)).toMatchObject({ on: false });
  });

  it("turned off and on again, Messages start with every Seedelf off and list nothing", async () => {
    const { relay, bob } = await pair();
    const register = bob.own[0]!.register;
    expect(onList(relay, BOB_SEEDELF, register)).toHaveLength(1);
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF, register)).toEqual([]);
    bob.trace.length = 0;
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    await synced(bob);
    expect(posted(bob)).toBe(0);
    expect(onList(relay, BOB_SEEDELF, register)).toEqual([]);
    expect((await bob.messaging.overview("preprod")).seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: false }]);
  });

  it("goes on with a switch off's withdrawal waiting when Messages are turned on again: it's no turn-on of its Seedelf", async () => {
    const { relay, bob } = await pair();
    const register = bob.own[0]!.register;
    // The relay unreachable at the switch off: the withdrawal waits.
    relay.up = false;
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    relay.up = true;
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    await alarm(bob);
    expect(onList(relay, BOB_SEEDELF, register)).toEqual([]);
    expect(await queueOf(bob)).toEqual([]);
  });
});
