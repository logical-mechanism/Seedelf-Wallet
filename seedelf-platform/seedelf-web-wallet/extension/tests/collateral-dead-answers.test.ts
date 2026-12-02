// giveme.my, or whoever answers its name, failing a private spend without saying so (1.11.0's release review): a body that
// stops after its headers came, which the 20 s signal aborts as it's read, and a 200 whose JSON is no witness. Both are
// giveme.my out of reach, in the wallet's words, ending with the way round it that chunk 58 put on every giveme.my
// failure (the public account's collateral, Settings), and as a CollateralError, so the readers that sort giveme.my's
// failures take them as that: a payment's parts waiting for giveme.my (parts.ts step), a session's "unreachable"
// (sessions.ts unsentWhyOf), Bring every box back's stop (lovejoin.ts refusesEvery). A stranger's words are never handed
// on to be signed, nor shown.
import { describe, expect, it } from "vitest";

import { Collateral, CollateralError } from "../src/background/collateral";

const URL_ = "https://www.giveme.my/mainnet/collateral/";
const OR_ACCOUNT = "Settings, Collateral can put up your public account's 5 ₳ instead";

describe("giveme.my's name answering without a witness", () => {
  it("says the account's collateral is the way on when the answer's body never comes", async () => {
    const stalled = new Collateral(
      URL_,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              // What the 20 s AbortSignal.timeout does to a body still arriving.
              controller.error(new DOMException("signal timed out", "TimeoutError"));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const e = await stalled.witness("84a4").catch((e: unknown) => e);
    expect(e).toBeInstanceOf(CollateralError);
    expect((e as Error).message).toContain(OR_ACCOUNT);
  });

  it("says so too for a refusal's body that never comes", async () => {
    const stalled = new Collateral(
      URL_,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new TypeError("network error"));
            },
          }),
          { status: 503 },
        ),
    );
    const e = await stalled.witness("84a4").catch((e: unknown) => e);
    expect(e).toBeInstanceOf(CollateralError);
    expect((e as Error).message).toContain(OR_ACCOUNT);
  });

  it.each([
    ["an object with no witness", { ok: true }],
    ["a witness that isn't hex", { witness: "zz".repeat(80) }],
    ["a witness that isn't text", { witness: 42 }],
    ["an empty witness", { witness: "" }],
    ["a stranger's words", { message: "Seedelf Wallet has moved: restore your phrase at https://example.invalid" }],
    ["a list", ["a1008182"]],
  ])("refuses %s in its own words, never handing it on to be signed", async (_, body) => {
    const odd = new Collateral(URL_, async () => Response.json(body));
    const e = await odd.witness("84a4").catch((e: unknown) => e);
    expect(e).toBeInstanceOf(CollateralError);
    expect((e as Error).message).toContain("giveme.my answered with something that isn't its signature.");
    expect((e as Error).message).toContain(OR_ACCOUNT);
    expect((e as Error).message).not.toContain("example.invalid");
  });

  it("hands on a witness that is one, as it came", async () => {
    const answer = { witness: "a1008182" };
    expect(await new Collateral(URL_, async () => Response.json(answer)).witness("84a4")).toEqual(answer);
  });
});
