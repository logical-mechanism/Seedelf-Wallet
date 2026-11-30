// A guard for the runner's tidy-up (chunk 54's *Before Messages opens on mainnet*; chunk 56's 56e): the hourly expiry
// and the unlock's sweep call the WebAssembly on the wallet's own records, and a trap there locked the wallet, then
// again at every unlock, since the step never finished. Now what trapped once is noted beside the network, with no key,
// and no tidy-up asks the crate about it again: one lock, not one each unlock.
import { describe, expect, it } from "vitest";

import { EXPIRE_EVERY_MS } from "../src/background/messaging";
import { PRIVATE_PREFIX } from "../src/background/private-store";
import { loadTestWasm } from "./fakes";
import { ALICE_SEEDELF, BOB_SEEDELF, busyFor, checkedRelay, type Directory, party, PASSWORD, synced, talking, texts, turnOn, type Wasm } from "./messaging-harness";

const TIDY = PRIVATE_PREFIX + "messagingTidyTrap.preprod";

describe("a guard for the runner's tidy-up (56e)", { timeout: 120_000 }, () => {
  it("an expiry that traps on a conversation locks the wallet once; later unlocks' expiries step over it, and its thread still opens", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(alice, bob);
    const cid = await talking(alice, bob);
    const wasm = loadTestWasm();
    let traps = 0;
    const trapping: Wasm = {
      ...wasm,
      messagingExpire: (request: string) => {
        if ("conversation" in (JSON.parse(request) as object)) {
          traps++;
          throw new WebAssembly.RuntimeError("unreachable");
        }
        return wasm.messagingExpire(request);
      },
    };
    bob.restart(trapping);
    await busyFor(EXPIRE_EVERY_MS, bob);
    await synced(bob);
    expect(await bob.wallet.state()).toBe("locked");
    expect(traps).toBe(1);
    // Its record noted, by its ID alone, with no key.
    const noted = (await bob.local.get<string[]>(TIDY))!;
    expect(noted).toHaveLength(1);
    expect(bob.local.data.has(PRIVATE_PREFIX + "conversation.preprod." + noted[0])).toBe(true);
    for (let i = 0; i < 3; i++) {
      await bob.wallet.unlock(PASSWORD);
      await busyFor(EXPIRE_EVERY_MS, bob);
      await synced(bob);
      expect(await bob.wallet.state()).toBe("unlocked");
      await bob.wallet.lock();
    }
    expect(traps).toBe(1);
    await bob.wallet.unlock(PASSWORD);
    expect(await texts(bob, cid)).toContain("in:hello Bob");
    // Deleted, the conversation leaves the mark at the next expiry, and the mark goes with the last.
    await bob.messaging.remove("preprod", cid);
    await bob.messaging.whenIdle();
    await busyFor(EXPIRE_EVERY_MS, bob);
    await synced(bob);
    expect(bob.local.data.has(TIDY)).toBe(false);
  });

  it("tombstones whose expiry traps go, as unreadable ones do, once the wallet is unlocked again", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(alice, bob);
    const cid = await talking(alice, bob);
    // Deleted: a tombstone for it in Bob's inbox.
    await bob.messaging.remove("preprod", cid);
    await bob.messaging.whenIdle();
    const wasm = loadTestWasm();
    let traps = 0;
    const trapping: Wasm = {
      ...wasm,
      messagingExpire: (request: string) => {
        if ("tombstones" in (JSON.parse(request) as object)) {
          traps++;
          throw new WebAssembly.RuntimeError("unreachable");
        }
        return wasm.messagingExpire(request);
      },
    };
    bob.restart(trapping);
    await busyFor(EXPIRE_EVERY_MS, bob);
    await synced(bob);
    expect(await bob.wallet.state()).toBe("locked");
    expect(await bob.local.get<string[]>(TIDY)).toEqual(["tombstones"]);
    await bob.wallet.unlock(PASSWORD);
    await busyFor(EXPIRE_EVERY_MS, bob);
    await synced(bob);
    expect(await bob.wallet.state()).toBe("unlocked");
    expect(traps).toBe(1);
    expect(bob.local.data.has(TIDY)).toBe(false);
  });

  it("a sweep that traps looking again at an unreadable conversation locks the wallet once; later sweeps step over it", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    const bob = await party(24, relay, directory, BOB_SEEDELF);
    await turnOn(alice, bob);
    await talking(alice, bob);
    const wasm = loadTestWasm();
    // An expiry the crate refuses (no trap): the conversation is marked unreadable, as W9 has it.
    bob.restart({
      ...wasm,
      messagingExpire: (request: string) => {
        if ("conversation" in (JSON.parse(request) as object)) throw new Error("invalid_state");
        return wasm.messagingExpire(request);
      },
    } as Wasm);
    await busyFor(EXPIRE_EVERY_MS, bob);
    await synced(bob);
    expect((await bob.messaging.overview("preprod")).conversations[0]!.unreadable).toBe(true);
    // Then the crate traps on its record: each unlock's sweep looks whether it reads again.
    let traps = 0;
    bob.restart({
      ...wasm,
      messagingConversationInfo: () => {
        traps++;
        throw new WebAssembly.RuntimeError("unreachable");
      },
    } as Wasm);
    await bob.wallet.lock();
    await bob.wallet.unlock(PASSWORD);
    await synced(bob);
    expect(await bob.wallet.state()).toBe("locked");
    expect(traps).toBe(1);
    expect(await bob.local.get<string[]>(TIDY)).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      await bob.wallet.unlock(PASSWORD);
      await synced(bob);
      expect(await bob.wallet.state()).toBe("unlocked");
      await bob.wallet.lock();
    }
    expect(traps).toBe(1);
  });
});
