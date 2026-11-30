// The channel's server (chunk 56's 56c; joint-security.md §4.4): every request of Messages' worker read as a
// stranger's. Each test here is one of its rules, and fails without it: a certificate only for a pair the spending
// side's own view holds and its own turn-ons hold; no register, point or bytes taken from a request; storage only in
// the worker's own network's families, under Messages' ceiling and the area's reserve; a switch never set by a worker;
// and the life's token looked at in the turn of the wallet's queue the request runs in, so a request of another life,
// or one asked before a lock, never lands. Over a real Wallet, its store and the real WebAssembly module.
import { describe, expect, it } from "vitest";

import type { RegisterHex } from "../src/background/chain";
import { type ChannelOp, MESSAGES_SESSION_PREFIX, SESSION_VALUE_MOST } from "../src/background/messaging-channel";
import { MessagingGates, type SeedelfPair } from "../src/background/messaging-gates";
import {
  ChannelRefused,
  type ChannelRequest,
  crossedFrom,
  MessagingServer,
  type ServerDeps,
  SESSION_KEYS_MOST,
} from "../src/background/messaging-server";
import { MessagingFull, StorageFailed } from "../src/background/messaging";
import { forgetRegisters, mintedAt, rememberMint, removedHere } from "../src/background/minted-by";
import { PreferencesService } from "../src/background/preferences";
import { PRIVATE_PREFIX, PrivateStore, UnreadableRecordError } from "../src/background/private-store";
import { VAULT_KEY } from "../src/background/vault";
import { NotAdmitted, SESSION_ENTROPY, SESSION_UNLOCKED_AT, type Wallet, WalletLocked } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import { loadTestWasm, memoryArea, type MemoryArea, testWallet } from "./fakes";

const PASSWORD = "correct horse battery";
const BOTH: readonly NetworkName[] = ["preprod", "mainnet"];
const TOKEN = "a1".repeat(32);
const MAINNET_TOKEN = "b2".repeat(32);
const OTHER = "c3".repeat(32);
const ALICE = "5eed0e1f00616c696365";
const BOB = "5eed0e1f00626f62";
const CONVERSATION_ID = "0123456789abcdef0123456789abcdef";

/** Another register of `wallet`'s Seedelf key: what a Seedelf's datum holds. */
async function rerandomized(wallet: Wallet): Promise<RegisterHex> {
  const wasm = loadTestWasm();
  return wallet.withKeys((keys) => {
    const base = keys.seedelf.baseRegister();
    const r = wasm.rerandomize(base);
    base.free();
    try {
      return { generator: r.generator, publicValue: r.publicValue };
    } finally {
      r.free();
    }
  });
}

/** chrome.storage.local.getBytesInUse over the in-memory area: each key's bytes and its value's JSON. */
function bytesInUse(area: MemoryArea, keys: string[] | null): number {
  const utf8 = (s: string) => new TextEncoder().encode(s).length;
  return (keys ?? [...area.data.keys()]).reduce((sum, k) => sum + (area.data.has(k) ? utf8(k) + utf8(area.data.get(k) as string) : 0), 0);
}

async function setup(options: Partial<ServerDeps> = {}) {
  const t = testWallet({ local: memoryArea(), session: memoryArea(), clock: { now: 1_800_000_000_000 }, messagingNetworks: BOTH });
  await t.wallet.create(loadTestWasm().generatePhrase(), PASSWORD);
  const store = new PrivateStore({ wallet: t.wallet, local: t.local });
  const preferences = new PreferencesService(t.local, BOTH);
  const gates = new MessagingGates({ store, local: t.local, preferences });
  const register = await rerandomized(t.wallet);
  const world = {
    /** Each network's kept view of the wallet's Seedelfs, as the spending side holds it. */
    views: { preprod: [{ name: ALICE, register }], mainnet: [{ name: ALICE, register }] } as Record<NetworkName, SeedelfPair[] | undefined>,
    alarm: "off" as "on" | "off",
    changed: [] as NetworkName[],
  };
  const deps: ServerDeps = {
    wasm: loadTestWasm(),
    wallet: t.wallet,
    store,
    local: t.local,
    session: t.session,
    preferences,
    gates,
    // The kept view in its own turn with the request's check, as sw.ts gives it.
    ownSeedelfs: async (n, read, admit) => (read ? world.views[n] : t.wallet.withKeys(() => world.views[n], admit)),
    seedelfRegister: async () => register,
    revealedRegisters: async () => ({ [ALICE]: register }),
    bytesInUse: async (keys) => bytesInUse(t.local, keys),
    ticks: async () => [{ at: 1, lane: true }],
    changed: (n) => void world.changed.push(n),
    alarm: {
      start: async () => void (world.alarm = "on"),
      stop: async () => void (world.alarm = "off"),
    },
    ...options,
  };
  const server = new MessagingServer(deps);
  server.setToken("preprod", TOKEN);
  /** A request of the preprod worker's, or of `network`'s, with `token`; the proxy's own token now `proxy`. */
  const ask = (op: ChannelOp, args: unknown, o: { token?: string; network?: NetworkName; proxy?: string | null } = {}) => {
    const token = o.token ?? (o.network === "mainnet" ? MAINNET_TOKEN : TOKEN);
    const request = { kind: "request", token, network: o.network ?? "preprod", id: 7, op, args } as ChannelRequest;
    return server.serve(request, o.proxy === null ? undefined : (o.proxy ?? token));
  };
  /** Messages on for `network` as the user turned it on, and its Seedelf `name` at `at` turned on. */
  const turnOn = async (network: NetworkName, name = ALICE, at = register) => {
    await preferences.set({ messaging: { [network]: true } as never });
    await gates.turn(network, name, at, true);
  };
  return { ...t, store, preferences, gates, server, register, world, deps, ask, turnOn };
}

/** A sealed record's key, as the area holds it. */
const key = (name: string) => PRIVATE_PREFIX + name;

describe("certify: a certificate by name, from the spending side's own view and turn-ons", () => {
  it("certifies the view's pair for the name, turned on, with the switch on, and the certificate checks", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    const answer = (await s.ask("certify", { name: ALICE })) as { certificate: string; register: RegisterHex };
    expect(answer.register).toEqual(s.register);
    const checked = JSON.parse(loadTestWasm().messagingCheckCertificate(JSON.stringify({ network: "preprod", certificate: answer.certificate })));
    expect(checked.refused).toBeUndefined();
  });

  it("refuses a name the view doesn't hold", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    await s.gates.turn("preprod", BOB, s.register, true);
    expect(await s.ask("certify", { name: BOB })).toEqual({ refused: "not_held" });
  });

  it("refuses a Seedelf never turned on", async () => {
    const s = await setup();
    await s.preferences.set({ messaging: { preprod: true } as never });
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "not_on" });
  });

  it("refuses a pair turned on at another register than the view's", async () => {
    const s = await setup();
    await s.turnOn("preprod", ALICE, await rerandomized(s.wallet));
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "not_on" });
  });

  it("answers no_view while the spending side keeps no view", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    s.world.views.preprod = undefined;
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "no_view" });
  });

  it("refuses with the switch off, the pair turned on", async () => {
    const s = await setup();
    await s.gates.turn("preprod", ALICE, s.register, true);
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "not_on" });
  });

  it("refuses with the switch pressed off and its echo still to come", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    await s.gates.pressSwitch("preprod", false);
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "not_on" });
  });

  it("refuses, as not_made, a pair at a register that isn't the wallet's key's", async () => {
    const s = await setup();
    const stranger = await setup();
    s.world.views.preprod = [{ name: BOB, register: stranger.register }];
    await s.turnOn("preprod", BOB, stranger.register);
    expect(await s.ask("certify", { name: BOB })).toEqual({ refused: "not_made" });
  });

  it("certifies on the worker's own network alone: preprod's turn-on makes nothing for mainnet", async () => {
    const s = await setup();
    s.server.setToken("mainnet", MAINNET_TOKEN);
    await s.turnOn("preprod");
    await s.preferences.set({ messaging: { mainnet: true } as never });
    expect(await s.ask("certify", { name: ALICE }, { network: "mainnet" })).toEqual({ refused: "not_on" });
  });

  it("makes nothing where the turn-ons moved between their read and the certificate's turn", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    const read = s.gates.turnedOnAt.bind(s.gates);
    let first = true;
    s.gates.turnedOnAt = async (network, admit) => {
      const answer = await read(network, admit);
      // The user's turn-off, written between the read and the certificate's turn.
      if (first) {
        first = false;
        await s.gates.turn(network, ALICE, s.register, false);
      }
      return answer;
    };
    expect(await s.ask("certify", { name: ALICE })).toEqual({ refused: "not_on" });
  });

  it("refuses a request carrying a register or a point, before anything runs", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    const point = "ab".repeat(48);
    await expect(s.ask("certify", { name: ALICE, register: s.register })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("certify", { name: ALICE, point })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("seedelfRegister", { name: ALICE, register: s.register })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("ownSeedelfs", { read: false, point })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("rememberRegister", { name: ALICE, register: { ...s.register, point } })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("revealedRegisters", { name: ALICE })).rejects.toBeInstanceOf(ChannelRefused);
  });
});

describe("records: Messages' own families alone, sealed and opened as text", () => {
  it("seals JSON text the store reads as a value, and opens a value the store sealed as its JSON text", async () => {
    const s = await setup();
    const value = { v: 2, handles: { [ALICE]: [s.register] }, note: "é ✓" };
    const { nonce } = (await s.ask("recordSet", { name: "messaging.preprod", json: JSON.stringify(value) })) as { nonce: string };
    expect(await s.store.get("messaging.preprod")).toEqual(value);
    expect(await s.store.sealedAs("messaging.preprod")).toBe(nonce);
    await s.store.set("messagingRead.preprod", value);
    expect(await s.ask("recordGet", { name: "messagingRead.preprod" })).toBe(JSON.stringify(value));
    const sealed = await s.ask("recordSealed", { name: "messagingRead.preprod" });
    expect(await s.ask("recordOpen", { name: "messagingRead.preprod", stored: sealed })).toBe(JSON.stringify(value));
    // Bound to its name: sealed bytes handed back under another of the worker's names don't open.
    await expect(s.ask("recordOpen", { name: "messaging.preprod", stored: sealed })).rejects.toBeInstanceOf(UnreadableRecordError);
    expect(crossedFrom(new UnreadableRecordError("messaging.preprod"))).toMatchObject({ name: "UnreadableRecordError", record: "messaging.preprod" });
  });

  it("refuses every record outside the worker's network's families, and changes none", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    await s.gates.markOwed("preprod");
    await s.store.set("mintedAt.preprod", { [ALICE]: [s.register] });
    await s.store.set("messaging.mainnet", { v: 2 });
    const before = new Map(s.local.data);
    const names = [
      "gateTurnedOn.preprod",
      "gateOwed.preprod",
      "gateMigrated",
      "mintedAt.preprod",
      "mintedBy.preprod",
      "contacts",
      "accounts",
      "vault",
      "../vault",
      "messaging.mainnet",
      "messagingList.mainnet",
      `conversation.mainnet.${CONVERSATION_ID}`,
      "conversation.preprod.not-an-id",
      "messagingNew.preprod",
    ];
    for (const name of names) {
      await expect(s.ask("recordGet", { name }), name).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("recordSealed", { name }), name).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("recordOpen", { name, stored: undefined }), name).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("recordSealedAs", { name }), name).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("recordSet", { name, json: "{}" }), name).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("recordRemove", { name }), name).rejects.toBeInstanceOf(ChannelRefused);
    }
    expect(new Map(s.local.data)).toEqual(before);
    // Its own network's conversations are its own.
    await s.ask("recordSet", { name: `conversation.preprod.${CONVERSATION_ID}`, json: "{}" });
    expect(await s.store.get(`conversation.preprod.${CONVERSATION_ID}`)).toEqual({});
  });

  it("refuses chrome.storage.local keys outside the worker's families, and removes nothing of a list with one", async () => {
    const s = await setup();
    await s.gates.markOwed("preprod");
    const own = key("messagingWithdraw.preprod");
    await s.ask("localSet", { key: own, value: { id: "01" } });
    expect(await s.ask("localGet", { key: own })).toEqual({ id: "01" });
    const before = new Map(s.local.data);
    for (const k of [VAULT_KEY, key("gateOwed.preprod"), key("gateMigrated"), key("mintedAt.preprod"), key("messagingWithdraw.mainnet"), "seedelf.preferences", "messaging.preprod"]) {
      await expect(s.ask("localGet", { key: k }), k).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("localSet", { key: k, value: 1 }), k).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("localRemove", { keys: [k] }), k).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("bytesOf", { key: k }), k).rejects.toBeInstanceOf(ChannelRefused);
    }
    await expect(s.ask("localRemove", { keys: [own, VAULT_KEY] })).rejects.toBeInstanceOf(ChannelRefused);
    for (const prefix of [PRIVATE_PREFIX, key("conversation.mainnet."), key("conversation."), ""]) {
      await expect(s.ask("localKeys", { prefix }), prefix).rejects.toBeInstanceOf(ChannelRefused);
    }
    expect(new Map(s.local.data)).toEqual(before);
  });

  it("lists only its own network's conversations, and counts only Messages' keys", async () => {
    const s = await setup();
    await s.local.set(key(`conversation.preprod.${CONVERSATION_ID}`), { v: 1 });
    await s.local.set(key(`conversation.mainnet.${CONVERSATION_ID}`), { v: 1 });
    await s.local.set(key("conversation.preprod.zz"), { v: 1 });
    expect(await s.ask("localKeys", { prefix: key("conversation.preprod.") })).toEqual([key(`conversation.preprod.${CONVERSATION_ID}`)]);
    expect(await s.ask("bytesOf", { key: key(`conversation.preprod.${CONVERSATION_ID}`) })).toBeGreaterThan(0);
    expect(await s.ask("bytesInUse", {})).toBe(bytesInUse(s.local, null));
  });
});

describe("session storage: Messages' keys, its own network's entry", () => {
  const PAUSED = `${MESSAGES_SESSION_PREFIX}paused`;

  it("merges the worker's own network's entry, keeps the other's, and refuses a write of the other's", async () => {
    const s = await setup();
    await s.session.set(PAUSED, { mainnet: 5 });
    await s.ask("sessionSet", { key: PAUSED, value: { preprod: 7 } });
    expect(await s.session.get(PAUSED)).toEqual({ mainnet: 5, preprod: 7 });
    await expect(s.ask("sessionSet", { key: PAUSED, value: { mainnet: 9 } })).rejects.toBeInstanceOf(ChannelRefused);
    await expect(s.ask("sessionSet", { key: PAUSED, value: { preprod: 1, mainnet: 9 } })).rejects.toBeInstanceOf(ChannelRefused);
    expect(await s.session.get(PAUSED)).toEqual({ mainnet: 5, preprod: 7 });
    // Read back as its own network's entry alone.
    expect(await s.ask("sessionGet", { key: PAUSED })).toEqual({ preprod: 7 });
    // An entry left out is deleted, the other network's kept.
    await s.ask("sessionSet", { key: PAUSED, value: {} });
    expect(await s.session.get(PAUSED)).toEqual({ mainnet: 5 });
    expect(await s.ask("sessionGet", { key: PAUSED })).toEqual({});
  });

  it("refuses session keys outside Messages', and a write of one it may only read", async () => {
    const s = await setup();
    const entropy = await s.session.get(SESSION_ENTROPY);
    expect(typeof (await s.ask("sessionGet", { key: SESSION_UNLOCKED_AT }))).toBe("number");
    for (const k of [SESSION_ENTROPY, "seedelf.lastActivity", "seedelf.messagingX", "seedelf.messaging.", "seedelf.messaging.a.b", "seedelf.sends"]) {
      await expect(s.ask("sessionGet", { key: k }), k).rejects.toBeInstanceOf(ChannelRefused);
      await expect(s.ask("sessionSet", { key: k, value: { preprod: 1 } }), k).rejects.toBeInstanceOf(ChannelRefused);
    }
    await expect(s.ask("sessionSet", { key: SESSION_UNLOCKED_AT, value: { preprod: 1 } })).rejects.toBeInstanceOf(ChannelRefused);
    expect(await s.session.get(SESSION_ENTROPY)).toBe(entropy);
  });

  it("refuses a value that isn't a map of its network, or past its size, and a key past the most", async () => {
    const s = await setup();
    for (const value of [[1], 5, "x", null, new Map([["preprod", 1]])]) {
      await expect(s.ask("sessionSet", { key: PAUSED, value }), String(value)).rejects.toBeInstanceOf(ChannelRefused);
    }
    await expect(s.ask("sessionSet", { key: PAUSED, value: { preprod: "x".repeat(SESSION_VALUE_MOST) } })).rejects.toBeInstanceOf(ChannelRefused);
    for (let i = 0; i < SESSION_KEYS_MOST; i++) await s.ask("sessionSet", { key: `${MESSAGES_SESSION_PREFIX}k${i}`, value: { preprod: i } });
    await expect(s.ask("sessionSet", { key: `${MESSAGES_SESSION_PREFIX}more`, value: { preprod: 1 } })).rejects.toBeInstanceOf(ChannelRefused);
    // One it holds already is written again.
    await s.ask("sessionSet", { key: `${MESSAGES_SESSION_PREFIX}k0`, value: { preprod: 9 } });
    expect(await s.session.get(`${MESSAGES_SESSION_PREFIX}more`)).toBeUndefined();
  });
});

describe("Messages' ceiling and the area's reserve, held by the server", () => {
  it("refuses a record's write past the ceiling, counted over both networks, and nothing is written", async () => {
    const s = await setup({ ceilingBytes: 12_000 });
    // About 5.5 KB as stored each.
    const json = JSON.stringify({ text: "x".repeat(3000) });
    await s.store.set("messaging.mainnet", JSON.parse(json));
    await s.ask("recordSet", { name: "messaging.preprod", json });
    await expect(s.ask("recordSet", { name: "messagingOutbox.preprod", json })).rejects.toBeInstanceOf(MessagingFull);
    expect(s.local.data.has(key("messagingOutbox.preprod"))).toBe(false);
    // A write that doesn't grow what Messages holds goes through, past the ceiling or not.
    s.deps.ceilingBytes = 1_000;
    await s.ask("recordSet", { name: "messaging.preprod", json: JSON.stringify({ text: "y" }) });
    expect(await s.store.get("messaging.preprod")).toEqual({ text: "y" });
    // An unsealed mark grows it too.
    await expect(s.ask("localSet", { key: key("messagingTrap.preprod"), value: "x".repeat(2000) })).rejects.toBeInstanceOf(MessagingFull);
    expect(s.local.data.has(key("messagingTrap.preprod"))).toBe(false);
    // A record far past it isn't even sealed.
    await expect(s.ask("recordSet", { name: "messagingTake.preprod", json: "x".repeat(2000) })).rejects.toBeInstanceOf(MessagingFull);
  });

  it("refuses a write that leaves the area less than its reserve, the wallet's other records counted", async () => {
    const s = await setup();
    const used = bytesInUse(s.local, null);
    s.deps.quotaBytes = used + 4_000;
    s.deps.reserveBytes = 2_000;
    // The wallet's own record, outside Messages: within the ceiling, but the area's reserve is what it takes.
    await expect(s.ask("recordSet", { name: "messaging.preprod", json: JSON.stringify({ text: "x".repeat(3000) }) })).rejects.toBeInstanceOf(MessagingFull);
    await s.ask("recordSet", { name: "messaging.preprod", json: "{}" });
    await expect(s.ask("localSet", { key: key("messagingWithdraw.preprod"), value: { id: "x".repeat(2000) } })).rejects.toBeInstanceOf(MessagingFull);
    expect(s.local.data.has(key("messagingWithdraw.preprod"))).toBe(false);
  });

  it("refuses where the area can't be counted, and crosses a failed write as StorageFailed", async () => {
    const s = await setup({ bytesInUse: async () => Promise.reject(new Error("no count")) });
    await expect(s.ask("recordSet", { name: "messaging.preprod", json: "{}" })).rejects.toBeInstanceOf(StorageFailed);
    expect(crossedFrom(new StorageFailed("x")).name).toBe("StorageFailed");
    expect(crossedFrom(new MessagingFull()).name).toBe("MessagingFull");
    expect(crossedFrom(new ChannelRefused("x")).name).toBe("Refused");
  });
});

describe("switchEcho: a worker never sets a switch", () => {
  it("refuses an echo that disagrees with the switch as written, and writes nothing", async () => {
    const s = await setup();
    await expect(s.ask("switchEcho", { on: true })).rejects.toBeInstanceOf(ChannelRefused);
    expect((await s.preferences.get()).messaging.preprod).toBe(false);
    await s.ask("switchEcho", { on: false });
  });

  it("writes the switch where the echo is of the user's press, once, and on its own network alone", async () => {
    const s = await setup();
    s.server.setToken("mainnet", MAINNET_TOKEN);
    await s.gates.pressSwitch("preprod", true);
    // What's written already, echoed: nothing written, and the press still waits for its own echo.
    await s.ask("switchEcho", { on: false });
    expect(s.gates.pendingPress("preprod")).toBe(true);
    await expect(s.ask("switchEcho", { on: true }, { network: "mainnet" })).rejects.toBeInstanceOf(ChannelRefused);
    expect((await s.preferences.get()).messaging).toEqual({ preprod: false, mainnet: false });
    await s.ask("switchEcho", { on: true });
    expect((await s.preferences.get()).messaging).toEqual({ preprod: true, mainnet: false });
    expect(s.gates.pendingPress("preprod")).toBeUndefined();
    expect(await s.ask("switches", {})).toEqual({ preprod: true, mainnet: false });
  });
});

describe("the life's token, looked at in the wallet's queue", () => {
  const json = JSON.stringify({ v: 2 });

  it("refuses a request of another life, and one with no life set, writing nothing", async () => {
    const s = await setup();
    await expect(s.ask("recordSet", { name: "messaging.preprod", json }, { token: OTHER })).rejects.toBeInstanceOf(NotAdmitted);
    await expect(s.ask("recordSet", { name: "messaging.preprod", json }, { proxy: null })).rejects.toBeInstanceOf(NotAdmitted);
    await expect(s.ask("recordSet", { name: "messaging.preprod", json }, { network: "mainnet" })).rejects.toBeInstanceOf(NotAdmitted);
    s.server.endLife();
    await expect(s.ask("recordSet", { name: "messaging.preprod", json })).rejects.toBeInstanceOf(NotAdmitted);
    await expect(s.ask("localSet", { key: key("messagingWithdraw.preprod"), value: 1 })).rejects.toBeInstanceOf(NotAdmitted);
    expect(s.local.data.has(key("messaging.preprod"))).toBe(false);
    expect(s.local.data.has(key("messagingWithdraw.preprod"))).toBe(false);
  });

  it("refuses, in its turn, a write asked before a lock and run after the proxy ended the life", async () => {
    const s = await setup();
    await s.turnOn("preprod");
    await s.store.set("messagingRead.preprod", { v: 1 });
    const sealed = await s.store.sealed("messagingRead.preprod");
    // Another feature's long turn of the wallet's queue, running.
    let release!: () => void;
    let busy!: Promise<void>;
    await new Promise<void>((running) => {
      busy = s.wallet.withKeys(() => {
        running();
        return new Promise<void>((done) => (release = done));
      });
    });
    // Asked while the life was the proxy's: its look before the queue passes.
    const asked = [
      s.ask("recordSet", { name: "messaging.preprod", json }),
      s.ask("recordGet", { name: "messagingRead.preprod" }),
      s.ask("recordOpen", { name: "messagingRead.preprod", stored: sealed }),
      s.ask("localSet", { key: key("messagingWithdraw.preprod"), value: 1 }),
      s.ask("sessionSet", { key: `${MESSAGES_SESSION_PREFIX}paused`, value: { preprod: 1 } }),
      s.ask("certify", { name: ALICE }),
      s.ask("owedDone", {}),
    ].map((p) => p.then(() => "served", (e: unknown) => e));
    // The lock: the proxy ends the life at once, then the wallet locks, behind the requests in its queue.
    await s.gates.markOwed("preprod");
    s.server.endLife();
    const locked = s.wallet.lock();
    release();
    await busy;
    for (const answer of await Promise.all(asked)) expect(answer).toBeInstanceOf(NotAdmitted);
    await locked;
    expect(s.local.data.has(key("messaging.preprod"))).toBe(false);
    expect(s.local.data.has(key("messagingWithdraw.preprod"))).toBe(false);
    expect(await s.gates.owed("preprod")).toBe(true);
  });

  it("answers nothing of a chain read to a life that ended while it ran", async () => {
    const s = await setup();
    s.deps.seedelfRegister = async () => {
      s.server.endLife();
      return s.register;
    };
    await expect(s.ask("seedelfRegister", { name: ALICE })).rejects.toBeInstanceOf(NotAdmitted);
  });

  it("refuses a request run after a lock as the lock refuses it, the token never cleared", async () => {
    const s = await setup();
    await s.wallet.lock();
    await expect(s.ask("recordSet", { name: "messaging.preprod", json })).rejects.toBeInstanceOf(WalletLocked);
    await expect(s.ask("localGet", { key: key("messaging.preprod") })).rejects.toBeInstanceOf(WalletLocked);
    expect(s.local.data.has(key("messaging.preprod"))).toBe(false);
  });

  it("admits nothing of a life after a lock and an unlock of the same phrase, the token never cleared", async () => {
    const s = await setup();
    await s.ask("recordSet", { name: "messaging.preprod", json });
    await s.wallet.lock();
    await s.wallet.unlock(PASSWORD);
    await expect(s.ask("recordSet", { name: "messaging.preprod", json: "{}" })).rejects.toBeInstanceOf(NotAdmitted);
    await expect(s.ask("recordGet", { name: "messaging.preprod" })).rejects.toBeInstanceOf(NotAdmitted);
    expect(await s.store.get("messaging.preprod")).toEqual({ v: 2 });
    // The next life's token, set under this unlock, is served.
    s.server.setToken("preprod", OTHER);
    expect(await s.ask("recordGet", { name: "messaging.preprod" }, { token: OTHER })).toBe(json);
  });
});

describe("the mint's records: by name, and Messages' two narrow writes alone", () => {
  it("answers which Seedelfs were minted here by name, never who paid", async () => {
    const s = await setup();
    await rememberMint(s.store, "preprod", ALICE, "account", 3);
    const names = await s.ask("mintedNames", {});
    expect(names).toEqual([ALICE]);
    expect(JSON.stringify(names)).not.toContain("account");
  });

  it("remembers a register only as Messages adopts one: minted here before 1.10.0, at the view's register", async () => {
    const s = await setup();
    const elsewhere = await rerandomized(s.wallet);
    // Not minted here.
    await expect(s.ask("rememberRegister", { name: ALICE, register: s.register })).rejects.toBeInstanceOf(ChannelRefused);
    await rememberMint(s.store, "preprod", ALICE, "seedelf", 0);
    // Not where the view shows it.
    await expect(s.ask("rememberRegister", { name: ALICE, register: elsewhere })).rejects.toBeInstanceOf(ChannelRefused);
    expect(await mintedAt(s.store, "preprod")).toEqual({});
    await s.ask("rememberRegister", { name: ALICE, register: s.register });
    expect(await s.ask("mintedAt", {})).toEqual({ [ALICE]: [s.register] });
    // Already kept: never grown by a worker.
    await expect(s.ask("rememberRegister", { name: ALICE, register: s.register })).rejects.toBeInstanceOf(ChannelRefused);
  });

  it("lifts a removal's mark only for a Seedelf the user turned on", async () => {
    const s = await setup();
    await forgetRegisters(s.store, "preprod", ALICE);
    await expect(s.ask("clearRemoved", { name: ALICE })).rejects.toBeInstanceOf(ChannelRefused);
    expect(removedHere(await mintedAt(s.store, "preprod"), ALICE)).toBe(true);
    await s.gates.turn("preprod", ALICE, s.register, true);
    await s.ask("clearRemoved", { name: ALICE });
    expect(removedHere(await mintedAt(s.store, "preprod"), ALICE)).toBe(false);
  });
});

describe("the alarm, the ticks, the note and the owed mark", () => {
  it("keeps Messages' alarm on while any live network's worker wants it", async () => {
    const s = await setup();
    s.server.setToken("mainnet", MAINNET_TOKEN);
    await s.ask("alarm", { on: true });
    expect(s.world.alarm).toBe("on");
    await s.ask("alarm", { on: false }, { network: "mainnet" });
    expect(s.world.alarm).toBe("on");
    await s.ask("alarm", { on: false });
    expect(s.world.alarm).toBe("off");
    // A worker started again, which hasn't said yet, counts as wanting it.
    s.server.setToken("mainnet", MAINNET_TOKEN);
    await s.ask("alarm", { on: false });
    expect(s.world.alarm).toBe("on");
    // A network with no worker wants nothing.
    s.server.setToken("mainnet", undefined);
    await s.ask("alarm", { on: false });
    expect(s.world.alarm).toBe("off");
  });

  it("clears the worker's own network's owed mark alone, and notes its own network's change", async () => {
    const s = await setup();
    await s.gates.markOwed("preprod");
    await s.gates.markOwed("mainnet");
    await s.ask("owedDone", {});
    expect(await s.gates.owed("preprod")).toBe(false);
    expect(await s.gates.owed("mainnet")).toBe(true);
    await s.ask("changed", {});
    expect(s.world.changed).toEqual(["preprod"]);
    expect(await s.ask("ticks", {})).toEqual([{ at: 1, lane: true }]);
  });
});
