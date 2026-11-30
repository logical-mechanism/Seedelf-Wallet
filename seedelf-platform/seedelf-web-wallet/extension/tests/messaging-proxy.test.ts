// Seedelf Messaging's proxy on the spending side (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages'
// own context*): the document's life, the key's crossing, a worker's messages, a lock, a trap and the presses. The
// document and its workers are a fake here, which answers each call as the test says; the wallet and its module are
// real, so the key that crosses is the wallet's own.
import { describe, expect, test } from "vitest";

import { WIPE_WAIT_MS, type LifeToken, type ToDocument } from "../src/background/messaging-channel";
import { MessagingProxy, SESSION_LIFE, type ProxyGates, type ProxyHost, type ProxyServer } from "../src/background/messaging-proxy";
import { WalletLocked } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import { loadTestWasm, memoryArea, testWallet } from "./fakes";
import { clock, PASSWORD, phrase } from "./messaging-harness";

const urlOf = (token: LifeToken) => `chrome-extension://x/offscreen.html?life=${token}`;
const passed = (posts: Posted[], kind: string) =>
  posts.filter((p) => p.message.kind === "pass" && p.message.message.kind === kind) as Array<Posted & { message: Extract<ToDocument, { kind: "pass" }> }>;

interface Posted {
  url: string;
  message: ToDocument;
  transfer: Transferable[];
}

async function setup(cross: Partial<Record<NetworkName, boolean>> = { preprod: true }, open: NetworkName[] = ["preprod", "mainnet"]) {
  const wasm = loadTestWasm();
  const t = testWallet({ local: memoryArea(), session: memoryArea(), clock, messagingNetworks: ["preprod", "mainnet"] });
  await t.wallet.create(phrase(12), PASSWORD);
  const posts: Posted[] = [];
  const docs: string[] = [];
  /** How the fake workers answer: a call by its method's name, unless it's held; a wipe, unless wipes are held. */
  const held = { calls: new Set<string>(), wipes: false };
  const presses: unknown[][] = [];
  const served: Array<{ op: string; token: LifeToken }> = [];
  let token: LifeToken | undefined;
  let proxy!: MessagingProxy;
  const host: ProxyHost = {
    async create(url) {
      docs.push(url);
    },
    async close() {
      docs.length = 0;
    },
    async documents() {
      return [...docs];
    },
    async post(url, message, transfer) {
      if (!docs.includes(url)) return false;
      posts.push({ url, message, transfer });
      if (message.kind !== "pass") return true;
      const inner = message.message;
      const life = new URL(url).searchParams.get("life")!;
      if (inner.kind === "call" && !held.calls.has(inner.method)) {
        queueMicrotask(() =>
          void proxy.received({ kind: "result", token: life, network: message.network, id: inner.id, ok: true, value: `${inner.method} done` }, url),
        );
      }
      if (inner.kind === "wipe" && !held.wipes) queueMicrotask(() => void proxy.received({ kind: "wiped", token: life, network: message.network }, url));
      return true;
    },
    urlOf,
  };
  const gates: ProxyGates = {
    migrate: async () => void presses.push(["migrate"]),
    mayCross: async (n) => cross[n] === true,
    pressSwitch: async (n, on) => void presses.push(["press", n, on]),
    turnOn: async (n, pair, on) => void presses.push(["turnOn", n, pair.name, on]),
    removed: async (n, pair) => void presses.push(["removed", n, pair.name]),
  };
  const server: ProxyServer = {
    setToken: (next) => (token = next),
    serve: async (request, life) => {
      served.push({ op: request.op, token: life });
      return { op: request.op };
    },
    crossed: (e) => ({ name: "Error", message: String(e) }),
  };
  let slept = 0;
  proxy = new MessagingProxy({
    wasm,
    wallet: t.wallet,
    session: t.session,
    gates,
    server,
    host,
    messagingOpen: (n) => open.includes(n),
    random: () => Uint8Array.from({ length: 32 }, (_, i) => i),
    sleep: async (ms) => void (slept += ms),
  });
  return { wasm, t, proxy, posts, docs, held, presses, served, cross, token: () => token, slept: () => slept };
}

describe("the document's life and the key's crossing", () => {
  test("a worker starts with its network's key only where the gates let it cross, and a key crosses once a life", async () => {
    const s = await setup({ preprod: true, mainnet: false });
    expect(await s.proxy.overview("preprod")).toBe("overview done");
    const life = (await s.t.session.get<{ token: string }>(SESSION_LIFE))!.token;
    expect(s.docs).toEqual([urlOf(life)]);
    expect(s.token()).toBe(life);
    const starts = passed(s.posts, "start");
    expect(starts).toHaveLength(1);
    const start = starts[0]!.message.message as Extract<ToDocument, { kind: "pass" }>["message"] & { key?: ArrayBuffer };
    expect(start.token).toBe(life);
    // The wallet's own preprod x_m, in the buffer the post transfers.
    const derived = s.wasm.MessagingKey.fromEntropy(s.wasm.phraseToEntropy(phrase(12)), 0, "preprod");
    expect(Buffer.from(new Uint8Array(start.key!)).toString("hex")).toBe(Buffer.from(s.wasm.messagingKeyBytes(derived)).toString("hex"));
    expect(starts[0]!.transfer).toEqual([start.key]);
    // Mainnet's worker starts with none, and preprod's isn't started or keyed again.
    await s.proxy.overview("mainnet");
    await s.proxy.overview("preprod");
    expect(passed(s.posts, "start").map((p) => [p.message.network, "key" in p.message.message])).toEqual([
      ["preprod", true],
      ["mainnet", false],
    ]);
    expect(passed(s.posts, "key")).toHaveLength(0);
    // Once mainnet's may cross, its key goes once.
    s.cross.mainnet = true;
    await s.proxy.overview("mainnet");
    await s.proxy.overview("mainnet");
    expect(passed(s.posts, "key").map((p) => p.message.network)).toEqual(["mainnet"]);
    expect(s.presses.filter((p) => p[0] === "migrate")).toHaveLength(1);
  });

  test("a network Messages isn't open on gets no key, whatever the gates say", async () => {
    const s = await setup({ preprod: true, mainnet: true }, ["preprod"]);
    await s.proxy.overview("mainnet");
    expect(passed(s.posts, "start").map((p) => "key" in p.message.message)).toEqual([false]);
  });

  test("a document of another life is closed and made again with a new token", async () => {
    const s = await setup();
    s.docs.push(urlOf("ee".repeat(32)));
    await s.proxy.overview("preprod");
    const life = (await s.t.session.get<{ token: string }>(SESSION_LIFE))!.token;
    expect(life).not.toBe("ee".repeat(32));
    expect(s.docs).toEqual([urlOf(life)]);
  });

  test("locked, nothing starts: no document, no key", async () => {
    const s = await setup();
    await s.t.wallet.lock();
    await expect(s.proxy.overview("preprod")).rejects.toBeInstanceOf(WalletLocked);
    expect(s.docs).toEqual([]);
    expect(s.posts).toEqual([]);
  });
});

describe("what a worker sends", () => {
  test("only this life's document's messages count: another token or another source is dropped unanswered", async () => {
    const s = await setup();
    await s.proxy.overview("preprod");
    const life = (await s.t.session.get<{ token: string }>(SESSION_LIFE))!.token;
    const request = { kind: "request", network: "preprod", id: 5, op: "ticks", args: {} } as const;
    await s.proxy.received({ ...request, token: "ef".repeat(32) }, urlOf(life));
    await s.proxy.received({ ...request, token: life }, "chrome-extension://x/index.html");
    await s.proxy.received({ ...request, token: life, op: "exportEntropy" }, urlOf(life));
    expect(s.served).toEqual([]);
    await s.proxy.received({ ...request, token: life }, urlOf(life));
    expect(s.served).toEqual([{ op: "ticks", token: life }]);
    const answers = passed(s.posts, "answer");
    expect(answers.map((a) => a.message.message)).toEqual([{ kind: "answer", token: life, id: 5, ok: true, value: { op: "ticks" } }]);
  });
});

describe("a lock and a trap", () => {
  test("a lock asks each worker to wipe, waits at most its bound, and closes the document whatever they answered", async () => {
    const s = await setup({ preprod: true, mainnet: true });
    await s.proxy.overview("preprod");
    await s.proxy.overview("mainnet");
    s.held.wipes = true;
    s.held.calls.add("thread");
    const waiting = s.proxy.thread("preprod", "c1");
    await s.t.wallet.lock();
    await s.proxy.locked();
    expect(passed(s.posts, "wipe").map((p) => p.message.network).sort()).toEqual(["mainnet", "preprod"]);
    expect(s.slept()).toBe(WIPE_WAIT_MS);
    expect(s.docs).toEqual([]);
    expect(s.token()).toBeUndefined();
    await expect(waiting).rejects.toBeInstanceOf(WalletLocked);
  });

  test("a lock whose workers answer doesn't wait out the bound's whole length for nothing", async () => {
    const s = await setup();
    await s.proxy.overview("preprod");
    await s.t.wallet.lock();
    await s.proxy.locked();
    expect(passed(s.posts, "wipe")).toHaveLength(1);
    expect(s.docs).toEqual([]);
  });

  test("a worker that trapped is ended alone, its calls refused, and the next call starts it again", async () => {
    const s = await setup({ preprod: true, mainnet: true });
    await s.proxy.overview("preprod");
    await s.proxy.overview("mainnet");
    s.held.calls.add("thread");
    const preprodCall = s.proxy.thread("preprod", "c1");
    const mainnetCall = s.proxy.thread("mainnet", "c2");
    const life = (await s.t.session.get<{ token: string }>(SESSION_LIFE))!.token;
    await s.proxy.received({ kind: "trapped", token: life, network: "preprod" }, urlOf(life));
    expect(s.posts.filter((p) => p.message.kind === "end").map((p) => (p.message as { network: string }).network)).toEqual(["preprod"]);
    await expect(preprodCall).rejects.toThrow();
    // Mainnet's call still waits; the wallet stays unlocked.
    expect(await s.t.wallet.state()).toBe("unlocked");
    s.held.calls.delete("thread");
    await s.proxy.overview("preprod");
    expect(passed(s.posts, "start").map((p) => p.message.network)).toEqual(["preprod", "mainnet", "preprod"]);
    void mainnetCall.catch(() => undefined);
  });
});

describe("the presses go to the gates first", () => {
  test("a switch's press is recorded before it's forwarded; a closed network's turn-on is refused before anything", async () => {
    const s = await setup({ preprod: true }, ["preprod"]);
    await expect(s.proxy.switch("mainnet", true)).rejects.toThrow();
    expect(s.presses).toEqual([]);
    expect(s.posts).toEqual([]);
    await s.proxy.switch("preprod", true);
    const order = [...s.presses.map((p) => p[0]), ...passed(s.posts, "call").map((p) => (p.message.message as { method: string }).method)];
    expect(s.presses).toContainEqual(["press", "preprod", true]);
    expect(order.indexOf("press")).toBeLessThan(order.indexOf("switch"));
  });

  test("a Seedelf's turn-on and its removal are recorded before they're forwarded", async () => {
    const s = await setup();
    const register = { generator: "aa".repeat(48), publicValue: "bb".repeat(48) };
    await s.proxy.answerAt("preprod", "5eed0e1f00", register, true);
    await s.proxy.seedelfRemoved("preprod", "5eed0e1f00", register);
    expect(s.presses.filter((p) => p[0] !== "migrate")).toEqual([
      ["turnOn", "preprod", "5eed0e1f00", true],
      ["removed", "preprod", "5eed0e1f00"],
    ]);
    expect(passed(s.posts, "call").map((p) => (p.message.message as { method: string }).method)).toEqual(["answerAt", "seedelfRemoved"]);
  });
});
