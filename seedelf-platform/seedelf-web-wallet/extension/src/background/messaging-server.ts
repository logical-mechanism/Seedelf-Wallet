// Seedelf Messaging's channel, the spending side's end (chunk 56's 56c; joint-security.md §4.4): every request one of
// Messages' workers makes, served by the service worker, which holds the Seedelf key and the store key. A worker is the
// side a flaw in Messages would hand an attacker, so each request is read as a stranger's would be:
//
// - its shape first (messaging-channel.ts `checkRequest`), and the life's token, again inside the turn of the
//   wallet's queue the request runs in (`admit`): a request of another life, or with none, reads, unseals and writes
//   nothing, and a write asked before a lock never lands after it;
// - every name it touches checked against its own network's families (`isMessagesRecord`, `isMessagesLocalKey`), never
//   a gate's, a mint's, the vault's or the other network's;
// - a certificate made for a Seedelf by name alone, at the register the spending side's own view shows, and only where
//   its own record says the user turned that pair on (messaging-gates.ts): never a register, a point or bytes from the
//   request, so the Seedelf key meets only registers the spending side found itself (rules 1 and 4);
// - records sealed and opened as JSON text the spending side never parses;
// - Messages' storage held under a ceiling, and the area's reserve kept free, whatever the worker counts (W7, W11): a
//   backstop to the worker's own finer accounting, which still runs first, so no worker can fill the area a payment's
//   write-ahead or Lovejoin's records need.

import type * as Wasm from "@seedelf/wasm";

import { t } from "../i18n";
import type { NetworkName } from "../networks";
import { registerOf, type RegisterHex } from "./chain";
import type { ContractView } from "./contract-scan";
import {
  checkRequest,
  type ChannelOp,
  type ChannelOps,
  type CrossedError,
  type FromWorker,
  isMessagesLocalKey,
  isMessagesLocalPrefix,
  isMessagesRecord,
  type LifeToken,
  MESSAGES_SESSION_PREFIX,
  READ_ONLY_SESSION_KEYS,
  SESSION_VALUE_MOST,
} from "./messaging-channel";
import { type MessagingGates, samePair, type SeedelfPair, turnedOnRecord } from "./messaging-gates";
import {
  LIST_ROOM_BYTES,
  MESSAGES_BUDGET_BYTES,
  MessagingFull,
  QUOTA_BYTES,
  REQUESTS_ROOM_STORED,
  RESERVE_BYTES,
  StorageFailed,
  storedBytes,
  TAKE_ROOM_BYTES,
} from "./messaging";
import { clearRemoved, mintedAt, mintedBy, rememberRegister } from "./minted-by";
import type { PreferencesService } from "./preferences";
import { CONVERSATION_RECORDS, PRIVATE_PREFIX, PRIVATE_RECORDS, type PrivateStore, type RecordName, UnreadableRecordError } from "./private-store";
import type { Area } from "./storage";
import { type Admit, NotAdmitted, type Wallet, WalletLocked } from "./wallet";
import { isTrap } from "./wasm";

/** A worker's request, as `checkRequest` passes one. */
export type ChannelRequest = Extract<FromWorker, { kind: "request" }>;

/**
 * What Messages keeps on each network outside its budget and its rooms [choice]: its read record and marks, the outbox
 * of the user's envelopes waiting to be posted (copies of what the conversations' records hold), and the inbox's part
 * the take sizes. Messages bounds these by the area's reserve alone; the ceiling gives them this much each.
 */
export const OUTSIDE_ROOMS_BYTES = 256 * 1024;

/**
 * The most Messages' keys on both networks may take together, as chrome.storage.local counts them (W7): its budget,
 * then each network's rooms as stored (the requests', the take's, the certificate list's), and what it keeps outside
 * them. About 8.2 MB: the area's reserve (RESERVE_BYTES of QUOTA_BYTES) binds first unless the rest of the wallet keeps
 * little, so the ceiling's work is to keep Messages from taking what the wallet's own records grow into.
 */
export const MESSAGES_CEILING_BYTES =
  MESSAGES_BUDGET_BYTES + 2 * (REQUESTS_ROOM_STORED + storedBytes(TAKE_ROOM_BYTES) + storedBytes(LIST_ROOM_BYTES) + OUTSIDE_ROOMS_BYTES);

/**
 * The most session keys Messages may hold under its prefix [choice]: it writes five (messaging.ts `SESSION_*`), each a
 * map of a network to at most SESSION_VALUE_MOST, so no worker fills session storage, where the vault's entropy sits.
 */
export const SESSION_KEYS_MOST = 8;

/** Messages' own records' and marks' keys on both networks, as PRIVATE_RECORDS names them: its conversations aside. */
const MESSAGES_KEYS = PRIVATE_RECORDS.filter((name) => name.startsWith("messaging")).map((name) => PRIVATE_PREFIX + name);

/** A session key's name after Messages' prefix: one word, as messaging.ts names its five. */
const SESSION_NAME = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/**
 * What `value` under `key` takes as chrome.storage.local counts it (getBytesInUse): the key's bytes and its value's JSON.
 * Undefined for a value with no JSON.
 */
export function areaBytes(key: string, value: unknown): number | undefined {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    return undefined;
  }
  return json === undefined ? undefined : utf8Length(key) + utf8Length(json);
}

/** A plain object, as a structured clone gives one: not an array, a map, a date or a buffer. */
const isPlainObject = (v: unknown): v is Record<string, unknown> => Object.prototype.toString.call(v) === "[object Object]";

const hasOwn = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);

/**
 * A request the server refuses: a name outside the worker's families, a value that doesn't read, a write of a gate
 * (a switch that disagrees with the user's), a narrow write that isn't the one Messages makes. It crosses as `Refused`.
 */
export class ChannelRefused extends Error {
  constructor(readonly what: string) {
    super(t("worker.messaging.refused", { code: what }));
  }
}

/** An error thrown serving a request, as it crosses back: its class where the worker tells it apart, its words, a record's name. */
export function crossedFrom(e: unknown): CrossedError {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof WalletLocked) return { name: "WalletLocked", message };
  if (e instanceof NotAdmitted) return { name: "NotAdmitted", message };
  if (e instanceof UnreadableRecordError) return { name: "UnreadableRecordError", message, record: e.record };
  if (e instanceof MessagingFull) return { name: "MessagingFull", message };
  if (e instanceof StorageFailed) return { name: "StorageFailed", message };
  if (e instanceof ChannelRefused) return { name: "Refused", message };
  return { name: "Error", message };
}

/** `e` as a storage call failed with it: what the server tells apart as it is, anything else the browser's StorageFailed. */
function storageError(e: unknown): unknown {
  return e instanceof WalletLocked ||
    e instanceof NotAdmitted ||
    e instanceof UnreadableRecordError ||
    e instanceof MessagingFull ||
    e instanceof StorageFailed ||
    e instanceof ChannelRefused ||
    isTrap(e)
    ? e
    : new StorageFailed(e);
}

/** `run`, its storage failures as StorageFailed. */
async function storage<T>(run: Promise<T>): Promise<T> {
  try {
    return await run;
  } catch (e) {
    throw storageError(e);
  }
}

/**
 * `revealedRegisters` over a read of the contract as Send's pay-by-name reads it (contract-scan.ts `readContractView`),
 * whole and fresh, as messaging.ts `revealedRegistersFrom` reads it: here as the whole map of name to register, which
 * crosses to the worker. A read that fails throws.
 */
export function revealedMapFrom(
  read: (network: NetworkName, options: { full: boolean }) => Promise<Pick<ContractView, "seedelfs">>,
): ServerDeps["revealedRegisters"] {
  return async (network) => {
    const { seedelfs } = await read(network, { full: true });
    const registers: Record<string, RegisterHex> = {};
    for (const [name, utxo] of Object.entries(seedelfs)) {
      const register = registerOf(utxo);
      if (register) registers[name] = register;
    }
    return registers;
  };
}

export interface ServerDeps {
  /** The spending side's module: only `messagingCertificate` of Messages' exports runs here (joint-security.md §4.4). */
  wasm: Pick<typeof Wasm, "messagingCertificate">;
  wallet: Wallet;
  store: PrivateStore;
  /** chrome.storage.local */
  local: Area;
  /** chrome.storage.session */
  session: Area;
  /** The switches, as the settings read them (a closed network's off). */
  preferences: Pick<PreferencesService, "get">;
  gates: MessagingGates;
  /**
   * The Seedelfs under the wallet's key on `network`, each with its register: the kept view (`read: false`, undefined
   * when none is kept), or the contract read now. `admit`: the kept view's read takes it in its turn of the wallet's
   * queue (`Wallet.withKeys`), as sw.ts gives it to Messages.
   */
  ownSeedelfs: (network: NetworkName, read: boolean, admit?: Admit) => Promise<SeedelfPair[] | undefined>;
  /** A Seedelf's register by name, the contract read now (messaging.ts `seedelfRegisterFrom`). */
  seedelfRegister: (network: NetworkName, name: string) => Promise<RegisterHex>;
  /** A whole read of the contract's Seedelfs, name to register (`revealedMapFrom`). */
  revealedRegisters: (network: NetworkName) => Promise<Record<string, RegisterHex>>;
  /** chrome.storage.local.getBytesInUse: the whole area's count (null), or those keys'. */
  bytesInUse: (keys: string[] | null) => Promise<number>;
  /** The worker's alarms' next runs (sw.ts `ticks`). */
  ticks: () => Promise<Array<{ at: number; lane: boolean }>>;
  /** Tells open pages a network's messages changed. */
  changed: (network: NetworkName) => void;
  /** Messages' alarm (`seedelf.messaging`). */
  alarm: { start(): Promise<void>; stop(): Promise<void> };
  /** MESSAGES_CEILING_BYTES, QUOTA_BYTES, RESERVE_BYTES: for tests. */
  ceilingBytes?: number;
  quotaBytes?: number;
  reserveBytes?: number;
}

/** A life as the server holds it, for one network's worker: its token, and the wallet's open it was set under. */
interface Life {
  token: LifeToken;
  opened: number;
}

export class MessagingServer {
  /** Each network's worker's life now: none, and every request of that network is refused. */
  private readonly lives = new Map<NetworkName, Life>();
  /** Whether each network's worker wants Messages' alarm, as it last said: one that hasn't said counts as wanting it. */
  private readonly alarmWants = new Map<NetworkName, boolean>();

  constructor(private readonly deps: ServerDeps) {}

  /**
   * The life's token for `network`'s worker, set by the proxy as it starts that worker, cleared (undefined) as the worker
   * ends, at a lock and at Remove wallet. It's bound to the wallet's open it's set under (`Wallet.opened`), so a token
   * never cleared still admits nothing after a lock and an unlock. A token for each network apart, where the proxy
   * draws one, keeps one network's worker from asking as the other's.
   */
  setToken(network: NetworkName, token: LifeToken | undefined): void {
    this.alarmWants.delete(network);
    if (token === undefined) this.lives.delete(network);
    else this.lives.set(network, { token, opened: this.deps.wallet.opened });
  }

  /** Every network's token cleared: the document closed, a lock, Remove wallet. */
  endLife(): void {
    this.lives.clear();
    this.alarmWants.clear();
  }

  /** `network`'s token now, if its worker has a life. */
  token(network: NetworkName): LifeToken | undefined {
    return this.lives.get(network)?.token;
  }

  /**
   * Serves one request of a worker's: its answer, or a throw that crosses as `crossedFrom` says. `token`: the life's
   * token as the proxy holds it now (undefined: none), which the request must carry; the server's own (`setToken`) is
   * looked at again inside the turn of the wallet's queue the request runs in.
   */
  async serve(request: ChannelRequest, token: LifeToken | undefined): Promise<unknown> {
    const checked = checkRequest(request);
    if (!checked) throw new ChannelRefused("request");
    const admit: Admit = () => this.admits(checked);
    if (token === undefined || checked.token !== token || !admit()) throw new NotAdmitted();
    return this.run(checked.op, checked.network, checked.args, admit);
  }

  /** Whether `request` is of its network's worker's life now, under the wallet's open its token was set under. */
  private admits(request: ChannelRequest): boolean {
    const life = this.lives.get(request.network);
    return !!life && life.token === request.token && life.opened === this.deps.wallet.opened;
  }

  private async run(op: ChannelOp, network: NetworkName, args: unknown, admit: Admit): Promise<unknown> {
    const a = <K extends ChannelOp>(_op: K) => args as ChannelOps[K]["args"];
    switch (op) {
      case "certify":
        return this.certify(network, a("certify").name, admit);
      case "ownSeedelfs":
        return this.read(admit, () => this.deps.ownSeedelfs(network, a("ownSeedelfs").read, admit));
      case "seedelfRegister":
        return this.read(admit, () => this.deps.seedelfRegister(network, a("seedelfRegister").name));
      case "revealedRegisters":
        return this.read(admit, () => this.deps.revealedRegisters(network));
      case "recordGet":
        return (await storage(this.deps.store.getText(this.record(a("recordGet").name, network), admit)))?.text;
      case "recordSealed": {
        const name = this.record(a("recordSealed").name, network);
        return this.turn(admit, () => storage(this.deps.store.sealed(name)));
      }
      case "recordOpen": {
        const { name, stored } = a("recordOpen");
        return storage(this.deps.store.openText(this.record(name, network), stored, admit));
      }
      case "recordSet":
        return this.recordSet(this.record(a("recordSet").name, network), a("recordSet").json, admit);
      case "recordRemove": {
        const name = this.record(a("recordRemove").name, network);
        return this.turn(admit, () => storage(this.deps.store.remove(name)));
      }
      case "recordSealedAs": {
        const name = this.record(a("recordSealedAs").name, network);
        return this.turn(admit, () => storage(this.deps.store.sealedAs(name)));
      }
      case "localGet": {
        const key = this.localKey(a("localGet").key, network);
        return this.turn(admit, () => storage(this.deps.local.get<unknown>(key)));
      }
      case "localSet": {
        const { key, value } = a("localSet");
        const checked = this.localKey(key, network);
        return this.turn(admit, async () => {
          await this.fits(checked, value);
          await storage(this.deps.local.set(checked, value));
        });
      }
      case "localRemove": {
        const keys = a("localRemove").keys.map((key) => this.localKey(key, network));
        return this.turn(admit, () => storage(this.deps.local.remove(...keys)));
      }
      case "localKeys": {
        const { prefix } = a("localKeys");
        if (!isMessagesLocalPrefix(prefix, network)) throw new ChannelRefused("localKeys");
        // Only the keys it may touch: none of another family a worker couldn't remove.
        return this.turn(admit, async () => (await storage(this.deps.local.keys(prefix))).filter((key) => isMessagesLocalKey(key, network)));
      }
      case "sessionGet":
        return this.sessionGet(network, a("sessionGet").key, admit);
      case "sessionSet":
        return this.sessionSet(network, a("sessionSet").key, a("sessionSet").value, admit);
      case "switches":
        return this.turn(admit, async () => (await this.deps.preferences.get()).messaging);
      case "switchEcho":
        return this.turn(admit, async () => {
          if (!(await this.deps.gates.echo(network, a("switchEcho").on))) throw new ChannelRefused("switch");
        });
      case "mintedAt":
        return storage(mintedAt(this.admitted(admit), network));
      case "mintedNames":
        // Which Seedelfs this browser minted, by name: never who paid.
        return Object.keys(await storage(mintedBy(this.admitted(admit), network)));
      case "rememberRegister":
        return this.remember(network, a("rememberRegister").name, a("rememberRegister").register, admit);
      case "clearRemoved":
        return this.clearRemoved(network, a("clearRemoved").name, admit);
      case "alarm":
        return this.turn(admit, () => this.alarm(network, a("alarm").on));
      case "ticks":
        return this.turn(admit, () => this.deps.ticks());
      case "changed":
        return this.turn(admit, () => this.deps.changed(network));
      case "bytesInUse":
        return this.turn(admit, () => storage(this.deps.bytesInUse(null)));
      case "bytesOf": {
        const key = this.localKey(a("bytesOf").key, network);
        return this.turn(admit, () => storage(this.deps.bytesInUse([key])));
      }
      case "owedDone":
        return this.turn(admit, () => storage(this.deps.gates.clearOwed(network)));
    }
  }

  // -------------------------------------------------------------------------
  // The turns
  // -------------------------------------------------------------------------

  /**
   * Runs `task` in a turn of the wallet's queue, after `admit`'s looks there (`Wallet.withKeys`): a request of another
   * life, or a locked wallet, and it doesn't run. Its keys are never used; the turn orders it against every lock,
   * unlock and Remove wallet. `task` reads and writes storage, and never awaits the network.
   */
  private turn<T>(admit: Admit, task: () => T | Promise<T>): Promise<T> {
    return this.deps.wallet.withKeys(() => task(), admit);
  }

  /** A read of the chain or of the kept view: admitted in a turn first, and again as it answers. */
  private async read<T>(admit: Admit, task: () => Promise<T>): Promise<T> {
    await this.turn(admit, () => undefined);
    const answer = await task();
    if (!admit()) throw new NotAdmitted();
    return answer;
  }

  /** The private store as minted-by.ts uses it, each call in its own admitted turn, each write made in that turn. */
  private admitted(admit: Admit): PrivateStore {
    const store = this.deps.store;
    return {
      get: async <T>(name: RecordName): Promise<T | undefined> => {
        const read = await store.getText(name, admit);
        if (read === undefined) return undefined;
        try {
          return JSON.parse(read.text) as T;
        } catch {
          throw new UnreadableRecordError(name);
        }
      },
      set: async (name: RecordName, value: unknown) => {
        await store.setText(name, JSON.stringify(value), admit);
      },
    } as unknown as PrivateStore;
  }

  // -------------------------------------------------------------------------
  // Names
  // -------------------------------------------------------------------------

  /** `name` as one of `network`'s Messages records, or refused. */
  private record(name: string, network: NetworkName): RecordName {
    if (!isMessagesRecord(name, network)) throw new ChannelRefused("record");
    return name as RecordName;
  }

  /** `key` as one of `network`'s Messages keys in chrome.storage.local, or refused. */
  private localKey(key: string, network: NetworkName): string {
    if (!isMessagesLocalKey(key, network)) throw new ChannelRefused("local");
    return key;
  }

  /** `key` as a session key a worker may use: under Messages' prefix, or, `read`, one of those it may read alone. */
  private sessionKey(key: string, read: boolean): string {
    if (read && READ_ONLY_SESSION_KEYS.includes(key)) return key;
    if (key.startsWith(MESSAGES_SESSION_PREFIX) && SESSION_NAME.test(key.slice(MESSAGES_SESSION_PREFIX.length))) return key;
    throw new ChannelRefused("session");
  }

  // -------------------------------------------------------------------------
  // A certificate
  // -------------------------------------------------------------------------

  /**
   * A certificate of the wallet's own Seedelf `name` on `network`: at the register the spending side's own kept view
   * shows for the name, made only where the user's turn-ons hold that exact pair and the switch is on as the user last
   * pressed it (messaging-gates.ts). No view, `no_view`; a name it doesn't hold, `not_held`; a pair never turned on, or
   * the switch off, `not_on`; one the bindings refuse (a register that isn't the key's, `not_owned`; one key as both,
   * `same_key`), or no messaging key for the network, `not_made`. Made in a turn of the wallet's queue where the
   * turn-ons are still the write that was read: one that moved meanwhile is read again, once.
   */
  private async certify(network: NetworkName, name: string, admit: Admit): Promise<ChannelOps["certify"]["answer"]> {
    for (let tries = 0; tries < 2; tries++) {
      if (!(await this.turn(admit, () => this.deps.gates.switchOn(network)))) return { refused: "not_on" };
      const view = await this.deps.ownSeedelfs(network, false, admit);
      if (!admit()) throw new NotAdmitted();
      if (!view) return { refused: "no_view" };
      const held = view.filter((s) => s.name === name);
      if (!held.length) return { refused: "not_held" };
      const { pairs, nonce } = await this.deps.gates.turnedOnAt(network, admit);
      const pair = held.find((s) => pairs.some((p) => samePair(p, s)));
      if (!pair) return { refused: "not_on" };
      const made = await this.deps.wallet.withKeys(async (keys): Promise<ChannelOps["certify"]["answer"] | undefined> => {
        if ((await this.deps.store.sealedAs(turnedOnRecord(network))) !== nonce) return undefined;
        if (!(await this.deps.gates.switchOn(network))) return { refused: "not_on" };
        const key = keys.messaging[network];
        if (!key) return { refused: "not_made" };
        return this.made(keys.seedelf, key, network, pair);
      }, admit);
      if (made) return made;
    }
    return { refused: "not_on" };
  }

  /** The certificate itself (`messagingCertificate`): the Seedelf key's one use in Messages, beside the messaging key. */
  private made(
    seedelf: Wasm.SeedelfKey,
    key: Wasm.MessagingKey,
    network: NetworkName,
    pair: SeedelfPair,
  ): ChannelOps["certify"]["answer"] {
    const register = { generator: pair.register.generator, publicValue: pair.register.publicValue };
    try {
      const answer = JSON.parse(this.deps.wasm.messagingCertificate(seedelf, key, JSON.stringify({ network, name: pair.name, register }))) as {
        certificate?: unknown;
      };
      return typeof answer.certificate === "string" ? { certificate: answer.certificate, register } : { refused: "not_made" };
    } catch (e) {
      // A trap locks the wallet, as any in its queue does.
      if (isTrap(e)) throw e;
      return { refused: "not_made" };
    }
  }

  // -------------------------------------------------------------------------
  // Storage
  // -------------------------------------------------------------------------

  /** Seals a record's JSON text, never parsed, under the ceiling and the reserve, in the turn its check runs in. */
  private async recordSet(name: RecordName, json: string, admit: Admit): Promise<{ nonce: string }> {
    // No seal of what couldn't fit: a string's UTF-8 is never shorter than its length.
    if (json.length > (this.deps.ceilingBytes ?? MESSAGES_CEILING_BYTES)) throw new MessagingFull();
    const nonce = await storage(this.deps.store.setText(name, json, admit, (sealed) => this.fits(PRIVATE_PREFIX + name, sealed)));
    return { nonce };
  }

  /**
   * Whether `value` may be written under `key`, one of Messages' keys: a write that grows the area leaves Messages'
   * keys on both networks within the ceiling, and the area with RESERVE_BYTES of its quota free. MessagingFull where it
   * wouldn't; a count that fails refuses it too (StorageFailed). Run inside the write's own turn.
   */
  private async fits(key: string, value: unknown): Promise<void> {
    const after = areaBytes(key, value);
    if (after === undefined) throw new ChannelRefused("value");
    const growth = after - (await storage(this.deps.bytesInUse([key])));
    if (growth <= 0) return;
    const conversations = await storage(this.deps.local.keys(PRIVATE_PREFIX + CONVERSATION_RECORDS));
    const messages = await storage(this.deps.bytesInUse([...MESSAGES_KEYS, ...conversations]));
    if (messages + growth > (this.deps.ceilingBytes ?? MESSAGES_CEILING_BYTES)) throw new MessagingFull();
    const used = await storage(this.deps.bytesInUse(null));
    if (used + growth > (this.deps.quotaBytes ?? QUOTA_BYTES) - (this.deps.reserveBytes ?? RESERVE_BYTES)) throw new MessagingFull();
  }

  /**
   * A session key's value: a key of Messages' own as a map of a network to its value, the worker's network's entry alone
   * (every read of Messages' takes its own network's: messaging.ts `heldUntil`, `stopOf`, `postRunsOf`, `listedNow`,
   * `expiredAt`); one it may read alone as stored.
   */
  private async sessionGet(network: NetworkName, key: string, admit: Admit): Promise<unknown> {
    const checked = this.sessionKey(key, true);
    return this.turn(admit, async () => {
      const value = await storage(this.deps.session.get<unknown>(checked));
      if (READ_ONLY_SESSION_KEYS.includes(checked) || value === undefined) return value;
      return isPlainObject(value) && hasOwn(value, network) ? { [network]: value[network] } : {};
    });
  }

  /**
   * A session key's write: the worker's own network's entry, merged into the map as stored, the other network's kept;
   * an entry missing from `value` deleted. Refused for a value that isn't a map of its network alone, one whose JSON
   * passes SESSION_VALUE_MOST, and a key past SESSION_KEYS_MOST.
   */
  private async sessionSet(network: NetworkName, key: string, value: unknown, admit: Admit): Promise<void> {
    const checked = this.sessionKey(key, false);
    if (!isPlainObject(value) || !Object.keys(value).every((k) => k === network)) throw new ChannelRefused("session");
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch {
      json = undefined;
    }
    if (json === undefined || json.length > SESSION_VALUE_MOST) throw new ChannelRefused("session");
    return this.turn(admit, async () => {
      const kept = await storage(this.deps.session.get<unknown>(checked));
      if (kept === undefined) {
        const keys = await storage(this.deps.session.keys(MESSAGES_SESSION_PREFIX));
        if (!keys.includes(checked) && keys.length >= SESSION_KEYS_MOST) throw new ChannelRefused("session");
      }
      const next: Record<string, unknown> = isPlainObject(kept) ? { ...kept } : {};
      if (hasOwn(value, network)) next[network] = value[network];
      else delete next[network];
      await storage(this.deps.session.set(checked, next));
    });
  }

  // -------------------------------------------------------------------------
  // The mint's records
  // -------------------------------------------------------------------------

  /**
   * minted-by.ts's `rememberRegister`, for Messages' one use of it (messaging.ts `adopt`): a Seedelf this browser
   * minted before 1.10.0 (its name in `mintedBy`, none in `mintedAt`), at the register the kept view shows it under.
   * Anything else is refused, so no worker grows the record, or puts a pair of its choosing in it.
   */
  private async remember(network: NetworkName, name: string, register: RegisterHex, admit: Admit): Promise<void> {
    const store = this.admitted(admit);
    const paid = await storage(mintedBy(store, network));
    const made = await storage(mintedAt(store, network));
    if (!hasOwn(paid, name) || hasOwn(made, name)) throw new ChannelRefused("rememberRegister");
    const view = await this.read(admit, () => this.deps.ownSeedelfs(network, false, admit));
    if (!view?.some((s) => samePair(s, { name, register }))) throw new ChannelRefused("rememberRegister");
    await storage(rememberRegister(store, network, name, register));
  }

  /**
   * minted-by.ts's `clearRemoved`, for Messages' one use of it (messaging.ts `answerAt`): a removal's mark lifted as the
   * user turns that Seedelf on, which the spending side's turn-ons hold before the press is forwarded. Refused otherwise.
   */
  private async clearRemoved(network: NetworkName, name: string, admit: Admit): Promise<void> {
    if (!(await this.deps.gates.turnedOn(network, admit)).some((p) => p.name === name)) throw new ChannelRefused("clearRemoved");
    await storage(clearRemoved(this.admitted(admit), network, name));
  }

  // -------------------------------------------------------------------------
  // The alarm
  // -------------------------------------------------------------------------

  /**
   * Messages' alarm, kept per network: on while any network's worker with a life wants it, one that hasn't said yet (a
   * service worker Chrome started again) counting as wanting it, so a worker's off never stops another's.
   */
  private async alarm(network: NetworkName, on: boolean): Promise<void> {
    this.alarmWants.set(network, on);
    const wanted = [...this.lives.keys()].some((n) => this.alarmWants.get(n) ?? true);
    await (wanted ? this.deps.alarm.start() : this.deps.alarm.stop());
  }
}
