// A call made outside Messages' queue belongs to the unlock it was asked under, never to a task running in the queue
// meanwhile (chunk 54's *Before Messages opens on mainnet*; 56e). Every call into the wallet's queue but a lane's is
// admitted (messaging.ts `admitted`), and refused where the unlock it belongs to has ended (1.10.0's second review,
// round 7): a press asked before a lock does nothing after it. Before 56e, a call outside the queue took the unlock of
// whatever task ran there: after a lock and an unlock, while an older press still waited at the gate behind a lane, a
// page's overview was told "The wallet is locked", and a stamp's first read gave its solve up until the next unlock.
import { describe, expect, it } from "vitest";

import { MessagingService } from "../src/background/messaging";
import type { Admit } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import { fakeRelay } from "./fake-relay";
import { loadTestWasm, testBalances } from "./fakes";

const PASSWORD = "correct horse battery";
const turns = () => new Promise<void>((done) => setTimeout(done, 20));

/** What the test reaches of the service: its lanes' marks. */
interface Inside {
  laneStart(network: NetworkName): void;
  laneEnd(network: NetworkName): void;
}

async function setup() {
  const t = testBalances();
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
  return { t, messaging, inside: messaging as unknown as Inside };
}

describe("a call outside Messages' queue, an older press waiting in it", () => {
  it("a page's overview after a lock and an unlock is answered, and the older press does nothing", async () => {
    const { t, messaging, inside } = await setup();
    // A press of the user's (Dismiss on the clock's warning): in the queue, its first call into the wallet's queue
    // made, then a lane begins, so the press waits at the gate, holding the queue.
    const withKeys = t.wallet.withKeys.bind(t.wallet);
    let began = false;
    t.wallet.withKeys = (async (task: Parameters<typeof withKeys>[0], admit?: Parameters<typeof withKeys>[1]) => {
      const answer = await withKeys(task, admit);
      if (!began) {
        began = true;
        inside.laneStart("preprod");
      }
      return answer;
    }) as typeof t.wallet.withKeys;
    const press = messaging.seenDropped("preprod", { clock: true }).then(
      () => "done",
      (e: Error) => e.message,
    );
    await turns();
    expect(began).toBe(true);
    // The wallet locks and unlocks while the press waits.
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    // The page asks for the overview, under the unlock it's asked in; then the lane ends.
    const overview = messaging.overview("preprod").then(
      (o) => o,
      (e: Error) => e.message,
    );
    await turns();
    inside.laneEnd("preprod");
    expect(typeof (await overview), "the overview, answered").toBe("object");
    // The press was asked under the unlock that ended: it does nothing after it (round 7).
    expect(await press).toBe("The wallet is locked.");
    expect(await t.local.get("seedelf.private.messagingRead.preprod")).toBeUndefined();
  });

  it("an inbox read for one wallet is never kept for the next one's overview: a lock, Remove wallet and another phrase restored while its stamp waits (56e's review, F1)", async () => {
    const { t, messaging, inside } = await setup();
    const wasm = loadTestWasm();
    // Wallet A's inbox lists one request.
    await t.store.set("messaging.preprod", {
      v: 2,
      handles: {},
      conversations: {},
      requestsUnread: {},
      requestsShown: { ["ab".repeat(32)]: { t: 1_700_000_000, to: "5eed0e1f00616c", messages: 3, last: 1_700_000_100 } },
    });
    // A lane begins right after A's inbox is unsealed for the overview: the stamp after it waits at the gate.
    const open = t.store.open.bind(t.store);
    let began = false;
    t.store.open = (async (name: Parameters<typeof open>[0], sealed: unknown, admit?: Admit) => {
      const answer = await open(name, sealed, admit);
      if (name === "messaging.preprod" && !began) {
        began = true;
        inside.laneStart("preprod");
      }
      return answer;
    }) as typeof t.store.open;
    const first = messaging.overview("preprod").then(
      () => "answered",
      (e: Error) => e.message,
    );
    await turns();
    expect(began).toBe(true);
    // Meanwhile: locked, removed, another phrase restored, each with its run as sw.ts makes it.
    await t.wallet.lock();
    await messaging.syncAll(["preprod", "mainnet"]);
    await t.wallet.reset();
    await messaging.syncAll(["preprod", "mainnet"]);
    t.clock.now += 60_000;
    await t.wallet.create(wasm.generatePhrase(), PASSWORD);
    inside.laneEnd("preprod");
    // A's overview answers nothing, its unlock gone; B's lists none of A's requests.
    expect(await first).toBe("The wallet is locked.");
    for (let i = 0; i < 5; i++) await turns();
    expect((await messaging.overview("preprod")).requests, "wallet B's overview").toEqual([]);
  });

  it("control: an overview asked before the lock, waiting at the gate, is refused as a locked wallet refuses", async () => {
    const { t, messaging, inside } = await setup();
    inside.laneStart("preprod");
    const overview = messaging.overview("preprod").then(
      () => "answered",
      (e: Error) => e.message,
    );
    await turns();
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    inside.laneEnd("preprod");
    expect(await overview).toBe("The wallet is locked.");
  });
});
