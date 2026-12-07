// Show my Seedelf with Messages off (the AI pass before mainnet). A Seedelf's choice outlasts the switch off (only the
// next turn-on clears it), and the list's copy holds its certificate until its withdrawal goes, so an answered
// conversation went on offering it while its own switch read off; and the press read the contract, on a network whose
// Messages were off, and could make a new certificate with the Seedelf key there. Off, the wallet asks only what the
// turn-off itself asks (privacy.md, *Seedelf Messaging*): the thread offers none, and the press is refused before
// anything is asked, as a first message's is (messaging.ts `thread`, `reveal`).
import { describe, expect, it } from "vitest";

import { ALICE_SEEDELF, pair, talking } from "./messaging-harness";

/** The wallet's own spacing between its own posts: long, so the switch-off's withdrawal is still waiting. */
const SPACED = { certificateSpacing: () => 10 * 60_000 };

/** Alice wrote first and Bob replied, then Alice's Messages go off by the switch alone, her Seedelf's choice kept. */
async function offWithItsChoiceKept() {
  const { relay, alice, bob } = await pair(SPACED);
  const cid = await talking(alice, bob);
  expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
  // As the other network's page turns them off ("Messages are also on for Preprod", Turn off).
  await alice.messaging.switch("preprod", false);
  await alice.messaging.whenIdle();
  expect((await alice.preferences.get()).messaging.preprod).toBe(false);
  return { relay, alice, bob, cid };
}

describe("Show my Seedelf while Messages are off", { timeout: 120_000 }, () => {
  it("is offered for no Seedelf, its withdrawal still waiting", async () => {
    const { alice, cid } = await offWithItsChoiceKept();
    const overview = await alice.messaging.overview("preprod");
    expect(overview.on).toBe(false);
    expect(overview.seedelfs?.some((s) => s.on)).toBe(false);
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toBeUndefined();
  });

  it("is offered for none where the relay is out of reach at the switch off either", async () => {
    const { relay, alice, bob } = await pair();
    const cid = await talking(alice, bob);
    relay.up = false;
    await alice.messaging.switch("preprod", false);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toBeUndefined();
  });

  it("is refused in words at the press, with no server asked anything and nothing sealed", async () => {
    const { relay, alice, cid } = await offWithItsChoiceKept();
    const before = alice.freshReads;
    const waiting = (await alice.messaging.thread("preprod", cid)).messages.length;
    alice.trace.length = 0;
    relay.calls.length = 0;
    await expect(alice.messaging.reveal("preprod", cid, ALICE_SEEDELF)).rejects.toThrow("Turn on one of your Seedelfs to use Messages.");
    await alice.messaging.whenIdle();
    expect(alice.trace.filter((s) => s === "chain own")).toEqual([]);
    expect(alice.freshReads).toBe(before);
    expect(relay.calls).toEqual([]);
    expect((await alice.messaging.thread("preprod", cid)).messages).toHaveLength(waiting);
  });

  it("is offered again, and goes, once the Seedelf is turned on again", async () => {
    const { alice, bob, cid } = await offWithItsChoiceKept();
    await alice.messaging.answerAt("preprod", ALICE_SEEDELF, alice.own[0]!.register, true);
    await alice.messaging.whenIdle();
    expect((await alice.messaging.thread("preprod", cid)).seedelfs).toEqual([ALICE_SEEDELF]);
    await alice.messaging.reveal("preprod", cid, ALICE_SEEDELF);
    await alice.messaging.whenIdle();
    void bob;
  });
});
