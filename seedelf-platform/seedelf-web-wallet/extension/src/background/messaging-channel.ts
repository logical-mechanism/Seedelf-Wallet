// Seedelf Messaging's channel (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages' own context*):
// between the spending side, the service worker, which holds the Seedelf key, and Messages' own workers, one a
// network, each with its own WebAssembly instance and that network's messaging key alone, in an offscreen document.
//
// This file is the contract both ends hold: the messages each way, every request a worker may make and what each
// answers, the names a worker's storage may use, the shape checks the spending side makes before it acts on a
// request, and how an error crosses. Structured clones only, never chrome.runtime's JSON, so bytes cross as
// transferred ArrayBuffers.
//
// A worker is the side a flaw in Messages would hand an attacker. So the spending side reads every request as it
// would a stranger's (`checkRequest`): nothing here may let a worker name a register to certify, a record outside
// Messages' families, another network's entry, or a gate (a switch, a Seedelf's turn-on, owed withdrawals).

import type { NetworkName } from "../networks";
import type { RegisterHex } from "./chain";
import { conversationRecord, PRIVATE_PREFIX, PRIVATE_RECORDS } from "./private-store";

/** The offscreen document, as the manifest's build puts it at the extension's root. */
export const MESSAGING_DOCUMENT = "offscreen.html";
/** Messages' worker script, which the document starts once a network. */
export const MESSAGING_WORKER = "messaging-worker.js";
/** The query parameter of the document's URL that carries its life's token, by which its `Client` is found. */
export const LIFE_PARAM = "life";
/** How long a lock waits for a worker to free its key and zero its memory before it closes the document anyway. */
export const WIPE_WAIT_MS = 1_000;

/** A life's token: 32 random bytes, hex, drawn by the spending side for each life of the document. */
export type LifeToken = string;

// ---------------------------------------------------------------------------------------------------------------
// The spending side → the document → a worker.
// ---------------------------------------------------------------------------------------------------------------

/** For the document itself, the only kinds it reads: start a network's worker, end one, or pass a message to one. */
export type ToDocument =
  | { kind: "worker"; network: NetworkName }
  | { kind: "end"; network: NetworkName }
  | { kind: "pass"; network: NetworkName; message: ToWorker };

/** What a worker is told. Each carries the life's token; a worker answers nothing of another life's. */
export type ToWorker =
  /**
   * The worker's start: its network, the unlock it's for (`unlockedAt`), and x_m's 32 bytes where its switch is on or
   * its withdrawals are owed (joint-security.md §4.4), in a transferred buffer the worker zeroes once its key is made.
   */
  | { kind: "start"; token: LifeToken; network: NetworkName; unlockedAt: number; key?: ArrayBuffer }
  /** x_m, handed later in the same life: the switch turned on, or withdrawals owed, after the worker started without it. */
  | { kind: "key"; token: LifeToken; key: ArrayBuffer }
  /**
   * A call of `MessagingService`'s, by its public method's name, with its arguments: a screen's, the alarm's, a Remove's.
   * `language`: the wallet's, which the worker can't read for itself, so what it says is in the user's words.
   */
  | { kind: "call"; token: LifeToken; id: number; method: ServiceMethod; args: unknown[]; language?: string }
  /** The answer to one of the worker's requests. */
  | { kind: "answer"; token: LifeToken; id: number; ok: true; value: unknown }
  | { kind: "answer"; token: LifeToken; id: number; ok: false; error: CrossedError }
  /** A lock: free the key and zero the instance's memory, then say so. The document is closed after, said or not. */
  | { kind: "wipe"; token: LifeToken };

// ---------------------------------------------------------------------------------------------------------------
// A worker → the document → the spending side, by the registration's `active.postMessage`, passed on as it came.
// ---------------------------------------------------------------------------------------------------------------

export type FromWorker =
  | { kind: "request"; token: LifeToken; network: NetworkName; id: number; op: ChannelOp; args: unknown }
  | { kind: "result"; token: LifeToken; network: NetworkName; id: number; ok: true; value: unknown }
  | { kind: "result"; token: LifeToken; network: NetworkName; id: number; ok: false; error: CrossedError }
  | { kind: "ready"; token: LifeToken; network: NetworkName }
  | { kind: "wiped"; token: LifeToken; network: NetworkName }
  /** Its WebAssembly trapped: the spending side ends this worker alone, and the wallet stays unlocked. */
  | { kind: "trapped"; token: LifeToken; network: NetworkName };

/** `MessagingService`'s public methods, which the spending side's proxy forwards: what handlers.ts, sw.ts and withdraw.ts call. */
export const SERVICE_METHODS = [
  "switch",
  "overview",
  "seenDropped",
  "thread",
  "request",
  "start",
  "restart",
  "continueIn",
  "send",
  "resend",
  "reveal",
  "accept",
  "rename",
  "remove",
  "answerAt",
  "retry",
  "clear",
  "sync",
  "syncAll",
  "post",
  "seedelfRemoved",
  "withdrawalsAtStake",
  "checkReveals",
  "pollIn",
  "whenIdle",
] as const;
export type ServiceMethod = (typeof SERVICE_METHODS)[number];

// ---------------------------------------------------------------------------------------------------------------
// The requests a worker may make, and what each answers. Nothing else (joint-security.md §4.4).
// ---------------------------------------------------------------------------------------------------------------

/** Each request's arguments, and its answer. A worker's network is the one it was started for, never an argument. */
export interface ChannelOps {
  /**
   * A certificate for the wallet's own Seedelf `name` on the worker's network: the register from the spending side's own
   * kept view, certified only where its turn-on record holds that pair (W8). Never a register from the request.
   */
  certify: { args: { name: string }; answer: { certificate: string; register: RegisterHex } | { refused: "not_held" | "not_on" | "no_view" | "not_made" } };
  /** The wallet's own Seedelfs on the network: the kept view (`read: false`), or the contract read now (`read: true`). */
  ownSeedelfs: { args: { read: boolean }; answer: Array<{ name: string; register: RegisterHex }> | undefined };
  /** A Seedelf's register by name, the contract read now, as Send's build pays one. */
  seedelfRegister: { args: { name: string }; answer: RegisterHex };
  /** A whole read of the contract's Seedelfs, name to register, for a reveal's check at the user's press. */
  revealedRegisters: { args: Record<string, never>; answer: Record<string, RegisterHex> };
  /** A sealed record of Messages' own, opened: its JSON's text, never parsed by the spending side; undefined for none. */
  recordGet: { args: { name: string }; answer: string | undefined };
  /** The record as the area holds it, still sealed (`PrivateStore.sealed`). */
  recordSealed: { args: { name: string }; answer: unknown };
  /** A record as `recordSealed` gave it, opened (`PrivateStore.open`): its JSON's text. */
  recordOpen: { args: { name: string; stored: unknown }; answer: string | undefined };
  /** Seals the record's JSON text, under Messages' budget and the area's reserve, which the spending side holds itself. */
  recordSet: { args: { name: string; json: string }; answer: { nonce: string } };
  recordRemove: { args: { name: string }; answer: void };
  recordSealedAs: { args: { name: string }; answer: string | undefined };
  /** chrome.storage.local, Messages' own keys alone (`isMessagesLocalKey`). */
  localGet: { args: { key: string }; answer: unknown };
  localSet: { args: { key: string; value: unknown }; answer: void };
  localRemove: { args: { keys: string[] }; answer: void };
  localKeys: { args: { prefix: string }; answer: string[] };
  /** chrome.storage.session, Messages' own keys, and its network's entry in each alone; `seedelf.unlockedAt` read only. */
  sessionGet: { args: { key: string }; answer: unknown };
  sessionSet: { args: { key: string; value: unknown }; answer: void };
  /** The switches, as the settings read them (a closed network's off). */
  switches: { args: Record<string, never>; answer: Partial<Record<NetworkName, boolean>> };
  /** A switch's write, accepted only where it says what the spending side already wrote (its gate). */
  switchEcho: { args: { on: boolean }; answer: void };
  /** minted-by.ts's `mintedAt` for the network: names, registers, and removals' marks. */
  mintedAt: { args: Record<string, never>; answer: Record<string, RegisterHex[]> };
  /** minted-by.ts's `mintedBy` for the network, by name alone: never who paid. */
  mintedNames: { args: Record<string, never>; answer: string[] };
  /** minted-by.ts's `rememberRegister`, applied by the spending side. */
  rememberRegister: { args: { name: string; register: RegisterHex }; answer: void };
  /** minted-by.ts's `clearRemoved`, applied by the spending side. */
  clearRemoved: { args: { name: string }; answer: void };
  /** Messages' alarm: on, or off where no network's worker wants it. */
  alarm: { args: { on: boolean }; answer: void };
  /** The worker's alarms' next runs (sw.ts `ticks`). */
  ticks: { args: Record<string, never>; answer: Array<{ at: number; lane: boolean }> };
  /** A note to the screens that the network's messages changed. */
  changed: { args: Record<string, never>; answer: void };
  /** chrome.storage.local's whole count, and one of Messages' own keys' (W11). */
  bytesInUse: { args: Record<string, never>; answer: number };
  bytesOf: { args: { key: string }; answer: number };
  /** The network's withdrawals all posted: the owed mark cleared, which only lessens what crosses. */
  owedDone: { args: Record<string, never>; answer: void };
}
export type ChannelOp = keyof ChannelOps;
export const CHANNEL_OPS = [
  "certify",
  "ownSeedelfs",
  "seedelfRegister",
  "revealedRegisters",
  "recordGet",
  "recordSealed",
  "recordOpen",
  "recordSet",
  "recordRemove",
  "recordSealedAs",
  "localGet",
  "localSet",
  "localRemove",
  "localKeys",
  "sessionGet",
  "sessionSet",
  "switches",
  "switchEcho",
  "mintedAt",
  "mintedNames",
  "rememberRegister",
  "clearRemoved",
  "alarm",
  "ticks",
  "changed",
  "bytesInUse",
  "bytesOf",
  "owedDone",
] as const satisfies readonly ChannelOp[];

// ---------------------------------------------------------------------------------------------------------------
// The names a worker's storage may use.
// ---------------------------------------------------------------------------------------------------------------

/**
 * Messages' records on `network`: the `messaging*` records of PRIVATE_RECORDS for it, by exact name, and its
 * conversations, each named by a record ID of 16 random bytes (private-store.ts `newRecordId`).
 */
export function isMessagesRecord(name: string, network: NetworkName): boolean {
  const conversations = conversationRecord(network, "");
  if (name.startsWith(conversations)) return /^[0-9a-f]{32}$/.test(name.slice(conversations.length));
  return name.startsWith("messaging") && name.endsWith(`.${network}`) && (PRIVATE_RECORDS as readonly string[]).includes(name);
}

/** Messages' keys in chrome.storage.local on `network`: its records' (sealed or a mark), under the private prefix. */
export function isMessagesLocalKey(key: string, network: NetworkName): boolean {
  return key.startsWith(PRIVATE_PREFIX) && isMessagesRecord(key.slice(PRIVATE_PREFIX.length), network);
}

/** The only prefix a worker may list keys under: its network's conversations'. */
export function isMessagesLocalPrefix(prefix: string, network: NetworkName): boolean {
  return prefix === PRIVATE_PREFIX + conversationRecord(network, "");
}

/** Messages' session keys, each a map of a network to its value, of which a worker writes its own network's alone. */
export const MESSAGES_SESSION_PREFIX = "seedelf.messaging.";
/** The one key outside Messages' a worker may read, never write: when the wallet unlocked (wallet.ts SESSION_UNLOCKED_AT). */
export const READ_ONLY_SESSION_KEYS: readonly string[] = ["seedelf.unlockedAt"];
/** The most a worker's session value may hold, as its JSON: a network's entry is a time or a small record. */
export const SESSION_VALUE_MOST = 4_096;

// ---------------------------------------------------------------------------------------------------------------
// Errors, which cross as their class's name and their message, and come back as that class where it matters.
// ---------------------------------------------------------------------------------------------------------------

/** An error as it crosses: its class, among those either side tells apart, its message, and a record's name. */
export interface CrossedError {
  name: "WalletLocked" | "NotAdmitted" | "UnreadableRecordError" | "MessagingFull" | "StorageFailed" | "Refused" | "Error";
  message: string;
  record?: string;
}

/** Whether `value` reads as an error that crossed: never trusted further than its class's name and its words. */
export function isCrossedError(value: unknown): value is CrossedError {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return typeof e.name === "string" && typeof e.message === "string" && (e.record === undefined || typeof e.record === "string");
}

// ---------------------------------------------------------------------------------------------------------------
// The spending side's shape checks, before it acts on anything a worker sent.
// ---------------------------------------------------------------------------------------------------------------

const NETWORK_NAMES: readonly NetworkName[] = ["preprod", "mainnet"];
const isNetwork = (v: unknown): v is NetworkName => typeof v === "string" && (NETWORK_NAMES as readonly string[]).includes(v);
const isToken = (v: unknown): v is LifeToken => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const isHexName = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{2,128}$/.test(v) && v.length % 2 === 0;
const isPoint = (v: unknown): boolean => typeof v === "string" && /^[0-9a-f]{96}$/.test(v);
export const isRegisterHex = (v: unknown): v is RegisterHex =>
  !!v && typeof v === "object" && isPoint((v as RegisterHex).generator) && isPoint((v as RegisterHex).publicValue) && Object.keys(v).length === 2;
const isEmpty = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0;
const only = (v: unknown, keys: readonly string[]) =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k)) && keys.every((k) => k in (v as object));

/**
 * The shape of each request's arguments, checked before anything acts on them: a request that doesn't read is
 * refused whole. The names a request may touch are checked again where it runs, against its worker's network.
 */
const ARGS: { [K in ChannelOp]: (args: unknown) => boolean } = {
  certify: (a) => only(a, ["name"]) && isHexName((a as { name: unknown }).name),
  ownSeedelfs: (a) => only(a, ["read"]) && typeof (a as { read: unknown }).read === "boolean",
  seedelfRegister: (a) => only(a, ["name"]) && isHexName((a as { name: unknown }).name),
  revealedRegisters: isEmpty,
  recordGet: (a) => only(a, ["name"]) && typeof (a as { name: unknown }).name === "string",
  recordSealed: (a) => only(a, ["name"]) && typeof (a as { name: unknown }).name === "string",
  recordOpen: (a) => only(a, ["name", "stored"]) && typeof (a as { name: unknown }).name === "string",
  recordSet: (a) => only(a, ["name", "json"]) && typeof (a as { name: unknown }).name === "string" && typeof (a as { json: unknown }).json === "string",
  recordRemove: (a) => only(a, ["name"]) && typeof (a as { name: unknown }).name === "string",
  recordSealedAs: (a) => only(a, ["name"]) && typeof (a as { name: unknown }).name === "string",
  localGet: (a) => only(a, ["key"]) && typeof (a as { key: unknown }).key === "string",
  localSet: (a) => only(a, ["key", "value"]) && typeof (a as { key: unknown }).key === "string",
  localRemove: (a) =>
    only(a, ["keys"]) && Array.isArray((a as { keys: unknown }).keys) && (a as { keys: unknown[] }).keys.every((k) => typeof k === "string"),
  localKeys: (a) => only(a, ["prefix"]) && typeof (a as { prefix: unknown }).prefix === "string",
  sessionGet: (a) => only(a, ["key"]) && typeof (a as { key: unknown }).key === "string",
  sessionSet: (a) => only(a, ["key", "value"]) && typeof (a as { key: unknown }).key === "string",
  switches: isEmpty,
  switchEcho: (a) => only(a, ["on"]) && typeof (a as { on: unknown }).on === "boolean",
  mintedAt: isEmpty,
  mintedNames: isEmpty,
  rememberRegister: (a) => only(a, ["name", "register"]) && isHexName((a as { name: unknown }).name) && isRegisterHex((a as { register: unknown }).register),
  clearRemoved: (a) => only(a, ["name"]) && isHexName((a as { name: unknown }).name),
  alarm: (a) => only(a, ["on"]) && typeof (a as { on: unknown }).on === "boolean",
  ticks: isEmpty,
  changed: isEmpty,
  bytesInUse: isEmpty,
  bytesOf: (a) => only(a, ["key"]) && typeof (a as { key: unknown }).key === "string",
  owedDone: isEmpty,
};

/** A worker's request whose shape reads: the op one of `CHANNEL_OPS`, its token and network well formed, its arguments its op's. */
export function checkRequest(message: unknown): Extract<FromWorker, { kind: "request" }> | undefined {
  if (!message || typeof message !== "object") return undefined;
  const m = message as Record<string, unknown>;
  if (m.kind !== "request" || !isToken(m.token) || !isNetwork(m.network)) return undefined;
  if (typeof m.id !== "number" || !Number.isSafeInteger(m.id) || m.id < 0) return undefined;
  if (typeof m.op !== "string" || !(CHANNEL_OPS as readonly string[]).includes(m.op)) return undefined;
  if (!ARGS[m.op as ChannelOp](m.args)) return undefined;
  return m as Extract<FromWorker, { kind: "request" }>;
}

/** Whether `message` reads as one of a worker's other messages (a result, ready, wiped, trapped), by its shape alone. */
export function checkFromWorker(message: unknown): FromWorker | undefined {
  if (!message || typeof message !== "object") return undefined;
  const m = message as Record<string, unknown>;
  if (!isToken(m.token) || !isNetwork(m.network)) return undefined;
  if (m.kind === "request") return checkRequest(message);
  if (m.kind === "ready" || m.kind === "wiped" || m.kind === "trapped") return m as FromWorker;
  if (m.kind === "result" && typeof m.id === "number" && typeof m.ok === "boolean") {
    if (m.ok === false && !isCrossedError(m.error)) return undefined;
    return m as FromWorker;
  }
  return undefined;
}
