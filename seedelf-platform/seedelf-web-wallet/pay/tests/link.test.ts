import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PAY_PAGE } from "../../extension/src/shared/pay-link";
import { payLink, readLink } from "../src/lib/link";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const NAME = "5eed0e1f616c69636500abababababababababababababababababababababab";

describe("a pay link", () => {
  it("reads a Seedelf, an amount and a network from the fragment", () => {
    expect(readLink(`#to=${NAME}&ada=25&network=preprod`)).toEqual({ to: NAME, ada: "25", network: "preprod" });
  });

  it("tidies a name as the wallet does, and ignores what isn't a whole name, an amount or a network", () => {
    expect(readLink(`#to=${NAME.toUpperCase()}`)).toEqual({ to: NAME });
    expect(readLink(`#to=${NAME.slice(0, 60)}&ada=lots&network=preview`)).toEqual({});
    expect(readLink("#ada=0")).toEqual({});
    expect(readLink("")).toEqual({});
  });

  it("writes what it reads, naming preprod only", () => {
    const page = "https://example.org/pay/";
    expect(readLink(new URL(payLink(page, { to: NAME, ada: "2.5", network: "preprod" })).hash)).toEqual({ to: NAME, ada: "2.5", network: "preprod" });
    expect(payLink(`${page}#old`, { to: NAME, network: "mainnet" })).toBe(`${page}#to=${NAME}`);
  });

  it("from the wallet's Receive, opens the published page, whose origin the data layer lets read it", () => {
    expect(readLink(new URL(payLink(PAY_PAGE, { to: NAME, network: "preprod" })).hash)).toEqual({ to: NAME, network: "preprod" });
    expect(payLink(PAY_PAGE, { to: NAME, network: "mainnet" })).toBe(`${PAY_PAGE}#to=${NAME}`);
    // A page at another address reads nothing: the server answers CORS for its ORIGINS alone (seedelf-data's pay.rs).
    const origins = read("../../../../seedelf-data/api/src/pay.rs").match(/pub const ORIGINS: \[&str; \d+\] = \[([^\]]*)\]/);
    expect(origins?.[1]).toContain(`"${new URL(PAY_PAGE).origin}"`);
  });
});
