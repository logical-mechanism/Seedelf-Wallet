// Messages' one switch (the owner, 2026-12-04): the screens have no switch for Messages of their own any more. A
// Seedelf's switch turns them on, the first one turned on, and off, the last one turned off, as their own switch did;
// and a run of the alarm's turns off a switch on with no Seedelf on (one 1.11.0 and before left on alone, or whose last
// Seedelf left the wallet). So the relay is read only while a Seedelf is on.
//
// A Seedelf that's on and only missing from a reading of the contract is another matter (1.11.1's gate): one reading
// can't tell a Seedelf that left from a reading that missed it, so a run holds Messages on, reads the contract again
// once the drop has stood GONE_HOLD_MS, and only then turns them off. And any turn-off of Messages withdraws every
// certificate the wallet's own records name, one a reading dropped too: off, nothing of this browser's stays listed.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { FULL_EVERY_MS } from "../src/background/contract-scan";
import { GONE_HOLD_MS, type MessagingDeps, VIEW_AGAIN_MS } from "../src/background/messaging";
import { PRIVATE_PREFIX } from "../src/background/private-store";
import { loadTestWasm } from "./fakes";
import { another, BOB_SEEDELF, busyFor, checkedRelay, type Directory, party, type Party, PASSWORD, type ServiceOptions, synced, turns } from "./messaging-harness";

const CERTIFICATES = "/messaging/v1/preprod/certificates";
const WITHDRAWALS = "/messaging/v1/preprod/withdrawals";
const ENVELOPES = "/messaging/v1/preprod/envelopes";

/** What a certificate names, as the WebAssembly checks it. */
function named(certificate: string): { name: string; register: RegisterHex } | undefined {
  const answer = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate }))) as {
    name: string;
    register: RegisterHex;
    refused?: string;
  };
  return answer.refused ? undefined : answer;
}

/** The certificates the relay's list holds for the Seedelf `name`. */
const onList = (relay: ReturnType<typeof checkedRelay>, name: string) => relay.certificatesIn("preprod").filter((c) => named(c)?.name === name);
const posted = (p: Party) => p.trace.filter((s) => s === `POST ${CERTIFICATES}`).length;
const withdrawn = (p: Party) => p.trace.filter((s) => s === `POST ${WITHDRAWALS}`).length;
const poolReads = (p: Party) => p.trace.filter((s) => s.startsWith(`GET ${ENVELOPES}`)).length;
/** Every request `p` made of the relay since its trace was cleared. */
const requests = (p: Party) => p.trace.filter((s) => s.startsWith("GET ") || s.startsWith("POST "));
const isOn = async (p: Party) => (await p.preferences.get()).messaging.preprod;

/** A run of the alarm's, and everything it started. */
async function alarm(p: Party) {
  await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
  await p.messaging.whenIdle();
}

/** Bob, his Seedelf made here, Messages off as every wallet starts. */
async function bob(options: ServiceOptions = {}) {
  const relay = checkedRelay();
  const directory: Directory = new Map();
  const p = await party(24, relay, directory, BOB_SEEDELF, options);
  return { relay, directory, p, register: p.own[0]!.register };
}

/** A second Seedelf of `p`'s, in its kept view. */
async function second(p: Party, directory: Directory) {
  const name = BOB_SEEDELF + "02";
  const register = await another(p);
  p.own.push({ name, register });
  directory.set(name, register);
  return { name, register };
}

describe("Messages' one switch (the owner, 2026-12-04)", { timeout: 120_000 }, () => {
  it("the first Seedelf turned on turns Messages on: its certificate posted at the press, and the pool read", async () => {
    const { relay, p, register } = await bob();
    expect((await p.messaging.overview("preprod")).on).toBe(false);
    const overview = await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    expect(overview.on).toBe(true);
    expect(overview.seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: true })]);
    expect(await isOn(p)).toBe(true);
    expect(p.alarm.on).toBe(true);
    expect(posted(p)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    p.trace.length = 0;
    await synced(p);
    expect(poolReads(p)).toBeGreaterThan(0);
  });

  it("the last Seedelf turned off turns Messages off: its certificate withdrawn, and nothing asked of the relay after", async () => {
    const { relay, p, register } = await bob();
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    p.trace.length = 0;
    const overview = await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await p.messaging.whenIdle();
    expect(overview.on).toBe(false);
    expect(overview.seedelfs?.map((s) => s.on)).toEqual([false]);
    for (let i = 0; i < 3; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(withdrawn(p)).toBe(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(p.alarm.on).toBe(false);
    p.trace.length = 0;
    await busyFor(10 * 60_000, p);
    await alarm(p);
    await synced(p);
    expect(requests(p)).toEqual([]);
  });

  it("with two on, turning one off keeps Messages on and its certificate alone goes; the other off turns them off", async () => {
    const { relay, directory, p, register } = await bob();
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect(onList(relay, two.name)).toHaveLength(1);

    let overview = await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await p.messaging.whenIdle();
    expect(overview.on).toBe(true);
    expect(overview.seedelfs?.map((s) => [s.name, s.on])).toEqual([
      [BOB_SEEDELF, false],
      [two.name, true],
    ]);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    expect(onList(relay, two.name)).toHaveLength(1);

    overview = await p.messaging.answerAt("preprod", two.name, two.register, false);
    await p.messaging.whenIdle();
    expect(overview.on).toBe(false);
    for (let i = 0; i < 3; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(relay.certificatesIn("preprod")).toEqual([]);
  });

  it("shows no Seedelf on while Messages are off, and the first turned on again turns on only itself", async () => {
    const { directory, p, register } = await bob();
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    // Turned off as another network's Turn off does, or 1.11.0's switch did: the choices kept, none shown on or listed.
    await p.messaging.switch("preprod", false);
    await p.messaging.whenIdle();
    let overview = await p.messaging.overview("preprod");
    expect(overview.on).toBe(false);
    expect(overview.seedelfs?.map((s) => [s.on, s.listed === true])).toEqual([
      [false, false],
      [false, false],
    ]);
    overview = await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    expect(overview.on).toBe(true);
    expect(overview.seedelfs?.map((s) => [s.name, s.on])).toEqual([
      [BOB_SEEDELF, false],
      [two.name, true],
    ]);
  });

  it("says an empty list for a wallet whose kept view holds no Seedelf, and none before a view is kept", async () => {
    const relay = checkedRelay();
    const p = await party(24, relay, new Map());
    expect((await p.messaging.overview("preprod")).seedelfs).toEqual([]);
    p.keptView = false;
    expect((await p.messaging.overview("preprod")).seedelfs).toBeUndefined();
  });

  // The first one's turn-on writes its choice before Messages' switch, and the switch's own pass then drops the
  // withdrawal its turn-off left waiting: a lock, or a worker stop, between the two leaves the press done whole, never
  // the Seedelf on and its listing withdrawn (messaging-certificates.test.ts has the same cut with Messages staying on,
  // where the drop comes first and the press is undone whole).
  for (const between of ["lock", "stop"] as const) {
    it(`a ${between === "lock" ? "lock" : "worker stop"} between the first turn-on's choice and its withdrawal's drop leaves it done whole: on, and still listed`, async () => {
      const { relay, p, register } = await bob();
      await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
      await p.messaging.whenIdle();
      const real = relay.fetch;
      relay.fetch = async (url, init) => (url.endsWith("/withdrawals") ? Promise.reject(new TypeError("Failed to fetch")) : real(url, init));
      // His only Seedelf off: Messages off with it, its withdrawal waiting.
      await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
      await p.messaging.whenIdle();
      expect(await isOn(p)).toBe(false);
      expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
      // On again, the first one: cut at the list record's write that drops the withdrawal, after the choice's.
      let choice = false;
      let cut = false;
      p.beforeWrite = async (name, value) => {
        if (cut) return;
        const v = value as { answerAt?: Array<{ name: string; on: boolean }>; queue?: Array<{ withdraw?: true }> };
        if (name === "messaging.preprod" && (v.answerAt ?? []).some((c) => c.name === BOB_SEEDELF && c.on)) choice = true;
        if (choice && name === "messagingList.preprod" && !(v.queue ?? []).some((q) => q.withdraw)) {
          cut = true;
          if (between === "lock") await p.wallet.lock();
          else throw new Error("the worker stopped");
        }
      };
      await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true).catch(() => undefined);
      await p.messaging.whenIdle();
      p.beforeWrite = undefined;
      expect(cut).toBe(true);
      relay.fetch = real;
      p.trace.length = 0;
      if (between === "lock") await p.wallet.unlock(PASSWORD);
      else p.restart();
      for (let i = 0; i < 3; i++) {
        await busyFor(10 * 60_000, p);
        await alarm(p);
      }
      const overview = await p.messaging.overview("preprod");
      expect(overview.on).toBe(true);
      expect(overview.seedelfs?.map((s) => s.on)).toEqual([true]);
      expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
      expect(withdrawn(p)).toBe(0);
    });
  }

  it("refuses a turn-on whose Seedelf the kept view doesn't hold, and leaves Messages off", async () => {
    const { p } = await bob();
    const stale = await another(p);
    await expect(p.messaging.answerAt("preprod", BOB_SEEDELF, stale, true)).rejects.toThrow(/isn't this wallet's now/);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(false);
    expect(requests(p)).toEqual([]);
  });
});

describe("a run turns off a switch on with no Seedelf on (the owner, 2026-12-04)", { timeout: 120_000 }, () => {
  it("one 1.11.0 and before left on alone goes off at the next run, and nothing more is read", async () => {
    const { p } = await bob({ offWhenIdle: true });
    await p.messaging.switch("preprod", true);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(true);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
    expect((await p.messaging.overview("preprod")).on).toBe(false);
    p.trace.length = 0;
    await busyFor(10 * 60_000, p);
    await alarm(p);
    await synced(p);
    expect(requests(p)).toEqual([]);
  });

  it("keeps it on while a Seedelf is on, run after run", async () => {
    const { p, register } = await bob({ offWhenIdle: true });
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    p.trace.length = 0;
    for (let i = 0; i < 3; i++) {
      await busyFor(60_000, p);
      await alarm(p);
    }
    expect(await isOn(p)).toBe(true);
    expect(poolReads(p)).toBeGreaterThan(0);
  });

  it("leaves Messages on where the inbox won't open: Start Messages again is the way out, never a run's switch off", async () => {
    const { p, register } = await bob({ offWhenIdle: true });
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    await p.local.set(PRIVATE_PREFIX + "messaging.preprod", { v: 1, nonce: "A".repeat(32), data: "AAAA" });
    p.restart();
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
  });

  it("an unlock's run before the contract's reading lands keeps Messages on for a wallet with a Seedelf on (the update from 1.11.0)", async () => {
    const { relay, p, register } = await bob({ offWhenIdle: true });
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    await p.wallet.lock();
    await p.messaging.syncAll(["preprod", "mainnet"]);
    await p.messaging.whenIdle();
    // A lock wipes the session's kept view, so the unlock's run comes before any reading: the choices count.
    p.keptView = false;
    await p.wallet.unlock(PASSWORD);
    p.restart();
    await p.messaging.syncAll(["preprod", "mainnet"]);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(true);
    p.keptView = true;
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect(withdrawn(p)).toBe(0);
  });
});

describe("a reading of the contract that drops the last Seedelf on (1.11.1's gate)", { timeout: 120_000 }, () => {
  /** Bob with his Seedelf on, the worker's own rule for a switch left on, and a run made. */
  async function on() {
    const made = await bob({ offWhenIdle: true });
    await made.p.messaging.answerAt("preprod", BOB_SEEDELF, made.register, true);
    await made.p.messaging.whenIdle();
    await busyFor(60_000, made.p);
    await alarm(made.p);
    return made;
  }
  /** What the page can say of a listing: one on, one listed, or a withdrawal on its way. */
  const said = async (p: Party) => {
    const overview = await p.messaging.overview("preprod");
    return !!overview.seedelfs?.some((s) => s.on || s.listed === true) || !!overview.withdrawalsWaiting || overview.withdrawalsChecking === true;
  };

  it("the hold is longer than Koios's readings go between two read in full, so two in full have missed it by its end", () => {
    expect(GONE_HOLD_MS).toBeGreaterThan(FULL_EVERY_MS);
  });

  it("one reading that misses it turns nothing off: Messages stay on, it stays listed, and it takes messages again once a reading holds it", async () => {
    const { relay, p } = await on();
    const held = [...p.own];
    // One reading misses it (Koios's can lag after a mint). It never moved.
    p.own.length = 0;
    p.trace.length = 0;
    const reads = p.freshReads;
    for (let i = 0; i < 3; i++) {
      await busyFor(60_000, p);
      await alarm(p);
    }
    expect(await isOn(p)).toBe(true);
    expect(withdrawn(p)).toBe(0);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    // Nothing asked of the relay but the pool's reads, as before the drop; and no reading of the contract yet.
    expect(requests(p).every((s) => s.startsWith(`GET ${ENVELOPES}`))).toBe(true);
    expect(p.freshReads).toBe(reads);
    // The next reading has it again.
    p.own.push(...held);
    await busyFor(60_000, p);
    await alarm(p);
    const overview = await p.messaging.overview("preprod");
    expect(overview.on).toBe(true);
    expect(overview.seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: true })]);
    // Past the hold, long after: nothing was kept of it.
    await busyFor(GONE_HOLD_MS + 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect(withdrawn(p)).toBe(0);
  });

  it("one that's still missing once the hold ends is read for again, once, and Messages go off with its certificate withdrawn", async () => {
    const { relay, p } = await on();
    // The relay still lists it: the case of a reading that's wrong for good, which no chain check of the relay's drops.
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    const reads = p.freshReads;
    await busyFor(GONE_HOLD_MS - 2 * 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    expect(p.freshReads).toBe(reads);
    await busyFor(3 * 60_000, p);
    await alarm(p);
    expect(p.freshReads).toBe(reads + 1);
    expect(await isOn(p)).toBe(false);
    // Off, and nothing of this browser's left listed: the pair a view dropped is withdrawn too.
    for (let i = 0; i < 4 && onList(relay, BOB_SEEDELF).length; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(0);
    expect(withdrawn(p)).toBe(1);
    expect(await said(p)).toBe(false);
    // Then nothing more is read.
    p.trace.length = 0;
    await busyFor(10 * 60_000, p);
    await alarm(p);
    await synced(p);
    expect(requests(p)).toEqual([]);
  });

  it("the reading at the hold's end that has it again keeps Messages on, and nothing is withdrawn", async () => {
    const { relay, p } = await on();
    const held = [...p.own];
    // The kept view lacks it for the whole hold (nothing read the contract again); the chain has it all along.
    p.kept = [];
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS + 60_000, p);
    expect(p.own).toEqual(held);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    expect(withdrawn(p)).toBe(0);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect((await p.messaging.overview("preprod")).seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: true })]);
  });

  it("a reading that can't be made at the hold's end leaves Messages on, and the next run reads again", async () => {
    const { relay, p } = await on();
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS + 60_000, p);
    p.readFails = new Error("Koios is down");
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    p.readFails = undefined;
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
  });

  it("a lock during the hold: the next unlock's run, with no view yet, reads the contract before it decides", async () => {
    const { relay, p } = await on();
    const held = [...p.own];
    p.kept = [];
    await busyFor(60_000, p);
    await alarm(p);
    await p.wallet.lock();
    await p.messaging.syncAll(["preprod", "mainnet"]);
    await p.messaging.whenIdle();
    await busyFor(GONE_HOLD_MS + 60_000);
    p.keptView = false;
    p.kept = undefined;
    await p.wallet.unlock(PASSWORD);
    p.restart();
    expect(p.own).toEqual(held);
    await alarm(p);
    // The reading it asked for holds the Seedelf: on, listed, nothing withdrawn.
    expect(await isOn(p)).toBe(true);
    expect(withdrawn(p)).toBe(0);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
  });

  it("the user's own turn-off of the last one that shows turns Messages off at once, and withdraws the dropped one's certificate too", async () => {
    const { relay, directory, p } = await bob({ offWhenIdle: true });
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, true);
    await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect(onList(relay, two.name)).toHaveLength(1);
    // A reading drops the second; the user turns the first off.
    p.own.splice(1, 1);
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    const overview = await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, false);
    expect(overview.on).toBe(false);
    for (let i = 0; i < 6 && (onList(relay, BOB_SEEDELF).length || onList(relay, two.name).length); i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(0);
    expect(onList(relay, two.name)).toHaveLength(0);
    expect(await said(p)).toBe(false);
  });

  it("while Messages are held on for it, the overview shows it on, and its switch turns it and Messages off", async () => {
    const { relay, p, register } = await on();
    // The reading has no Seedelf of the wallet's at all: before, the page was told the wallet held none, with Messages on.
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS / 2, p);
    await alarm(p);
    const held = await p.messaging.overview("preprod");
    expect(held.on).toBe(true);
    expect(held.seedelfs).toEqual([{ name: BOB_SEEDELF, register, on: true }]);
    // Its switch, as the page presses it: off, its certificate withdrawn, and Messages off with it, the last one.
    const after = await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    expect(after.on).toBe(false);
    expect(after.seedelfs).toEqual([]);
    for (let i = 0; i < 4 && onList(relay, BOB_SEEDELF).length; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(0);
  });

  it("with another Seedelf taking messages, nothing is held, and the dropped one doesn't show", async () => {
    const { directory, p } = await bob({ offWhenIdle: true });
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, true);
    await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    p.own.splice(0, 1);
    await busyFor(60_000, p);
    await alarm(p);
    const overview = await p.messaging.overview("preprod");
    expect(overview.seedelfs).toEqual([expect.objectContaining({ name: two.name, on: true })]);
    await busyFor(GONE_HOLD_MS + 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
  });

  it("a Seedelf the reading shows at another register moved: nothing in doubt, so Messages go off at the next run", async () => {
    const { relay, p } = await on();
    // Moved from another browser of the phrase: the reading has it, under a new register. Its choice names the old one.
    p.own[0] = { name: BOB_SEEDELF, register: await another(p) };
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
    const overview = await p.messaging.overview("preprod");
    expect(overview.seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: false })]);
    // And what this browser listed at the old register is withdrawn with the turn-off.
    for (let i = 0; i < 4 && onList(relay, BOB_SEEDELF).length; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(0);
  });

  it("a reading that holds it again forgets the hold: a later drop is held from its own start", async () => {
    const { p } = await on();
    const held = [...p.own];
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    // Back five minutes on; then missing again half an hour after the first drop.
    await busyFor(5 * 60_000, p);
    p.own.push(...held);
    await alarm(p);
    await busyFor(GONE_HOLD_MS - 8 * 60_000, p);
    p.own.length = 0;
    await alarm(p);
    // Past the first drop's hold, not the second's.
    await busyFor(5 * 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    await busyFor(GONE_HOLD_MS, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
  });

  it("the device's clock set back during the hold starts it again, never ends it", async () => {
    const { p } = await on();
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS - 60_000, p);
    // An hour back: the note is from a time the clock hasn't reached.
    p.skew = -3600_000;
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    await busyFor(GONE_HOLD_MS - 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    await busyFor(2 * 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
  });

  it("a note that can't be written (the area at its reserve) leaves no hold: the contract is read at once, and decides", async () => {
    const { p } = await on();
    const kept = [...p.own];
    p.beforeWrite = (name, value) => {
      if (name === "messaging.preprod" && (value as { goneSince?: unknown }).goneSince !== undefined) throw new Error("QUOTA_BYTES quota exceeded");
    };
    // A reading that lagged: the kept view lacks it, the chain has it. The reading asked at once finds it, and nothing turns.
    p.kept = [];
    const reads = p.freshReads;
    await busyFor(60_000, p);
    await alarm(p);
    expect(p.freshReads).toBe(reads + 1);
    expect(await isOn(p)).toBe(true);
    expect(p.own).toEqual(kept);
    // Gone for good: the reading asked at once doesn't show it either. Never on for good, with nothing on.
    p.own.length = 0;
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
  });

  it("the hold's reading of the contract holds up no press of the user's", async () => {
    const { directory, p } = await bob({ offWhenIdle: true });
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, true);
    await p.messaging.whenIdle();
    p.own.splice(0, 1);
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS + 60_000, p);
    // The hold's end, its reading held as a slow Koios holds it.
    const deps = (p.messaging as unknown as { deps: MessagingDeps }).deps;
    const real = deps.ownSeedelfs;
    let release!: () => void;
    const slow = new Promise<void>((done) => (release = done));
    let reading = false;
    deps.ownSeedelfs = async (n, read, admit) => {
      if (read) {
        reading = true;
        await slow;
      }
      return real(n, read, admit);
    };
    await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
    for (let i = 0; i < 200 && !reading; i++) await turns(1);
    expect(reading).toBe(true);
    // The user turns the other Seedelf on meanwhile: answered while the reading is still out.
    let answered = false;
    const press = p.messaging.answerAt("preprod", two.name, two.register, true).then(() => (answered = true));
    await Promise.race([press, new Promise((done) => setTimeout(done, 5_000))]);
    const waited = !answered;
    release();
    await press;
    await p.messaging.whenIdle();
    expect(waited).toBe(false);
    // And the press's end stands: the reading that comes back turns nothing off.
    expect(await isOn(p)).toBe(true);
    expect((await p.messaging.overview("preprod")).seedelfs).toEqual([expect.objectContaining({ name: two.name, on: true })]);
  });

  it("a Seedelf's own switch starts the hold again", async () => {
    const { directory, p } = await bob({ offWhenIdle: true });
    const two = await second(p, directory);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, true);
    await p.messaging.whenIdle();
    // The first is dropped, and its hold nearly over, when the user turns the second on.
    p.own.splice(0, 1);
    await busyFor(60_000, p);
    await alarm(p);
    await busyFor(GONE_HOLD_MS - 3 * 60_000, p);
    await p.messaging.answerAt("preprod", two.name, two.register, true);
    await p.messaging.whenIdle();
    // Then a reading drops the second too: a drop of its own, held from the run that finds it, not from the first one's.
    p.own.length = 0;
    await busyFor(4 * 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    await busyFor(GONE_HOLD_MS - 60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(true);
    await busyFor(60_000, p);
    await alarm(p);
    expect(await isOn(p)).toBe(false);
  });
});

describe("a page of Messages with no view of the wallet's Seedelfs asks for the reading (1.11.1's gate)", { timeout: 120_000 }, () => {
  /** Bob after an unlock that landed on Messages: no view kept, and no reading on its way. */
  async function landed(options: ServiceOptions = {}) {
    const made = await bob(options);
    made.p.keptView = false;
    made.p.trace.length = 0;
    made.p.changed.length = 0;
    return made;
  }

  it("reads the contract, once, asks the relay nothing, and tells the pages: the overview then has the wallet's Seedelfs", async () => {
    const { p } = await landed();
    expect((await p.messaging.overview("preprod")).seedelfs).toBeUndefined();
    const reads = p.freshReads;
    // The page's asks, one after another while none has landed: one reading.
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads + 1);
    expect(requests(p)).toEqual([]);
    expect(p.changed).toEqual(["preprod"]);
    expect((await p.messaging.overview("preprod")).seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: false })]);
    // A view kept: asked again, nothing is read.
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads + 1);
    expect(await isOn(p)).toBe(false);
  });

  it("with Messages on too: the Seedelf that's on shows on once the reading lands, and nothing is withdrawn", async () => {
    const { relay, p, register } = await bob();
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    p.keptView = false;
    expect((await p.messaging.overview("preprod")).seedelfs).toBeUndefined();
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect((await p.messaging.overview("preprod")).seedelfs).toEqual([expect.objectContaining({ name: BOB_SEEDELF, on: true })]);
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    expect(withdrawn(p)).toBe(0);
  });

  it("a reading that fails is asked again no sooner than VIEW_AGAIN_MS, however often the page asks", async () => {
    const { p } = await landed();
    const reads = p.freshReads;
    p.readFails = new Error("Koios is down");
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads + 1);
    for (let i = 0; i < 5; i++) {
      await busyFor(6_000, p);
      await p.messaging.readSeedelfs("preprod");
    }
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads + 1);
    p.readFails = undefined;
    await busyFor(VIEW_AGAIN_MS, p);
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads + 2);
    expect((await p.messaging.overview("preprod")).seedelfs).toHaveLength(1);
    expect(requests(p)).toEqual([]);
  });

  it("locked, nothing is read", async () => {
    const { p } = await landed();
    const reads = p.freshReads;
    await p.wallet.lock();
    await p.messaging.readSeedelfs("preprod");
    await p.messaging.whenIdle();
    expect(p.freshReads).toBe(reads);
  });
});
