// A session's collateral's mix cut short (a lock, giveme.my refusing it, a box it drew gone) is built again, with fresh
// boxes, under giveme.my's collateral (tailOf, tailChain, tailWitness). Where private spends put up the public account's
// collateral instead, no new collateral's mix is built (chunk 58's decision 2): the cut one is over at once, giveme.my
// isn't asked, the session's page doesn't hold its return for it, and Bring every box back now doesn't leave its box to
// a mix that won't come (1.11.0's release review). A mix already in a chain being sent keeps going as it was. The real
// WebAssembly, and fakes of Koios and giveme.my.
import { describe, expect, it } from "vitest";

import { Collateral } from "../src/background/collateral";
import { LovejoinService } from "../src/background/lovejoin";
import { t as tr } from "../src/i18n";
import { account, AGREES, PASSWORD } from "./chain-fixtures";
import { busyFor, testBalances } from "./fakes";
import { ADA, ADA_POOL, ADA_ROWS, adaBox, ownDatum } from "./v2-pools";

type T = ReturnType<typeof testBalances>;

async function wallet(): Promise<T> {
  const t = testBalances();
  await t.wallet.create(account(12).phrase, PASSWORD);
  t.koios.evaluation = AGREES;
  return t;
}

function lovejoin(t: T): LovejoinService {
  t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
  return new LovejoinService({
    ...t.deps,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    store: t.store,
    pools: async () => [ADA_POOL],
    random: () => 0.5,
  });
}

const CHAIN = "e9".repeat(32);

/**
 * Session 0's chain, cut after its collateral's deposit went into v2's 5 ₳ pool, its mix not sent: as
 * lovejoin-retire-review-fixes.test.ts records one.
 */
async function cutTail(t: T): Promise<void> {
  const tail = {
    deposit: "e2".repeat(32),
    mix: "e3".repeat(32),
    pool: ADA,
    box: { txHash: "e2".repeat(32), txIndex: 0, pool: ADA },
    leaf: { txHash: "e3".repeat(32), txIndex: 0, pool: ADA },
    tries: 1,
    landed: t.clock.now - 25 * 60_000,
  };
  await t.store.set("lovejoin.preprod", {
    due: [],
    retired: t.clock.now - 1,
    chains: [
      { id: CHAIN, at: t.clock.now - 30 * 60_000, session: 0, progress: "x", total: 2, sent: 1, boxes: 0, mixes: [], leaves: [tail.leaf], ended: t.clock.now - 20 * 60_000, stopped: "cut", tail },
    ],
  });
}

type Sealed = { chains: Array<{ id: string; tail?: { over?: true } }>; bringing?: { waiting?: string; why?: string } };
const sealed = async (t: T) => (await t.store.get<Sealed>("lovejoin.preprod"))!;

describe("a session's collateral's mix cut short, with private spends under the account's collateral", () => {
  it("is built again under giveme.my's, its return held for it, as before", async () => {
    const t = await wallet();
    const lj = lovejoin(t);
    await cutTail(t);
    expect(await lj.tailHeld("preprod", 0)).toMatchObject({ id: CHAIN });
    expect(await lj.tailOf("preprod", 0)).toMatchObject({ id: CHAIN });
  });

  it("isn't built again under the account's: it's over, nothing waits for it, and giveme.my isn't asked", async () => {
    const t = await wallet();
    const lj = lovejoin(t);
    await cutTail(t);
    // The user chooses the account's collateral (Settings, Collateral), as giveme.my's refusals tell them to.
    await t.deps.preferences.set({ privateCollateral: "account" });
    expect(await lj.tailHeld("preprod", 0)).toBeUndefined();
    expect(await lj.tailOf("preprod", 0)).toBeUndefined();
    expect((await sealed(t)).chains.find((c) => c.id === CHAIN)?.tail?.over).toBe(true);
    expect(t.collateral.asked).toEqual([]);
  });

  // Settings → Lovejoin's own switch for a session's collateral, turned off, only stops new mixes. The rule for a cut
  // one once read both switches, so turning that one off with giveme.my's collateral still chosen ended a mix already
  // under way, its box left unmixed (1.11.0's release review, its last look, F3).
  it("is still built again with only Lovejoin's collateral switch off: the account's collateral alone ends it", async () => {
    const t = await wallet();
    const lj = lovejoin(t);
    await cutTail(t);
    await t.deps.preferences.set({ lovejoinCollateral: false });
    expect((await t.deps.preferences.get()).privateCollateral).toBe("giveme");
    expect(await lj.tailHeld("preprod", 0)).toMatchObject({ id: CHAIN });
    expect(await lj.tailOf("preprod", 0)).toMatchObject({ id: CHAIN });
    expect((await sealed(t)).chains.find((c) => c.id === CHAIN)?.tail?.over).toBeUndefined();
  });

  it("isn't left to that mix by Bring every box back now: the run takes its box as any box", async () => {
    const t = await wallet();
    const lj = lovejoin(t);
    await cutTail(t);
    t.koios.addedToAccounts.push(...ADA_ROWS, adaBox("e2", await ownDatum(t.wallet), t.clock.now, 1));
    // Under the account's collateral, with none set aside: the run tries the box, and says why it can't go yet, rather
    // than wait a day for a mix that won't come.
    await t.deps.preferences.set({ privateCollateral: "account" });
    await busyFor(t, 60_000);
    await lj.bringAllBack("preprod");
    expect(await lj.withdrawDue("preprod")).toEqual([]);
    const { bringing } = await sealed(t);
    expect(bringing?.waiting).toBeUndefined();
    expect(bringing?.why).toBe(tr("worker.spend.noOwnCollateral"));
    expect(t.collateral.asked).toEqual([]);
  });
});
