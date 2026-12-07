// A request pushed out of the requests' room is said (the AI pass before mainnet). The crate keeps at most 50 requests
// and 256 KiB of them, a newer one pushing out the oldest (protocol.md §3.1; inbox.rs `MAX_REQUESTS`,
// `MAX_REQUEST_BYTES`), so anyone who can write to a Seedelf can empty its list of requests with eight or nine large
// first messages. Every other message the wallet lets go is counted and said ("N messages couldn't be kept"); a
// pushed-out request left the list with no word. Its messages are counted the same way now (messaging.ts `receive`).
import { describe, expect, it } from "vitest";

import { BOB_SEEDELF, pair, synced } from "./messaging-harness";

describe("requests pushed out by newer requests", { timeout: 300_000 }, () => {
  it("are counted among the messages the wallet couldn't keep, and the notice can be dismissed", async () => {
    const { alice, bob } = await pair();
    // A first message to Bob, waiting as a request.
    const genuine = await alice.messaging.start("preprod", BOB_SEEDELF, "the request that matters");
    await alice.messaging.whenIdle();
    await synced(bob);
    expect((await bob.messaging.overview("preprod")).requests.map((r) => r.cid)).toEqual([genuine]);
    expect((await bob.messaging.overview("preprod")).dropped ?? 0).toBe(0);

    // A stranger (here the same writer, each a new conversation, so each a new request) posts large first messages.
    const big = "x".repeat(20_000);
    for (let i = 0; i < 16; i++) {
      await alice.messaging.start("preprod", BOB_SEEDELF, big);
      await alice.messaging.whenIdle();
    }
    await synced(bob);
    await synced(bob);
    const overview = await bob.messaging.overview("preprod");
    // The bound did its work: the first request is gone, and the page says messages couldn't be kept.
    expect(overview.requests.some((r) => r.cid === genuine)).toBe(false);
    const dropped = overview.dropped ?? 0;
    expect(dropped).toBeGreaterThan(0);
    // One for each request pushed out: each held one message.
    expect(dropped).toBe(17 - overview.requests.length);

    // Dismissed, the notice stays gone until another is lost.
    await bob.messaging.seenDropped("preprod", { dropped });
    expect((await bob.messaging.overview("preprod")).dropped ?? 0).toBe(0);
  });
});
