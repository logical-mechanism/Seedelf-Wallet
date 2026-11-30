// The spending side's gates on Seedelf Messaging (chunk 56's 56c; joint-security.md §4.4): the switch's press and its
// echo, the Seedelfs turned on, the owed withdrawals, what decides whether a network's messaging key crosses, and the
// one migration from 1.10.x's records. Named outside Messages' families, so no request of a worker reaches them, and
// deleted by Remove wallet with the rest. Each test fails without its rule.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { isMessagesLocalKey, isMessagesRecord } from "../src/background/messaging-channel";
import { MessagingGates, MIGRATED_KEY, owedKey, turnedOnRecord } from "../src/background/messaging-gates";
import { PreferencesService } from "../src/background/preferences";
import { PRIVATE_PREFIX, PRIVATE_RECORDS, PrivateStore } from "../src/background/private-store";
import type { NetworkName } from "../src/networks";
import { loadTestWasm, memoryArea, testWallet } from "./fakes";

const PASSWORD = "correct horse battery";
const BOTH: readonly NetworkName[] = ["preprod", "mainnet"];
const ALICE = "5eed0e1f00616c696365";
const BOB = "5eed0e1f00626f62";
const R1: RegisterHex = { generator: "a".repeat(96), publicValue: "b".repeat(96) };
const R2: RegisterHex = { generator: "c".repeat(96), publicValue: "d".repeat(96) };
const GATE_RECORDS = ["gateTurnedOn.preprod", "gateTurnedOn.mainnet", "gateOwed.preprod", "gateOwed.mainnet", "gateMigrated"];

async function setup(open: readonly NetworkName[] = BOTH) {
  const t = testWallet({ local: memoryArea(), session: memoryArea(), clock: { now: 1_800_000_000_000 }, messagingNetworks: BOTH });
  await t.wallet.create(loadTestWasm().generatePhrase(), PASSWORD);
  const store = new PrivateStore({ wallet: t.wallet, local: t.local });
  const preferences = new PreferencesService(t.local, open);
  const gates = new MessagingGates({ store, local: t.local, preferences });
  return { ...t, store, preferences, gates };
}

describe("the gates' records", () => {
  it("are private records Remove wallet deletes, outside every family of Messages' on either network", async () => {
    for (const name of GATE_RECORDS) {
      expect(PRIVATE_RECORDS as readonly string[]).toContain(name);
      for (const network of BOTH) {
        expect(isMessagesRecord(name, network), name).toBe(false);
        expect(isMessagesLocalKey(PRIVATE_PREFIX + name, network), name).toBe(false);
      }
    }
    const s = await setup();
    await s.gates.turn("preprod", ALICE, R1, true);
    await s.gates.turn("mainnet", ALICE, R1, true);
    await s.gates.markOwed("preprod");
    await s.gates.markOwed("mainnet");
    await s.gates.migrate();
    for (const name of GATE_RECORDS) expect(s.local.data.has(PRIVATE_PREFIX + name), name).toBe(true);
    await s.wallet.reset();
    for (const name of GATE_RECORDS) expect(s.local.data.has(PRIVATE_PREFIX + name), name).toBe(false);
  });

  it("keeps each pair turned on apart, by name and register, and turns one off alone", async () => {
    const s = await setup();
    await s.gates.turn("preprod", ALICE, R1, true);
    await s.gates.turn("preprod", ALICE, R2, true);
    await s.gates.turn("preprod", BOB, R1, true);
    await s.gates.turn("preprod", ALICE, R1, true);
    expect(await s.gates.turnedOn("preprod")).toEqual([
      { name: ALICE, register: R2 },
      { name: BOB, register: R1 },
      { name: ALICE, register: R1 },
    ]);
    await s.gates.turn("preprod", ALICE, R2, false);
    expect(await s.gates.turnedOn("preprod")).toEqual([
      { name: BOB, register: R1 },
      { name: ALICE, register: R1 },
    ]);
    expect(await s.gates.turnedOn("mainnet")).toEqual([]);
  });

  it("writes two quick presses one after the other, neither lost", async () => {
    const s = await setup();
    await Promise.all([s.gates.turn("preprod", ALICE, R1, true), s.gates.turn("preprod", BOB, R2, true)]);
    expect(await s.gates.turnedOn("preprod")).toHaveLength(2);
  });

  it("marks withdrawals owed at a Seedelf's turn-off, before the pair goes, and not at a turn-on", async () => {
    const s = await setup();
    await s.gates.turn("preprod", ALICE, R1, true);
    expect(await s.gates.owed("preprod")).toBe(false);
    await s.gates.turn("preprod", ALICE, R1, false);
    expect(await s.gates.owed("preprod")).toBe(true);
    expect(await s.gates.owed("mainnet")).toBe(false);
    await s.gates.clearOwed("preprod");
    expect(await s.gates.owed("preprod")).toBe(false);
  });

  it("reads a record that won't open as nothing turned on, and the next press writes it again", async () => {
    const s = await setup();
    await s.local.set(PRIVATE_PREFIX + turnedOnRecord("preprod"), { v: 1, nonce: "AAAA", data: "AAAA" });
    expect(await s.gates.turnedOn("preprod")).toEqual([]);
    await s.gates.turn("preprod", ALICE, R1, true);
    expect(await s.gates.turnedOn("preprod")).toEqual([{ name: ALICE, register: R1 }]);
  });
});

describe("the switch's press and its echo", () => {
  it("turns every Seedelf off at a press of on from off, before the press is noted", async () => {
    const s = await setup();
    await s.gates.turn("preprod", ALICE, R1, true);
    let noted: boolean | undefined = true;
    const clear = s.gates.clearTurnedOn.bind(s.gates);
    s.gates.clearTurnedOn = async (n) => {
      noted = s.gates.pendingPress(n);
      await clear(n);
    };
    await s.gates.pressSwitch("preprod", true);
    expect(noted).toBeUndefined();
    expect(await s.gates.turnedOn("preprod")).toEqual([]);
    expect(s.gates.pendingPress("preprod")).toBe(true);
  });

  it("keeps the turn-ons at a press of on with the switch on, or a press of on still waiting", async () => {
    const s = await setup();
    await s.preferences.set({ messaging: { preprod: true } as never });
    await s.gates.turn("preprod", ALICE, R1, true);
    await s.gates.pressSwitch("preprod", true);
    expect(await s.gates.turnedOn("preprod")).toHaveLength(1);
    const t = await setup();
    await t.gates.pressSwitch("preprod", true);
    await t.gates.turn("preprod", ALICE, R1, true);
    await t.gates.pressSwitch("preprod", true);
    expect(await t.gates.turnedOn("preprod")).toHaveLength(1);
  });

  it("marks withdrawals owed at a press of off, and writes the switch only at the echo of the press", async () => {
    const s = await setup();
    await s.preferences.set({ messaging: { preprod: true } as never });
    await s.gates.pressSwitch("preprod", false);
    expect(await s.gates.owed("preprod")).toBe(true);
    expect((await s.preferences.get()).messaging.preprod).toBe(true);
    // What's written already, echoed: taken, nothing written, the press still waiting.
    expect(await s.gates.echo("preprod", true)).toBe(true);
    expect((await s.preferences.get()).messaging.preprod).toBe(true);
    expect(s.gates.pendingPress("preprod")).toBe(false);
    expect(await s.gates.echo("preprod", false)).toBe(true);
    expect((await s.preferences.get()).messaging.preprod).toBe(false);
    expect(s.gates.pendingPress("preprod")).toBeUndefined();
  });

  it("notes no press of on where Messages isn't open, and its key never crosses for one", async () => {
    const s = await setup(["preprod"]);
    await s.gates.pressSwitch("mainnet", true);
    expect(s.gates.pendingPress("mainnet")).toBeUndefined();
    expect(await s.gates.mayCross("mainnet")).toBe(false);
    expect(await s.gates.echo("mainnet", true)).toBe(false);
  });
});

describe("mayCross: whether a network's messaging key crosses to its worker", () => {
  it("is the switch on, a press of on waiting, or withdrawals owed, and nothing else", async () => {
    const s = await setup();
    expect(await s.gates.mayCross("preprod")).toBe(false);
    await s.gates.turn("preprod", ALICE, R1, true);
    expect(await s.gates.mayCross("preprod")).toBe(false);
    await s.gates.pressSwitch("preprod", true);
    expect(await s.gates.mayCross("preprod")).toBe(true);
    expect(await s.gates.mayCross("mainnet")).toBe(false);
    s.gates.forgetPress();
    expect(await s.gates.mayCross("preprod")).toBe(false);
    await s.preferences.set({ messaging: { preprod: true } as never });
    expect(await s.gates.mayCross("preprod")).toBe(true);
    await s.preferences.set({ messaging: { preprod: false } as never });
    await s.gates.markOwed("preprod");
    expect(await s.gates.mayCross("preprod")).toBe(true);
    await s.gates.clearOwed("preprod");
    expect(await s.gates.mayCross("preprod")).toBe(false);
  });
});

describe("migrate: once, from what 1.10.x's Messages kept", () => {
  /** 1.10.x's preprod inbox, with a choice on and one off, and its withdrawals' mark. */
  async function legacy(s: Awaited<ReturnType<typeof setup>>) {
    await s.store.set("messaging.preprod", {
      v: 2,
      handles: {},
      conversations: {},
      requestsUnread: {},
      requestsShown: {},
      answerAt: [
        { name: ALICE, register: R1, on: true },
        { name: BOB, register: R2, on: false },
        { name: "not hex", register: R1, on: true },
        { name: BOB, register: { generator: "zz" }, on: true },
      ],
    });
    await s.local.set(`${PRIVATE_PREFIX}messagingWithdraw.preprod`, { id: "00ff", off: true });
  }

  it("adopts the turned-on pairs and the owed mark, once, and never what's written after", async () => {
    const s = await setup();
    await legacy(s);
    await s.gates.migrate();
    expect(await s.gates.turnedOn("preprod")).toEqual([{ name: ALICE, register: R1 }]);
    expect(await s.gates.owed("preprod")).toBe(true);
    expect(await s.gates.turnedOn("mainnet")).toEqual([]);
    expect(await s.gates.owed("mainnet")).toBe(false);
    expect(s.local.data.has(MIGRATED_KEY)).toBe(true);
    // What a worker could write after: a pair turned on, a mark, in Messages' own records. Never read again.
    await s.gates.clearOwed("preprod");
    await s.gates.clearTurnedOn("preprod");
    await s.store.set("messaging.preprod", { v: 2, answerAt: [{ name: BOB, register: R2, on: true }] });
    await s.store.set("messaging.mainnet", { v: 2, answerAt: [{ name: BOB, register: R2, on: true }] });
    await s.local.set(`${PRIVATE_PREFIX}messagingWithdraw.mainnet`, { id: "01" });
    await s.gates.migrate();
    expect(await s.gates.turnedOn("preprod")).toEqual([]);
    expect(await s.gates.turnedOn("mainnet")).toEqual([]);
    expect(await s.gates.owed("preprod")).toBe(false);
    expect(await s.gates.owed("mainnet")).toBe(false);
  });

  it("adopts nothing of an inbox that won't open, its mark all the same, and writes the marker", async () => {
    const s = await setup();
    await s.local.set(PRIVATE_PREFIX + "messaging.preprod", { v: 1, nonce: "AAAA", data: "AAAA" });
    await s.local.set(`${PRIVATE_PREFIX}messagingWithdraw.preprod`, { id: "00ff" });
    await s.gates.migrate();
    expect(await s.gates.turnedOn("preprod")).toEqual([]);
    expect(await s.gates.owed("preprod")).toBe(true);
    expect(s.local.data.has(MIGRATED_KEY)).toBe(true);
  });

  it("writes the marker while locked too, adopting what it can read without a key", async () => {
    const s = await setup();
    await legacy(s);
    await s.wallet.lock();
    await s.gates.migrate();
    expect(s.local.data.has(MIGRATED_KEY)).toBe(true);
    expect(await s.gates.owed("preprod")).toBe(true);
    await s.wallet.unlock(PASSWORD);
    expect(await s.gates.turnedOn("preprod")).toEqual([]);
  });

  it("throws where its marker can't be written, so no document starts", async () => {
    const s = await setup();
    await legacy(s);
    const set = s.local.set.bind(s.local);
    s.local.set = async (key, value) => {
      if (key === MIGRATED_KEY) throw new Error("quota");
      return set(key, value);
    };
    await expect(s.gates.migrate()).rejects.toThrow("quota");
  });

  it("keeps a turn-on pressed before it ran beside what it adopts", async () => {
    const s = await setup();
    await legacy(s);
    await s.gates.turn("preprod", BOB, R1, true);
    await s.gates.migrate();
    expect(await s.gates.turnedOn("preprod")).toEqual([
      { name: BOB, register: R1 },
      { name: ALICE, register: R1 },
    ]);
    expect(owedKey("preprod")).toBe(`${PRIVATE_PREFIX}gateOwed.preprod`);
  });
});
