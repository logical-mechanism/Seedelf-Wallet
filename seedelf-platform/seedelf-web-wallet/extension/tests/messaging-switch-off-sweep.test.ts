// A switch off's withdrawals outlast a Seedelf turned on again before its read of the list has ended (the AI pass before
// mainnet; protocol.md §21.8: turning Messages on again by another Seedelf's switch drops no withdrawal still waiting).
// The switch off withdraws every certificate of the wallet's own, whichever browser listed it, and finds them by a read
// of the list from its start. One that read hadn't found yet, the relay out of reach, was never withdrawn once a turn-on
// wrote the mark's `off` away: it stayed listed for good. The list record's `sweep` keeps the withdrawals owed until a
// pass has looked at the whole list (messaging.ts `fromStart`, `reconcile`).
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { loadTestWasm } from "./fakes";
import { another, BOB_SEEDELF, busyFor, checkedRelay, type Directory, listed, party, type Party } from "./messaging-harness";

/** What a certificate names, as the WebAssembly checks it (as messaging-one-switch.test.ts reads one). */
function named(certificate: string): { name: string; register: RegisterHex } | undefined {
  const answer = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate }))) as {
    name: string;
    register: RegisterHex;
    refused?: string;
  };
  return answer.refused ? undefined : answer;
}

const onList = (relay: ReturnType<typeof checkedRelay>, name: string) => relay.certificatesIn("preprod").filter((c) => named(c)?.name === name);
const isOn = async (p: Party) => (await p.preferences.get()).messaging.preprod;

/** A run of the alarm's, and everything it started. */
async function alarm(p: Party) {
  await p.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
  await p.messaging.whenIdle();
}

/** Bob, his Seedelf made here, and a second Seedelf of his in his kept view (not made here, as after a restore). */
async function bobWithTwo() {
  const relay = checkedRelay();
  const directory: Directory = new Map();
  const p = await party(24, relay, directory, BOB_SEEDELF);
  const name = BOB_SEEDELF + "02";
  const register = await another(p);
  p.own.push({ name, register });
  directory.set(name, register);
  return { relay, p, one: { name: BOB_SEEDELF, register: p.own[0]!.register }, two: { name, register } };
}

describe("a switch off's withdrawals and a turn-on before its read of the list ends", { timeout: 120_000 }, () => {
  it("with the relay up, the switch off withdraws the Seedelf another browser listed, and a turn-on keeps that", async () => {
    const { relay, p, one, two } = await bobWithTwo();
    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    // Another browser of the phrase lists the second Seedelf after this copy's last read.
    await listed(relay, p, two.name, two.register);
    expect(onList(relay, two.name)).toHaveLength(1);

    await p.messaging.answerAt("preprod", one.name, one.register, false);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(false);

    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(true);
    for (let i = 0; i < 3; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(onList(relay, two.name)).toEqual([]);
  });

  it("still withdraws it where the relay was out of reach at the switch off and the first Seedelf was turned on again before it answered", async () => {
    const { relay, p, one, two } = await bobWithTwo();
    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    await listed(relay, p, two.name, two.register);
    expect(onList(relay, two.name)).toHaveLength(1);

    // The relay unreachable (a laptop offline, the relay down) as the user turns the last Seedelf off: Messages go off,
    // and the read of the whole list that would find the second Seedelf's listing can't be made.
    relay.up = false;
    await p.messaging.answerAt("preprod", one.name, one.register, false);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(false);

    // Before the relay answers again, the user turns that same Seedelf back on (its own turn-on: its own withdrawal goes,
    // as §21.8 says). The second Seedelf's withdrawal, which the switch off asked for, must go on.
    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(true);

    relay.up = true;
    for (let i = 0; i < 3; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    // Without `sweep` the second Seedelf stayed listed, taking first messages nothing here reads.
    expect(onList(relay, two.name)).toEqual([]);
  });

  it("goes on looking in the same unlock where no view of the contract is kept and its reading failed (the merged fixes' review)", async () => {
    const { relay, p, one, two } = await bobWithTwo();
    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    await listed(relay, p, two.name, two.register);
    expect(onList(relay, two.name)).toHaveLength(1);

    // Off with the relay out of reach, then the same Seedelf on again, as above: the switch off's withdrawals stay owed.
    relay.up = false;
    await p.messaging.answerAt("preprod", one.name, one.register, false);
    await p.messaging.whenIdle();
    await p.messaging.answerAt("preprod", one.name, one.register, true);
    await p.messaging.whenIdle();
    expect(await isOn(p)).toBe(true);
    relay.up = true;

    // No view of the contract is kept, and the Cardano server doesn't answer: the pass can't know every Seedelf of the
    // wallet's own, and its own reading of the contract fails.
    p.keptView = false;
    p.kept = undefined;
    p.readFails = new Error("the Cardano server is out of reach");
    for (let i = 0; i < 3; i++) {
      await busyFor(60_000, p);
      await alarm(p);
    }
    expect(onList(relay, two.name)).toHaveLength(1);
    const reads = p.freshReads;
    expect(reads).toBeGreaterThan(0);

    // It answers again. With the switch on nothing but the runs passes again: they do, each asking for the reading no
    // sooner than VIEW_AGAIN_MS after the last, and the second Seedelf's withdrawal goes in this same unlock.
    p.readFails = undefined;
    for (let i = 0; i < 8; i++) {
      await busyFor(60_000, p);
      await alarm(p);
    }
    for (let i = 0; i < 3; i++) {
      await busyFor(10 * 60_000, p);
      await alarm(p);
    }
    expect(p.freshReads).toBeGreaterThan(reads);
    expect(onList(relay, two.name)).toEqual([]);
  });
});
