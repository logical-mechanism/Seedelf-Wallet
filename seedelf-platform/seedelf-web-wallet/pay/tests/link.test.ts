import { describe, expect, it } from "vitest";
import { payLink, readLink } from "../src/lib/link";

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
});
