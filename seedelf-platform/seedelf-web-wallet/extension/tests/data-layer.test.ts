// The data layer's fallback (chunk 26b, Step 2): mainnet reads and submits go
// to the wallet's own server first, and each part to Koios on its own when it
// can't answer, for 5 minutes. A call that fails runs again from its start on
// Koios, so a paged read never mixes the two.
import { describe, expect, it } from "vitest";

import {
  chainClient,
  dataCost,
  DataLayerKoios,
  DataParts,
  DOWN_MS,
  SESSION_DATA_DOWN,
  type DataDeps,
} from "../src/background/data-layer";
import { Koios, KoiosBusyError, RateLimit, SpentInputError, SpentMaybeSentError } from "../src/background/koios";
import { memoryArea } from "./fakes";

const DATA = "https://data.test";
const KOIOS = "https://api.koios.rest";
const TX = "ab".repeat(32);

type Answer = Response | (() => Response) | "unreachable" | "timeout";

/** Two servers on one fetch: the data layer answers what each path is told to, Koios answers every read. */
function servers() {
  const calls: Array<{ host: string; path: string; query: string }> = [];
  const data = new Map<string, Answer>();
  const koios = new Map<string, Answer>();
  const fetch = async (url: string) => {
    const u = new URL(url);
    const host = u.origin;
    const path = u.pathname.split("/").pop()!;
    calls.push({ host, path, query: u.searchParams.toString() });
    const answer = (host === DATA ? data : koios).get(path) ?? Response.json([{ abs_slot: host === DATA ? 1 : 2 }]);
    if (answer === "unreachable") throw new TypeError("Failed to fetch");
    if (answer === "timeout") throw new DOMException("signal timed out", "TimeoutError");
    return typeof answer === "function" ? answer() : answer.clone();
  };
  return { calls, data, koios, fetch, hosts: () => calls.map((c) => c.host) };
}

function client(s: ReturnType<typeof servers>, opts: Partial<DataDeps> = {}) {
  const clock = { now: 1_800_000_000_000 };
  const session = memoryArea();
  const prefs = { koiosOnly: false };
  const deps: DataDeps = {
    koiosOnly: async () => prefs.koiosOnly,
    parts: new DataParts(session, () => clock.now),
    fetch: s.fetch,
    sleep: async () => undefined,
    limits: {},
    ...opts,
  };
  const make = chainClient(deps, (n) => (n === "mainnet" ? DATA : undefined));
  return { make, clock, session, prefs, deps };
}

const error = (status: number, words: string, headers: Record<string, string> = {}) =>
  Response.json({ error: words }, { status, headers });

describe("the data layer's client", () => {
  it("is plain Koios on preprod, and the data layer's wrapper on mainnet", async () => {
    const s = servers();
    const { make } = client(s);
    expect(make("preprod")).not.toBeInstanceOf(DataLayerKoios);
    expect(await make("preprod").tipSlot()).toBe(2);
    expect(make("mainnet")).toBeInstanceOf(DataLayerKoios);
    expect(await make("mainnet").tipSlot()).toBe(1);
    expect(s.calls.map((c) => [new URL(c.host).host, c.path])).toEqual([
      ["preprod.koios.rest", "tip"],
      ["data.test", "tip"],
    ]);
  });

  it("asks the data layer the very request it asks Koios, under /api/v1", async () => {
    const urls: string[] = [];
    const fetch = async (url: string) => {
      urls.push(url);
      return Response.json([]);
    };
    const { make } = client({ ...servers(), fetch } as never);
    await make("mainnet").poolList();
    await new Koios(`${KOIOS}/api/v1`, fetch).poolList();
    expect(urls[0]!.replace(DATA, KOIOS)).toBe(urls[1]);
  });

  it("reads Koios alone with the switch on, read at each request", async () => {
    const s = servers();
    const { make, prefs } = client(s);
    const koios = make("mainnet");
    prefs.koiosOnly = true;
    expect(await koios.tipSlot()).toBe(2);
    prefs.koiosOnly = false;
    expect(await koios.tipSlot()).toBe(1);
    expect(s.hosts()).toEqual([KOIOS, DATA]);
  });

  const triggers: Array<[string, Answer]> = [
    ["no answer", "unreachable"],
    ["a timeout", "timeout"],
    ["a 500", new Response("oops", { status: 500 })],
    ["a 502", new Response("", { status: 502 })],
    ["a 503", error(503, "unavailable", { "retry-after": "30" })],
    ["a 403: an origin the API doesn't know", error(403, "forbidden")],
    ["a 400 for a request the API doesn't take", error(400, "not a request Seedelf Wallet makes")],
    ["an answer that isn't JSON", new Response("<html>", { status: 200 })],
  ];

  it.each(triggers)("sends a read to Koios on %s, and the public side with it for 5 minutes", async (_, answer) => {
    const s = servers();
    s.data.set("tip", answer);
    const { make, clock } = client(s);
    expect(await make("mainnet").tipSlot()).toBe(2);
    expect(s.hosts()).toEqual([DATA, KOIOS]);
    // Down: straight to Koios, without asking the data layer first.
    clock.now += DOWN_MS - 1;
    expect(await make("mainnet").tipSlot()).toBe(2);
    expect(s.hosts()).toEqual([DATA, KOIOS, KOIOS]);
    // Then the data layer again.
    s.data.delete("tip");
    clock.now += 1;
    expect(await make("mainnet").tipSlot()).toBe(1);
    expect(s.hosts()).toEqual([DATA, KOIOS, KOIOS, DATA]);
  });

  it("holds a 429's Retry-After when it's longer than 5 minutes", async () => {
    const s = servers();
    s.data.set("tip", error(429, "slow down", { "retry-after": "600" }));
    const { make, clock, session } = client(s);
    await make("mainnet").tipSlot();
    s.data.delete("tip");
    clock.now += DOWN_MS + 1;
    await make("mainnet").tipSlot();
    expect(s.hosts()).toEqual([DATA, KOIOS, KOIOS]);
    expect(await session.get(SESSION_DATA_DOWN)).toEqual({ public: 1_800_000_000_000 + 600_000 });
    clock.now += 600_000;
    await make("mainnet").tipSlot();
    expect(s.hosts().at(-1)).toBe(DATA);
  });

  it("holds a 451 for its hour: the data layer isn't offered in this device's place, so Koios answers meanwhile", async () => {
    const s = servers();
    s.data.set("tip", error(451, "not available in your region", { "retry-after": "3600" }));
    const { make, clock, session } = client(s);
    await make("mainnet").tipSlot();
    clock.now += DOWN_MS + 1;
    await make("mainnet").tipSlot();
    expect(s.hosts()).toEqual([DATA, KOIOS, KOIOS]);
    expect(await session.get(SESSION_DATA_DOWN)).toEqual({ public: 1_800_000_000_000 + 3_600_000 });
  });

  it("sends one too large for this server to Koios for that call alone", async () => {
    const s = servers();
    s.data.set("credential_utxos", error(503, "too large for this server"));
    const { make } = client(s);
    expect(await make("mainnet").credentialUtxos(["aa".repeat(28)])).toMatchObject([{ abs_slot: 2 }]);
    expect(await make("mainnet").tipSlot()).toBe(1);
    expect(s.hosts()).toEqual([DATA, KOIOS, DATA]);
  });

  it("reads a paged answer again from its first page on Koios, never mixing the two", async () => {
    const s = servers();
    const row = (i: number) => ({ tx_hash: i.toString(16).padStart(64, "0"), tx_index: 0, inline_datum: null });
    let page = 0;
    s.data.set("credential_utxos", () => (page++ === 0 ? Response.json(Array.from({ length: 1000 }, (_, i) => row(i))) : new Response("", { status: 504 })));
    s.koios.set("credential_utxos", Response.json([row(7)]));
    const { make } = client(s);
    const rows = await make("mainnet").credentialUtxos(["aa".repeat(28)]);
    expect(rows.map((r) => r.tx_hash)).toEqual([row(7).tx_hash]);
    const asked = s.calls.filter((c) => c.path === "credential_utxos");
    expect(asked.map((c) => c.host)).toEqual([DATA, DATA, KOIOS]);
    // Koios's from the start: no `or=` past a page the data layer gave.
    expect(asked[2]!.query).not.toContain("or=");
  });

  it("reads a rewards history's every page on the data layer, or all of it again on Koios (chunk 30)", async () => {
    const reward = (epoch: number) => ({ earned_epoch: epoch - 2, spendable_epoch: epoch, amount: "1000000", type: "member", pool_id_bech32: "pool1x" });
    // Oldest first, as the wallet asks: what db-sync adds while it's read lands on the last page (1.5.0's release
    // review, C24).
    const page = (from: number, length: number) => Response.json(Array.from({ length }, (_, i) => reward(from + i)));
    const STAKE = "stake1u9c0yhlklkdd7vcwkvv2cjrgnw48y82jmm2ulk3vxe2qupsv2va8g";

    const s = servers();
    let pages = 0;
    s.data.set("account_reward_history", () => (pages++ === 0 ? page(1001, 1000) : page(2001, 3)));
    const { make } = client(s);
    // Every page's, newest first.
    expect((await make("mainnet").rewardHistory(STAKE)).map((r) => r.spendable_epoch)).toEqual(
      Array.from({ length: 1003 }, (_, i) => 2003 - i),
    );
    const asked = s.calls.filter((c) => c.path === "account_reward_history");
    expect(asked.map((c) => [c.host, new URLSearchParams(c.query).get("offset")])).toEqual([
      [DATA, "0"],
      [DATA, "1000"],
    ]);
    // The one order the data layer takes.
    expect(new URLSearchParams(asked[0]!.query).get("order")).toBe(
      "spendable_epoch.asc,earned_epoch.asc,type.asc,pool_id_bech32.asc,amount.asc",
    );

    // A page that fails sends the whole read to Koios, from its first page.
    const later = servers();
    let tries = 0;
    later.data.set("account_reward_history", () => (tries++ === 0 ? page(1001, 1000) : new Response("", { status: 504 })));
    later.koios.set("account_reward_history", page(6, 2));
    const { make: again } = client(later);
    expect((await again("mainnet").rewardHistory(STAKE)).map((r) => r.spendable_epoch)).toEqual([7, 6]);
    expect(later.calls.filter((c) => c.path === "account_reward_history").map((c) => c.host)).toEqual([DATA, DATA, KOIOS]);
  });

  it("reads a delegation history's every page on the data layer, or all of it again on Koios (chunk 36)", async () => {
    const update = (slot: number) => ({ action_type: "delegation_pool", tx_hash: TX, epoch_no: 500, absolute_slot: slot, block_time: slot });
    // Oldest first, as the wallet asks: a certificate landing while it's read is on the last page.
    const page = (from: number, length: number) => Response.json(Array.from({ length }, (_, i) => update(from + i)));
    const STAKE = "stake1u9c0yhlklkdd7vcwkvv2cjrgnw48y82jmm2ulk3vxe2qupsv2va8g";

    const s = servers();
    let pages = 0;
    s.data.set("account_update_history", () => (pages++ === 0 ? page(1001, 1000) : page(2001, 3)));
    const { make } = client(s);
    // Every page's, newest first.
    expect((await make("mainnet").delegationHistory(STAKE)).map((r) => r.absolute_slot)).toEqual(
      Array.from({ length: 1003 }, (_, i) => 2003 - i),
    );
    const asked = s.calls.filter((c) => c.path === "account_update_history");
    expect(asked.map((c) => [c.host, new URLSearchParams(c.query).get("offset")])).toEqual([
      [DATA, "0"],
      [DATA, "1000"],
    ]);
    // The one request the data layer takes: no withdrawals, oldest first.
    expect(Object.fromEntries(new URLSearchParams(asked[0]!.query))).toEqual({
      select: "action_type,tx_hash,epoch_no,absolute_slot,block_time",
      action_type: "neq.withdrawal",
      order: "absolute_slot.asc,tx_hash.asc,action_type.asc",
      offset: "0",
      limit: "1000",
    });
    expect(dataCost("account_update_history")).toBe(4);

    // A page that fails sends the whole read to Koios, from its first page.
    const later = servers();
    let tries = 0;
    later.data.set("account_update_history", () => (tries++ === 0 ? page(1001, 1000) : new Response("", { status: 504 })));
    later.koios.set("account_update_history", page(6, 2));
    const { make: again } = client(later);
    expect((await again("mainnet").delegationHistory(STAKE)).map((r) => r.absolute_slot)).toEqual([7, 6]);
    expect(later.calls.filter((c) => c.path === "account_update_history").map((c) => c.host)).toEqual([DATA, DATA, KOIOS]);
  });

  it("reads a pool's recent epochs on the data layer, or on Koios when it fails (chunk 37)", async () => {
    const POOL = "pool1z5uqdk7dzdxaae5633fqfcu2eqzy3a3rgtuvy087fdld7yws0xt";
    const epochs = (from: number) =>
      Response.json(Array.from({ length: 18 }, (_, i) => ({ epoch_no: from - i, active_stake: "1", block_cnt: 1, deleg_rewards: "0" })));
    const s = servers();
    s.data.set("pool_history", epochs(659));
    const { make } = client(s);
    expect((await make("mainnet").poolHistory(POOL)).map((r) => r.epoch_no)[0]).toBe(659);
    const asked = s.calls.filter((c) => c.path === "pool_history");
    expect(asked.map((c) => c.host)).toEqual([DATA]);
    // The one request the data layer takes, in its order: a GET, the pool first.
    expect([...new URLSearchParams(asked[0]!.query)]).toEqual([
      ["_pool_bech32", POOL],
      ["select", "epoch_no,active_stake,block_cnt,deleg_rewards"],
      ["order", "epoch_no.desc"],
      ["limit", "18"],
    ]);
    expect(dataCost("pool_history")).toBe(4);

    const later = servers();
    later.data.set("pool_history", new Response("", { status: 404 }));
    later.koios.set("pool_history", epochs(658));
    const { make: again } = client(later);
    expect((await again("mainnet").poolHistory(POOL)).map((r) => r.epoch_no)[0]).toBe(658);
    expect(later.calls.filter((c) => c.path === "pool_history").map((c) => c.host)).toEqual([DATA, KOIOS]);
  });

  it("keeps each part apart, and a part's hold across a worker's restart", async () => {
    const s = servers();
    s.data.set("tip", "unreachable");
    const { make, clock, session, deps } = client(s);
    await make("mainnet").tipSlot();
    // Submits still go to the data layer.
    s.data.set("submittx", Response.json(TX, { status: 202 }));
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    expect(s.calls.at(-1)).toMatchObject({ host: DATA, path: "submittx" });
    // A new worker reads the hold back.
    const again = chainClient({ ...deps, parts: new DataParts(session, () => clock.now) }, () => DATA);
    s.data.delete("tip");
    expect(await again("mainnet").tipSlot()).toBe(2);
  });

  it("says which parts are on Koios, and until when, for Settings' status line", async () => {
    const s = servers();
    s.data.set("tip", "unreachable");
    const { make, clock, session, deps } = client(s);
    expect(await deps.parts.held()).toEqual({});
    await make("mainnet").tipSlot();
    expect(await deps.parts.held()).toEqual({ public: clock.now + DOWN_MS });
    // A worker Chrome restarted says the same.
    expect(await new DataParts(session, () => clock.now).held()).toEqual({ public: clock.now + DOWN_MS });
    // Once the hold is over, the next request goes to the data layer, and the line says so.
    clock.now += DOWN_MS;
    expect(await deps.parts.held()).toEqual({});
  });
});

describe("a submit through the data layer", () => {
  const sent = (s: ReturnType<typeof servers>) => s.calls.filter((c) => c.path === "submittx").map((c) => c.host);

  it.each([
    ["a 429", error(429, "slow down", { "retry-after": "5" })],
    ["a 503 at the in-flight cap", error(503, "busy", { "retry-after": "30" })],
    ["a 403", error(403, "forbidden")],
    ["a 413", error(413, "too large")],
    // The API's body limit answers before anything is read, in plain text.
    ["a 413 in plain text", new Response("Failed to buffer the request body: length limit exceeded", { status: 413 })],
    ["a 415 in plain text", new Response("Expected request with `Content-Type: application/cbor`", { status: 415 })],
    // Not offered in this device's place (seedelf-data's geo.rs): refused at the edge, before the node.
    ["a 451", error(451, "not available in your region", { "retry-after": "3600" })],
    ["no connection at all", "unreachable" as const],
  ])("goes straight to Koios on %s: it can't have reached the node", async (_, answer) => {
    const s = servers();
    s.data.set("submittx", answer);
    s.koios.set("submittx", Response.json(TX, { status: 202 }));
    const { make } = client(s);
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    expect(sent(s)).toEqual([DATA, KOIOS]);
    // And the submit part stays on Koios.
    await make("mainnet").submitTx(new Uint8Array([1]));
    expect(sent(s)).toEqual([DATA, KOIOS, KOIOS]);
  });

  it.each([
    ["a 502", error(502, "unreachable")],
    ["a 504", error(504, "timed out")],
    ["a timeout once it went out", "timeout" as const],
  ])("is maybe sent on %s, and asks Koios nothing yet", async (_, answer) => {
    const s = servers();
    s.data.set("submittx", answer);
    const { make } = client(s);
    const e = await make("mainnet").submitTx(new Uint8Array([1])).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(KoiosBusyError);
    expect((e as KoiosBusyError).maybeSent).toBe(true);
    expect(sent(s)).toEqual([DATA]);
    // Sent again later (pending.ts), it goes through Koios while the part is down: the same transaction.
    s.koios.set("submittx", Response.json(TX, { status: 202 }));
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    expect(sent(s)).toEqual([DATA, KOIOS]);
  });

  it("holds only the submit part on its 429, never the reads and the private index that share its limit", async () => {
    // Koios's 429 holds every request for its cooldown; the data layer's submit part goes to Koios instead, and a
    // hold on the shared limit made Home's reads wait it out (the release review).
    let now = 0;
    const waits: number[] = [];
    const data = new RateLimit(80, 10_000, () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    const s = servers();
    s.data.set("submittx", error(429, "slow down", { "retry-after": "30" }));
    s.koios.set("submittx", Response.json(TX, { status: 202 }));
    const { make } = client(s, { limits: { data } });
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    await make("mainnet").tipSlot();
    expect(waits).toEqual([]);
    expect(s.calls.find((c) => c.path === "tip")?.host).toBe(DATA);
  });

  it("is maybe sent when Koios calls spent what a lost connection may have sent", async () => {
    const s = servers();
    s.data.set("submittx", "unreachable");
    s.koios.set("submittx", new Response('"BadInputsUTxO"', { status: 400 }));
    const { make } = client(s);
    const e = await make("mainnet").submitTx(new Uint8Array([1])).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(KoiosBusyError);
    expect((e as KoiosBusyError).maybeSent).toBe(true);
    // Worth the mempool check a refusal as spent gets (pending.ts).
    expect(e).toBeInstanceOf(SpentMaybeSentError);
  });

  it.each([
    ["a 429", () => error(429, "slow down", { "retry-after": "5" })],
    ["a 5xx", () => error(502, "bad gateway")],
    ["its node down", () => new Response('"TxSubmitConnectionError"', { status: 500 })],
    // A gateway's own 4xx page isn't the node refusing the transaction (the 26b review).
    ["its gateway's own page", () => new Response("<html><body><h1>403 Forbidden</h1></body></html>", { status: 403, headers: { "content-type": "text/html" } })],
    ["no answer either", "unreachable" as const],
  ])("is maybe sent when Koios answers %s after a lost connection: that says nothing of the first try", async (_, answer) => {
    const s = servers();
    s.data.set("submittx", "unreachable");
    s.koios.set("submittx", answer);
    const { make } = client(s);
    const e = await make("mainnet").submitTx(new Uint8Array([1])).catch((e: unknown) => e);
    expect(e).toBeInstanceOf(KoiosBusyError);
    expect((e as KoiosBusyError).maybeSent).toBe(true);
  });

  it("keeps the node's refusal of the transaction itself after a lost connection", async () => {
    const s = servers();
    s.data.set("submittx", "unreachable");
    s.koios.set("submittx", new Response('"FeeTooSmallUTxO"', { status: 400 }));
    const { make } = client(s);
    const e = await make("mainnet").submitTx(new Uint8Array([1])).catch((e: unknown) => e);
    expect(e).not.toBeInstanceOf(KoiosBusyError);
  });

  it("keeps Koios's refusal as it is after a refusal that never reached the node", async () => {
    const s = servers();
    s.data.set("submittx", error(503, "busy"));
    s.koios.set("submittx", new Response('"BadInputsUTxO"', { status: 400 }));
    const { make } = client(s);
    await expect(make("mainnet").submitTx(new Uint8Array([1]))).rejects.toBeInstanceOf(SpentInputError);
  });

  it("takes the node's own refusal through the data layer as Koios's would be, and stays up", async () => {
    const s = servers();
    s.data.set("submittx", new Response('{"tag":"TxSubmitFail","contents":"BadInputsUTxO"}', { status: 400 }));
    const { make } = client(s);
    await expect(make("mainnet").submitTx(new Uint8Array([1]))).rejects.toBeInstanceOf(SpentInputError);
    s.data.set("submittx", Response.json(TX, { status: 202 }));
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    expect(sent(s)).toEqual([DATA, DATA]);
  });

  it("evaluates on the data layer, Ogmios's refusal included, and on Koios when its answer isn't Ogmios's", async () => {
    const s = servers();
    const refusal = { jsonrpc: "2.0", error: { code: 3010, message: "script failed" } };
    s.data.set("ogmios", Response.json(refusal, { status: 400 }));
    const { make } = client(s);
    expect(await make("mainnet").evaluate("00")).toEqual(refusal);
    s.data.set("ogmios", error(400, "not a request Seedelf Wallet makes"));
    s.koios.set("ogmios", Response.json({ jsonrpc: "2.0", result: [] }));
    expect(await make("mainnet").evaluate("00")).toEqual({ jsonrpc: "2.0", result: [] });
    expect(s.calls.filter((c) => c.path === "ogmios").map((c) => c.host)).toEqual([DATA, DATA, KOIOS]);
  });

  // 1.11.0's release review (res#4): a submit the data layer's name answers 2xx with no transaction's hash (a parked page on a
  // lapsed name, JSON of someone else's) may have gone, so it stays maybe sent, never refused; but what answered isn't
  // the data layer, and the resend went back to it every time, never to Koios. The submit part goes to Koios now.
  it.each([
    ["a parked page", () => new Response("<html><body>This domain is for sale</body></html>", { status: 200, headers: { "content-type": "text/html" } })],
    ["JSON that isn't a hash", () => Response.json({ ok: true })],
  ])("sends the resend through Koios after %s, the first try kept maybe sent", async (_, answer) => {
    const s = servers();
    s.data.set("submittx", answer);
    s.koios.set("submittx", () => Response.json(TX, { status: 202 }));
    const { make } = client(s);
    const first = await make("mainnet").submitTx(new Uint8Array([1])).catch((e: unknown) => e);
    expect(first).toBeInstanceOf(KoiosBusyError);
    expect((first as KoiosBusyError).maybeSent).toBe(true);
    // pending.ts's resend of the same bytes, or the next Send: Koios.
    expect(await make("mainnet").submitTx(new Uint8Array([1]))).toBe(TX);
    expect(sent(s)).toEqual([DATA, KOIOS]);
  });

  // 1.11.0's release review (geo#1): an evaluation's 451 held the submit part for DOWN_MS alone, where a submit's holds it the
  // hour its Retry-After asks, so every private spend asked the data layer again five minutes on, to be turned away.
  it("holds the submit part for an evaluation's 451 the hour it asks, as a submit's, and asks the data layer nothing in it", async () => {
    const s = servers();
    // The edge's refusal of a place it isn't offered in (seedelf-data's edge).
    s.data.set("ogmios", error(451, "not available in your region", { "retry-after": "3600" }));
    s.koios.set("ogmios", Response.json({ jsonrpc: "2.0", result: [] }));
    const { make, clock, session } = client(s);
    const start = clock.now;
    expect(await make("mainnet").evaluate("00")).toEqual({ jsonrpc: "2.0", result: [] });
    expect(await session.get(SESSION_DATA_DOWN)).toEqual({ submit: start + 3_600_000 });
    // Past DOWN_MS, inside the hour: Koios, the data layer not asked first.
    clock.now += DOWN_MS + 1;
    await make("mainnet").evaluate("00");
    expect(s.calls.filter((c) => c.path === "ogmios").map((c) => c.host)).toEqual([DATA, KOIOS, KOIOS]);
  });
});

describe("the data layer's limits", () => {
  it("routes every call Koios answers: none is left to reach Koios by itself", () => {
    const own = (proto: object) => Object.getOwnPropertyNames(proto).filter((n) => n !== "constructor");
    const internal = new Set(["paged", "post", "request", "send"]);
    const routed = new Set(own(DataLayerKoios.prototype));
    expect(own(Koios.prototype).filter((n) => !internal.has(n) && !routed.has(n))).toEqual([]);
  });

  it("weighs each route as the edge does", () => {
    expect(["tip", "epoch_params", "totals", "pool_list", "proposal_list", "contract/snapshot"].map(dataCost)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(["credential_utxos", "tx_info", "pool_info", "tx_status", "account_reward_history"].map(dataCost)).toEqual([4, 4, 4, 4, 4]);
    expect(["submittx", "ogmios"].map(dataCost)).toEqual([10, 10]);
  });

  it("lets a window's units through, then waits", async () => {
    let now = 0;
    const waits: number[] = [];
    const limit = new RateLimit(10, 1_000, () => now, async (ms) => {
      waits.push(ms);
      now += ms;
    });
    await limit.take(4);
    await limit.take(4);
    expect(waits).toEqual([]);
    await limit.take(4);
    expect(waits).toEqual([1_000]);
    // One that costs more than a window still goes, alone.
    await limit.take(20);
    expect(waits).toEqual([1_000, 1_000]);
  });
});
