// What the screens were shown of Messages is let go at a lock (chunk 54's *Before Messages opens on mainnet*; chunk
// 56's 56c, 56e). The overview answers from copies the worker keeps of what it last read (messaging.ts `shown`: each
// conversation's preview of its last message, the names the user gave, the requests' listing; `shownList`: the list's
// notes of the wallet's own Seedelfs). Each answers only the unlock it was read in, but stayed in memory after a lock
// until the next unlock wrote over it. sw.ts runs `syncAll` at every lock and unlock (its `changed`): the lock's run
// drops them.
import { describe, expect, it } from "vitest";

import { BOB_SEEDELF, pair, PASSWORD, synced, talking } from "./messaging-harness";

/** What the test reaches of the service: the copies the overview answers from. */
interface Inside {
  shown: Map<string, unknown>;
  shownList: Map<string, unknown>;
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
    // Unlocked, the overview reads the inbox again.
    await bob.wallet.unlock(PASSWORD);
    const again = await bob.messaging.overview("preprod");
    expect(again.conversations.find((c) => c.cid === cid)?.last?.text).toBe("hi Alice");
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
