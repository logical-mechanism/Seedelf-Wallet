import { describe, expect, it } from "vitest";
import { SEEDELF_NAME_RULE } from "../../extension/src/shared/seedelf-name";
import { checkRow, holdings, overAll, type Row } from "../src/form";
import type { UtxoRow } from "../src/lib/wasm";

const NAME = "5eed0e1f616c69636500abababababababababababababababababababababab";
const POLICY = "a".repeat(56);
const utxo = (quantity: string): UtxoRow => ({ tx_hash: "1".repeat(64), tx_index: 0, value: "2000000", asset_list: [{ policy_id: POLICY, asset_name: "6869", quantity }] });
const row = (over: Partial<Row>): Row => ({ id: 1, name: NAME, ada: "2", tokens: {}, ...over });

describe("the form's rows", () => {
  it("adds up what the wallet holds across its UTxOs", () => {
    expect(holdings([utxo("5"), utxo("7")])).toEqual([{ policyId: POLICY, assetName: "6869", quantity: "12", decimals: 0, fingerprint: "" }]);
  });

  it("asks for a whole name, in the wallet's words", () => {
    expect(checkRow(row({}), "preprod", []).ready).toBe(true);
    const half = checkRow(row({ name: NAME.slice(0, 40) }), "preprod", []);
    expect(half.ready).toBe(false);
    expect(half.nameProblem).toBe(SEEDELF_NAME_RULE());
    expect(checkRow(row({ name: "" }), "preprod", []).nameProblem).toBeUndefined();
  });

  it("asks for an amount, or only the least the tokens need when it's left empty", () => {
    const held = holdings([utxo("5")]);
    expect(checkRow(row({ ada: "" }), "preprod", held).ready).toBe(false);
    expect(checkRow(row({ ada: "abc" }), "preprod", held).ready).toBe(false);
    const withToken = checkRow(row({ ada: "", tokens: { [`${POLICY}.6869`]: "3" } }), "preprod", held);
    expect(withToken).toMatchObject({ lovelace: "0", ready: true, tokens: [{ policyId: POLICY, assetName: "6869", quantity: "3" }] });
    expect(checkRow(row({ tokens: { [`${POLICY}.6869`]: "9" } }), "preprod", held).ready).toBe(false);
  });

  it("says when the rows together send more of a token than the wallet holds", () => {
    const held = holdings([utxo("5")]);
    const checks = [row({ tokens: { [`${POLICY}.6869`]: "3" } }), row({ id: 2, tokens: { [`${POLICY}.6869`]: "3" } })].map((r) => checkRow(r, "preprod", held));
    expect(checks.every((c) => c.ready)).toBe(true);
    expect(overAll(checks, held, "preprod")).toHaveLength(1);
    expect(overAll(checks.slice(0, 1), held, "preprod")).toEqual([]);
  });
});
