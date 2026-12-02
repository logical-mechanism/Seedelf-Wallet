// Settings → Collateral's light for giveme.my (the owner, 2026-12-02): what the worker answers, a state and never words,
// and what it costs: one GET of giveme.my's health check, kept a minute; none with the account's collateral chosen, and
// none while a 451 heard on that network is remembered.
import { describe, expect, it } from "vitest";

import { Collateral } from "../src/background/collateral";
import {
  GivemeNotHere,
  GivemeStatusService,
  HEALTH_TIMEOUT_MS,
  KEEP_MS,
  NOT_HERE_MS,
  SESSION_GIVEME_NOT_HERE,
} from "../src/background/giveme-status";
import { handle, type Context } from "../src/background/handlers";
import type { PrivateCollateral } from "../src/shared/preferences";
import { memoryArea } from "./fakes";

/** giveme.my's healthy answer, as it gives it (2026-12-02). */
const OK = { status: "ok", version: "1.4.0" };

function harness(choice: PrivateCollateral = "giveme", collateral?: (network: "preprod" | "mainnet") => string) {
  const clock = { now: 1_800_000_000_000 };
  const session = memoryArea();
  const prefs = { privateCollateral: choice };
  const asked: Array<{ url: string; init: RequestInit }> = [];
  const h = {
    clock,
    session,
    prefs,
    asked,
    /** How giveme.my answers the next GET. */
    answer: (): Response | Promise<Response> => Response.json(OK),
    notHere: new GivemeNotHere(session, () => clock.now),
  };
  const service = new GivemeStatusService({
    preferences: { get: async () => prefs },
    notHere: h.notHere,
    fetch: async (url, init) => {
      asked.push({ url, init });
      return h.answer();
    },
    now: () => clock.now,
    ...(collateral ? { collateral } : {}),
  });
  return Object.assign(h, { service });
}

describe("giveme.my's status, for Settings → Collateral's line", () => {
  it("is up when its health check answers 200 with status ok: one GET, with no credentials, no referrer and no cache", async () => {
    const h = harness();
    expect(await h.service.status("preprod")).toBe("up");
    expect(h.asked).toHaveLength(1);
    const { url, init } = h.asked[0]!;
    expect(url).toBe("https://www.giveme.my/healthz");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
    // Its own wait, 10 s: it answers at once when it's up.
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal!.aborted).toBe(false);
    expect(HEALTH_TIMEOUT_MS).toBe(10_000);
  });

  it("asks giveme.my nothing with the account's collateral chosen, a 451 remembered or not", async () => {
    const h = harness("account");
    expect(await h.service.status("preprod")).toBe("unused");
    await h.notHere.heard("preprod", "notHere");
    expect(await h.service.status("preprod")).toBe("unused");
    expect(await h.service.status("mainnet")).toBe("unused");
    expect(h.asked).toHaveLength(0);
    // Turned back to giveme.my's, the next ask asks.
    h.prefs.privateCollateral = "giveme";
    expect(await h.service.status("mainnet")).toBe("up");
    expect(h.asked).toHaveLength(1);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["a 503 that can't sign", () => Response.json({ status: "error", problems: ["collateral key not loaded"] }, { status: 503 })],
    ["a 500 with no body", () => new Response("", { status: 500 })],
    ["a timeout", () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))],
    ["no answer", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["a 200 whose status isn't ok", () => Response.json({ status: "error", problems: [] })],
    ["a 200 that isn't JSON", () => new Response("<html>ok</html>", { status: 200 })],
    ["a 200 of null", () => Response.json(null)],
    ["a 204", () => new Response(null, { status: 204 })],
  ])("is down for %s", async (_, answer) => {
    const h = harness();
    h.answer = answer;
    expect(await h.service.status("preprod")).toBe("down");
    expect(h.asked).toHaveLength(1);
  });

  it("keeps its answer a minute, down as well as up: the page opened again asks nothing, on either network", async () => {
    const h = harness();
    expect(await h.service.status("preprod")).toBe("up");
    h.answer = () => new Response("", { status: 503 });
    h.clock.now += KEEP_MS - 1;
    // One health check for both networks: the same address.
    expect(await h.service.status("preprod")).toBe("up");
    expect(await h.service.status("mainnet")).toBe("up");
    expect(h.asked).toHaveLength(1);
    h.clock.now += 1;
    expect(await h.service.status("mainnet")).toBe("down");
    expect(h.asked).toHaveLength(2);
    h.answer = () => Response.json(OK);
    h.clock.now += 30_000;
    expect(await h.service.status("preprod")).toBe("down");
    expect(h.asked).toHaveLength(2);
    h.clock.now += 30_000;
    expect(await h.service.status("preprod")).toBe("up");
    expect(h.asked).toHaveLength(3);
    expect(KEEP_MS).toBe(60_000);
  });

  it("asks once for two asks at the same moment (a page and the side panel)", async () => {
    const h = harness();
    let answer!: (r: Response) => void;
    h.answer = () => new Promise<Response>((resolve) => (answer = resolve));
    const both = Promise.all([h.service.status("preprod"), h.service.status("preprod")]);
    await new Promise((resolve) => setImmediate(resolve));
    answer(Response.json(OK));
    expect(await both).toEqual(["up", "up"]);
    expect(h.asked).toHaveLength(1);
  });

  it("says notHere for an hour after a 451 on that network, asking nothing, and asks again once it lapses", async () => {
    const h = harness();
    await h.notHere.heard("preprod", "notHere");
    expect(await h.service.status("preprod")).toBe("notHere");
    expect(h.asked).toHaveLength(0);
    // Another network's collateral address is another request: not remembered there.
    expect(await h.service.status("mainnet")).toBe("up");
    expect(h.asked).toHaveLength(1);
    h.clock.now += NOT_HERE_MS - 1;
    expect(await h.service.status("preprod")).toBe("notHere");
    expect(h.asked).toHaveLength(1);
    h.clock.now += 1;
    expect(await h.service.status("preprod")).toBe("up");
    expect(h.asked).toHaveLength(2);
    expect(NOT_HERE_MS).toBe(60 * 60_000);
  });

  it("forgets a 451 once a later collateral request on that network is served, and asks", async () => {
    const h = harness();
    await h.notHere.heard("mainnet", "notHere");
    h.clock.now += 10 * 60_000;
    expect(await h.service.status("mainnet")).toBe("notHere");
    await h.notHere.heard("mainnet", "served");
    expect(await h.service.status("mainnet")).toBe("up");
    expect(h.asked).toHaveLength(1);
    // A 451 heard again counts its hour from then.
    await h.notHere.heard("mainnet", "notHere");
    h.clock.now += NOT_HERE_MS - 1;
    expect(await h.service.status("mainnet")).toBe("notHere");
    expect(h.asked).toHaveLength(1);
  });

  it("remembers a 451 in session storage, so a worker Chrome started again still knows; one served forgets it there too", async () => {
    const h = harness();
    // A request served with nothing remembered writes nothing.
    await h.notHere.heard("preprod", "served");
    expect(h.session.data.has(SESSION_GIVEME_NOT_HERE)).toBe(false);
    await h.notHere.heard("preprod", "notHere");
    expect(await h.session.get(SESSION_GIVEME_NOT_HERE)).toEqual({ preprod: h.clock.now + NOT_HERE_MS });
    const restarted = new GivemeNotHere(h.session, () => h.clock.now);
    expect(await restarted.notHere("preprod")).toBe(true);
    expect(await restarted.notHere("mainnet")).toBe(false);
    await restarted.heard("preprod", "served");
    expect(await h.session.get(SESSION_GIVEME_NOT_HERE)).toEqual({});
    expect(await new GivemeNotHere(h.session, () => h.clock.now).notHere("preprod")).toBe(false);
  });

  it("asks at the origin of the network's collateral address, not a host of its own", async () => {
    const h = harness("giveme", (network) => `https://collateral.example:8443/${network}/collateral/`);
    await h.service.status("mainnet");
    expect(h.asked.map((a) => a.url)).toEqual(["https://collateral.example:8443/healthz"]);
  });
});

describe("giveme.my's 451, heard where every collateral request goes (Collateral, as sw.ts wires it)", () => {
  const URL_ = "https://www.giveme.my/preprod/collateral/";

  it("turns the line to notHere with no health check, and a later request served turns it back", async () => {
    const h = harness();
    let status = 451;
    const collateral = new Collateral(
      URL_,
      async () => (status === 451 ? Response.json({ detail: "Unavailable For Legal Reasons" }, { status }) : Response.json({ witness: "a1" })),
      (heard) => h.notHere.heard("preprod", heard),
    );
    await expect(collateral.witness("84a4")).rejects.toMatchObject({ notHere: true });
    expect(await h.service.status("preprod")).toBe("notHere");
    expect(h.asked).toHaveLength(0);
    status = 200;
    expect(await collateral.witness("84a4")).toEqual({ witness: "a1" });
    expect(await h.service.status("preprod")).toBe("up");
    expect(h.asked).toHaveLength(1);
  });
});

describe("the worker's giveme-status request", () => {
  it("answers the state for the network the request is on, locked or not, with no keys", async () => {
    const h = harness();
    await h.notHere.heard("preprod", "notHere");
    const ctx = (network: "preprod" | "mainnet") => ({ giveme: h.service, network }) as unknown as Context;
    expect(await handle({ type: "giveme-status" }, ctx("preprod"))).toBe("notHere");
    expect(await handle({ type: "giveme-status" }, ctx("mainnet"))).toBe("up");
    expect(h.asked).toHaveLength(1);
  });

  it("is down, asking nothing, where no service was handed in", async () => {
    expect(await handle({ type: "giveme-status" }, { network: "preprod" } as unknown as Context)).toBe("down");
  });
});
