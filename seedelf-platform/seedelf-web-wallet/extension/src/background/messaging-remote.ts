// Messages' own worker's side of the channel (chunk 56's 56c; joint-security.md §4.4): `MessagingService`'s
// dependencies, as it has them in the service worker, built on requests to the spending side instead
// (messaging-channel.ts). The service runs here with this network's messaging key alone, made from the bytes the
// spending side handed over, and nothing else of the wallet's: no Seedelf key, no entropy, no store key, no
// chrome.storage. Whatever needs one of those is a request, which the spending side checks as a stranger's.
//
// One worker, one network: every dependency refuses another network's call, so a worker never asks for, or answers
// about, the other network's records, entries or key.

import type * as Wasm from "@seedelf/wasm";

import { t } from "../i18n";
import { NETWORKS, type NetworkName } from "../networks";
import type { RegisterHex } from "./chain";
import {
  type ChannelOp,
  type ChannelOps,
  type CrossedError,
  type FromWorker,
  type LifeToken,
  isCrossedError,
} from "./messaging-channel";
import { MessagingFull, StorageFailed, type MessagingDeps } from "./messaging";
import { UnreadableRecordError, type PrivateStore, type RecordName } from "./private-store";
import { RelayClient } from "./relay";
import type { Area } from "./storage";
import { type Admit, type Keys, NotAdmitted, type Wallet, WalletLocked } from "./wallet";

/** Posts a message to the spending side, through the document, with what it transfers. */
export type Post = (message: FromWorker, transfer?: Transferable[]) => void;

/** An error that came back across the channel, as its class where Messages tells it apart, else a plain Error. */
export function fromCrossed(error: CrossedError): Error {
  switch (error.name) {
    case "WalletLocked":
      return new WalletLocked(error.message);
    case "NotAdmitted":
      return new NotAdmitted(error.message);
    case "UnreadableRecordError":
      return new UnreadableRecordError((error.record ?? "") as RecordName);
    case "MessagingFull":
      return new MessagingFull();
    case "StorageFailed":
      return new StorageFailed(error.message);
    default:
      return new Error(error.message);
  }
}

/** An error thrown here, as it crosses to the spending side: its class's name where the proxy tells it apart, and its words. */
export function toCrossed(e: unknown): CrossedError {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof WalletLocked) return { name: "WalletLocked", message };
  if (e instanceof NotAdmitted) return { name: "NotAdmitted", message };
  return { name: "Error", message };
}

/**
 * The requests this worker makes, each answered once by the spending side (`answered`), matched by its number. A life
 * that ends (`close`) refuses every request still waiting, as a lock refuses, and every one asked after.
 */
export class Channel {
  private next = 0;
  private readonly waiting = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
  private closed = false;

  constructor(
    private readonly post: Post,
    readonly token: LifeToken,
    readonly network: NetworkName,
  ) {}

  /** Asks the spending side for `op`, and waits for its answer. */
  request<K extends ChannelOp>(op: K, args: ChannelOps[K]["args"]): Promise<ChannelOps[K]["answer"]> {
    if (this.closed) return Promise.reject(new WalletLocked(t("worker.wallet.locked")));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.post({ kind: "request", token: this.token, network: this.network, id, op, args });
    });
  }

  /** The spending side's answer to request `id`: an answer of another life, or to no request, is dropped. */
  answered(token: unknown, id: unknown, ok: unknown, value: unknown, error: unknown): void {
    if (token !== this.token || typeof id !== "number") return;
    const waiting = this.waiting.get(id);
    if (!waiting) return;
    this.waiting.delete(id);
    if (ok === true) waiting.resolve(value);
    else waiting.reject(isCrossedError(error) ? fromCrossed(error) : new Error(t("worker.wallet.locked")));
  }

  /** The life's end: every request waiting is refused as a lock refuses, and every one after. */
  close(): void {
    this.closed = true;
    for (const waiting of this.waiting.values()) waiting.reject(new WalletLocked(t("worker.wallet.locked")));
    this.waiting.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

/** What a worker's `MessagingService` is built from, besides the channel: its module, its unlock, its key as it stands. */
export interface WorkerLife {
  wasm: typeof Wasm;
  network: NetworkName;
  /** When the wallet unlocked, as the spending side said at the start. */
  unlockedAt: number;
  /** The network's messaging key, once the spending side has handed it over. */
  key: () => Wasm.MessagingKey | undefined;
  /** The build's networks, for the overview's line on the other network (networks.ts `enabledNetworks`). */
  networks: readonly NetworkName[];
  /** The relay's origin for the network (networks.ts `relayOrigin`). */
  relayOrigin: string;
}

/**
 * `MessagingService`'s dependencies in Messages' own worker: each one a request to the spending side, but the module,
 * the relay, the clock and the key itself. `onTrapped`: its WebAssembly trapped, and the spending side ends this worker.
 */
export function remoteDeps(channel: Channel, life: WorkerLife, onTrapped: () => void): MessagingDeps {
  const { network } = life;
  const mine = (asked: NetworkName) => {
    if (asked !== network) throw new Error(t("worker.messaging.notOpenHere", { network: NETWORKS[asked].label }));
  };
  const ask = <K extends ChannelOp>(op: K, args: ChannelOps[K]["args"]) => channel.request(op, args);
  const admitted = (admit?: Admit) => {
    if (admit && !admit()) throw new NotAdmitted();
    if (channel.isClosed) throw new WalletLocked(t("worker.wallet.locked"));
  };

  // The wallet as Messages asks it: unlocked for as long as this life lasts (the document is closed at a lock), its
  // keys this network's messaging key alone, and its phrase pinned to the life, which no other life has (the pin the
  // service worker uses is a one-time account's key hash, which shows on chain: joint-security.md §4.4).
  const pin = channel.token;
  const keys = (): Keys =>
    ({
      messaging: life.key() ? { [network]: life.key() } : {},
      oneTime: { keyHash: () => pin },
    }) as unknown as Keys;
  const wallet = {
    opened: 1,
    async state(admit?: Admit) {
      admitted(admit);
      return "unlocked" as const;
    },
    async unlockedAt(admit?: Admit) {
      admitted(admit);
      return life.unlockedAt;
    },
    async withKeys<T>(task: (keys: Keys) => T | Promise<T>, admit?: Admit): Promise<T> {
      admitted(admit);
      const answer = await task(keys());
      admitted(admit);
      return answer;
    },
    async trapped() {
      onTrapped();
    },
  } as unknown as Wallet;

  // The private store: each record sealed and opened by the spending side, as JSON text it never parses; parsed here.
  const nonces = new Map<string, string>();
  const parsed = <T>(text: string | undefined): T | undefined => (text === undefined ? undefined : (JSON.parse(text) as T));
  const store = {
    async get<T>(name: RecordName, admit?: Admit) {
      admitted(admit);
      return parsed<T>(await ask("recordGet", { name }));
    },
    async sealed(name: RecordName) {
      return ask("recordSealed", { name });
    },
    async open<T>(name: RecordName, stored: unknown, admit?: Admit) {
      admitted(admit);
      return parsed<T>(await ask("recordOpen", { name, stored }));
    },
    async set(name: RecordName, value: unknown, admit?: Admit) {
      admitted(admit);
      const { nonce } = await ask("recordSet", { name, json: JSON.stringify(value) });
      nonces.set(name, nonce);
    },
    lastSealed(name: RecordName) {
      return nonces.get(name);
    },
    async remove(name: RecordName) {
      nonces.delete(name);
      await ask("recordRemove", { name });
    },
    async sealedAs(name: RecordName) {
      return ask("recordSealedAs", { name });
    },
  } as unknown as PrivateStore;

  const local: Area = {
    get: async <T>(key: string) => (await ask("localGet", { key })) as T | undefined,
    set: (key, value) => ask("localSet", { key, value }),
    remove: (...keys) => ask("localRemove", { keys }),
    keys: (prefix) => ask("localKeys", { prefix }),
    clear: () => Promise.reject(new Error("Messages' worker never clears the area")),
  };
  const session: Area = {
    get: async <T>(key: string) => (await ask("sessionGet", { key })) as T | undefined,
    set: (key, value) => ask("sessionSet", { key, value }),
    remove: () => Promise.reject(new Error("Messages' worker removes no session key")),
    keys: () => Promise.reject(new Error("Messages' worker lists no session key")),
    clear: () => Promise.reject(new Error("Messages' worker never clears the session")),
  };

  return {
    wasm: life.wasm,
    wallet,
    store,
    local,
    session,
    preferences: {
      get: async () => ({ messaging: await ask("switches", {}) }) as never,
      // A switch's write, which the spending side made already at the press: only its echo is taken (the gates).
      set: async (choice: { messaging?: Partial<Record<NetworkName, boolean>> }) => {
        const on = choice.messaging?.[network];
        if (typeof on !== "boolean") throw new Error("Messages' worker sets nothing but its own network's switch");
        await ask("switchEcho", { on });
      },
      messagingOpen: (asked: NetworkName) => asked === network,
    } as unknown as MessagingDeps["preferences"],
    alarm: { start: () => ask("alarm", { on: true }), stop: () => ask("alarm", { on: false }) },
    relay: (asked) => {
      mine(asked);
      return new RelayClient({ origin: life.relayOrigin, pool: NETWORKS[network].relay.pool });
    },
    ownSeedelfs: async (asked, read, admit) => {
      mine(asked);
      admitted(admit);
      return ask("ownSeedelfs", { read });
    },
    seedelfRegister: async (asked, name) => {
      mine(asked);
      return ask("seedelfRegister", { name });
    },
    revealedRegisters: async (asked) => {
      mine(asked);
      const registers = await ask("revealedRegisters", {});
      return (name: string) => (Object.prototype.hasOwnProperty.call(registers, name) ? registers[name] : undefined);
    },
    networks: life.networks,
    now: Date.now,
    changed: (asked) => {
      if (asked === network) void ask("changed", {}).catch(() => undefined);
    },
    bytesInUse: () => ask("bytesInUse", {}),
    bytesOf: (key) => ask("bytesOf", { key }),
    ticks: () => ask("ticks", {}),
    certify: async (asked, pair) => {
      mine(asked);
      const answer = await ask("certify", { name: pair.name });
      if ("refused" in answer) return undefined;
      // Taken only where the spending side certified the register Messages expected.
      return sameRegister(answer.register, pair.register) ? answer.certificate : undefined;
    },
    minted: {
      at: async (asked) => {
        mine(asked);
        return ask("mintedAt", {});
      },
      names: async (asked) => {
        mine(asked);
        return ask("mintedNames", {});
      },
      remember: async (asked, name, register) => {
        mine(asked);
        await ask("rememberRegister", { name, register });
      },
      clearRemoved: async (asked, name) => {
        mine(asked);
        await ask("clearRemoved", { name });
      },
    },
  };
}

const sameRegister = (a: RegisterHex, b: RegisterHex) => a.generator === b.generator && a.publicValue === b.publicValue;
