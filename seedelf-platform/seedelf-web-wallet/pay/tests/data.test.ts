import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NETWORKS } from "../../extension/src/networks";
import { utxoOf } from "../../extension/src/background/private-index";
import { contractRow, protocolParams, seedelfNames, SERVER, ServerDown, type NameRow } from "../src/lib/data";
import { WALLET_CONTRACT_HASH } from "../src/lib/contract";
import { seedelfRow } from "../src/lib/seedelfs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const NAMES = JSON.parse(read("../e2e/fixtures/names.json")) as { names: Array<{ name: string; row: NameRow }> };

/** `fetch` answering `status` and `body`, with what it was asked kept. */
function answering(status: number, body: unknown) {
  const asked: Array<{ url: string; init: RequestInit | undefined }> = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe("the page's server", () => {
  it("is the wallet's data layer, the only host the page's policy lets it reach", () => {
    expect(SERVER).toBe(new URL(NETWORKS.mainnet.data!).origin);
    const config = read("../vite.config.ts");
    expect(config).toContain(`const SERVER = "${SERVER}";`);
    expect(config).toContain("`connect-src 'self' ${SERVER}`");
    // Koios's public tier sends a page on another site no CORS header: never read from here.
    expect(read("../src/lib/data.ts")).not.toMatch(/koios\.rest/);
  });

  it("is read with GETs a browser sends without a preflight, carrying nothing but the network", async () => {
    const asked = answering(200, { network: "preprod", tip: { slot: 7, hash: "ab", time: 9 }, complete: true, mintHistoryComplete: true, ambiguous: [], names: NAMES.names });
    const names = await seedelfNames("preprod");
    expect(asked).toEqual([
      {
        url: `${SERVER}/pay/v1/preprod/names`,
        init: { headers: { accept: "application/json" }, credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" },
      },
    ]);
    expect(names.tipSlot).toBe(7);
    expect(names.ambiguous).toEqual([]);
    expect(names.rows.map((r) => r.asset_list?.[0]?.asset_name)).toEqual(NAMES.names.map((n) => n.name));
  });

  it("is down when it doesn't answer, answers another network's names, or no parameters", async () => {
    answering(503, { error: "unavailable" });
    await expect(seedelfNames("preprod")).rejects.toBeInstanceOf(ServerDown);
    answering(200, { network: "mainnet", tip: { slot: 7, hash: "ab", time: 9 }, names: [] });
    await expect(seedelfNames("preprod")).rejects.toBeInstanceOf(ServerDown);
    answering(200, { network: "preprod", tip: { slot: 7, hash: "ab", time: 9 }, names: NAMES.names });
    await expect(seedelfNames("preprod")).rejects.toBeInstanceOf(ServerDown);
    // An older API may know only current holders. It cannot certify a name
    // whose first holder has left after a duplicate mint.
    answering(200, { network: "preprod", tip: { slot: 7, hash: "ab", time: 9 }, complete: true, ambiguous: [], names: NAMES.names });
    await expect(seedelfNames("preprod")).rejects.toBeInstanceOf(ServerDown);
    answering(200, { error: "no" });
    await expect(protocolParams("preprod")).rejects.toBeInstanceOf(ServerDown);
    answering(200, [{ epoch_no: 331 }]);
    await expect(protocolParams("preprod")).resolves.toEqual({ epoch_no: 331 });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(seedelfNames("preprod")).rejects.toBeInstanceOf(ServerDown);
  });
});

describe("a names answer's row", () => {
  it("never chooses one of two holders, in either row order", () => {
    const name = NAMES.names[0]!.name;
    const first = contractRow(NAMES.names[0]!.row, "preprod");
    const second = { ...first, tx_hash: "ef".repeat(32) };
    expect(seedelfRow([first], name)).toEqual(first);
    expect(seedelfRow([first, second], name)).toBeUndefined();
    expect(seedelfRow([second, first], name)).toBeUndefined();
    const doubled = { ...first, asset_list: first.asset_list?.map((a) => ({ ...a, quantity: "2" })) };
    expect(seedelfRow([doubled], name)).toBeUndefined();
    expect(seedelfRow([first, doubled], name)).toBeUndefined();
    expect(seedelfRow([doubled, first], name)).toBeUndefined();
  });

  it("is the row the wallet's worker makes from it, on either network", () => {
    for (const network of ["preprod", "mainnet"] as const) {
      for (const { row } of NAMES.names) {
        expect(contractRow(row, network)).toEqual(utxoOf(row, WALLET_CONTRACT_HASH, network));
      }
    }
    // A reference script, and a row with neither datum nor tokens.
    const bare: NameRow = { ref: `${"0".repeat(64)}#3`, address: "addr_test1", lovelace: "1", script: true, created: { slot: 1, time: 1_700_000_000 } };
    expect(contractRow(bare, "preprod")).toEqual(utxoOf(bare, WALLET_CONTRACT_HASH, "preprod"));
  });
});
