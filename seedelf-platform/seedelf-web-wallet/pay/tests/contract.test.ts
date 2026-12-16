import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SEEDELF_POLICY_ID, WALLET_CONTRACT_HASH } from "../src/lib/contract";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("contract variant 1", () => {
  it("is the worker's CONTRACT_V1 and seedelf-core's, on both networks", () => {
    const worker = read("../../extension/src/background/balances.ts");
    expect(worker).toContain(`walletContractHash: "${WALLET_CONTRACT_HASH}"`);
    expect(worker).toContain(`seedelfPolicyId: "${SEEDELF_POLICY_ID}"`);
    const core = read("../../../seedelf-core/src/constants.rs");
    // One contract for both networks there too.
    expect(core).toContain(`"${WALLET_CONTRACT_HASH}"`);
    expect(core).toContain(`"${SEEDELF_POLICY_ID}"`);
  });
});
