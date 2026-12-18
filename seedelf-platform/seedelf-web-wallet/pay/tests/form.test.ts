import { describe, expect, it } from "vitest";
import { SEEDELF_NAME_RULE } from "../../extension/src/shared/seedelf-name";
import { adaText } from "../../extension/src/ui/format";
import { checkRow, holdings, overAda, overAll, unitsOf, type Row } from "../src/form";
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

  // The page reads the wallet again at Review. A token picked and spent since has no box, and `tokenChoices` passes
  // it by: the row read as ready, and the next Review paid the ADA without the token, unsaid.
  it("waits on a token picked that the wallet no longer holds, until it's taken off", () => {
    const key = `${POLICY}.6869`;
    const picked = row({ tokens: { [key]: "3" } });
    expect(checkRow(picked, "preprod", holdings([utxo("5")]))).toMatchObject({ ready: true, gone: [] });
    const spent = checkRow(picked, "preprod", holdings([{ ...utxo("5"), asset_list: [] }]));
    expect(spent).toMatchObject({ ready: false, gone: [key], tokens: [] });
    expect(checkRow(row({ tokens: {} }), "preprod", []).ready).toBe(true);
  });

  // A token off the wallet's list had no decimals here, so 12.5 of one read "12,500,000 held" and 10 typed sent 0.00001.
  it("types and reads a token by the decimals its rows carry, and the review by the same", () => {
    const six = (quantity: string): UtxoRow => ({ ...utxo("0"), asset_list: [{ policy_id: POLICY, asset_name: "6869", quantity, decimals: 6 }] });
    const held = holdings([six("12500000")]);
    expect(held).toEqual([{ policyId: POLICY, assetName: "6869", quantity: "12500000", decimals: 6, fingerprint: "" }]);
    expect(unitsOf(held)).toEqual({ [`${POLICY}.6869`]: 6 });
    const ten = checkRow(row({ tokens: { [`${POLICY}.6869`]: "10" } }), "mainnet", held);
    expect(ten).toMatchObject({ ready: true, tokens: [{ policyId: POLICY, assetName: "6869", quantity: "10000000" }] });
    expect(checkRow(row({ tokens: { [`${POLICY}.6869`]: "1.5" } }), "mainnet", held).tokens[0]!.quantity).toBe("1500000");
    // More than the 12.5 held, where 13 of the smallest unit would have passed.
    expect(checkRow(row({ tokens: { [`${POLICY}.6869`]: "13" } }), "mainnet", held).ready).toBe(false);
  });

  it("says when the rows together ask for more ADA than the wallet's UTxOs hold", () => {
    const two = [utxo("5"), utxo("5")];
    const asks = (...ada: string[]) => ada.map((a, i) => checkRow(row({ id: i, ada: a }), "preprod", []));
    expect(overAda(asks("1.5", "2.5"), two)).toBeUndefined();
    expect(overAda(asks("4"), two)).toBeUndefined();
    // `adaText` keeps the amount and its ₳ on one line, with a no-break space.
    expect(overAda(asks("2.5", "1.6"), two)).toBe(`This page can spend at most ${adaText("4000000")} from the wallet.`);
    // A box not yet a number asks for nothing here: the row itself says what's wrong with it.
    expect(overAda(asks("abc", "4"), two)).toBeUndefined();
  });
});
