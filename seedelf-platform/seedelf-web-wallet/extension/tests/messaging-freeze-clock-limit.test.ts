// The relay client's own rate limit runs on the monotonic clock (the 1.10.0 gate's round 5, the freeze review's fix E,
// its item 19): relay.ts `limitFor` gives it performance.now, as W14 put every wait kept in memory. Ported from the
// verifiers' verify2-freeze-clock-limit.test.ts, its defect's case reversed: a device clock set back an hour after a
// sync's pages holds the next page no longer than the window. Since chunk 56's 56e no request waits on the limit: one
// it would hold back isn't asked (a lane never sleeps on it), so each case says when the next page is asked again.
// Vitest's fake timers move performance.now with the timers, and setSystemTime moves the device's clock alone.
import { afterEach, describe, expect, it, vi } from "vitest";

import { PAGES_A_SYNC, RelayClient, RelayNotAsked } from "../src/background/relay";

const emptyPage = () => {
  const out = new Uint8Array(16);
  out[0] = 1;
  return out;
};
const relayAt = (origin: string) =>
  new RelayClient({ origin, pool: "mainnet", fetch: async () => new Response(emptyPage(), { status: 200 }) });

describe("the relay's rate limit and the device's clock (freeze item 19, fix E)", { timeout: 30_000 }, () => {
  afterEach(() => vi.useRealTimers());

  it("with the clock left alone, the page after a full sync's is asked again once the window's 30 s are up, and not before", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const relay = relayAt("https://clock-steady.test");
    for (let i = 0; i < PAGES_A_SYNC; i++) await relay.page();
    await expect(relay.page()).rejects.toThrow(RelayNotAsked);
    await vi.advanceTimersByTimeAsync(29_000);
    await expect(relay.page()).rejects.toThrow(RelayNotAsked);
    await vi.advanceTimersByTimeAsync(1_000);
    await relay.page();
  });

  it("the device's clock set back an hour after a full sync's pages: the next page is still asked again within the window's 30 s", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const relay = relayAt("https://clock-back.test");
    for (let i = 0; i < PAGES_A_SYNC; i++) await relay.page();
    vi.setSystemTime(Date.now() - 3600_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await relay.page();
  });

  it("the device's clock set forward an hour: the window isn't skipped, the next page asked again after it as the steady clock's is", async () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    const relay = relayAt("https://clock-forward.test");
    for (let i = 0; i < PAGES_A_SYNC; i++) await relay.page();
    vi.setSystemTime(Date.now() + 3600_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(relay.page()).rejects.toThrow(RelayNotAsked);
    await vi.advanceTimersByTimeAsync(29_000);
    await relay.page();
  });
});
