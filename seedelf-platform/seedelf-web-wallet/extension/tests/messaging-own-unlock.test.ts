// A call made outside Messages' queue belongs to the unlock it was asked under, never to a task running in the queue
// meanwhile (chunk 54's *Before Messages opens on mainnet*; 56e). Every call into the wallet's queue but a lane's is
// admitted (messaging.ts `admitted`), and refused where the unlock it belongs to has ended (1.10.0's second review,
// round 7): a press asked before a lock does nothing after it. Before 56e, a call outside the queue took the unlock of
// whatever task ran there: after a lock and an unlock, while an older press still waited at the gate behind a lane, a
// page's overview was told "The wallet is locked", and a stamp's first read gave its solve up until the next unlock.
import { describe, expect, it } from "vitest";

import { MessagingService } from "../src/background/messaging";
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
