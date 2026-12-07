// A relay that gives no answer while Messages are off (the AI pass before mainnet). Off, the wallet asks the relay only
// what the turn-off itself asks: one read of the whole list and the withdrawals (privacy.md, *Seedelf Messaging*). A
// post or a read that got no answer at all (a fetch that failed, a time-out, a gateway's 5xx) changed nothing, so both
// were tried again at every minute's run for as long as the wallet stayed unlocked: a request a minute from a wallet
// whose user had turned Messages off. They wait now, 2, 5 and 10 minutes, then 15 each time (messaging.ts
// SESSION_QUIET, QUIET_BACKOFF_MS), and any answer of the relay's own, or the switch turned, ends the wait.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { QUIET_BACKOFF_MS, QUIET_MOST_MS } from "../src/background/messaging";
import { loadTestWasm } from "./fakes";
import { BOB_SEEDELF, busyFor, checkedRelay, type Directory, party, type Party } from "./messaging-harness";

const WITHDRAWALS = "POST /messaging/v1/preprod/withdrawals";
const LIST = "GET /messaging/v1/preprod/certificates";
const MARK_KEY = "seedelf.private.messagingWithdraw.preprod";

/** What a certificate names, as the WebAssembly checks it. */
function named(certificate: string): { name: string; register: RegisterHex } | undefined {
  const answer = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate }))) as {
    name: string;
    register: RegisterHex;
    refused?: string;
  };
  return answer.refused ? undefined : answer;
}

const onList = (relay: ReturnType<typeof checkedRelay>, name: string) => relay.certificatesIn("preprod").filter((c) => named(c)?.name === name);
const asked = (relay: ReturnType<typeof checkedRelay>) => relay.calls.filter((c) => c === WITHDRAWALS || c.startsWith(LIST)).length;

/** A minute on, and the alarm's run as sw.ts makes it. */
async function minute(p: Party) {
  await busyFor(60_000, p);
  await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
  await p.messaging.whenIdle();
}

/** Bob with his Seedelf on, then the relay silent as he turns it off: Messages off, its withdrawal owed. */
async function offWithASilentRelay() {
  const relay = checkedRelay();
  const directory: Directory = new Map();
  const p = await party(24, relay, directory, BOB_SEEDELF);
  const register = p.own[0]!.register;
  await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
  await p.messaging.whenIdle();
  expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
  relay.up = false;
  await busyFor(60_000, p);
  await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
  await p.messaging.whenIdle();
  expect((await p.preferences.get()).messaging.preprod).toBe(false);
  expect(p.local.data.has(MARK_KEY)).toBe(true);
  return { relay, p, register };
}

describe("Messages off and a relay that gives no answer", { timeout: 300_000 }, () => {
  it("asks again 2, 5 and 10 minutes on, then every 15, never at every minute's run", async () => {
    const { relay, p } = await offWithASilentRelay();
    relay.calls.length = 0;
    const at: number[] = [];
    for (let m = 1; m <= 60; m++) {
      const before = asked(relay);
      await minute(p);
      if (asked(relay) > before) at.push(m);
    }
    // One ask at each wait's end. The first wait starts at the turn-off's own ask, and here a minute's run falls
    // exactly on each wait's end, so the asks are the ladder's sums: 2, 7, 17, 32 and 47 minutes on.
    const waits = [...QUIET_BACKOFF_MS, QUIET_MOST_MS, QUIET_MOST_MS, QUIET_MOST_MS].map((ms) => ms / 60_000);
    let due = 0;
    const expected: number[] = [];
    for (const wait of waits) {
      due += wait;
      if (due <= 60) expected.push(due);
    }
    expect(expected).toEqual([2, 7, 17, 32, 47]);
    expect(at).toEqual(expected);
    // One request each time, the list's read: the withdrawal's post waits behind it.
    expect(asked(relay)).toBe(at.length);
    expect(relay.calls.filter((c) => c === WITHDRAWALS)).toEqual([]);
  });

  it("withdraws once the relay answers again, and then asks nothing more", async () => {
    const { relay, p } = await offWithASilentRelay();
    relay.up = true;
    // Still inside the first wait: nothing is asked.
    relay.calls.length = 0;
    await minute(p);
    expect(asked(relay)).toBe(0);
    // Past it: the list read, then the withdrawal.
    await busyFor(QUIET_BACKOFF_MS[0]!, p);
    await minute(p);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    for (let i = 0; i < 3 && p.local.data.has(MARK_KEY); i++) await minute(p);
    expect(p.local.data.has(MARK_KEY)).toBe(false);
    // Off with nothing owed: no request at all.
    relay.calls.length = 0;
    for (let i = 0; i < 5; i++) await minute(p);
    expect(relay.calls).toEqual([]);
  });

  it("starts no wait from an earlier silence once the switch has turned: a later turn-off goes at once", async () => {
    const { relay, p, register } = await offWithASilentRelay();
    // Several silent asks, so the wait is at its longest.
    for (let m = 0; m < 40; m++) await minute(p);
    relay.up = true;
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, true);
    await p.messaging.whenIdle();
    expect(onList(relay, BOB_SEEDELF)).toHaveLength(1);
    relay.calls.length = 0;
    await p.messaging.answerAt("preprod", BOB_SEEDELF, register, false);
    await p.messaging.whenIdle();
    expect(relay.calls.filter((c) => c === WITHDRAWALS)).toHaveLength(1);
    expect(onList(relay, BOB_SEEDELF)).toEqual([]);
    // The press's own post goes while the switch is still on. What the old wait would hold is what follows it with the
    // switch off: the turn-off's read of the whole list, without which its pass is never full and its mark stays. It
    // goes in the next minutes, not a quarter of an hour on.
    for (let i = 0; i < 3 && p.local.data.has(MARK_KEY); i++) await minute(p);
    expect(relay.calls.some((c) => c.startsWith(LIST))).toBe(true);
    expect(p.local.data.has(MARK_KEY)).toBe(false);
  });

  it("leaves a wallet whose Messages are on asking each minute as before", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const p = await party(24, relay, directory, BOB_SEEDELF);
    await p.messaging.answerAt("preprod", BOB_SEEDELF, p.own[0]!.register, true);
    await p.messaging.whenIdle();
    relay.up = false;
    relay.calls.length = 0;
    for (let m = 0; m < 5; m++) await minute(p);
    // On, the pool is read at every run, a silent relay or not: the wait is the switch off's alone.
    expect(relay.calls.filter((c) => c.startsWith("GET /messaging/v1/preprod/envelopes")).length).toBeGreaterThanOrEqual(5);
  });
});
