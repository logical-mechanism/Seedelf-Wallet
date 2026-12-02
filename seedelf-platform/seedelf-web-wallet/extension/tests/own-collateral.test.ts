// Chunk 58's worker: a private spend puts up giveme.my's collateral by default, or the public account's set-aside 5 ₳
// where Settings has it, and then Send asks giveme.my nothing and signs with the account's key for that collateral
// alone. giveme.my's 451 is neither an outage nor a refusal of the user's money: it says where the choice is, and
// leaves the kept view of the contract as it is. The real WebAssembly, fakes of Koios and giveme.my.
import { describe, expect, it } from "vitest";

import type { PathedUtxo } from "../src/background/account";
import { txInputs } from "../src/background/cbor";
import { CollateralRefusedError, refusedBy, StaleReviewError } from "../src/background/collateral";
import { SESSION_ACCOUNT_UTXOS_PREFIX } from "../src/background/coin-control";
import { SESSION_CONTRACT_PREFIX } from "../src/background/contract-scan";
import type { KoiosUtxo } from "../src/background/koios";
import { NoOwnCollateral, privateCollateral, type Kept } from "../src/background/script-spend";
import { SESSION_SPENT } from "../src/background/spent";
import { SESSION_WITHDRAW } from "../src/background/withdraw";
import { t as tr } from "../src/i18n";
import { Collateral } from "../src/background/collateral";
import { LovejoinService } from "../src/background/lovejoin";
import { DEFAULT_PREFERENCES, mixesCollateral } from "../src/shared/preferences";
import { atSession, CHAINS, POOL, withSession, type Tested } from "./chain-fixtures";
import { txIdOf } from "./fixtures/cbor";
import { madeByMix, testBalances, vectors, withdrawPreprod } from "./fakes";
import { ADA_POOL, ownDatum } from "./v2-pools";

const PASSWORD = "correct horse battery";
const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;
/** Someone else's address. */
const THEIRS = account(15).preprod.receive_0 as string;
/** The wallet's own receive address, 0/0: where its set-aside 5 ₳ sits. */
const OWN = account(12).preprod.receive_0 as string;
const SET_ASIDE = "5a".repeat(32);
/** A site's session's funding. */
const OUT = "01".repeat(32);

async function unlocked() {
  const t = testBalances();
  await t.wallet.create(account(12).phrase, PASSWORD);
  t.koios.evaluation = withdrawPreprod.amount.evaluation;
  return t;
}
type T = Awaited<ReturnType<typeof unlocked>> | Tested;

/**
 * The last reading of the account, as balances.ts keeps it, every field Koios gives: one 5 ₳ of ADA alone at 0/0, the
 * set-aside collateral.
 */
async function setAside(t: T) {
  const keyHash = await t.wallet.withKeys((keys) => keys.cardano.paymentKeyHash(0, 0));
  const utxo = {
    tx_hash: SET_ASIDE,
    tx_index: 0,
    address: OWN,
    value: "5000000",
    stake_address: account(12).preprod.stake as string,
    payment_cred: keyHash,
    epoch_no: 100,
    block_height: 100,
    block_time: 1_700_000_000,
    datum_hash: null,
    inline_datum: null,
    reference_script: null,
    asset_list: [],
    is_spent: false,
  } as KoiosUtxo;
  const rows: PathedUtxo[] = [{ utxo, role: 0, index: 0 }];
  await t.session.set(SESSION_ACCOUNT_UTXOS_PREFIX + "preprod", rows);
}

const hexBytes = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

describe("whose collateral a private spend puts up (chunk 58)", () => {
  it("is giveme.my's by default: nothing of the account in the build or its review", async () => {
    const t = await unlocked();
    await setAside(t);
    expect((await t.deps.preferences.get()).privateCollateral).toBe("giveme");
    expect(await privateCollateral(t.deps, "preprod")).toBeUndefined();
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    expect(summary.collateralAccount).toBeUndefined();
    const kept = (await t.session.get<Kept>(SESSION_WITHDRAW))!;
    expect(kept.own).toBeUndefined();
    expect(kept.origin?.id ?? "").not.toContain("public:0");
  });

  it("is the account's set-aside 5 ₳ when Settings has it, signed at Send with giveme.my asked nothing", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    // The review knows whose collateral goes up; the kept spend, which UTxO and path, for Send.
    expect(summary.collateralAccount).toBe(0);
    const kept = (await t.session.get<Kept>(SESSION_WITHDRAW))!;
    expect(kept.own).toMatchObject({ account: 0, pathed: { role: 0, index: 0, utxo: { tx_hash: SET_ASIDE, tx_index: 0 } } });
    // Its change is tied to the account on chain now, as a Make public to it is: its history says so.
    expect(kept.origin!.id.split("+")).toContain("public:0");

    await t.withdraw.submit("preprod", summary.txHash);
    expect(t.collateral.asked).toHaveLength(0);
    expect(t.koios.submitted).toHaveLength(1);
    const sent = Buffer.from(t.koios.submitted[0]!).toString("hex");
    // The set-aside UTxO is the collateral, never an input: it comes back whole unless a script fails.
    expect(sent).toContain(SET_ASIDE);
    expect(txInputs(hexBytes(sent))).not.toContain(`${SET_ASIDE}#0`);
    // The body as reviewed: signing adds witnesses, nothing else.
    expect(sent.length).toBeGreaterThan(kept.txCbor.length);
  });

  it("is refused in words, with nothing built, when the account has none set aside", async () => {
    const t = await unlocked();
    await t.deps.preferences.set({ privateCollateral: "account" });
    const refused = t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    await expect(refused).rejects.toBeInstanceOf(NoOwnCollateral);
    await expect(t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }])).rejects.toThrow(
      "this account has none set aside yet. Set 5 ₳ aside in Settings, Collateral, or choose giveme.my's there.",
    );
    expect(await t.session.get(SESSION_WITHDRAW)).toBeUndefined();
    expect(t.collateral.asked).toHaveLength(0);
  });

  // 1.11.0's release review: what the device knows of the set-aside UTxO between the review and Send. Spent since, the network
  // would refuse the spend as spending what's spent, and the next read of the contract would be a full one; reclaimed,
  // Settings, Collateral said private payments won't go without it. Either way it's a review to build again, refused
  // before anything is signed or asked.
  it("refuses Send, as a review to build again, when the wallet spent the set-aside since", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    // A transaction of the wallet's spent it since (Reclaim, then a public payment, say).
    await t.wallet.withKeys(() => t.session.set(SESSION_SPENT, { [`${SET_ASIDE}#0`]: t.clock.now }));
    const e = await t.withdraw.submit("preprod", summary.txHash).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(StaleReviewError);
    expect((e as Error).message).toBe(tr("worker.spend.spentSince"));
    expect(t.koios.submitted).toHaveLength(0);
    expect(t.collateral.asked).toHaveLength(0);
  });

  it("refuses Send, as a review to build again, once the set-aside was reclaimed", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    await t.coins.reclaim("preprod");
    const e = await t.withdraw.submit("preprod", summary.txHash).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(StaleReviewError);
    expect((e as Error).message).toBe(tr("worker.spend.noOwnCollateral"));
    expect(t.koios.submitted).toHaveLength(0);
    // Built again, it says the same, before anything is built: Settings, Collateral is where it's set aside again.
    await expect(t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }])).rejects.toBeInstanceOf(NoOwnCollateral);
  });

  it("follows the account Settings, Collateral shows: one set aside on another account isn't this one's", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    // Account 0's choice is that none is set aside (Reclaim): none goes up, whatever the reading holds.
    await t.coins.reclaim("preprod");
    await expect(privateCollateral(t.deps, "preprod")).rejects.toBeInstanceOf(NoOwnCollateral);
  });
});

describe("giveme.my's 451 (chunk 58)", () => {
  it("names the Settings choice, and leaves the kept view of the contract as it is", async () => {
    const t = await unlocked();
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    const fullAt = async () => (await t.session.get<{ fullAt: number }>(SESSION_CONTRACT_PREFIX + "preprod"))!.fullAt;
    const before = await fullAt();
    expect(before).toBeGreaterThan(0);

    t.collateral.answer = { status: 451, body: { detail: "not available in your region" } };
    const e = await t.withdraw.submit("preprod", summary.txHash).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(CollateralRefusedError);
    expect((e as CollateralRefusedError).notHere).toBe(true);
    expect((e as CollateralRefusedError).busy).toBe(false);
    expect(refusedBy(e)).toBe("givemeNotHere");
    expect((e as Error).message).toBe(
      "giveme.my, which lends the collateral, isn't offered where you are. Settings, Collateral can put up your public " +
        "account's 5 ₳ instead, which ties the transaction to that account.",
    );
    // Not a sign the view is behind: the next read isn't made a full one.
    expect(await fullAt()).toBe(before);
    expect(t.koios.submitted).toHaveLength(0);

    // A refusal still is.
    t.collateral.answer = { status: 400, body: { detail: "Transaction Fails Validation" } };
    await expect(t.withdraw.submit("preprod", summary.txHash)).rejects.toThrow("Settings, Collateral can put up");
    expect(await fullAt()).toBe(0);
  });
});

describe("Settings' rules (chunk 58)", () => {
  it("keep giveme.my's by default, and take only a choice there is", async () => {
    const t = await unlocked();
    expect(DEFAULT_PREFERENCES.privateCollateral).toBe("giveme");
    expect((await t.deps.preferences.set({ privateCollateral: "account" })).privateCollateral).toBe("account");
    expect((await t.deps.preferences.set({ privateCollateral: "mine" as never })).privateCollateral).toBe("account");
    expect((await t.deps.preferences.set({ privateCollateral: "giveme" })).privateCollateral).toBe("giveme");
  });

  it("never mix a session's collateral under the account's: it comes back with the rest (decision 2)", () => {
    expect(mixesCollateral({ lovejoinCollateral: true, privateCollateral: "giveme" })).toBe(true);
    expect(mixesCollateral({ lovejoinCollateral: true, privateCollateral: "account" })).toBe(false);
    expect(mixesCollateral({ lovejoinCollateral: false, privateCollateral: "giveme" })).toBe(false);
  });
});

describe("a box's way back under the account's collateral (chunk 58)", CHAINS, () => {
  /** A box of the wallet's in the classic pool, a mix there having moved it 7 hours ago, and Lovejoin reading it. */
  async function boxed(tx: string) {
    const { t } = await withSession("40000000");
    await t.balances.get("preprod");
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    const X = tx.repeat(32);
    madeByMix(t.koios, X);
    t.koios.addedToAccounts.push(...POOL, {
      ...POOL[0]!,
      tx_hash: X,
      tx_index: 0,
      block_time: Math.floor(t.clock.now / 1000) - 7 * 3600,
      inline_datum: { bytes: await ownDatum(t.wallet), value: {} },
    } as KoiosUtxo);
    const lj = new LovejoinService({
      ...t.deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
      store: t.store,
      pools: async () => [ADA_POOL],
      sessionIndices: async () => [0],
    });
    return { t, lj, box: { txHash: X, txIndex: 0 } };
  }

  /** What `txHash` put up and spent, and the history entry it left. */
  async function sentAs(t: Tested, txHash: string) {
    const bytes = t.koios.submitted.find((b) => txIdOf(b) === txHash)!;
    const entries = (await t.store.get<{ entries: Array<{ txHash: string; origin?: { id: string } }> }>("history.preprod"))!.entries;
    return { hex: Buffer.from(bytes).toString("hex"), inputs: txInputs(bytes), entry: entries.find((e) => e.txHash === txHash) };
  }

  it("paying its own way: built and signed by the account's key in one call, giveme.my asked nothing", async () => {
    const { t, lj, box } = await boxed("9a");
    const sent = await lj.withdrawNow("preprod", box);
    expect(t.collateral.asked).toHaveLength(0);
    const { hex, inputs, entry } = await sentAs(t, sent.txHash);
    expect(inputs).toContain(`${box.txHash}#0`);
    expect(hex).toContain(SET_ASIDE);
    expect(inputs).not.toContain(`${SET_ASIDE}#0`);
    // The account is tied to the box's way back on chain: its history says so.
    expect(entry?.origin?.id.split("+")).toContain("public:0");
  });

  it("paid from the private balance: the one-time key and the account's key sign it, giveme.my asked nothing", async () => {
    const { t, lj, box } = await boxed("9b");
    const sent = await lj.withdrawNow("preprod", box, false, "private");
    expect(t.collateral.asked).toHaveLength(0);
    const { hex, inputs, entry } = await sentAs(t, sent.txHash);
    expect(inputs).toContain(`${box.txHash}#0`);
    expect(hex).toContain(SET_ASIDE);
    expect(inputs).not.toContain(`${SET_ASIDE}#0`);
    expect(entry?.origin?.id.split("+")).toContain("public:0");
  });
});

describe("a private session funded under the account's collateral (chunk 58)", () => {
  it("records the account it's tied to, signed with giveme.my asked nothing", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    const review = await t.sessions.siteOutBuild("preprod", "https://example.org", "10000000", []);
    expect(review.collateralAccount).toBe(0);
    await t.sessions.siteOutSubmit("preprod", review.txHash, "https://example.org");
    expect(t.collateral.asked).toHaveLength(0);
    expect(t.koios.submitted).toHaveLength(1);
    const book = (await t.store.get<{ sessions: Array<{ index: number; ties?: number[] }> }>("sessions.preprod"))!;
    expect(book.sessions.find((s) => s.index === review.index)?.ties).toEqual([0]);
    expect(await t.sessions.ties("preprod")).toEqual(new Map([[review.index, [0]]]));
  });

  // 1.11.0's release review: a tie is the account's collateral beside the session on chain. A top-up the network turned away
  // put nothing there, so it leaves none; one that may have gone keeps it.
  async function siteSession(t: Awaited<ReturnType<typeof unlocked>>) {
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: t.clock.now,
          txs: [{ kind: "out", txHash: OUT, at: t.clock.now, confirmed: true }],
          site: { origin: "https://example.org" },
        },
      ],
    });
    // Its 5 ₳ collateral there: the top-up pays the amount alone.
    t.koios.addedToAccounts.push(atSession(OUT, 0, "40000000"), atSession(OUT, 1, "5000000"));
  }

  /** Koios answering every submit with `answer` until the undo. */
  function submits(t: Awaited<ReturnType<typeof unlocked>>, answer: () => Response) {
    const real = t.koios.fetch;
    t.koios.fetch = async (url, init) => (url.endsWith("/submittx") ? answer() : real(url, init));
    return () => {
      t.koios.fetch = real;
    };
  }

  it("records no tie for a top-up under the account's collateral that the network turned away", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    await siteSession(t);
    const review = await t.sessions.topUpBuild("preprod", 0, "2000000", []);
    expect(review.collateralAccount).toBe(0);
    // Refused: the set-aside UTxO was spent since (another wallet on the phrase, say).
    const undo = submits(t, () => new Response("BadInputsUTxO", { status: 400 }));
    await expect(t.sessions.topUpSubmit("preprod", review.txHash)).rejects.toThrow();
    undo();
    expect(await t.sessions.ties("preprod")).toEqual(new Map());
  });

  it("keeps the tie of a top-up under the account's collateral that may have gone", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    await siteSession(t);
    const review = await t.sessions.topUpBuild("preprod", 0, "2000000", []);
    // Koios took it and timed out answering: it may be in.
    const undo = submits(t, () => new Response("upstream request timeout", { status: 504 }));
    await t.sessions.topUpSubmit("preprod", review.txHash).catch(() => undefined);
    undo();
    expect(await t.sessions.ties("preprod")).toEqual(new Map([[0, [0]]]));
  });
});
