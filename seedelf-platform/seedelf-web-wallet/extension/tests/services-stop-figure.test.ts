// docs/if-the-services-stop.md tells a user whose ADA is all private what to send their empty public account so that
// Settings, Collateral can set 5 ₳ aside: exactly 5 ₳ (taken with no transaction), or a figure "that covers it". Set
// collateral pays exactly 5 ₳ to 0/0 (send.ts `buildCollateral`), and the builder refuses change below an output's
// least, so the figure has to cover 5 ₳, the fee and that least: the page first said 5.2 ₳, which is refused (1.11.0's
// release review, its last look, F2). This holds the page's figure to the builder, since a user reads it when the
// services are gone and ADA from outside is hard to come by twice.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { KoiosUtxo } from "../src/background/koios";
import { testBalances, vectors } from "./fakes";

const PASSWORD = "correct horse battery";
const fifteen = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 15)!;

/** The figure the page gives, in lovelace: "(5.2 ₳ covers it)". */
function docFigure(): bigint {
  const doc = readFileSync(new URL("../../docs/if-the-services-stop.md", import.meta.url), "utf8");
  const found = doc.match(/\(([\d.]+) ₳ covers it\)/);
  if (!found) throw new Error("if-the-services-stop.md names no figure for Set collateral");
  const [whole, frac = ""] = found[1]!.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt(frac.padEnd(6, "0").slice(0, 6));
}

describe("if-the-services-stop.md's figure for Set collateral", () => {
  it("is one Set collateral builds from, sent to an empty public account in one payment", async () => {
    const t = testBalances();
    await t.wallet.create(fifteen.phrase, PASSWORD);
    const keyHash = await t.wallet.withKeys((keys) => keys.cardano.paymentKeyHash(0, 0));
    // What an exchange's withdrawal of that figure leaves: one UTxO of ADA alone at the account's receive address.
    t.koios.addedToAccounts.push({
      tx_hash: "c3".repeat(32),
      tx_index: 0,
      address: fifteen.preprod.receive_0 as string,
      value: docFigure().toString(),
      stake_address: fifteen.preprod.stake as string,
      payment_cred: keyHash,
      epoch_no: 100,
      block_height: 100,
      block_time: 1_700_000_000,
      datum_hash: null,
      inline_datum: null,
      reference_script: null,
      asset_list: [],
      is_spent: false,
    } as KoiosUtxo);
    // Not exactly 5 ₳, so it's no candidate: Set collateral is a payment.
    expect(docFigure()).not.toBe(5_000_000n);
    const summary = await t.send.buildCollateral("preprod");
    expect(summary.payments).toMatchObject([{ lovelace: "5000000", own: true }]);
  });
});
