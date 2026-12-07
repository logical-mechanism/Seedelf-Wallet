// Payments' reserve against the list record while Messages are off (the AI pass before mainnet). The list's copy is a
// fixed write, never looked at against the storage area's reserve, since its room counts as taken in every look
// (`roomsHeld`). That count left out every network whose switch was off, though the copy is still read on and written
// there while a withdrawals' mark stands (`listNow`): up to its room, some 350 KB a network, came out of the 2 MiB kept
// for a payment's own records. The room is held back for as long as the copy can still grow.
import { describe, expect, it } from "vitest";

import { LIST_ROOM_BYTES, storedBytes } from "../src/background/messaging";
import { ALICE_SEEDELF, checkedRelay, type Directory, party, turnOn } from "./messaging-harness";

const LIST_KEY = "seedelf.private.messagingList.preprod";
const MARK_KEY = "seedelf.private.messagingWithdraw.preprod";

const roomsHeld = (p: { messaging: unknown }) => (p.messaging as { roomsHeld(): Promise<number> }).roomsHeld();

describe("payments' reserve and the list record, the switch off", () => {
  it("counts the list record's room as taken while a withdrawal still waits, and nothing once none does", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    await turnOn(alice);
    // The relay refuses every withdrawal (a 400): the wallet keeps it waiting (X-L6), so the withdrawals' mark stands
    // and the list goes on being read with the switch off.
    relay.checkWithdrawal = () => false;
    await alice.messaging.switch("preprod", false);
    await alice.messaging.whenIdle();
    expect((await alice.preferences.get()).messaging.preprod).toBe(false);
    expect(alice.local.data.has(MARK_KEY)).toBe(true);
    const raw = alice.local.data.get(LIST_KEY) as string | undefined;
    expect(raw).toBeDefined();
    const listBytes = LIST_KEY.length + raw!.length;
    expect(listBytes).toBeLessThan(storedBytes(LIST_ROOM_BYTES));
    // What every growing write of Messages' holds back from the area beside what's stored (W11, O5): the copy's room.
    expect(await roomsHeld(alice)).toBeGreaterThanOrEqual(storedBytes(LIST_ROOM_BYTES) - listBytes);
  });

  it("holds nothing back for a network that's off with no mark standing", async () => {
    const relay = checkedRelay();
    const directory: Directory = new Map();
    const alice = await party(12, relay, directory, ALICE_SEEDELF);
    await turnOn(alice);
    await alice.messaging.switch("preprod", false);
    await alice.messaging.whenIdle();
    // Its withdrawal taken, the pass after it full: the mark is gone, and the copy is read no more.
    for (let i = 0; i < 3 && alice.local.data.has(MARK_KEY); i++) {
      await alice.messaging.syncAll(["preprod", "mainnet"], { alarm: true });
      await alice.messaging.whenIdle();
    }
    expect(alice.local.data.has(MARK_KEY)).toBe(false);
    expect(await roomsHeld(alice)).toBe(0);
  });
});
