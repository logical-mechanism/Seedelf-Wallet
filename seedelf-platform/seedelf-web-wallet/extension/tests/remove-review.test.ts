// Remove's review names each token that goes with the Seedelf's ADA (chunk 51, w1b#2). The deployed policy checks only a
// Seedelf's name, so anyone can mint one beside tokens of theirs under a register of the user's, and the wallet lists it
// as the user's. Removing it moves those tokens with the ADA, to where the user sends it; the review said only the ADA
// and the fee, so the user signed for tokens it never named.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { outpoint } from "../src/background/spent";
import { txView } from "../src/background/tx-view";
import { SESSION_REMOVE } from "../src/background/withdraw";
import { assetFingerprint } from "../src/shared/fingerprint";
import type { RemoveSummary } from "../src/shared/rpc";
import { NetworkContext } from "../src/ui/network";
import { RemoveRows } from "../src/ui/screens/RemoveSeedelf";
import { viewToken } from "../src/ui/tokens";
import { ownedUtxos, testBalances, vectors } from "./fakes";

const hexOf = (s: string) => Buffer.from(s, "ascii").toString("hex");

/** A removal back to the public account, as WebAssembly's buildRemove gives it to the worker. */
const removal = (tokens: RemoveSummary["tokens"]): RemoveSummary => ({
  network: "preprod",
  txHash: "ab".repeat(32),
  name: `5eed0e1f${hexOf("web-wallet")}00${"ab".repeat(17)}`,
  label: "web-wallet",
  to: "account",
  lovelace: "2755846",
  tokens,
  fee: { size: "192473", compute: "34461", scriptReference: "17220", total: "244154" },
});

/** The review's rows as text: each row's label and value, in order. */
const rows = (summary: RemoveSummary) =>
  [...renderToStaticMarkup(createElement(RemoveRows, { summary })).matchAll(/<dt>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map(
    ([, label, value]) => [label, value!.replace(/<[^>]+>/g, "")],
  );

describe("Remove's review (chunk 51, w1b#2)", () => {
  it("names each token that comes back with the ADA, under it", () => {
    const shown = rows(removal([{ policyId: "cd".repeat(28), assetName: hexOf("junk"), quantity: "100" }]));
    const back = shown.findIndex(([label]) => label === "Comes back to your public account");
    expect(back).toBeGreaterThan(-1);
    expect(shown[back]![1]).toBe("2.755846 ₳");
    // Its amount and name, with the mark an unlisted token gets everywhere.
    const [label, token] = shown[back + 1]!;
    expect(label).toBe("");
    expect(token).toMatch(/^100 junkNot on the wallet&#x27;s list, asset1/);
    expect(shown.at(-1)![0]).toBe("Network fee");
  });

  it("shows the ADA alone when nothing else sat with the Seedelf", () => {
    const shown = rows(removal([]));
    expect(shown.map(([label]) => label)).toEqual(["Seedelf", "Seedelf name", "Comes back to your public account", "Network fee"]);
  });
});

// Chunk 51, r2sign#3: a token off the wallet's list showed in raw units. WebAssembly's RemoveResult.tokens is
// {policyId, assetName, quantity}, and the review scales a token by the wallet's list, then its own decimals, then 0. The
// Seedelf's UTxO the removal spends carries Koios's decimals for it, and the UTxOs screen, and Home once it's back,
// scale it by them. Real worker, real WebAssembly, over the fake Koios: a stranger puts a Seedelf under a copy of the
// user's register beside 1,000,000 raw units of a token of theirs, FOO, which Koios reports with 6 decimals.
describe("Remove's review, a token off the wallet's list (chunk 51, r2sign#3)", () => {
  const PASSWORD = "correct horse battery";
  const phrase = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!.phrase;
  /** A token off the wallet's list (2 preprod, 32 mainnet), whose decimals Koios knows from the token registry: 6. */
  const FOO = { policyId: "f0".repeat(28), assetName: hexOf("FOO") };
  const key = (x: { policyId: string; assetName: string }) => `${x.policyId}.${x.assetName}`;
  /** The fixture's own Seedelf UTxO: its register, under the 12-word phrase's key, is on chain for anyone to copy. */
  const template = ownedUtxos[2]!;
  const SEEDELF_POLICY = template.asset_list![0]!.policy_id;
  /** The stranger's Seedelf. */
  const PLANTED = `5eed0e1f${hexOf("stranger")}00${"cd".repeat(19)}`;
  /** The review's rows on preprod, as `rows` above reads them. */
  const rowsOnPreprod = (summary: RemoveSummary) =>
    [
      ...renderToStaticMarkup(createElement(NetworkContext.Provider, { value: "preprod" }, createElement(RemoveRows, { summary }))).matchAll(
        /<dt>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g,
      ),
    ].map(([, label, value]) => [label, value!.replace(/<[^>]+>/g, "")]);

  it.each(["account", "seedelf"] as const)("burns only the name on the chosen card when returning to %s", async (to) => {
    const t = testBalances();
    await t.wallet.create(phrase, PASSWORD);
    const chosen = `5eed0e1f${hexOf("bravo")}00${"ab".repeat(22)}`;
    const row = { ...template, value: "12000000", tx_index: 0 };
    const token = { ...template.asset_list![0]!, asset_name: chosen };
    // This card names PLANTED. A copy of the chosen name sits beside it.
    t.koios.added.push(
      { ...row, tx_hash: "e1".repeat(32), asset_list: [{ ...token, asset_name: PLANTED }, token] },
      { ...row, tx_hash: "e2".repeat(32), asset_list: [token] },
    );
    t.koios.mintCounts.set(`${SEEDELF_POLICY}.${chosen}`, 2);
    const reading = await t.balances.get("preprod");
    const card = reading.seedelf.seedelfs.find((s) => s.assetName === chosen)!;
    const summary = await t.withdraw.buildRemove("preprod", card.assetName, to);
    const { detail } = await txView(t.deps, "preprod", summary.txHash);
    expect(detail.mint).toMatchObject([{ policyId: SEEDELF_POLICY, assetName: chosen, quantity: "-1" }]);
    expect(summary).toMatchObject({ name: chosen, label: "bravo" });
  });

  it("spends the chosen deposit when two cards have the same name, and refuses a stale card", async () => {
    const t = testBalances();
    await t.wallet.create(phrase, PASSWORD);
    const row = { ...template, tx_hash: "ee".repeat(32), value: "9000000" };
    const name = row.asset_list![0]!.asset_name;
    t.koios.added.push(row);
    t.koios.mintCounts.set(`${SEEDELF_POLICY}.${name}`, 2);
    const reading = await t.balances.get("preprod");
    const sameName = reading.seedelf.seedelfs.filter((s) => s.assetName === name);
    expect(sameName).toHaveLength(2);
    const chosen = sameName.find((s) => s.lovelace === row.value)!;
    expect(chosen.outpoint).toBe(outpoint(row));
    const summary = await t.withdraw.buildRemove("preprod", name, "account", chosen.outpoint);
    const { detail } = await txView(t.deps, "preprod", summary.txHash);
    expect(detail.inputs).toEqual([{ txHash: row.tx_hash, index: String(row.tx_index) }]);
    expect(BigInt(summary.lovelace) + BigInt(summary.fee.total)).toBe(BigInt(row.value));
    await t.session.remove(SESSION_REMOVE);
    await expect(t.withdraw.buildRemove("preprod", name, "account", "ff".repeat(32) + "#0")).rejects.toThrow();
    await expect(t.withdraw.buildRemove("preprod", name, "account")).rejects.toThrow();
    expect(await t.session.get(SESSION_REMOVE)).toBeUndefined();
  });

  it("separates the other Seedelfs' outputs only on a private return, keeping an ordinary token with the spendable ADA", async () => {
    const t = testBalances();
    await t.wallet.create(phrase, PASSWORD);
    const others = ["91", "92"].map((b) => `5eed0e1f${b.repeat(28)}`);
    t.koios.added.push({
      ...template,
      tx_hash: "e2".repeat(32),
      tx_index: 0,
      value: "12000000",
      asset_list: [
        ...[PLANTED, ...others].map((asset_name) => ({ ...template.asset_list![0]!, asset_name })),
        { policy_id: FOO.policyId, asset_name: FOO.assetName, quantity: "1000000", decimals: 6, fingerprint: assetFingerprint(FOO) },
      ],
    });

    const privateSide = await t.withdraw.buildRemove("preprod", PLANTED, "seedelf");
    const built = (await t.session.get<{ txCbor: string }>(SESSION_REMOVE))!;
    const outputs = JSON.parse(t.deps.wasm.ogmiosUtxos(built.txCbor)) as Array<{
      value: { ada: { lovelace: number } } & Record<string, unknown>;
    }>;
    const locked = outputs.filter((o) => o.value[SEEDELF_POLICY]);
    expect(locked).toHaveLength(2);
    expect(privateSide.stillLocked?.lovelace).toBe(String(locked.reduce((n, o) => n + o.value.ada.lovelace, 0)));
    expect(privateSide.stillLocked?.tokens.map((a) => a.assetName)).toEqual(others);
    expect(privateSide.lovelace).toBe(String(outputs.find((o) => o.value[FOO.policyId])!.value.ada.lovelace));
    expect(privateSide.tokens.map((a) => [a.assetName, a.decimals])).toEqual([[FOO.assetName, 6]]);
    const shown = rowsOnPreprod(privateSide);
    const line = shown.findIndex(([label]) => label === "Still locked with other Seedelfs");
    expect(line).toBeGreaterThan(0);
    expect(shown[line - 1]![1]).toMatch(/^1 FOO/);

    const publicSide = await t.withdraw.buildRemove("preprod", PLANTED, "account");
    expect(publicSide.stillLocked).toBeUndefined();
    expect(BigInt(publicSide.lovelace) + BigInt(publicSide.fee.total)).toBe(12_000_000n);
    expect(publicSide.tokens.map((a) => a.assetName).sort()).toEqual([...others, FOO.assetName].sort());
  });

  it("shows it in the units the Seedelf's UTxO gives it, as the UTxOs screen does", async () => {
    const t = testBalances();
    await t.wallet.create(phrase, PASSWORD);
    t.koios.added.push({
      ...template,
      tx_hash: "e1".repeat(32),
      tx_index: 0,
      value: "3000000",
      asset_list: [
        { policy_id: SEEDELF_POLICY, asset_name: PLANTED, quantity: "1", decimals: 0, fingerprint: "" },
        { policy_id: FOO.policyId, asset_name: FOO.assetName, quantity: "1000000", decimals: 6, fingerprint: assetFingerprint(FOO) },
      ],
    });

    // The reading: the planted Seedelf is listed as the user's, its card carrying FOO with Koios's 6 decimals.
    const reading = await t.balances.get("preprod");
    const card = reading.seedelf.seedelfs.find((s) => s.assetName === PLANTED)!;
    expect(card.tokens?.map((x) => [key(x), x.quantity, x.decimals])).toEqual([[key(FOO), "1000000", 6]]);
    // The UTxOs screen's private list shows that UTxO's FOO as 1 (Utxos.tsx UtxoTokens, viewToken).
    const lists = await t.coins.lists("preprod");
    const held = lists.seedelf.find((u) => u.seedelf?.name === PLANTED)!.tokens.find((x) => key(x) === key(FOO))!;
    expect(viewToken("preprod", held).amount).toBe("1");

    // Remove it, its ADA and FOO back to the public account: the summary names FOO, with the UTxO's decimals ...
    const summary = await t.withdraw.buildRemove("preprod", PLANTED, "account");
    expect(summary.tokens.map((x) => [key(x), x.quantity, x.decimals])).toEqual([[key(FOO), "1000000", 6]]);
    // ... and the review shows the same 1 FOO coming back, not its 1,000,000 raw units.
    const shown = rowsOnPreprod(summary);
    const back = shown.findIndex(([label]) => label === "Comes back to your public account");
    expect(back).toBeGreaterThan(-1);
    const [label, token] = shown[back + 1]!;
    expect(label).toBe("");
    expect(token).toMatch(/^1 FOONot on the wallet&#x27;s list, asset1/);
  });
});
