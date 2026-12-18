import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { registry, withDecimals } from "../src/lib/decimals";
import { NotLoaded, once, type Utxos } from "../src/lib/wasm";

const FILE = JSON.parse(readFileSync(new URL("../../../../seedelf-data/api/data/token-decimals.json", import.meta.url), "utf8")) as Record<string, number>;
// MIN (Minswap): 6 in the registry, as the data layer's own test of the file has it.
const MIN = { policy_id: "29d222ce763455e3d7a09a665ce554f00ac89d2e99a1a83d267170c6", asset_name: "4d494e" };
const UNLISTED = { policy_id: "f".repeat(56), asset_name: "00" };
const utxos = (): Utxos => ({
  rows: [
    { tx_hash: "1".repeat(64), tx_index: 0, value: "2000000", asset_list: [{ ...MIN, quantity: "5" }, { ...UNLISTED, quantity: "7" }] },
    { tx_hash: "1".repeat(64), tx_index: 1, value: "3000000", asset_list: null },
  ],
  leftOut: 1,
  unread: 2,
});

describe("the token registry's decimals", () => {
  it("are the file the data layer builds in, whole", async () => {
    const decimals = await registry();
    expect(decimals).toEqual(FILE);
    expect(Object.keys(decimals).length).toBeGreaterThan(1_000);
    expect(decimals[`${MIN.policy_id}${MIN.asset_name}`]).toBe(6);
  });

  it("go into a mainnet wallet's rows as a row of the data layer's carries them, and nothing else changes", async () => {
    const read = withDecimals(utxos(), "mainnet", await registry());
    expect(read.rows[0]!.asset_list).toEqual([
      { ...MIN, quantity: "5", decimals: 6 },
      { ...UNLISTED, quantity: "7", decimals: 0 },
    ]);
    expect(read.rows[1]).toEqual(utxos().rows[1]);
    expect([read.leftOut, read.unread]).toEqual([1, 2]);
  });

  it("are mainnet's alone: a preprod token with a mainnet token's name has none", async () => {
    const read = withDecimals(utxos(), "preprod", await registry());
    expect(read.rows[0]!.asset_list!.map((a) => a.decimals)).toEqual([0, 0]);
  });
});

// Kept, a failed load failed every later Connect until a reload, and the wallet was named for it.
describe("a file of the page's", () => {
  it("is loaded once while that holds, and again after a load that failed", async () => {
    let calls = 0;
    const load = once(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return calls;
    });
    await expect(load()).rejects.toBeInstanceOf(NotLoaded);
    await expect(load()).resolves.toBe(2);
    await expect(load()).resolves.toBe(2);
    expect(calls).toBe(2);
  });
});
