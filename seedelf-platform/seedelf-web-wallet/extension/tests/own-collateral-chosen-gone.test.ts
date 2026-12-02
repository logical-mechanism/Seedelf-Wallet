// Send under the account's collateral when the 5 ₳ the user chose is gone and the wallet put up another (1.11.0's
// release review, its last look, F1). A build picks the collateral by `coins.account(…, own)`, which falls back to the
// oldest 5 ₳ that fits when the chosen one isn't in the reading; Send's check once compared with the raw choice, so
// every private Send was refused as a stale review, and every new review built the same transaction again.
import { describe, expect, it } from "vitest";

import type { PathedUtxo } from "../src/background/account";
import { SESSION_ACCOUNT_UTXOS_PREFIX } from "../src/background/coin-control";
import type { KoiosUtxo } from "../src/background/koios";
import type { Kept } from "../src/background/script-spend";
import { SESSION_WITHDRAW } from "../src/background/withdraw";
import { testBalances, vectors, withdrawPreprod } from "./fakes";

const PASSWORD = "correct horse battery";
const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;
const THEIRS = account(15).preprod.receive_0 as string;
const OWN = account(12).preprod.receive_0 as string;
/** The 5 ₳ the user chose (Settings, Collateral, "use"), later spent by another wallet on the same phrase. */
const CHOSEN = "6b".repeat(32);
/** Another 5 ₳ of ADA alone at 0/0, which the wallet's own builds then put up by themselves. */
const OTHER = "5a".repeat(32);

async function unlocked() {
  const t = testBalances();
  await t.wallet.create(account(12).phrase, PASSWORD);
  // As own-collateral.test.ts: the recorded evaluation of a Make public.
  t.koios.evaluation = withdrawPreprod.amount.evaluation;
  return t;
}
type T = Awaited<ReturnType<typeof unlocked>>;

async function row(t: T, txHash: string, height: number): Promise<PathedUtxo> {
  const keyHash = await t.wallet.withKeys((keys) => keys.cardano.paymentKeyHash(0, 0));
  const utxo = {
    tx_hash: txHash,
    tx_index: 0,
    address: OWN,
    value: "5000000",
    stake_address: account(12).preprod.stake as string,
    payment_cred: keyHash,
    epoch_no: 100,
    block_height: height,
    block_time: 1_700_000_000 + height,
    datum_hash: null,
    inline_datum: null,
    reference_script: null,
    asset_list: [],
    is_spent: false,
  } as KoiosUtxo;
  return { utxo, role: 0, index: 0 };
}

describe("Send under the account's collateral, the chosen 5 ₳ gone and another put up", () => {
  it("sends the spend its review built, rather than calling every review of it stale", async () => {
    const t = await unlocked();
    const chosen = await row(t, CHOSEN, 50);
    const other = await row(t, OTHER, 100);
    await t.session.set(SESSION_ACCOUNT_UTXOS_PREFIX + "preprod", [chosen, other]);
    // The user picks CHOSEN on Settings, Collateral.
    await t.coins.use("preprod", `${CHOSEN}#0`);
    // Another wallet on the phrase spends it: the next reading has OTHER alone.
    await t.session.set(SESSION_ACCOUNT_UTXOS_PREFIX + "preprod", [other]);
    // Settings, Collateral shows a collateral set (the wallet's pick, OTHER), so nothing tells the user to choose again.
    expect(await t.coins.collateral("preprod")).toMatchObject({ state: "set", by: "wallet" });

    await t.deps.preferences.set({ privateCollateral: "account" });
    const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
    const kept = (await t.session.get<Kept>(SESSION_WITHDRAW))!;
    // The build put up OTHER, by the wallet's own rule.
    expect(kept.own?.pathed.utxo.tx_hash).toBe(OTHER);

    // On this commit: StaleReviewError ("review it again"), and a new review builds this same transaction again.
    await t.withdraw.submit("preprod", summary.txHash);
    expect(t.koios.submitted).toHaveLength(1);
    expect(t.collateral.asked).toHaveLength(0);
  });
});
