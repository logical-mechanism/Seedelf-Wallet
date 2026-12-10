// The Seedelfs taking messages, for New message's search (`messaging-listed`, MessagingService.listed; the owner's
// 2026-12-09 call): read from the list's copy alone, so no server is asked and nothing says whom the wallet writes to.
import { describe, expect, it } from "vitest";

import type { NetworkName } from "../src/networks";
import { WalletLocked } from "../src/background/wallet";
import { checkedRelay, type Directory, loadTestWasm, party, relist, turnOn } from "./messaging-harness";

/** A whole name: the prefix, the tag's bytes, an output index of 0, then `fill` for the transaction id, to 32 bytes. */
function whole(tag: string, fill: string): string {
  const tagHex = [...tag].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return `5eed0e1f${tagHex}00${fill.repeat(64)}`.slice(0, 64);
}

const ALICE = whole("alice", "a1");
const BOB = whole("bob", "b2");

/** A certificate for `name` at a register of a stranger's key, under a messaging key of the stranger's. */
function strangerCertificate(name: string, network: NetworkName = "preprod"): string {
  const wasm = loadTestWasm();
  const seedelf = wasm.SeedelfKey.random();
  const messaging = wasm.MessagingKey.random(network);
  const base = seedelf.baseRegister();
  const r = wasm.rerandomize(base);
  try {
    const register = { generator: r.generator, publicValue: r.publicValue };
    return (JSON.parse(wasm.messagingCertificate(seedelf, messaging, JSON.stringify({ network, name, register }))) as { certificate: string })
      .certificate;
  } finally {
    r.free();
    base.free();
    messaging.free();
    seedelf.free();
  }
}

async function listing() {
  const relay = checkedRelay();
  const directory: Directory = new Map();
  const alice = await party(12, relay, directory, ALICE);
  const bob = await party(24, relay, directory, BOB);
  await turnOn(alice, bob);
  return { relay, alice, bob };
}

describe("New message's list of Seedelfs taking messages", { timeout: 120_000 }, () => {
  it("is the copy's whole names, each once, the last listed first, none of the wallet's own, and asks no server", async () => {
    const { relay, alice } = await listing();
    const carol = whole("carol", "c3");
    const dave = whole("dave", "d4");
    relay.putCertificate("preprod", strangerCertificate(carol));
    relay.putCertificate("preprod", strangerCertificate(dave));
    // Another certificate for dave's name, at another register: one row.
    relay.putCertificate("preprod", strangerCertificate(dave));
    // A name no Seedelf has (too short): never offered.
    relay.putCertificate("preprod", strangerCertificate("5eed0e1f007c01"));
    await relist(alice);
    relay.calls.length = 0;
    expect(await alice.messaging.listed("preprod")).toEqual({ names: [dave, carol, BOB] });
    expect(relay.calls).toEqual([]);
    // In a later worker, from the stored copy: the same.
    alice.restart();
    expect(await alice.messaging.listed("preprod")).toEqual({ names: [dave, carol, BOB] });
    expect(relay.calls).toEqual([]);
  });

  it("is nothing while Messages are off, or on a network they aren't on", async () => {
    const { relay, bob } = await listing();
    await relist(bob);
    expect((await bob.messaging.listed("preprod")).names).toEqual([ALICE]);
    expect(await bob.messaging.listed("mainnet")).toEqual({ names: [] });
    await bob.messaging.switch("preprod", false);
    await bob.messaging.whenIdle();
    relay.calls.length = 0;
    expect(await bob.messaging.listed("preprod")).toEqual({ names: [] });
    expect(relay.calls).toEqual([]);
  });

  it("is refused while the wallet is locked", async () => {
    const { bob } = await listing();
    await bob.wallet.lock();
    await expect(bob.messaging.listed("preprod")).rejects.toBeInstanceOf(WalletLocked);
  });
});

// 1.11.3's gate, messages#4: a read of the list that changed the copy told no page, so a New message opened before the
// unlock's first read kept searching the copy stored at the unlock before, for as long as it stayed open
// (ui/messaging.ts `useListed` asks again only when the worker says Messages changed).
describe("a read of the list that changes the copy (1.11.3's gate)", { timeout: 120_000 }, () => {
  const readList = (who: { messaging: unknown }) =>
    (who.messaging as { readList(network: NetworkName): Promise<unknown> }).readList("preprod");

  it("tells open pages, so New message's search reads the names again", async () => {
    const { relay, alice } = await listing();
    const erin = whole("erin", "e5");
    relay.putCertificate("preprod", strangerCertificate(erin));
    alice.changed.length = 0;
    await readList(alice);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.listed("preprod")).names[0]).toBe(erin);
    expect(alice.changed).toContain("preprod");
  });

  it("tells no page where the read left the copy as it was", async () => {
    const { alice } = await listing();
    await readList(alice);
    await alice.messaging.whenIdle();
    const names = (await alice.messaging.listed("preprod")).names;
    alice.changed.length = 0;
    await readList(alice);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.listed("preprod")).names).toEqual(names);
    expect(alice.changed).toEqual([]);
  });
});
