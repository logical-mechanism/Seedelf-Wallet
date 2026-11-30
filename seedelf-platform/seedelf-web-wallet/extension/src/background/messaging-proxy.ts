// Seedelf Messaging on the spending side (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages' own
// context*): `MessagingService`'s public methods, as handlers.ts, sw.ts and withdraw.ts call them, each forwarded to
// the network's own worker in the offscreen document, where the service runs with that network's messaging key
// alone. The proxy keeps the document's life:
// - made when Messages needs it while the wallet is unlocked, with a token of 32 random bytes kept in session storage
//   (which a lock wipes) and in the document's URL, by which its Client is found;
// - each network's worker started at its first call, and handed x_m only where the gates let it cross (the switch on,
//   a press of it on, or withdrawals owed), once a life;
// - closed at a lock, after each worker is asked to wipe and given at most WIPE_WAIT_MS, and at Remove wallet;
// - a worker whose WebAssembly trapped ended alone, and the wallet left unlocked: x isn't in its instance.
//
// It records the user's presses in the gates before it forwards them (a switch, a Seedelf's turn-on, a removal), since
// a worker can't write a gate. And it passes each worker's requests to the channel's server, which checks them as a
// stranger's and runs them in the wallet's queue under the life's token.

import type * as Wasm from "@seedelf/wasm";

import { currentLanguage, t } from "../i18n";
import { NETWORKS, type NetworkName } from "../networks";
import type { RegisterHex } from "./chain";
import {
  type CrossedError,
  type FromWorker,
  type LifeToken,
  type ServiceMethod,
  type ToDocument,
  WIPE_WAIT_MS,
  checkFromWorker,
} from "./messaging-channel";
import type { MessagingService } from "./messaging";
import type { MessagingOverview } from "../shared/rpc";
import type { Area } from "./storage";
import { stackScrub, type Wallet, WalletLocked } from "./wallet";

/** chrome.storage.session: the document's life as the proxy keeps it (a lock wipes it). Not Messages' own prefix. */
export const SESSION_LIFE = "seedelf.gate.life";

interface Life {
  token: LifeToken;
  /** The networks whose worker this life started, and those whose key has crossed. */
  started: NetworkName[];
  keyed: NetworkName[];
}

/** The gates the proxy writes at the user's presses and reads before a key crosses (messaging-gates.ts). */
export interface ProxyGates {
  migrate(): Promise<void>;
  mayCross(network: NetworkName): Promise<boolean>;
  pressSwitch(network: NetworkName, on: boolean): Promise<void>;
  turnOn(network: NetworkName, pair: { name: string; register: RegisterHex }, on: boolean): Promise<void>;
  removed(network: NetworkName, pair: { name: string; register: RegisterHex }): Promise<void>;
}

/** The channel's server (messaging-server.ts): a worker's checked request, run under the life's token. */
export interface ProxyServer {
  setToken(token: LifeToken | undefined): void;
  serve(request: Extract<FromWorker, { kind: "request" }>, token: LifeToken): Promise<unknown>;
  crossed(e: unknown): CrossedError;
}

/** Chrome's side of the document: chrome.offscreen, chrome.runtime.getContexts and the service worker's clients. */
export interface ProxyHost {
  create(url: string): Promise<void>;
  close(): Promise<void>;
  /** The open offscreen documents' URLs. */
  documents(): Promise<string[]>;
  /** Posts to the document's Client at `url`; false where there's none. */
  post(url: string, message: ToDocument, transfer: Transferable[]): Promise<boolean>;
  /** The document's full URL for a life's token. */
  urlOf(token: LifeToken): string;
}

export interface ProxyDeps {
  wasm: typeof Wasm;
  wallet: Wallet;
  /** chrome.storage.session. */
  session: Area;
  gates: ProxyGates;
  server: ProxyServer;
  host: ProxyHost;
  /** networks.ts `MESSAGING_NETWORKS`' rule, as the settings read it (PreferencesService.messagingOpen). */
  messagingOpen(network: NetworkName): boolean;
  /** 32 random bytes, for a life's token. */
  random(): Uint8Array;
  /** A wait, for the lock's bound on the workers' wipe. */
  sleep?: (ms: number) => Promise<void>;
}

/** The page poll's wait (ms) before any sync has answered one: MessagingService's own default is asked after. */
const FIRST_POLL_MS = 10_000;

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

export class MessagingProxy {
  private life: Life | undefined;
  private restoring: Promise<void> | undefined;
  private migrated: Promise<void> | undefined;
  /** Every change to the life, one at a time, so two calls never make two documents. */
  private lifeQueue: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private readonly pending = new Map<number, { network: NetworkName; resolve(value: unknown): void; reject(e: Error): void }>();
  private readonly wipes = new Map<NetworkName, () => void>();
  private poll = FIRST_POLL_MS;

  constructor(private readonly deps: ProxyDeps) {}

  // -------------------------------------------------------------------------
  // MessagingService's public methods
  // -------------------------------------------------------------------------

  /** A switch's press: the gates first (a press of on, or withdrawals owed for off), then the service's own switch. */
  async switch(network: NetworkName, on: boolean): Promise<void> {
    if ((await this.deps.wallet.state()) !== "unlocked") throw new WalletLocked(t("worker.wallet.locked"));
    if (on && !this.deps.messagingOpen(network)) throw new Error(t("worker.messaging.notOpenHere", { network: NETWORKS[network].label }));
    await this.deps.gates.pressSwitch(network, on);
    await this.forward(network, "switch", [network, on]);
    if (!on) await this.closeIfIdle();
  }

  /** A Seedelf's own switch (W8): its turn-on, or its turn-off and owed withdrawal, in the gates first. */
  async answerAt(network: NetworkName, name: string, register: RegisterHex, on: boolean): Promise<MessagingOverview> {
    await this.deps.gates.turnOn(network, { name, register }, on);
    return this.forward(network, "answerAt", [network, name, register, on]) as Promise<MessagingOverview>;
  }

  /** The wallet's own Remove of a Seedelf: its withdrawal owed, its turn-on cleared, in the gates first. */
  async seedelfRemoved(network: NetworkName, name: string, register: RegisterHex): Promise<void> {
    await this.deps.gates.removed(network, { name, register });
    await this.forward(network, "seedelfRemoved", [network, name, register]);
  }

  /** Each network's sync, where its worker has anything to do: its switch on, or withdrawals owed. */
  async syncAll(networks: readonly NetworkName[], from: { alarm?: boolean } = {}): Promise<void> {
    for (const network of networks) {
      if (await this.deps.gates.mayCross(network)) await this.forward(network, "syncAll", [[network], from]);
    }
  }

  async sync(network: NetworkName, from?: { page?: unknown; kind?: unknown }): Promise<void> {
    await this.forward(network, "sync", [network, from]);
    const next = await this.forward(network, "pollIn", []);
    if (typeof next === "number") this.poll = next;
  }

  /** The page poll's wait, as the last sync's worker gave it. */
  pollIn(): number {
    return this.poll;
  }

  /** Withdrawals at stake for Remove wallet: none where no worker has anything to do and none is running. */
  async withdrawalsAtStake(network: NetworkName): Promise<{ waiting: number; checking: boolean }> {
    const life = await this.current();
    if (!life?.started.includes(network) && !(await this.deps.gates.mayCross(network))) return { waiting: 0, checking: false };
    return this.forward(network, "withdrawalsAtStake", [network]) as Promise<{ waiting: number; checking: boolean }>;
  }

  async whenIdle(): Promise<void> {
    const life = await this.current();
    for (const network of life?.started ?? []) await this.forward(network, "whenIdle", []);
  }

  overview = (network: NetworkName) => this.forward(network, "overview", [network]) as ReturnType<MessagingService["overview"]>;
  seenDropped = (network: NetworkName, count: number) => this.forward(network, "seenDropped", [network, count]) as ReturnType<MessagingService["seenDropped"]>;
  thread = (network: NetworkName, cid: string) => this.forward(network, "thread", [network, cid]) as ReturnType<MessagingService["thread"]>;
  request = (network: NetworkName, cid: string) => this.forward(network, "request", [network, cid]) as ReturnType<MessagingService["request"]>;
  start = (network: NetworkName, name: string, text: string, replacing?: string) =>
    this.forward(network, "start", [network, name, text, replacing]) as ReturnType<MessagingService["start"]>;
  restart = (network: NetworkName, cid: string, text: string) => this.forward(network, "restart", [network, cid, text]) as ReturnType<MessagingService["restart"]>;
  continueIn = (network: NetworkName, cid: string, text: string) =>
    this.forward(network, "continueIn", [network, cid, text]) as ReturnType<MessagingService["continueIn"]>;
  send = (network: NetworkName, cid: string, text: string) => this.forward(network, "send", [network, cid, text]) as ReturnType<MessagingService["send"]>;
  resend = (network: NetworkName, cid: string, id: number) => this.forward(network, "resend", [network, cid, id]) as ReturnType<MessagingService["resend"]>;
  reveal = (network: NetworkName, cid: string, name: string) => this.forward(network, "reveal", [network, cid, name]) as ReturnType<MessagingService["reveal"]>;
  accept = (network: NetworkName, cid: string) => this.forward(network, "accept", [network, cid]) as ReturnType<MessagingService["accept"]>;
  rename = (network: NetworkName, cid: string, name: string) => this.forward(network, "rename", [network, cid, name]) as ReturnType<MessagingService["rename"]>;
  remove = (network: NetworkName, cid: string) => this.forward(network, "remove", [network, cid]) as ReturnType<MessagingService["remove"]>;
  retry = (network: NetworkName) => this.forward(network, "retry", [network]) as ReturnType<MessagingService["retry"]>;
  clear = (network: NetworkName) => this.forward(network, "clear", [network]) as ReturnType<MessagingService["clear"]>;
  post = (network: NetworkName) => this.forward(network, "post", [network]) as ReturnType<MessagingService["post"]>;
  checkReveals = (network: NetworkName, cid: string) => this.forward(network, "checkReveals", [network, cid]) as ReturnType<MessagingService["checkReveals"]>;

  // -------------------------------------------------------------------------
  // The document's life
  // -------------------------------------------------------------------------

  /** The life kept in session storage, read once a service worker's life (a restarted one has nothing in memory). */
  private async current(): Promise<Life | undefined> {
    this.restoring ??= this.deps.session.get<Life>(SESSION_LIFE).then(
      (kept) => {
        if (kept && !this.life) {
          this.life = kept;
          this.deps.server.setToken(kept.token);
        }
      },
      () => undefined,
    );
    await this.restoring;
    return this.life;
  }

  /** Reads the life kept from before this service worker started, so a lock that follows can still wipe its workers. */
  restore(): Promise<void> {
    return this.current().then(() => undefined);
  }

  private inLife<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lifeQueue.then(task, task);
    this.lifeQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * The life, with `network`'s worker started and its key handed over where the gates let it cross: a document made
   * where there's none of this life (one found with another token, or none kept, is closed first). Throws if locked.
   */
  private ensure(network: NetworkName): Promise<Life> {
    return this.inLife(async () => {
      if ((await this.deps.wallet.state()) !== "unlocked") throw new WalletLocked(t("worker.wallet.locked"));
      // Once, before any document: the gates taken over from Messages' own records as 1.10.x left them.
      this.migrated ??= this.deps.gates.migrate();
      await this.migrated;
      const { host, session } = this.deps;
      let life = await this.current();
      const open = await host.documents();
      if (!life || !open.includes(host.urlOf(life.token))) {
        if (open.length) await host.close();
        life = { token: hex(this.deps.random()), started: [], keyed: [] };
        this.life = life;
        this.deps.server.setToken(life.token);
        await session.set(SESSION_LIFE, life);
        await host.create(host.urlOf(life.token));
      }
      const url = host.urlOf(life.token);
      const cross = this.deps.messagingOpen(network) && (await this.deps.gates.mayCross(network));
      if (!life.started.includes(network)) {
        await this.toDocument(url, { kind: "worker", network });
        const key = cross ? await this.keyBytes(network) : undefined;
        await this.toDocument(
          url,
          { kind: "pass", network, message: { kind: "start", token: life.token, network, unlockedAt: await this.deps.wallet.unlockedAt(), ...(key ? { key } : {}) } },
          key ? [key] : [],
        );
        life.started = [...life.started, network];
        if (key) life.keyed = [...life.keyed, network];
        await session.set(SESSION_LIFE, life);
      } else if (cross && !life.keyed.includes(network)) {
        const key = await this.keyBytes(network);
        await this.toDocument(url, { kind: "pass", network, message: { kind: "key", token: life.token, key } }, [key]);
        life.keyed = [...life.keyed, network];
        await session.set(SESSION_LIFE, life);
      }
      return life;
    });
  }

  /** x_m's 32 bytes for `network`'s worker, in a buffer the transfer moves out of this heap; the stack scrubbed after. */
  private async keyBytes(network: NetworkName): Promise<ArrayBuffer> {
    const { wasm, wallet } = this.deps;
    try {
      const bytes = await wallet.withKeys((keys) => {
        const key = keys.messaging[network];
        if (!key) throw new Error(t("worker.messaging.notOpenHere", { network: NETWORKS[network].label }));
        return wasm.messagingKeyBytes(key);
      });
      return bytes.buffer as ArrayBuffer;
    } finally {
      stackScrub(wasm)();
    }
  }

  /** Posts to the document, waiting briefly for its Client where it was just made; one that never comes is a refusal. */
  private async toDocument(url: string, message: ToDocument, transfer: Transferable[] = []): Promise<void> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (let tries = 0; tries < 20; tries++) {
      if (await this.deps.host.post(url, message, transfer)) return;
      await sleep(50);
    }
    for (const buffer of transfer) if (buffer instanceof ArrayBuffer && buffer.byteLength) new Uint8Array(buffer).fill(0);
    throw new Error(t("worker.messaging.contextGone"));
  }

  /** A call of the service's, forwarded to `network`'s worker, its answer or its refusal back. */
  private async forward(network: NetworkName, method: ServiceMethod, args: unknown[]): Promise<unknown> {
    const life = await this.ensure(network);
    const id = this.nextId++;
    const answer = new Promise<unknown>((resolve, reject) => this.pending.set(id, { network, resolve, reject }));
    try {
      await this.toDocument(this.deps.host.urlOf(life.token), {
        kind: "pass",
        network,
        message: { kind: "call", token: life.token, id, method, args, language: currentLanguage() },
      });
    } catch (e) {
      this.pending.delete(id);
      throw e;
    }
    return answer;
  }

  /**
   * What a worker sent, through the document (sw.ts's `message` listener, inside its `waitUntil`): read as a
   * stranger's, and taken only from this life's document, by its token and its Client's URL.
   */
  async received(data: unknown, sourceUrl: string | undefined): Promise<void> {
    const message = checkFromWorker(data);
    if (!message) return;
    const life = await this.current();
    if (!life || message.token !== life.token || sourceUrl !== this.deps.host.urlOf(life.token)) return;
    const url = sourceUrl;
    switch (message.kind) {
      case "request": {
        let reply: Extract<ToDocument, { kind: "pass" }>["message"];
        try {
          const value = await this.deps.server.serve(message, life.token);
          reply = { kind: "answer", token: life.token, id: message.id, ok: true, value };
        } catch (e) {
          reply = { kind: "answer", token: life.token, id: message.id, ok: false, error: this.deps.server.crossed(e) };
        }
        await this.toDocument(url, { kind: "pass", network: message.network, message: reply }).catch(() => undefined);
        if (message.op === "owedDone") await this.closeIfIdle();
        return;
      }
      case "result": {
        const waiting = this.pending.get(message.id);
        if (!waiting || waiting.network !== message.network) return;
        this.pending.delete(message.id);
        if (message.ok) waiting.resolve(message.value);
        else waiting.reject(fromWorker(message.error));
        return;
      }
      case "wiped":
        this.wipes.get(message.network)?.();
        return;
      case "trapped":
        await this.end(message.network);
        return;
      case "ready":
        return;
    }
  }

  /** A worker that trapped, ended alone: started again at its network's next call; what it was asked is refused. */
  private end(network: NetworkName): Promise<void> {
    return this.inLife(async () => {
      const life = this.life;
      if (!life) return;
      await this.deps.host.post(this.deps.host.urlOf(life.token), { kind: "end", network }, []).catch(() => false);
      life.started = life.started.filter((n) => n !== network);
      life.keyed = life.keyed.filter((n) => n !== network);
      await this.deps.session.set(SESSION_LIFE, life).catch(() => undefined);
      this.refuse((n) => n === network, new Error(t("worker.messaging.workerStopped")));
    });
  }

  /** Every call waiting on a worker matched by `which`, refused. */
  private refuse(which: (network: NetworkName) => boolean, error: Error): void {
    for (const [id, waiting] of this.pending) {
      if (!which(waiting.network)) continue;
      this.pending.delete(id);
      waiting.reject(error);
    }
  }

  /** The document closed once no network has anything to do: no switch on, no press of one, nothing owed. */
  private async closeIfIdle(): Promise<void> {
    for (const network of Object.keys(NETWORKS) as NetworkName[]) if (await this.deps.gates.mayCross(network)) return;
    await this.close(false);
  }

  /**
   * A lock, or Remove wallet (sw.ts, after the wallet's own wipe): each worker asked to free its key and zero its
   * memory, given at most WIPE_WAIT_MS, then the document closed whether or not they answered. The lock never waits
   * longer for Messages. Every call still waiting is refused as a lock refuses.
   */
  locked(): Promise<void> {
    return this.close(true);
  }

  private close(lock: boolean): Promise<void> {
    return this.inLife(async () => {
      if (lock) await this.current().catch(() => undefined);
      const life = this.life;
      const { host } = this.deps;
      if (life) {
        const url = host.urlOf(life.token);
        const wiped = life.started.map(
          (network) =>
            new Promise<void>((resolve) => {
              this.wipes.set(network, resolve);
              void host.post(url, { kind: "pass", network, message: { kind: "wipe", token: life.token } }, []).then((sent) => {
                if (!sent) resolve();
              });
            }),
        );
        const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
        await Promise.race([Promise.all(wiped), sleep(WIPE_WAIT_MS)]);
        this.wipes.clear();
      }
      if ((await host.documents().catch(() => [])).length) await host.close().catch(() => undefined);
      this.life = undefined;
      this.deps.server.setToken(undefined);
      if (!lock) await this.deps.session.remove(SESSION_LIFE).catch(() => undefined);
      this.refuse(() => true, lock ? new WalletLocked(t("worker.wallet.locked")) : new Error(t("worker.messaging.workerStopped")));
    });
  }
}

/** A worker's error, as the screens are told it: a lock as a lock, anything else in its own words. */
function fromWorker(error: CrossedError): Error {
  return error.name === "WalletLocked" ? new WalletLocked(error.message) : new Error(error.message);
}
