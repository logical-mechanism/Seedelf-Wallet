// What the screens were shown of Messages is let go at a lock (chunk 54's *Before Messages opens on mainnet*; chunk
// 56's 56c, 56e). The overview answers from copies the worker keeps of what it last read (messaging.ts `shown`: each
// conversation's preview of its last message, the names the user gave, the requests' listing; `shownList`: the list's
// notes of the wallet's own Seedelfs). Each answers only the unlock it was read in, but stayed in memory after a lock
// until the next unlock wrote over it. sw.ts runs `syncAll` at every lock and unlock (its `changed`): the lock's run
// drops them.
import { describe, expect, it } from "vitest";

import { BOB_SEEDELF, checkedRelay, pair, party, type Party, PASSWORD, synced, talking, turnOn } from "./messaging-harness";

/**
 * What the test reaches of the service: the copies the overview answers from, the list record's, and what memory alone
 * keeps of the wallet's own pairs.
 */
interface Inside {
  shown: Map<string, unknown>;
  shownList: Map<string, unknown>;
  lists: Map<string, { dirty: boolean; queue: unknown[] }>;
  values: Map<string, string>;
  confirmed: Set<string>;
  pressedOn: Set<string>;
  withdrawnRemakes: Map<string, unknown>;
}

const CERTIFICATES = "/messaging/v1/preprod/certificates";
const WITHDRAWALS = "/messaging/v1/preprod/withdrawals";
const posts = (p: Party, path: string) => p.trace.filter((s) => s === `POST ${path}`).length;

/**
 * Holds the relay's answer to the next POST of `path`, the relay having taken it: resolves once it's on its way, with
 * what lets it through.
 */
function answerHeld(relay: ReturnType<typeof checkedRelay>, path: string, fail = false): { taken: Promise<void>; release: () => void } {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let took!: () => void;
  const taken = new Promise<void>((r) => (took = r));
  const real = relay.fetch;
  relay.fetch = async (url, init) => {
    if (init.method !== "POST" || new URL(url).pathname !== path) return real(url, init);
    relay.fetch = real;
    const answer = await real(url, init);
    took();
    await held;
    if (fail) throw new TypeError("Failed to fetch");
    return answer;
  };
  return { taken, release };
}

describe("a lock lets go of what Messages' screens were shown", { timeout: 30_000 }, () => {
  it("drops the overview's copies at the lock's run, and the next unlock reads them again", async () => {
    const { alice, bob } = await pair();
    const cid = await talking(alice, bob, BOB_SEEDELF);
    await synced(bob);
    const overview = await bob.messaging.overview("preprod");
    expect(overview.conversations.find((c) => c.cid === cid)?.last?.text).toBe("hi Alice");
    const inside = bob.messaging as unknown as Inside;
    expect(JSON.stringify([...inside.shown.values()])).toContain("hi Alice");
    // The lock, then its run, as sw.ts makes it.
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(inside.shown.size).toBe(0);
    expect(inside.shownList.size).toBe(0);
    // The list record's copy too, written as it is (56e's review, F2).
    expect(inside.lists.get("preprod")).toBeUndefined();
    // Unlocked, the overview reads the inbox again.
    await bob.wallet.unlock(PASSWORD);
    const again = await bob.messaging.overview("preprod");
    expect(again.conversations.find((c) => c.cid === cid)?.last?.text).toBe("hi Alice");
  });

  it("keeps a list copy with a write still to make, for the next unlock of its phrase to write (56e's review, F2)", async () => {
    const { alice, bob } = await pair();
    await talking(alice, bob, BOB_SEEDELF);
    await synced(bob);
    const inside = bob.messaging as unknown as Inside;
    const held = inside.lists.get("preprod");
    expect(held).toBeDefined();
    // A write of it the browser refused: dirty.
    held!.dirty = true;
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(inside.lists.get("preprod")).toBe(held);
  });

  it("lets go of what memory alone keeps of the wallet's own pairs (the 56h gate)", async () => {
    const { alice, bob } = await pair();
    await talking(alice, bob, BOB_SEEDELF);
    await synced(bob);
    const inside = bob.messaging as unknown as Inside;
    // His own m_S for his pair, and what the relay said it holds of it, from his turn-on.
    expect(inside.values.size).toBeGreaterThan(0);
    expect(inside.confirmed.size).toBeGreaterThan(0);
    inside.pressedOn.add("preprod:a pair");
    inside.withdrawnRemakes.set("preprod:a pair", { at: 1, times: 1 });
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect([inside.values.size, inside.confirmed.size, inside.pressedOn.size, inside.withdrawnRemakes.size]).toEqual([0, 0, 0, 0]);
  });

  it("control: a run while unlocked keeps them", async () => {
    const { alice, bob } = await pair();
    await talking(alice, bob, BOB_SEEDELF);
    await bob.messaging.overview("preprod");
    const inside = bob.messaging as unknown as Inside;
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(inside.shown.size).toBeGreaterThan(0);
  });
});

// A post answered after the lock's run (the 56h gate's worker lens). A posting run holds the list's copy from its look
// at the queue to its answer's settlement. The lock's run let that copy go while the answer was on its way: the
// settlement landed on a copy nothing kept, its write was skipped with no word, and the entry, still in the stored
// queue, was posted again after the unlock.
describe("a post answered across a lock's run is settled once", { timeout: 60_000 }, () => {
  it("a withdrawal the relay took isn't posted again after the unlock", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    const { taken, release } = answerHeld(relay, WITHDRAWALS);
    bob.trace.length = 0;
    // Bob turns his Seedelf off: its withdrawal goes at once (W8), and is on its way.
    const press = bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false).catch(() => undefined);
    await taken;
    expect(relay.certificatesIn("preprod")).toEqual([]);
    // The lock, and its run as sw.ts makes it, while the relay's 200 is on its way back.
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    const inside = bob.messaging as unknown as Inside;
    const held = inside.lists.get("preprod");
    expect(held, "left for the run that holds it").toBeDefined();
    release();
    await bob.messaging.whenIdle();
    await press;
    // Settled on it, with a write still to make: kept for the next unlock.
    expect(inside.lists.get("preprod")).toBe(held);
    expect(held).toMatchObject({ dirty: true, queue: [] });
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(posts(bob, WITHDRAWALS)).toBe(1);
    // And written: the stored queue no longer holds it, nor does a mark wait for it.
    expect(((await bob.store.get<{ queue?: unknown[] }>("messagingList.preprod"))?.queue ?? []).length).toBe(0);
    expect(bob.local.data.has("seedelf.private.messagingWithdraw.preprod")).toBe(false);
  });

  it("a certificate the relay kept isn't posted again after the unlock", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    const { taken, release } = answerHeld(relay, CERTIFICATES);
    bob.trace.length = 0;
    const press = bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, true).catch(() => undefined);
    await taken;
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    release();
    await bob.messaging.whenIdle();
    await press;
    await bob.wallet.unlock(PASSWORD);
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    await bob.messaging.whenIdle();
    expect(posts(bob, CERTIFICATES)).toBe(1);
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
  });

  it("lets the copy go at the run's end where its post left nothing to write (56e's review, F2, still)", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    // The relay takes the withdrawal, and its answer never reaches the wallet.
    const { taken, release } = answerHeld(relay, WITHDRAWALS, true);
    const press = bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false).catch(() => undefined);
    await taken;
    await bob.wallet.lock();
    await bob.messaging.syncAll(["preprod", "mainnet"]);
    const inside = bob.messaging as unknown as Inside;
    expect(inside.lists.get("preprod")).toBeDefined();
    release();
    await bob.messaging.whenIdle();
    await press;
    expect(inside.lists.get("preprod")).toBeUndefined();
  });
});
