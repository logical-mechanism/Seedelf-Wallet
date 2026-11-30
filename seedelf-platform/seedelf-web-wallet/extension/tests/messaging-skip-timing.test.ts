// A slow lane's skipped tick never says what a lane found (chunk 56's 56e, its review): whether a tick is skipped was
// decided by whether the gate had been passed since the tick before, and the runner passes it more often when it has the
// key's envelopes to take, so with a slow relay the take of what one lane found decided whether a later tick was read,
// which the relay sees. Now only when lanes end and the pages' grid decide it. Paired worlds: A with first messages to
// take, B none, the same pages shown and the same alarm run at the same moments, and the same ticks read. (Written by
// the review, which found it, and kept as its test.)
import { describe, expect, it } from "vitest";

import { TAKE_MARGIN_MS } from "../src/background/messaging";
import { MESSAGING_SYNC_EVERY_MS } from "../src/shared/rpc";
import { pollOnGrid } from "../src/ui/messaging";
import { another, certificateOf, clock, loadTestWasm, type Party, turns } from "./messaging-harness";
import { lanesOf, type World, world } from "./messaging-lanes-kit";

const EVERY = MESSAGING_SYNC_EVERY_MS;

class Timers {
  out = 0;
  private due: Array<{ at: number; run: () => void; id: number }> = [];
  private ids = 0;
  set = (run: () => void, ms: number) => {
    const id = ++this.ids;
    this.due.push({ at: clock.now + ms, run, id });
    return id;
  };
  clear = (id: unknown) => {
    this.due = this.due.filter((d) => d.id !== id);
  };
  soonest(): number {
    return Math.min(...this.due.map((d) => d.at));
  }
  fire(): void {
    for (;;) {
      const ready = this.due.filter((d) => d.at <= clock.now).sort((p, q) => p.at - q.at || p.id - q.id)[0];
      if (!ready) return;
      this.due = this.due.filter((d) => d !== ready);
      ready.run();
    }
  }
}

function show(p: Party, id: string, timers: Timers): () => void {
  return pollOnGrid({
    ask: async (kind) => {
      timers.out++;
      try {
        await p.messaging.sync("preprod", { page: id, kind });
        return { nextIn: p.messaging.pollIn() };
      } finally {
        timers.out--;
      }
    },
    visible: () => true,
    onVisibility: () => () => undefined,
    setTimeout: timers.set,
    clearTimeout: timers.clear,
  });
}

async function drive(p: Party, timers: Timers, until: number, at: (now: number) => void): Promise<void> {
  at(clock.now);
  timers.fire();
  for (;;) {
    for (const start = performance.now(); timers.out > 0; ) {
      if (performance.now() - start > 60_000) throw new Error("a page's sync never ended");
      await turns(1);
    }
    if (clock.now >= until) return;
    clock.now = Math.min(until, clock.now + 100, Math.max(clock.now + 1, timers.soonest()));
    at(clock.now);
    timers.fire();
    await p.wallet.touch();
    await turns(1);
  }
}

async function firstsToTake(x: World, n: number): Promise<void> {
  const wasm = loadTestWasm();
  const register = await another(x.a);
  const name = "5eed0e1f00" + Buffer.from("alice2").toString("hex");
  const certificate = await certificateOf(x.a, name, register);
  const t = Math.floor(clock.now / 1000 / 600) * 600;
  await x.w.wallet.withKeys((keys) => {
    for (let i = 0; i < n; i++) {
      const started = JSON.parse(String(wasm.messagingStart(keys.messaging.preprod!, JSON.stringify({ network: "preprod", name, register, certificate, now: t })))) as {
        conversation: string;
      };
      const stamped = JSON.parse(String(wasm.messagingSetStamp(JSON.stringify({ conversation: started.conversation, nonce: 0 })))) as { conversation: string };
      const sent = JSON.parse(String(wasm.messagingSend(JSON.stringify({ conversation: stamped.conversation, plaintext: "01" + i.toString(16).padStart(6, "0") })))) as {
        envelope: string;
      };
      x.relay.put("preprod", sent.envelope);
    }
  });
}

const laneStarts = (p: Party, from: number, t0: number) => lanesOf(p, from).map((lane) => p.log[lane.from]!.at - t0);

describe("review 56e: skipNear and what a lane found", { timeout: 300_000 }, () => {
  for (const mid of ["a page shown", "the alarm's run"] as const) {
    it(`a slow relay, ${mid} mid-period: A (first messages to take) and B (none) read the pool at the same ticks`, async () => {
      const x = await world({ takeMarginMs: TAKE_MARGIN_MS });
      await firstsToTake(x, 100);
      x.a.passOverOk = true;
      const real = x.relay.fetch;
      // The relay answers a page of envelopes in 8 s (it chooses how slow it is).
      x.relay.fetch = async (url, init) => {
        if (init.method === "GET" && new URL(url).pathname.endsWith("/envelopes")) clock.now += 8000;
        return real(url, init);
      };
      const run = async (p: Party) => {
        // The same start for both: the gate passed just before the page is shown (a press that writes nothing).
        await p.messaging.seenDropped("preprod", { clock: true });
        const timers = new Timers();
        const t0 = clock.now;
        const from = p.log.length;
        const stops: Array<() => void> = [];
        await drive(p, timers, t0 + 60_000, (now) => {
          if (now === t0) stops.push(show(p, "page-0", timers));
          // A lane that starts in the period after a skipped tick (at 20 s), ending inside the margin of the next.
          if (now === t0 + 21_000) {
            if (mid === "a page shown") stops.push(show(p, "page-1", timers));
            else {
              timers.out++;
              void p.messaging.syncAll(["preprod"], { alarm: true }).finally(() => timers.out--);
            }
          }
        });
        for (const s of stops) s();
        const starts = laneStarts(p, from, t0).filter((s) => s < 60_000);
        const gets = p.log
          .slice(from)
          .filter((e) => e.what === "GET" && e.at - t0 < 60_000)
          .map((e) => e.at - t0);
        await drive(p, timers, clock.now + 2 * EVERY + 5000, () => undefined);
        await p.messaging.whenIdle();
        return { starts, gets, from };
      };
      const a = await run(x.a);
      const b = await run(x.b);
      x.relay.fetch = real;
      process.stderr.write(`[review-56e] ${mid}: A lanes ${JSON.stringify(a.starts)} B lanes ${JSON.stringify(b.starts)}\n`);
      expect(x.a.log.slice(a.from).filter((e) => e.what === "open").length).toBeGreaterThan(0);
      expect(x.b.log.slice(b.from).some((e) => e.what === "open")).toBe(false);
      // What a lane found must never decide when the next read is made: the relay sees the same GETs at the same times.
      expect(a.starts).toEqual(b.starts);
      expect(a.gets).toEqual(b.gets);
    });
  }
});
