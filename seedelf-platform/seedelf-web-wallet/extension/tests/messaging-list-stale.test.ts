// A read of the certificate list from its start drops what it never met again (the AI pass before mainnet). The switch
// off's read, and one for bytes the relay named (`settledEntry`), start with no cursor and keep the copy, so withdrawals
// are found on all of it. A read with no cursor gets no gap's word from the relay, and a removal stays on the list only
// 7 to 8 days (protocol.md §21.7): a certificate withdrawn meanwhile, its removal gone before that read came, stayed on
// the copy for good, and a first message was sealed to a Seedelf that takes none. The list record's `stale` counts the
// certificates such a read hasn't met again yet, and at the list's end they go (messaging.ts `listNow`).
import { describe, expect, it } from "vitest";

import { NoCertificate } from "../src/background/messaging";
import { ALICE_SEEDELF, BOB_SEEDELF, clock, pair, PASSWORD, synced } from "./messaging-harness";

describe("a read of the list from its start, the copy kept", { timeout: 120_000 }, () => {
  it("drops a certificate withdrawn meanwhile whose removal the relay has let go: a writer isn't sent to a Seedelf off the list", async () => {
    const { relay, alice, bob } = await pair();
    // Both listed, each copy holding both certificates (`pair` reads the list again for each).
    expect(relay.certificatesIn("preprod")).toHaveLength(2);

    // Alice turns Messages off with the relay out of reach (offline, say): the read from the list's start can't be made.
    relay.up = false;
    await alice.messaging.switch("preprod", false);
    await alice.messaging.whenIdle();
    // And she doesn't open the wallet again for a while.
    await alice.wallet.lock();
    relay.up = true;

    // Meanwhile Bob turns his Seedelf off: his certificate is withdrawn, a removal entry in its place.
    await bob.messaging.answerAt("preprod", BOB_SEEDELF, bob.own[0]!.register, false);
    await bob.messaging.whenIdle();
    expect(relay.certificatesIn("preprod").length).toBeLessThanOrEqual(1);

    // A week and a day on: the relay has let the removal go and numbered the list again, as its compaction does
    // (protocol.md §21.7: a removal stays 7 to 8 days).
    clock.now += 8 * 24 * 3600_000;
    const list = relay.lists.get("preprod")!;
    list.entries = list.entries.filter((e) => e.kind !== 2);
    relay.renumberList("preprod");

    // Alice unlocks: the run reads the list from its start for the switch off's withdrawals, to its end.
    await alice.wallet.unlock(PASSWORD);
    await alice.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
    await alice.messaging.whenIdle();

    // She turns her Seedelf on again, and writes to Bob, whose Seedelf takes no messages: nothing on the relay names it.
    await alice.messaging.answerAt("preprod", ALICE_SEEDELF, alice.own[0]!.register, true);
    await alice.messaging.whenIdle();
    await synced(alice);
    expect(relay.certificatesIn("preprod").some((c) => c.includes(BOB_SEEDELF))).toBe(false);
    // Without `stale` the start resolved, sealed to Bob's withdrawn certificate.
    await expect(alice.messaging.start("preprod", BOB_SEEDELF, "hello Bob")).rejects.toBeInstanceOf(NoCertificate);
  });
});
