// Messages' one switch (the owner, 2026-12-04): the screens have no switch for Messages of their own any more. A
// Seedelf's switch turns them on, the first one turned on, and off, the last one turned off, as their own switch did;
// and a run of the alarm's turns off a switch on with no Seedelf on (one 1.11.0 and before left on alone, or whose last
// Seedelf left the wallet). So the relay is read only while a Seedelf is on.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { loadTestWasm } from "./fakes";
import { another, BOB_SEEDELF, busyFor, checkedRelay, type Directory, party, type Party, PASSWORD, type ServiceOptions, synced } from "./messaging-harness";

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

  it("turns it off once the last Seedelf on has left the wallet's view, and reads nothing more", async () => {
    const { p, register } = await bob({ offWhenIdle: true });
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    // Gone from the contract's reading under the key (a Remove, say). Its certificate is the relay's to drop, naming a
    // register the chain no longer has (protocol.md §21: revocation comes from the chain).
    p.own.length = 0;
    await alarm(p);
    expect(await isOn(p)).toBe(false);
    await p.messaging.whenIdle();
    p.trace.length = 0;
    await busyFor(10 * 60_000, p);
    await alarm(p);
    await synced(p);
    expect(poolReads(p)).toBe(0);
  });
});
