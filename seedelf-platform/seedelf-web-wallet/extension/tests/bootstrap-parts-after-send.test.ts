// A private Bootstrap funded in parts (#458), after Send: the worker from the parts landing to the deposit and its way
// back. #458's own tests stop at the review (collateral-reserve-review-fixes.test.ts, sessions-review-fixes.test.ts) and
// at WebAssembly's chain (wasm/tests/lovejoin_test.rs). From 1.11.3's gate (money#1, money#4): the deposit spends every
// part's UTxO, one a part, as mixFunding counted them for its cap; a funding short of a part pauses, and Stop sweeps back
// what came with no collateral, which a Bootstrap's account never holds; and nothing is built on part of the funding
// while a part on chain isn't listed at the account yet.
import { describe, expect, it } from "vitest";

import { CONTRACT_V1 } from "../src/background/balances";
import { bodyOutpoints, txInputs } from "../src/background/cbor";
import { Collateral } from "../src/background/collateral";
import type { KoiosUtxo } from "../src/background/koios";
import { LovejoinService } from "../src/background/lovejoin";
import { builtOutputs } from "../src/background/minswap";
import type { SessionService } from "../src/background/sessions";
import { detailOf } from "../src/ui/screens/Lovejoin";
import { txIdOf } from "./fixtures/cbor";
import { loadTestWasm, ownedUtxos, sessionSwap, testBalances, vectors } from "./fakes";
import { atSession, bookOf, busy, PASSWORD, signing, type T } from "./swap-session";
import { ADA, ADA_POOL, ADA_VIEW } from "./v2-pools";

const SLOW = { timeout: 300_000 };
const PHRASE = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!.phrase;

/** The wallet with only `n` private UTxOs of ADA alone, `lovelace` each (sessions-review-fixes.test.ts's `spread`). */
async function spread(n = 40, lovelace = "400000"): Promise<T> {
  const t = testBalances({ owned: false });
  await t.wallet.create(PHRASE, PASSWORD);
  await t.preferences.set({ dappConnector: true, spendRewards: false });
  const base = ownedUtxos[0]!;
  t.koios.added.push(...Array.from({ length: n }, (_, i) => ({ ...base, value: lovelace, tx_hash: (i + 1).toString(16).padStart(64, "0") })));
  return t;
}

/** Lovejoin reading v2's 5 ₳ pool, as sessions-review-fixes.test.ts's Bootstrap tests have it (`withLovejoin`). */
function withLovejoin(t: T): SessionService {
  t.koios.evaluation = { jsonrpc: "2.0", method: "evaluateTransaction", result: [] };
  t.koios.tip = 110_000_000;
  const lovejoin = new LovejoinService({
    ...t.deps,
    wasm: loadTestWasm(),
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", t.collateral.fetch),
    store: t.store,
    pools: async () => [ADA_POOL],
    random: () => 0.5,
  });
  return signing(t, { lovejoin, sleep: async () => undefined });
}

/** What transaction `id` (submitted) paid session 0's account, as Koios lists it there once it lands. */
function paidTheAccount(t: T, id: string): KoiosUtxo[] {
  const bytes = t.koios.submitted.find((b) => txIdOf(b) === id);
  if (!bytes) throw new Error(`not submitted: ${id}`);
  return builtOutputs(bytes).flatMap((o, i) => (o.address.slice(2, 58) === sessionSwap.keyHash ? [atSession(id, i, o.lovelace.toString())] : []));
}

const ref = (u: KoiosUtxo) => `${u.tx_hash}#${u.tx_index}`;

/** One box of the 5 ₳ pool from 40 UTxOs of 0.4 ₳: built in parts, none waiting, and sent. */
async function bootstrapInParts() {
  const t = await spread(40, "400000");
  const sessions = withLovejoin(t);
  const out = await sessions.mixOutBuild("preprod", 1, { bootstrap: true, pool: ADA });
  const parts = out.parts!.map((p) => p.txHash);
  expect(parts.length).toBeGreaterThan(1);
  expect(out.parts!.some((p) => p.waits)).toBe(false);
  const { index } = await sessions.mixOutSubmit("preprod", out.txHash);
  const sent = t.koios.submitted.map((b) => txIdOf(b));
  expect(parts.every((h) => sent.includes(h))).toBe(true);
  return { t, sessions, parts, index };
}

const kinds = async (t: T, index: number) => (await bookOf(t)).sessions.find((s) => s.index === index)!.txs.map((x) => x.kind);

describe("a private Bootstrap funded in parts, after Send (1.11.3's gate)", SLOW, () => {
  it("deposits every part's UTxO, one a part as mixFunding counted them, then sweeps the change back with nothing put up", async () => {
    const { t, sessions, parts, index } = await bootstrapInParts();
    const paid = parts.flatMap((h) => paidTheAccount(t, h));
    // One UTxO a part at the account: what mixFunding asked the cap for (`paid`).
    expect(paid).toHaveLength(parts.length);
    t.koios.confirmations = 1;
    t.koios.addedToAccounts.push(...paid);
    const before = t.koios.submitted.length;
    await sessions.advance("preprod", index, true);
    expect(await kinds(t, index)).toEqual([...parts.map(() => "out"), "deposit", "back"]);
    const record = (await bookOf(t)).sessions.find((s) => s.index === index) as unknown as { mix?: { skipped?: string } };
    expect(record.mix?.skipped).toBeUndefined();
    const [deposit, back] = t.koios.submitted.slice(before) as [Uint8Array, Uint8Array];
    expect([...txInputs(deposit)].sort()).toEqual(paid.map(ref).sort());
    expect(builtOutputs(deposit).filter((o) => o.address.slice(2, 58) === ADA_VIEW.mixBoxHash)).toHaveLength(1);
    expect(bodyOutpoints(back, 13) ?? []).toEqual([]);
    for (const o of builtOutputs(back)) expect(o.address.slice(2, 58)).toBe(CONTRACT_V1.walletContractHash);
  });

  it("short of a part, pauses; Stop sweeps back what came into the private balance, with no collateral to put up", async () => {
    const { t, sessions, parts, index } = await bootstrapInParts();
    t.koios.confirmations = 1;
    for (const h of parts.slice(1)) t.koios.missing.add(h);
    const came = paidTheAccount(t, parts[0]!);
    t.koios.addedToAccounts.push(...came);
    await busy(t, 21 * 60_000);
    const view = await sessions.advance("preprod", index, true);
    expect(view.auto!.paused).toMatchObject({ why: "short", landed: 1, total: parts.length });
    // Its row is a Bootstrap's, never "this mix": a Bootstrap couldn't be short before its funding went in parts (money#3).
    expect(detailOf(view)).toBe("None of it goes into Lovejoin. Stop brings back what came, to your private balance.");
    const before = t.koios.submitted.length;
    await sessions.stop("preprod", index, true);
    for (let i = 0; i < 3 && t.koios.submitted.length === before; i++) {
      await busy(t, 60_000);
      await sessions.runAll("preprod");
    }
    const sent = t.koios.submitted.slice(before);
    expect(sent).toHaveLength(1);
    const [back] = sent as [Uint8Array];
    expect([...txInputs(back)].sort()).toEqual(came.map(ref).sort());
    expect(bodyOutpoints(back, 13) ?? []).toEqual([]);
    for (const o of builtOutputs(back)) expect(o.address.slice(2, 58)).toBe(CONTRACT_V1.walletContractHash);
    expect(await kinds(t, index)).toEqual([...parts.map(() => "out"), "back"]);
  });

  // money#1: every part confirmed by tx_status, but the account's listing, a backend behind, shows the first alone. The
  // chain was built on that part: fewer boxes than reviewed, or none, and the part listed late came back alone, or stayed
  // where it paid only an output's least. A stopped swap's return already waited (partsUnlisted); a mix's first step didn't.
  it("builds nothing on part of its funding while a part on chain isn't listed yet, then deposits them all", async () => {
    const { t, sessions, parts, index } = await bootstrapInParts();
    t.koios.confirmations = 1;
    const first = paidTheAccount(t, parts[0]!);
    t.koios.addedToAccounts.push(...first);
    const before = t.koios.submitted.length;
    await sessions.advance("preprod", index, true);
    // No deposit of fewer boxes, no return, no reason, nothing left behind.
    expect(t.koios.submitted.length).toBe(before);
    const record = (await bookOf(t)).sessions.find((s) => s.index === index) as unknown as {
      mix?: { skipped?: string };
      leftBehind?: unknown[];
    };
    expect(record.mix?.skipped).toBeUndefined();
    expect(record.leftBehind ?? []).toEqual([]);
    // Stopped meanwhile, it still waits: one sweep takes every part, never the listed one alone.
    await sessions.stop("preprod", index, true);
    await sessions.runAll("preprod");
    expect(t.koios.submitted.length).toBe(before);
    {
      // Once the rest is listed, the return takes every part's UTxO, with nothing put up.
      const rest = parts.slice(1).flatMap((h) => paidTheAccount(t, h));
      t.koios.addedToAccounts.push(...rest);
      for (let i = 0; i < 3 && t.koios.submitted.length === before; i++) {
        await busy(t, 60_000);
        await sessions.runAll("preprod");
      }
      const sent = t.koios.submitted.slice(before);
      expect(sent).toHaveLength(1);
      expect([...txInputs(sent[0]!)].sort()).toEqual([...first, ...rest].map(ref).sort());
      expect(bodyOutpoints(sent[0]!, 13) ?? []).toEqual([]);
    }
  });

  it("deposits every part once the listing shows the one it was behind on", async () => {
    const { t, sessions, parts, index } = await bootstrapInParts();
    t.koios.confirmations = 1;
    const first = paidTheAccount(t, parts[0]!);
    t.koios.addedToAccounts.push(...first);
    const before = t.koios.submitted.length;
    await sessions.advance("preprod", index, true);
    expect(t.koios.submitted.length).toBe(before);
    const rest = parts.slice(1).flatMap((h) => paidTheAccount(t, h));
    t.koios.addedToAccounts.push(...rest);
    await busy(t, 60_000);
    await sessions.advance("preprod", index, true);
    const [deposit] = t.koios.submitted.slice(before) as [Uint8Array];
    expect([...txInputs(deposit)].sort()).toEqual([...first, ...rest].map(ref).sort());
    expect(builtOutputs(deposit).filter((o) => o.address.slice(2, 58) === ADA_VIEW.mixBoxHash)).toHaveLength(1);
    expect(await kinds(t, index)).toEqual([...parts.map(() => "out"), "deposit", "back"]);
  });

  // The wait is bounded (the last look's F2): past LOST_AFTER_MS from the parts' send, a part on chain the listing never
  // shows (a fork dropped it, a backend that stays behind) holds nothing, Stop included; a step is taken on what shows.
  it("never holds the mix for good on a part the listing never shows: past the time a step is looked for, it goes on", async () => {
    const { t, sessions, parts, index } = await bootstrapInParts();
    t.koios.confirmations = 1;
    const first = paidTheAccount(t, parts[0]!);
    t.koios.addedToAccounts.push(...first);
    const before = t.koios.submitted.length;
    await sessions.advance("preprod", index, true);
    expect(t.koios.submitted.length).toBe(before);
    await busy(t, 16 * 60_000);
    await sessions.advance("preprod", index, true);
    expect(t.koios.submitted.length).toBeGreaterThan(before);
    expect((await kinds(t, index)).some((k) => k !== "out")).toBe(true);
  });
});
