import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ServerDown } from "../src/lib/data";
import { NotLoaded } from "../src/lib/load";
import { WalletFailed, whyNot } from "../src/refusal";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const core = read("../../../seedelf-core/src/build.rs");
const reader = read("../../wasm/src/cip30.rs");

/** A sentence of core's as it's written there: found in the source, so a rewording of it fails here, not in a payer's hands. */
function cores(sentence: string): Error {
  expect(core).toContain(sentence);
  return new Error(sentence);
}

describe("why a payment couldn't be built", () => {
  // Shown as it came, it was core's English in every language, about "the Cardano account".
  it("says a shortfall of ADA in the page's words", () => {
    const short = whyNot(cores("Not enough ADA in the Cardano account for this payment, its fee and the change"), "Demo");
    expect(short).toBe("Not enough ADA in the wallet for this payment, its fee and the least that must stay. Lower an amount.");
  });

  it("says a token the wallet no longer holds enough of", () => {
    const policy = "a".repeat(56);
    expect(core).toContain("The Cardano account doesn't hold the token {policy}.{name}");
    expect(core).toContain("The Cardano account holds only {held} of the token {policy}.{name}");
    const words = "The wallet no longer holds enough of a token you picked. Check each token above.";
    expect(whyNot(new Error(`The Cardano account doesn't hold the token ${policy}.6869`), "Demo")).toBe(words);
    expect(whyNot(new Error(`The Cardano account holds only 3 of the token ${policy}.6869`), "Demo")).toBe(words);
  });

  it("says a payment too large for one transaction as the wallet says it", () => {
    expect(core).toContain("This transaction would be {size} bytes, over the network's limit of {MAX_TX_SIZE}.");
    expect(core).toContain("One output would hold {size} bytes of tokens, over the network's limit of {MAX_VALUE_SIZE}.");
    const words = "That's more than one transaction can hold. Send fewer tokens, or pay fewer recipients, at once.";
    expect(whyNot(new Error("This transaction would be 17000 bytes, over the network's limit of 16384. Send fewer tokens, or pay fewer recipients, at once"), "Demo")).toBe(words);
    expect(whyNot(new Error("One output would hold 6000 bytes of tokens, over the network's limit of 5000. Send fewer tokens at once"), "Demo")).toBe(words);
  });

  it("says a wallet that moved to another network, a wallet's own rejection, and the page's own failures", () => {
    expect(reader).toContain(`f.write_str("the wallet's UTxOs are on another network")`);
    expect(whyNot(new Error("the wallet's UTxOs are on another network"), "Demo")).toBe("Demo is on another network now. Disconnect it, then connect it again.");
    // CIP-30's `{ code, info }`, which read "[object Object]".
    expect(whyNot(new WalletFailed("account changed"), "Demo")).toBe("Demo couldn't be read: account changed");
    expect(whyNot(new ServerDown("the server answered 503"), "Demo")).toBe("Couldn't reach the server. Try again in a moment.");
    expect(whyNot(new NotLoaded("Failed to fetch"), "Demo")).toBe("The page didn't finish loading. Check your connection, then try again.");
  });

  it("keeps any other refusal's own words, and says what they're about", () => {
    expect(whyNot(new Error("A payment pays at most 100 recipients at once, not 101"), "Demo")).toBe(
      "This payment couldn't be built: A payment pays at most 100 recipients at once, not 101",
    );
    expect(whyNot("gone", "Demo")).toBe("This payment couldn't be built: gone");
  });
});
