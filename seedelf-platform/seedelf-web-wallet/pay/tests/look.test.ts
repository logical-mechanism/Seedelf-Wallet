import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { walletTokens } from "../vite.config";
import { inEights } from "../src/components/Review";

describe("the wallet's look", () => {
  it("is read from styles.css's :root block, whole", () => {
    const tokens = walletTokens(readFileSync(new URL("../../extension/src/ui/styles.css", import.meta.url), "utf8"));
    expect(tokens.startsWith(":root {")).toBe(true);
    expect(tokens.endsWith("}")).toBe(true);
    for (const name of ["--bg", "--surface", "--accent", "--warn", "--font", "--mono", "--r-pill", "--s4"]) expect(tokens).toContain(`${name}:`);
  });

  it("refuses a stylesheet with no :root block", () => {
    expect(() => walletTokens("body { color: red }")).toThrow();
  });
});

describe("a whole name on the review", () => {
  it("reads in eights", () => {
    expect(inEights("5eed0e1f616c6963650000000000000000000000000000000000000000000001")).toBe(
      "5eed0e1f 616c6963 65000000 00000000 00000000 00000000 00000000 00000001",
    );
  });
});
