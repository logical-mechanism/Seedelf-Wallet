// Chunk 34's 34e in the worker: a return's tokens through their own pools
// beside its ADA's (§7, one deposit and one chain), Change on its review, a
// swap's fill and approval, the swap's funding for its token's boxes (the
// owner's call, 2026-10-18), and D3's four boxes a mix with its fallback to
// three. With the real WebAssembly, Lovejoin v2's 5 ₳ pool (v2-pools.ts:
// where a return's ADA goes since chunk 44, the classic pool retired), PR
// #163's preprod token pool on v2's scripts (2 ₳ and LJTEST a box), and a MIN
// pool the wallet's own start makes, as any standard pool is made.
import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { bodyOutpoints, MAX_DEPTH, txInputs } from "../src/background/cbor";
import { Collateral } from "../src/background/collateral";
import { handle, SWITCH_AT_STAKE, type Context } from "../src/background/handlers";
import { KoiosError, type KoiosUtxo } from "../src/background/koios";
import {
  CHAIN_CUT,
  CHAIN_WINDOW,
  CHAIN_WINDOW_FOUR,
  evaluable,
  LANDING_MS,
  LovejoinService,
  poolChoice,
  pumpChain,
  SESSION_LOVEJOIN_SENDING,
  TAIL_KEEP_MS,
  TAIL_OFFER_MS,
  wayOver,
  withinDepth,
  type ChainProgress,
  type LovejoinChain,
  type PoolRef,
} from "../src/background/lovejoin";
import { LovejoinLaunchService } from "../src/background/lovejoin-launch";
import { HOLDER, LOVEJOIN_NFT } from "../src/background/lovejoin-pools";
import { Minswap } from "../src/background/minswap";
import { READ_EVERY_MS, SESSION_BACK, SESSION_CHAIN_PREFIX, SessionService, wayOf } from "../src/background/sessions";
import { BUILT_TTL_MS } from "../src/background/script-spend";
import { SESSION_RESERVED_PREFIX, SESSION_SPENT } from "../src/background/spent";
import { t as tr } from "../src/i18n";
import { NETWORKS } from "../src/networks";
import type { LovejoinDelay } from "../src/shared/preferences";
import tokenList from "../src/tokens/list.json";
import { reviewAfterSkip } from "../src/ui/components/LovejoinReturn";
import { bech32 } from "./fixtures/bech32";
import { txIdOf } from "./fixtures/cbor";
import { busyFor, koiosPreprod, loadTestWasm, minswapEstimate, ownedUtxos, sessionSwap, testBalances, vectors } from "./fakes";
import { ASK, orderRow, SWAP_TX } from "./swap-session";
import { ADA, ADA_POOL, ADA_ROWS, ADA_VIEW, ownDatum } from "./v2-pools";

const PASSWORD = "correct horse battery";
const PHRASE = (vectors("cardano_account.json") as Array<{ account: number; phrase: string }>).find(
  (v) => v.account === 0 && v.phrase.split(" ").length === 12,
)!.phrase;

/** Real chains are built and measured in WebAssembly: seconds each, more on CI. */
const SLOW = { timeout: 180_000 };

/** 20 boxes from Lovejoin's classic preprod pool, as Koios lists them (2026-09-25): each box below is made from one. */
const POOL = (JSON.parse(readFileSync(new URL("./fixtures/lovejoin-pool-preprod.json", import.meta.url), "utf8")) as { pool: KoiosUtxo[] }).pool;
/** The 5 ₳ pool's 20 strangers' boxes, which a return's ADA and a tile's mix draw from (chunk 44). */
const ADA_BOXES = new Set(ADA_ROWS.map((u) => `${u.tx_hash}#${u.tx_index}`));

/**
 * PR #163's token pool on preprod, launched on v2's scripts (wasm/tests/fixtures): its 8131b1d twin, of the same id,
 * is retired and takes no box (chunk 44).
 */
const FOUND = JSON.parse(readFileSync(new URL("../../wasm/tests/fixtures/lovejoin-v2-token-pool-preprod.json", import.meta.url), "utf8")) as {
  seed: { txHash: string; txIndex: number };
  reference: KoiosUtxo;
  scripts: KoiosUtxo[];
};
const TOKEN_POOL: PoolRef = { reference: FOUND.reference, seed: FOUND.seed, scripts: FOUND.scripts };
const VIEW = JSON.parse(loadTestWasm().lovejoinVerifyPool(JSON.stringify({ network: "preprod", pool: TOKEN_POOL }))) as {
  id: string;
  mixBoxHash: string;
  token: { policyId: string; assetName: string; quantity: string };
};
const TOKEN = VIEW.id;
const Q = BigInt(VIEW.token.quantity);
const LJTEST = VIEW.token.policyId + VIEW.token.assetName;

/** MIN, on preprod's token list, which the recorded swap gets. */
const MIN = tokenList.preprod.find((x) => x.ticker === "MIN")!;
const MIN_UNIT = MIN.policy + MIN.name;
/** A MIN pool's box: 4.5 ₳ and 900 MIN, so the recorded swap's least (902.08 MIN) makes one. */
const MIN_Q = 900_000_000n;

/** Ogmios's answer when the network measures no more than a transaction declares. */
const AGREES = { jsonrpc: "2.0", method: "evaluateTransaction", result: [] };

type T = ReturnType<typeof testBalances>;

async function wallet(): Promise<T> {
  const t = testBalances();
  await t.wallet.create(PHRASE, PASSWORD);
  t.koios.evaluation = AGREES;
  // A slot in preprod's Shelley era, for what the account signs (lovejoin-flows.test.ts).
  t.koios.tip = 110_000_000;
  t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
  return t;
}

/** Lovejoin reading the classic pool and `pools`, giveme.my's witness stood in for; `extra`, deps beside them. */
function pooled(t: T, pools: PoolRef[], extra: Partial<ConstructorParameters<typeof LovejoinService>[0]> = {}): LovejoinService {
  const wasm = loadTestWasm();
  return new LovejoinService({
    ...t.deps,
    wasm: {
      ...wasm,
      finishLovejoinWithdraw: (request: string) => {
        const { txCbor } = JSON.parse(request) as { txCbor: string };
        return JSON.stringify({ txCbor, txHash: txIdOf(Uint8Array.from(Buffer.from(txCbor, "hex"))) });
      },
    } as typeof wasm,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    store: t.store,
    pools: async () => pools,
    random: () => 0.5,
    ...extra,
  });
}

/** The sessions over `lj`, giveme.my and the one-time key's signatures stood in for; `extra`, WebAssembly's calls changed. */
function runner(t: T, lj: LovejoinService, extra: Partial<ReturnType<typeof loadTestWasm>> = {}): SessionService {
  const wasm = loadTestWasm();
  return new SessionService({
    ...t.deps,
    wasm: {
      ...wasm,
      signScriptSpend: (_key: unknown, request: string) => {
        const { txCbor } = JSON.parse(request) as { txCbor: string };
        return JSON.stringify({ txCbor, txHash: txIdOf(Uint8Array.from(Buffer.from(txCbor, "hex"))) });
      },
      ...extra,
    } as typeof wasm,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    store: t.store,
    minswap: () => new Minswap("https://aggr.monorepo-testnet-preprod.minswap.org/aggregator", t.minswap.fetch),
    lovejoin: lj,
    sleep: async () => undefined,
  });
}

const asset = (unit: string, quantity: bigint) => ({ policy_id: unit.slice(0, 56), asset_name: unit.slice(56), quantity: quantity.toString() });

/** A UTxO at session 0's account, as Koios lists it. */
function atSession(tx_hash: string, tx_index: number, value: string, assets: Array<ReturnType<typeof asset>> = []): KoiosUtxo {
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
    asset_list: assets.map((a) => ({ ...a, decimals: 0, fingerprint: "asset1test" })) as never,
  } as KoiosUtxo;
}

/** One of the recorded public account's UTxOs, made again as `tx`'s with `value`. */
function atAccount(tx: string, value: string): KoiosUtxo {
  const [first] = Object.values(koiosPreprod.accounts)[0]!.account_utxos.filter((u) => BigInt(u.value) > 1_000_000_000n);
  return { ...first!, tx_hash: tx.repeat(32), tx_index: 0, value, asset_list: [] };
}

/** A stranger's register datum. */
function strangerDatum(n: number): string {
  const wasm = loadTestWasm();
  // A canonical scalar whichever way its bytes are read: 0x01 at both ends.
  const stranger = wasm.SeedelfKey.fromHex(`01${n.toString(16).padStart(2, "0")}${"01".repeat(30)}`);
  const bytes = Buffer.from(wasm.registerToDatum(wasm.rerandomize(stranger.baseRegister()))).toString("hex");
  stranger.free();
  return bytes;
}

/** `n` strangers' boxes at `mixBox`, each holding `lovelace` and `token`. */
function strangers(t: T, mixBox: string, n: number, first: number, lovelace: string, token?: ReturnType<typeof asset>): KoiosUtxo[] {
  const address = bech32("addr_test", Uint8Array.from([0x70, ...Buffer.from(mixBox, "hex")]));
  return Array.from({ length: n }, (_, i) => {
    const tx = (first + i).toString(16).padStart(2, "0").repeat(32);
    t.koios.txSpends.set(tx, [{ payment_addr: { bech32: address, cred: mixBox } }]);
    return {
      ...POOL[0]!,
      tx_hash: tx,
      tx_index: 0,
      address,
      payment_cred: mixBox,
      value: lovelace,
      datum_hash: null,
      inline_datum: { bytes: strangerDatum(first + i), value: {} },
      asset_list: token ? [{ ...token, decimals: 0, fingerprint: "asset1test" } as never] : [],
    } as KoiosUtxo;
  });
}

/** Session 0, a site's, its funding `OUT` its own transaction. */
const OUT = "ab".repeat(32);
async function siteSession(t: T): Promise<void> {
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
}

/** A price of a byte at which a 4.5 ₳ MIN box still meets its minimum (3.87 ₳ at 11,000) but can't pay its own way back. */
const STUCK_MIN = "12300";

type Kept = { chain?: Array<{ kind: string; txCbor: string; txHash: string; tail?: true }> };
const kept = async (t: T) => (await t.wallet.withKeys(() => t.session.get<Kept>(SESSION_BACK)))!;

type Sealed = {
  chains: Array<{ id: string; pools?: Record<string, number>; leaves: Array<{ pool?: string }>; width?: 4 }>;
};
const sealed = async (t: T) => (await t.store.get<Sealed>("lovejoin.preprod"))!;

describe("a return's tokens through their own pools (chunk 34's §7)", SLOW, () => {
  it("deposits the token's boxes beside the ADA's in one transaction, and mixes each box in its own pool", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    const sessions = runner(t, lj);
    await siteSession(t);
    // Its own funding left two boxes' worth of LJTEST, 40 ₳, and its collateral.
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    // The token's two boxes first, paid for first, then the ADA's from what they leave, in the 5 ₳ pool (chunk 44).
    expect(review.lovejoin?.parts?.[0]).toEqual({ pool: TOKEN, boxes: 2 });
    expect(review.lovejoin?.parts?.[1]?.pool).toBe(ADA);
    expect(review.lovejoin!.parts![1]!.boxes).toBeGreaterThanOrEqual(1);
    expect(review.lovejoin!.boxes).toBe(2 + review.lovejoin!.parts![1]!.boxes);
    // Its 2 ₳ box is under S0d's least: what comes back can't pay out part of itself alone, said (chunk 51, gap-g5#1).
    expect(review.lovejoin?.ways).toEqual([
      { policyId: VIEW.token.policyId, assetName: VIEW.token.assetName, pool: TOKEN, quantity: Q.toString(), boxes: 2, pools: [TOKEN], cantPayPart: true },
    ]);
    // One deposit spends the token; each mix spends its own pool's boxes alone. Its collateral's deposit and mix go
    // last, into the 5 ₳ pool too, now shown (chunk 44).
    const chain = (await kept(t)).chain!;
    const [deposit, ...rest] = chain;
    expect(deposit!.kind).toBe("deposit");
    expect(txInputs(Buffer.from(deposit!.txCbor, "hex"))).toContain(`${OUT}#0`);
    expect(chain.slice(-3).map((tx) => [tx.kind, !!tx.tail])).toEqual([
      ["deposit", true],
      ["mix", true],
      ["back", false],
    ]);
    const mixes = rest.filter((tx) => tx.kind === "mix" && !tx.tail);
    expect(mixes).toHaveLength(review.lovejoin!.boxes);
    const tokenBoxes = new Set(strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000").map((u) => `${u.tx_hash}#0`));
    const inPool = (tx: { txCbor: string }, boxes: Set<string>) => txInputs(Buffer.from(tx.txCbor, "hex")).filter((o) => boxes.has(o)).length;
    for (const [i, mix] of mixes.entries()) {
      // The token pool's two mixes first, each drawing two of its strangers; the 5 ₳ pool's after.
      expect(inPool(mix, i < 2 ? tokenBoxes : ADA_BOXES)).toBe(2);
      expect(inPool(mix, i < 2 ? ADA_BOXES : tokenBoxes)).toBe(0);
    }
    // Sent, its record has each leaf in its pool, its collateral's last, and each pool's share, the 5 ₳ pool's named as
    // any (chunk 44).
    await sessions.backSubmit("preprod", review.txHash);
    const record = (await sealed(t)).chains.at(-1)!;
    expect(record.pools).toEqual({ [TOKEN]: 2, [ADA]: review.lovejoin!.boxes - 2 });
    expect(record.leaves.map((l) => l.pool)).toEqual([TOKEN, TOKEN, ...Array(review.lovejoin!.boxes - 2).fill(ADA), ADA]);
  });

  it("brings a token back directly when Change says so, and leaves a stranger's token out of any pool", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    const sessions = runner(t, lj);
    await siteSession(t);
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    // Change: none of its pools. Its ADA still goes through the 5 ₳ pool; the token comes back with the return.
    const direct = await sessions.backBuild("preprod", 0, false, { [LJTEST]: null });
    expect(direct.lovejoin?.parts).toBeUndefined();
    expect(direct.lovejoin?.pool).toBe(ADA);
    expect(direct.lovejoin?.ways).toEqual([
      { policyId: VIEW.token.policyId, assetName: VIEW.token.assetName, boxes: 0, direct: true, pools: [TOKEN] },
    ]);
    expect(direct.tokens).toContainEqual({ policyId: VIEW.token.policyId, assetName: VIEW.token.assetName, quantity: (2n * Q).toString() });

    // A stranger's LJTEST at the account (a transaction the session didn't make): never into a pool.
    const s = await wallet();
    await s.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions2 = runner(s, pooled(s, [ADA_POOL, TOKEN_POOL]));
    await siteSession(s);
    s.koios.addedToAccounts.push(
      atSession("cd".repeat(32), 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(s, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const theirs = await sessions2.backBuild("preprod", 0);
    expect(theirs.lovejoin?.parts).toBeUndefined();
    expect(theirs.lovejoin?.ways).toBeUndefined();
    expect(theirs.lovejoin?.boxes).toBeGreaterThanOrEqual(1);
  });

  it("follows an approved swap: its fill's token into the pool approved, and no token into a pool its review didn't show", () => {
    const swap = { tokenIn: "lovelace", tokenOut: MIN_UNIT, amount: "10000000", amountOut: "1", minAmountOut: "1", slippage: 0.5 };
    const approved = { minAmountOut: "1", fund: { lovelace: "1", tokens: [] } };
    type Record = Parameters<typeof wayOf>[0];
    const swapping = (lovejoin?: object, fills?: string[]) =>
      ({ index: 0, createdAt: 0, txs: [], swap, auto: { approved, ...(lovejoin ? { lovejoin } : {}), ...(fills ? { fills } : {}) } }) as unknown as Record;
    // Approved with MIN's pool, four wide: the fill's MIN goes there, and nothing else into a pool.
    expect(wayOf(swapping({ depth: 2, delay: "1-6", width: 4, tokens: { [MIN_UNIT]: "aa".repeat(28) } }, ["f1".repeat(32)]))).toEqual({
      width: 4,
      returns: { tokens: { [MIN_UNIT]: "aa".repeat(28) }, only: true, fills: ["f1".repeat(32)] },
    });
    // Approved before token pools: three wide, and its tokens back directly, as they came.
    expect(wayOf(swapping({ depth: 2, delay: "1-6" }))).toEqual({ width: 3 });
    // From before approvals kept a way: three wide, as 1.5.0 went, and no token pools (34e's review, 10).
    expect(wayOf(swapping())).toEqual({ width: 3 });
    // Approved for so many boxes of its token: no more go into the pool, whatever the fill brought (34e's review, 10).
    expect(wayOf(swapping({ depth: 2, delay: "1-6", tokens: { [MIN_UNIT]: "aa".repeat(28) }, tokenBoxes: { [MIN_UNIT]: 2 } }))).toEqual({
      width: 3,
      returns: { tokens: { [MIN_UNIT]: "aa".repeat(28) }, only: true, most: { [MIN_UNIT]: 2 } },
    });
    // Brought back by hand, Change's choice stands, and a token it doesn't name takes its most used pool.
    expect(wayOf(swapping({ depth: 2, delay: "1-6", tokens: { [MIN_UNIT]: null } }), { [MIN_UNIT]: "bb".repeat(28) })).toEqual({
      width: 3,
      returns: { tokens: { [MIN_UNIT]: "bb".repeat(28) }, only: false },
    });
    // A site's session: Settings' width, each token into its most used pool, or Change's.
    const site = { index: 0, createdAt: 0, txs: [], site: { origin: "https://example.org" } } as unknown as Record;
    expect(wayOf(site)).toEqual({ returns: {} });
    expect(wayOf(site, { [LJTEST]: null })).toEqual({ returns: { tokens: { [LJTEST]: null } } });
    // A mix session: its one pool, at the width it was funded at.
    expect(wayOf({ index: 0, createdAt: 0, txs: [], mix: { boxes: 1, width: 4 } } as unknown as Record)).toEqual({ width: 4 });
    expect(wayOf({ index: 0, createdAt: 0, txs: [], mix: { boxes: 1 } } as unknown as Record)).toEqual({ width: 3 });
  });

  it("takes a review's choice of pools only in the shape it has", () => {
    const pool = "cd".repeat(28);
    expect(poolChoice({ [LJTEST]: pool, [MIN_UNIT]: null })).toEqual({ [LJTEST]: pool, [MIN_UNIT]: null });
    expect(poolChoice({ [LJTEST]: "not a pool", nonsense: pool, [MIN_UNIT]: 3 })).toBeUndefined();
    expect(poolChoice([pool])).toBeUndefined();
    expect(poolChoice("x")).toBeUndefined();
    expect(poolChoice(undefined)).toBeUndefined();
  });
});

/**
 * A MIN pool, 4.5 ₳ and 900 MIN a box, as the wallet's own start from the public account makes it: its reference
 * UTxO and its two scripts at the holder (named by their hashes, as the data layer names them), and its seed.
 */
function minPool(t: T, boxLovelace = "4500000", account: [string, string] = ["e1", "e5"]): Promise<{ ref: PoolRef; id: string; mixBox: string }> {
  return launched(t, boxLovelace, account, { token: { policyId: MIN.policy, assetName: MIN.name }, quantity: MIN_Q.toString() });
}

/** An ADA pool of `boxLovelace` boxes, started as minPool's is: a 5 ₳ one takes a return's collateral (the owner, 2026-10-22). */
function adaPool(t: T, boxLovelace = "5000000", account: [string, string] = ["e2", "e6"]): Promise<{ ref: PoolRef; id: string; mixBox: string }> {
  return launched(t, boxLovelace, account, {});
}

/** A pool of `token` (none: an ADA pool) with `boxLovelace` a box, started from the public account's `account` UTxOs. */
async function launched(
  t: T,
  boxLovelace: string,
  account: [string, string],
  what: { token?: { policyId: string; assetName: string }; quantity?: string },
): Promise<{ ref: PoolRef; id: string; mixBox: string }> {
  const wasm = loadTestWasm();
  t.koios.addedToAccounts.push(atAccount(account[0], "40000000"), atAccount(account[1], "5000000"));
  let made: { txCbor: string; pool: { id: string; mixBoxHash: string; mixLogicHash: string; seed: { txHash: string; txIndex: number } }; locked: { mixBox: string } } | undefined;
  const launch = new LovejoinLaunchService({
    ...t.deps,
    wasm: {
      ...wasm,
      buildLovejoinLaunchFromAccount: (key: Parameters<typeof wasm.buildLovejoinLaunchFromAccount>[0], request: string) => {
        const out = wasm.buildLovejoinLaunchFromAccount(key, request);
        if ((JSON.parse(request) as { register: boolean }).register) made = JSON.parse(out) as typeof made;
        return out;
      },
    } as typeof wasm,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    lovejoin: t.lovejoin,
    discovery: { known: async () => [], look: async () => undefined },
  });
  await launch.build("preprod", { from: "public", ...what, boxLovelace });
  const outs = JSON.parse(wasm.ogmiosUtxos(made!.txCbor)) as Array<{
    transaction: { id: string };
    index: number;
    address: string;
    value: { ada: { lovelace: number } } & Record<string, Record<string, number>>;
    datum?: string;
  }>;
  const row = (o: (typeof outs)[number], extra: Partial<KoiosUtxo>): KoiosUtxo =>
    ({
      ...POOL[0]!,
      tx_hash: o.transaction.id,
      tx_index: o.index,
      address: o.address,
      payment_cred: HOLDER,
      value: String(o.value.ada.lovelace),
      datum_hash: null,
      inline_datum: null,
      asset_list: [],
      ...extra,
    }) as KoiosUtxo;
  const atHolder = outs.filter((o) => o.address === outs.find((x) => x.value[made!.pool.id])!.address);
  const reference = atHolder.find((o) => o.value[made!.pool.id])!;
  // Its two scripts' outputs, told apart by what each holds.
  const scripts = atHolder
    .filter((o) => o !== reference)
    .map((o) =>
      row(o, {
        reference_script: { hash: String(o.value.ada.lovelace) === made!.locked.mixBox ? made!.pool.mixBoxHash : made!.pool.mixLogicHash, type: "plutusV3" } as never,
      }),
    );
  const ref: PoolRef = {
    reference: row(reference, {
      inline_datum: { bytes: reference.datum!, value: {} } as never,
      asset_list: [{ policy_id: made!.pool.id, asset_name: LOVEJOIN_NFT, quantity: "1", decimals: 0, fingerprint: "" } as never],
    }),
    seed: made!.pool.seed,
    scripts,
  };
  return { ref, id: made!.pool.id, mixBox: made!.pool.mixBoxHash };
}

// WebAssembly's deposit takes a token from a session's own UTxO only where its evaluator can take that UTxO (holdings_of,
// core's eval::refusal): none carrying a reference script, nor a datum the wallet can't read. The worker counted a
// token on every own UTxO (acrossOf), so such a token got a way into its pool that took no box, said as too little ADA.
describe("a token on a UTxO WebAssembly's deposit can't take (1.6.0's release review, rr-1's note on 319-rust#0)", SLOW, () => {
  it("is no token of a pool's this time, counted from the UTxOs the deposit takes: it comes back with the return", async () => {
    const shapes: Array<[string, Partial<KoiosUtxo>]> = [
      // Its bytes given, so the wallet can price spending it (koios.ts measurable), which a return's build asks first.
      ["a reference script", { reference_script: { hash: "ab".repeat(28), size: 4, type: "plutusV3", bytes: "4e4d0100" } as never }],
      ["a datum nested past what the wallet reads", { inline_datum: { bytes: `${"81".repeat(129)}00`, value: null } as never }],
    ];
    for (const [what, shape] of shapes) {
      const t = await wallet();
      await t.deps.preferences.set({ lovejoinDepth: 1 });
      const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
      await siteSession(t);
      // Its own funding left two boxes' worth of LJTEST, on a UTxO WebAssembly can't take; 40 ₳, and its collateral.
      t.koios.addedToAccounts.push(
        { ...atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]), ...shape },
        atSession(OUT, 1, "40000000"),
        atSession(OUT, 2, "5000000"),
        ...ADA_ROWS,
        ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
      );
      const review = await sessions.backBuild("preprod", 0);
      // The 5 ₳ pool's alone, as a return with no token of a pool's goes: no way for LJTEST, nor a word of ADA.
      expect(review.lovejoin?.ways, what).toBeUndefined();
      expect(review.lovejoin?.parts, what).toBeUndefined();
      expect(review.lovejoin!.boxes, what).toBeGreaterThanOrEqual(1);
    }
    // The same UTxO with neither goes into its pool, as ever.
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    await siteSession(t);
    t.koios.addedToAccounts.push(
      { ...atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]), inline_datum: { bytes: `${"81".repeat(128)}00`, value: null } as never },
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    expect((await sessions.backBuild("preprod", 0)).lovejoin?.parts?.[0]).toEqual({ pool: TOKEN, boxes: 2 });
  });

  it("wants no collateral for a box of such a token: a return without its 5 ₳ says its spare is too little for a box, and none is offered", async () => {
    const script = { reference_script: { hash: "ab".repeat(28), size: 4, type: "plutusV3", bytes: "4e4d0100" } as never };
    for (const takes of [false, true]) {
      const t = await wallet();
      await t.deps.preferences.set({ lovejoinDepth: 1 });
      const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
      // Session 0, brought back by hand (no site's, nor a swap that runs itself): the one offered 5 ₳ for its collateral.
      await t.store.set("sessions.preprod", {
        next: 1,
        sessions: [{ index: 0, ownStake: true, createdAt: t.clock.now, txs: [{ kind: "out", txHash: OUT, at: t.clock.now, confirmed: true }] }],
      });
      // Its 5 ₳ spent (a return before this one took it): two boxes' worth of LJTEST, and 6 ₳, too little for a 5 ₳ box
      // (7.45 ₳ with its mix and the deposit's reserve).
      t.koios.addedToAccounts.push(
        { ...atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]), ...(takes ? {} : script) },
        atSession(OUT, 1, "6000000"),
        ...ADA_ROWS,
        ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
      );
      const review = await sessions.backBuild("preprod", 0);
      expect(review.lovejoin).toBeUndefined();
      // The deposit takes that UTxO: its mixes need the collateral, said so, and 5 ₳ is offered for it. It doesn't:
      // nothing would mix with the collateral either, and the 6 ₳ pays for no box.
      expect(review.lovejoinSkipped, `takes: ${takes}`).toBe(tr(takes ? "sess.skip.warn.noCollateral" : "sess.skip.warn.noBox"));
      const [view] = await sessions.list("preprod", true);
      expect(view!.backCollateral, `takes: ${takes}`).toBe(takes ? "missing" : undefined);
    }
  });

  it("reads a UTxO's datum as core's evaluator does, held to core's own vectors", () => {
    const core = JSON.parse(readFileSync(new URL("../../../seedelf-core/tests/fixtures/lovejoin-pool-vectors.json", import.meta.url), "utf8")) as {
      scriptRowDatums: { maxDepth: number; datums: Array<{ about: string; cbor: string; readable: boolean }> };
    };
    const { maxDepth, datums } = core.scriptRowDatums;
    expect(maxDepth).toBe(MAX_DEPTH);
    expect(datums.length).toBeGreaterThanOrEqual(28);
    for (const d of datums) {
      expect(withinDepth(Uint8Array.from(Buffer.from(d.cbor, "hex"))), d.about).toBe(d.readable);
      expect(evaluable({ ...atSession(OUT, 0, "3000000"), inline_datum: { bytes: d.cbor, value: null } as never }), d.about).toBe(d.readable);
    }
    expect(evaluable(atSession(OUT, 0, "3000000"))).toBe(true);
    expect(evaluable({ ...atSession(OUT, 0, "3000000"), reference_script: { hash: "ab".repeat(28), size: 4, type: "plutusV3", bytes: "4e4d0100" } as never })).toBe(false);
  });
});

// The owner's call 34 (2026-10-19, asked in session 5): where the wallet picks a token's pool itself, a pool whose boxes
// can't pay their own way back under today's fees is picked as any pool, and the review says so beside the token.
describe("a token's pool whose boxes can't pay their own way back, picked as any (the owner's call 34)", SLOW, () => {
  it("is a return's token's pool, and its way says the boxes wait", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    // A byte dearer than preprod's: a 2 ₳ LJTEST box still meets its minimum, but can't pay its own way back.
    t.koios.params = { coins_per_utxo_size: "4800" };
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    const sessions = runner(t, lj);
    await siteSession(t);
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin?.ways?.[0]).toMatchObject({ pool: TOKEN, boxes: 2, stuck: true });
  });

  it("is a swap's token's pool, and its way says the boxes wait", async () => {
    const t = await wallet();
    const min = await minPool(t);
    t.koios.params = { coins_per_utxo_size: STUCK_MIN };
    const lj = pooled(t, [ADA_POOL, min.ref]);
    const sessions = runner(t, lj);
    const wasm = loadTestWasm();
    const datum = await t.wallet.withKeys((keys) => Buffer.from(wasm.registerToDatum(wasm.rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
    t.koios.added.push({ ...ownedUtxos[0]!, tx_hash: "d1".repeat(32), tx_index: 0, value: "100000000", inline_datum: { bytes: datum, value: {} } } as KoiosUtxo);
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    const out = await sessions.outBuild("preprod", quote);
    expect(out.lovejoin!.ways![0]).toMatchObject({ pool: min.id, boxes: 1, stuck: true });
    // Under preprod's own fees, the same pool's way says nothing of it.
    t.koios.params = undefined;
    const fine = await runner(t, pooled(t, [ADA_POOL, min.ref])).outBuild("preprod", quote);
    expect(fine.lovejoin!.ways![0]!.stuck).toBeUndefined();
  });
});

describe("a swap that gets a token with a pool (chunk 34's 34e, the owner's call, 2026-10-18)", SLOW, () => {
  it("funds its token's boxes beside the swap, and keeps the pool its review showed", async () => {
    const t = await wallet();
    const min = await minPool(t);
    const lj = pooled(t, [ADA_POOL, min.ref]);
    const sessions = runner(t, lj);
    // The private balance holds enough for the swap and a box of MIN.
    const wasm = loadTestWasm();
    const datum = await t.wallet.withKeys((keys) => Buffer.from(wasm.registerToDatum(wasm.rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
    t.koios.added.push({ ...ownedUtxos[0]!, tx_hash: "d1".repeat(32), tx_index: 0, value: "100000000", inline_datum: { bytes: datum, value: {} } } as KoiosUtxo);
    // The pools: the 5 ₳ pool's, and eight strangers' boxes of MIN's, enough for a box two waves deep.
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    const out = await sessions.outBuild("preprod", quote);
    const way = out.lovejoin!.ways![0]!;
    // The least the swap asks for, 902.08 MIN, makes one box of 900.
    expect(way).toMatchObject({ policyId: MIN.policy, assetName: MIN.name, pool: min.id, quantity: MIN_Q.toString(), boxes: 1, pools: [min.id] });
    expect(way.mixes).toBe(4);
    // What its box takes is funded too, beside the swap's own: the box's 4.5 ₳, its mixes and the deposit's reserve;
    // and, the 5 ₳ pool shown, its collateral's mix there (tailReserve).
    const funded = (await lj.funding("preprod", 1, false, 2, min.id)).lovelace;
    const reserve = loadTestWasm().lovejoinCollateralReserve();
    expect(out.lovejoin!.fund).toBe(funded);
    expect(out.collateralReserve).toBe(reserve);
    expect(BigInt(out.payments[0]!.lovelace)).toBe(BigInt(quote.fund.lovelace) + BigInt(funded) + BigInt(reserve));
    // Sent, its approval keeps that pool for MIN, and the swap's own funding as it was quoted.
    await sessions.outSubmit("preprod", out.txHash);
    const book = (await t.store.get<{ sessions: Array<{ auto: { approved: { fund: { lovelace: string } }; lovejoin?: { tokens?: unknown } } }> }>("sessions.preprod"))!;
    expect(book.sessions[0]!.auto.lovejoin?.tokens).toEqual({ [MIN_UNIT]: min.id });
    expect(book.sessions[0]!.auto.approved.fund.lovelace).toBe(quote.fund.lovelace);

    // Change, none: nothing more is funded, and its approval says MIN comes back directly.
    const none = await sessions.outBuild("preprod", quote, undefined, { [MIN_UNIT]: null });
    expect(none.lovejoin?.fund).toBeUndefined();
    expect(none.lovejoin?.ways?.[0]).toMatchObject({ boxes: 0, direct: true });
    expect(BigInt(none.payments[0]!.lovelace)).toBe(BigInt(quote.fund.lovelace) + BigInt(reserve));
  });

  it("takes the fill's token into the pool approved, the rest back with the return", async () => {
    const t = await wallet();
    const min = await minPool(t);
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL, min.ref, TOKEN_POOL]);
    const sessions = runner(t, lj);
    const fill = "f1".repeat(32);
    // A swap approved with MIN's pool: its fill (a batcher's transaction) brought 902.08 MIN, and a stranger's LJTEST
    // came in the same transaction, which no review named.
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: t.clock.now,
          txs: [{ kind: "out", txHash: OUT, at: t.clock.now, confirmed: true }],
          swap: { ...minswapEstimate.ask, amountOut: "906594100", minAmountOut: "902083681" },
          auto: {
            approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } },
            direct: false,
            lovejoin: { depth: 1, delay: "1-6", tokens: { [MIN_UNIT]: min.id } },
            filled: t.clock.now,
            fills: [fill],
          },
        },
      ],
    });
    t.koios.addedToAccounts.push(
      atSession(fill, 0, "2000000", [asset(MIN_UNIT, 902_083_681n)]),
      atSession(fill, 1, "3000000", [asset(LJTEST, Q)]),
      atSession(OUT, 0, "12000000"),
      atSession(OUT, 1, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, min.mixBox, 2, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)),
      ...strangers(t, VIEW.mixBoxHash, 2, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    // One box of MIN, in its pool; LJTEST, which its review never showed, comes back directly.
    expect(review.lovejoin?.parts?.[0]).toEqual({ pool: min.id, boxes: 1 });
    // Each told: MIN in its pool; LJTEST back directly, as its approval had none for it, though a pool of it takes a box.
    const ways = Object.fromEntries(review.lovejoin!.ways!.map((w) => [w.policyId + w.assetName, w]));
    expect(ways[MIN_UNIT]).toMatchObject({ pool: min.id, boxes: 1 });
    expect(ways[LJTEST]).toEqual({ policyId: VIEW.token.policyId, assetName: VIEW.token.assetName, boxes: 0, direct: true, pools: [TOKEN] });
    const tokens = Object.fromEntries(review.tokens.map((x) => [x.policyId + x.assetName, x.quantity]));
    expect(tokens[MIN_UNIT]).toBe((902_083_681n - MIN_Q).toString());
    expect(tokens[LJTEST]).toBe(Q.toString());
    const deposit = (await kept(t)).chain![0]!;
    expect(txInputs(Buffer.from(deposit.txCbor, "hex"))).toContain(`${fill}#0`);
    expect(txInputs(Buffer.from(deposit.txCbor, "hex"))).not.toContain(`${fill}#1`);
  });
});

describe("four boxes a mix (chunk 34's D3)", SLOW, () => {
  /** The public account, ready to mix: a large UTxO and its collateral. */
  const account = (t: T) => t.koios.addedToAccounts.push(atAccount("e1", "200000000"), atAccount("e5", "5000000"), ...ADA_ROWS);

  it("mixes four at a time where Settings has it, two of them in flight at once", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL]);
    account(t);
    const summary = await lj.publicBuild("preprod", 2, { pool: ADA });
    expect(summary).toMatchObject({ boxes: 2, depth: 1, mixes: 2, txs: 3, width: 4 });
    expect(summary.fellBack).toBeUndefined();
    await lj.publicSubmit("preprod", summary.txHash);
    // Two of its three transactions sent, the deposit and a mix, and the rest waits for the window.
    expect(t.koios.submitted).toHaveLength(2);
    const sending = await t.wallet.withKeys(() => t.session.get<ChainProgress>(SESSION_LOVEJOIN_SENDING + "preprod"));
    expect(sending?.window).toBe(CHAIN_WINDOW_FOUR);
    expect(sending?.next).toBe(2);
    // Four boxes in its mix: the wallet's and three of the pool's.
    const mix = t.koios.submitted.find((tx) => txInputs(tx).some((o) => ADA_BOXES.has(o)))!;
    expect(txInputs(mix).filter((o) => ADA_BOXES.has(o))).toHaveLength(3);
    expect((await sealed(t)).chains.at(-1)!.width).toBe(4);
  });

  it("goes three at a time when the pool hasn't room for four, and says so", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 2 });
    const lj = pooled(t, [ADA_POOL]);
    account(t);
    // Two boxes two waves deep: four a mix draws 30 of the pool's 20, three a mix 16.
    const summary = await lj.publicBuild("preprod", 2, { pool: ADA });
    expect(summary.width).toBeUndefined();
    expect(summary).toMatchObject({ boxes: 2, mixes: 8, fellBack: tr("lj.width.warn.short") });
    await lj.publicSubmit("preprod", summary.txHash);
    const sending = await t.wallet.withKeys(() => t.session.get<ChainProgress>(SESSION_LOVEJOIN_SENDING + "preprod"));
    expect(sending?.window).toBeUndefined();
    expect((await sealed(t)).chains.at(-1)!.width).toBeUndefined();
  });

  it("goes three at a time when four doesn't build, and says so", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 1 });
    const wasm = loadTestWasm();
    const lj = new LovejoinService({
      ...t.deps,
      wasm: {
        ...wasm,
        buildLovejoinFromAccount: (account: Parameters<typeof wasm.buildLovejoinFromAccount>[0], key: Parameters<typeof wasm.buildLovejoinFromAccount>[1], request: string) => {
          if ((JSON.parse(request) as { width?: number }).width === 4) throw new Error("Mixing 4 boxes at once needs more computation than a transaction may use");
          return wasm.buildLovejoinFromAccount(account, key, request);
        },
      } as typeof wasm,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
      store: t.store,
      pools: async () => [ADA_POOL],
      random: () => 0.5,
    });
    account(t);
    const summary = await lj.publicBuild("preprod", 1, { pool: ADA });
    expect(summary.width).toBeUndefined();
    expect(summary.fellBack).toBe(tr("lj.width.warn.refused"));
  });

  it("funds a mix from the private balance for four, and its chain goes four wide whatever Settings says since", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL]);
    const sessions = runner(t, lj);
    t.koios.addedToAccounts.push(...ADA_ROWS);
    const out = await sessions.mixOutBuild("preprod", 1, { pool: ADA });
    expect(out.mix).toMatchObject({ boxes: 1, depth: 1, width: 4 });
    expect(out.mix.lovelace).toBe((1_500_000 + 5_000_000 + 1_350_000).toString());
    const { index } = await sessions.mixOutSubmit("preprod", out.txHash);
    const book = (await t.store.get<{ sessions: Array<{ mix?: { width?: number } }> }>("sessions.preprod"))!;
    expect(book.sessions[0]!.mix?.width).toBe(4);
    // Settings goes back to three; the funding lands, and the session runs.
    await t.deps.preferences.set({ lovejoinWidth: 3 });
    // As it was paid: its mix's funding, and its collateral's mix's reserve beside it, the 5 ₳ pool shown (chunk 44).
    expect(BigInt(out.payments[0]!.lovelace)).toBe(BigInt(out.mix.lovelace) + BigInt(out.collateralReserve!));
    t.koios.addedToAccounts.push(atSession(out.txHash, 0, out.payments[0]!.lovelace), atSession(out.txHash, 1, "5000000"));
    t.koios.confirmations = 1;
    const before = t.koios.submitted.length;
    await sessions.advance("preprod", index, true);
    const mix = t.koios.submitted.slice(before).find((tx) => txInputs(tx).some((o) => ADA_BOXES.has(o)))!;
    expect(txInputs(mix).filter((o) => ADA_BOXES.has(o))).toHaveLength(3);
  });

  it("follows the form's Four boxes a mix switch over Settings, either way (the owner's test of 1.6.0)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 3, lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL]);
    const sessions = runner(t, lj);
    account(t);
    // Settings at three, the switch on: four.
    expect(await lj.fits("preprod", 1, ADA, 4)).toEqual({ width: 4 });
    expect((await sessions.mixOutBuild("preprod", 1, { pool: ADA, width: 4 })).mix.width).toBe(4);
    expect((await lj.publicBuild("preprod", 1, { pool: ADA, width: 4 })).width).toBe(4);
    // Settings at four, the switch off: three, with nothing to say of four.
    await t.deps.preferences.set({ lovejoinWidth: 4 });
    expect(await lj.fits("preprod", 1, ADA, 3)).toBeUndefined();
    const three = await lj.publicBuild("preprod", 1, { pool: ADA, width: 3 });
    expect(three.width).toBeUndefined();
    expect(three.fellBack).toBeUndefined();
    // And the form's funding, priced at the switch's width, not capped at Settings'.
    await t.deps.preferences.set({ lovejoinWidth: 3 });
    expect((await lj.funding("preprod", 1, false, 1, ADA, 4)).width).toBe(4);
  });

  it("refuses no tile mix for the width: what four can't take, three does", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 2 });
    const lj = pooled(t, [ADA_POOL]);
    t.koios.addedToAccounts.push(...ADA_ROWS);
    // One box: four a mix takes 15 others; two: 30, more than the pool's 20, so three, which takes 16.
    expect(await lj.fits("preprod", 1, ADA)).toEqual({ width: 4 });
    expect(await lj.fits("preprod", 2, ADA)).toEqual({ width: 3, fellBack: tr("lj.width.warn.short") });
    // Three wide, as before: nothing to say.
    await t.deps.preferences.set({ lovejoinWidth: 3 });
    expect(await lj.fits("preprod", 2, ADA)).toBeUndefined();
    // The funding at four is dearer: five mixes a box, at four's estimate, each beside the 5 ₳ box.
    expect((await lj.funding("preprod", 1, false, 2, ADA, 4)).lovelace).toBe((1_500_000 + 5_000_000 + 5 * 1_350_000).toString());
    expect((await lj.funding("preprod", 1, false, 2, ADA)).lovelace).toBe((1_500_000 + 5_000_000 + 4 * 950_000).toString());
  });

  it("keeps a four-wide chain's sends two in the mempool at once", async () => {
    const chain = (window?: number): ChainProgress => ({
      txs: Array.from({ length: 6 }, (_, i) => ({ kind: "mix" as const, txCbor: "", txHash: i.toString(16).repeat(64), fee: "0" })),
      next: 0,
      flying: [],
      ...(window ? { window } : {}),
    });
    for (const [window, sent] of [
      [undefined, CHAIN_WINDOW],
      [CHAIN_WINDOW_FOUR, 2],
    ] as const) {
      const c = chain(window);
      const io = { send: async () => undefined, onChain: async () => new Set<string>(), save: async () => undefined, sleep: async () => undefined, now: () => 0 };
      expect(await pumpChain(c, io, 0)).toBe(false);
      expect(c.next).toBe(sent);
      expect(c.flying).toHaveLength(sent);
    }
  });
});

// Chunk 51, w3#1 (with e8a#1): a mix from the Lovejoin tile, and Mix my boxes again, were built at Settings' depth and
// wait as the runner built their chain, once the funding landed (or at the next unlock), not at the ones their review
// showed and their funding paid for. Settings' depth turned from one wave to two meanwhile made a two-box mix one box
// four mixes deep; Mix my boxes again's funding paid no mix at the new depth, so its boxes stayed unmixed. Their width
// was kept (`mix.width`, above) and a swap's depth and wait are (independent review L21): so are a mix's now.
describe("a mix keeps the depth and the wait its review showed, whatever Settings says since (chunk 51, w3#1)", SLOW, () => {
  /** Mix session `index`'s funding `out` lands and the runner builds its chain: how deep, how many boxes, its mixes and its wait. */
  async function built(t: T, lj: LovejoinService, sessions: SessionService, out: { txHash: string; payments: Array<{ lovelace: string }> }, index: number) {
    t.koios.addedToAccounts.push(atSession(out.txHash, 0, out.payments[0]!.lovelace), atSession(out.txHash, 1, "5000000"));
    t.koios.confirmations = 1;
    const chain = vi.spyOn(lj, "chain");
    await sessions.advance("preprod", index, true);
    expect(chain).toHaveBeenCalledTimes(1);
    const made = (await chain.mock.results[0]!.value) as LovejoinChain | undefined;
    expect(made, "the runner built no chain for the mix").toBeDefined();
    const record = (await t.store.get<{ chains: Array<{ session?: number; delay?: string }> }>("lovejoin.preprod"))!.chains.find(
      (c) => c.session === index,
    );
    return { depth: made!.depth, boxes: made!.boxes, mixes: made!.txs.filter((x) => x.kind === "mix" && !x.tail).length, delay: record?.delay };
  }

  /** Session 0's mix, as its record keeps it. */
  const mixOf = async (t: T) =>
    (await t.store.get<{ sessions: Array<{ mix?: { depth?: number; delay?: string; skipped?: string } }> }>("sessions.preprod"))!.sessions[0]!.mix;

  it("builds a tile's mix at the depth and the wait it was funded for, deeper or shallower than Settings' since", async () => {
    for (const [reviewed, since] of [
      [{ lovejoinDepth: 1, lovejoinDelay: "1-6" }, { lovejoinDepth: 2, lovejoinDelay: "6-24" }],
      [{ lovejoinDepth: 2, lovejoinDelay: "6-24" }, { lovejoinDepth: 1, lovejoinDelay: "1-6" }],
    ] as const) {
      const t = await wallet();
      await t.deps.preferences.set(reviewed);
      const lj = pooled(t, [ADA_POOL]);
      const sessions = runner(t, lj);
      t.koios.addedToAccounts.push(...ADA_ROWS);
      // Two boxes one wave deep (two mixes) or one box two waves deep (four), funded for exactly that.
      const boxes = reviewed.lovejoinDepth === 1 ? 2 : 1;
      const out = await sessions.mixOutBuild("preprod", boxes, { pool: ADA });
      const mixes = boxes * (reviewed.lovejoinDepth === 1 ? 1 : 4);
      expect(out.mix).toMatchObject({ boxes, depth: reviewed.lovejoinDepth, delay: reviewed.lovejoinDelay, mixes });
      expect(out.mix.lovelace).toBe((1_500_000 + boxes * 5_000_000 + mixes * 950_000).toString());
      const { index } = await sessions.mixOutSubmit("preprod", out.txHash);
      // Sent. Before its funding lands, Settings says otherwise.
      await t.deps.preferences.set(since);
      expect(await built(t, lj, sessions, out, index)).toEqual({ depth: reviewed.lovejoinDepth, boxes, mixes, delay: reviewed.lovejoinDelay });
      // Its record keeps them, for a chain built again (a lock cut it before its first send).
      expect(await mixOf(t)).toMatchObject({ depth: reviewed.lovejoinDepth, delay: reviewed.lovejoinDelay });
    }
  });

  it("mixes the wallet's boxes again at the depth and the wait their review showed", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1, lovejoinDelay: "1-6" });
    const lj = pooled(t, [ADA_POOL]);
    const sessions = runner(t, lj);
    t.koios.addedToAccounts.push(...ADA_ROWS, await ownBox(t, "d6"), await ownBox(t, "d7"));
    // Both boxes, one mix each: 2 × 0.95 ₳ and the 1.5 ₳ the chain's change needs, which two waves deep doesn't pay.
    const out = await sessions.againBuild("preprod", false, ADA);
    expect(out.mix).toMatchObject({ boxes: 2, again: true, depth: 1, delay: "1-6", mixes: 2, lovelace: "3400000" });
    const { index } = await sessions.mixOutSubmit("preprod", out.txHash);
    await t.deps.preferences.set({ lovejoinDepth: 2, lovejoinDelay: "6-24" });
    expect(await built(t, lj, sessions, out, index)).toEqual({ depth: 1, boxes: 2, mixes: 2, delay: "1-6" });
    expect((await mixOf(t))?.skipped).toBeUndefined();
  });
});

// A split route's second leg, paid in a block between the runner's listing of the account and its lookup of the orders:
// every order then reads spent, and the outcome is told from a second listing that holds the leg (M18's `since`). The
// return was built from the first listing all the same, so it left the leg out; its chain put the 5 ₳ collateral in the
// pool, and the leg came back alone after it, directly, though its approval sent it through Lovejoin (chunk 51,
// gap-g4#1).
describe("a split route's leg paid between the runner's two listings of the account (chunk 51, gap-g4#1)", { timeout: 600_000 }, () => {
  type Book = { closedAt?: number; lovejoinSkipped?: string; txs: Array<{ kind: string; replaced?: boolean }> };

  it("comes back in the session's first return, through Lovejoin as approved, never alone after it", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    // Session 0 sold MIN for ADA through Lovejoin, as approved, one wave deep; Minswap split it into two orders,
    // SWAP_TX#0 and #2, both landed. Its funding (FUND) paid it the 5 ₳ collateral too.
    const now = t.clock.now;
    const FUND = "01".repeat(32);
    const orders = [`${SWAP_TX}#0`, `${SWAP_TX}#2`];
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [
            { kind: "out", txHash: FUND, at: now, confirmed: true },
            { kind: "swap", txHash: SWAP_TX, at: now, confirmed: true, orders, minAmountOut: "40000000" },
          ],
          swap: { ...ASK, tokenIn: MIN_UNIT, tokenOut: "lovelace", amount: "906594100", amountOut: "41000000", minAmountOut: "40000000" },
          auto: {
            approved: { minAmountOut: "40000000", fund: { lovelace: "16000000", tokens: [] } },
            direct: false,
            lovejoin: { depth: 1, delay: "1-6", box: "5000000" },
          },
        },
      ],
    });
    // The account: the swap's change, the collateral, and leg 1's fill (20 ₳), listed; both orders spent at the DEX's
    // contract; the 5 ₳ pool's 20 boxes of other people's.
    t.koios.addedToAccounts.push(
      atSession(SWAP_TX, 1, "2000000"),
      atSession(FUND, 1, "5000000"),
      ...orders.map((o) => orderRow(SWAP_TX, Number(o.split("#")[1]))),
      atSession("aa".repeat(32), 0, "20000000"),
      ...ADA_ROWS,
    );
    for (const o of orders) t.koios.spent.add(o);
    // Leg 2's fill (20 ₳) lands in the block between the runner's listing and its lookup of the orders.
    const LATE = `${"bb".repeat(32)}#0`;
    const late = [atSession("bb".repeat(32), 0, "20000000")];
    const real = t.koios.fetch;
    t.koios.fetch = async (url, init) => {
      const path = new URL(url).pathname.split("/").pop();
      const refs = typeof init?.body === "string" ? (JSON.parse(init.body) as { _utxo_refs?: string[] })._utxo_refs : undefined;
      if (path === "utxo_info" && refs?.includes(orders[0]!)) t.koios.addedToAccounts.push(...late.splice(0));
      return real(url, init);
    };
    const book = async () => (await t.store.get<{ sessions: Book[] }>("sessions.preprod"))!.sessions[0]!;
    const before = t.koios.submitted.length;

    // The runner's runs until it sends the session's first return: a chain through Lovejoin, kept as it's sent, or one
    // that comes back directly. The outcome waits READ_EVERY_MS from the run that first reads every order spent (chunk
    // 51, l3time#2).
    let first: Uint8Array[] = [];
    for (let run = 0; run < 3 && !first.length; run++) {
      if (run) t.clock.now += READ_EVERY_MS;
      await sessions.advance("preprod", 0, true);
      const chain = await t.wallet.withKeys(() => t.session.get<{ txs: Array<{ txCbor: string }> }>(`${SESSION_CHAIN_PREFIX}preprod.0`));
      if (chain) first = chain.txs.map((x) => Uint8Array.from(Buffer.from(x.txCbor, "hex")));
      else if ((await book()).txs.some((x) => x.kind === "back")) first = t.koios.submitted.slice(before);
    }
    expect(first.length).toBeGreaterThan(0);

    // It lands, and the runner runs on until the session closes: whatever is left at the account comes back.
    t.koios.confirmations = 1;
    for (let run = 0; run < 10 && !(await book()).closedAt; run++) {
      for (const tx of t.koios.submitted) for (const o of txInputs(tx)) t.koios.spent.add(o);
      await sessions.advance("preprod", 0, true);
    }
    const s = await book();
    expect({
      closed: s.closedAt !== undefined,
      // The first return takes leg 2's fill.
      firstTakesLate: first.some((tx) => txInputs(tx).includes(LATE)),
      // One return: the chain's, nothing after it.
      returns: s.txs.filter((x) => x.kind === "back" && !x.replaced).length,
      // Nothing came back saying Lovejoin was left out.
      lovejoinSkipped: s.lovejoinSkipped,
    }).toEqual({ closed: true, firstTakesLate: true, returns: 1, lovejoinSkipped: undefined });
  });
});

// The same leg where both of the run's listings miss it, Koios's gateway answering them from a backend a block behind
// the one that answers utxo_info, which reads every order spent: the first return went from those listings, its chain
// put the 5 ₳ collateral in the pool, and the leg came back alone after it, directly. And as e2b#2's strangers rule read
// it, that return was a stranger's: the leg's transaction is neither the session's own nor among the fills, told from
// the listings that missed it, so the swap's page never said Lovejoin was left out of it. Now the run that first reads
// every order spent only notes it (`auto.spentSeen`), and the next tells the outcome, the fills and the first return
// from its own listings; and what landed before the first return went is never a stranger's, whatever no listing held
// then (chunk 51, r2still#2).
describe("a split route's leg that both of the runner's listings miss (chunk 51, r2still#2)", { timeout: 600_000 }, () => {
  type Book = {
    closedAt?: number;
    lovejoinSkipped?: string;
    lovejoinSkippedBy?: string;
    auto?: { spentSeen?: number };
    txs: Array<{ kind: string; txHash: string; replaced?: boolean }>;
  };
  /** Leg 2's fill, 20 ₳: in the block utxo_info's backend has, and the listings' backend not yet. */
  const LATE = `${"bb".repeat(32)}#0`;

  /**
   * Session 0 sold MIN for ADA through Lovejoin, as approved, one wave deep; Minswap split it into two orders, both
   * landed and spent, as utxo_info reads them. Its account lists the swap's change, the 5 ₳ collateral its funding paid
   * and leg 1's fill (20 ₳), not leg 2's; the 5 ₳ pool holds 20 boxes of other people's.
   */
  async function split() {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    const now = t.clock.now;
    const FUND = "01".repeat(32);
    const orders = [`${SWAP_TX}#0`, `${SWAP_TX}#2`];
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: now,
          txs: [
            { kind: "out", txHash: FUND, at: now, confirmed: true },
            { kind: "swap", txHash: SWAP_TX, at: now, confirmed: true, orders, minAmountOut: "40000000" },
          ],
          swap: { ...ASK, tokenIn: MIN_UNIT, tokenOut: "lovelace", amount: "906594100", amountOut: "41000000", minAmountOut: "40000000" },
          auto: {
            approved: { minAmountOut: "40000000", fund: { lovelace: "16000000", tokens: [] } },
            direct: false,
            lovejoin: { depth: 1, delay: "1-6", box: "5000000" },
          },
        },
      ],
    });
    t.koios.addedToAccounts.push(
      atSession(SWAP_TX, 1, "2000000"),
      atSession(FUND, 1, "5000000"),
      ...orders.map((o) => orderRow(SWAP_TX, Number(o.split("#")[1]))),
      atSession("aa".repeat(32), 0, "20000000"),
      ...ADA_ROWS,
    );
    for (const o of orders) t.koios.spent.add(o);
    const book = async () => (await t.store.get<{ sessions: Book[] }>("sessions.preprod"))!.sessions[0]!;
    const before = t.koios.submitted.length;
    /** The session's first return as the runner sent it: a chain through Lovejoin, kept as it's sent, or one directly. */
    const firstReturn = async (): Promise<Uint8Array[]> => {
      const chain = await t.wallet.withKeys(() => t.session.get<{ txs: Array<{ txCbor: string }> }>(`${SESSION_CHAIN_PREFIX}preprod.0`));
      if (chain) return chain.txs.map((x) => Uint8Array.from(Buffer.from(x.txCbor, "hex")));
      return (await book()).txs.some((x) => x.kind === "back") ? t.koios.submitted.slice(before) : [];
    };
    /** Everything sent lands, and the runner runs on until the session closes; its last run's view. */
    const toTheEnd = async () => {
      t.koios.confirmations = 1;
      for (let run = 0; run < 10 && !(await book()).closedAt; run++) {
        for (const tx of t.koios.submitted) for (const o of txInputs(tx)) t.koios.spent.add(o);
        await sessions.advance("preprod", 0, true);
      }
      return sessions.advance("preprod", 0, true);
    };
    /** Leg 2's fill listed at last: in a block a minute before the runner's first run. */
    const late = () => t.koios.addedToAccounts.push({ ...atSession("bb".repeat(32), 0, "20000000"), block_time: Math.floor(now / 1000) - 60 });
    return { t, sessions, book, firstReturn, toTheEnd, late };
  }

  it("comes back in the session's first return, through Lovejoin as approved, once the run after the one that read every order spent lists it", async () => {
    const { t, sessions, book, firstReturn, toTheEnd, late } = await split();
    // The run that first reads every order spent, its listings a block behind: it notes that, and sends nothing.
    const sent = t.koios.submitted.length;
    await sessions.advance("preprod", 0, true);
    expect(t.koios.submitted).toHaveLength(sent);
    expect((await book()).auto?.spentSeen).toBe(t.clock.now);
    // The listings' backend has caught up by the next run, READ_EVERY_MS on.
    late();
    t.clock.now += READ_EVERY_MS;
    await sessions.advance("preprod", 0, true);
    const first = await firstReturn();
    expect(first.length).toBeGreaterThan(0);
    await toTheEnd();
    const s = await book();
    expect({
      closed: s.closedAt !== undefined,
      // The first return takes leg 2's fill.
      firstTakesLate: first.some((tx) => txInputs(tx).includes(LATE)),
      // One return: the chain's, nothing after it.
      returns: s.txs.filter((x) => x.kind === "back" && !x.replaced).length,
      // Nothing came back saying Lovejoin was left out.
      lovejoinSkipped: s.lovejoinSkipped,
    }).toEqual({ closed: true, firstTakesLate: true, returns: 1, lovejoinSkipped: undefined });
  });

  // Chunk 51, l3time#2: the wait counted runs, not time. A Refresh, Stop, Resume or a sent step's advance a second
  // after the run that read every order spent is a run the user asks for, which no READ_EVERY_MS spaces: it told the
  // outcome and built the first return from listings no newer than that run's, and the leg came back alone after it.
  it("waits READ_EVERY_MS from the run that read every order spent, a run the user asks for too: a Refresh a second on builds nothing", async () => {
    const { t, sessions, book, firstReturn, toTheEnd, late } = await split();
    // The alarm's run reads every order spent, its listings a block behind: it notes that, and sends nothing.
    await sessions.advance("preprod", 0, false);
    const seen = t.clock.now;
    expect((await book()).auto?.spentSeen).toBe(seen);
    // Refresh a second later, the listings' backend still a block behind: nothing is told, nor built.
    t.clock.now += 1_000;
    await sessions.advance("preprod", 0, true);
    expect(await firstReturn()).toEqual([]);
    expect((await book()).auto).toMatchObject({ spentSeen: seen });
    expect((await book()).auto).not.toHaveProperty("filled");
    // That backend has caught up by READ_EVERY_MS on: the first return takes leg 2's fill, and nothing comes after it.
    late();
    t.clock.now = seen + READ_EVERY_MS;
    await sessions.advance("preprod", 0, true);
    const first = await firstReturn();
    expect(first.some((tx) => txInputs(tx).includes(LATE))).toBe(true);
    await toTheEnd();
    const s = await book();
    expect({ closed: s.closedAt !== undefined, returns: s.txs.filter((x) => x.kind === "back" && !x.replaced).length, lovejoinSkipped: s.lovejoinSkipped }).toEqual({
      closed: true,
      returns: 1,
      lovejoinSkipped: undefined,
    });
  });

  it("comes back alone after it, directly, where no listing holds it until then: the swap's own, its page says Lovejoin was left out", async () => {
    const { t, sessions, book, firstReturn, toTheEnd, late } = await split();
    // The listings miss the leg run after run: the first return goes from what they hold, READ_EVERY_MS after the run
    // that read every order spent.
    await sessions.advance("preprod", 0, true);
    t.clock.now += READ_EVERY_MS;
    await sessions.advance("preprod", 0, true);
    const first = await firstReturn();
    expect(first.length).toBeGreaterThan(0);
    expect(first.some((tx) => txInputs(tx).includes(LATE))).toBe(false);
    // Listed once that's sent: in a block from before it went.
    late();
    const view = await toTheEnd();
    const s = await book();
    const later = s.txs.slice(s.txs.findIndex((x) => x.kind === "back" && !x.replaced) + 1).filter((x) => !x.replaced);
    const lateTx = t.koios.submitted.find((tx) => txInputs(tx).includes(LATE));
    // It came back alone, directly: a return of its own after the first, no deposit or mix after the first's.
    expect(lateTx).toBeDefined();
    expect(later.map((x) => x.kind)).toEqual(["back"]);
    expect(later[0]!.txHash).toBe(txIdOf(lateTx!));
    expect(s.closedAt).toBeDefined();
    // The swap's own money came back without Lovejoin: its page says so, and why, as that later return's, never the
    // first's, which went through Lovejoin (lovejoinSkippedBy; chunk 51, l4worker#1).
    expect(s.lovejoinSkipped).toBe(tr("sess.skip.warn.noCollateral"));
    expect(view).toMatchObject({ lovejoinSkipped: s.lovejoinSkipped, lovejoinSkippedBy: later[0]!.txHash });
  });
});

// Mix my boxes again's Send asks once more whether another such mix may spend the boxes: one may have become so since
// its review, as one whose return found nothing to bring back does once its return is built anew (`nothingBack`
// cleared), and the two chains would draw the same boxes (chunk 51, t1h#8).
describe("Mix my boxes again sent once another such mix may spend the boxes (chunk 51, t1h#8)", SLOW, () => {
  it("is refused at Send, and nothing of it is recorded or sent", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1, lovejoinDelay: "1-6" });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    t.koios.addedToAccounts.push(...ADA_ROWS, await ownBox(t, "d6"), await ownBox(t, "d7"));
    // Session 0 mixes the boxes again, its return having found nothing to bring back: it holds no box meanwhile.
    const now = t.clock.now;
    const first = {
      index: 0,
      ownStake: true,
      createdAt: now,
      txs: [{ kind: "out", txHash: "f0".repeat(32), at: now, confirmed: true }],
      mix: { boxes: 2, again: true },
      nothingBack: now,
    };
    await t.store.set("sessions.preprod", { next: 1, sessions: [first] });
    const out = await sessions.againBuild("preprod", false, ADA);
    // Its return is built anew since: it may spend the boxes again.
    const { nothingBack: _gone, ...again } = first;
    await t.store.set("sessions.preprod", { next: 1, sessions: [again] });
    const sent = t.koios.submitted.length;
    await expect(sessions.mixOutSubmit("preprod", out.txHash)).rejects.toThrow("Your boxes are being mixed again already.");
    expect(t.koios.submitted).toHaveLength(sent);
    expect((await t.store.get<{ sessions: unknown[] }>("sessions.preprod"))!.sessions).toHaveLength(1);
  });
});

// A mix's funding goes only as it was reviewed: on its network, within 10 minutes (chunk 51, t1i#6's sibling).
describe("a mix's funding sent as it was reviewed", SLOW, () => {
  it("is never sent on another network, nor past 10 minutes", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    t.koios.addedToAccounts.push(...ADA_ROWS);
    const out = await sessions.mixOutBuild("preprod", 1, { pool: ADA });
    await expect(sessions.mixOutSubmit("mainnet", out.txHash)).rejects.toThrow("That mix isn't ready to send.");
    await busyFor(t, BUILT_TTL_MS + 1000);
    await expect(sessions.mixOutSubmit("preprod", out.txHash)).rejects.toThrow("That mix was built more than 10 minutes ago.");
    expect(t.koios.submitted).toHaveLength(0);
    // Refused before it's recorded: let through, Send's own age check turned it away, a session recorded unsent.
    expect((await t.store.get<{ sessions: unknown[] }>("sessions.preprod"))?.sessions ?? []).toHaveLength(0);
  });
});

describe("every pool's room in one read (chunk 34's 34e)", SLOW, () => {
  it("reads every pool the wallet reads at once, as any read does, and keeps it for a review", async () => {
    const t = await wallet();
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, VIEW.mixBoxHash, 5, 0x60, "2000000", asset(LJTEST, Q)));
    const reads = () => t.koios.calls.filter((c) => c.path === "credential_utxos").length;
    const before = reads();
    expect(await lj.room("preprod", TOKEN)).toEqual({ others: 5, free: 5 });
    expect(await lj.room("preprod", ADA)).toEqual({ others: ADA_ROWS.length, free: ADA_ROWS.length });
    expect(reads() - before).toBe(1);
    // The classic pool's too: retired, it's still read, for the boxes the wallet may have there.
    const boxes = [NETWORKS.preprod.lovejoin!.mixBox, ADA_VIEW.mixBoxHash, VIEW.mixBoxHash].sort();
    const read = t.koios.calls.filter((c) => c.path === "credential_utxos").at(-1)!;
    expect([...(read.body._payment_credentials as string[])].sort()).toEqual(boxes);
  });
});

/** Ogmios's answer when a script a transaction runs fails there: the network measures it differently. */
const REFUSED = {
  jsonrpc: "2.0",
  method: "evaluateTransaction",
  error: { code: 3010, message: "Some scripts of the transactions terminated with error(s).", data: [] },
};

/**
 * A box of the wallet's own in the 5 ₳ pool, or in the 5 ₳ pool whose boxes sit at `mixBox`, which Koios says a mix
 * there made (what the wallet asks of a box no record accounts for). The classic pool's, before chunk 44.
 */
async function ownBox(t: T, tx: string, mixBox = ADA_VIEW.mixBoxHash): Promise<KoiosUtxo> {
  const address = bech32("addr_test", Uint8Array.from([0x70, ...Buffer.from(mixBox, "hex")]));
  t.koios.txSpends.set(tx.repeat(32), [{ payment_addr: { bech32: address, cred: mixBox } }]);
  const datum = await ownDatum(t.wallet);
  const box = { tx_hash: tx.repeat(32), tx_index: 0, address, payment_cred: mixBox, value: "5000000", inline_datum: { bytes: datum, value: {} } };
  return { ...POOL[0]!, ...box } as KoiosUtxo;
}

/** Session 0, the recorded swap of ADA for MIN approved through Lovejoin as `lovejoin` has it; `auto`, more of its record. */
async function approvedSwap(t: T, lovejoin: object, auto: object = {}): Promise<void> {
  await t.store.set("sessions.preprod", {
    next: 1,
    sessions: [
      {
        index: 0,
        ownStake: true,
        createdAt: t.clock.now,
        txs: [{ kind: "out", txHash: OUT, at: t.clock.now, confirmed: true }],
        swap: { ...minswapEstimate.ask, amountOut: "906594100", minAmountOut: "902083681" },
        auto: { approved: { minAmountOut: "902083681", fund: { lovelace: "40000000", tokens: [] } }, direct: false, lovejoin, ...auto },
      },
    ],
  });
}

/** The wallet's private balance holding `lovelace` more, in one UTxO of its own. */
async function privately(t: T, lovelace: string): Promise<void> {
  const wasm = loadTestWasm();
  const datum = await t.wallet.withKeys((keys) => Buffer.from(wasm.registerToDatum(wasm.rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
  t.koios.added.push({ ...ownedUtxos[0]!, tx_hash: "d1".repeat(32), tx_index: 0, value: lovelace, inline_datum: { bytes: datum, value: {} } } as KoiosUtxo);
}

describe("34e's review findings, each with a test", SLOW, () => {
  it("mixes a return's ADA through the 5 ₳ pool when its token's pool refuses the mix, and says why the token comes back (1)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    await siteSession(t);
    const tokenBoxes = strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q));
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...tokenBoxes,
    );
    // The network refuses any mix in the token pool: it measures its scripts differently.
    const theirs = new Set(tokenBoxes.map((u) => `${u.tx_hash}#${u.tx_index}`));
    const draws = (cbor: string) => txInputs(Buffer.from(cbor, "hex")).some((o) => theirs.has(o));
    t.koios.evaluation = (body: { params: { transaction: { cbor: string } } }) => (draws(body.params.transaction.cbor) ? REFUSED : AGREES);
    const review = await sessions.backBuild("preprod", 0);
    // As 1.5.0 would have, the ADA still goes through Lovejoin, in its pool alone: the 5 ₳ pool's since chunk 44.
    expect(review.lovejoinSkipped).toBeUndefined();
    expect(review.lovejoin!.boxes).toBeGreaterThanOrEqual(1);
    expect(review.lovejoin?.parts).toBeUndefined();
    expect(review.lovejoin?.ways).toEqual([
      {
        policyId: VIEW.token.policyId,
        assetName: VIEW.token.assetName,
        pool: TOKEN,
        quantity: Q.toString(),
        boxes: 0,
        pools: [TOKEN],
        skipped: tr("lj.tokens.skip.warn.failed"),
        // Under S0d's least, as its pool's `stuck` would be said (chunk 51, gap-g5#1); shown only where boxes go in.
        cantPayPart: true,
      },
    ]);
    // The token comes back with the return; no transaction of the chain draws a box of its pool.
    expect(review.tokens).toContainEqual({ policyId: VIEW.token.policyId, assetName: VIEW.token.assetName, quantity: (2n * Q).toString() });
    for (const tx of (await kept(t)).chain!) expect(draws(tx.txCbor)).toBe(false);
  });

  /** Session 0's return holding LJTEST beside 40 ₳ and its 5 ₳ collateral, the token's pool `tokens` boxes deep. */
  async function tokenReturn(t: T, { tokens = 6, ada = true } = {}) {
    await siteSession(t);
    const tokenBoxes = strangers(t, VIEW.mixBoxHash, tokens, 0x60, "2000000", asset(LJTEST, Q));
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...(ada ? ADA_ROWS : []),
      ...tokenBoxes,
    );
    const refs = new Set(tokenBoxes.map((u) => `${u.tx_hash}#${u.tx_index}`));
    return { tokenBoxes, draws: (cbor: string) => txInputs(Buffer.from(cbor, "hex")).some((o) => refs.has(o)) };
  }

  it("leaves a token's pool its review named out when that pool can't take a box now, and says so (chunk 51, t1g#4)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    const { tokenBoxes, draws } = await tokenReturn(t);
    // Another chain of the wallet's holds every box of the token's pool.
    await t.session.set(`${SESSION_RESERVED_PREFIX}preprod`, { other: { inputs: tokenBoxes.map((u) => `${u.tx_hash}#${u.tx_index}`), collateral: [] } });
    const review = await sessions.backBuild("preprod", 0, false, { [LJTEST]: TOKEN });
    expect(review.lovejoin?.ways).toMatchObject([{ boxes: 0, skipped: tr("lj.tokens.skip.warn.poolCant") }]);
    for (const tx of (await kept(t)).chain ?? []) expect(draws(tx.txCbor)).toBe(false);
  });

  it("lets go of what each try of a chain across pools drew when the network doesn't know a box of it (chunk 51, t1g#9)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1, lovejoinCollateral: false });
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    const sessions = runner(t, lj);
    // 20 boxes of the token's pool, so it takes a box at every try; the network knows none of them.
    const { tokenBoxes } = await tokenReturn(t, { tokens: 20 });
    const refs = new Set(tokenBoxes.map((u) => `${u.tx_hash}#${u.tx_index}`));
    t.koios.evaluation = (body: { params: { transaction: { cbor: string } } }) => {
      const box = txInputs(Buffer.from(body.params.transaction.cbor, "hex")).find((o) => refs.has(o));
      if (!box) return AGREES;
      const [id, index] = box.split("#");
      return {
        jsonrpc: "2.0",
        method: "evaluateTransaction",
        error: { code: 3117, message: "Unknown transaction input", data: { unknownOutputReferences: [{ transaction: { id }, index: Number(index) }] } },
      };
    };
    // Koios is behind, so another try later: nothing lets go of the last try's boxes but the try itself.
    await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.poolDrifted"));
    const room = (await lj.room("preprod", TOKEN))!;
    expect(room.free).toBe(room.others);
  });

  it("holds both pools' boxes it draws while the network checks a chain across them (chunk 51, t1g#10)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1, lovejoinCollateral: false });
    const lj = pooled(t, [ADA_POOL, TOKEN_POOL]);
    const sessions = runner(t, lj);
    await tokenReturn(t);
    // Ogmios held: the review waits at the network's check of its first mixes.
    const real = t.koios.fetch;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let asked!: () => void;
    const checking = new Promise<void>((resolve) => (asked = resolve));
    t.koios.fetch = async (url, init) => {
      if (url.endsWith("/ogmios")) {
        asked();
        await gate;
      }
      return real(url, init);
    };
    const built = sessions.backBuild("preprod", 0);
    await checking;
    const [ada, token] = [await lj.room("preprod", ADA), await lj.room("preprod", TOKEN)];
    open();
    const review = await built;
    expect(review.lovejoin?.ways).toMatchObject([{ pool: TOKEN }]);
    expect(review.lovejoin!.ways![0]!.boxes).toBeGreaterThan(0);
    expect(token!.free).toBeLessThan(token!.others);
    expect(ada!.free).toBeLessThan(ada!.others);
  });

  it("asks the network about each pool's first mix of a chain across them, and leaves out the one it refuses (chunk 51, t1g#11)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1, lovejoinCollateral: false });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    await tokenReturn(t);
    // The network refuses any mix in the 5 ₳ pool, the token's leg before it.
    const adaRefs = new Set(ADA_ROWS.map((u) => `${u.tx_hash}#${u.tx_index}`));
    const drawsAda = (cbor: string) => txInputs(Buffer.from(cbor, "hex")).some((o) => adaRefs.has(o));
    t.koios.evaluation = (body: { params: { transaction: { cbor: string } } }) => (drawsAda(body.params.transaction.cbor) ? REFUSED : AGREES);
    const review = await sessions.backBuild("preprod", 0);
    // No transaction of what's kept draws a box of the 5 ₳ pool.
    for (const tx of (await kept(t)).chain ?? []) expect(drawsAda(tx.txCbor)).toBe(false);
    expect(review.lovejoin?.parts).toBeUndefined();
  });

  it("brings a swap's token back directly when the private balance pays for the swap but not its boxes, rather than refuse the swap (2)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]));
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    // The private balance as the fakes have it, about 29.5 ₳: the swap, its collateral and the fee, as 1.5.0 funded
    // it, but not a box of MIN beside them, about 9.8 ₳ more.
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    const out = await sessions.outBuild("preprod", quote);
    expect(out.lovejoin?.fund).toBeUndefined();
    // Its collateral's mix's reserve beside it, the 5 ₳ pool shown (tailReserve).
    expect(BigInt(out.payments[0]!.lovelace)).toBe(BigInt(quote.fund.lovelace) + BigInt(loadTestWasm().lovejoinCollateralReserve()));
    expect(out.lovejoin!.ways![0]).toMatchObject({ pool: min.id, boxes: 0, mixes: 0, skipped: tr("lj.tokens.skip.warn.balance") });
    // Its approval has MIN come back directly, as the review said.
    await sessions.outSubmit("preprod", out.txHash);
    const book = (await t.store.get<{ sessions: Array<{ auto: { lovejoin?: { tokens?: unknown } } }> }>("sessions.preprod"))!;
    expect(book.sessions[0]!.auto.lovejoin?.tokens).toEqual({ [MIN_UNIT]: null });
  });

  it("mixes again four a mix with the boxes that fit at four, the rest for the next press (the owner's test of 1.6.0)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 2 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    t.koios.addedToAccounts.push(...ADA_ROWS, await ownBox(t, "d6"), await ownBox(t, "d7"));
    // Two boxes two waves deep: four a mix takes 15 of the pool's 20 for each, so one; three takes 8 each, so both.
    // Four went three, both boxes; four now goes, with one, and says three would take two.
    const out = await sessions.againBuild("preprod", false, ADA);
    expect(out.mix).toMatchObject({ boxes: 1, owned: 2, again: true, depth: 2, mixes: 5, width: 4, atThree: 2 });
    expect(out.mix.fellBack).toBeUndefined();
    // The review's switch turned to three: both, three a mix, as Settings' three would.
    const three = await sessions.againBuild("preprod", false, ADA, 3);
    expect(three.mix).toMatchObject({ boxes: 2, owned: 2, mixes: 8, lovelace: "9100000" });
    expect(three.mix.width).toBeUndefined();
    expect(three.mix.atThree).toBeUndefined();
  });

  it("funds Mix my boxes again at three where four takes none, whatever Settings says (4)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 2 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    // Twelve in the pool: four a mix needs 15 for a box, three 8.
    t.koios.addedToAccounts.push(...ADA_ROWS.slice(0, 12), await ownBox(t, "d6"), await ownBox(t, "d7"));
    const out = await sessions.againBuild("preprod", false, ADA);
    expect(out.mix).toMatchObject({ boxes: 1, owned: 2, again: true, depth: 2, mixes: 4, fellBack: tr("lj.width.warn.short") });
    expect(out.mix.width).toBeUndefined();
  });

  it("prices a swap's return at three where four can't take what three would, as the return goes (5)", async () => {
    // Stop: the 40 ₳ funded pays four 5 ₳ boxes three a mix, three four a mix, and twelve of the pool's boxes have room
    // for one at three, none at four.
    const t = await wallet();
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    // Approved on 1.8.0, priced in the 5 ₳ pool's boxes (its `box`): one with none is 1.7.2's, its return no more than
    // the classic pool's count (1.8.0's release review, critic#4).
    await approvedSwap(t, { depth: 2, delay: "1-6", width: 4, box: "5000000" });
    t.koios.addedToAccounts.push(...ADA_ROWS.slice(0, 12));
    const stop = (await sessions.stopCost("preprod", 0))!;
    expect(stop.skipped).toBeUndefined();
    expect(stop).toMatchObject({ boxes: 1, of: 4, mixes: 4, fellBack: tr("lj.width.warn.short") });
    expect(stop.width).toBeUndefined();

    // The review: a stop's 12 ₳ (a 6 ₳ swap's funding) pays no 5 ₳ box four a mix (13.25 ₳), one three a mix (10.3 ₳),
    // which its return makes. The recorded 10 ₳ swap's 16 ₳ pays one either way.
    const s = await wallet();
    await s.deps.preferences.set({ lovejoinWidth: 4 });
    const reviewing = runner(s, pooled(s, [ADA_POOL]));
    s.koios.addedToAccounts.push(...ADA_ROWS);
    const quote = await reviewing.quote("preprod", { ...minswapEstimate.ask, amount: "6000000" });
    const out = await reviewing.outBuild("preprod", quote);
    expect(out.lovejoin?.ifStopped).toMatchObject({ boxes: 1, mixes: 4, fellBack: tr("lj.width.warn.cost") });
  });

  it("offers a return's collateral by what three a mix pays for, the width four falls back to (6)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    await siteSession(t);
    // 12 ₳ and no 5 ₳ to put up: a 5 ₳ box two waves deep takes 10.3 ₳ three a mix, 13.25 ₳ four.
    t.koios.addedToAccounts.push(atSession(OUT, 0, "12000000"), ...ADA_ROWS);
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoinSkipped).toBe(tr("sess.skip.warn.noCollateral"));
  });

  it("goes three when neither width has room, so a refusal says what three needs (7)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4, lovejoinDepth: 2 });
    const lj = pooled(t, [ADA_POOL]);
    // One box of the wallet's and seven others: a box two waves deep needs 8 others three a mix, 15 four.
    t.koios.addedToAccounts.push(...ADA_ROWS.slice(0, 7), await ownBox(t, "d6"));
    await expect(lj.againBoxes("preprod", false, ADA)).rejects.toThrow(
      tr("lj.notEnough", { others: 7, count: 1, deep: tr("sess.skip.warn.deep", { count: 2 }), needed: 8 }),
    );
    // A session's return into the same pool says three's need too.
    const sessions = runner(t, lj);
    await siteSession(t);
    t.koios.addedToAccounts.push(atSession(OUT, 0, "40000000"), atSession(OUT, 1, "5000000"));
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoinSkipped).toBe(tr("lj.skip.warn.needsMore", { others: 7, needed: 8 }));
  });

  it("gives no reason for three where three takes no box either, so nothing says it mixes three at a time (1.6.0's release review, 319-worker#0)", () => {
    // The spare ADA pays for boxes, and neither width has room: three, as asked of a refusal, and nothing to say of four.
    expect(wayOver([{ pays: 5, fits: 0, room: 0 }], [{ fits: 0 }])).toEqual({ width: 3 });
    expect(wayOver([{ pays: 1, fits: 0, room: 0 }, { pays: 3, fits: 0, room: 0 }], [{ fits: 0 }, { fits: 0 }])).toEqual({ width: 3 });
    // Where three takes a box, it still says why four didn't go.
    expect(wayOver([{ pays: 5, fits: 0, room: 0 }], [{ fits: 1 }])).toEqual({ width: 3, fellBack: tr("lj.width.warn.short") });
    expect(wayOver([{ pays: 0, fits: 0, room: 4 }], [{ fits: 1 }])).toEqual({ width: 3, fellBack: tr("lj.width.warn.cost") });
    expect(wayOver([{ pays: 0, fits: 0, room: 4 }], [{ fits: 0 }])).toEqual({ width: 3 });
  });

  it("says on a swap's approval that its ADA comes back directly, never also that it mixes three at a time, where the pool has room at neither width (1.6.0's release review, 319-worker#0)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinWidth: 4 });
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    // MIN to sell from the private balance; its ADA, the recorded 906 ₳ out, pays for many 5 ₳ boxes.
    const datum = await t.wallet.withKeys((keys) => Buffer.from(loadTestWasm().registerToDatum(loadTestWasm().rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
    t.koios.added.push({
      ...ownedUtxos[0]!,
      tx_hash: "d1".repeat(32),
      tx_index: 0,
      value: "20000000",
      inline_datum: { bytes: datum, value: {} },
      asset_list: [{ ...asset(MIN_UNIT, 500n), decimals: 0, fingerprint: "asset1min" } as never],
    } as KoiosUtxo);
    // Three of other people's boxes: a box two waves deep takes 8 three a mix, 15 four.
    t.koios.addedToAccounts.push(...ADA_ROWS.slice(0, 3));
    const quote = await sessions.quote("preprod", { ...minswapEstimate.ask, tokenIn: MIN_UNIT, tokenOut: "lovelace", amount: "500" });
    const out = await sessions.outBuild("preprod", quote);
    expect(out.lovejoin?.skipped).toBe(tr("sess.skip.warn.poolFree", { count: 3, deep: tr("sess.skip.warn.deep", { count: 2 }), needs: 8 }));
    expect(out.lovejoin?.fellBack).toBeUndefined();
    // Nothing goes as things are: its return decides, at the width asked.
    expect(out.lovejoin?.boxes).toBe(0);
    // Stop's cost of a swap approved four wide, with the same pool: the same rule.
    await approvedSwap(t, { depth: 2, delay: "1-6", width: 4 });
    const stop = (await sessions.stopCost("preprod", 0))!;
    expect(stop.skipped).toBeDefined();
    expect(stop.fellBack).toBeUndefined();
  });

  it("asks for no pool list as the user types a swap, nor for a return whose spare ADA pays for no box (9)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    let listed = 0;
    const lj = pooled(t, [ADA_POOL, min.ref], {
      pools: async () => {
        listed++;
        return [ADA_POOL, min.ref];
      },
      known: async () => [ADA_POOL, min.ref],
    });
    const sessions = runner(t, lj);
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    // As the user types, the token's pool is named from what the wallet holds already.
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    expect(quote.lovejoin?.ways?.[0]).toMatchObject({ pool: min.id, boxes: 1 });
    expect(listed).toBe(0);
    // A site's session holding a box's worth of MIN and no spare ADA: no list asked for, and no pool read. Its
    // collateral kept out of the 5 ₳ pool, now shown (Settings' switch off): that mix reads the pool as it decides,
    // whatever the spare pays for (the owner, 2026-10-23).
    await t.deps.preferences.set({ lovejoinCollateral: false });
    await siteSession(t);
    t.koios.addedToAccounts.push(atSession(OUT, 0, "2000000", [asset(MIN_UNIT, MIN_Q)]), atSession(OUT, 1, "5000000"));
    const poolReads = () => t.koios.calls.filter((c) => c.path === "credential_utxos" && c.body._payment_credentials.includes(min.mixBox)).length;
    const reads = poolReads();
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin).toBeUndefined();
    expect(listed).toBe(0);
    expect(poolReads()).toBe(reads);
  });

  it("reads the parameters once at a swap's review: for its funding, and whether a pool of its token takes a box (9)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]));
    await privately(t, "100000000");
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    const params = () => t.koios.calls.filter((c) => c.path === "epoch_params").length;
    const before = params();
    const out = await sessions.outBuild("preprod", quote);
    expect(out.lovejoin!.ways![0]).toMatchObject({ pool: min.id, boxes: 1 });
    expect(params() - before).toBe(1);
  });

  it("reads the parameters once at Mix my boxes again's review from the private balance, as a swap's (1.6.0's release review, 318-worker#3)", async () => {
    const t = await wallet();
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    t.koios.addedToAccounts.push(...ADA_ROWS, await ownBox(t, "d6"), await ownBox(t, "d7"));
    const params = () => t.koios.calls.filter((c) => c.path === "epoch_params").length;
    const before = params();
    // Its collateral's reserve and its funding, from one read.
    expect((await sessions.againBuild("preprod", false, ADA)).mix).toMatchObject({ again: true, owned: 2 });
    expect(params() - before).toBe(1);
  });

  it("takes no more of a swap's token into its pool than its review showed, whatever its fill brought (10)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]));
    const fill = "f1".repeat(32);
    // Approved for one box of MIN; the fill brought two boxes' worth, and the ADA pays for both.
    await approvedSwap(
      t,
      { depth: 1, delay: "1-6", tokens: { [MIN_UNIT]: min.id }, tokenBoxes: { [MIN_UNIT]: 1 } },
      { filled: t.clock.now, fills: [fill] },
    );
    t.koios.addedToAccounts.push(
      atSession(fill, 0, "2000000", [asset(MIN_UNIT, 2n * MIN_Q)]),
      atSession(OUT, 0, "30000000"),
      atSession(OUT, 1, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, min.mixBox, 4, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin?.parts?.[0]).toEqual({ pool: min.id, boxes: 1 });
    const tokens = Object.fromEntries(review.tokens.map((x) => [x.policyId + x.assetName, x.quantity]));
    expect(tokens[MIN_UNIT]).toBe(MIN_Q.toString());
  });
});

describe("34e's fixes' review, each with a test", SLOW, () => {
  it("brings a swap's token back directly when its boxes beside the swap can't be funded for any reason of Lovejoin's, and refuses a swap its balance can't pay (1)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    let swap = "";
    const amounts = new Set<string>();
    const wasm = loadTestWasm();
    let why = "Spending 30 UTxOs at once needs more computation than a transaction may use";
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]), {
      // The funding with the token's boxes beside the swap takes more of the private balance's UTxOs than its parts
      // can spend (a funding goes in parts since the owner's test of 1.6.0); the swap's own fits.
      buildWithdrawParts: (key: Parameters<typeof wasm.buildWithdrawParts>[0], request: string) => {
        const amount = (JSON.parse(request) as { payments: Array<{ lovelace: string }> }).payments[0]!.lovelace;
        amounts.add(amount);
        if (why.startsWith("Not enough") || BigInt(amount) > BigInt(swap)) throw new Error(why);
        return wasm.buildWithdrawParts(key, request);
      },
    });
    await privately(t, "100000000");
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    swap = quote.fund.lovelace;
    const out = await sessions.outBuild("preprod", quote);
    expect(out.lovejoin?.fund).toBeUndefined();
    expect(out.lovejoin!.ways![0]).toMatchObject({ pool: min.id, boxes: 0, skipped: tr("lj.tokens.skip.warn.balance") });
    expect(BigInt(out.payments[0]!.lovelace)).toBe(BigInt(swap));
    // The swap's own funding refused too: refused as before, its boxes tried first, each with its collateral's mix's
    // reserve and then without it, the 5 ₳ pool shown (323-worker#0).
    why = "Not enough ADA in the Seedelf balance for this, its fee and the change";
    amounts.clear();
    await expect(sessions.outBuild("preprod", quote)).rejects.toThrow(tr("sess.notEnoughPrivate"));
    expect(amounts.size).toBe(4);
    expect(amounts).toContain(swap);
    expect(amounts).toContain((BigInt(swap) + BigInt(loadTestWasm().lovejoinCollateralReserve())).toString());
  });

  it("counts a swap's token boxes' ADA in what Stop brings back through Lovejoin (5)", async () => {
    const t = await wallet();
    const sessions = runner(t, pooled(t, [ADA_POOL]));
    // 40 ₳ for the swap and 15.3 ₳ for its token's boxes, one wave deep: 6 boxes of 5.95 ₳ without the boxes' ADA, 9
    // with it, the 1.5 ₳ the deposit takes aside.
    // Approved on 1.8.0 (its `box`; critic#4).
    await approvedSwap(t, { depth: 1, delay: "1-6", fund: "15300000", box: "5000000" });
    t.koios.addedToAccounts.push(...ADA_ROWS);
    expect((await sessions.stopCost("preprod", 0))!.boxes).toBe(9);
  });

  it("prices a funding named no pool, as a page may send it, in the classic pool (6)", async () => {
    const t = await wallet();
    const lj = pooled(t, [ADA_POOL]);
    expect(await lj.funding("preprod", 1, false, undefined, null as never)).toEqual(await lj.funding("preprod", 1));
  });

  it("looks for a box in a token's cheapest pool before reading the pools, as the most used may be any of them (7)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    // Two MIN pools: the first shown 8 ₳ a box, the other 4.5 ₳, used more.
    const dear = await minPool(t, "8000000");
    t.koios.addedToAccounts = t.koios.addedToAccounts.filter((u) => ![`e1`, `e5`].some((x) => u.tx_hash === x.repeat(32)));
    const cheap = await minPool(t, "4500000", ["e2", "e6"]);
    const sessions = runner(t, pooled(t, [ADA_POOL, dear.ref, cheap.ref]));
    await siteSession(t);
    // 900 MIN and 8 ₳: a box of the cheap pool (4.5 ₳ and a mix), none of the dear one's nor the 5 ₳ pool's.
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "2000000", [asset(MIN_UNIT, MIN_Q)]),
      atSession(OUT, 1, "8000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, dear.mixBox, 2, 0x90, "8000000", asset(MIN_UNIT, MIN_Q)),
      ...strangers(t, cheap.mixBox, 3, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin?.parts?.[0]).toEqual({ pool: cheap.id, boxes: 1 });
  });

  it("funds a tile's mix at the width the pool check chose, though Settings changes meanwhile (4)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const lj = pooled(t, [ADA_POOL]);
    const sessions = runner(t, lj);
    t.koios.addedToAccounts.push(...ADA_ROWS);
    // Settings goes to four just after the pool check found three: the funding is three's still.
    const fits = lj.fits.bind(lj);
    lj.fits = async (...args: Parameters<typeof lj.fits>) => {
      const way = await fits(...args);
      await t.deps.preferences.set({ lovejoinWidth: 4 });
      return way;
    };
    const out = await sessions.mixOutBuild("preprod", 1, { pool: ADA });
    expect(out.mix.width).toBeUndefined();
    expect(out.mix.lovelace).toBe((1_500_000 + 5_000_000 + 950_000).toString());
  });
});

describe("what the screens read of the planner (chunk 34's 34f)", SLOW, () => {
  it("builds a swap's funding with its switch off with no token boxes, and names each pool's box value when on", async () => {
    const t = await wallet();
    const min = await minPool(t);
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]));
    const wasm = loadTestWasm();
    const datum = await t.wallet.withKeys((keys) => Buffer.from(wasm.registerToDatum(wasm.rerandomize(keys.seedelf.baseRegister()))).toString("hex"));
    t.koios.added.push({ ...ownedUtxos[0]!, tx_hash: "d1".repeat(32), tx_index: 0, value: "100000000", inline_datum: { bytes: datum, value: {} } } as KoiosUtxo);
    t.koios.addedToAccounts.push(...ADA_ROWS, ...strangers(t, min.mixBox, 8, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)));
    const quote = await sessions.quote("preprod", minswapEstimate.ask);
    // On, as Settings has it: the pool's box value comes with it, for the approval's words and Change.
    const on = await sessions.outBuild("preprod", quote);
    expect(on.lovejoin?.on).toBe(true);
    expect(on.lovejoin?.values?.[min.id]).toEqual({ lovelace: "4500000", token: { policyId: MIN.policy, assetName: MIN.name, quantity: MIN_Q.toString() } });
    // The switch turned off, built again: nothing for the token's boxes, which would come back directly with the rest.
    const off = await sessions.outBuild("preprod", quote, undefined, undefined, false);
    expect(off.lovejoin?.on).toBe(false);
    expect(off.lovejoin?.fund).toBeUndefined();
    expect(off.lovejoin?.ways).toBeUndefined();
    expect(BigInt(off.payments[0]!.lovelace)).toBe(BigInt(quote.fund.lovelace));
    // And turned on again over Settings' off: funded as before.
    await t.deps.preferences.set({ lovejoinReturns: false });
    const again = await sessions.outBuild("preprod", quote, undefined, undefined, true);
    expect(again.lovejoin?.on).toBe(true);
    expect(again.lovejoin?.fund).toBe(on.lovejoin?.fund);
  });

  it("names the box value of each pool a return's review shows, the 5 ₳ pool's its ADA goes into too (chunk 44)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    await siteSession(t);
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]),
      atSession(OUT, 1, "40000000"),
      atSession(OUT, 2, "5000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin?.parts?.[0]).toEqual({ pool: TOKEN, boxes: 2 });
    // And what Change's list says of each: the 2 ₳ box is under S0d's least (chunk 51, gap-g5#1).
    expect(review.lovejoin?.values).toEqual({
      [TOKEN]: { lovelace: "2000000", token: VIEW.token, cantPayPart: true },
      [ADA]: { lovelace: ADA_VIEW.boxLovelace },
    });
  });

  it("says a return whose only box would be a token's wants its collateral, as it does for an ADA box (34e, for 34f)", async () => {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, TOKEN_POOL]));
    await siteSession(t);
    // A box's worth of LJTEST and 6 ₳: a box of it (2 ₳, a mix and the deposit's reserve), never a 5 ₳ box beside it;
    // and no 5 ₳ UTxO at the account for the mixes to put up.
    t.koios.addedToAccounts.push(
      atSession(OUT, 0, "3000000", [asset(LJTEST, Q)]),
      atSession(OUT, 1, "6000000"),
      ...ADA_ROWS,
      ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)),
    );
    const review = await sessions.backBuild("preprod", 0);
    // It comes back directly, and says it's for want of the collateral, which Put in 5 ₳ offers to fix.
    expect(review.lovejoin).toBeUndefined();
    expect(review.lovejoinSkipped).toBe(tr("sess.skip.warn.noCollateral"));
  });

  it("counts a swap's fill for that offer, in the pool its approval chose, and none its approval sent back (34f's review, 7)", async () => {
    const t = await wallet();
    const min = await minPool(t);
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const sessions = runner(t, pooled(t, [ADA_POOL, min.ref]));
    const fill = "f1".repeat(32);
    const session = (tokens: Record<string, string | null>) => ({
      next: 1,
      sessions: [
        {
          index: 0,
          ownStake: true,
          createdAt: t.clock.now,
          txs: [{ kind: "out", txHash: OUT, at: t.clock.now, confirmed: true }],
          swap: { ...minswapEstimate.ask, amountOut: "906594100", minAmountOut: "902083681" },
          auto: {
            approved: { minAmountOut: "902083681", fund: { lovelace: "16000000", tokens: [] } },
            direct: false,
            lovejoin: { depth: 1, delay: "1-6", tokens },
            filled: t.clock.now,
            fills: [fill],
          },
        },
      ],
    });
    // Its fill brought a box's worth of MIN; 7.2 ₳ at the account pays a MIN box (4.5 ₳, a mix and the reserve:
    // 6.95 ₳), not a 5 ₳ one (7.45 ₳); and no 5 ₳ UTxO for the mixes.
    t.koios.addedToAccounts.push(
      atSession(fill, 0, "2000000", [asset(MIN_UNIT, 902_083_681n)]),
      atSession(OUT, 0, "7200000"),
      ...ADA_ROWS,
      ...strangers(t, min.mixBox, 2, 0x80, "4500000", asset(MIN_UNIT, MIN_Q)),
    );
    await t.store.set("sessions.preprod", session({ [MIN_UNIT]: min.id }));
    expect((await sessions.backBuild("preprod", 0)).lovejoinSkipped).toBe(tr("sess.skip.warn.noCollateral"));
    // Approved to come back directly: no box of it is wanted, so no 5 ₳ for its mixes.
    await t.store.set("sessions.preprod", session({ [MIN_UNIT]: null }));
    expect((await sessions.backBuild("preprod", 0)).lovejoinSkipped).not.toBe(tr("sess.skip.warn.noCollateral"));
  });
});

// The owner's calls (2026-10-22 and 2026-10-23): a session's 5 ₳ collateral is mixed once on its way into a shown 5 ₳
// pool, rather than back with the rest under the session's history, wherever its return goes through Lovejoin. Its
// chain's mixes need it as collateral, so it goes last: a deposit puts it into a box, then one mix under giveme.my's
// collateral moves that box with two of other people's, once the deposit is on chain, and the return sweeps the rest.
// Since chunk 44 the return's ADA goes into that same 5 ₳ pool, so its chain and its collateral's mix draw from one.
describe("a return's 5 ₳ collateral mixed once into the 5 ₳ pool (the owner, 2026-10-23)", SLOW, () => {
  type Out = { index: number; address: string; value: { ada: { lovelace: number } }; datum?: string };
  type Step = { kind: string; txCbor: string; txHash: string; fee: string; tail?: true; giveme?: true };
  type TailRecord = {
    id: string;
    session?: number;
    leaves: Array<{ txHash: string; txIndex: number; pool?: string }>;
    tail?: { deposit: string; mix: string; pool: string; tries: number; scheduled?: true; over?: true; landed?: number };
    ended?: number;
    delay?: LovejoinDelay;
  };
  type Schedule = {
    chains: TailRecord[];
    pools?: Record<string, { due: number[] }>;
    mixes?: Array<{ id: string; shares: Array<{ pool?: string; boxes: number }> }>;
  };
  /** What `txCbor` pays, each output as Ogmios has it. */
  const paid = (txCbor: string) => JSON.parse(loadTestWasm().ogmiosUtxos(txCbor)) as Out[];
  /** Pool `mixBox`'s address, where its boxes sit. */
  const boxAddress = (mixBox: string) => bech32("addr_test", Uint8Array.from([0x70, ...Buffer.from(mixBox, "hex")]));
  const schedule = async (t: T) => (await t.store.get<Schedule>("lovejoin.preprod"))!;
  const steps = async (t: T) => (await kept(t)).chain as Step[];
  const spent = (tx: { txCbor: string }) => txInputs(Buffer.from(tx.txCbor, "hex"));
  /** The box `step` made at `index` in pool `mixBox`, as Koios would list it there. */
  const listed = (step: Step, out: Out, mixBox: string): KoiosUtxo =>
    ({
      ...POOL[0]!,
      tx_hash: step.txHash,
      tx_index: out.index,
      address: out.address,
      payment_cred: mixBox,
      value: String(out.value.ada.lovelace),
      datum_hash: null,
      inline_datum: { bytes: out.datum!, value: {} },
      asset_list: [],
    }) as KoiosUtxo;

  /** What pays for one 5 ₳ box one wave deep beside its collateral's mix: 7.45 ₳ a box, 13.4 ₳ two. */
  const ONE_BOX = "10000000";
  /** And two waves deep: 10.3 ₳ a box, 19.1 ₳ two. */
  const ONE_DEEP = "14000000";

  /**
   * A site's session holding `lovelace` and its 5 ₳ collateral, and a 5 ₳ pool with `others` of other people's boxes
   * (`theirs`): the pool its return's ADA goes into too since chunk 44, so 20 of them, for the chain's own mixes and
   * its collateral's.
   */
  async function setUp(lovelace = "40000000", others = 20) {
    const t = await wallet();
    await t.deps.preferences.set({ lovejoinDepth: 1 });
    const five = await adaPool(t);
    const lj = pooled(t, [five.ref]);
    await siteSession(t);
    const theirs = strangers(t, five.mixBox, others, 0x81, "5000000");
    t.koios.addedToAccounts.push(atSession(OUT, 1, lovelace), atSession(OUT, 2, "5000000"), ...theirs);
    return { t, five, lj, theirs, sessions: runner(t, lj) };
  }

  it("goes last in a chain's return: its deposit, then its mix of two other people's boxes, then the return", async () => {
    const { t, five, theirs, sessions } = await setUp();
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin!.boxes).toBeGreaterThanOrEqual(1);
    const chain = await steps(t);
    expect(chain.map((x) => x.kind)).toEqual(["deposit", ...Array(review.lovejoin!.mixes).fill("mix"), "deposit", "mix", "back"]);
    const [deposit, mix, back] = chain.slice(-3) as [Step, Step, Step];
    expect(deposit.tail && !deposit.giveme).toBe(true);
    expect(mix.tail && mix.giveme).toBe(true);
    expect(chain.slice(0, -3).some((x) => x.tail || x.giveme)).toBe(false);
    expect(review.collateralTail).toMatchObject({ box: { txHash: deposit.txHash }, leaf: { txHash: mix.txHash }, pool: five.id });
    // The deposit spends the session's 5 ₳ and pays it into a box alone at the 5 ₳ pool's mix_box.
    expect(spent(deposit)).toContain(`${OUT}#2`);
    const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
    expect(box.address).toBe(boxAddress(five.mixBox));
    expect(box.value.ada.lovelace).toBe(5_000_000);
    // The mix takes it and two of the others, neither one the chain's own mixes drew from the same pool; the return
    // takes the mix's change and never the 5 ₳.
    expect(spent(mix)).toContain(`${deposit.txHash}#${box.index}`);
    const drawn = new Set(chain.slice(0, -3).flatMap(spent));
    const others = spent(mix).filter((o) => theirs.some((u) => `${u.tx_hash}#${u.tx_index}` === o));
    expect(others).toHaveLength(2);
    expect(others.filter((o) => drawn.has(o))).toEqual([]);
    expect(spent(back).some((o) => o.startsWith(mix.txHash))).toBe(true);
    expect(spent(back)).not.toContain(`${OUT}#2`);
    // Sent, the chain's record holds it, giveme.my not asked of anything while nothing is on chain.
    await sessions.backSubmit("preprod", review.txHash);
    const record = (await schedule(t)).chains.at(-1)!;
    expect(record.tail).toMatchObject({ deposit: deposit.txHash, mix: mix.txHash, pool: five.id, tries: 1 });
    expect(record.leaves).toContainEqual({ ...review.collateralTail!.leaf, pool: five.id });
    expect(t.collateral.asked).toEqual([]);
  });

  it("asks giveme.my for its mix once everything before it is on chain, then sends it and the return", async () => {
    // One box: its deposit, its mix and the collateral's deposit leave the mempool's window room for the mix.
    const { t, five, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const chain = await steps(t);
    expect(chain.length).toBeLessThan(CHAIN_WINDOW + 2);
    const [deposit, mix, back] = chain.slice(-3) as [Step, Step, Step];
    await sessions.backSubmit("preprod", review.txHash);
    // Nothing on chain yet: the runner sends what goes before it, and never asks giveme.my.
    await sessions.runAll("preprod");
    expect(t.koios.submitted.map((b) => txIdOf(b))).toContain(deposit.txHash);
    expect(t.collateral.asked).toEqual([]);
    expect(t.koios.submitted.map((b) => txIdOf(b))).not.toContain(mix.txHash);
    // All of it on chain: the network measures the mix, giveme.my signs it once, and it goes, the return after it.
    t.koios.confirmations = 1;
    const evaluated = t.koios.calls.length;
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([mix.txCbor]);
    expect(t.koios.calls.slice(evaluated).some((c) => c.path.includes("ogmios") && JSON.stringify(c.body).includes(mix.txCbor))).toBe(true);
    const sent = t.koios.submitted.map((b) => txIdOf(b));
    expect(sent).toContain(mix.txHash);
    expect(sent.indexOf(back.txHash)).toBeGreaterThan(sent.indexOf(mix.txHash));
    // Its leaf comes back by itself: a due time in the 5 ₳ pool, beside its chain's own box's there (chunk 44), and a
    // box out under its chain's mix in the list.
    const s = await schedule(t);
    const record = s.chains.at(-1)!;
    expect(record.tail).toMatchObject({ scheduled: true });
    expect(s.pools?.[five.id]?.due).toHaveLength(review.lovejoin!.boxes + 1);
    expect(s.mixes!.find((e) => e.id === record.id)!.shares).toEqual([{ pool: five.id, boxes: review.lovejoin!.boxes + 1 }]);
  });

  it("never asks giveme.my for its mix when the network measures it above what it declares (chunk 51, t1g#8)", async () => {
    const { t, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const [, mix] = (await steps(t)).slice(-3) as [Step, Step, Step];
    await sessions.backSubmit("preprod", review.txHash);
    await sessions.runAll("preprod");
    // All of it on chain, and the network measures the collateral's mix above what it declares (a hard fork's
    // evaluator, say): giveme.my would put its coin up for a mix the network refuses.
    t.koios.confirmations = 1;
    const over = { jsonrpc: "2.0", result: [{ validator: { purpose: "withdraw", index: 0 }, budget: { memory: 20_000_000, cpu: 10_000_000_000 } }] };
    t.koios.evaluation = (body: unknown) => (JSON.stringify(body).includes(mix.txCbor) ? over : AGREES);
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([]);
    expect(t.koios.submitted.map((b) => txIdOf(b))).not.toContain(mix.txHash);
  });

  it("waits out giveme.my behind the chain, then stops, and the runner builds that mix again with fresh boxes", async () => {
    const { t, five, lj, sessions } = await setUp();
    const review = await sessions.backBuild("preprod", 0);
    const chain = await steps(t);
    const [deposit, mix] = chain.slice(-3) as [Step, Step, Step];
    await sessions.backSubmit("preprod", review.txHash);
    t.koios.confirmations = 1;
    // giveme.my refuses: its own read of the chain may be behind Koios's, so it's asked again later.
    t.collateral.answer = { status: 400, body: { error: "transaction fails validation" } };
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([mix.txCbor]);
    expect((await schedule(t)).chains.at(-1)!.tail?.over).toBeUndefined();
    // Past that wait, a refusal stops the chain at its mix: nothing of the tail goes over to a direct return yet.
    t.clock.now += 3 * 60_000 + 1;
    await sessions.runAll("preprod");
    expect(t.koios.submitted.map((b) => txIdOf(b))).not.toContain(mix.txHash);
    const stopped = (await schedule(t)).chains.at(-1)!;
    expect(stopped.tail).toMatchObject({ tries: 1 });
    expect(stopped.tail?.scheduled).toBeUndefined();
    // On chain now: the box in its pool, the deposit's change at the account, what the chain spent gone.
    const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
    const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
    t.koios.addedToAccounts.splice(0, 2);
    t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
    for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
    // Its chain stopped short of the mix: the box is the wallet's not mixed yet, as its record says, nobody asked.
    const calls = t.koios.calls.length;
    const pool = (await lj.status("preprod")).pools!.find((p) => p.id === five.id)!;
    expect(pool.notMixed).toContainEqual({ txHash: deposit.txHash, txIndex: box.index, pool: five.id });
    const asked = t.koios.calls.slice(calls).filter((c) => c.path.includes("tx_info") && JSON.stringify(c.body).includes(deposit.txHash));
    expect(asked).toEqual([]);
    // Built again: its mix takes the box, drawing afresh, and the return after it; giveme.my answers this time.
    t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
    const again = await sessions.backBuild("preprod", 0);
    const resumed = await steps(t);
    expect(resumed.map((x) => x.kind)).toEqual(["mix", "back"]);
    expect(resumed[0]).toMatchObject({ tail: true, giveme: true });
    expect(spent(resumed[0]!)).toEqual(expect.arrayContaining([`${deposit.txHash}#${box.index}`, `${deposit.txHash}#${change.index}`]));
    expect(again.collateralTail).toMatchObject({ box: { txHash: deposit.txHash, txIndex: box.index }, pool: five.id });
    await sessions.backSubmit("preprod", again.txHash);
    const chains = (await schedule(t)).chains;
    expect(chains.find((c) => c.id === stopped.id)!.tail?.over).toBe(true);
    expect(chains.at(-1)!.tail).toMatchObject({ deposit: deposit.txHash, mix: resumed[0]!.txHash, tries: 2 });
    // Its day still runs from when that deposit was first known in, not from the mix built again.
    expect(stopped.tail?.landed).toBeDefined();
    expect(chains.at(-1)!.tail?.landed).toBe(stopped.tail!.landed);
  });

  /** setUp's return sent, stopped at its collateral's mix (giveme.my refused past its wait), all before it on chain. */
  async function stoppedAtMix() {
    const set = await setUp();
    const { t, five, sessions } = set;
    const review = await sessions.backBuild("preprod", 0);
    const chain = await steps(t);
    const deposit = chain.at(-3)!;
    await sessions.backSubmit("preprod", review.txHash);
    t.koios.confirmations = 1;
    t.collateral.answer = { status: 400, body: { error: "transaction fails validation" } };
    await sessions.runAll("preprod");
    t.clock.now += 3 * 60_000 + 1;
    await sessions.runAll("preprod");
    const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
    const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
    t.koios.addedToAccounts.splice(0, 2);
    t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
    for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
    t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
    const stopped = (await schedule(t)).chains.at(-1)!;
    expect(stopped.tail).toMatchObject({ tries: 1 });
    return { ...set, stopped };
  }

  it("keeps a stopped chain's collateral's mix to build again when the chain built in its place never starts", async () => {
    const { t, lj, sessions, stopped } = await stoppedAtMix();
    const again = await sessions.backBuild("preprod", 0);
    // Another of the wallet's chains reserved what this one spends since it was built: it's refused as it starts.
    await lj.reserve("preprod", "another", (await steps(t)) as Parameters<typeof lj.reserve>[2]);
    await expect(sessions.backSubmit("preprod", again.txHash)).rejects.toThrow();
    const chains = (await schedule(t)).chains;
    expect(chains.map((c) => c.id)).not.toContain(again.txHash);
    expect(chains.find((c) => c.id === stopped.id)!.tail?.over).toBeUndefined();
    // Once that's let go, its mix is built again, never a plain return that takes what pays for it.
    await lj.release("preprod", "another");
    const later = await sessions.backBuild("preprod", 0);
    expect((await steps(t)).map((x) => x.kind)).toEqual(["mix", "back"]);
    await sessions.backSubmit("preprod", later.txHash);
    expect((await schedule(t)).chains.at(-1)!.tail).toMatchObject({ tries: 2 });
  });

  it("asks again, rather than stop, while Koios's Ogmios doesn't know the outputs of its own deposit yet", async () => {
    const { t, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const [deposit, mix, back] = (await steps(t)).slice(-3) as [Step, Step, Step];
    await sessions.backSubmit("preprod", review.txHash);
    // On chain as chainStatus reads it, but the evaluation lands on a backend a block behind.
    t.koios.confirmations = 1;
    const box = review.collateralTail!.box;
    const behind = {
      jsonrpc: "2.0",
      method: "evaluateTransaction",
      error: { code: 3117, message: "Unknown transaction input", data: { unknownOutputReferences: [{ transaction: { id: box.txHash }, index: box.txIndex }] } },
    };
    t.koios.evaluation = (body: unknown) => (JSON.stringify(body).includes(mix.txCbor) ? behind : AGREES);
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([]);
    const waiting = (await schedule(t)).chains.at(-1)!;
    expect(waiting.tail?.tries).toBe(1);
    expect(waiting.ended).toBeUndefined();
    // Caught up, asked again a minute later: giveme.my signs it, and it goes, the return after it.
    t.koios.evaluation = AGREES;
    t.clock.now += 60_000;
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([mix.txCbor]);
    const sent = t.koios.submitted.map((b) => txIdOf(b));
    expect(sent).toEqual(expect.arrayContaining([deposit.txHash, mix.txHash, back.txHash]));
  });

  it("stops at its mix, as it did, when Ogmios's own answer says it doesn't know the box, which another wallet's mix may have drawn", async () => {
    const { t, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const mix = (await steps(t)).at(-2)!;
    await sessions.backSubmit("preprod", review.txHash);
    t.koios.confirmations = 1;
    const box = review.collateralTail!.box;
    t.koios.spent.add(`${box.txHash}#${box.txIndex}`);
    // Ogmios names an input it can't find in a 3004's reason alone (seedelf-core's recorded unknown_inputs.json), which
    // the wallet doesn't read: a box gone stops the chain there, never asked again for a day as a backend behind, the
    // return held behind it (1.8.1's release review, r2-worker#1).
    const recorded = readFileSync(new URL("../../../seedelf-core/tests/fixtures/ogmios/unknown_inputs.json", import.meta.url), "utf8");
    const gone = JSON.parse(recorded.replaceAll(`${"a1".repeat(32)}#0`, `${box.txHash}#${box.txIndex}`)) as unknown;
    t.koios.evaluation = (body: unknown) => (JSON.stringify(body).includes(mix.txCbor) ? gone : AGREES);
    await sessions.runAll("preprod");
    expect(t.collateral.asked).toEqual([]);
    const stopped = (await schedule(t)).chains.at(-1)! as TailRecord & { stopped?: string };
    expect(stopped.stopped).toBe(tr("lj.stalePool"));
    expect(stopped.ended).toBeDefined();
  });

  it("lets a box of any pool come back while its mix waits, a day at most (1.6.0's release review, x-scenarios-lj#1)", async () => {
    const { t, five, lj, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const mix = (await steps(t)).at(-2)!;
    await sessions.backSubmit("preprod", review.txHash);
    // Everything before its mix on chain, and Koios's Ogmios a block behind for that mix: it waits, its chain unfinished.
    t.koios.confirmations = 1;
    const box = review.collateralTail!.box;
    const behind = {
      jsonrpc: "2.0",
      method: "evaluateTransaction",
      error: { code: 3117, message: "Unknown transaction input", data: { unknownOutputReferences: [{ transaction: { id: box.txHash }, index: box.txIndex }] } },
    };
    t.koios.evaluation = (body: unknown) => (JSON.stringify(body).includes(mix.txCbor) ? behind : AGREES);
    await sessions.runAll("preprod");
    const waiting = (await schedule(t)).chains.at(-1)!;
    expect(waiting.ended).toBeUndefined();
    expect(waiting.tail?.landed).toBeDefined();
    expect(await lj.chainsSending("preprod")).toBe(true);
    // A box of the wallet's in the 5 ₳ pool comes back meanwhile, by Bring one back now: its chain puts no box in now.
    t.koios.addedToAccounts.push(await ownBox(t, "c7", five.mixBox));
    const before = t.koios.submitted.length;
    expect((await lj.withdrawNow("preprod")).kind).toBe("lovejoin-withdraw");
    expect(t.koios.submitted).toHaveLength(before + 1);
    expect(txInputs(t.koios.submitted.at(-1)!)).toEqual([`${"c7".repeat(32)}#0`]);
    expect(t.koios.submitted.map((b) => txIdOf(b))).not.toContain(mix.txHash);
  });

  it("holds what's left at the account while a lock cut its chain before the collateral's box is listed", async () => {
    const { t, five, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const chain = await steps(t);
    const [deposit, mix] = chain.slice(-3) as [Step, Step, Step];
    await sessions.backSubmit("preprod", review.txHash);
    // Its deposit went, its mix waits on it; then a lock wipes where its chain waits. No page has asked Lovejoin
    // anything since (cuts): the return itself sees the chain was cut, never taking it for one still being sent.
    expect(t.koios.submitted.map((b) => txIdOf(b))).toContain(deposit.txHash);
    await t.wallet.withKeys(() => t.session.remove(`${SESSION_CHAIN_PREFIX}preprod.0`));
    // The deposit's change is listed at the account, but not its box in the pool, and the deposit isn't known on chain
    // yet (a listing a little behind another): a plain return now would take what pays for its mix, so nothing comes
    // back yet.
    const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
    t.koios.missing.add(deposit.txHash);
    t.koios.addedToAccounts.push(atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
    await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.waiting"));
    expect(t.koios.submitted.map((b) => txIdOf(b))).not.toContain(mix.txHash);
    // Its box listed now: the mix is built again, and its day still runs from when that deposit was first known in.
    t.koios.missing.delete(deposit.txHash);
    const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
    t.koios.addedToAccounts.splice(0, 2);
    t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox));
    for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
    const again = await sessions.backBuild("preprod", 0);
    expect((await steps(t)).map((x) => x.kind)).toEqual(["mix", "back"]);
    const cut = (await schedule(t)).chains.at(-1)!;
    expect(cut.tail?.landed).toBe(t.clock.now);
    t.clock.now += 60_000;
    await sessions.backSubmit("preprod", again.txHash);
    expect((await schedule(t)).chains.at(-1)!.tail).toMatchObject({ tries: 2, landed: cut.tail!.landed });
  });

  it("stops waiting on a collateral's deposit that isn't on chain an hour after its chain stopped", async () => {
    const { t, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    const chain = await steps(t);
    const deposit = chain.at(-3)!;
    await sessions.backSubmit("preprod", review.txHash);
    // A lock cuts the chain, wiping where it waits and what the wallet's sends spent, and a node dropped its
    // collateral's deposit: what went before it landed, and what the deposit spends is still at the account.
    await t.wallet.withKeys(async () => {
      await t.session.remove(`${SESSION_CHAIN_PREFIX}preprod.0`);
      await t.session.remove(SESSION_SPENT);
    });
    for (const tx of chain.slice(0, -3)) for (const o of spent(tx)) t.koios.spent.add(o);
    const before = chain.at(-4)!;
    const change = paid(before.txCbor).find((o) => o.address === sessionSwap.address)!;
    t.koios.addedToAccounts.push(atSession(before.txHash, change.index, String(change.value.ada.lovelace)));
    t.koios.missing.add(deposit.txHash);
    await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.waiting"));
    const s = await schedule(t);
    const cut = s.chains.at(-1)!;
    expect(cut.tail?.over).toBeUndefined();
    // An hour on (its chain stopped that long ago: the wallet would lock first), the return goes rather than wait out
    // the day.
    cut.ended! -= 60 * 60_000 + 1;
    await t.store.set("lovejoin.preprod", s);
    const back = await sessions.backBuild("preprod", 0);
    expect(back.txHash).toBeDefined();
    expect((await schedule(t)).chains.find((c) => c.id === cut.id)!.tail?.over).toBe(true);
  });

  it("asks a busy giveme.my again after a minute, then two, then four", async () => {
    const { t, sessions } = await setUp(ONE_BOX);
    const review = await sessions.backBuild("preprod", 0);
    await sessions.backSubmit("preprod", review.txHash);
    t.koios.confirmations = 1;
    t.collateral.answer = { status: 503, body: { error: "busy" } };
    const asks = async (minutes: number) => {
      t.clock.now += minutes * 60_000;
      await sessions.runAll("preprod");
      return t.collateral.asked.length;
    };
    expect(await asks(0)).toBe(1);
    expect(await asks(0)).toBe(1);
    expect(await asks(1)).toBe(2);
    expect(await asks(1)).toBe(2);
    expect(await asks(1)).toBe(3);
    expect(await asks(3)).toBe(3);
    expect(await asks(1)).toBe(4);
    // Busy is never a refusal: the chain still waits for it, not stopped.
    expect((await schedule(t)).chains.at(-1)!.ended).toBeUndefined();
  });

  // 1.6.0's release review: what each of its waits says, its box before a listing shows it, the paths that give its mix
  // up and let the session's money come back, and a switch of public accounts while it waits.
  describe("its waits and its give-ups (1.6.0's release review)", () => {
    /** setUp's return sent, a lock cutting its chain right after its collateral's deposit went: what that left at the account. */
    async function cutAfterDeposit() {
      const set = await setUp(ONE_BOX);
      const { t, sessions } = set;
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const deposit = chain.at(-3)!;
      await sessions.backSubmit("preprod", review.txHash);
      expect(t.koios.submitted.map((b) => txIdOf(b))).toContain(deposit.txHash);
      await t.wallet.withKeys(() => t.session.remove(`${SESSION_CHAIN_PREFIX}preprod.0`));
      for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
      t.koios.addedToAccounts.push(atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
      const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
      return { ...set, review, chain, deposit, box };
    }

    /** The worker's handlers (handlers.ts) over `t`, with `lj` and `sessions`. */
    const contextOf = (t: T, lj: LovejoinService, sessions: SessionService) =>
      ({
        ...(t as unknown as Context),
        lovejoin: lj,
        sessions,
        wasm: loadTestWasm(),
        connector: async (on: boolean) => on,
        version: "1.0.0",
        network: "preprod",
        networks: ["preprod"],
      }) as Context;

    it("says the 5 ₳ pool hasn't enough of other people's boxes for its mix, never that its box isn't in, until there are (323-worker#2)", async () => {
      const { t, five, theirs, sessions, stopped } = await stoppedAtMix();
      // Someone else's mixes took every other box of the pool's since: its box is listed, and its mix has none to draw.
      for (const u of theirs) t.koios.spent.add(`${u.tx_hash}#${u.tx_index}`);
      await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.fewBoxes"));
      expect((await schedule(t)).chains.find((c) => c.id === stopped.id)!.tail?.over).toBeUndefined();
      // Two more of other people's there: its mix is built again, and the return after it.
      t.koios.addedToAccounts.push(...strangers(t, five.mixBox, 2, 0xa1, "5000000"));
      await sessions.backBuild("preprod", 0);
      expect((await steps(t)).map((x) => x.kind)).toEqual(["mix", "back"]);
    });

    it("says the 5 ₳ pool can't be read while discovery doesn't hand it over, never that its box isn't in (323-worker#2)", async () => {
      const { t, stopped } = await stoppedAtMix();
      await expect(runner(t, pooled(t, [])).backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.noPool"));
      expect((await schedule(t)).chains.find((c) => c.id === stopped.id)!.tail?.over).toBeUndefined();
    });

    it("says what Koios answered, never that its box isn't in, while it can't tell whether its deposit went in (323-worker#2)", async () => {
      const { t, sessions } = await cutAfterDeposit();
      const fetch = t.koios.fetch;
      t.koios.fetch = async (url, init) => (url.includes("/tx_status") ? new Response("busy", { status: 503 }) : fetch(url, init));
      const refused = await sessions.backBuild("preprod", 0).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(refused).toBeInstanceOf(KoiosError);
      expect((refused as Error).message).toContain("tx_status");
      // Nothing comes back meanwhile: what's at the account may still pay for its mix.
      expect((await schedule(t)).chains.at(-1)!.tail).toMatchObject({ tries: 1 });
      expect((await schedule(t)).chains.at(-1)!.tail?.over).toBeUndefined();
    });

    it("waits for a listing behind its deposit to show its box, rather than take it for moved and sweep what pays for its mix (323-worker#5)", async () => {
      const { t, five, sessions, deposit, box } = await cutAfterDeposit();
      // On chain, as tx_status says, but the 5 ₳ pool's listing is a little behind and doesn't show its box yet.
      t.koios.confirmations = 1;
      await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.waiting"));
      const cut = (await schedule(t)).chains.at(-1)!;
      expect(cut.tail?.over).toBeUndefined();
      // Its day runs from now, when its deposit was first known in.
      expect(cut.tail?.landed).toBe(t.clock.now);
      // Listed minutes later: its mix is built again, and the return after it, never a plain return.
      t.clock.now += 5 * 60_000;
      t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox));
      const again = await sessions.backBuild("preprod", 0);
      expect((await steps(t)).map((x) => x.kind)).toEqual(["mix", "back"]);
      expect(again.collateralTail).toMatchObject({ box: { txHash: deposit.txHash, txIndex: box.index } });
    });

    it("takes its box, still not listed a quarter of an hour after its deposit was known in, for one a mix moved, and brings the rest back (323-worker#5)", async () => {
      const { t, sessions } = await cutAfterDeposit();
      t.koios.confirmations = 1;
      await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.waiting"));
      // LANDING_MS on (moved back in its record), still not listed: someone else's mix moved it.
      const s = await schedule(t);
      s.chains.at(-1)!.tail!.landed! -= LANDING_MS;
      await t.store.set("lovejoin.preprod", s);
      const back = await sessions.backBuild("preprod", 0);
      expect(back.collateralTail).toBeUndefined();
      expect((await schedule(t)).chains.at(-1)!.tail?.over).toBe(true);
    });

    it("takes its box for moved at once where a send of the wallet's own spent it, as Mix my boxes again does (323-worker#5)", async () => {
      const { t, five, sessions, stopped } = await stoppedAtMix();
      // Its deposit went in minutes ago, and its box is listed; then a transaction of the wallet's own spent it.
      const row = t.koios.addedToAccounts.find((u) => u.tx_hash === stopped.tail!.deposit && u.payment_cred === five.mixBox)!;
      // Spent now, on the wallet's own clock, as every send writes its marks (1.6.0's release review, L4).
      await t.wallet.withKeys(async () =>
        t.session.set(SESSION_SPENT, { ...((await t.session.get<Record<string, number>>(SESSION_SPENT)) ?? {}), [`${row.tx_hash}#${row.tx_index}`]: t.clock.now }),
      );
      const back = await sessions.backBuild("preprod", 0);
      expect(back.collateralTail).toBeUndefined();
      expect((await schedule(t)).chains.find((c) => c.id === stopped.id)!.tail?.over).toBe(true);
    });

    // A send's mark of its box held no longer, SPENT_KEEP_MS gone by on the wallet's own clock, says nothing of a send
    // of the wallet's own now: the box waits for the listing, as any box not listed yet does. Read on the device's clock,
    // which a test's runs ahead of, the mark never lapsed, and the box was taken for moved at once (1.6.0's release
    // review, L4).
    it("reads a send of the wallet's own by the marks it still holds on its own clock, never one held no longer (L4)", async () => {
      const { t, sessions, deposit, box } = await cutAfterDeposit();
      t.koios.confirmations = 1;
      await t.wallet.withKeys(async () =>
        t.session.set(SESSION_SPENT, {
          ...((await t.session.get<Record<string, number>>(SESSION_SPENT)) ?? {}),
          [`${deposit.txHash}#${box.index}`]: t.clock.now - 3 * 60 * 60_000,
        }),
      );
      await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.waiting"));
      expect((await schedule(t)).chains.at(-1)!.tail?.over).toBeUndefined();
    });

    // A chain built under giveme.my's collateral, its collateral's mix next, when the user turns on the account's
    // collateral for private spends: giveme.my is asked nothing from then on, this mix's witness included, so the
    // chain stops there, as a cut mix isn't built again (1.11.0's release review, its last look, F4). Settings,
    // Collateral says "giveme.my isn't asked while this is on."
    it("stops at its collateral's mix, giveme.my unasked, once private spends put up the account's collateral", async () => {
      const { t, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      await sessions.backSubmit("preprod", review.txHash);
      t.koios.confirmations = 1;
      await t.deps.preferences.set({ privateCollateral: "account" });
      await sessions.runAll("preprod");
      expect(t.collateral.asked).toEqual([]);
      const stopped = (await schedule(t)).chains.at(-1)! as TailRecord & { stopped?: string };
      expect(stopped.stopped).toBe(tr("lj.tail.ownCollateral"));
    });

    it("stops at its collateral's mix once giveme.my kept it waiting a day, and the rest comes back without it (323-worker#8)", async () => {
      const { t, five, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const deposit = chain.at(-3)!;
      await sessions.backSubmit("preprod", review.txHash);
      t.koios.confirmations = 1;
      t.collateral.answer = { status: 503, body: { error: "busy" } };
      await sessions.runAll("preprod");
      expect(t.collateral.asked).toHaveLength(1);
      // A day on from when its deposit was first known in (moved back in its record: the wallet would lock first), its
      // next ask stops the chain there, giveme.my not asked again.
      const s = await schedule(t);
      s.chains.at(-1)!.tail!.landed! -= TAIL_KEEP_MS;
      await t.store.set("lovejoin.preprod", s);
      t.clock.now += 60_000;
      await sessions.runAll("preprod");
      expect(t.collateral.asked).toHaveLength(1);
      const stopped = (await schedule(t)).chains.at(-1)! as TailRecord & { stopped?: string };
      expect(stopped.stopped).toBe(tr("lj.tail.tooLong"));
      expect(stopped.tail).toMatchObject({ tries: 1 });
      // Its box listed, the deposit's change at the account: the rest comes back directly, and its mix is never built again.
      const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
      const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
      t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
      for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      const back = await sessions.backBuild("preprod", 0);
      expect(back.collateralTail).toBeUndefined();
      // Its chain went in: nothing says Lovejoin was left out of it.
      expect(back.lovejoinSkipped).toBeUndefined();
      expect((await schedule(t)).chains.find((c) => c.id === stopped.id)!.tail?.over).toBe(true);
      expect(t.collateral.asked).toHaveLength(1);
    });

    it("offers the rest back without its collateral's mix an hour after its deposit went in, and stops the chain there when asked (the owner, 2026-10-28; 1.7.0)", async () => {
      const { t, five, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const deposit = chain.at(-3)!;
      await sessions.backSubmit("preprod", review.txHash);
      t.koios.confirmations = 1;
      t.collateral.answer = { status: 503, body: { error: "busy" } };
      await sessions.runAll("preprod");
      expect(t.collateral.asked).toHaveLength(1);
      const landed = (await schedule(t)).chains.at(-1)!.tail!.landed!;
      // Held at its collateral's mix: the page knows from when it offers the way out, an hour after the deposit went in.
      const view = async () => (await sessions.list("preprod")).find((v) => v.index === 0)!;
      expect((await view()).collateralHeld).toEqual({ offerAt: landed + TAIL_OFFER_MS });
      // Asked before the hour: nothing changes, and the chain still waits for giveme.my.
      await sessions.skipCollateralMix("preprod", 0);
      expect((await schedule(t)).chains.at(-1)!.tail?.over).toBeUndefined();
      expect((await view()).collateralHeld).toBeDefined();
      // The hour gone (moved back in its record: the wallet would lock first): the mix is over, the chain stops there at
      // once, giveme.my not asked again, and nothing's held.
      const s = await schedule(t);
      s.chains.at(-1)!.tail!.landed! -= TAIL_OFFER_MS;
      await t.store.set("lovejoin.preprod", s);
      const after = await sessions.skipCollateralMix("preprod", 0);
      expect(after.collateralHeld).toBeUndefined();
      const stopped = (await schedule(t)).chains.at(-1)! as TailRecord & { stopped?: string };
      expect(stopped.tail?.over).toBe(true);
      expect(stopped.stopped).toBe(tr("lj.tail.skipped"));
      expect(t.collateral.asked).toHaveLength(1);
      // The rest comes back directly, its box left in the pool, and its mix is never built again.
      const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
      const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
      t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
      for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      const back = await sessions.backBuild("preprod", 0);
      expect(back.collateralTail).toBeUndefined();
      expect(t.collateral.asked).toHaveLength(1);
    });

    // 1.7.0's release review of #337's way out: what holds a return, what its line says in every state that holds, a press
    // on a page brought back by hand, a press the runner's rebuild of that mix overlapped, a chain a lock cut, a mix that
    // runs itself, and the view's own guards.
    describe("the way out of a return held at its collateral's mix (1.7.0's release review)", () => {
      const view = async (sessions: SessionService) => (await sessions.list("preprod")).find((v) => v.index === 0)!;

      /** The hour since the last chain's collateral's deposit went in gone by (moved back in its record: the wallet would lock first). */
      async function pastTheHour(t: T) {
        const s = await schedule(t);
        s.chains.at(-1)!.tail!.landed! -= TAIL_OFFER_MS;
        await t.store.set("lovejoin.preprod", s);
      }

      /** setUp's return sent, its chain still being sent, its collateral's mix waiting for a busy giveme.my (#337's test). */
      async function waitingAtMix() {
        const set = await setUp(ONE_BOX);
        const { t, sessions } = set;
        const review = await sessions.backBuild("preprod", 0);
        const chain = await steps(t);
        await sessions.backSubmit("preprod", review.txHash);
        t.koios.confirmations = 1;
        t.collateral.answer = { status: 503, body: { error: "busy" } };
        await sessions.runAll("preprod");
        expect(t.collateral.asked).toHaveLength(1);
        const deposit = chain.at(-3)!;
        const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
        const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
        return { ...set, chain, deposit, box, change };
      }

      /**
       * setUp's session a mix that runs itself, not a site's: its runner sent its return's chain, and its collateral's mix
       * waits for a busy giveme.my, everything before it on chain.
       */
      async function mixHeld() {
        const set = await setUp(ONE_BOX);
        const { t, five, sessions } = set;
        type Book = { next: number; sessions: Array<Record<string, unknown>> };
        const book = (await t.store.get<Book>("sessions.preprod"))!;
        const { site: _site, ...record } = book.sessions[0]!;
        const auto = { approved: { minAmountOut: "0", fund: { lovelace: ONE_BOX, tokens: [] } } };
        // Funded for the 5 ₳ pool, by its name: a mix session's record naming none is the classic pool's (chunk 44).
        await t.store.set("sessions.preprod", { ...book, sessions: [{ ...record, mix: { boxes: 1, pool: five.id }, auto }] });
        t.collateral.answer = { status: 503, body: { error: "busy" } };
        await sessions.advance("preprod", 0, true);
        type Pending = { txs: Step[]; summary: { collateralTail?: { box: { txIndex: number } } } };
        const pending = (await t.wallet.withKeys(() => t.session.get<Pending>(`${SESSION_CHAIN_PREFIX}preprod.0`)))!;
        const chain = pending.txs;
        expect(chain.slice(-3).map((x) => x.kind)).toEqual(["deposit", "mix", "back"]);
        t.koios.confirmations = 1;
        await sessions.advance("preprod", 0, true);
        expect(t.collateral.asked).toHaveLength(1);
        const deposit = chain.at(-3)!;
        const box = paid(deposit.txCbor).find((o) => o.index === pending.summary.collateralTail!.box.txIndex)!;
        const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
        return { ...set, chain, deposit, box, change };
      }

      /** On chain as the chain left it: its box in the 5 ₳ pool, the deposit's change at the account, what it spent gone. */
      function landedAtMix(t: T, five: { mixBox: string }, chain: Step[], deposit: Step, box: Out, change: Out): void {
        t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
        for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      }

      it("holds nothing once the rest came back directly another way, its chain stopped at the mix, returning or landed (pr337#0)", async () => {
        const { t, sessions } = await stoppedAtMix();
        await pastTheHour(t);
        expect((await view(sessions)).collateralHeld).toBeDefined();
        // Bring everything back's switch on directly: the rest comes back, the deposit's change that paid for that mix with it.
        const back = await sessions.backBuild("preprod", 0, true);
        expect(back.collateralTail).toBeUndefined();
        t.koios.missing.add(back.txHash);
        await sessions.backSubmit("preprod", back.txHash);
        const returning = await view(sessions);
        expect(returning.stage).toBe("returning");
        expect(returning.collateralHeld).toBeUndefined();
        // Landed, the site's session still open: nothing waits for that mix, so nothing offers to stop waiting for it.
        t.koios.missing.delete(back.txHash);
        const open = (await sessions.list("preprod", true)).find((v) => v.index === 0)!;
        expect(open.stage).toBe("open");
        expect(open.collateralHeld).toBeUndefined();
      });

      it("says the collateral's mix hasn't gone, never that giveme.my is what it waits for, where it waits for the 5 ₳ pool's boxes (x-priv#3, x-ui#0, x-docs#5, x-scen#2)", async () => {
        const { t, theirs, sessions } = await stoppedAtMix();
        // Someone else's mixes took every other box of the pool's: its mix waits for more, as the return's error says.
        for (const u of theirs) t.koios.spent.add(`${u.tx_hash}#${u.tx_index}`);
        await pastTheHour(t);
        await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("lj.tail.fewBoxes"));
        // Held all the same, the page offers the way out beside that error: its line holds there as where giveme.my is asked.
        expect((await view(sessions)).collateralHeld).toBeDefined();
        expect(tr("lj.tail.privacy.wayOut")).not.toContain("giveme.my");
      });

      it("says the user chose not to wait, never that the rest came back, once a site's session's press stopped its chain (pr337#1, x-merge#2, x-ui#1, x-scen#1)", async () => {
        const { t, lj, sessions } = await waitingAtMix();
        await pastTheHour(t);
        const sent = t.koios.submitted.length;
        const after = await sessions.skipCollateralMix("preprod", 0);
        expect(after.collateralHeld).toBeUndefined();
        // Nothing brings a site's session's rest back by itself: nothing went, and it waits at the account for its review.
        expect(t.koios.submitted).toHaveLength(sent);
        expect(after.chain).toMatchObject({ cut: false, stopped: tr("lj.tail.skipped") });
        // Meanwhile the Lovejoin page's row says why the chain stopped: the user's choice, not a return that hasn't gone.
        const [row] = await lj.chains("preprod");
        expect(row!.stopped).toBe(tr("lj.tail.skipped"));
        expect(tr("lj.tail.skipped")).not.toMatch(/brought the rest back|came back/);
      });

      it("never loses a press that came while the runner built that mix again: the chain it built stops at its mix (pr337#3, x-scen#0)", async () => {
        const { t, five, chain, deposit, box, change } = await mixHeld();
        // A lock cuts the chain while its mix waits, an hour on.
        await t.wallet.withKeys(() => t.session.remove(`${SESSION_CHAIN_PREFIX}preprod.0`));
        await pastTheHour(t);
        landedAtMix(t, five, chain, deposit, box, change);
        // Its runner builds that mix again, and the press comes as it does: between its read of the tail and its record.
        const wasm = loadTestWasm();
        let press: ReturnType<SessionService["skipCollateralMix"]> | undefined;
        const lj = pooled(t, [five.ref], {
          wasm: {
            ...wasm,
            finishLovejoinWithdraw: (request: string) => {
              const { txCbor } = JSON.parse(request) as { txCbor: string };
              return JSON.stringify({ txCbor, txHash: txIdOf(Uint8Array.from(Buffer.from(txCbor, "hex"))) });
            },
            buildCollateralMix: (...args: Parameters<typeof wasm.buildCollateralMix>) => {
              press ??= sessions.skipCollateralMix("preprod", 0);
              return wasm.buildCollateralMix(...args);
            },
          } as typeof wasm,
        });
        const sessions = runner(t, lj);
        const asked = t.collateral.asked.length;
        await sessions.advance("preprod", 0, true);
        expect(press).toBeDefined();
        const answer = await press!;
        // The press took: the chain built again ends at its mix, nothing's held, and the rest came back directly.
        expect(answer.collateralHeld).toBeUndefined();
        const chains = (await schedule(t)).chains;
        expect(chains).toHaveLength(2);
        expect(chains.every((c) => c.tail?.over)).toBe(true);
        type Book = { sessions: Array<{ txs: Array<{ kind: string; txHash: string }> }> };
        const txs = (await t.store.get<Book>("sessions.preprod"))!.sessions[0]!.txs;
        expect(txs.at(-1)!.kind).toBe("back");
        expect(txs.at(-1)!.txHash).not.toBe(chains.at(-1)!.id);
        // giveme.my is asked at most by the step already under way as the press came, never after it.
        expect(t.collateral.asked.length).toBeLessThanOrEqual(asked + 1);
      });

      it("offers the way out once a lock cut the chain while its mix waited, and the return after the press leaves that mix out (pr337#2, x-scen#6, x-mut-ts#1)", async () => {
        const { t, five, lj, sessions, chain, deposit, box, change } = await waitingAtMix();
        const landed = (await schedule(t)).chains.at(-1)!.tail!.landed!;
        // A lock cuts it: its progress goes, and a Lovejoin read marks it so. Its mix is one to build again now.
        await t.wallet.withKeys(() => t.session.remove(`${SESSION_CHAIN_PREFIX}preprod.0`));
        await lj.cuts("preprod");
        expect((await schedule(t)).chains.at(-1)!.ended).toBeDefined();
        const held = { offerAt: landed + TAIL_OFFER_MS };
        expect((await view(sessions)).collateralHeld).toEqual(held);
        // Before the hour, the press changes nothing, and its answer and an advance's still offer it, as the list's does.
        expect((await sessions.skipCollateralMix("preprod", 0)).collateralHeld).toEqual(held);
        expect((await sessions.advance("preprod", 0, true)).collateralHeld).toEqual(held);
        expect((await schedule(t)).chains.at(-1)!.tail?.over).toBeUndefined();
        await pastTheHour(t);
        expect((await sessions.skipCollateralMix("preprod", 0)).collateralHeld).toBeUndefined();
        expect((await schedule(t)).chains.at(-1)!.tail?.over).toBe(true);
        // Its box in the pool, the deposit's change at the account: the return leaves that mix out, giveme.my not asked again.
        landedAtMix(t, five, chain, deposit, box, change);
        const back = await sessions.backBuild("preprod", 0);
        expect(back.collateralTail).toBeUndefined();
        expect((await kept(t)).chain).toBeUndefined();
        expect(t.collateral.asked).toHaveLength(1);
      });

      it("brings a mix's rest back directly in the press's own request, giveme.my not asked again (pr337#2, x-scen#6)", async () => {
        const { t, five, sessions, chain, deposit, box, change } = await mixHeld();
        await pastTheHour(t);
        landedAtMix(t, five, chain, deposit, box, change);
        const sent = t.koios.submitted.length;
        const after = await sessions.skipCollateralMix("preprod", 0);
        expect(after.collateralHeld).toBeUndefined();
        expect((await schedule(t)).chains.at(-1)!.tail?.over).toBe(true);
        // One transaction went, in the same request: the return, spending the deposit's change, that mix left out.
        expect(t.koios.submitted).toHaveLength(sent + 1);
        const back = t.koios.submitted.at(-1)!;
        expect(txInputs(back)).toContain(`${deposit.txHash}#${change.index}`);
        expect(txInputs(back)).not.toContain(`${deposit.txHash}#${box.index}`);
        expect(t.collateral.asked).toHaveLength(1);
      });

      it("holds nothing once its mix was sent, on a session that's over, or before its deposit was known in (x-mut-ts#2)", async () => {
        const { t, sessions } = await waitingAtMix();
        expect((await view(sessions)).collateralHeld).toBeDefined();
        // Its mix sent: nothing waits for it any more.
        const s = await schedule(t);
        s.chains.at(-1)!.tail!.scheduled = true;
        await t.store.set("lovejoin.preprod", s);
        expect((await view(sessions)).collateralHeld).toBeUndefined();
        delete s.chains.at(-1)!.tail!.scheduled;
        await t.store.set("lovejoin.preprod", s);
        expect((await view(sessions)).collateralHeld).toBeDefined();
        // A session that's over offers nothing.
        type Book = { sessions: Array<{ closedAt?: number }> };
        const book = (await t.store.get<Book>("sessions.preprod"))!;
        book.sessions[0]!.closedAt = t.clock.now;
        await t.store.set("sessions.preprod", book);
        expect((await sessions.advance("preprod", 0, true)).collateralHeld).toBeUndefined();
        // A chain a lock cut before its deposit was known in, marked so, its mix one to build again: no hour to count from
        // yet, so no offer, never one at NaN.
        const cut = await cutAfterDeposit();
        await cut.lj.cuts("preprod");
        expect((await schedule(cut.t)).chains.at(-1)).toMatchObject({ ended: expect.any(Number), tail: { tries: 1 } });
        expect((await schedule(cut.t)).chains.at(-1)!.tail?.landed).toBeUndefined();
        expect((await cut.sessions.list("preprod")).find((v) => v.index === 0)!.collateralHeld).toBeUndefined();
      });

      it("hands on a trap under the press's pump, never swallowing it (x-mut-ts#7)", async () => {
        const { t, lj, sessions } = await waitingAtMix();
        await pastTheHour(t);
        vi.spyOn(lj, "tailIsOver").mockRejectedValue(new WebAssembly.RuntimeError("unreachable"));
        await expect(sessions.skipCollateralMix("preprod", 0)).rejects.toBeInstanceOf(WebAssembly.RuntimeError);
      });

      it("opens no review once the press finds the chain still being sent, nothing held: its own return brings the rest back (1.7.0's fixes' review, screens#3)", async () => {
        const { t, five, sessions, chain, deposit, box, change } = await waitingAtMix();
        await pastTheHour(t);
        // Its mix went as the press came (its tail marked sent), the chain's return still to go: nothing's held, nothing
        // stopped, the chain still being sent, as a new chain is while an earlier chain's tail is held. The page read the
        // account before: the deposit's change there, for that return.
        const s = await schedule(t);
        s.chains.at(-1)!.tail!.scheduled = true;
        await t.store.set("lovejoin.preprod", s);
        landedAtMix(t, five, chain, deposit, box, change);
        await sessions.list("preprod", true);
        const after = await sessions.skipCollateralMix("preprod", 0);
        expect(after).toMatchObject({ stage: "open", chain: { cut: false } });
        expect(after.collateralHeld).toBeUndefined();
        expect(after.chain!.stopped).toBeUndefined();
        expect(after.chain!.sent).toBeLessThan(after.chain!.total);
        expect(after.holding!.utxos).toBeGreaterThan(0);
        // A review then would only be the worker's refusal: the page opens none, and the chain's own return goes.
        await expect(sessions.backBuild("preprod", 0)).rejects.toThrow(tr("sess.chainSending"));
        expect(reviewAfterSkip(after)).toBe(false);
      });
    });

    it("gives its collateral's mix up once it was built twice, the second stopping too, and the rest comes back without it (323-worker#8)", async () => {
      const { t, sessions, stopped } = await stoppedAtMix();
      const again = await sessions.backBuild("preprod", 0);
      // giveme.my refuses the mix built again too, past its wait: that chain stops at its mix as well.
      t.collateral.answer = { status: 400, body: { error: "transaction fails validation" } };
      await expect(sessions.backSubmit("preprod", again.txHash)).rejects.toThrow(tr("lj.tail.refused"));
      const second = (await schedule(t)).chains.at(-1)!;
      expect(second.id).toBe(again.txHash);
      expect(second.tail).toMatchObject({ tries: 2 });
      // That was its last build: the rest comes back directly, giveme.my not asked again, and both tails are over. Its
      // chain went in, though the one built again sent nothing: nothing says Lovejoin was left out of it.
      const asked = t.collateral.asked.length;
      const back = await sessions.backBuild("preprod", 0);
      expect(back.collateralTail).toBeUndefined();
      expect(back.lovejoinSkipped).toBeUndefined();
      expect(t.collateral.asked).toHaveLength(asked);
      const chains = (await schedule(t)).chains;
      expect(chains.find((c) => c.id === stopped.id)!.tail?.over).toBe(true);
      expect(chains.find((c) => c.id === second.id)!.tail?.over).toBe(true);
    });

    it("never builds again a collateral's mix that was sent, though a node dropped it: its box waits not mixed yet, its due time gone (323-worker#8)", async () => {
      const { t, five, lj, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const [deposit, mix, back] = chain.slice(-3) as [Step, Step, Step];
      await sessions.backSubmit("preprod", review.txHash);
      t.koios.confirmations = 1;
      await sessions.runAll("preprod");
      expect(t.koios.submitted.map((b) => txIdOf(b))).toEqual(expect.arrayContaining([mix.txHash, back.txHash]));
      // Sent: its leaf drew a due time of its own in the 5 ₳ pool, beside its chain's own box's there (chunk 44).
      const record = (await schedule(t)).chains.at(-1)!;
      expect(record.tail).toMatchObject({ scheduled: true });
      expect((await schedule(t)).pools?.[five.id]?.due).toHaveLength(2);
      // A node dropped the mix, and the return after it: its box is still in the pool, beside the box its chain's own
      // mix made, and what the wallet's sends spent is forgotten (two hours on, or a lock).
      t.koios.missing.add(mix.txHash);
      t.koios.missing.add(back.txHash);
      const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
      const leaf = record.leaves.find((l) => l.txHash !== record.tail!.mix)!;
      const by = chain.find((x) => x.txHash === leaf.txHash)!;
      const made = paid(by.txCbor).find((o) => o.index === leaf.txIndex)!;
      t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), listed(by, made, five.mixBox));
      for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      await t.wallet.withKeys(() => t.session.remove(SESSION_SPENT));
      // Never handed to a return to build again: that return brings what's left back directly.
      expect(await lj.tailOf("preprod", 0)).toBeUndefined();
      // Its box is the wallet's not mixed yet, held so, and the due time its leaf drew goes: nothing comes back by itself
      // in its place. Its chain's own box keeps its own.
      const pool = (await lj.status("preprod")).pools!.find((p) => p.id === five.id)!;
      expect(pool.notMixed).toContainEqual({ txHash: deposit.txHash, txIndex: box.index, pool: five.id });
      expect((await schedule(t)).pools?.[five.id]?.due).toHaveLength(1);
    });

    it("lets the user switch public accounts while a session's collateral's mix waits for giveme.my: no account is in its transactions (gap-1#0)", async () => {
      const { t, lj, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      const [, mix, back] = (await steps(t)).slice(-3) as [Step, Step, Step];
      await sessions.backSubmit("preprod", review.txHash);
      t.koios.confirmations = 1;
      t.collateral.answer = { status: 503, body: { error: "busy" } };
      await sessions.runAll("preprod");
      const ctx = contextOf(t, lj, sessions);
      await t.accounts.add(1);
      // The lock countdown and Remove wallet still count its chain as being sent: a lock would cut it.
      expect(await handle({ type: "chains-sending" }, ctx)).toBe(true);
      expect(await handle({ type: "reset-check" }, ctx)).toMatchObject([{ network: "preprod", chainSending: true }]);
      // Neither the session's keys nor where its money goes depend on the public account: the switch goes.
      await handle({ type: "account-use", index: 1 }, ctx);
      expect(await t.accounts.active()).toBe(1);
      // And its chain goes on as it was once giveme.my answers: its mix, then the return.
      t.collateral.answer = { status: 200, body: { witness: "a1008182" } };
      t.clock.now += 60_000;
      await sessions.runAll("preprod");
      expect(t.koios.submitted.map((b) => txIdOf(b))).toEqual(expect.arrayContaining([mix.txHash, back.txHash]));
    });

    it("still refuses a switch while a mix from the public account is being sent, its watch following that account (gap-1#0)", async () => {
      const t = await wallet();
      await t.deps.preferences.set({ lovejoinDepth: 1 });
      t.koios.addedToAccounts.push(atAccount("e5", "5000000"), atAccount("e6", "60000000"), ...ADA_ROWS);
      const lj = pooled(t, [ADA_POOL]);
      const mix = await lj.publicBuild("preprod", 4, { pool: ADA });
      await lj.publicSubmit("preprod", mix.txHash);
      expect(await lj.chainsSending("preprod")).toBe(true);
      await t.accounts.add(1);
      await expect(handle({ type: "account-use", index: 1 }, contextOf(t, lj, runner(t, lj)))).rejects.toThrow(SWITCH_AT_STAKE());
      expect(await t.accounts.active()).toBe(0);
    });
  });

  // 1.6.0's gate, LIVE-1 (its live run on preprod, wallet B): a lock cut a chain once its deposit and its mixes went,
  // short of its collateral's deposit and mix and its return. Its return built that rest again as a chain of its own
  // (Session 11's call 1), which went, and the session closed; yet the cut chain still said it stopped partway on Home,
  // under Chains and on its mix's card, every box of it mixed, inviting a second mix of what was mixed already.
  describe("a chain cut with only its return left, and its collateral's mix (1.6.0's gate, LIVE-1)", () => {
    const sentHashes = (t: T) => t.koios.submitted.map((b) => txIdOf(b));

    /** What `txs` spent gone from Koios's listings, and the change the last of them leaves at the session's account, listed. */
    function landed(t: T, txs: Step[]): void {
      for (const tx of txs) for (const o of spent(tx)) t.koios.spent.add(o);
      const last = txs.at(-1)!;
      const change = paid(last.txCbor).find((o) => o.address === sessionSwap.address)!;
      t.koios.addedToAccounts.push(atSession(last.txHash, change.index, String(change.value.ada.lovelace)));
    }

    /** One box two waves deep, as on the live run: its deposit and four mixes sent, the window holding the rest back. */
    async function cutAfterMixes(settings: { lovejoinCollateral?: boolean; lovejoinDelay?: LovejoinDelay } = {}) {
      const set = await setUp(ONE_DEEP);
      const { t, five, sessions } = set;
      await t.deps.preferences.set({ lovejoinDepth: 2, ...settings });
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const own = chain.slice(0, 5);
      expect(own.map((x) => x.kind)).toEqual(["deposit", "mix", "mix", "mix", "mix"]);
      await sessions.backSubmit("preprod", review.txHash);
      // Its deposit lands, its mixes wait in the mempool: the fourth goes, and the window holds the rest back.
      t.koios.confirmations = 1;
      for (const x of own.slice(1)) t.koios.missing.add(x.txHash);
      await sessions.runAll("preprod");
      expect(sentHashes(t)).toEqual(own.map((x) => x.txHash));
      // The wallet locks meanwhile (auto-lock), and is unlocked once its mixes landed.
      await t.wallet.lock();
      await t.wallet.unlock(PASSWORD);
      for (const x of own) t.koios.missing.delete(x.txHash);
      landed(t, own);
      // Its box, mixed all the way, in the 5 ₳ pool its collateral's goes into too (chunk 44): its leaf, not the tail's.
      const record = (await schedule(t)).chains.find((c) => c.id === review.txHash)!;
      const leaf = record.leaves.find((l) => l.txHash !== record.tail?.mix)!;
      const by = own.find((x) => x.txHash === leaf.txHash)!;
      t.koios.addedToAccounts.push(listed(by, paid(by.txCbor).find((o) => o.index === leaf.txIndex)!, five.mixBox));
      return { ...set, review, chain };
    }

    /** Koios passes the next submit on, and then doesn't answer: the 20 s timeout fires (maybe-sent.test.ts). */
    function unanswered(t: T): void {
      const real = t.koios.fetch;
      let left = 1;
      t.koios.fetch = async (url, init) => {
        const answer = await real(url, init);
        if (url.endsWith("/submittx") && left-- > 0) throw new DOMException("signal timed out", "TimeoutError");
        return answer;
      };
    }

    /** Session 0's transaction `txHash` as its record keeps it. */
    async function sessionTx(t: T, txHash: string) {
      type Book = { sessions: Array<{ index: number; txs: Array<{ txHash: string; confirmed?: boolean; summary?: object }> }> };
      return (await t.store.get<Book>("sessions.preprod"))!.sessions.find((s) => s.index === 0)!.txs.find((x) => x.txHash === txHash);
    }

    it("reads as the done chain it is once the chain its return built in its place went, before a pool read and after", async () => {
      const { t, five, lj, sessions, review, chain } = await cutAfterMixes();
      expect(chain.map((x) => x.kind)).toEqual(["deposit", "mix", "mix", "mix", "mix", "deposit", "mix", "back"]);
      // Unlocked, its return not built again yet: it stopped, as it says, and its rest is still to come back.
      expect(await lj.chains("preprod")).toEqual([expect.objectContaining({ session: 0, total: 8, sent: 5, stopped: CHAIN_CUT() })]);
      expect((await lj.held("preprod")).stopped).toBe(1);
      // Its return built again: its collateral's deposit and mix, then the return, a chain of its own, and all of it goes.
      const again = await sessions.backBuild("preprod", 0);
      const rest = await steps(t);
      expect(rest.map((x) => x.kind)).toEqual(["deposit", "mix", "back"]);
      expect(rest[1]).toMatchObject({ tail: true, giveme: true });
      await sessions.backSubmit("preprod", again.txHash);
      await sessions.runAll("preprod");
      expect(sentHashes(t)).toEqual(expect.arrayContaining(rest.map((x) => x.txHash)));
      // All of it landed: the 5 ₳ box mixed once in its pool, nothing left at the session's account.
      for (const x of rest) for (const o of spent(x)) t.koios.spent.add(o);
      const leaf = again.collateralTail!.leaf;
      t.koios.addedToAccounts.push(listed(rest[1]!, paid(rest[1]!.txCbor).find((o) => o.index === leaf.txIndex)!, five.mixBox));
      // Nothing of the cut chain is left to do: no mix stopped partway on Home, no row under Chains, its mix's card
      // done, its box on its way back by itself. The chain built in its place keeps its own card, its 5 ₳ box (316#3).
      const done = async () => {
        const held = await lj.held("preprod");
        // Its box and that 5 ₳ box are both in the 5 ₳ pool (chunk 44), each on its way back: none in the classic pool.
        expect(held).toMatchObject({ stopped: 0, boxes: 0, notMixed: 0, pools: [{ id: five.id, boxes: 2, notMixed: 0 }] });
        expect(await lj.chains("preprod")).toEqual([]);
        const mixes = await lj.mixes("preprod");
        expect(mixes.find((e) => e.id === review.txHash)!.chain).toEqual({ total: 8, sent: 5, done: true });
        expect(mixes.find((e) => e.id === again.txHash)).toMatchObject({
          shares: [{ pool: five.id, boxes: 1, back: 0, moved: 0 }],
          chain: { total: 3, sent: 3, done: true },
        });
      };
      await done();
      const status = await lj.status("preprod");
      expect(status.chains).toEqual([]);
      expect(status.notMixed).toEqual([]);
      await done();
    });

    it("reads as done once its collateral's mix it left, built again with the return after it, went (tailChain)", async () => {
      const { t, five, lj, sessions } = await setUp(ONE_BOX);
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      const deposit = chain.at(-3)!;
      await sessions.backSubmit("preprod", review.txHash);
      // Its deposit, its mix and its collateral's deposit went; that mix waits for them to land, and the wallet locks.
      expect(sentHashes(t)).toEqual(chain.slice(0, -2).map((x) => x.txHash));
      await t.wallet.lock();
      await t.wallet.unlock(PASSWORD);
      // Landed: its collateral's box in the 5 ₳ pool, that deposit's change at the account.
      t.koios.confirmations = 1;
      for (const tx of chain.slice(0, -2)) for (const o of spent(tx)) t.koios.spent.add(o);
      const box = paid(deposit.txCbor).find((o) => o.index === review.collateralTail!.box.txIndex)!;
      const change = paid(deposit.txCbor).find((o) => o.address === sessionSwap.address)!;
      t.koios.addedToAccounts.push(listed(deposit, box, five.mixBox), atSession(deposit.txHash, change.index, String(change.value.ada.lovelace)));
      // A pool read finds that box the wallet's, not mixed yet: the chain stopped, as it says.
      await lj.status("preprod");
      expect((await lj.held("preprod")).stopped).toBe(1);
      // That mix built again with the return after it, and sent: giveme.my signs, everything before it in.
      const again = await sessions.backBuild("preprod", 0);
      const rest = await steps(t);
      expect(rest.map((x) => x.kind)).toEqual(["mix", "back"]);
      await sessions.backSubmit("preprod", again.txHash);
      await sessions.runAll("preprod");
      expect(sentHashes(t)).toEqual(expect.arrayContaining(rest.map((x) => x.txHash)));
      // With no pool read since: nothing stopped, no row, its card done.
      expect((await lj.held("preprod")).stopped).toBe(0);
      expect(await lj.chains("preprod")).toEqual([]);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toEqual({ total: 5, sent: 3, done: true });
    });

    it("reads as done once its return came back directly, where it had no collateral's mix (Settings' switch off)", async () => {
      const { t, lj, sessions, review, chain } = await cutAfterMixes({ lovejoinCollateral: false });
      expect(chain.map((x) => x.kind)).toEqual(["deposit", "mix", "mix", "mix", "mix", "back"]);
      expect((await lj.held("preprod")).stopped).toBe(1);
      // What it left comes back directly, its 5 ₳ with it: one transaction, no chain.
      const back = await sessions.backBuild("preprod", 0);
      expect((await kept(t)).chain).toBeUndefined();
      await sessions.backSubmit("preprod", back.txHash);
      expect(sentHashes(t)).toContain(back.txHash);
      expect((await lj.held("preprod")).stopped).toBe(0);
      expect(await lj.chains("preprod")).toEqual([]);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toEqual({ total: 6, sent: 5, done: true });
    });

    it("reads as done once its rest came back directly by its review's switch, nothing of Lovejoin read since the unlock", async () => {
      const { t, lj, sessions, review } = await cutAfterMixes();
      // Brought back directly, by the switch: no collateral's mix, no chain, and no page has asked Lovejoin anything.
      const back = await sessions.backBuild("preprod", 0, true);
      expect((await kept(t)).chain).toBeUndefined();
      await sessions.backSubmit("preprod", back.txHash);
      expect(sentHashes(t)).toContain(back.txHash);
      expect((await lj.held("preprod")).stopped).toBe(0);
      expect(await lj.chains("preprod")).toEqual([]);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toEqual({ total: 8, sent: 5, done: true });
    });

    it("still says a chain cut before all its mixes went stopped, its rest come back since: a box of it may wait to be mixed", async () => {
      const { t, lj, sessions } = await setUp(ONE_DEEP);
      await t.deps.preferences.set({ lovejoinDepth: 2 });
      const review = await sessions.backBuild("preprod", 0);
      const chain = await steps(t);
      await sessions.backSubmit("preprod", review.txHash);
      // The window's four went, its fourth mix not; the wallet locks, and they land.
      const went = chain.slice(0, 4);
      expect(sentHashes(t)).toEqual(went.map((x) => x.txHash));
      await t.wallet.lock();
      await t.wallet.unlock(PASSWORD);
      t.koios.confirmations = 1;
      landed(t, went);
      // What it left comes back as a chain of its own, its collateral mixed on the way, and all of it goes.
      const again = await sessions.backBuild("preprod", 0);
      const rest = await steps(t);
      expect(rest.map((x) => x.kind)).toEqual(["deposit", "mix", "back"]);
      await sessions.backSubmit("preprod", again.txHash);
      await sessions.runAll("preprod");
      expect(sentHashes(t)).toEqual(expect.arrayContaining(rest.map((x) => x.txHash)));
      // Its fourth mix never went: it stopped, as it says, everywhere it did.
      expect(await lj.chains("preprod")).toEqual([expect.objectContaining({ total: 8, sent: 4, stopped: CHAIN_CUT() })]);
      expect((await lj.held("preprod")).stopped).toBe(1);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toMatchObject({ sent: 4, stopped: CHAIN_CUT() });
    });

    // 1.6.0's gate, last-5's first low: the chain built in its place records no delay of its own (a site's session has
    // none approved, nor has a mix's), so its record goes three hours after it ended (RECORD_KEEP_MS), while the cut
    // chain's, with Settings' delay on it, is kept for that delay's least. Read from the later record alone, the cut
    // chain said it stopped partway again, from then until its own went: up to three hours more at 6–24 h.
    it("still reads as done once the record of the chain built in its place went before its own, kept by Settings' 6–24 h delay", async () => {
      const { t, five, lj, sessions, review } = await cutAfterMixes({ lovejoinDelay: "6-24" });
      const again = await sessions.backBuild("preprod", 0);
      const rest = await steps(t);
      expect(rest.map((x) => x.kind)).toEqual(["deposit", "mix", "back"]);
      await sessions.backSubmit("preprod", again.txHash);
      await sessions.runAll("preprod");
      expect(sentHashes(t)).toEqual(expect.arrayContaining(rest.map((x) => x.txHash)));
      for (const x of rest) for (const o of spent(x)) t.koios.spent.add(o);
      const leaf = again.collateralTail!.leaf;
      t.koios.addedToAccounts.push(listed(rest[1]!, paid(rest[1]!.txCbor).find((o) => o.index === leaf.txIndex)!, five.mixBox));
      // The cut chain keeps Settings' delay on its record, the chain built in its place none.
      expect((await schedule(t)).chains.map((c) => [c.id, c.delay])).toEqual([
        [review.txHash, "6-24"],
        [again.txHash, undefined],
      ]);
      expect((await lj.held("preprod")).stopped).toBe(0);
      // Three hours on, the wallet kept open, a pool read lets the later record go and keeps the cut chain's: still
      // nothing stopped partway on Home, no row under Chains, its card done.
      await busyFor(t, 3 * 3_600_000 + 60_000);
      await lj.status("preprod");
      expect((await schedule(t)).chains.map((c) => c.id)).toEqual([review.txHash]);
      expect((await lj.held("preprod")).stopped).toBe(0);
      expect(await lj.chains("preprod")).toEqual([]);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toEqual({ total: 8, sent: 5, done: true });
    });

    // 1.6.0's gate, last-5's second low: a return that comes back directly marks the cut chain once it's sent
    // (sendBack). One Koios took but didn't answer, or a lock cut off after its submit, threw before that, and once it
    // landed nothing marked it: the chain said it stopped partway for as long as its record was kept. On mainnet, with no
    // 5 ₳ pool shown, every such rest comes back so.
    it("reads as done once its return, come back directly, is seen on chain after Koios took it without an answer", async () => {
      const { t, lj, sessions, review } = await cutAfterMixes({ lovejoinCollateral: false });
      const back = await sessions.backBuild("preprod", 0);
      expect((await kept(t)).chain).toBeUndefined();
      // Koios takes it and doesn't answer: maybe sent. It isn't in a block yet.
      unanswered(t);
      t.koios.missing.add(back.txHash);
      await expect(sessions.backSubmit("preprod", back.txHash)).rejects.toBeInstanceOf(KoiosError);
      expect(sentHashes(t)).toContain(back.txHash);
      // Not seen on chain, it may never have gone: the cut chain still says it stopped.
      await sessions.runAll("preprod");
      const unseen = await sessionTx(t, back.txHash);
      expect(unseen).toBeDefined();
      expect(unseen!.confirmed).toBeFalsy();
      expect((await lj.held("preprod")).stopped).toBe(1);
      // In a block now: the runner's next pass sees it there and writes its history, and the cut chain is done.
      t.koios.missing.delete(back.txHash);
      for (const o of txInputs(t.koios.submitted.find((b) => txIdOf(b) === back.txHash)!)) t.koios.spent.add(o);
      await sessions.runAll("preprod");
      const landedBack = await sessionTx(t, back.txHash);
      expect(landedBack).toMatchObject({ confirmed: true });
      expect(landedBack!.summary).toBeUndefined();
      expect((await lj.held("preprod")).stopped).toBe(0);
      expect(await lj.chains("preprod")).toEqual([]);
      expect((await lj.mixes("preprod")).find((e) => e.id === review.txHash)!.chain).toEqual({ total: 6, sent: 5, done: true });
    });

    it("hands on a trap as it marks that chain, never reading on from it, and writes the return's history through any other failure (L3)", async () => {
      const { t, lj, sessions } = await cutAfterMixes({ lovejoinCollateral: false });
      const back = await sessions.backBuild("preprod", 0);
      unanswered(t);
      await expect(sessions.backSubmit("preprod", back.txHash)).rejects.toBeInstanceOf(KoiosError);
      // On chain, and the Sessions page's Refresh finds it there. WebAssembly that trapped as Lovejoin marked the chain
      // is broken for good: the Refresh hands it on, and its answer locks the wallet (sw.ts answerUi).
      const mark = vi.spyOn(lj, "restBack").mockRejectedValueOnce(new WebAssembly.RuntimeError("unreachable"));
      await expect(sessions.list("preprod", true)).rejects.toBeInstanceOf(WebAssembly.RuntimeError);
      // Any other failure is Lovejoin's own: the return's history is written all the same.
      mark.mockRejectedValueOnce(new Error("Lovejoin's record won't open"));
      await sessions.list("preprod", true);
      expect(mark).toHaveBeenCalledTimes(2);
      expect(await sessionTx(t, back.txHash)).toMatchObject({ confirmed: true });
      expect((await sessionTx(t, back.txHash))!.summary).toBeUndefined();
    });

    it("marks no chain recorded after that return was sent: one whose own return is still to come back says it stopped", async () => {
      const t = await wallet();
      const lj = pooled(t, [ADA_POOL]);
      const sessions = runner(t, lj);
      const MINUTE = 60_000;
      // A site's session's first return came back directly, Koios not answering its send; the site paid the session
      // again meanwhile, and that return went through Lovejoin, a chain cut once its deposit and mixes went.
      const first = "b1".repeat(32);
      const summary = { index: 0, lovelace: "9000000", tokens: [], fee: "180000" };
      await t.store.set("sessions.preprod", {
        next: 1,
        sessions: [
          {
            index: 0,
            ownStake: true,
            createdAt: t.clock.now - 60 * MINUTE,
            txs: [
              { kind: "out", txHash: OUT, at: t.clock.now - 60 * MINUTE, confirmed: true },
              { kind: "back", txHash: first, at: t.clock.now - 30 * MINUTE, summary },
            ],
            site: { origin: "https://example.org" },
          },
        ],
      });
      const later = "c9".repeat(32);
      const deposit = "c1".repeat(32);
      const mixes = ["c2", "c3", "c4", "c5"].map((h) => h.repeat(32));
      // In the 5 ₳ pool, where a return's ADA goes since chunk 44: its due time, its leaf and its share named by it.
      await t.store.set("lovejoin.preprod", {
        due: [],
        pools: { [ADA]: { due: [t.clock.now + 60 * MINUTE] } },
        chains: [
          {
            id: later,
            session: 0,
            progress: "seedelf.session.chain.preprod.0",
            deposit,
            mixes,
            leaves: [{ txHash: mixes[3]!, txIndex: 0, pool: ADA }],
            boxes: 1,
            pools: { [ADA]: 1 },
            total: 6,
            sent: 5,
            at: t.clock.now - 20 * MINUTE,
            scheduled: true,
            stopped: CHAIN_CUT(),
            cut: true,
            ended: t.clock.now - 5 * MINUTE,
          },
        ],
        mixes: [{ id: later, deposit, at: t.clock.now - 20 * MINUTE, session: 0, shares: [{ pool: ADA, boxes: 1 }] }],
      });
      expect((await lj.held("preprod")).stopped).toBe(1);
      // The first return is seen on chain now, and its history written: it brought back nothing of that chain's.
      t.koios.confirmations = 1;
      await sessions.runAll("preprod");
      expect(await sessionTx(t, first)).toMatchObject({ confirmed: true });
      expect((await sessionTx(t, first))!.summary).toBeUndefined();
      expect((await lj.held("preprod")).stopped).toBe(1);
      expect((await lj.mixes("preprod")).find((e) => e.id === later)!.chain).toMatchObject({ sent: 5, stopped: CHAIN_CUT() });
    });
  });

  it("goes as a chain of its own with a return that comes back directly, its spare ADA paying for no 5 ₳ box", async () => {
    const { t, five, sessions } = await setUp("4000000");
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin).toBeUndefined();
    const chain = await steps(t);
    expect(chain.map((x) => x.kind)).toEqual(["deposit", "mix", "back"]);
    expect(chain[1]).toMatchObject({ tail: true, giveme: true });
    expect(review.collateralTail).toMatchObject({ box: { txHash: chain[0]!.txHash }, pool: five.id });
    // What comes back at once leaves the box's 5 ₳ out, and every fee.
    expect(BigInt(review.lovelace)).toBe(9_000_000n - 5_000_000n - BigInt(review.fee));
    expect(review.lovejoinSkipped).toBe(tr("sess.skip.warn.noBox"));
    await sessions.backSubmit("preprod", review.txHash);
    expect((await schedule(t)).chains.at(-1)!.tail).toMatchObject({ deposit: chain[0]!.txHash, mix: chain[1]!.txHash });
    // Sent as a chain, it still says why its ADA comes back unmixed, as a direct return sent alone does.
    const book = (await t.store.get<{ sessions: Array<{ lovejoinSkipped?: string }> }>("sessions.preprod"))!;
    expect(book.sessions[0]!.lovejoinSkipped).toBe(tr("sess.skip.warn.noBox"));
  });

  it("reads no 5 ₳ pool for a return whose account holds no 5 ₳ to mix", async () => {
    const { t, lj, sessions } = await setUp();
    // A site's transaction spent the session's 5 ₳.
    t.koios.addedToAccounts.splice(
      t.koios.addedToAccounts.findIndex((u) => u.tx_hash === OUT && u.tx_index === 2),
      1,
    );
    const asked = vi.spyOn(lj, "collateralPool");
    expect((await sessions.backBuild("preprod", 0)).collateralTail).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });

  // The owner, 2026-10-23: a Bootstrap's chain is a deposit alone, which runs no script, so it's funded with no
  // collateral at all, nothing is reserved for a collateral's mix, and it comes back through its deposit with none.
  it("funds a Bootstrap with no collateral, and brings it back through its deposit with none put up", async () => {
    const { t, five, sessions } = await setUp();
    const reserve = loadTestWasm().lovejoinCollateralReserve();
    const mix = await sessions.mixOutBuild("preprod", 1, { pool: five.id });
    expect(mix.payments.at(-1)!.lovelace).toBe("5000000");
    expect(mix.collateralReserve).toBe(reserve);
    const bootstrap = await sessions.mixOutBuild("preprod", 1, { pool: five.id, bootstrap: true });
    expect(bootstrap.payments).toHaveLength(1);
    expect(bootstrap.collateralReserve).toBeUndefined();
    // A mix session's Bootstrap, funded so: its one payment at the account, exactly, and no 5 ₳ (1.6.0's release review,
    // 318-rust#0: 40 ₳ there hid a funding whose deposit's change couldn't pay its sweep back). Recorded as mixOutSubmit
    // records one, funded with no collateral, in the 5 ₳ pool it was funded for (none named is the classic pool's, retired).
    const book = (await t.store.get<{ next: number; sessions: Array<Record<string, unknown>> }>("sessions.preprod"))!;
    const { site: _site, ...session } = book.sessions[0]!;
    const record = { ...session, mix: { boxes: 1, bootstrap: true, noCollateral: true, pool: five.id } };
    await t.store.set("sessions.preprod", { ...book, sessions: [record] });
    t.koios.addedToAccounts.splice(
      t.koios.addedToAccounts.findIndex((u) => u.tx_hash === OUT && u.tx_index === 2),
      1,
    );
    t.koios.addedToAccounts.find((u) => u.tx_hash === OUT && u.tx_index === 1)!.value = bootstrap.payments[0]!.lovelace;
    const review = await sessions.backBuild("preprod", 0);
    expect(review.lovejoin).toMatchObject({ bootstrap: true, depth: 0, boxes: 1 });
    expect(review.lovejoinSkipped).toBeUndefined();
    expect(review.collateralTail).toBeUndefined();
    const chain = await steps(t);
    expect(chain.map((x) => x.kind)).toEqual(["deposit", "back"]);
    // Neither puts anything up: the deposit runs no script, and the return is a sweep.
    for (const tx of chain) expect(bodyOutpoints(Buffer.from(tx.txCbor, "hex"), 13) ?? []).toEqual([]);
  });

  // The owner, 2026-10-23: the box mixes with other people's, so it waits for the crowd a mix waits for.
  it("goes only once the 5 ₳ pool holds the network's floor of boxes that aren't the wallet's, two of them free", async () => {
    const lovejoin = NETWORKS.preprod.lovejoin!;
    const floor = lovejoin.poolFloor;
    lovejoin.poolFloor = 2;
    try {
      // Under it, as mainnet's first 5 ₳ pool would be: the collateral comes back with the rest.
      const short = await setUp("3000000", 1);
      const under = await short.sessions.backBuild("preprod", 0);
      expect(under.collateralTail).toBeUndefined();
      expect(BigInt(under.lovelace)).toBe(8_000_000n - BigInt(under.fee));
      // Two of other people's there, and it goes.
      const met = await setUp("4000000", 2);
      expect((await met.sessions.backBuild("preprod", 0)).collateralTail).toMatchObject({ pool: met.five.id });
    } finally {
      lovejoin.poolFloor = floor;
    }
  });

  it("comes back with the rest when Settings turns it off, the return goes directly, or no 5 ₳ pool is shown", async () => {
    const { t, sessions } = await setUp();
    // Brought back directly, by the review's switch.
    expect((await sessions.backBuild("preprod", 0, true)).collateralTail).toBeUndefined();
    // Settings' switch off.
    await t.deps.preferences.set({ lovejoinCollateral: false });
    const off = await sessions.backBuild("preprod", 0);
    expect(off.lovejoin).toBeDefined();
    expect(off.collateralTail).toBeUndefined();
    expect((await steps(t)).some((x) => x.tail)).toBe(false);
    // On, with no 5 ₳ pool shown (mainnet, until someone starts one).
    await t.deps.preferences.set({ lovejoinCollateral: true });
    expect((await runner(t, pooled(t, [])).backBuild("preprod", 0)).collateralTail).toBeUndefined();
    // And a pool of other boxes is no collateral's: a 25 ₳ ADA pool.
    const other = await adaPool(t, "25000000", ["e3", "e7"]);
    expect((await runner(t, pooled(t, [other.ref])).backBuild("preprod", 0)).collateralTail).toBeUndefined();
  });

  it("counts a return's boxes across pools after what its funding paid for its collateral's mix, as its chain does", async () => {
    const { t, five } = await setUp();
    const book = (await t.store.get<{ next: number; sessions: Array<Record<string, unknown>> }>("sessions.preprod"))!;
    await t.store.set("sessions.preprod", { ...book, sessions: [{ ...book.sessions[0]!, collateralReserve: true }] });
    t.koios.addedToAccounts.push(atSession(OUT, 0, "3000000", [asset(LJTEST, 2n * Q)]), ...strangers(t, VIEW.mixBoxHash, 6, 0x60, "2000000", asset(LJTEST, Q)));
    const wasm = loadTestWasm();
    const plans: Array<{ legs?: unknown[]; collateralReserve?: boolean }> = [];
    const planLovejoin = (keys: Parameters<typeof wasm.planLovejoin>[0], request: string) => {
      plans.push(JSON.parse(request) as (typeof plans)[number]);
      return wasm.planLovejoin(keys, request);
    };
    const review = await runner(t, pooled(t, [five.ref, TOKEN_POOL], { wasm: { ...wasm, planLovejoin } as typeof wasm })).backBuild("preprod", 0);
    expect(review.lovejoin?.parts?.[0]).toMatchObject({ pool: TOKEN });
    const across = plans.filter((p) => p.legs?.length);
    expect(across.length).toBeGreaterThan(0);
    expect(across.every((p) => p.collateralReserve === true)).toBe(true);
  });

  it("is paid for by a site's funding where a 5 ₳ pool would take it, and by none where it wouldn't", async () => {
    const { t, lj } = await setUp();
    // What a return that comes back directly with nothing else left needs, as WebAssembly prices it from the
    // parameters: a site may spend all but the reserve (1.6.0's release review, 323-rust#1).
    const reserve = loadTestWasm().lovejoinDirectCollateralReserve(JSON.stringify(await t.deps.koios().epochParams()));
    expect(BigInt(reserve)).toBeGreaterThan(BigInt(loadTestWasm().lovejoinCollateralReserve()));
    const funded = await runner(t, lj).siteOutBuild("preprod", "https://example.org", "10000000", []);
    expect(funded.collateralReserve).toBe(reserve);
    expect(funded.payments[0]!.lovelace).toBe((10_000_000n + BigInt(reserve)).toString());
    expect(funded.payments[1]!.lovelace).toBe("5000000");
    // No 5 ₳ pool shown, or Settings' switch off: nothing more.
    expect((await runner(t, pooled(t, [])).siteOutBuild("preprod", "https://example.org", "10000000", [])).collateralReserve).toBeUndefined();
    await t.deps.preferences.set({ lovejoinCollateral: false });
    expect((await runner(t, lj).siteOutBuild("preprod", "https://example.org", "10000000", [])).collateralReserve).toBeUndefined();
  });
});
