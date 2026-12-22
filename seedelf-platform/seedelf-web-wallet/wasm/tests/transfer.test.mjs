// Paying a seedelf through WebAssembly: buildTransfer (measured in the
// wallet) → (giveme.my) → signScriptSpend, on the 12-word phrase's synthetic
// owned UTxOs, a live preprod seedelf, and the fee of the real preprod
// transfer recorded by the extension's tests/fixtures/record-transfer.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { CardanoAccount, Network, SeedelfKey, buildTransfer, buildTransferParts, signScriptSpend, signScriptSpendOwn } from "./wasm.mjs";

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const phrase = json("../../../seedelf-crypto/tests/vectors/cardano_account.json").vectors.find(
  (v) => v.account === 0 && v.phrase.split(" ").length === 12,
).phrase;
const params = json("../../../seedelf-core/tests/fixtures/epoch_params.json")[0];
const recorded = json("../../extension/tests/fixtures/transfer-preprod.json");
const owned = json("../../extension/tests/fixtures/owned-utxos.json").owned_utxos;
const payment = { to: recorded.to, recipient: recorded.recipient, lovelace: recorded.lovelace, tokens: recorded.tokens };
const request = { network: "preprod", params, utxos: owned.slice(0, 2), payments: [payment] };
/** The request, paying one Seedelf with `changes` made. */
const paying = (changes) => ({ ...request, payments: [{ ...payment, ...changes }] });

test("builds a transfer, measured in the wallet, and prepares it for signing", () => {
  const key = SeedelfKey.fromPhrase(phrase, 0);
  const final = JSON.parse(buildTransfer(key, JSON.stringify(request)));
  assert.match(final.seed, /^[0-9a-f]{64}$/);
  assert.deepEqual(final.inputs, recorded.draft.inputs);
  assert.equal(final.payments.length, 1);
  const [paid] = final.payments;
  assert.equal(paid.to, recorded.to);
  assert.equal(paid.toSelf, false);
  assert.equal(paid.lovelace, "5000000");
  assert.deepEqual(paid.tokens, recorded.tokens);
  // The wallet's own evaluator prices it as the chain did: the recorded fee,
  // or a hair less when the new one-time key's hash sorts before giveme.my's
  // among the signers the script searches (the recorded one didn't).
  const short = Number(recorded.final.fee.total) - Number(final.fee.total);
  assert.ok(short >= 0 && short < 1_000, final.fee.total);
  assert.equal(final.changeOutputs, 1);
  assert.equal(final.changeTokens, 1);

  // Signing checks giveme.my's signature first. An answer that isn't one is refused without its words:
  // the worker reads a refusal itself, by its status (collateral.ts; 1.11.0's release review, F5).
  assert.throws(
    () => signScriptSpend(key, JSON.stringify({ txCbor: final.txCbor, seed: final.seed, collateral: recorded.collateral.answer })),
    (e) => /isn't its signature/.test(e.message) && !/Transaction Fails Validation/.test(e.message),
  );
  key.free();
});

test("a fragmented token balance pays one Seedelf in one part and returns every token on the chosen input", () => {
  const key = SeedelfKey.fromPhrase(phrase, 0);
  // Separate 15 ADA receipts, each holding 54 distinct tokens. Only the
  // selected receipt needs change, in three outputs of at most 20 kinds.
  const coins = Array.from({ length: 67 }, (_, i) => ({
    ...owned[0],
    tx_hash: (i + 1).toString(16).padStart(2, "0").repeat(32),
    value: "15000000",
    asset_list: Array.from({ length: 54 }, (_, j) => ({
      ...owned[1].asset_list[0],
      asset_name: [i, j].map((n) => n.toString(16).padStart(4, "0")).join(""),
      decimals: 0,
      quantity: "1",
      fingerprint: "",
    })),
  }));
  const classes = Object.fromEntries(coins.map((u) => [
    `${u.tx_hash}#${u.tx_index}`, { id: `received:${u.tx_hash}`, origin: "received" },
  ]));
  const send = { ...paying({ lovelace: "2000000", tokens: [] }), utxos: coins, classes };
  const { parts } = JSON.parse(buildTransferParts(key, JSON.stringify(send)));
  assert.equal(parts.length, 1);
  const [part] = parts;
  assert.deepEqual(part.inputs, [{ txHash: coins[0].tx_hash, txIndex: 0 }]);
  assert.deepEqual(part.classesMixed, []);
  assert.equal(part.changeTokens, 54);
  assert.equal(part.changeOutputs, 3);
  assert.equal(Number(part.changeLovelace) + Number(part.fee.total) + 2_000_000, 15_000_000);
  key.free();
});

test("flags paying your own seedelf, and explains a bad transfer", () => {
  const key = SeedelfKey.fromPhrase(phrase, 0);
  const mine = owned[2];
  const own = paying({ to: mine.asset_list[0].asset_name, recipient: mine, tokens: [] });
  const final = JSON.parse(buildTransfer(key, JSON.stringify(own)));
  assert.equal(final.payments[0].toSelf, true);

  // Too little ADA goes up to the least the payment needs.
  const short = JSON.parse(buildTransfer(key, JSON.stringify(paying({ lovelace: "0" })))).payments[0];
  assert.equal(short.lovelace, short.minimum);
  assert.ok(Number(short.minimum) > 1_000_000 && Number(short.minimum) < 2_000_000, short.minimum);

  assert.throws(() => buildTransfer(key, "{}"), /bad transfer request/);
  assert.throws(() => buildTransfer(key, JSON.stringify(paying({ to: "5eed0e1f" }))), /64 hex characters/);
  assert.throws(() => buildTransfer(key, JSON.stringify({ ...request, utxos: owned })), /holds a Seedelf/);
  key.free();
});

test("Max pays one Seedelf everything but the fee and what the tokens kept need (blind test T05)", () => {
  const key = SeedelfKey.fromPhrase(phrase, 0);
  // 25 ₳, and 3 ₳ holding 1,234.56 tUSDM, which stays with the least ADA it needs.
  const max = JSON.parse(buildTransfer(key, JSON.stringify(paying({ lovelace: null, tokens: [] }))));
  assert.equal(max.max, true);
  assert.equal(max.left, 0);
  assert.equal(max.changeTokens, 1);
  assert.equal(max.changeMinimum, max.changeLovelace);
  const most = 28_000_000 - Number(max.fee.total) - Number(max.changeLovelace);
  assert.equal(max.payments[0].lovelace, String(most));
  assert.equal(max.payments[0].minimum, null);

  // An amount a hair under it pays, at the fee the review shows; one over it is short.
  const under = JSON.parse(buildTransfer(key, JSON.stringify(paying({ lovelace: String(most - 5_000), tokens: [] }))));
  assert.equal(under.max, false);
  assert.equal(under.payments[0].lovelace, String(most - 5_000));
  assert.throws(() => buildTransfer(key, JSON.stringify(paying({ lovelace: String(most + 5_000), tokens: [] }))), /Not enough ADA/);
  key.free();
});

test("with the public account's collateral, signScriptSpendOwn signs it and giveme.my is asked nothing (chunk 58)", () => {
  const key = SeedelfKey.fromPhrase(phrase, 0);
  const account = CardanoAccount.fromPhrase(phrase, 0);
  const home = account.receiveAddress(Network.Preprod, 0);
  const utxo = { ...owned[0], tx_hash: "5a".repeat(32), tx_index: 0, address: home, value: "5000000", asset_list: [], inline_datum: null };
  const ownCollateral = { utxo, role: 0, index: 0 };
  const final = JSON.parse(buildTransfer(key, JSON.stringify({ ...request, ownCollateral })));
  const signed = JSON.parse(
    signScriptSpendOwn(key, account, JSON.stringify({ network: "preprod", txCbor: final.txCbor, seed: final.seed, collateral: ownCollateral })),
  );
  assert.equal(signed.txHash, final.txHash);
  // giveme.my's form isn't signed this way: its collateral isn't the account's.
  const lent = JSON.parse(buildTransfer(key, JSON.stringify(request)));
  assert.throws(
    () => signScriptSpendOwn(key, account, JSON.stringify({ network: "preprod", txCbor: lent.txCbor, seed: lent.seed, collateral: ownCollateral })),
    /isn't the account's set-aside/,
  );
  account.free();
  key.free();
});
