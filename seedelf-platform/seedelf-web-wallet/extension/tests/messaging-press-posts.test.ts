// A Seedelf's switch posts at its press while the pool is being caught up (chunk 56's 56h gate, the worker lens).
//
// Since 56e no lane waits on the wallet's own rate limit (280 units in any 30 s, relay.ts): a request the limit would
// hold back isn't made, and its lane ends there. A sync's lane spends the limit on the pool's pages first, 16 pages,
// 272 units. So while a pool was being caught up (Messages just turned on, or any Seedelf turned on, which reads the
// pool again from its oldest), a Seedelf's own turn-on found the window full: its certificate's post was held back and
// left, with no word, for whichever lane came once the pages were read, minutes on a full pool, the Seedelf shown as on
// and reached by no writer (protocol.md §21.8: "makes one and posts it at the press, at once"). A turn-off's
// withdrawal waited the same way.
//
// The press's post now waits for the limit before its lane (`postAtPress`), as Show my Seedelf's does.
import { describe, expect, it } from "vitest";

import { RateLimit } from "../src/background/koios";
import { PAGES_A_SYNC, POST_UNITS } from "../src/background/relay";
import { BOB_SEEDELF, checkedRelay, clock, party, type Party, synced, turnOn } from "./messaging-harness";

const ENVELOPES = "/messaging/v1/preprod/envelopes";
const CERTIFICATES = "/messaging/v1/preprod/certificates";
const WITHDRAWALS = "/messaging/v1/preprod/withdrawals";

/** An envelope of the smallest size that's nobody's, as the lanes' tests make them. */
const junk = (n: number) => "01" + n.toString(16).padStart(8, "0") + "5a".repeat(507);

const pageReads = (p: Party) => p.trace.filter((s) => s.startsWith(`GET ${ENVELOPES}`)).length;
const posts = (p: Party, path: string) => p.trace.filter((s) => s === `POST ${path}`).length;

/** The worker's own limit, as relay.ts `limitFor` shares it among every request to the origin: a wait on it moves the test's clock. */
function limited(relay: ReturnType<typeof checkedRelay>): { slept: () => number } {
  let slept = 0;
  relay.limit = new RateLimit(280, 30_000, () => clock.now, async (ms) => {
    slept += ms;
    clock.now += ms;
  });
  return { slept: () => slept };
}

describe("a Seedelf's switch during a catch-up of the pool (the 56h gate)", { timeout: 120_000 }, () => {
  it("lists it at its press, though the lane before it read a full sync's pages", async () => {
    const relay = checkedRelay();
    // One envelope a page: a pool of 40 is more pages than a sync reads.
    relay.pageCount = 1;
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    const limit = limited(relay);
    try {
      for (let i = 0; i < 40; i++) relay.put("preprod", junk(i));
      bob.trace.length = 0;
      // A tick's lane: 16 pages, 272 units of the window.
      await synced(bob);
      expect(pageReads(bob)).toBe(PAGES_A_SYNC);
      expect(posts(bob, CERTIFICATES)).toBe(0);
      // Bob turns his Seedelf on now, by its own switch: its certificate made and posted at the press, which waited
      // for the limit to let it.
      bob.trace.length = 0;
      await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, true);
      await bob.messaging.whenIdle();
      expect(posts(bob, CERTIFICATES)).toBe(1);
      expect(relay.certificatesIn("preprod")).toHaveLength(1);
      expect(limit.slept()).toBeGreaterThan(0);
    } finally {
      delete relay.limit;
    }
  });

  it("waits again where a lane spent the limit between the wait and the post", async () => {
    const relay = checkedRelay();
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await bob.messaging.switch("preprod", true);
    await bob.messaging.whenIdle();
    const limit = limited(relay);
    try {
      // The window full, and full again the first time the wait for the post ends: a tick's lane that read the pool's
      // pages while the post's stamp was being solved.
      await relay.limit!.take(280);
      const free = relay.limit!.free.bind(relay.limit!);
      let spent = false;
      relay.limit!.free = async (units) => {
        await free(units);
        if (units === POST_UNITS && !spent) {
          spent = true;
          clock.now += 30_000;
          expect(await relay.limit!.takeNow(280)).toBe(true);
        }
      };
      bob.trace.length = 0;
      await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, true);
      await bob.messaging.whenIdle();
      expect(spent).toBe(true);
      expect(posts(bob, CERTIFICATES)).toBe(1);
      expect(relay.certificatesIn("preprod")).toHaveLength(1);
      expect(limit.slept()).toBeGreaterThanOrEqual(60_000);
    } finally {
      delete relay.limit;
    }
  });

  it("withdraws it at its press too", async () => {
    const relay = checkedRelay();
    relay.pageCount = 1;
    const bob = await party(24, relay, new Map(), BOB_SEEDELF);
    await turnOn(bob);
    expect(relay.certificatesIn("preprod")).toHaveLength(1);
    const limit = limited(relay);
    try {
      for (let i = 0; i < 40; i++) relay.put("preprod", junk(i));
      // The window as a lane's pages leave it: nothing for a post.
      await relay.limit!.take(280);
      bob.trace.length = 0;
      await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
      await bob.messaging.whenIdle();
      expect(posts(bob, WITHDRAWALS)).toBe(1);
      expect(relay.certificatesIn("preprod")).toEqual([]);
      expect(limit.slept()).toBeGreaterThan(0);
    } finally {
      delete relay.limit;
    }
  });
});
