// What Messages deletes with no key is deleted only while the unlock its call was asked under stands (messaging.ts
// `mine`; 1.10.0's second review, round 7; chunk 54's *Before Messages opens on mainnet*, 56e): a deletion takes no turn
// of the wallet's queue, so nothing else looks at the unlock for it. Each of the five deletes the wallet's records:
// asked under one unlock and run after a lock (Remove wallet and another phrase restored, say), it would delete the next
// unlock's. Here the wallet locks and unlocks right before each one, after every read before it, and nothing goes.
import { describe, expect, it } from "vitest";

import { MessagingService } from "../src/background/messaging";
import { PRIVATE_PREFIX } from "../src/background/private-store";
import type { NetworkName } from "../src/networks";
import { fakeRelay } from "./fake-relay";
import { loadTestWasm, testBalances } from "./fakes";

const PASSWORD = "correct horse battery";
const LOCKED = "The wallet is locked.";
const turns = () => new Promise<void>((done) => setTimeout(done, 20));

/** What the test reaches of the service: its queue, and the steps that delete. */
interface Inside {
  serial<T>(task: () => Promise<T>): Promise<T>;
  sweep(network: NetworkName): Promise<void>;
  repairOutbox(network: NetworkName): Promise<void>;
  writeRequests(network: NetworkName, inbox: unknown, held: object): Promise<void>;
  tidyKept(network: NetworkName, inbox: unknown, trapped: ReadonlySet<string>): Promise<void>;
}

async function setup() {
  // Mainnet closed, as 1.10.0 to 1.11.1 shipped it (networks.ts `MESSAGING_NETWORKS` has both since 1.11.2): on a closed
  // network no withdrawal is read first, so Start again's deletion is the first thing its turn in the queue does.
  const t = testBalances({ messagingNetworks: ["preprod"] });
  await t.wallet.create(loadTestWasm().generatePhrase(), PASSWORD);
  const relay = fakeRelay(t.clock);
  const messaging = new MessagingService({
    wasm: loadTestWasm(),
    wallet: t.wallet,
    store: t.store,
    local: t.local,
    session: t.session,
    preferences: t.preferences,
    relay: (n) => relay.client(n),
    ownSeedelfs: async () => undefined,
    seedelfRegister: async () => {
      throw new Error("none");
    },
    revealedRegisters: async () => () => undefined,
    networks: ["preprod", "mainnet"],
    now: () => t.clock.now,
    wait: async () => undefined,
  });
  const relock = async () => {
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
  };
  return { t, messaging, inside: messaging as unknown as Inside, relock };
}

const outcome = (run: Promise<unknown>) =>
  run.then(
    () => "done",
    (e: Error) => e.message,
  );
const emptyInbox = () => ({ v: 2, handles: {}, conversations: {}, requestsUnread: {}, requestsShown: {} });

describe("the five deletions that take no key, each after a lock and an unlock since its call was asked", () => {
  it("Start again (`clear`): asked, waiting behind another call, then a lock and an unlock: nothing deleted", async () => {
    const { t, messaging, inside, relock } = await setup();
    // On a network Messages isn't open on (`setup`'s list), where no withdrawal is read first: the deletion is the
    // first thing its turn in the queue does.
    expect(t.preferences.messagingOpen("mainnet")).toBe(false);
    await t.store.set("messaging.mainnet", { v: 2 });
    await t.store.set("messagingRead.mainnet", { v: 1 });
    // Another call holds the queue.
    let release!: () => void;
    const held = inside.serial(() => new Promise<void>((done) => (release = done)));
    const cleared = outcome(messaging.clear("mainnet"));
    await turns();
    await relock();
    release();
    await held;
    expect(await cleared).toBe(LOCKED);
    expect(await t.local.get(PRIVATE_PREFIX + "messaging.mainnet")).toBeDefined();
    expect(await t.local.get(PRIVATE_PREFIX + "messagingRead.mainnet")).toBeDefined();
  });

  it("the sweep: the records nothing lists, read, then a lock and an unlock: none deleted", async () => {
    const { t, inside, relock } = await setup();
    const orphan = PRIVATE_PREFIX + "conversation.preprod." + "0f".repeat(16);
    await t.local.set(orphan, { v: 1, nonce: "", data: "" });
    const keys = t.local.keys.bind(t.local);
    t.local.keys = async (prefix: string) => {
      const found = await keys(prefix);
      if (prefix === PRIVATE_PREFIX + "conversation.preprod.") await relock();
      return found;
    };
    expect(await outcome(inside.sweep("preprod"))).toBe(LOCKED);
    expect(await t.local.get(orphan)).toBeDefined();
  });

  it("the outbox's repair: its record read, then a lock and an unlock: not deleted", async () => {
    const { t, inside, relock } = await setup();
    await t.store.set("messagingOutbox.preprod", { v: 1, waiting: [{ cid: "ab".repeat(32), id: 0, envelope: "AA==" }] });
    const open = t.store.open.bind(t.store);
    let once = false;
    t.store.open = (async (name: Parameters<typeof open>[0], stored: unknown, admit?: Parameters<typeof open>[2]) => {
      const read = await open(name, stored, admit);
      if (name === "messagingOutbox.preprod" && !once) {
        once = true;
        await relock();
      }
      return read;
    }) as typeof t.store.open;
    expect(await outcome(inside.repairOutbox("preprod"))).toBe(LOCKED);
    expect(once).toBe(true);
    expect(await t.local.get(PRIVATE_PREFIX + "messagingOutbox.preprod")).toBeDefined();
  });

  it("the requests' record emptied: a lock and an unlock in its call: not deleted", async () => {
    const { t, inside, relock } = await setup();
    await t.store.set("messagingRequests.preprod", { v: 1, requests: "00" });
    const run = inside.serial(async () => {
      await relock();
      await inside.writeRequests("preprod", emptyInbox(), {});
    });
    expect(await outcome(run)).toBe(LOCKED);
    expect(await t.local.get(PRIVATE_PREFIX + "messagingRequests.preprod")).toBeDefined();
  });

  it("the tidy-up's trap note: a lock and an unlock in its call: not deleted", async () => {
    const { t, inside, relock } = await setup();
    const note = PRIVATE_PREFIX + "messagingTidyTrap.preprod";
    await t.local.set(note, ["0f".repeat(16)]);
    const run = inside.serial(async () => {
      await relock();
      await inside.tidyKept("preprod", emptyInbox(), new Set(["0f".repeat(16)]));
    });
    expect(await outcome(run)).toBe(LOCKED);
    expect(await t.local.get(note)).toEqual(["0f".repeat(16)]);
  });

  it("control: with no lock between, each deletes", async () => {
    const { t, messaging, inside } = await setup();
    await t.store.set("messaging.mainnet", { v: 2 });
    await messaging.clear("mainnet");
    expect(await t.local.get(PRIVATE_PREFIX + "messaging.mainnet")).toBeUndefined();
    const orphan = PRIVATE_PREFIX + "conversation.preprod." + "0f".repeat(16);
    await t.local.set(orphan, { v: 1, nonce: "", data: "" });
    await inside.sweep("preprod");
    expect(await t.local.get(orphan)).toBeUndefined();
    await t.store.set("messagingOutbox.preprod", { v: 1, waiting: [{ cid: "ab".repeat(32), id: 0, envelope: "AA==" }] });
    await inside.repairOutbox("preprod");
    expect(await t.local.get(PRIVATE_PREFIX + "messagingOutbox.preprod")).toBeUndefined();
    await t.store.set("messagingRequests.preprod", { v: 1, requests: "00" });
    await inside.serial(() => inside.writeRequests("preprod", emptyInbox(), {}));
    expect(await t.local.get(PRIVATE_PREFIX + "messagingRequests.preprod")).toBeUndefined();
    const note = PRIVATE_PREFIX + "messagingTidyTrap.preprod";
    await t.local.set(note, ["0f".repeat(16)]);
    await inside.serial(() => inside.tidyKept("preprod", emptyInbox(), new Set(["0f".repeat(16)])));
    expect(await t.local.get(note)).toBeUndefined();
  });
});
