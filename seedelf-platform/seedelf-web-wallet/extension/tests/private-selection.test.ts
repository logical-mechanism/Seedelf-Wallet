// Real worker services and WebAssembly, controlled preprod receipts. The
// optional LIVE_KOIOS run reads only the current protocol parameters.
import { beforeAll, expect, it } from "vitest";

import { txInputs } from "../src/background/cbor";
import { Koios } from "../src/background/koios";
import { SESSION_MINT } from "../src/background/mint";
import { SESSION_TRANSFER } from "../src/background/transfer";
import { SESSION_WITHDRAW } from "../src/background/withdraw";
import { NETWORKS } from "../src/networks";
import { madePrivate } from "../src/shared/histories";
import { ownedUtxos, testBalances, transferPreprod, vectors } from "./fakes";
import { txIdOf } from "./fixtures/cbor";

let params: Record<string, unknown> | undefined;
beforeAll(async () => {
  if (process.env.LIVE_KOIOS) params = await new Koios(NETWORKS.preprod.koios).epochParams();
}, 30_000);

const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;

it("Make public to account 0 keeps a working payment from that account's own history", async () => {
  const t = testBalances({ owned: false });
  await t.wallet.create(account(12).phrase, "correct horse battery");
  // Account 0 has 4 + 10 ADA. Replacing its 4 with account 1's 6
  // would connect the two accounts through the destination.
  const a = { ...ownedUtxos[0]!, block_height: 9_000_001, value: "4000000", asset_list: [] };
  const b = { ...ownedUtxos[1]!, block_height: 9_000_002, value: "6000000", asset_list: [] };
  for (const [index, row] of [a, b].entries()) {
    await t.activity.sent(
      "preprod",
      { kind: "move-in", network: "preprod", txHash: row.tx_hash, submittedAt: t.clock.now, confirmations: null },
      { origin: madePrivate(index), lovelace: index === 0 ? "14000000" : row.value },
    );
  }
  t.koios.added.push(a, { ...a, tx_index: 1, value: "10000000" }, b);
  if (params) t.koios.params = params;
  const summary = await t.withdraw.build("preprod", [{ to: account(12).preprod.receive_0, lovelace: "2000000", tokens: [] }]);
  const built = (await t.session.get<{ txCbor: string; origin: { id: string } }>(SESSION_WITHDRAW))!;
  expect(summary.payments[0]!.ownAccount).toBe(0);
  expect(built.origin.id).toBe("public:0");
  expect(summary.histories).toEqual([madePrivate(0)]);
  expect(txInputs(Uint8Array.from(Buffer.from(built.txCbor, "hex")))).toEqual([`${a.tx_hash}#${a.tx_index}`]);
});

it.each([SESSION_MINT, SESSION_TRANSFER, SESSION_WITHDRAW])(
  "%s leaves the larger receipt intact and keeps the selected history with the reviewed bytes",
  async (session) => {
    const t = testBalances({ owned: false });
    await t.wallet.create(account(12).phrase, "correct horse battery");
    // Observe an empty wallet first so later receipts have known histories.
    // A has 4 + 10 ADA from one transaction. B has a separate 6 ADA.
    await t.balances.get("preprod");
    const a = { ...ownedUtxos[0]!, block_height: 9_000_001, value: "4000000" };
    const b = { ...ownedUtxos[1]!, block_height: 9_000_002, value: "6000000", asset_list: [] };
    t.koios.added.push(a, { ...a, tx_index: 1, value: "10000000" }, b);
    t.clock.now += 60_000;
    const balance = await t.balances.get("preprod", true);
    expect(balance.seedelf.lovelace).toBe("20000000");
    if (params) t.koios.params = params;
    const start = t.koios.calls.length;
    const lovelace = "2000000";
    const summary = session === SESSION_MINT
      ? await t.mint.build("preprod", "", "seedelf")
      : session === SESSION_TRANSFER
        ? await t.transfer.build("preprod", [{ to: transferPreprod.to, lovelace, tokens: [] }])
        : await t.withdraw.build("preprod", [{ to: account(15).preprod.receive_0, lovelace, tokens: [] }]);

    expect(summary.inputs).toBe(1);
    expect(summary.histories).toEqual([{ id: `received:${b.tx_hash}`, origin: "received" }]);
    if ("tokenName" in summary) expect(summary.tokenName).toBe(`5eed0e1f00${b.tx_hash}`.slice(0, 64));
    const paid = "payments" in summary ? summary.payments[0]!.lovelace : summary.lovelace;
    expect(BigInt(summary.changeLovelace) + BigInt(summary.fee.total) + BigInt(paid)).toBe(6_000_000n);

    const built = (await t.session.get<{ txCbor: string; origin: { id: string } }>(session))!;
    const bytes = Uint8Array.from(Buffer.from(built.txCbor, "hex"));
    expect(txInputs(bytes)).toEqual([`${b.tx_hash}#${b.tx_index}`]);
    expect(txIdOf(bytes)).toBe(summary.txHash);
    expect(built.origin.id).toBe(`change:${summary.txHash}+received:${b.tx_hash}`);
    expect(t.koios.calls.slice(start).map((c) => c.path).sort()).toEqual(["asset_info", "credential_utxos", "epoch_params"]);
    expect(t.collateral.asked).toHaveLength(0);
    expect(t.koios.submitted).toHaveLength(0);
  },
);
