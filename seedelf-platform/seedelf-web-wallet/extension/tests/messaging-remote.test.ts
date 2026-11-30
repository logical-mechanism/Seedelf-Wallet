// Messages' own worker's side of the channel (chunk 56's 56c; joint-security.md §4.4): the requests it makes, how
// their answers and errors come back, and MessagingService's dependencies on them. Each holds a rule of the design:
// one worker, one network; nothing of the Seedelf key in a task's keys; a certificate taken only for the register
// Messages expected; records crossing as JSON text; a switch written only as an echo of the user's press.
import { describe, expect, test } from "vitest";

import type { FromWorker } from "../src/background/messaging-channel";
import { MessagingFull, StorageFailed } from "../src/background/messaging";
import { Channel, fromCrossed, remoteDeps, toCrossed } from "../src/background/messaging-remote";
import { UnreadableRecordError } from "../src/background/private-store";
import { NotAdmitted, WalletLocked } from "../src/background/wallet";

const TOKEN = "cd".repeat(32);
const G = "aa".repeat(48);
const U = "bb".repeat(48);
const NAME = "5eed0e1f" + "4d".repeat(28);

/** A channel whose requests are kept, and answered by `answer` (a value, or a thrown error that crosses). */
function harness(answer: (op: string, args: unknown) => unknown = () => undefined) {
  const sent: Array<Extract<FromWorker, { kind: "request" }>> = [];
  const channel: Channel = new Channel(
    (message) => {
      if (message.kind !== "request") return;
      sent.push(message);
      queueMicrotask(() => {
        try {
          channel.answered(message.token, message.id, true, answer(message.op, message.args), undefined);
        } catch (e) {
          channel.answered(message.token, message.id, false, undefined, toCrossed(e));
        }
      });
    },
    TOKEN,
    "preprod",
  );
  const key = { network: "preprod" } as never;
  const deps = remoteDeps(
    channel,
    { wasm: {} as never, network: "preprod", unlockedAt: 1234, key: () => key, networks: ["mainnet", "preprod"], relayOrigin: "https://relay.example" },
    () => undefined,
  );
  return { sent, channel, deps, key };
}

describe("the channel's requests", () => {
  test("each goes out with the life's token, its network and a number of its own, and its answer comes back by that number", async () => {
    const { sent, deps } = harness((op) => (op === "bytesInUse" ? 42 : 7));
    expect(await deps.bytesInUse!()).toBe(42);
    expect(await deps.bytesOf!("k")).toBe(7);
    expect(sent.map((m) => [m.token, m.network, m.id, m.op])).toEqual([
      [TOKEN, "preprod", 0, "bytesInUse"],
      [TOKEN, "preprod", 1, "bytesOf"],
    ]);
  });

  test("an answer of another life, or to no request, is dropped; the life's end refuses what's waiting and what comes after", async () => {
    const channel = new Channel(() => undefined, TOKEN, "preprod");
    const waiting = channel.request("ticks", {});
    channel.answered("ef".repeat(32), 0, true, [], undefined);
    channel.answered(TOKEN, 99, true, [], undefined);
    channel.close();
    await expect(waiting).rejects.toBeInstanceOf(WalletLocked);
    await expect(channel.request("ticks", {})).rejects.toBeInstanceOf(WalletLocked);
  });

  test("an error comes back as its class where Messages tells it apart", () => {
    const record = fromCrossed({ name: "UnreadableRecordError", message: "x", record: "messaging.preprod" });
    expect(record).toBeInstanceOf(UnreadableRecordError);
    expect((record as UnreadableRecordError).record).toBe("messaging.preprod");
    expect(fromCrossed({ name: "WalletLocked", message: "locked" })).toBeInstanceOf(WalletLocked);
    expect(fromCrossed({ name: "NotAdmitted", message: "" })).toBeInstanceOf(NotAdmitted);
    expect(fromCrossed({ name: "MessagingFull", message: "" })).toBeInstanceOf(MessagingFull);
    expect(fromCrossed({ name: "StorageFailed", message: "quota" })).toBeInstanceOf(StorageFailed);
    expect(fromCrossed({ name: "Refused", message: "no" }).constructor).toBe(Error);
  });
});

describe("MessagingService's dependencies in the worker", () => {
  test("one worker, one network: a call for the other is refused, and nothing is asked for it", async () => {
    const { sent, deps } = harness();
    expect(() => deps.relay("mainnet")).toThrow();
    await expect(deps.ownSeedelfs("mainnet", false)).rejects.toThrow();
    await expect(deps.seedelfRegister("mainnet", NAME)).rejects.toThrow();
    await expect(deps.revealedRegisters("mainnet")).rejects.toThrow();
    await expect(deps.certify!("mainnet", { name: NAME, register: { generator: G, publicValue: U } })).rejects.toThrow();
    await expect(deps.minted!.at("mainnet")).rejects.toThrow();
    await expect(deps.minted!.remember("mainnet", NAME, { generator: G, publicValue: U })).rejects.toThrow();
    expect(deps.preferences.messagingOpen("mainnet")).toBe(false);
    expect(sent).toEqual([]);
  });

  test("a certificate is taken only where the spending side certified the register Messages expected", async () => {
    const answers: unknown[] = [
      { certificate: "c1", register: { generator: G, publicValue: U } },
      { certificate: "c2", register: { generator: G, publicValue: G } },
      { refused: "not_on" },
    ];
    const { sent, deps } = harness(() => answers.shift());
    const pair = { name: NAME, register: { generator: G, publicValue: U } };
    expect(await deps.certify!("preprod", pair)).toBe("c1");
    expect(await deps.certify!("preprod", pair)).toBeUndefined();
    expect(await deps.certify!("preprod", pair)).toBeUndefined();
    // Asked by name alone: never a register.
    expect(sent.map((m) => m.args)).toEqual([{ name: NAME }, { name: NAME }, { name: NAME }]);
  });

  test("a record crosses as JSON text both ways, and a write's nonce is what lastSealed says", async () => {
    const { sent, deps } = harness((op) => (op === "recordGet" ? '{"a":1}' : op === "recordSet" ? { nonce: "n1" } : undefined));
    expect(await deps.store.get("messaging.preprod")).toEqual({ a: 1 });
    await deps.store.set("messaging.preprod", { b: [2] });
    expect(sent[1]!.args).toEqual({ name: "messaging.preprod", json: '{"b":[2]}' });
    expect(deps.store.lastSealed("messaging.preprod")).toBe("n1");
  });

  test("a write of the switch is its echo alone: its own network's, a boolean, never another field", async () => {
    const { sent, deps } = harness();
    await deps.preferences.set({ messaging: { preprod: true } } as never);
    expect(sent.map((m) => [m.op, m.args])).toEqual([["switchEcho", { on: true }]]);
    await expect(deps.preferences.set({ messaging: { mainnet: true } } as never)).rejects.toThrow();
    await expect(deps.preferences.set({ lockAfterMs: 1 } as never)).rejects.toThrow();
    expect(sent).toHaveLength(1);
  });

  test("a task's keys are this network's messaging key and the life's pin: no Seedelf key, no other network's", async () => {
    const { deps, key } = harness();
    const seen = await deps.wallet.withKeys((keys) => ({
      messaging: keys.messaging,
      seedelf: (keys as { seedelf?: unknown }).seedelf,
      cardano: (keys as { cardano?: unknown }).cardano,
      pin: keys.oneTime.keyHash(0),
    }));
    expect(seen).toEqual({ messaging: { preprod: key }, seedelf: undefined, cardano: undefined, pin: TOKEN });
    expect(await deps.wallet.unlockedAt()).toBe(1234);
    expect((deps.wallet as unknown as { opened: number }).opened).toBe(1);
  });

  test("a call its caller's check turns away asks nothing, and the life's end refuses as a lock", async () => {
    const { sent, deps, channel } = harness();
    await expect(deps.store.get("messaging.preprod", () => false)).rejects.toBeInstanceOf(NotAdmitted);
    await expect(deps.wallet.withKeys(() => 1, () => false)).rejects.toBeInstanceOf(NotAdmitted);
    expect(sent).toEqual([]);
    channel.close();
    await expect(deps.wallet.state()).rejects.toBeInstanceOf(WalletLocked);
    await expect(deps.store.get("messaging.preprod")).rejects.toBeInstanceOf(WalletLocked);
  });

  test("the worker keeps no keep-alive: Messages' own context needs none", () => {
    const { deps } = harness();
    expect(deps.keepAlive).toBeUndefined();
  });
});
