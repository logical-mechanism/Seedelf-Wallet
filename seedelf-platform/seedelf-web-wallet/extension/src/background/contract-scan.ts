// The wallet contract, read so it scales. Koios's public tier allows 5,000
// requests a day and 1,000 rows a request, and the contract only grows, so a
// full read costs a request per 1,000 UTxOs. So it's read in full only after
// an unlock, every 30 minutes, after a refused spent input or a name move;
// otherwise only the UTxOs newer than the last block seen, usually one request.
// Both reads check mint counts for every name seen since the last full read,
// one more request per 39 names, regardless of who owns or spends them.
//
// Koios is asked the same thing either way, the whole contract (from a block
// on), so it still can't tell which UTxOs are ours: that's decided here, in
// WebAssembly, a batch of rows at a time so a lock or a page's request never
// waits for the whole contract. What's kept, in chrome.storage.session (wiped
// on lock), is only this wallet's own UTxOs and where each seedelf is (Send's
// lookup), never the whole contract.
//
// Session storage holds 10 MB for the whole extension, and anyone can add
// seedelfs to the contract, each in a UTxO with as many tokens as it holds.
// So another wallet's seedelf is kept as a few hundred bytes (a Locator: its
// outpoint, address and register), never as Koios's row. And a view that
// still can't be kept is used anyway: nothing is kept, and the next read is
// full.
//
// This wallet's own spends drop out as it makes them (spent.ts). A spend made
// with the same phrase elsewhere, or a rollback, shows at the next full read.
//
// Where the network has the wallet's own data layer (mainnet, chunk 26b), the
// contract is read from its private index instead (private-index.ts), and
// Koios's scan above is the fallback while that part is down. The index's
// feed is the same for whoever asks, so the device keeps what it settled:
// the stable cursor and this wallet's own rows as of it, sealed with the
// vault (`contract.<network>`, private-store.ts), across a lock. An unlock
// asks only what changed since that cursor, and checks only the new rows. A
// restore has no record, and starts from a snapshot of every row. The feed's
// spends are everyone's, so a spend made on another device, and a Seedelf
// removed, show at once. Each names its spender only until a read moves the
// cursor past it: that read, whichever it is, notes what such a spend of the
// wallet's own rows left in the Seedelf history itself (activity.ts
// `arrived`), so nothing about the spenders is kept.

import { t } from "../i18n";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type * as Wasm from "@seedelf/wasm";

import type { NetworkName } from "../networks";
import { SEEDELF_PREFIX } from "../shared/seedelf-name";
import type { ActivityService } from "./activity";
import { atContract, CONTRACT_V1, ownedUtxos, type ContractConfig } from "./balances";
import { registerOf, seedelfTokenOf, type RegisterHex } from "./chain";
import type { Koios, KoiosAsset, KoiosUtxo } from "./koios";
import { noteCursor } from "./feed";
import { CursorRefused, IndexDown, type IndexRow, type IndexSince, type PrivateIndex, utxoOf } from "./private-index";
import { type PrivateStore, type RecordName, UnreadableRecordError } from "./private-store";
import { outpoint, readFresh, spentSet, wait } from "./spent";
import type { Area } from "./storage";
import { phrasePin, WalletLocked, type Keys, type Wallet } from "./wallet";

export interface ScanDeps {
  wasm: typeof Wasm;
  wallet: Wallet;
  session: Area;
  koios: (network: NetworkName) => Koios;
  now: () => number;
  contract?: ContractConfig;
  sleep?: (ms: number) => Promise<void>;
  /** The private index on a network, when it's to be read now (private-index.ts `privateIndexClient`). */
  index?: (network: NetworkName) => Promise<PrivateIndex | undefined>;
  /** Where what the index's feed settled for this wallet is sealed. */
  store?: PrivateStore;
  /** The Seedelf history, which notes what a spend of the wallet's own rows left, as the read that folds it in finds it. */
  activity?: Pick<ActivityService, "arrived">;
}

/**
 * Which of this wallet's own rows each transaction spent (`txhash#index`), by that transaction's hash: the private
 * index names each spend's spender, which Koios's scan doesn't.
 */
export type SpentBy = Record<string, string[]>;

/** What the wallet needs from the contract. */
export interface ContractView {
  /** This wallet's UTxOs in the contract (its register), less what it has spent. */
  owned: KoiosUtxo[];
  /**
   * Every seedelf in the contract: its token name, and the UTxO holding it.
   * This wallet's own come as their whole rows (Remove spends them); another
   * wallet's as only what paying it reads (`seedelfRow`).
   */
  seedelfs: Record<string, KoiosUtxo>;
  /** Names without a unique holder and a unique mint. None may be used as a recipient. */
  ambiguous?: string[];
  /**
   * The transactions this read's answer from the private index named as spending this wallet's own rows: a spend made
   * with this phrase in another profile or on another device, whose change the balance reading then notes as the
   * phrase's own, never as a payment received (activity.ts `arrived`; chunk 51, gap-g9#1). Never kept: the read that
   * moves the cursor past such a spend notes its change itself (own#5). None from Koios, which names no spender.
   */
  spentBy?: SpentBy;
}

/** Where a seedelf is: all Send needs to pay it. */
interface Locator {
  txHash: string;
  txIndex: number;
  address: string;
  /** Its register, when its datum is one; without it, it can't be paid. */
  register?: RegisterHex;
}

interface Kept {
  /** Old session views collapsed duplicate holders and must be read again. */
  v: 3;
  owned: KoiosUtxo[];
  seedelfs: Record<string, Locator>;
  ambiguous: string[];
  /** Locally spent names still in the public scan, for history requests alone. */
  historyOnly?: string[];
  /** The highest block a read has seen. */
  height: number;
  /** When the contract was last read in full (ms since the epoch); 0 forces the next read to be full. */
  fullAt: number;
}

const TX_HASH = /^[0-9a-f]{64}$/;

/** chrome.storage.session, per network. */
export const SESSION_CONTRACT_PREFIX = "seedelf.contract.";

/** How long a full read stands before the next read is full again. */
export const FULL_EVERY_MS = 30 * 60_000;

/** Rows checked for ours in one turn of the wallet's queue: a few hundred milliseconds on a slow machine. */
export const OWNED_BATCH = 200;

/** Blocks read again on a catch-up, in case one was only part-read. */
const OVERLAP = 2;

/**
 * Reads the contract: from the private index where it's up, else from Koios,
 * in full when due (or `full`), otherwise only what's new. Throws if locked.
 */
export async function readContractView(
  deps: ScanDeps,
  network: NetworkName,
  { full = false } = {},
): Promise<ContractView> {
  // Keep the original unlock across the index fallback and any full rescan.
  let started: Keys | undefined;
  const same = (keys: Keys) => {
    started ??= keys;
    if (keys !== started) throw new WalletLocked(t("worker.locked"));
  };
  const index = deps.store && (await deps.index?.(network));
  if (index && deps.store) {
    try {
      return await readIndexView(deps, deps.store, index, network, same);
    } catch (e) {
      // Its part is down now: Koios's scan, which never moves the sealed cursor, so the index catches up later.
      if (!(e instanceof IndexDown)) throw e;
    }
  }
  return readKoiosView(deps, network, full, same);
}

/** The contract from Koios: today's scan, in full when due, otherwise from the last block seen. */
async function readKoiosView(deps: ScanDeps, network: NetworkName, full: boolean, same: (keys: Keys) => void): Promise<ContractView> {
  const { wasm, wallet, session, now, contract = CONTRACT_V1 } = deps;
  const key = SESSION_CONTRACT_PREFIX + network;
  const [saved, spent] = await wallet.withKeys(async (keys) => {
    same(keys);
    return [await session.get<Kept>(key), await spentSet(session)] as const;
  });
  const kept = saved?.v === 3 ? saved : undefined;
  const catchUp = !full && kept !== undefined && now() - kept.fullAt < FULL_EVERY_MS;
  const after = catchUp ? Math.max(0, kept.height - OVERLAP) : undefined;

  // Read outside the wallet's queue, so it never holds up a lock.
  // A lagging private index can still answer public credential_utxos from
  // the same old block. Get holders and mint counts from Koios together.
  const koios = deps.koios(network).koiosAlone();
  const read = () => koios.credentialUtxos([contract.walletContractHash], after);
  // The contract's own rows: Koios lists a KEY address with the contract's 28 bytes beside them, which isn't the
  // contract's, nor any Seedelf's place (`atContract`, chunk 51, x2#2).
  const rows = (await readFresh(spent, read, (r) => r, deps.sleep)).filter((u) => atContract(wasm, u, contract));
  // A catch-up cannot tell whether the old holder was spent before a new
  // holder appeared. A full read distinguishes a move from a live duplicate.
  if (catchUp && rows.some((u) => u.asset_list?.some((asset) => {
    const at = kept.seedelfs[asset.asset_name];
    return asset.policy_id === contract.seedelfPolicyId && at &&
      (at.txHash !== u.tx_hash || at.txIndex !== u.tx_index);
  }))) {
    return readKoiosView(deps, network, true, same);
  }
  const names = new Set<string>(catchUp ? [...Object.keys(kept.seedelfs), ...kept.ambiguous, ...(kept.historyOnly ?? [])] : []);
  for (const u of rows) for (const asset of seedelfAssets(u, contract)) names.add(asset.asset_name);
  const mintedOnce = await koios.mintedOnce(contract.seedelfPolicyId, [...names]);

  // Which rows are ours: a batch at a time, each its own turn in the queue,
  // with the worker's other events let in between.
  const mine: KoiosUtxo[] = [];
  for (let i = 0; i < rows.length; i += OWNED_BATCH) {
    if (i > 0) await wait(0);
    const batch = rows.slice(i, i + OWNED_BATCH);
    mine.push(
      ...(await wallet.withKeys((keys) => {
        same(keys);
        return ownedUtxos(wasm, keys, batch, contract);
      })),
    );
  }

  return wallet.withKeys(async (keys) => {
    same(keys);
    const owned = new Map(catchUp ? kept.owned.map((u) => [outpoint(u), u]) : []);
    const seedelfs: Record<string, Locator> = catchUp ? { ...kept.seedelfs } : {};
    const ambiguous = new Set(catchUp ? kept.ambiguous : []);
    for (const u of mine) owned.set(outpoint(u), u);
    for (const u of rows) {
      for (const asset of seedelfAssets(u, contract)) noteHolder(seedelfs, ambiguous, asset, u);
    }
    for (const name of names) if (!mintedOnce.has(name)) {
      delete seedelfs[name];
      ambiguous.add(name);
    }
    for (const [name, at] of Object.entries(seedelfs)) if (spent.has(`${at.txHash}#${at.txIndex}`)) delete seedelfs[name];
    let height = catchUp ? kept.height : 0;
    for (const u of rows) height = Math.max(height, u.block_height ?? 0);
    const next: Kept = {
      v: 3,
      owned: [...owned.values()].filter((u) => !spent.has(outpoint(u))),
      seedelfs,
      ambiguous: [...ambiguous],
      // Dropping just our spends from the next asset_info request would identify them to Koios.
      historyOnly: [...names].filter((name) => !seedelfs[name] && !ambiguous.has(name)),
      height,
      fullAt: catchUp ? kept.fullAt : now(),
    };
    await keep(session, key, next);
    return viewOf(next, contract);
  });
}

/**
 * The rule `Settled`'s verdicts were made under: which rows are this wallet's
 * (balances.ts `ownedUtxos`). Settled rows are never checked again, so a
 * record sealed under another is read again from a snapshot, the request every
 * wallet makes at a restore, and every row judged again by today's rule. Bumped
 * with every release that changes it: 2 since chunk 51's x2#2, where a row at
 * the KEY address carrying the contract's 28 bytes stopped being the wallet's,
 * which 1.9.1 could seal as ours for good, nobody able to spend it away
 * (gap-g6#1); 3 since its r2sign#1, where a register written with an
 * indefinite pair, `102([_ 0, [g, u]])`, which the node takes, became one
 * (chain.ts `registerOf`), so a row sealed as not ours is judged again.
 */
const SETTLED_RULE = 3;

/**
 * What the private index's feed has settled for this wallet, sealed
 * (`contract.<network>`): the stable cursor, this wallet's rows unspent as of
 * it, as the index gave them, and the newer rows already checked.
 */
interface Settled {
  /** The rule its verdicts were made under (`SETTLED_RULE`). */
  v: number;
  /** Whose: a hash of the Seedelf key's base register. A record another wallet's read wrote is never taken for this one's. */
  owner: string;
  cursor: string;
  /** When the wallet had `cursor`, by this device's clock (ms): watches read from it (feed.ts). */
  got: number;
  rows: IndexRow[];
  /** Rows made after `cursor`, by ref: whether each is this wallet's. They come again in the next answer, unchecked. */
  checked: Record<string, boolean>;
}

/** The wallet a record is for, from its keys alone. */
function ownerOf(keys: Keys): string {
  const base = keys.seedelf.baseRegister();
  try {
    return bytesToHex(sha256(new TextEncoder().encode(`seedelf.contract.owner.${base.generator}.${base.publicValue}`)));
  } finally {
    base.free();
  }
}

const slotOf = (cursor: string) => Number(cursor.slice(0, cursor.indexOf(".")));

/** A row as the record keeps it: as the index gave it, less what changes. */
const settledRow = ({ spent: _spent, ...row }: IndexRow): IndexRow => row;

/**
 * The contract from the private index: the sealed record, then what changed
 * since its cursor, only the new rows checked for ours; a snapshot first when
 * there's no record (a restore) or the feed says its cursor was rolled back.
 * Throws IndexDown when the index can't answer, and the caller reads Koios.
 */
async function readIndexView(
  deps: ScanDeps, store: PrivateStore, index: PrivateIndex, network: NetworkName, same: (keys: Keys) => void,
): Promise<ContractView> {
  const { wasm, wallet, session, contract = CONTRACT_V1 } = deps;
  const record = `contract.${network}` as RecordName;
  const key = SESSION_CONTRACT_PREFIX + network;
  // The phrase it reads for: what a spend it folds in left goes into that phrase's history alone (`arrived`).
  const pin = phrasePin();
  const owner = await wallet.withKeys((keys) => {
    same(keys);
    pin(keys);
    return ownerOf(keys);
  });
  // Every name, shared by every wallet, asked beside the feed.
  const names = index.names();
  names.catch(() => undefined);

  /** Which of `rows` are this wallet's, a batch a turn of the wallet's queue, as the scan checks them. */
  const ours = async (rows: IndexRow[]): Promise<Set<string>> => {
    const mine = new Set<string>();
    for (let i = 0; i < rows.length; i += OWNED_BATCH) {
      if (i > 0) await wait(0);
      const batch = rows.slice(i, i + OWNED_BATCH).map((r) => utxoOf(r, contract.walletContractHash, network));
      for (const u of await wallet.withKeys((keys) => {
        same(keys);
        return ownedUtxos(wasm, keys, batch, contract);
      })) {
        mine.add(outpoint(u));
      }
    }
    return mine;
  };

  const kept = await store.get<Settled>(record).catch((e: unknown) => {
    // Only a cache of the chain: one that won't open is read again from a snapshot, and written over.
    if (e instanceof UnreadableRecordError) return undefined;
    throw e;
  });
  let settled = kept?.v === SETTLED_RULE && kept.owner === owner ? kept : undefined;
  let since: IndexSince | undefined;
  try {
    since = settled && (await index.since(settled.cursor, { kept: true }));
  } catch (e) {
    // A cursor the index won't read from now: start again from a snapshot, as after a rollback under it.
    if (!(e instanceof CursorRefused)) throw e;
    settled = undefined;
  }
  if (!settled || since?.reset) {
    const snapshot = await index.snapshot();
    const mine = await ours(snapshot.rows);
    settled = {
      v: SETTLED_RULE,
      owner,
      cursor: snapshot.cursor,
      got: deps.now(),
      rows: snapshot.rows.filter((r) => mine.has(r.ref)).map(settledRow),
      checked: {},
    };
    await seal(store, record, settled);
    since = await index.since(settled.cursor);
    // Rolled back between the two: Koios this once, and a snapshot again next time.
    if (since.reset) throw new IndexDown("The private index's cursor was rolled back twice in a row.");
  }
  const changes = since!;
  if (changes.reset) throw new IndexDown("The private index's cursor was rolled back.");
  const had = deps.now();

  // Only the rows not checked before.
  const unchecked = changes.created.filter((r) => !(r.ref in settled.checked));
  const fresh = await ours(unchecked);
  const checked: Record<string, boolean> = { ...settled.checked };
  for (const r of unchecked) checked[r.ref] = fresh.has(r.ref);

  // The view at the tip: the settled rows, plus what's made that's ours, less every spend.
  const gone = new Set([...changes.spent.map((s) => s.ref), ...changes.created.filter((r) => r.spent).map((r) => r.ref)]);
  const atTip = [...settled.rows, ...changes.created.filter((r) => checked[r.ref])].filter((r) => !gone.has(r.ref));
  /** The view's own rows: those at the tip, less what this wallet has spent since (`spent`, spent.ts). */
  const ownedAtTip = (spent: Set<string>) =>
    atTip.map((r) => utxoOf(r, contract.walletContractHash, network)).filter((u) => !spent.has(outpoint(u)));
  // Which transaction spent each of those that's ours: the answer names it, the same for everyone. Only this phrase's
  // key spends them, so one this device didn't send was sent with the phrase elsewhere (chunk 51, gap-g9#1).
  const ownRefs = new Set([...settled.rows, ...changes.created.filter((r) => checked[r.ref])].map((r) => r.ref));
  const spentBy: SpentBy = {};
  const spends = [...changes.spent, ...changes.created.flatMap((r) => (r.spent ? [{ ref: r.ref, ...r.spent }] : []))];
  // A transaction's hash, or nothing it could be matched by.
  const ownSpends = spends.filter(({ ref, by }) => ownRefs.has(ref) && typeof by === "string" && TX_HASH.test(by));
  for (const { ref, by } of ownSpends) spentBy[by] = [...(spentBy[by] ?? []), ref];

  // Only what's at or below the answer's cursor is folded in; the rest comes again in the next answer.
  const cursor = slotOf(changes.cursor);
  const goneBy = new Set([
    ...changes.spent.filter((s) => s.slot <= cursor).map((s) => s.ref),
    ...changes.created.filter((r) => r.spent && r.spent.slot <= cursor).map((r) => r.ref),
  ]);
  const above = changes.created.filter((r) => r.created.slot > cursor);
  const next: Settled = {
    v: SETTLED_RULE,
    owner,
    cursor: changes.cursor,
    got: changes.cursor === settled.cursor ? (settled.got ?? had) : had,
    rows: [...settled.rows, ...changes.created.filter((r) => r.created.slot <= cursor && checked[r.ref]).map(settledRow)].filter(
      (r) => !goneBy.has(r.ref),
    ),
    checked: Object.fromEntries(above.map((r) => [r.ref, checked[r.ref]!])),
  };
  // A spend of the wallet's own rows folded in now is named by no later answer. So whichever read this is (a review's,
  // Lovejoin's due withdraw's, a balance reading's), it notes what arrived with that spender itself, before the cursor
  // is sealed past it: a lock in between fails the seal too, and the next answer names it again. Kept in the session's
  // view for a later reading instead, the spenders went with a lock, and another profile's change read as a payment
  // received (chunk 51, own#5).
  if (deps.activity && ownSpends.some((s) => s.slot <= cursor)) {
    const owned = await wallet.withKeys(async (keys) => {
      same(keys);
      return ownedAtTip(await spentSet(session));
    });
    await deps.activity.arrived(network, owned, pin, spentBy).catch(() => undefined);
  }
  if (next.cursor !== settled.cursor || unchecked.length) await seal(store, record, next);

  const named = await names;
  // A newer change feed can include a duplicate that this older names answer
  // has not seen. Read the full contract instead of paying from that answer.
  if (named.tip.slot < changes.tip.slot ||
      (named.tip.slot === changes.tip.slot && named.tip.hash !== changes.tip.hash)) {
    throw new IndexDown("The names answer is behind the contract's change feed.");
  }
  return wallet.withKeys(async (keys) => {
    same(keys);
    // The cursors it read from and was handed, for the private watches (feed.ts): the sealed one is from before a
    // lock, which a watch from before the lock reads from.
    const { cursor: before, got } = settled;
    if (typeof got === "number") await noteCursor(session, network, "contract", before, got, had);
    await noteCursor(session, network, "contract", changes.cursor, next.got);
    const spent = await spentSet(session);
    const owned = ownedAtTip(spent);
    const seedelfs: Record<string, Locator> = {};
    const ambiguous = new Set(named.ambiguous);
    const listed = new Set<string>();
    for (const { name, row } of named.names) {
      const at = utxoOf(row, contract.walletContractHash, network);
      // The index lists a shared deposit once, under its first Seedelf.
      if (seedelfTokenOf(at, contract.seedelfPolicyId) !== name || !atContract(wasm, at, contract)) continue;
      for (const asset of seedelfAssets(at, contract)) {
        if (asset.quantity === "1") listed.add(asset.asset_name);
        if (!spent.has(row.ref) && !gone.has(row.ref)) noteHolder(seedelfs, ambiguous, asset, at);
      }
    }
    // The feed may have moved one of our names since the index read it.
    // Ownership alone can never restore a name withheld by the history check.
    for (const u of owned) {
      for (const asset of seedelfAssets(u, contract)) {
        if (listed.has(asset.asset_name)) noteHolder(seedelfs, ambiguous, asset, u);
      }
    }
    // Kept for what reads the view without reading (keptContractView); a Koios read after it reads in full.
    const view: Kept = { v: 3, owned, seedelfs, ambiguous: [...ambiguous], height: 0, fullAt: 0 };
    await keep(session, key, view);
    // With this answer's spenders, for the balance reading's `arrived`: never kept.
    return { ...viewOf(view, contract), ...(ownSpends.length ? { spentBy } : {}) };
  });
}

/**
 * Seals the record. One the store refuses (local storage full) never fails
 * the reading, as a refused write of the session's view doesn't (`keep`, the
 * launch review's H5): it's only a cache of the chain, and the next reading
 * asks from the cursor still sealed. A lock still stops it.
 */
async function seal(store: PrivateStore, record: RecordName, value: Settled): Promise<void> {
  try {
    await store.set(record, value);
  } catch (e) {
    if (e instanceof WalletLocked) throw e;
  }
}

/** The view as the last read left it, without reading anything; undefined before the first. Call it while unlocked. */
export async function keptContractView(
  session: Area,
  network: NetworkName,
  contract: ContractConfig = CONTRACT_V1,
): Promise<ContractView | undefined> {
  const kept = await session.get<Kept>(SESSION_CONTRACT_PREFIX + network);
  return kept?.v === 3 ? viewOf(kept, contract) : undefined;
}

/**
 * Makes the next Koios read full: the network refused an input the kept view
 * had as unspent. The private index needs nothing: every read of it reads
 * the feed again, everyone's spends included.
 */
export async function forgetContractView(deps: Pick<ScanDeps, "wallet" | "session">, network: NetworkName) {
  const key = SESSION_CONTRACT_PREFIX + network;
  await deps.wallet.withKeys(async () => {
    const kept = await deps.session.get<Kept>(key);
    if (kept) await keep(deps.session, key, { ...kept, fullAt: 0 });
  });
}

/**
 * Keeps the view for the next read. A write session storage refuses (it's
 * full) never fails the read: nothing is kept instead, so the next read is
 * full, and this one goes on with the view it has.
 */
async function keep(session: Area, key: string, kept: Kept): Promise<void> {
  try {
    await session.set(key, kept);
  } catch {
    await session.remove(key).catch(() => undefined);
  }
}

function locatorOf(u: KoiosUtxo): Locator {
  const register = registerOf(u);
  return { txHash: u.tx_hash, txIndex: u.tx_index, address: u.address, ...(register ? { register } : {}) };
}

function seedelfAssets(u: KoiosUtxo, contract: ContractConfig): KoiosAsset[] {
  return (u.asset_list ?? []).filter((a) => a.policy_id === contract.seedelfPolicyId && a.asset_name.startsWith(SEEDELF_PREFIX));
}

/** Check quantity before reducing a row to a locator, which keeps no quantities. */
function noteHolder(seedelfs: Record<string, Locator>, ambiguous: Set<string>, asset: KoiosAsset, u: KoiosUtxo): void {
  const name = asset.asset_name;
  if (ambiguous.has(name)) return;
  const before = seedelfs[name];
  if (asset.quantity !== "1" || (before && (before.txHash !== u.tx_hash || before.txIndex !== u.tx_index))) {
    delete seedelfs[name];
    ambiguous.add(name);
  } else if (!before) {
    seedelfs[name] = locatorOf(u);
  }
}

function viewOf(kept: Kept, contract: ContractConfig): ContractView {
  const owned = new Map(kept.owned.map((u) => [outpoint(u), u]));
  const seedelfs: Record<string, KoiosUtxo> = {};
  for (const [name, at] of Object.entries(kept.seedelfs)) {
    seedelfs[name] = owned.get(`${at.txHash}#${at.txIndex}`) ?? seedelfRow(contract, name, at);
  }
  return { owned: kept.owned, seedelfs, ambiguous: kept.ambiguous };
}

/**
 * Another wallet's seedelf as a Koios row again, with what paying it reads:
 * WebAssembly checks it's in the contract, holds that seedelf and sits under
 * a register (`recipient_register`), and Send shows its address. Its ADA and
 * any other tokens aren't kept: it's never an input.
 */
function seedelfRow(contract: ContractConfig, name: string, at: Locator): KoiosUtxo {
  const g = at.register?.generator;
  const u = at.register?.publicValue;
  const row = {
    tx_hash: at.txHash,
    tx_index: at.txIndex,
    address: at.address,
    value: "0",
    stake_address: null,
    payment_cred: contract.walletContractHash,
    block_height: 0,
    // Constructor 0 of two 48-byte fields, as Koios gives it: the CBOR, which WebAssembly reads, and the JSON.
    inline_datum:
      g && u ? { bytes: `d8799f5830${g}5830${u}ff`, value: { constructor: 0, fields: [{ bytes: g }, { bytes: u }] } } : null,
    asset_list: [{ policy_id: contract.seedelfPolicyId, asset_name: name, quantity: "1", decimals: 0, fingerprint: "" }],
    reference_script: null,
    // WebAssembly's row has these too; nothing here reads them.
    epoch_no: 0,
    block_time: 0,
    is_spent: false,
  };
  return row;
}
