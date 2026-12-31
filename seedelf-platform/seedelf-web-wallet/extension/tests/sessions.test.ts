// Private sessions: a swap's quote, the payment that funds a session's
// one-time account (recorded before it's sent), Minswap's swap read and
// signed with the session's key alone, and everything brought back into the
// private balance. The 12-word phrase, the real WebAssembly, and fakes of
// Koios, giveme.my and Minswap's aggregator.
import { afterEach, describe, expect, it } from "vitest";

import { bodyOutpoints } from "../src/background/cbor";
import { Collateral, StaleReviewError } from "../src/background/collateral";
import type { KoiosUtxo } from "../src/background/koios";
import { MAX_TOKEN_DEPOSIT_BOXES, UNLOCK_WAIT_MS } from "../src/background/lovejoin";
import { type BuiltOutput, builtOutputs, DIRECT_PROTOCOLS, excludedProtocols, MAINNET_PROTOCOLS, Minswap } from "../src/background/minswap";
import { pendingKey } from "../src/background/pending";
import { PRIVATE_PREFIX, UnreadableRecordError } from "../src/background/private-store";
import { BUILT_TTL_MS } from "../src/background/script-spend";
import {
  checkAsk,
  checkOrder,
  dexOrderAt,
  INDEX_PROBE,
  Refused,
  SESSION_BACK,
  SESSION_CHAIN_PREFIX,
  SESSION_OUT,
  SessionService,
} from "../src/background/sessions";
import { SESSION_SPENT } from "../src/background/spent";
import { WalletLocked } from "../src/background/wallet";
import { i18n, t as translate } from "../src/i18n/core";
import { activityDetail } from "../src/ui/activity";
import { SESSION_FEE_ESTIMATE } from "../src/ui/swap";
import { lovejoinOf } from "./chain-fixtures";
import { preprodScriptAddress } from "./fixtures/bech32";
import { txIdOf } from "./fixtures/cbor";
import { bytes, cbor, type Cbor, hex, ORDER_ADDRESS, ORDER_DATUM, ORDER_SCRIPT, recordedSwap, SENDER, SESSION_ADDRESS, swapTx } from "./fixtures/swap-tx";
import { loadTestWasm, minswapEstimate, ownedUtxos, sessionSwap, testBalances, vectors, withdrawPreprod } from "./fakes";
import { orderRow, pastSpent } from "./swap-session";

const PASSWORD = "correct horse battery";
const HOUR = 3_600_000;
/** A funding the chain doesn't have after this long never reached it (sessions.ts). */
const FAILED_AFTER = 20 * 60_000 + 1;
const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;
const MIN = "e16c2dc8ae937e8d3790c7fd7168d7b994621ba14ca11415f39fed724d494e";
const ASK = minswapEstimate.ask;

async function unlocked() {
  const t = testBalances();
  await t.wallet.create(account(12).phrase, PASSWORD);
  // One spend: the funding takes the 25 ₳ UTxO alone.
  const evaluation = withdrawPreprod.amount.evaluation as { result: unknown[] };
  t.koios.evaluation = { ...evaluation, result: evaluation.result.slice(0, 1) };
  return t;
}

/** More of the private balance: copies of its 25 ₳ UTxO, as if paid in since, so several sessions can be funded. */
function moreFunds(t: Awaited<ReturnType<typeof unlocked>>, n: number) {
  for (let i = 1; i <= n; i++) {
    t.koios.added.push({ ...ownedUtxos[0]!, tx_hash: i.toString(16).padStart(2, "0").repeat(32), block_height: 9_000_000 + i });
  }
}

/** A UTxO at session 0's account, as Koios lists it. */
function atSession(tx_hash: string, tx_index: number, value: string, tokens: Array<[string, string]> = []): KoiosUtxo {
  return {
    tx_hash,
    tx_index,
    address: sessionSwap.address,
    value,
    stake_address: null,
    payment_cred: sessionSwap.keyHash,
    epoch_no: 315,
    block_height: 5_000_000,
    block_time: 1_800_000_000,
    datum_hash: null,
    inline_datum: null,
    reference_script: null,
    is_spent: false,
    asset_list: tokens.map(([id, quantity]) => ({
      policy_id: id.slice(0, 56),
      asset_name: id.slice(56),
      quantity,
      decimals: 0,
      fingerprint: "",
    })),
  } as KoiosUtxo;
}

/**
 * What the first transaction sent, session 0's funding, paid its account,
 * known to Koios and spent: a test's account holds the recorded swap's UTxO
 * in their place, and a session ends only once Koios shows them gone
 * (independent review M4).
 */
function fundingSpent(t: Awaited<ReturnType<typeof unlocked>>) {
  const funding = t.koios.submitted[0];
  if (!funding) return;
  const id = txIdOf(funding);
  builtOutputs(funding).forEach((o, i) => {
    if (o.address.slice(2, 58) !== sessionSwap.keyHash) return;
    t.koios.addedToAccounts.push(atSession(id, i, o.lovelace.toString()));
    t.koios.spent.add(`${id}#${i}`);
  });
}

/** Minswap's swap from session 0's funding, as the fake aggregator builds it. */
const SWAP = swapTx();

/** Koios takes what's submitted, then answers `status` as though it hadn't: a gateway that timed out, say. Returns the undo. */
function unanswered(t: Awaited<ReturnType<typeof unlocked>>, status = 504) {
  const real = t.koios.fetch;
  t.koios.fetch = async (url, init) => {
    const answer = await real(url, init);
    return url.endsWith("/submittx") ? new Response("upstream request timeout", { status }) : answer;
  };
  return () => {
    t.koios.fetch = real;
  };
}

/** Koios's gateway turns submits away (429) before its node sees them. Returns the undo. */
function turnedAway(t: Awaited<ReturnType<typeof unlocked>>) {
  const real = t.koios.fetch;
  t.koios.fetch = async (url, init) => (url.endsWith("/submittx") ? new Response("", { status: 429 }) : real(url, init));
  return () => {
    t.koios.fetch = real;
  };
}

/** Moves the clock on by `ms`, the user busy all along, so the wallet doesn't lock itself. */
async function busy(t: Awaited<ReturnType<typeof unlocked>>, ms: number) {
  for (let left = ms; left > 0; left -= 10 * 60_000) {
    t.clock.now += Math.min(left, 10 * 60_000);
    await t.wallet.touch();
  }
}

/** The runner's alarm, as chrome.alarms would be. */
function alarm() {
  const a = {
    on: false,
    start: async () => {
      a.on = true;
    },
    stop: async () => {
      a.on = false;
    },
  };
  return a;
}

/**
 * The session service with giveme.my's witness and the one-time key's signature stood in for, as withdraw.test.ts
 * does. `stood`: more of WebAssembly stood in for.
 */
function signing(t: Awaited<ReturnType<typeof unlocked>>, runner = alarm(), stood: Partial<ReturnType<typeof loadTestWasm>> = {}) {
  const wasm = loadTestWasm();
  t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
  t.minswap.swapCbor = SWAP;
  return new SessionService({
    ...t.deps,
    wasm: {
      ...wasm,
      signScriptSpend: (_key: unknown, request: string) => {
        const { txCbor } = JSON.parse(request) as { txCbor: string };
        return JSON.stringify({ txCbor, txHash: txIdOf(Uint8Array.from(Buffer.from(txCbor, "hex"))) });
      },
      ...stood,
    } as typeof wasm,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    store: t.store,
    minswap: () => new Minswap("https://aggr.monorepo-testnet-preprod.minswap.org/aggregator", t.minswap.fetch),
    alarm: runner,
  });
}

describe("a session's funding", () => {
  it("takes received money before what another session left (privacy review §2.3)", async () => {
    const t = await unlocked();
    // The private history started before this money arrived: its first reading found none (independent review L38).
    await t.activity.arrived("preprod", []);
    // Session 5's funding left 40 ₳, the largest: written down when it was sent. Under a register of its own, as the
    // wallet writes every output: under the 25 ₳'s, anyone could see the two are one owner's (chunk 51, gap-g1#1).
    const wasm = loadTestWasm();
    const datum = await t.wallet.withKeys((keys) => Buffer.from(wasm.registerToDatum(wasm.rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
    const theirs = { ...ownedUtxos[0]!, tx_hash: "05".repeat(32), value: "40000000", block_height: 9_000_005, inline_datum: { bytes: datum, value: null } };
    t.koios.added.push(theirs);
    await t.activity.sent(
      "preprod",
      { kind: "session-out", network: "preprod", txHash: theirs.tx_hash, submittedAt: 1, confirmations: null },
      { index: 5, payments: [] },
    );
    await t.balances.get("preprod");
    const quote = await t.sessions.quote("preprod", ASK);
    const out = await t.sessions.outBuild("preprod", quote);
    // Not the largest, as before: the 25 ₳ someone paid, which pays alone.
    expect(out.inputs).toBe(1);
    expect(out.histories).toEqual([{ id: `received:${ownedUtxos[0]!.tx_hash}`, origin: "received" }]);
    const built = (await t.session.get<{ txCbor: string }>(SESSION_OUT))!;
    expect(bodyOutpoints(bytes(built.txCbor), 0)).toEqual([`${ownedUtxos[0]!.tx_hash}#0`]);
  });
});

describe("the record of sessions", () => {
  it("is never written over when it won't open, so the sessions it lists aren't lost", async () => {
    const t = await unlocked();
    const quote = await t.sessions.quote("preprod", ASK);
    const out = await t.sessions.outBuild("preprod", quote);
    await t.sessions.outSubmit("preprod", out.txHash).catch(() => undefined);
    expect(await t.sessions.list("preprod")).toHaveLength(1);

    // Damaged on the device: it won't open, and it isn't taken for no sessions at all.
    const key = `${PRIVATE_PREFIX}sessions.preprod`;
    const sealed = (await t.local.get<{ data: string }>(key))!;
    const damaged = { ...sealed, data: `${sealed.data[0] === "A" ? "B" : "A"}${sealed.data.slice(1)}` };
    await t.local.set(key, damaged);
    await expect(t.sessions.list("preprod")).rejects.toThrow(UnreadableRecordError);
    await expect(t.sessions.outBuild("preprod", quote)).rejects.toThrow("couldn't open its record of your private sessions");
    expect(await t.local.get(key)).toEqual(damaged);

    // One built before it broke isn't sent over it either.
    await t.local.set(key, sealed);
    const next = await t.sessions.outBuild("preprod", quote);
    await t.local.set(key, damaged);
    await expect(t.sessions.outSubmit("preprod", next.txHash)).rejects.toThrow(UnreadableRecordError);
    expect(await t.local.get(key)).toEqual(damaged);
    expect(t.koios.submitted).toHaveLength(0);
  });
});

describe("a swap's quote", () => {
  it("funds the session with the swap, the DEX's fee and deposit, and room for the swap's fee", async () => {
    const t = await unlocked();
    const quote = await t.sessions.quote("preprod", ASK);
    expect(quote).toMatchObject({
      amountIn: "10000000",
      amountOut: "906594100",
      minAmountOut: "902083681",
      dexFee: "2000000",
      deposits: "2000000",
      route: ["Minswap"],
      // 10 ₳ + 2 ₳ fee + 2 ₳ deposit + 2 ₳ of room.
      fund: { lovelace: "16000000", tokens: [] },
      collateral: "5000000",
    });
    expect(t.minswap.calls.map((c) => c.path)).toEqual(["estimate"]);
    // Routed through DEXes that take orders only: one that swaps against its pools spends UTxOs that aren't the session's.
    expect(t.minswap.calls[0]!.body).toMatchObject({
      amount: "10000000",
      token_in: "lovelace",
      token_out: MIN,
      exclude_protocols: ["OpenDjedV1"],
    });
    // Selling a token: the session carries it, and ADA for the costs.
    const selling = await t.sessions.quote("preprod", { ...ASK, tokenIn: MIN, tokenOut: "lovelace", amount: "500" });
    expect(selling.fund).toEqual({
      lovelace: "6000000",
      tokens: [{ policyId: MIN.slice(0, 56), assetName: "4d494e", quantity: "500" }],
    });
  });

  // Its confirmed half, "Swap into it anyway" on, funds it: tests/swap-unverified-anyway.test.ts (chunk 51, gap-g8#8).
  it("is verified only for ADA, a token the wallet lists, or one Minswap verifies by its ID; unconfirmed, the wallet won't fund one that isn't", async () => {
    const t = await unlocked();
    // MIN is on the wallet's own list: nothing more is asked.
    expect(await t.sessions.quote("preprod", ASK)).toMatchObject({ verified: true });
    expect((await t.sessions.quote("preprod", { ...ASK, tokenIn: MIN, tokenOut: "lovelace", amount: "500" })).verified).toBe(true);
    expect(t.minswap.calls.map((c) => c.path)).toEqual(["estimate", "estimate"]);

    // A token named like a known one, held in the private balance: Minswap's verified list has another by that name.
    const fake = `${"0bad".repeat(14)}534e454b`;
    const real = `${"279c".repeat(14)}534e454b`;
    const verified: Array<{ token_id: string; ticker: string; is_verified: boolean }> = [{ token_id: real, ticker: "SNEK", is_verified: true }];
    const fetch = t.minswap.fetch;
    t.minswap.fetch = async (url, init) => {
      if (!url.endsWith("/tokens")) return fetch(url, init);
      t.minswap.calls.push({ path: "tokens", body: JSON.parse(String(init.body)) });
      return Response.json({ tokens: verified });
    };
    const spoofed = await t.sessions.quote("preprod", { ...ASK, tokenOut: fake });
    expect(spoofed.verified).toBe(false);
    expect(t.minswap.calls.at(-1)).toMatchObject({ path: "tokens", body: { query: fake, only_verified: true } });
    await expect(t.sessions.outBuild("preprod", spoofed)).rejects.toThrow("turn on Swap into it anyway");
    expect(t.koios.calls.some((c) => c.path === "account_addresses")).toBe(false);
    // Listed by its own ID but marked unverified, against Minswap's own filter: no more verified (chunk 51, t1k#8).
    verified.push({ token_id: fake, ticker: "SNEK", is_verified: false });
    const unverified = await t.sessions.quote("preprod", { ...ASK, tokenOut: fake });
    expect(unverified.verified).toBe(false);
    await expect(t.sessions.outBuild("preprod", unverified)).rejects.toThrow("turn on Swap into it anyway");

    // The real one, by its ID: verified.
    expect((await t.sessions.quote("preprod", { ...ASK, tokenOut: real })).verified).toBe(true);
  });

  it("says what its return through Lovejoin is expected to take: nothing for a token's proceeds, and boxes for ADA's", async () => {
    const t = await unlocked();
    const sessions = new SessionService({
      ...t.deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
      store: t.store,
      minswap: () => new Minswap("https://aggr.monorepo-testnet-preprod.minswap.org/aggregator", t.minswap.fetch),
      // Lovejoin reading the 5 ₳ pool, whose boxes a swap's price counts (chunk 44: the classic pool, retired, takes
      // none).
      lovejoin: lovejoinOf(t),
    });
    // ADA for MIN: the tokens come back with their deposit, and the 2 ₳ of room pays for no box. Stopped or
    // refunded, its 16 ₳ of funding come back instead, and pay for one (privacy review §2.8).
    expect((await sessions.quote("preprod", ASK)).lovejoin).toEqual({
      boxes: 0,
      depth: 2,
      mixes: 0,
      mixFees: "0",
      withdrawFees: "0",
      delay: "1-6",
      on: true,
      ifStopped: { boxes: 1, mixes: 4, mixFees: "3800000", withdrawFees: "300000" },
    });
    // MIN for 50 ₳: the proceeds, the deposit back and the room, 54 ₳, pay for 5 boxes at 9.1 ₳ each (a 5 ₳ box, its
    // four mixes and its way back) and the deposit: six would take 54.6 ₳ before it.
    t.minswap.estimate = { ...minswapEstimate.estimate, amount_out: "50000000", min_amount_out: "49750000" };
    const selling = { ...ASK, tokenIn: MIN, tokenOut: "lovelace", amount: "500" };
    expect((await sessions.quote("preprod", selling)).lovejoin).toEqual({
      boxes: 5,
      depth: 2,
      mixes: 20,
      mixFees: "19000000",
      withdrawFees: "1500000",
      delay: "1-6",
      on: true,
    });
    // A large one: no more than one chain takes (MAX_CHAIN_MIXES, 32 boxes of 4 mixes).
    t.minswap.estimate = { ...minswapEstimate.estimate, amount_out: "906594100" };
    expect((await sessions.quote("preprod", selling)).lovejoin).toMatchObject({ boxes: 32, mixes: 128, mixFees: "121600000" });
    // One wave deep, 1,600 ₳: no more than one deposit makes (final review lovejoin-5), into a pool on the new scripts
    // 64 (chunk 44).
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    t.minswap.estimate = { ...minswapEstimate.estimate, amount_out: "1600000000" };
    expect((await sessions.quote("preprod", selling)).lovejoin).toMatchObject({
      boxes: MAX_TOKEN_DEPOSIT_BOXES,
      depth: 1,
      mixes: MAX_TOKEN_DEPOSIT_BOXES,
    });
    // Where Lovejoin isn't, there's nothing to say.
    expect((await t.sessions.quote("preprod", selling)).lovejoin).toBeUndefined();
    // Where Settings brings sessions back directly, the approval's switch starts off (privacy review §4.1).
    await t.deps.preferences.set({ lovejoinReturns: false });
    expect((await sessions.quote("preprod", selling)).lovejoin).toMatchObject({ on: false, boxes: MAX_TOKEN_DEPOSIT_BOXES });
  });

  it("leaves Splash out of routing on preprod, where Minswap builds its orders with a mainnet address", () => {
    expect(excludedProtocols("preprod")).toEqual([...DIRECT_PROTOCOLS, "Splash", "SplashStable", "SundaeSwapV4"]);
  });

  it("leaves out of mainnet's routing the DEXes whose orders the check refuses, and won't quote a route through one it can't check (final review sessions-4)", async () => {
    // VyFinance names its owner as one 56-byte field; MuesliSwap stakes its orders to its own key; SplashStable's
    // only stable pool validator was drained on 2026-09-13 (chunk 24).
    expect(excludedProtocols("mainnet")).toEqual([
      ...DIRECT_PROTOCOLS,
      "VyFinance",
      "MuesliSwap",
      "SplashStable",
      "SundaeSwapStable",
      "CswapV1",
      "WingRidersStableV1",
    ]);
    expect(MAINNET_PROTOCOLS).not.toContain("VyFinance");
    expect(MAINNET_PROTOCOLS).not.toContain("MuesliSwap");
    expect(MAINNET_PROTOCOLS).not.toContain("SplashStable");
    const t = await unlocked();
    const selling = { ...ASK, tokenIn: MIN, tokenOut: "lovelace", amount: "500" };
    const leg = minswapEstimate.estimate.paths[0]![0]!;
    const via = (...protocols: string[]) => {
      t.minswap.estimate = { ...minswapEstimate.estimate, paths: protocols.map((protocol) => [{ ...leg, protocol }]) };
    };
    // One Minswap routes through, but the wallet doesn't know its orders: refused before anything is funded.
    via("MinswapV2", "CswapV1");
    await expect(t.sessions.quote("mainnet", selling)).rejects.toThrow(
      "Minswap routes this swap through CswapV1, which the wallet can't check yet, so it won't swap this way.",
    );
    // On preprod, the check alone stands.
    await expect(t.sessions.quote("preprod", selling)).resolves.toMatchObject({ route: ["MinswapV2", "CswapV1"] });
    // Through DEXes whose orders name the owner's key as a field of its own: quoted.
    via("MinswapV2", "SundaeSwap", "Splash");
    await expect(t.sessions.quote("mainnet", selling)).resolves.toMatchObject({ route: ["MinswapV2", "SundaeSwap", "Splash"] });
  });

  it("refuses an ask before Minswap sees it", () => {
    expect(() => checkAsk({ ...ASK, amount: "0" })).toThrow("Enter an amount");
    expect(() => checkAsk({ ...ASK, amount: "1.5" })).toThrow("Enter an amount");
    expect(() => checkAsk({ ...ASK, tokenOut: "lovelace" })).toThrow("two different tokens");
    expect(() => checkAsk({ ...ASK, tokenOut: "zz" })).toThrow("isn't a token");
    // Only none or all of it: the form's own range (chunk 51, gap-g8#7).
    expect(() => checkAsk({ ...ASK, slippage: 100 })).toThrow("Slippage");
    expect(() => checkAsk({ ...ASK, slippage: 0 })).toThrow("Slippage");
  });
});

describe("a private session", () => {
  it("is funded, swaps with the session's key alone, and comes back whole", async () => {
    const t = await unlocked();
    moreFunds(t, 1);
    const sessions = signing(t);
    const quote = await sessions.quote("preprod", ASK);

    // Out: two payments to session 0's account, from the private balance.
    const out = await sessions.outBuild("preprod", quote);
    expect(out).toMatchObject({ index: 0, address: sessionSwap.address, inputs: 1 });
    expect(out.payments.map((p) => [p.address, p.lovelace])).toEqual([
      [sessionSwap.address, "16000000"],
      [sessionSwap.address, "5000000"],
    ]);
    const funded = await sessions.outSubmit("preprod", out.txHash);
    expect(funded).toMatchObject({ kind: "session-out", txHash: out.txHash });
    expect(t.koios.submitted.map(txIdOf)).toEqual([out.txHash]);
    expect(await t.session.get(SESSION_OUT)).toBeUndefined();
    // The private history names the session, not its address: by its number, which the page says in its words.
    const funding = (await t.activity.seedelf("preprod"))[0]!;
    expect(funding).toMatchObject({
      kind: "session-out",
      direction: "out",
      lovelace: "21000000",
      session: 0,
    });
    expect(activityDetail(funding)).toBe("Private session 1");

    let [view] = await sessions.list("preprod");
    expect(view).toMatchObject({ index: 0, stage: "funding", holding: null, swap: { amountOut: "906594100" } });

    // The funding lands: the session's account holds it.
    t.koios.addedToAccounts.push(atSession(sessionSwap.utxo.tx_hash, sessionSwap.utxo.tx_index, sessionSwap.utxo.value));
    fundingSpent(t);
    t.koios.confirmations = 1;
    [view] = await sessions.list("preprod", true);
    expect(view).toMatchObject({ stage: "open", holding: { lovelace: "145790603", tokens: [], utxos: 1 } });
    expect(view!.txs[0]).toMatchObject({ kind: "out", confirmed: true });

    // Swap: Minswap builds it for the session's address; WebAssembly reads it.
    const review = await sessions.swapBuild("preprod", 0);
    expect(t.minswap.calls.at(-1)).toMatchObject({
      path: "build-tx",
      body: { sender: sessionSwap.address, min_amount_out: "902083681" },
    });
    expect(review).toMatchObject({ kind: "swap", index: 0, quote: { amountOut: "906594100" } });
    expect(review.summary).toMatchObject({ ownInputs: 1, signs: ["0/0"], complete: true, fee: "205189" });
    // Under what the swap's review says an order costs before it's built (ui/swap.ts, blind test §9.8).
    expect(BigInt(review.summary.fee)).toBeLessThanOrEqual(SESSION_FEE_ESTIMATE);
    expect(review.summary.paid).toMatchObject([{ lovelace: "14000000", script: true, datum: "hash" }]);

    const placed = await sessions.txSubmit("preprod", review.txHash, "swap");
    expect(placed).toMatchObject({ kind: "session-swap" });
    const sent = t.koios.submitted.at(-1)!;
    expect(txIdOf(sent)).toBe(review.txHash);
    // Signed: the witness set gained the session key's signature.
    expect(sent.length).toBeGreaterThan(SWAP.length / 2 + 96);

    // Filled: the proceeds and the change are at the account; the funding UTxO was spent, and so was the order.
    t.koios.spent.add(`${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`).add(`${review.txHash}#0`);
    t.koios.addedToAccounts.push(
      atSession(review.txHash, 1, "131585414"),
      atSession("aa".repeat(32), 0, "2000000", [[MIN, "906594100"]]),
      orderRow(review.txHash, 0, "14000000"),
    );
    expect(await sessions.orders("preprod", 0)).toEqual([]);

    // Back, a few minutes on: everything into the private balance, signed by the session's key.
    t.clock.now += 5 * 60_000;
    const back = await sessions.backBuild("preprod", 0);
    expect(back).toMatchObject({ index: 0, inputs: 2, tokens: [{ assetName: "4d494e", quantity: "906594100" }] });
    expect(BigInt(back.lovelace) + BigInt(back.fee)).toBe(133585414n);
    // A return into new private UTxOs, at preprod's parameters: under the reviews' estimate too.
    expect(BigInt(back.fee)).toBeLessThanOrEqual(SESSION_FEE_ESTIMATE);
    const returned = await sessions.backSubmit("preprod", back.txHash);
    expect(returned).toMatchObject({ kind: "session-back", txHash: back.txHash });
    // Its page watches the return; Home's banner still has only the funding.
    expect(await t.session.get(pendingKey("preprod"))).toMatchObject({ kind: "session-out" });
    expect((await t.activity.seedelf("preprod"))[0]).toMatchObject({
      kind: "session-back",
      direction: "in",
      session: 0,
      assets: [{ assetName: "4d494e", quantity: "906594100" }],
    });

    // Once it's on chain and the account is empty, the session is over.
    t.koios.spent.add(`${review.txHash}#1`).add(`${"aa".repeat(32)}#0`);
    [view] = await sessions.list("preprod", true);
    expect(view).toMatchObject({ stage: "closed", holding: { lovelace: "0", utxos: 0 } });
    expect(view!.txs.map((x) => x.kind)).toEqual(["out", "swap", "back"]);
    // Over, it says what came back, as its return's review said, kept past its history's summary (chunk 23's
    // second review, DX-5).
    expect(view!.received).toMatchObject({ tokens: [expect.objectContaining({ assetName: "4d494e", quantity: "906594100" })] });
    await expect(sessions.backBuild("preprod", 0)).rejects.toThrow("That session is over");
    // The next one gets a new account.
    expect((await sessions.outBuild("preprod", quote)).index).toBe(1);
  });

  it("records a session before sending its funding, so a failed send never frees its index", async () => {
    const t = await unlocked();
    const quote = await t.sessions.quote("preprod", ASK);
    const out = await t.sessions.outBuild("preprod", quote);
    // giveme.my refuses (its recorded answer), so nothing reaches Koios.
    await expect(t.sessions.outSubmit("preprod", out.txHash)).rejects.toThrow();
    expect(t.koios.submitted).toHaveLength(0);
    const [failed] = await t.sessions.list("preprod", true);
    // Turned away, it never went out: the page says so, and why (giveme.my refused it, and the device knew of
    // nothing it spends being spent: who, not a guess at the user's money, blind test §9.5; chunk 23's second review,
    // DX-5), and offers nothing but Forget.
    expect(failed).toMatchObject({ index: 0, stage: "failed", unsent: true, unsentWhy: "refused" });
    // The kept payment for index 0 can't be sent again, and the next session is index 1. That refusal isn't one a
    // new review is offered for by its type: the page reads the record to tell whether that try went out (DX-1).
    const again = await t.sessions.outSubmit("preprod", out.txHash).catch((e: unknown) => e);
    expect(again).toBeInstanceOf(Error);
    expect((again as Error).message).toContain("started already");
    expect(again).not.toBeInstanceOf(StaleReviewError);
    // One that isn't the review kept is stale: building it again fixes it.
    await expect(t.sessions.outSubmit("preprod", "ab".repeat(32))).rejects.toBeInstanceOf(StaleReviewError);
    expect((await t.sessions.outBuild("preprod", quote)).index).toBe(1);
    // A failed session can be forgotten; its index still isn't reused.
    expect(await t.sessions.forget("preprod", 0)).toEqual([]);
    expect((await t.sessions.outBuild("preprod", quote)).index).toBe(1);
  });

  it("records giveme.my's outage apart from its refusal, so the page says wait (cross-area review)", async () => {
    const t = await unlocked();
    t.collateral.answer = { status: 503, body: {} };
    const out = await t.sessions.outBuild("preprod", await t.sessions.quote("preprod", ASK));
    await expect(t.sessions.outSubmit("preprod", out.txHash)).rejects.toThrow("couldn't take this transaction just now");
    expect(t.koios.submitted).toHaveLength(0);
    const [failed] = await t.sessions.list("preprod", true);
    expect(failed).toMatchObject({ index: 0, stage: "failed", unsent: true, unsentWhy: "givemeBusy" });
  });

  it("waits for a funding Koios didn't answer rather than call it failed, and fails one its gateway turned away at once", async () => {
    const t = await unlocked();
    moreFunds(t, 1);
    const sessions = signing(t);
    const quote = await sessions.quote("preprod", ASK);
    let undo = unanswered(t);
    const out = await sessions.outBuild("preprod", quote);
    // Koios didn't answer: the Send is maybe sent (script-spend's send), not refused.
    await expect(sessions.outSubmit("preprod", out.txHash)).resolves.toMatchObject({ maybeSent: true });
    undo();
    // Its node took it: it may land any moment, so it's funding, not failed, and it can't be forgotten.
    expect(t.koios.submitted.map(txIdOf)).toEqual([out.txHash]);
    expect((await sessions.list("preprod", true))[0]).toMatchObject({ index: 0, stage: "funding" });
    await expect(sessions.forget("preprod", 0)).rejects.toThrow("Only a session whose funding never reached the chain");
    // It lands.
    t.koios.confirmations = 1;
    t.koios.addedToAccounts.push(atSession(sessionSwap.utxo.tx_hash, sessionSwap.utxo.tx_index, sessionSwap.utxo.value));
    expect((await sessions.list("preprod", true))[0]).toMatchObject({ index: 0, stage: "open" });

    // A 429 is Koios's gateway turning it away before its node sees it: never sent.
    undo = turnedAway(t);
    const next = await sessions.outBuild("preprod", quote);
    await expect(sessions.outSubmit("preprod", next.txHash)).rejects.toThrow("limiting requests");
    undo();
    t.koios.confirmations = null;
    expect((await sessions.list("preprod", true)).find((v) => v.index === 1)).toMatchObject({
      stage: "failed",
      unsent: true,
      unsentWhy: "busy",
    });
  });

  it("never takes a one-time account the chain has seen used, whatever this device's record says", async () => {
    // A restored wallet, one removed and restored, or the same phrase in
    // another browser: the record starts at 0, but sessions 0, 1, 2 and 4 were paid.
    const t = await unlocked();
    const net = loadTestWasm().Network.Preprod;
    const reward = (i: number) => t.wallet.withKeys((keys) => keys.oneTime.rewardAddress(net, i));
    for (const i of [0, 1, 2, 4]) t.koios.usedStakes.add(await reward(i));
    const quote = await t.sessions.quote("preprod", ASK);
    const probes = () => t.koios.calls.filter((c) => c.path === "account_addresses");
    expect((await t.sessions.outBuild("preprod", quote)).index).toBe(3);
    // The next index alone first; it was used, so the INDEX_PROBE after it at once: 1 to 20.
    expect(probes().map((c) => c.body._stake_addresses.length)).toEqual([1, INDEX_PROBE]);
    expect(probes()[0]!.body._stake_addresses).toEqual([await reward(0)]);
    expect(probes()[1]!.body._stake_addresses[3]).toBe(await reward(4));

    // A whole batch used: it asks about the next one.
    for (let i = 0; i <= INDEX_PROBE; i++) t.koios.usedStakes.add(await reward(i));
    expect((await t.sessions.outBuild("preprod", quote)).index).toBe(INDEX_PROBE + 1);
    expect(probes().map((c) => c.body._stake_addresses.length)).toEqual([1, INDEX_PROBE, 1, INDEX_PROBE, INDEX_PROBE]);
    expect(probes()[4]!.body._stake_addresses[0]).toBe(await reward(INDEX_PROBE + 1));
  });

  it("asks Koios about the next one-time account alone, never the ones to come", async () => {
    // Overlapping windows would tie every session the wallet opens together, whatever the IP address.
    const t = await unlocked();
    moreFunds(t, 1);
    const sessions = signing(t);
    const net = loadTestWasm().Network.Preprod;
    const reward = (i: number) => t.wallet.withKeys((keys) => keys.oneTime.rewardAddress(net, i));
    const probes = () => t.koios.calls.filter((c) => c.path === "account_addresses").map((c) => c.body._stake_addresses);
    const quote = await sessions.quote("preprod", ASK);
    await sessions.outBuild("preprod", quote);
    const out = await sessions.outBuild("preprod", quote);
    await sessions.outSubmit("preprod", out.txHash);
    await sessions.outBuild("preprod", quote);
    // The submit asks about its own again, just before it's sent (independent review M13).
    expect(probes()).toEqual([[await reward(0)], [await reward(0)], [await reward(0)], [await reward(1)]]);
  });

  it("won't sign a swap that spends anything but the session's, or bring a session back with an order waiting", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.outBuild("preprod", await sessions.quote("preprod", ASK));
    await sessions.outSubmit("preprod", out.txHash);
    await expect(sessions.swapBuild("preprod", 0)).rejects.toThrow("holds nothing yet");

    // The account holds something else: Minswap's swap spends a UTxO that isn't there.
    t.koios.addedToAccounts.push(atSession("bb".repeat(32), 0, "30000000"));
    await expect(sessions.swapBuild("preprod", 0)).rejects.toThrow("spends something that isn't this session's");

    // Its orders are read from chain, never from Minswap's list (chunk 24, Step 3): one Minswap lists counts for nothing.
    t.minswap.orders = [{ ...ORDER, tx_in: `${"cc".repeat(32)}#0` }];
    expect(await sessions.orders("preprod", 0)).toEqual([]);
    // No swap was sent from it, so nothing holds the return back...
    await expect(sessions.backBuild("preprod", 0)).resolves.toMatchObject({ inputs: 1 });
    // ...but once one was, its order waiting at the DEX's contract does.
    t.koios.addedToAccounts.push(atSession(sessionSwap.utxo.tx_hash, sessionSwap.utxo.tx_index, sessionSwap.utxo.value));
    t.koios.addedToAccounts.splice(0, 1);
    const review = await sessions.swapBuild("preprod", 0);
    await sessions.txSubmit("preprod", review.txHash, "swap");
    t.koios.addedToAccounts.push(orderRow(review.txHash));
    expect(await sessions.orders("preprod", 0)).toEqual([{ protocol: "Minswap", txIn: `${review.txHash}#0`, createdAt: 1_800_000_000_000 }]);
    await expect(sessions.backBuild("preprod", 0)).rejects.toThrow("still waiting");
  });

  it("gives each session an address with its own stake key, and keeps a session from before at its shared one", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.outBuild("preprod", await sessions.quote("preprod", ASK));
    // Payment key 0/0 and stake key 2/0 of account 24301' (pinned against cardano-address in session_test.rs).
    expect(out.address).toBe(sessionSwap.address);
    await sessions.outSubmit("preprod", out.txHash);

    // A session recorded before the fix has no `ownStake`: it keeps the shared Seedelf staking part, where its money is.
    const book = (await t.store.get<{ sessions: Array<{ ownStake?: boolean }> }>("sessions.preprod"))!;
    expect(book.sessions[0]!.ownStake).toBe(true);
    delete book.sessions[0]!.ownStake;
    await t.store.set("sessions.preprod", book);
    const wasm = loadTestWasm();
    const accounts = wasm.OneTimeAccounts.fromPhrase(account(12).phrase);
    const shared = accounts.sharedStakeAddress(wasm.Network.Preprod, 0);
    accounts.free();
    expect(shared).not.toBe(sessionSwap.address);
    const [view] = await sessions.list("preprod");
    expect(view!.address).toBe(shared);
  });

  it("asks Koios once for every open session's account, and once about what's waiting", async () => {
    const t = await unlocked();
    moreFunds(t, 2);
    const sessions = signing(t);
    for (let i = 0; i < 3; i++) {
      const out = await sessions.outBuild("preprod", await sessions.quote("preprod", ASK));
      await sessions.outSubmit("preprod", out.txHash);
    }
    const before = t.koios.calls.length;
    const views = await sessions.list("preprod", true);
    expect(views.map((v) => v.index)).toEqual([2, 1, 0]);
    expect(t.koios.calls.slice(before).map((c) => c.path)).toEqual(["credential_utxos", "tx_status"]);
    expect(new Set(views.map((v) => v.address)).size).toBe(3);
    // Without refresh, nothing is asked.
    const quiet = t.koios.calls.length;
    await sessions.list("preprod");
    expect(t.koios.calls.length).toBe(quiet);
  });
});

/** An order of session 0's, as Minswap lists it. */
const ORDER = {
  owner_address: sessionSwap.address,
  protocol: "Minswap",
  token_in: {},
  token_out: {},
  amount_in: "10000000",
  min_amount_out: "902083681",
  created_at: 1,
  tx_in: `${"cc".repeat(32)}#0`,
  dex_fee: "2000000",
  deposit: "2000000",
};

/** The swap's id: signing it adds a witness, never changes its body. */
const SWAP_TX = txIdOf(bytes(SWAP));

describe("a swap that runs itself", () => {
  type T = Awaited<ReturnType<typeof unlocked>>;

  /** Session 0's funding, sent: the one approval. */
  async function started(sessions: SessionService, quote?: Awaited<ReturnType<SessionService["quote"]>>) {
    const out = await sessions.outBuild("preprod", quote ?? (await sessions.quote("preprod", ASK)));
    await sessions.outSubmit("preprod", out.txHash);
    return out;
  }

  /** The funding lands: Koios confirms everything, and the account holds what the recorded swap spends. */
  function funded(t: T) {
    t.koios.confirmations = 1;
    t.koios.addedToAccounts.push(atSession(sessionSwap.utxo.tx_hash, sessionSwap.utxo.tx_index, sessionSwap.utxo.value));
    fundingSpent(t);
  }

  /** The swap lands: its order waits at the DEX's contract (output 0), and its change is at the account. */
  function ordered(t: T) {
    t.koios.spent.add(`${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`);
    t.koios.addedToAccounts.push(atSession(SWAP_TX, 1, "131585414"), orderRow(SWAP_TX, 0, "14000000"));
  }

  it("brings back what's left when its return through Lovejoin stopped partway, whatever Minswap still lists", async () => {
    // Found on preprod: a filled swap's return deposited its boxes and ran some
    // mixes, then a submit failed. What's at the account came from the chain
    // itself, so nothing "arrived" from outside, and the runner waited for good.
    const t = await unlocked();
    const sessions = signing(t);
    const now = t.clock.now;
    const done = (kind: string, txHash: string) => ({ kind, txHash, at: now, confirmed: true });
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [done("out", "01".repeat(32)), done("swap", "02".repeat(32)), done("deposit", "03".repeat(32)), done("mix", "04".repeat(32))],
          swap: { ...ASK, amountOut: "906594100", minAmountOut: "902083681" },
          auto: { approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } }, filled: now },
        },
      ],
    });
    // The collateral, and the last mix's change; Minswap still lists the order.
    t.koios.addedToAccounts.push(atSession("01".repeat(32), 1, "5000000"), atSession("04".repeat(32), 3, "12619619"));
    t.minswap.orders = [{ tx_in: `${"02".repeat(32)}#0`, protocol: "MinswapV2" } as never];
    let [view] = await sessions.list("preprod");
    // The timeline says it's coming back, not waiting for the fill.
    expect(view!.auto!.step).toBe("returning");

    view = await sessions.advance("preprod", 0, true);
    // Directly: its deposit is in, so it doesn't go through Lovejoin again.
    const book = (await t.store.get<{ sessions: Array<{ txs: Array<{ kind: string; txHash: string }> }> }>("sessions.preprod"))!;
    const back = book.sessions[0]!.txs.at(-1)!;
    expect(back.kind).toBe("back");
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(back.txHash);
    expect(view.auto?.retry).toBeUndefined();
    expect(t.minswap.calls.some((c) => c.path === "pending-orders")).toBe(false);
  });

  it("places the order once the funding lands, brings everything back once it's filled, and is done once that lands", async () => {
    const t = await unlocked();
    const runner = alarm();
    const sessions = signing(t, runner);
    await started(sessions);
    expect(runner.on).toBe(true);

    // The funding isn't on chain yet: one tx_status, and nothing else.
    let calls = t.koios.calls.length;
    let view = await sessions.advance("preprod", 0);
    expect(view.auto).toEqual({ step: "funding", stopping: false, filled: false, approvedMinOut: "902083681" });
    expect(t.koios.calls.slice(calls).map((c) => c.path)).toEqual(["tx_status"]);

    // It lands. Asked again within 15 s, the runner doesn't read.
    funded(t);
    calls = t.koios.calls.length;
    await sessions.advance("preprod", 0);
    expect(t.koios.calls.length).toBe(calls);

    // 15 s on: the order, from a fresh quote, for at least what was approved.
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(t.minswap.calls.map((c) => c.path)).toEqual(["estimate", "estimate", "build-tx"]);
    expect(t.minswap.calls.at(-1)!.body).toMatchObject({
      sender: sessionSwap.address,
      min_amount_out: "902083681",
      estimate: { exclude_protocols: DIRECT_PROTOCOLS },
    });
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(SWAP_TX);
    expect(view.txs.map((x) => [x.kind, !!x.confirmed])).toEqual([
      ["out", true],
      ["swap", false],
    ]);
    expect(view.auto!.step).toBe("ordering");
    // Its page watches the swap: Home's banner still has only the funding.
    expect(await t.session.get(pendingKey("preprod"))).toMatchObject({ kind: "session-out" });

    // The order lands and waits for a batcher.
    ordered(t);
    t.minswap.orders = [ORDER];
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "filling", filled: false });
    expect(t.koios.submitted).toHaveLength(2);

    // Minswap stops listing it before its proceeds show up: still waiting.
    t.minswap.orders = [];
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "filling", filled: false });
    expect(t.koios.submitted).toHaveLength(2);

    // Filled: the batcher spends the order and pays the proceeds, and everything goes back into the private balance.
    t.koios.spent.add(`${SWAP_TX}#0`);
    t.koios.addedToAccounts.push(atSession("aa".repeat(32), 0, "2000000", [[MIN, "906594100"]]));
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    // That run notes the order spent; the next one tells the fill from its own listings and brings it back (chunk 51,
    // r2still#2).
    expect(view.auto).toMatchObject({ step: "filling", filled: false });
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "returning", filled: true });
    expect(view.holding).toMatchObject({ tokens: [{ assetName: "4d494e", quantity: "906594100" }], utxos: 2 });
    expect(t.koios.submitted).toHaveLength(3);
    expect((await t.activity.seedelf("preprod"))[0]).toMatchObject({ kind: "session-back", direction: "in" });

    // The return lands and the account is empty: done, and nothing runs, so the worker's run stops the alarm (runs.ts).
    t.koios.spent.add(`${SWAP_TX}#1`).add(`${"aa".repeat(32)}#0`);
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view).toMatchObject({ stage: "closed", auto: { step: "done" }, holding: { utxos: 0 } });
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap", "back"]);
    expect(await sessions.runAll("preprod")).toBe(false);
    // Only that run stops it, once for every network: runAll leaves it alone.
    expect(runner.on).toBe(true);
  });

  it("takes nothing a stranger pays the account for the fill while its order is still at the DEX's contract", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    await sessions.advance("preprod", 0);
    ordered(t);
    // Minswap hasn't listed the new order yet, and someone sends the account 1 ₳.
    t.koios.addedToAccounts.push(atSession("dd".repeat(32), 0, "1000000"));
    t.clock.now += 15_000;
    let view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "filling", filled: false });
    expect(t.koios.submitted).toHaveLength(2);
    // Asked about the order itself: the swap's output 0, where the batcher finds it.
    expect(t.koios.calls.at(-1)).toMatchObject({ path: "utxo_info", body: { _utxo_refs: [`${SWAP_TX}#0`] } });

    // Filled: the order is spent, and its proceeds come back with the rest, a run after the one that notes it spent
    // (chunk 51, r2still#2).
    t.koios.spent.add(`${SWAP_TX}#0`);
    t.koios.addedToAccounts.push(atSession("aa".repeat(32), 0, "2000000", [[MIN, "906594100"]]));
    t.clock.now += 15_000;
    await sessions.advance("preprod", 0);
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "returning", filled: true });
    expect(t.koios.submitted).toHaveLength(3);
  });

  it("looks at the account before it calls a funding failed: what the funding paid is there, so it goes on", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await started(sessions);
    // A Koios backend whose tx_status never knows the funding, though the account holds what it paid.
    t.koios.confirmations = 1;
    t.koios.missing.add(out.txHash);
    t.koios.addedToAccounts.push(
      atSession(sessionSwap.utxo.tx_hash, sessionSwap.utxo.tx_index, sessionSwap.utxo.value),
      atSession(out.txHash, 1, "5000000"),
    );
    await busy(t, FAILED_AFTER);
    const view = await sessions.advance("preprod", 0);
    expect(view.stage).toBe("open");
    expect(view.txs.map((x) => [x.kind, !!x.confirmed])).toEqual([
      ["out", true],
      ["swap", false],
    ]);
  });

  it("goes on with a funding it found failed once it shows up after all: on a refresh, or Try again", async () => {
    for (const how of ["refresh", "resume"] as const) {
      const t = await unlocked();
      const runner = alarm();
      const sessions = signing(t, runner);
      await started(sessions);
      // Twenty minutes, and the chain has none of it: failed, and the runner leaves it.
      await busy(t, FAILED_AFTER);
      let view = await sessions.advance("preprod", 0);
      expect(view.stage).toBe("failed");
      // Not seen isn't turned away: it may still land, so the page offers Try again.
      expect(view.unsent).toBeUndefined();
      expect(await sessions.runAll("preprod")).toBe(false);
      // Nothing runs, so the worker's run stops the alarm (runs.ts).
      await runner.stop();

      // It lands late.
      funded(t);
      if (how === "refresh") {
        expect((await sessions.list("preprod", true))[0]).toMatchObject({ stage: "open", auto: { step: "ordering" } });
        expect(runner.on).toBe(true);
        view = await sessions.advance("preprod", 0, true);
      } else {
        view = await sessions.resume("preprod", 0);
      }
      expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
    }
  });

  it("looks for a step Koios didn't answer before building it again, and once that copy lands, it's the one", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    await sessions.stop("preprod", 0);
    funded(t);
    // The return goes out, and Koios times out on it: it may be on its way.
    const undo = unanswered(t);
    let view = await sessions.advance("preprod", 0, true);
    undo();
    const first = txIdOf(t.koios.submitted.at(-1)!);
    t.koios.missing.add(first);
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "back"]);

    // Minutes on, it isn't built again: Koios may have it.
    await busy(t, 3 * 60_000);
    await sessions.advance("preprod", 0, true);
    expect(t.koios.submitted).toHaveLength(2);

    // Unseen for 15 minutes: it's built again, from what it spent, free again now (final review sessions-1).
    await busy(t, 13 * 60_000);
    await sessions.advance("preprod", 0, true);
    expect(t.koios.submitted).toHaveLength(3);
    const second = txIdOf(t.koios.submitted.at(-1)!);
    expect(second).not.toBe(first);
    t.koios.missing.add(second);

    // The first lands after all: it's the return, the second can't land, and the session is done.
    t.koios.missing.delete(first);
    t.koios.spent.add(`${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`);
    view = await sessions.advance("preprod", 0, true);
    expect(view.stage).toBe("closed");
    expect(view.txs.map((x) => [x.kind, x.txHash])).toEqual([
      ["out", expect.any(String)],
      ["back", first],
    ]);
  });

  /** Session 0's funding UTxO the recorded swap spends, and its 5 ₳ collateral, as `txhash#index`. */
  const FUNDING = `${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`;
  const COLLATERAL = `${"0c".repeat(32)}#1`;

  /** A running swap, funded with the recorded swap's UTxO and 5 ₳ of collateral, whose order's submit gets a 504 and never reaches a node. */
  async function unanswered504(t: T, sessions: SessionService) {
    await started(sessions);
    funded(t);
    t.koios.addedToAccounts.push(atSession("0c".repeat(32), 1, "5000000"));
    t.koios.missing.add(SWAP_TX);
    const undo = unanswered(t);
    const view = await sessions.advance("preprod", 0);
    undo();
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
  }

  it("builds a swap Koios didn't answer again from the funding it spent, once it's gone unseen (final review sessions-1)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await unanswered504(t, sessions);
    // Unseen for 15 minutes. Minswap builds it again with a later validity, so another id, from the same funding.
    await busy(t, 16 * 60_000);
    t.minswap.swapCbor = swapTx({ ttl: 134_700_000 });
    const view = await sessions.advance("preprod", 0, true);
    expect(view.auto!.paused).toBeUndefined();
    const again = t.koios.submitted.at(-1)!;
    expect(txIdOf(again)).not.toBe(SWAP_TX);
    expect(bodyOutpoints(again, 0)).toEqual([FUNDING]);
  });

  it("brings the funding back when Stop comes while an order Koios didn't answer is unseen, and isn't over while that copy may land (final review sessions-1, sessions-2)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await unanswered504(t, sessions);
    // Stop, five minutes on: it waits for the order, which Koios may have.
    await busy(t, 5 * 60_000);
    await sessions.stop("preprod", 0);
    expect(t.koios.submitted).toHaveLength(2);

    // Unseen for 15 minutes, and Koios knows no order of it: everything comes back, the funding it spent too.
    // Its order is looked for on chain, never in Minswap's list (chunk 24, Step 3).
    await busy(t, 11 * 60_000);
    await sessions.advance("preprod", 0, true);
    expect(t.minswap.calls.map((c) => c.path)).not.toContain("pending-orders");
    expect(t.koios.calls.some((c) => c.path === "utxo_info" && c.body._utxo_refs.includes(`${SWAP_TX}#0`))).toBe(true);
    const back = t.koios.submitted.at(-1)!;
    expect(bodyOutpoints(back, 0)!.sort()).toEqual([FUNDING, COLLATERAL].sort());

    // The return lands. The order's copy is still looked for its two hours: over only after them.
    t.koios.spent.add(FUNDING).add(COLLATERAL);
    let view = await sessions.advance("preprod", 0, true);
    expect(view).toMatchObject({ stage: "open", holding: { utxos: 0 } });
    await busy(t, 2 * 60 * 60_000);
    view = await sessions.advance("preprod", 0, true);
    expect(view.stage).toBe("closed");
  });

  it("isn't over while Koios still lists what a step that never landed spent, though the wallet counts it spent (final review sessions-1)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const now = t.clock.now;
    const done = (kind: string, txHash: string) => ({ kind, txHash, at: now, confirmed: true });
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [done("out", "01".repeat(32)), done("back", "05".repeat(32))],
          swap: { ...ASK, amountOut: "906594100", minAmountOut: "902083681" },
          auto: { approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } }, stopping: now },
        },
      ],
    });
    // A transaction Koios didn't answer spent it, and never landed: it's still at the account. Spent on the wallet's own
    // clock, as every send writes its marks (1.6.0's release review, L4).
    t.koios.addedToAccounts.push(atSession("01".repeat(32), 0, "16000000"));
    await t.wallet.withKeys(() => t.session.set(SESSION_SPENT, { [`${"01".repeat(32)}#0`]: t.clock.now }));
    expect((await sessions.list("preprod", true))[0]!.stage).toBe("open");
    expect((await sessions.advance("preprod", 0, true)).stage).toBe("open");
    // Gone from the account: over.
    t.koios.spent.add(`${"01".repeat(32)}#0`);
    expect((await sessions.advance("preprod", 0, true)).stage).toBe("closed");
  });

  it("takes a swap that went unseen and lands late, with no copy after it, for the step: Stop cancels its order, Try again waits for its fill (final review sessions-2)", async () => {
    for (const how of ["stop", "stop before tx_status shows it", "resume"] as const) {
      const t = await unlocked();
      const sessions = signing(t);
      await started(sessions);
      funded(t);
      t.koios.addedToAccounts.push(atSession("0c".repeat(32), 1, "5000000"));
      // Sent, but tx_status doesn't show it for 16 minutes. Its copy built again spends what the first did,
      // counted spent still: refused, so it pauses.
      t.koios.missing.add(SWAP_TX);
      await sessions.advance("preprod", 0);
      await busy(t, 16 * 60_000);
      let view = await sessions.advance("preprod", 0, true);
      expect(view.auto!.paused).toMatchObject({ why: "refused" });
      const builds = t.minswap.calls.filter((c) => c.path === "build-tx").length;

      // It shows up after all: its order is on chain (tx_status, behind, may not show it yet).
      if (how !== "stop before tx_status shows it") t.koios.missing.delete(SWAP_TX);
      ordered(t);
      if (how !== "resume") {
        view = await sessions.stop("preprod", 0);
        // Its order is cancelled, by the wallet's own cancel, never left at the DEX for a session that's over.
        expect(t.minswap.calls.map((c) => c.path)).not.toContain("cancel-tx");
        expect(bodyOutpoints(t.koios.submitted.at(-1)!, 0)).toContain(`${SWAP_TX}#0`);
        expect(view.txs.map((x) => x.kind)).not.toContain("back");
        expect(view.stage).toBe("open");
      } else {
        view = await sessions.resume("preprod", 0);
        expect(view.auto).toMatchObject({ step: "filling" });
        // Filled: its proceeds come back, with no second order.
        t.koios.spent.add(`${SWAP_TX}#0`);
        t.koios.addedToAccounts.push(atSession("aa".repeat(32), 0, "2000000", [[MIN, "906594100"]]));
        view = await pastSpent(t, sessions);
        expect(view.auto).toMatchObject({ step: "returning", filled: true });
        expect(t.minswap.calls.filter((c) => c.path === "build-tx")).toHaveLength(builds);
      }
    }
  });

  it("is over once a return that went unseen lands late, with no copy after it (final review sessions-2)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    await sessions.stop("preprod", 0);
    funded(t);
    await sessions.advance("preprod", 0, true);
    const back = txIdOf(t.koios.submitted.at(-1)!);
    // tx_status doesn't show it for 16 minutes; its copy built again finds nothing to spend.
    t.koios.missing.add(back);
    await busy(t, 16 * 60_000);
    await sessions.advance("preprod", 0, true);
    expect(t.koios.submitted).toHaveLength(2);
    // It shows up after all: it's the return, and the session is over.
    t.koios.missing.delete(back);
    t.koios.spent.add(FUNDING);
    const view = await sessions.advance("preprod", 0, true);
    expect(view.stage).toBe("closed");
    expect(view.txs.map((x) => [x.kind, x.txHash])).toEqual([
      ["out", expect.any(String)],
      ["back", back],
    ]);
    expect(await sessions.runAll("preprod")).toBe(false);
  });

  it("looks only at the orders of the swap's copy that landed, recorded before it was sent (final review sessions-3)", async () => {
    /** The swap `txHash` landed: its order waits at the DEX's contract (output 0), and its change is at the account. */
    const landed = (t: T, txHash: string) => {
      t.koios.spent.add(FUNDING);
      t.koios.addedToAccounts.push(atSession(txHash, 1, "131585414"), orderRow(txHash, 0, "14000000"));
    };
    /** A batcher fills the order at `txHash`#0, and pays the proceeds. */
    const fill = (t: T, txHash: string) => {
      t.koios.spent.add(`${txHash}#0`);
      t.koios.addedToAccounts.push(atSession("aa".repeat(32), 0, "2000000", [[MIN, "906594100"]]));
    };
    const LATER = swapTx({ ttl: 134_700_000 });
    const later = txIdOf(bytes(LATER));

    // A swap Koios didn't answer that went in: a stranger's 1 ₳ while Minswap lists nothing isn't its fill.
    let t = await unlocked();
    let sessions = signing(t);
    await started(sessions);
    funded(t);
    let undo = unanswered(t);
    await sessions.advance("preprod", 0);
    undo();
    landed(t, SWAP_TX);
    t.koios.addedToAccounts.push(atSession("dd".repeat(32), 0, "1000000"));
    let view = await sessions.advance("preprod", 0, true);
    expect(view.auto).toMatchObject({ step: "filling", filled: false });
    expect(t.koios.submitted).toHaveLength(2);

    // The copy Koios didn't answer lands, after one built again was sent: its fill is taken.
    t = await unlocked();
    sessions = signing(t);
    await started(sessions);
    funded(t);
    t.koios.missing.add(SWAP_TX);
    undo = unanswered(t);
    await sessions.advance("preprod", 0);
    undo();
    await busy(t, 16 * 60_000);
    t.minswap.swapCbor = LATER;
    t.koios.missing.add(later);
    await sessions.advance("preprod", 0, true);
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(later);
    t.koios.missing.delete(SWAP_TX);
    landed(t, SWAP_TX);
    fill(t, SWAP_TX);
    view = await pastSpent(t, sessions);
    expect(view.auto).toMatchObject({ step: "returning", filled: true });
    expect(view.txs.map((x) => [x.kind, x.txHash])).toEqual([
      ["out", expect.any(String)],
      ["swap", SWAP_TX],
      ["back", expect.any(String)],
    ]);

    // The copy built again, which Koios didn't answer, lands instead: its fill is taken.
    t = await unlocked();
    sessions = signing(t);
    await started(sessions);
    funded(t);
    t.koios.missing.add(SWAP_TX);
    await sessions.advance("preprod", 0);
    // Sent cleanly, it's counted spent until a lock: built again after one.
    await busy(t, 16 * 60_000);
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    t.minswap.swapCbor = LATER;
    undo = unanswered(t);
    await sessions.advance("preprod", 0, true);
    undo();
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(later);
    landed(t, later);
    fill(t, later);
    view = await pastSpent(t, sessions);
    expect(view.auto).toMatchObject({ step: "returning", filled: true });
    expect(view.txs.map((x) => [x.kind, x.txHash])).toEqual([
      ["out", expect.any(String)],
      ["swap", later],
      ["back", expect.any(String)],
    ]);
  });

  it("brings back in another return what one couldn't take, and closes without what can't come back", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    await sessions.stop("preprod", 0);
    funded(t);
    // A stranger's junk: three UTxOs of 2^63 − 1 of one token, more together than an output holds, on a
    // little ADA each; and one holding a reference script Koios gives no bytes for, which no transaction takes.
    const junk = `${"ab".repeat(28)}6a756e6b`;
    const most = (2n ** 63n - 1n).toString();
    t.koios.addedToAccounts.push(
      ...["e1", "e2", "e3"].map((h) => atSession(h.repeat(32), 0, "1200000", [[junk, most]])),
      { ...atSession("e4".repeat(32), 0, "3000000"), reference_script: { hash: "cd".repeat(28), size: 900, type: "plutusV3", bytes: null } },
    );

    // The return takes the funding and two of them; the third waits for the next.
    let view = await sessions.advance("preprod", 0, true);
    const first = t.koios.submitted.at(-1)!;
    expect(bodyOutpoints(first, 0)!.sort()).toEqual(
      [`${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`, `${"e1".repeat(32)}#0`, `${"e2".repeat(32)}#0`].sort(),
    );
    expect(view.leftBehind).toEqual([{ txHash: "e4".repeat(32), txIndex: 0, reason: "script", lovelace: "3000000" }]);

    // It lands. The next return is of the third alone: 1.2 ₳ can't pay for its own deposit and fee, so it stays.
    for (const h of [`${sessionSwap.utxo.tx_hash}#${sessionSwap.utxo.tx_index}`, `${"e1".repeat(32)}#0`, `${"e2".repeat(32)}#0`]) {
      t.koios.spent.add(h);
    }
    view = await sessions.advance("preprod", 0, true);
    expect(t.koios.submitted).toHaveLength(2);
    expect(view.auto?.retry).toBeUndefined();
    // Nothing else can come back: the session's over, and says what it left.
    view = await sessions.advance("preprod", 0, true);
    expect(view).toMatchObject({ stage: "closed", holding: { utxos: 0 } });
    expect(view.leftBehind).toEqual([
      { txHash: "e4".repeat(32), txIndex: 0, reason: "script", lovelace: "3000000" },
      { txHash: "e3".repeat(32), txIndex: 0, reason: "fee", lovelace: "1200000" },
    ]);
  });

  // A swap's funding goes only as it was reviewed: on its network, within 10 minutes. On another, it's refused before
  // that network's server is asked whether the review's account is still unused (chunk 51, t1i#6's sibling).
  it("refuses a swap's funding on another network, or past 10 minutes, and sends nothing", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.outBuild("preprod", await sessions.quote("preprod", ASK));
    const asked = t.koios.calls.length;
    await expect(sessions.outSubmit("mainnet", out.txHash)).rejects.toThrow("That payment isn't ready to send.");
    expect(t.koios.calls.length).toBe(asked);
    await busy(t, BUILT_TTL_MS + 1000);
    await expect(sessions.outSubmit("preprod", out.txHash)).rejects.toThrow("That payment was built more than 10 minutes ago.");
    expect(t.koios.submitted).toHaveLength(0);
    expect((await t.store.get<{ sessions: unknown[] }>("sessions.preprod"))?.sessions ?? []).toHaveLength(0);
  });

  it("pauses when the price moved past what was approved, and orders at least that when it's back within it", async () => {
    const t = await unlocked();
    const runner = alarm();
    const sessions = signing(t, runner);
    await started(sessions);
    funded(t);
    t.minswap.estimate = { ...minswapEstimate.estimate, amount_out: "900000000", min_amount_out: "895500000" };
    let view = await sessions.advance("preprod", 0);
    expect(view.auto!.paused).toEqual({ at: t.clock.now, why: "price", amountOut: "900000000" });
    expect(t.minswap.calls.map((c) => c.path)).not.toContain("build-tx");
    // Paused, it waits for the user: the runner leaves it, and the worker's run stops the alarm (runs.ts).
    t.clock.now += 60_000;
    expect(await sessions.runAll("preprod")).toBe(false);
    expect(t.minswap.calls.filter((c) => c.path === "estimate")).toHaveLength(2);
    await runner.stop();

    // Expected above the approved minimum again, though its own minimum is under it: the order asks for the approved one.
    t.minswap.estimate = { ...minswapEstimate.estimate, amount_out: "904000000", min_amount_out: "899960000" };
    view = await sessions.resume("preprod", 0);
    expect(view.auto!.paused).toBeUndefined();
    expect(runner.on).toBe(true);
    expect(t.minswap.calls.at(-1)).toMatchObject({ path: "build-tx", body: { min_amount_out: "902083681" } });
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
  });

  it("pauses rather than sign a swap that pays out more than was funded for it", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const quote = await sessions.quote("preprod", ASK);
    // 14 ₳ funded for the swap: the order's 14 ₳ and its fee are more.
    await started(sessions, { ...quote, fund: { lovelace: "14000000", tokens: [] } });
    funded(t);
    const view = await sessions.advance("preprod", 0);
    expect(view.auto!.paused).toMatchObject({ why: "refused", detail: "it pays out more ADA than was funded for the swap." });
    expect(t.koios.submitted).toHaveLength(1);
  });

  it("pauses rather than sign a swap that pays anyone but the session, an order made out to it, and Minswap's quoted fee", async () => {
    const other = `00${"c4".repeat(28)}${"c5".repeat(28)}`;
    const refused = async (swapCbor: string, quoted?: string) => {
      const t = await unlocked();
      const sessions = signing(t);
      t.minswap.swapCbor = swapCbor;
      if (quoted) t.minswap.estimate = { ...minswapEstimate.estimate, aggregator_fee: quoted };
      await started(sessions);
      funded(t);
      const { paused } = (await sessions.advance("preprod", 0)).auto!;
      // Paused, nothing is signed: only the funding was sent.
      expect(t.koios.submitted).toHaveLength(paused ? 1 : 2);
      return paused?.why === "refused" ? paused.detail : paused;
    };
    // The change to someone else.
    expect(await refused(swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [other, 131_585_414]] }))).toBe(
      "it pays an address that isn't this session's.",
    );
    // The session's key under someone else's staking.
    const franken = `${SESSION_ADDRESS.slice(0, 58)}${"c5".repeat(28)}`;
    expect(await refused(swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [franken, 131_585_414]] }))).toBe(
      "it pays this session's key under someone else's staking part.",
    );
    // An order made out to someone else: the recorded one's, the public account's.
    expect(await refused(swapTx({ datum: builtOutputs(bytes(recordedSwap.cbor))[0]!.datum! }))).toBe(
      "its order isn't for this session.",
    );
    // An order at a contract the wallet can't cancel an order at (chunk 24, Step 3): Stop couldn't bring it back.
    expect(await refused(sessionSwap.swapCbor)).toBe("it places an order the wallet couldn't cancel.");
    // An order under another staking part.
    const staked = `10${ORDER_SCRIPT}${"c5".repeat(28)}`;
    expect(await refused(swapTx({ outputs: [[staked, 14_000_000, ORDER_DATUM], [SESSION_ADDRESS, 131_585_414]] }))).toBe(
      "it pays a contract under someone else's staking part.",
    );

    // Minswap's fee: one more output, ADA alone, no more than the fee approved with the funding, wherever it goes.
    const withFee = swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [other, 1_000_000], [SESSION_ADDRESS, 130_585_414]] });
    expect(await refused(withFee, "1000000")).toBeUndefined();
    expect(await refused(withFee, "999999")).toBe("it pays an address that isn't this session's.");
    expect(await refused(withFee)).toBe("it pays an address that isn't this session's.");
    const contract = `70${"f0".repeat(28)}`;
    const toContract = swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [contract, 1_000_000], [SESSION_ADDRESS, 130_585_414]] });
    expect(await refused(toContract, "1000000")).toBeUndefined();
    expect(await refused(toContract)).toBe("it places an order the wallet couldn't cancel.");
    // No order at all, only the fee: nothing a swap would sign.
    expect(await refused(swapTx({ outputs: [[other, 1_000_000], [SESSION_ADDRESS, 144_585_414]] }), "1000000")).toBe(
      "it places no order.",
    );
    // Eleven wallets, each a key derivation: seconds on a busy machine.
  }, 30_000);

  it("pauses rather than sign a swap that gives ADA to the treasury, which no output shows", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    t.minswap.swapCbor = swapTx({
      outputs: [
        [ORDER_ADDRESS, 14_000_000, ORDER_DATUM],
        [SESSION_ADDRESS, 31_585_414],
      ],
      donation: 100_000_000,
    });
    await started(sessions);
    funded(t);
    const view = await sessions.advance("preprod", 0);
    expect(view.auto!.paused).toMatchObject({ why: "refused", detail: "it gives ADA to the treasury." });
    expect(t.koios.submitted).toHaveLength(1);
  });

  // What Minswap's build carries beside its outputs, none of which needs the session's key, and which no output or
  // funding limit counts: a certificate's or a proposal's deposit, a withdrawal, a vote, a mint or a burn (chunk 51,
  // t1h#1, t1h#5, t1k#5).
  it("pauses rather than sign a swap that stakes, withdraws, votes, proposes, mints or burns", async () => {
    const odd = async (extra: Map<number, Cbor>) => {
      const t = await unlocked();
      const sessions = signing(t);
      t.minswap.swapCbor = swapTx({ extra });
      await started(sessions);
      funded(t);
      const { paused } = (await sessions.advance("preprod", 0)).auto!;
      // Paused, nothing is signed: only the funding was sent.
      expect(t.koios.submitted).toHaveLength(paused ? 1 : 2);
      return paused?.why === "refused" ? paused.detail : paused;
    };
    // CBOR maps keyed by bytes or lists, which the fixture's type doesn't name.
    const map = (entries: Array<[Cbor, Cbor]>) => new Map(entries as Array<[never, Cbor]>) as unknown as Cbor;
    const stranger = bytes("77".repeat(28));
    const script = bytes("5c".repeat(28));
    const STAKING = "it does something with staking or governance.";
    // A stake registration (certificate 0), which needs no signature.
    expect(await odd(new Map([[4, [[0, [0, stranger]]]]]))).toBe(STAKING);
    // A withdrawal from a script's reward account, which needs none either.
    expect(await odd(new Map([[5, map([[bytes(`f0${"5c".repeat(28)}`), 0]])]]))).toBe(STAKING);
    // A DRep script's vote on an action.
    expect(await odd(new Map([[19, map([[[3, script], map([[[bytes("ab".repeat(32)), 0], [1, null]]])]])]]))).toBe(STAKING);
    // A proposal (an info action), whose deposit goes back to a reward account the builder picks.
    const anchor = [{ raw: `71${Buffer.from("https://a.example").toString("hex")}` }, bytes("cd".repeat(32))];
    expect(await odd(new Map([[20, [[100_000_000_000, bytes(`e0${"77".repeat(28)}`), [6], anchor]]]]))).toBe(STAKING);
    // A mint, and a burn.
    const MINTS = "it mints or burns tokens.";
    expect(await odd(new Map([[9, map([[script, map([[bytes("01"), 1]])]])]]))).toBe(MINTS);
    expect(await odd(new Map([[9, map([[script, map([[bytes("01"), { raw: "20" }]])]])]]))).toBe(MINTS);
  }, 120_000);

  // Minswap's fee is one output, ADA alone (chunk 51, t1h#2, t1h#4, t1k#6): a second one, or one carrying a token, is
  // a payment to someone else.
  it("pauses rather than sign a swap that pays Minswap's fee twice, or a token beside it", async () => {
    const refused = async (swapCbor: string) => {
      const t = await unlocked();
      const sessions = signing(t);
      t.minswap.swapCbor = swapCbor;
      t.minswap.estimate = { ...minswapEstimate.estimate, aggregator_fee: "1000000" };
      await started(sessions);
      funded(t);
      const { paused } = (await sessions.advance("preprod", 0)).auto!;
      expect(t.koios.submitted).toHaveLength(paused ? 1 : 2);
      return paused?.why === "refused" ? paused.detail : paused;
    };
    const other = `00${"c4".repeat(28)}${"c5".repeat(28)}`;
    const another = `00${"c6".repeat(28)}${"c5".repeat(28)}`;
    const OTHER = "it pays an address that isn't this session's.";
    expect(
      await refused(swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [other, 1_000_000], [another, 1_000_000], [SESSION_ADDRESS, 129_585_414]] })),
    ).toBe(OTHER);
    expect(
      await refused(swapTx({ outputs: [[ORDER_ADDRESS, 14_000_000, ORDER_DATUM], [other, 1_000_000, undefined, [[MIN, 5]]], [SESSION_ADDRESS, 130_585_414]] })),
    ).toBe(OTHER);
  }, 60_000);

  // What an order swap pays out of the account's tokens is held to what was funded for it (chunk 51, t1h#3, t1k#7):
  // the account may hold more, its address public once funded, and that's the user's.
  it("pauses rather than sign an order that pays out more of a token than was funded, or a token that wasn't", async () => {
    const FUND = "5b".repeat(32);
    const EXTRA = "e1".repeat(32);
    const selling = async (orderTokens: Array<[string, number]>) => {
      const t = await unlocked();
      const sessions = signing(t);
      const now = t.clock.now;
      // Session 0 selling 500 MIN, its funding landed with its 5 ₳ collateral, and 100 MIN someone sent the account.
      await t.store.set("sessions.preprod", {
        next: 1,
        sessions: [
          {
            index: 0,
            ownStake: true,
            createdAt: now,
            txs: [{ kind: "out", txHash: FUND, at: now, confirmed: true }],
            swap: { ...ASK, tokenIn: MIN, tokenOut: "lovelace", amount: "500", amountOut: "1", minAmountOut: "1" },
            auto: {
              approved: {
                minAmountOut: "1",
                fund: { lovelace: "16000000", tokens: [{ policyId: MIN.slice(0, 56), assetName: MIN.slice(56), quantity: "500" }] },
              },
            },
          },
        ],
      });
      t.koios.confirmations = 1;
      t.koios.addedToAccounts.push(
        atSession(FUND, 0, "16000000", [[MIN, "500"]]),
        atSession(FUND, 1, "5000000"),
        atSession(EXTRA, 0, "2000000", [[MIN, "100"]]),
      );
      t.minswap.swapCbor = swapTx({
        inputs: [`${FUND}#0`, `${EXTRA}#0`],
        outputs: [
          [ORDER_ADDRESS, 2_000_000, ORDER_DATUM, orderTokens],
          [SESSION_ADDRESS, 15_794_811],
        ],
      });
      const { paused } = (await sessions.advance("preprod", 0, true)).auto!;
      expect(t.koios.submitted).toHaveLength(paused ? 0 : 1);
      return paused?.why === "refused" ? paused.detail : paused;
    };
    // The 500 MIN funded: signed.
    expect(await selling([[MIN, 500]])).toBeUndefined();
    const MORE = "it pays out tokens that weren't funded for the swap.";
    // 600: the 100 someone sent too.
    expect(await selling([[MIN, 600]])).toBe(MORE);
    // A token the swap wasn't funded with at all.
    expect(await selling([[MIN, 500], [`${"5c".repeat(28)}01`, 1]])).toBe(MORE);
  }, 60_000);

  // The session's key signs the transaction its checks passed, and nothing else (chunk 51, t1h#12): a signer whose
  // summary names another, or a witness set that changes the body, is never sent.
  it("never sends a swap whose signature or witnesses change what was checked", async () => {
    const real = loadTestWasm();
    const failing = async (stood: Partial<ReturnType<typeof loadTestWasm>>) => {
      const t = await unlocked();
      const sessions = signing(t, alarm(), stood);
      await started(sessions);
      funded(t);
      const view = await sessions.advance("preprod", 0);
      // Only the funding was sent, and the step's failure says why.
      expect(t.koios.submitted).toHaveLength(1);
      return view.auto!.retry?.error;
    };
    const signSessionTx = (key: unknown, request: string) => {
      const signed = JSON.parse(real.signSessionTx(key as never, request)) as { summary: { txHash: string } };
      return JSON.stringify({ ...signed, summary: { ...signed.summary, txHash: "00".repeat(32) } });
    };
    expect(await failing({ signSessionTx } as never)).toBe("Signing changed the transaction, so it wasn't sent.");
    // Witnesses put in over another body: Minswap's swap with a later end.
    const attachWitnesses = (_txCbor: string, witnessSet: string) => real.attachWitnesses(swapTx({ ttl: 134_639_866 }), witnessSet);
    expect(await failing({ attachWitnesses } as never)).toBe("Putting the signature in changed the transaction, so it wasn't sent.");
  }, 60_000);

  it("cancels an order with the wallet's own cancel, everything back for a small fee, and pauses rather than sign one with a large fee (chunk 24, Step 3)", async () => {
    // A cancel the builder got wrong, as it would carry it: the checks before signing still hold it. `gift`: what it
    // pays someone else.
    const cancelTx = (fee: number, donation?: number, gift?: number) => {
      const own = bytes(SESSION_ADDRESS);
      const other = new Map<number, Cbor>([[0, bytes(`00${"c4".repeat(28)}${"c5".repeat(28)}`)], [1, gift ?? 0]]);
      const body = new Map<number, Cbor>([
        // The swap's change, and its order at the DEX's contract.
        [0, { tag: 258, of: [[bytes(SWAP_TX), 1], [bytes(SWAP_TX), 0]] }],
        [
          1,
          [new Map<number, Cbor>([[0, own], [1, 131_585_414 + 14_000_000 - fee - (donation ?? 0) - (gift ?? 0)]]), ...(gift ? [other] : [])],
        ],
        [2, fee],
        [3, 134_639_865],
        [13, { tag: 258, of: [[bytes(SWAP_TX), 1]] }],
        [14, { tag: 258, of: [bytes(sessionSwap.keyHash)] }],
        [16, new Map<number, Cbor>([[0, own], [1, 131_585_414 - (fee * 3) / 2]])],
        [17, (fee * 3) / 2],
      ]);
      if (donation) body.set(22, donation);
      const redeemers = new Map<number, Cbor>([[5, [[0, 0, { tag: 122, of: [] }, [500_000, 200_000_000]]]]]);
      return hex(cbor([body, redeemers, true, null]));
    };
    const stopped = async (built?: string) => {
      const t = await unlocked();
      const covers = [`${SWAP_TX}#0`];
      const stood = built === undefined ? {} : { buildOrderCancel: () => JSON.stringify({ txCbor: built, covers, stakeSigns: false }) };
      const sessions = signing(t, alarm(), stood);
      await started(sessions);
      funded(t);
      await sessions.advance("preprod", 0);
      // The order waits at the DEX's contract. Minswap doesn't list it, and isn't asked.
      ordered(t);
      const view = await sessions.stop("preprod", 0);
      return { view, t, sent: t.koios.submitted.length };
    };
    // The wallet's own: the order spent, everything back to the session, its fee under 1 ₳, signed and sent.
    const own = await stopped();
    expect(own.view.auto!.paused).toBeUndefined();
    expect(own.view.txs.map((x) => x.kind)).toEqual(["out", "swap", "cancel"]);
    const cancel = own.t.koios.submitted.at(-1)!;
    expect(bodyOutpoints(cancel, 0)).toContain(`${SWAP_TX}#0`);
    expect(builtOutputs(cancel).map((o) => o.address)).toEqual([SESSION_ADDRESS]);
    expect(own.t.minswap.calls.map((c) => c.path)).not.toContain("cancel-tx");
    // 0.4 ₳ as a builder might set it, all of it back to the session: signed and sent.
    const fine = await stopped(cancelTx(400_000));
    expect(fine.view.auto!.paused).toBeUndefined();
    expect(fine.view.txs.map((x) => x.kind)).toEqual(["out", "swap", "cancel"]);
    // 5 ₳ is more than any cancel takes.
    const costly = await stopped(cancelTx(5_000_000));
    expect(costly.view.auto!.paused).toMatchObject({ why: "refused", detail: "its cancel's fee is more than a cancel takes." });
    expect(costly.sent).toBe(2);
    // So is 13 ₳ of the order's given to the treasury.
    const gift = await stopped(cancelTx(400_000, 13_000_000));
    expect(gift.view.auto!.paused).toMatchObject({ why: "refused", detail: "it gives ADA to the treasury." });
    // And 1 ₳ of it paid to someone else: a cancel pays only the session (release review C04).
    const paysOther = await stopped(cancelTx(400_000, undefined, 1_000_000));
    expect(paysOther.view.auto!.paused).toMatchObject({ why: "refused", detail: "its cancel pays someone other than this session." });
    expect(paysOther.sent).toBe(2);
  });

  it("reads where a swap pays the same way on the order Minswap's aggregator really built", async () => {
    const outputs = builtOutputs(bytes(recordedSwap.cbor));
    // Made out to its sender (the 12-word phrase's public account): its order, output 0, and the change back.
    const wasm = loadTestWasm();
    const reader = (session: string) => (o: BuiltOutput) => dexOrderAt(wasm, "preprod", o.address, o.datum ?? "", session);
    expect(checkOrder(outputs, { address: SENDER, keyHash: SENDER.slice(2, 58) }, 0n, reader(recordedSwap.sender))).toEqual([0]);
    expect(() =>
      checkOrder(outputs, { address: SESSION_ADDRESS, keyHash: sessionSwap.keyHash }, 0n, reader(sessionSwap.address)),
    ).toThrow(Refused);
  });

  it("won't let the user sign a swap the runner wouldn't", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    t.minswap.swapCbor = sessionSwap.swapCbor;
    await started(sessions);
    funded(t);
    await expect(sessions.swapBuild("preprod", 0)).rejects.toThrow("The wallet won't sign what Minswap built: it places an order the wallet couldn't cancel");
  });

  it("has Minswap build Review it myself's swap as the route it asked for again, leaving out the DEX the first put out of place (release review C41)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    // Minswap's best splits across Danogo and Minswap V2; asked again without Danogo, it's Minswap V2 alone.
    const leg = minswapEstimate.estimate.paths[0]![0]!;
    const route = (...paths: string[][]) => ({ paths: paths.map((p) => p.map((protocol) => ({ ...leg, protocol }))) });
    const more = (BigInt(minswapEstimate.estimate.amount_out) * 2n).toString();
    const legged = { ...minswapEstimate.estimate, amount_out: more, ...route(["DanogoCLMMV1"], ["MinswapV2"]) };
    const around = { ...minswapEstimate.estimate, ...route(["MinswapV2"]) };
    const answer = t.minswap.fetch;
    t.minswap.fetch = async (url, init) => {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const left: string[] = body.exclude_protocols ?? body.estimate?.exclude_protocols ?? [];
      t.minswap.estimate = left.includes("DanogoCLMMV1") ? around : legged;
      return answer(url, init);
    };
    t.minswap.calls.length = 0;
    const review = await sessions.swapBuild("preprod", 0);
    const asked = t.minswap.calls.map((c) => [c.path, (c.body?.exclude_protocols ?? c.body?.estimate?.exclude_protocols ?? []).includes("DanogoCLMMV1")]);
    expect(asked).toEqual([
      ["estimate", false],
      ["estimate", true],
      ["build-tx", true],
    ]);
    expect(review.quote!.route).toEqual(["MinswapV2"]);
  });

  it("says in the wallet's words that no order waits once the swap's is filled, and builds no cancel (release review C41)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    const review = await sessions.swapBuild("preprod", 0);
    await sessions.txSubmit("preprod", review.txHash, "swap");
    ordered(t);
    expect(await sessions.orders("preprod", 0)).toHaveLength(1);
    // It fills before Cancel is pressed.
    t.koios.spent.add(`${SWAP_TX}#0`);
    t.koios.addedToAccounts.push(atSession("f1".repeat(32), 0, "2000000", [[MIN, "902083681"]]));
    const before = t.koios.calls.length;
    await expect(sessions.cancelBuild("preprod", 0)).rejects.toThrow(/^No order of this session is waiting: it was filled, or cancelled already\.$/);
    expect(t.koios.calls.slice(before).map((c) => c.path)).not.toContain("epoch_params");
  });

  it("pauses rather than sign a swap that spends UTxOs that aren't the session's, as a DEX swapping against its pools does", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    // The account holds another UTxO than the one Minswap's swap spends.
    t.koios.confirmations = 1;
    t.koios.addedToAccounts.push(atSession("bb".repeat(32), 0, "30000000"));
    const view = await sessions.advance("preprod", 0);
    expect(view.auto!.paused).toMatchObject({ why: "refused", detail: "it spends something that isn't this session's." });
    expect(t.koios.submitted).toHaveLength(1);
  });

  it("carries on in a restarted worker, from what's stored and on chain", async () => {
    const t = await unlocked();
    await started(signing(t));
    funded(t);
    const view = await signing(t).advance("preprod", 0);
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
  });

  it("does nothing while the wallet is locked, and carries on once it's unlocked", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    await t.wallet.lock();
    const before = t.minswap.calls.length;
    await expect(sessions.runAll("preprod")).rejects.toThrow("locked");
    expect(t.minswap.calls).toHaveLength(before);
    await t.wallet.unlock(PASSWORD);
    await sessions.runAll("preprod");
    expect(t.minswap.calls.slice(before).map((c) => c.path)).toEqual(["estimate", "build-tx"]);
  });

  it("sends no step the moment the wallet unlocks: one found then waits a fresh draw inside the unlocked stretch, and goes after (privacy review §3.1)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    // The funding lands while the wallet is locked, and it's unlocked hours later.
    funded(t);
    await t.wallet.lock();
    t.clock.now += 3 * HOUR;
    await t.wallet.unlock(PASSWORD);
    const at = t.clock.now;
    const sent = t.koios.submitted.length;
    await sessions.runAll("preprod", true);
    // The unlock's run reads the session, and sends nothing: Minswap isn't even asked to build the order.
    expect(t.koios.submitted).toHaveLength(sent);
    expect(t.minswap.calls.map((c) => c.path)).not.toContain("build-tx");
    let [view] = await sessions.list("preprod");
    const until = view!.auto!.waitsUntil!;
    // Inside the stretch the unlock keeps the wallet open: 2 minutes on at least, 2 before the 15-minute auto-lock at most.
    expect(until).toBeGreaterThanOrEqual(at + UNLOCK_WAIT_MS[0]);
    expect(until).toBeLessThanOrEqual(at + 13 * 60_000);
    // The alarm's runs, and the page watching it, wait for it.
    await busy(t, 60_000);
    await sessions.runAll("preprod");
    t.clock.now += 20_000;
    await sessions.advance("preprod", 0);
    expect(t.koios.submitted).toHaveLength(sent);
    // Once it's past, the next run places the order, and the wait is done with.
    t.clock.now = until;
    await t.wallet.touch();
    await sessions.runAll("preprod");
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(SWAP_TX);
    [view] = await sessions.list("preprod");
    expect(view!.auto!.waitsUntil).toBeUndefined();
  });

  it("draws a step's wait at one unlock only: locked before it went, it goes at the run after the next unlock's", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    await t.wallet.lock();
    t.clock.now += 3 * HOUR;
    await t.wallet.unlock(PASSWORD);
    const sent = t.koios.submitted.length;
    await sessions.runAll("preprod", true);
    const until = (await sessions.list("preprod"))[0]!.auto!.waitsUntil!;
    // The wallet locks a minute later; hours on, the next unlock doesn't draw it again, nor sends it.
    await busy(t, 60_000);
    await t.wallet.lock();
    t.clock.now += 3 * HOUR;
    await t.wallet.unlock(PASSWORD);
    await sessions.runAll("preprod", true);
    expect(t.koios.submitted).toHaveLength(sent);
    expect((await sessions.list("preprod"))[0]!.auto!.waitsUntil).toBe(until);
    // The run after it places the order.
    await busy(t, 60_000);
    await sessions.runAll("preprod");
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(SWAP_TX);
  });

  it("takes a step at once when the user asks, whatever the wait after the unlock", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    await t.wallet.lock();
    t.clock.now += 3 * HOUR;
    await t.wallet.unlock(PASSWORD);
    await sessions.runAll("preprod", true);
    expect((await sessions.list("preprod"))[0]!.auto!.waitsUntil).toBeDefined();
    // The page's Refresh.
    const view = await sessions.advance("preprod", 0, true);
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(SWAP_TX);
    expect(view.auto!.waitsUntil).toBeUndefined();
  });

  it("waits after a failure and tries again, longer each time", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    const real = t.minswap.fetch;
    t.minswap.fetch = async (url, init) =>
      url.endsWith("/estimate") ? new Response("Rate limit exceeded, retry in 50 seconds", { status: 429 }) : real(url, init);
    let view = await sessions.advance("preprod", 0);
    // Why, as a code the page words, as well as Minswap's refusal in the worker's own words.
    expect(view.auto!.retry).toEqual({
      at: t.clock.now + 30_000,
      error: expect.stringContaining("limiting requests"),
      reason: "minswap-rate-limited",
    });

    // Not before the 30 s are up.
    t.clock.now += 20_000;
    const calls = t.koios.calls.length;
    await sessions.advance("preprod", 0);
    expect(t.koios.calls).toHaveLength(calls);

    // Then again, and after a second failure, a minute.
    t.clock.now += 10_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto!.retry!.at).toBe(t.clock.now + 60_000);

    // Try again, now: it goes on.
    t.minswap.fetch = real;
    view = await sessions.resume("preprod", 0);
    expect(view.auto!.retry).toBeUndefined();
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
  });

  it("records a build Minswap couldn't run by its code, with the transaction it came with beside its words", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    const real = t.minswap.fetch;
    // Minswap's 500 for a swap whose script failed when it ran it: its words, then the whole transaction, as hex
    // (a Danogo pool's on preprod, 2026-10-23).
    const why = "Error evaluating tx: Error: failed script execution Withdraw[0] the validator crashed / exited prematurely";
    t.minswap.fetch = async (url, init) =>
      url.endsWith("/build-tx")
        ? Response.json({ message: `${why} | RawTx: ${t.minswap.swapCbor}` }, { status: 500 })
        : real(url, init);
    const sent = t.koios.submitted.length;
    let view = await sessions.advance("preprod", 0);
    expect(view.auto!.retry).toEqual({
      at: t.clock.now + 30_000,
      error: `Minswap refused it (500): ${why}`,
      reason: "minswap-build-failed",
      cbor: t.minswap.swapCbor,
    });
    // Nothing was signed, so nothing went out.
    expect(t.koios.submitted).toHaveLength(sent);

    // The next failure's words replace it, and the transaction goes with them.
    t.minswap.fetch = async (url, init) => (url.endsWith("/estimate") ? new Response("", { status: 429 }) : real(url, init));
    t.clock.now += 30_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto!.retry).toMatchObject({ reason: "minswap-rate-limited" });
    expect(view.auto!.retry!.cbor).toBeUndefined();
  });

  describe("in the user's language, which the worker speaks too", () => {
    afterEach(async () => {
      await i18n.changeLanguage("en");
    });

    it("records why a step failed as a code, from what failed rather than from its words", async () => {
      await i18n.changeLanguage("es");
      const t = await unlocked();
      const sessions = signing(t);
      await started(sessions);
      funded(t);
      const real = t.minswap.fetch;
      t.minswap.fetch = async (url, init) => (url.endsWith("/estimate") ? new Response("", { status: 429 }) : real(url, init));
      // Minswap's limit, said in Spanish: no English words for the page to match.
      const view = await sessions.advance("preprod", 0);
      expect(view.auto!.retry).toMatchObject({
        error: "Minswap está limitando las peticiones de tu conexión. Espera un minuto y vuelve a intentarlo.",
        reason: "minswap-rate-limited",
      });

      // In Japanese, a refusal that names Koios isn't Koios staying silent: the network answered.
      await i18n.changeLanguage("ja");
      t.minswap.fetch = real;
      t.koios.rejectSubmit = "Koios is down";
      t.clock.now += 60_000;
      const refused = await sessions.advance("preprod", 0);
      expect(refused.auto!.retry).toMatchObject({ error: expect.stringContaining("ネットワーク"), reason: "other" });

      // Koios not answering at all is: three 503s for a read.
      t.koios.rejectSubmit = undefined;
      const answering = t.koios.fetch;
      t.koios.fetch = async (url, init) => (url.includes("/tx_status") ? new Response("", { status: 503 }) : answering(url, init));
      t.clock.now += 5 * 60_000;
      const silent = await sessions.advance("preprod", 0);
      expect(silent.auto!.retry).toMatchObject({ reason: "koios-silent" });
    });

    it("waits for an unlock, and never pauses, when a lock comes as it reads what Minswap built", async () => {
      await i18n.changeLanguage("es");
      const t = await unlocked();
      // A lock out of the keys' turn as the swap is read, worded in Spanish.
      const sessions = signing(t, alarm(), {
        inspectSessionTx: () => {
          throw new WalletLocked(translate("worker.wallet.locked"));
        },
      });
      await started(sessions);
      funded(t);
      const view = await sessions.advance("preprod", 0);
      // Tried again once unlocked, as in English; a pause would wait for the user's Try again, for good.
      expect(view.auto!.paused).toBeUndefined();
      expect(view.auto!.retry).toMatchObject({ error: "La billetera está bloqueada." });
      expect(t.koios.submitted).toHaveLength(1);
    });
  });

  it("builds a step again when Koios never took its transaction and the chain doesn't have it", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    t.koios.rejectSubmit = "Koios is down";
    let view = await sessions.advance("preprod", 0);
    // Recorded before it was sent, and kept, but not shown: the swap isn't placed.
    expect(view.txs.map((x) => x.kind)).toEqual(["out"]);
    expect(view.auto).toMatchObject({ step: "ordering", retry: { error: expect.stringContaining("Koios is down") } });
    // The funding, and the swap Koios refused.
    expect(t.koios.submitted).toHaveLength(2);

    // A minute on, Koios is back but the chain doesn't have it. It may still be on its way, so the runner waits.
    t.koios.rejectSubmit = undefined;
    t.koios.missing.add(SWAP_TX);
    t.clock.now += 60_000;
    await sessions.advance("preprod", 0);
    expect(t.koios.submitted).toHaveLength(2);

    // Two minutes on and still not there: it's built again and sent.
    t.clock.now += 60_000;
    view = await sessions.advance("preprod", 0);
    expect(t.koios.submitted).toHaveLength(3);
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(SWAP_TX);
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "swap"]);
    expect(t.minswap.calls.filter((c) => c.path === "build-tx")).toHaveLength(2);
  });

  it("stops before the order: it waits for the funding, then brings it all back without ordering", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    let view = await sessions.stop("preprod", 0);
    expect(view.auto).toMatchObject({ step: "funding", stopping: true });
    funded(t);
    t.clock.now += 15_000;
    view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "returning", stopping: true, filled: false });
    expect(view.txs.map((x) => x.kind)).toEqual(["out", "back"]);
    // Only the quote was ever asked for.
    expect(t.minswap.calls.map((c) => c.path)).toEqual(["estimate"]);
  });

  it("never cancels an order by itself; Stop cancels it with the wallet's own cancel (chunk 24, Step 3)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    await started(sessions);
    funded(t);
    await sessions.advance("preprod", 0);
    ordered(t);
    const sent = t.koios.submitted.length;

    // Ten minutes on, still not filled: the runner keeps waiting. (Past the 15 minutes auto-lock allows, it would wait for the unlock.)
    t.clock.now += 10 * 60_000;
    let view = await sessions.advance("preprod", 0);
    expect(view.auto).toMatchObject({ step: "filling", stopping: false });
    expect(t.koios.submitted).toHaveLength(sent);

    view = await sessions.stop("preprod", 0);
    expect(view.auto).toMatchObject({ step: "cancelling", stopping: true });
    // Built in the wallet, from the order on chain and its datum Koios gives back by hash: Minswap isn't asked.
    expect(t.minswap.calls.map((c) => c.path)).not.toContain("cancel-tx");
    expect(t.koios.calls.some((c) => c.path === "datum_info")).toBe(true);
    expect(bodyOutpoints(t.koios.submitted.at(-1)!, 0)).toContain(`${SWAP_TX}#0`);
  });
});

describe("bring everything back", () => {
  it("returns each session that holds something in its own transaction, and says why it left out the rest", async () => {
    const t = await unlocked();
    const { wasm } = t.deps;
    const at = await t.wallet.withKeys((k) =>
      [0, 1, 2, 3].map((i) => ({ address: k.oneTime.address(wasm.Network.Preprod, i), keyHash: k.oneTime.keyHash(i) })),
    );
    const now = t.clock.now;
    const out = (n: number) => ({ kind: "out", txHash: String(n).repeat(64), at: now, confirmed: true });
    await t.store.set("sessions.preprod", {
      next: 4,
      sessions: [
        { index: 0, ownStake: true, createdAt: now, txs: [out(1)], site: { origin: "https://a.example" } },
        { index: 1, ownStake: true, createdAt: now, txs: [out(2)], site: { origin: "https://b.example" } },
        {
          index: 2,
          ownStake: true,
          createdAt: now,
          txs: [out(3)],
          swap: { ...ASK, amountOut: "906594100", minAmountOut: "902083681" },
          auto: { approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } } },
        },
        { index: 3, ownStake: true, createdAt: now, txs: [out(4)], site: { origin: "https://c.example" } },
      ],
    });
    const held = (i: number, tx: string, value: string) => ({
      ...atSession(tx, 0, value),
      address: at[i]!.address,
      payment_cred: at[i]!.keyHash,
    });
    t.koios.addedToAccounts.push(
      held(0, "a0".repeat(32), "20000000"),
      held(2, "a2".repeat(32), "9000000"),
      held(3, "a3".repeat(32), "7000000"),
    );

    // Sessions 0 and 3 hold something; 1 holds nothing, and 2 is a swap that brings itself back.
    const { returns, skipped } = await t.sessions.claimBuild("preprod", [0, 1, 2, 3]);
    expect(returns.map((r) => [r.index, r.inputs])).toEqual([
      [0, 1],
      [3, 1],
    ]);
    expect(skipped).toEqual([
      { index: 1, reason: "It holds nothing." },
      { index: 2, reason: "A swap that runs itself comes back by itself." },
    ]);

    // Sent one after another, each its own transaction: never one spending several sessions together.
    const { sent, failed } = await t.sessions.claimSubmit("preprod", returns.map((r) => r.txHash));
    expect(failed).toEqual([]);
    expect(sent.map((x) => x.index)).toEqual([0, 3]);
    expect(t.koios.submitted.map((b) => txIdOf(b))).toEqual(returns.map((r) => r.txHash));
    const views = await t.sessions.list("preprod");
    expect(views.find((v) => v.index === 0)!.txs.map((x) => x.kind)).toEqual(["out", "back"]);
    expect(views.find((v) => v.index === 3)!.stage).toBe("returning");
    // Sent once: asked again, there's nothing ready.
    await expect(t.sessions.claimSubmit("preprod", returns.map((r) => r.txHash))).rejects.toThrow("aren't ready to send");
  });

  // Its returns go within 10 minutes of their review, or none goes: one whose inputs moved since is refused by the node,
  // and the rest would still go, one after another (chunk 51, t1l#14).
  it("sends none of the returns its review built more than 10 minutes before", async () => {
    const t = await unlocked();
    const { wasm } = t.deps;
    const at = await t.wallet.withKeys((k) => ({ address: k.oneTime.address(wasm.Network.Preprod, 0), keyHash: k.oneTime.keyHash(0) }));
    const now = t.clock.now;
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [{ kind: "out", txHash: "1".repeat(64), at: now, confirmed: true }],
          site: { origin: "https://a.example" },
        },
      ],
    });
    t.koios.addedToAccounts.push({ ...atSession("a0".repeat(32), 0, "20000000"), address: at.address, payment_cred: at.keyHash });
    const { returns } = await t.sessions.claimBuild("preprod", [0]);
    expect(returns).toHaveLength(1);
    await busy(t, BUILT_TTL_MS + 1000);
    await expect(t.sessions.claimSubmit("preprod", returns.map((r) => r.txHash))).rejects.toThrow(
      "Those returns were built more than 10 minutes ago. Review them again.",
    );
    expect(t.koios.submitted).toHaveLength(0);
  });

  it("leaves out a swap sent by hand while its order waits, says why, and takes it once the order is spent (release review C41)", async () => {
    const t = await unlocked();
    const now = t.clock.now;
    // A swap from before swaps ran themselves (no `auto`), sent by hand: its order recorded with it.
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [
            { kind: "out", txHash: "01".repeat(32), at: now, confirmed: true },
            { kind: "swap", txHash: SWAP_TX, at: now, confirmed: true, orders: [`${SWAP_TX}#0`] },
          ],
          swap: { ...ASK, amountOut: "906594100", minAmountOut: "902083681" },
        },
      ],
    });
    // Its order waits at the DEX; its change is at the account.
    t.koios.addedToAccounts.push(atSession(SWAP_TX, 1, "131585414"), orderRow(SWAP_TX, 0, "14000000"));
    const first = await t.sessions.claimBuild("preprod", [0]);
    expect(first.returns).toEqual([]);
    expect(first.skipped).toEqual([{ index: 0, reason: "An order of this session is still waiting." }]);
    // Filled: it comes back, the proceeds with the change.
    t.koios.spent.add(`${SWAP_TX}#0`);
    t.koios.addedToAccounts.push(atSession("f1".repeat(32), 0, "2000000", [[MIN, "902083681"]]));
    const again = await t.sessions.claimBuild("preprod", [0]);
    expect(again.skipped).toEqual([]);
    expect(again.returns.map((r) => [r.index, r.inputs])).toEqual([[0, 2]]);
  });
});

describe("disconnecting a site's session", () => {
  const ORIGIN = "https://a.example";

  it("waits for its funding, and its return, to reach the chain, and for the account to be empty as Koios lists it", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.siteOutBuild("preprod", ORIGIN, "15000000", []);
    await sessions.siteOutSubmit("preprod", out.txHash, ORIGIN);
    // Sent, and not on chain yet: the account reads empty, but the funding may land any moment.
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("hasn't reached the chain yet");

    // It lands: the account holds it.
    t.koios.confirmations = 1;
    t.koios.addedToAccounts.push(atSession("a0".repeat(32), 0, "15000000"), atSession("a1".repeat(32), 1, "5000000"));
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("Bring it back first");

    // Brought back: the page shows it holding nothing, since the wallet spent it, but the return isn't on chain.
    const back = await sessions.backBuild("preprod", 0);
    await sessions.backSubmit("preprod", back.txHash);
    t.koios.missing.add(back.txHash);
    expect((await sessions.list("preprod", true))[0]).toMatchObject({ stage: "returning", holding: { utxos: 0 } });
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("hasn't reached the chain yet");
    // Twenty minutes on it still isn't, and never will be: what it spent is still at the account.
    await busy(t, FAILED_AFTER);
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("Bring it back first");

    // A return that lands empties it: disconnected, for good. Its record goes, and the site's origin with it (privacy review §3.12);
    // its index isn't used again.
    t.koios.missing.clear();
    t.koios.addedToAccounts.splice(0);
    fundingSpent(t);
    await sessions.disconnect("preprod", 0);
    expect(await sessions.list("preprod")).toEqual([]);
    expect(await t.store.get("sessions.preprod")).toEqual({ next: 1, sessions: [] });
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("no such session");
  });

  it("waits for a funding the wallet's watch still sends, or took lately, whatever the 20 minutes since it was first sent say (final review sessions-6)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.siteOutBuild("preprod", ORIGIN, "15000000", []);
    // Koios takes 20 s, then doesn't answer: the watch has it as maybe sent, from then.
    const real = t.koios.fetch;
    t.koios.fetch = async (url, init) => {
      if (!url.endsWith("/submittx")) return real(url, init);
      t.clock.now += 20_000;
      return new Response("upstream request timeout", { status: 504 });
    };
    await expect(sessions.siteOutSubmit("preprod", out.txHash, ORIGIN)).resolves.toMatchObject({ pending: { maybeSent: true } });
    t.koios.fetch = real;
    t.koios.missing.add(out.txHash);

    // Twenty minutes since the session recorded it: the watch still sends it, so it may land yet.
    await busy(t, FAILED_AFTER - 20_000);
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("hasn't reached the chain yet");
    // A lock wipes the watch until it's put back: its sealed copy still says so.
    await t.wallet.lock();
    await t.wallet.unlock(PASSWORD);
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("hasn't reached the chain yet");

    // The watch sends it again, two minutes after the unlock, and Koios takes it: sent a minute ago, it may still land.
    await t.pending.pending("preprod");
    await busy(t, 2 * 60_000);
    await t.pending.pending("preprod");
    expect(await t.session.get(pendingKey("preprod"))).toMatchObject({ txHash: out.txHash, submittedAt: t.clock.now });
    await busy(t, 60_000);
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("hasn't reached the chain yet");

    // Twenty minutes after that, still not on chain, and Koios knows nothing of it: it may still land, or a
    // backend behind it may be the one answering, until two hours after it was sent (final review F13).
    await busy(t, FAILED_AFTER);
    await expect(sessions.disconnect("preprod", 0)).rejects.toThrow("The chain hasn't shown this session's funding");
    // Then it never went, and the empty session ends, its record gone.
    await busy(t, 2 * 60 * 60_000);
    await sessions.disconnect("preprod", 0);
    expect(await t.store.get("sessions.preprod")).toEqual({ next: 1, sessions: [] });
  });

  it("forgets no swap whose funding the wallet's watch still sends (final review sessions-6)", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const out = await sessions.outBuild("preprod", await sessions.quote("preprod", ASK));
    const undo = unanswered(t);
    await sessions.outSubmit("preprod", out.txHash);
    undo();
    t.koios.missing.add(out.txHash);
    // Twenty minutes on, the runner finds it never funded; the watch, which hasn't looked since, still sends it.
    await busy(t, FAILED_AFTER);
    expect((await sessions.advance("preprod", 0)).stage).toBe("failed");
    await expect(sessions.forget("preprod", 0)).rejects.toThrow("Its funding may still reach the chain");
    // The watch lets it go, unseen: now it's forgotten.
    await t.pending.pending("preprod");
    expect(await t.session.get(pendingKey("preprod"))).toBeUndefined();
    expect(await sessions.forget("preprod", 0)).toEqual([]);
  });

  it("waits for its return's chain through Lovejoin, and doesn't wait for what no return takes", async () => {
    const t = await returning("0f".repeat(32));
    // The chain's rest is being sent between the runner's steps.
    const chain = `${SESSION_CHAIN_PREFIX}preprod.0`;
    await t.wallet.withKeys(() => t.session.set(chain, { txs: [], next: 0, flying: [], index: 0, kept: SESSION_BACK, summary: {} }));
    await expect(t.sessions.disconnect("preprod", 0)).rejects.toThrow("still being sent");
    await t.wallet.withKeys(() => t.session.remove(chain));

    // Brought back, but for a stranger's UTxO holding a reference script no transaction of the wallet's takes.
    t.koios.addedToAccounts.push({
      ...atSession("e4".repeat(32), 0, "3000000"),
      reference_script: { hash: "cd".repeat(28), size: 900, type: "plutusV3", bytes: null },
    });
    const back = await t.sessions.backBuild("preprod", 0);
    expect(back.inputs).toBe(2);
    await t.sessions.backSubmit("preprod", back.txHash);
    t.koios.confirmations = 1;
    t.koios.spent.add(`${"a0".repeat(32)}#0`).add(`${"a1".repeat(32)}#1`);
    const [view] = await t.sessions.list("preprod", true);
    expect(view).toMatchObject({ stage: "open", holding: { utxos: 0 } });
    expect(view!.leftBehind).toEqual([{ txHash: "e4".repeat(32), txIndex: 0, reason: "script", lovelace: "3000000" }]);
    await t.sessions.disconnect("preprod", 0);
    // Its record stays, closed, to point to what's left at its account.
    expect((await t.sessions.list("preprod"))[0]!.stage).toBe("closed");
  });
});

describe("a return kept for Send", () => {
  it("isn't cleared by the runner bringing another session back", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const net = t.deps.wasm.Network.Preprod;
    const one = await t.wallet.withKeys((k) => ({ address: k.oneTime.address(net, 1), keyHash: k.oneTime.keyHash(1) }));
    const now = t.clock.now;
    const out = (n: number) => ({ kind: "out", txHash: String(n).repeat(64), at: now, confirmed: true });
    await t.store.set("sessions.preprod", {
      next: 2,
      sessions: [
        { index: 0, ownStake: true, createdAt: now, txs: [out(1)], site: { origin: "https://a.example" } },
        {
          index: 1,
          ownStake: true,
          createdAt: now,
          txs: [out(2)],
          swap: { ...ASK, amountOut: "906594100", minAmountOut: "902083681" },
          auto: { approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } }, stopping: now },
        },
      ],
    });
    t.koios.addedToAccounts.push(atSession("a0".repeat(32), 0, "12000000"), {
      ...atSession("b0".repeat(32), 0, "16000000"),
      address: one.address,
      payment_cred: one.keyHash,
    });

    // The user reviews Bring it back for the site's session; meanwhile the runner brings the stopped swap back.
    const back = await sessions.backBuild("preprod", 0);
    await sessions.advance("preprod", 1, true);
    expect((await sessions.list("preprod")).find((v) => v.index === 1)!.txs.map((x) => x.kind)).toEqual(["out", "back"]);
    // The user's Send still sends what they reviewed.
    await expect(sessions.backSubmit("preprod", back.txHash)).resolves.toMatchObject({ txHash: back.txHash });
    expect(t.koios.submitted.map(txIdOf).at(-1)).toBe(back.txHash);
  });

  // Sent only as reviewed: on its network, within 10 minutes (chunk 51, t1i#6's and t1i#7's sibling).
  it("is never sent on another network, nor past 10 minutes", async () => {
    const t = await unlocked();
    const sessions = signing(t);
    const now = t.clock.now;
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [{ kind: "out", txHash: "1".repeat(64), at: now, confirmed: true }],
          site: { origin: "https://a.example" },
        },
      ],
    });
    t.koios.addedToAccounts.push(atSession("a0".repeat(32), 0, "12000000"));
    const back = await sessions.backBuild("preprod", 0);
    await expect(sessions.backSubmit("mainnet", back.txHash)).rejects.toThrow("That return isn't ready to send.");
    await busy(t, BUILT_TTL_MS + 1000);
    await expect(sessions.backSubmit("preprod", back.txHash)).rejects.toThrow("That return was built more than 10 minutes ago.");
    expect(t.koios.submitted).toHaveLength(0);
  });
});

/** Session 0, a site's, whose funding made `change` (a UTxO of the private balance), holding 12 ₳ and its 5 ₳ collateral. */
async function returning(change: string) {
  const t = await unlocked();
  const now = t.clock.now;
  await t.store.set("sessions.preprod", {
    next: 1,
    sessions: [
      {
        index: 0,
        ownStake: true,
        createdAt: now,
        txs: [{ kind: "out", txHash: change, at: now, confirmed: true }],
        site: { origin: "https://a.example" },
      },
    ],
  });
  t.koios.addedToAccounts.push(atSession("a0".repeat(32), 0, "12000000"), atSession("a1".repeat(32), 1, "5000000"));
  return t;
}

describe("a session's return", () => {
  const hex = (h: string) => Uint8Array.from(Buffer.from(h, "hex"));

  it("brings back only key outputs and lets the site disconnect when a script shares the hash", async () => {
    const t = await returning("0f".repeat(32));
    t.koios.addedToAccounts.push({
      ...atSession("a2".repeat(32), 0, "5000000"),
      address: preprodScriptAddress(sessionSwap.keyHash),
    });
    const back = await t.sessions.backBuild("preprod", 0);
    expect(BigInt(back.lovelace) + BigInt(back.fee)).toBe(17_000_000n);
    const kept = (await t.session.get<{ txCbor: string }>(SESSION_BACK))!;
    const inputs = [`${"a0".repeat(32)}#0`, `${"a1".repeat(32)}#1`];
    expect(bodyOutpoints(hex(kept.txCbor), 0)!.sort()).toEqual(inputs);
    const claim = await t.sessions.claimBuild("preprod", [0]);
    expect(claim.returns).toMatchObject([{ index: 0, inputs: 2 }]);
    const [view] = await t.sessions.list("preprod", true);
    expect(view!.holding).toMatchObject({ lovelace: "17000000", utxos: 2 });
    for (const input of inputs) t.koios.spent.add(input);
    await t.sessions.disconnect("preprod", 0);
    expect(await t.sessions.list("preprod")).toEqual([]);
  });

  it("merges into the Seedelf UTxO its funding made, under the session's own collateral, signed by its key alone", async () => {
    const change = ownedUtxos[0]!;
    const t = await returning(change.tx_hash);
    const back = await t.sessions.backBuild("preprod", 0);
    expect(back).toMatchObject({ index: 0, inputs: 2, merged: 1 });
    // What the private balance gains is the account's 17 ₳, less the fee.
    expect(BigInt(back.lovelace) + BigInt(back.fee)).toBe(17_000_000n);
    // Merging is a Seedelf spend, the dearest of a session's own transactions (0.23009 ₳ at preprod's parameters):
    // still under what the reviews say a return costs before it's built (ui/swap.ts, blind test §9.8).
    expect(BigInt(back.fee)).toBeLessThanOrEqual(SESSION_FEE_ESTIMATE);

    const kept = (await t.wallet.withKeys(() => t.session.get<{ txCbor: string }>(SESSION_BACK)))!;
    const bytes = hex(kept.txCbor);
    expect(bodyOutpoints(bytes, 0)!.sort()).toEqual(
      [`${change.tx_hash}#${change.tx_index}`, `${"a0".repeat(32)}#0`, `${"a1".repeat(32)}#1`].sort(),
    );
    expect(bodyOutpoints(bytes, 13)).toEqual([`${"a1".repeat(32)}#1`]);
    // No giveme.my: the session's collateral is enough, and nothing else signs.
    expect(t.collateral.asked).toEqual([]);

    await t.sessions.backSubmit("preprod", back.txHash);
    expect(txIdOf(t.koios.submitted.at(-1)!)).toBe(back.txHash);
  });

  it("makes new UTxOs when the funding's change isn't in the private balance anymore", async () => {
    const t = await returning("0f".repeat(32));
    const back = await t.sessions.backBuild("preprod", 0);
    expect(back.merged).toBe(0);
    const kept = (await t.wallet.withKeys(() => t.session.get<{ txCbor: string }>(SESSION_BACK)))!;
    expect(bodyOutpoints(hex(kept.txCbor), 0)).toHaveLength(2);
    expect(bodyOutpoints(hex(kept.txCbor), 13)).toBeUndefined();
  });
});
