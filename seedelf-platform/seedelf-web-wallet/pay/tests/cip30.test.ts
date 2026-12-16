import { describe, expect, it } from "vitest";
import { browserWallets, declined, networkOf, walletWords } from "../src/lib/cip30";

const enable = async () => ({}) as never;
const ICON = "data:image/png;base64,AAAA";

describe("the browser wallets the page sees", () => {
  it("lists each wallet once, by name, with a data: icon only", () => {
    const found = browserWallets({
      lace: { name: "lace", icon: ICON, enable },
      eternl: { name: "eternl", icon: "https://example.org/icon.png", enable },
      ccvault: { name: "eternl", icon: "https://example.org/icon.png", enable },
      notAWallet: { name: "x" },
      nameless: { enable },
      junk: 7,
    });
    expect(found.map((w) => [w.key, w.name, w.icon])).toEqual([
      ["eternl", "eternl", undefined],
      ["lace", "lace", ICON],
    ]);
  });

  it("cuts a long name, and finds nothing where there's no window.cardano", () => {
    expect(browserWallets({ w: { name: "x".repeat(100), enable } })[0]!.name).toHaveLength(40);
    expect(browserWallets(undefined)).toEqual([]);
  });

  it("reads CIP-30's network ids and errors", () => {
    expect([networkOf(1), networkOf(0), networkOf(2)]).toEqual(["mainnet", "preprod", undefined]);
    expect(declined({ code: 2, info: "user declined" })).toBe(true);
    expect(declined({ code: 1 })).toBe(false);
    expect(walletWords({ code: 1, info: "proof failed" })).toBe("proof failed");
    expect(walletWords(new Error("gone"))).toBe("gone");
  });
});
