import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withDecimals, type Registry } from "../src/lib/decimals";
import type { Utxos } from "../src/lib/wasm";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
/** The file the page fetches: the data layer's own, which the page's build takes as one of its files. */
const FILE = JSON.parse(read("../../../../seedelf-data/api/data/token-decimals.json")) as Registry;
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
  it("are the file the data layer builds in, fetched as one of the page's own files and never imported", () => {
    expect(Object.keys(FILE).length).toBeGreaterThan(1_000);
    expect(FILE[`${MIN.policy_id}${MIN.asset_name}`]).toBe(6);
    // Every key a policy and a name with nothing between, every value a count of places: what `withDecimals` reads.
    for (const [unit, decimals] of Object.entries(FILE)) {
      expect(unit, unit).toMatch(/^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/);
      expect(Number.isInteger(decimals) && decimals > 0 && decimals <= 19, unit).toBe(true);
    }
    // By its address: a module whose load failed can stay failed in a browser, where a fetch is made again.
    expect(read("../src/lib/decimals.ts")).toContain('from "../../../../../seedelf-data/api/data/token-decimals.json?url"');
  });

  it("go into a mainnet wallet's rows as a row of the data layer's carries them, and nothing else changes", () => {
    const got = withDecimals(utxos(), "mainnet", FILE);
    expect(got.rows[0]!.asset_list).toEqual([
      { ...MIN, quantity: "5", decimals: 6 },
      { ...UNLISTED, quantity: "7", decimals: 0 },
    ]);
    expect(got.rows[1]).toEqual(utxos().rows[1]);
    expect([got.leftOut, got.unread]).toEqual([1, 2]);
  });

  it("are mainnet's alone: a preprod token with a mainnet token's name has none", () => {
    expect(withDecimals(utxos(), "preprod", FILE).rows[0]!.asset_list!.map((a) => a.decimals)).toEqual([0, 0]);
  });

  it("count only whole places: anything else a file held is none", () => {
    const unit = `${MIN.policy_id}${MIN.asset_name}`;
    for (const odd of [-1, 1.5, "6", null, Number.NaN]) {
      const got = withDecimals(utxos(), "mainnet", { [unit]: odd } as unknown as Registry);
      expect(got.rows[0]!.asset_list![0]!.decimals, String(odd)).toBe(0);
    }
  });
});
