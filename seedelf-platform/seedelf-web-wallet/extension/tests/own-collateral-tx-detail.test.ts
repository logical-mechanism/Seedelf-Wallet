// Transaction details under a private review: the collateral section's ⓘ says whose collateral it is. giveme.my's lent
// one is free and ties nothing; where the build put up the public account's set-aside 5 ₳ instead (Settings, chunk 58),
// its return is the account's ("yours"), and the ⓘ said all the same that a private payment borrows giveme.my's (the
// 1.11.0 gate). It says the account's then, as the review's own note does. The real worker and WebAssembly, the fake
// Koios, and the details as the modal renders them.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PathedUtxo } from "../src/background/account";
import { SESSION_ACCOUNT_UTXOS_PREFIX } from "../src/background/coin-control";
import type { KoiosUtxo } from "../src/background/koios";
import { txView } from "../src/background/tx-view";
import { t as tr } from "../src/i18n";
import { TxDetailBody } from "../src/ui/components/TxDetail";
import { NetworkContext } from "../src/ui/network";
import { testBalances, vectors, withdrawPreprod } from "./fakes";

const PASSWORD = "correct horse battery";
const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;
const THEIRS = account(15).preprod.receive_0 as string;
/** The wallet's own receive address, 0/0: where its set-aside 5 ₳ sits. */
const OWN = account(12).preprod.receive_0 as string;
const SET_ASIDE = "5a".repeat(32);

async function unlocked() {
  const t = testBalances();
  await t.wallet.create(account(12).phrase, PASSWORD);
  t.koios.evaluation = withdrawPreprod.amount.evaluation;
  return t;
}
type T = Awaited<ReturnType<typeof unlocked>>;

/** The last reading of the account, as balances.ts keeps it: one 5 ₳ of ADA alone at 0/0, the set-aside collateral. */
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

/** Make public's review, built, and the ⓘ of its Transaction details' collateral section. */
async function collateralHint(t: T): Promise<string> {
  const summary = await t.withdraw.build("preprod", [{ to: THEIRS, lovelace: "5000000", tokens: [] }]);
  const { detail } = await txView({ wasm: t.deps.wasm, wallet: t.wallet, session: t.session }, "preprod", summary.txHash);
  const html = renderToStaticMarkup(
    createElement(NetworkContext.Provider, { value: "preprod" }, createElement(TxDetailBody, { detail, network: "preprod", testId: "tx" })),
  );
  const button = html.match(/<button[^>]*data-testid="tx-collateral-hint"[^>]*>/)?.[0] ?? "";
  return (button.match(/title="([^"]*)"/)?.[1] ?? "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

describe("Transaction details' collateral ⓘ under a private review (chunk 58)", () => {
  it("says giveme.my lends it, where giveme.my's goes up", async () => {
    const t = await unlocked();
    await setAside(t);
    expect(await collateralHint(t)).toBe(tr("tx.privacy.collateralHint"));
  });

  it("says it's the account's own 5 ₳, where Settings has the account's go up", async () => {
    const t = await unlocked();
    await setAside(t);
    await t.deps.preferences.set({ privateCollateral: "account" });
    expect(await collateralHint(t)).toBe(tr("review.privacy.ownCollateralHint"));
  });
});
