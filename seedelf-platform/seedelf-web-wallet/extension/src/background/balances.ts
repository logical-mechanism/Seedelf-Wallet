// Balances: read the chain through Koios and work out what this wallet owns.
//
// Seedelf side: every UTxO in the wallet contract, kept when the register in
// its datum is ours (g^x == u, checked in WebAssembly), and only at the
// contract's script: asked by its hash, Koios lists the KEY address with the
// same 28 bytes too, which no one can spend (`atContract`). The contract is read
// in full only when due, otherwise from the last block seen (contract-scan.ts). This is what the CLI's
// `balance` does, and UTxOs holding a seedelf are listed as seedelfs rather
// than counted in the balance, also as in the CLI.
//
// Cardano side: every UTxO under one of the account's payment keys, whatever
// its staking part (account.ts). Keys come from the gap limit over the
// addresses that have used the account's stake key. Asking by payment key
// also leaves out what anyone can pair with our stake key: their own payment
// key or script, which proves nothing about us. The stake key's standing
// (`account_info`: the pool, the vote, the rewards) is read alongside
// (staking.ts).
//
// What the user locked, and the Cardano account's collateral, are counted in
// the balance and reported apart (coin-control.ts), fresh on every request,
// since locking a UTxO doesn't read the chain again. So is what the wallet's
// own sent transactions pay back to each side before a reading lists it, a
// payment's change or a Make private's deposit (incoming.ts), and each side
// is answered less what the wallet has spent since it was read: a kept
// reading reads right after a send, with no request, as one made then would
// (blind test §9.3). The rewards those transactions withdraw are taken out of
// the account's, as their change holds them (blind test §9.1). Each Seedelf
// says who paid for it, when the device knows (minted-by.ts), for Remove's
// default.
//
// The reading is cached per network in chrome.storage.session and wiped on lock.
// Once a private spend that pays nothing to the public account lands, only
// its private side is behind (pending.ts): the next reading reads the
// contract alone and keeps the account's side, so the account isn't read
// in the same second as the private transaction lands, which would tie the
// two by timing (privacy review §2.9). Refresh reads both.
// Session storage holds 10 MB for the whole extension, and anyone can pay
// this wallet, on either side, UTxOs holding a thousand tokens each: a
// reading too large to keep is used anyway, and read again next time.
// A reading that still lists a UTxO this wallet has spent came from a Koios
// backend that's behind (spent.ts): it's read again, a few times, and what's
// spent is left out either way.

import type * as Wasm from "@seedelf/wasm";

import type { NetworkName } from "../networks";
import type { Balances, Locked, SeedelfInfo, StakeInfo, TokenAmount } from "../shared/rpc";
import { readAccountUtxos, type Account, type PathedUtxo } from "./account";
import { registerOf, seedelfLabel, seedelfTokenOf, sumValue } from "./chain";
import {
  SESSION_ACCOUNT_ACTIVITY_PREFIX,
  SESSION_ACCOUNT_ADDRESSES_PREFIX,
  type AccountAddresses,
  type ActivityService,
} from "./activity";
import {
  SESSION_ACCOUNT_UTXOS_PREFIX,
  SESSION_TOO_LARGE_PREFIX,
  type CoinControlService,
  type ReadingUtxos,
} from "./coin-control";
import { keptContractView, readContractView } from "./contract-scan";
import { incomingOf, lessSpent, paymentOf, rewardAccountHex } from "./incoming";
import type { Koios, KoiosUtxo } from "./koios";
import { mintedBy, paidByOf, type MintedBy } from "./minted-by";
import type { PrivateIndex } from "./private-index";
import type { PrivateStore } from "./private-store";
import { heldSent } from "./sent-txs";
import { outpoint, reservedSet, spentSet } from "./spent";
import { knownPool, readStake } from "./staking";
import type { Area } from "./storage";
import {
  phraseOf,
  phrasePin,
  SESSION_BALANCES_PREFIX,
  SESSION_PRIVATE_STALE_PREFIX,
  WalletLocked,
  type Keys,
  type Wallet,
} from "./wallet";
import { isTrap } from "./wasm";

export interface ContractConfig {
  /** The wallet contract's script hash: its payment credential. */
  walletContractHash: string;
  seedelfPolicyId: string;
}

/** Contract variant 1 (seedelf-core `get_config(1, …)`). The hashes are the same on both networks. */
export const CONTRACT_V1: ContractConfig = {
  walletContractHash: "94bca9c099e84ffd90d150316bb44c31a78702239076a0a80ea4a469",
  seedelfPolicyId: "84967d911e1a10d5b4a38441879f374a07f340945bcf9e7697485255",
};

export interface BalanceDeps {
  wasm: typeof Wasm;
  wallet: Wallet;
  session: Area;
  koios: (network: NetworkName) => Koios;
  now: () => number;
  contract?: ContractConfig;
  /** Waits between readings; tests don't. */
  sleep?: (ms: number) => Promise<void>;
  /** Notes new UTxOs of ours as arrivals in the Seedelf history. */
  activity?: ActivityService;
  /** What's locked on each side. */
  coins: CoinControlService;
  /** chrome.storage.local, where the pool list is kept: a pool's ticker is looked up there first. */
  local?: Area;
  /** The sealed records: who paid for each Seedelf (minted-by.ts). */
  store?: PrivateStore;  /** The private index, where it's read now (contract-scan.ts). */
  index?: (network: NetworkName) => Promise<PrivateIndex | undefined>;
}

/** What the device holds that says who paid for each Seedelf (minted-by.ts `paidByOf`). */
type Held = Omit<Parameters<typeof paidByOf>[2], "owned">;

const NOTHING: Locked = { lovelace: "0", tokens: [], utxos: 0 };

/** Why there's no kept reading to answer from: never shown, Home keeps what it has (`get`'s `kept`). */
const NOTHING_KEPT = "No balance reading is kept.";

/** A reading, with its own UTxOs when it was too large to keep. */
interface Reading {
  balances: Balances;
  unkept?: ReadingUtxos;
}

/** chrome.storage.session: when the last reading on a network failed (ms), e.g. `seedelf.readFailed.preprod`. */
export const SESSION_READ_FAILED_PREFIX = "seedelf.readFailed.";

export class BalanceService {
  /**
   * Readings under way, by network, public account and phrase: a page on another account never joins one (release
   * review C11), nor a page of another phrase's wallet, after Remove wallet and a restore (chunk 51, e4a#1).
   */
  private readonly inFlight = new Map<string, Promise<Reading>>();
  private readonly inFlightPrivate = new Map<string, Promise<Reading>>();
  /** The last failed reading's words per network: in memory only (`readingNoted`). */
  private readonly failedWords = new Map<NetworkName, { at: number; message: string }>();

  constructor(private readonly deps: BalanceDeps) {}

  /**
   * The cached reading, or a new one when there's none or `refresh` is set. Throws if locked. `kept`: the cached
   * reading alone, never read: Home's look right after a send, which asks Koios nothing, so a private spend never
   * has the account read in the same second (privacy review §2.9, blind test §9.3). Throws with none kept.
   */
  async get(network: NetworkName, refresh = false, { kept = false }: { kept?: boolean } = {}): Promise<Balances> {
    const { balances, unkept } = kept ? await this.keptReading(network) : await this.readingNoted(network, refresh);
    const b = await this.withPoolName(network, await this.withIncoming(network, await this.withLocked(network, balances, unkept), unkept));
    const failed = await this.failedSince(network, balances.updatedAt);
    return failed ? { ...b, failed } : b;
  }

  /**
   * `reading`, noting a failure: when, kept in session storage (wiped on lock) so Home's alert follows the
   * worker's last reading rather than its own state, which Settings dropped by replacing Home (blind test E05,
   * which HM-5 meant to clear only on a good reading); its words in memory alone, as a language's words are never
   * kept. A good reading after it is newer, which is what clears it.
   */
  private async readingNoted(network: NetworkName, refresh: boolean): Promise<Reading> {
    let account: number | undefined;
    let phrase: string | undefined;
    try {
      const read = await this.reading(network, refresh);
      ({ account, phrase } = read);
      return await read.reading;
    } catch (e) {
      if (!(e instanceof WalletLocked) && !isTrap(e)) {
        const at = this.deps.now();
        const message = e instanceof Error ? e.message : String(e);
        await this.deps.wallet
          .withKeys(async (keys) => {
            // Not a reading of the account the user switched from while it ran, nor of the phrase removed while it
            // did: it says nothing of the one shown now.
            if (account !== undefined && keys.account !== account) return;
            if (phrase !== undefined && phraseOf(keys) !== phrase) return;
            this.failedWords.set(network, { at, message });
            await this.deps.session.set(SESSION_READ_FAILED_PREFIX + network, at);
          })
          .catch(() => undefined);
      }
      throw e;
    }
  }

  /** The last failed reading on `network` if it came after the reading made at `updatedAt`, with its words when held. */
  private async failedSince(network: NetworkName, updatedAt: number): Promise<Balances["failed"]> {
    const at = await this.deps.wallet
      .withKeys(() => this.deps.session.get<number>(SESSION_READ_FAILED_PREFIX + network))
      .catch(() => undefined);
    if (typeof at !== "number" || at <= updatedAt) return undefined;
    const words = this.failedWords.get(network);
    return { at, ...(words?.at === at ? { message: words.message } : {}) };
  }

  /** The cached reading as it is, even with its private side behind: what's sent since is counted against it. */
  private async keptReading(network: NetworkName): Promise<Reading> {
    const cached = await this.deps.wallet.withKeys(() => this.deps.session.get<Balances>(SESSION_BALANCES_PREFIX + network));
    if (!cached) throw new Error(NOTHING_KEPT);
    return { balances: cached };
  }

  /** When the kept reading was made, without reading anything; undefined when there's none. Throws if locked. */
  async lastRead(network: NetworkName): Promise<number | undefined> {
    const cached = await this.deps.wallet.withKeys(() =>
      this.deps.session.get<Balances>(SESSION_BALANCES_PREFIX + network),
    );
    return cached?.updatedAt;
  }

  /**
   * The reading to answer with, and the public account and phrase it's of: taken with the cached one in one turn of
   * the wallet's queue, as a switch is one (accounts.ts `use`), so the three always agree.
   */
  private async reading(
    network: NetworkName,
    refresh: boolean,
  ): Promise<{ account: number; phrase: string; reading: Promise<Reading> }> {
    const { session } = this.deps;
    const [account, phrase, cached, privateStale] = await this.deps.wallet.withKeys(
      async (keys) =>
        [
          keys.account,
          phraseOf(keys),
          refresh ? undefined : await session.get<Balances>(SESSION_BALANCES_PREFIX + network),
          !refresh && (await session.get(SESSION_PRIVATE_STALE_PREFIX + network)) !== undefined,
        ] as const,
    );
    const key = `${network}:${account}:${phrase}`;
    const of = { account, phrase };
    if (cached && !privateStale) return { ...of, reading: Promise.resolve({ balances: cached }) };
    if (cached) return { ...of, reading: this.shared(this.inFlightPrivate, key, () => this.readPrivate(network, cached, account, phrase)) };
    return { ...of, reading: this.shared(this.inFlight, key, () => this.read(network, account, phrase)) };
  }

  /** Pages asking at the same time, on the same network, account and phrase, share one reading. */
  private shared(inFlight: Map<string, Promise<Reading>>, key: string, read: () => Promise<Reading>): Promise<Reading> {
    let reading = inFlight.get(key);
    if (!reading) {
      reading = read().finally(() => inFlight.delete(key));
      inFlight.set(key, reading);
    }
    return reading;
  }

  /** What the device holds that says who paid for each Seedelf: read on the device alone, never asked of Koios. */
  private async mintRecord(network: NetworkName): Promise<MintedBy> {
    return this.deps.store ? await mintedBy(this.deps.store, network).catch(() => ({})) : {};
  }

  /**
   * The rest of `Held`, from session storage. Call it inside `withKeys`,
   * which is why `activeAccount` is passed in rather than read here: taking
   * the wallet's lock again from under it would deadlock.
   *
   * The Activity is the account the wallet is working on, so a mint worked
   * out from it is that account's (minted-by.ts). Its entries go whole: only
   * one with the account's fee says the account paid. The account's UTxOs say
   * nothing, since anyone's transaction can pay it (chunk 51, e6#1).
   */
  private async held(network: NetworkName, recorded: MintedBy, activeAccount: number): Promise<Held> {
    const activity = await this.deps.session.get<{ entries: Array<{ txHash: string; fee?: string }> }>(
      SESSION_ACCOUNT_ACTIVITY_PREFIX + network,
    );
    return { recorded, accountActivity: activity?.entries ?? [], activeAccount };
  }

  /**
   * The private side read again, the account's side as `cached` has it:
   * after a private spend landed (pending.ts). The contract is read from the
   * last block seen, as any reading does; the account isn't asked about.
   * `account`: the public account `cached` is. `phrase`: the phrase it is
   * (`read`'s).
   */
  private async readPrivate(network: NetworkName, cached: Balances, account: number, phrase: string): Promise<Reading> {
    const { wallet, session, contract = CONTRACT_V1 } = this.deps;
    const pin = phrasePin(phrase);
    const view = await readContractView(this.deps, network);
    const recorded = await this.mintRecord(network);
    const reading = await wallet.withKeys(async (keys): Promise<Reading> => {
      // The wallet removed and another phrase restored while it read: nothing of it is that phrase's (`read`).
      pin(keys);
      const utxos = (await session.get<PathedUtxo[]>(SESSION_ACCOUNT_UTXOS_PREFIX + network)) ?? [];
      const held = await this.held(network, recorded, account);
      const balances: Balances = { ...cached, seedelf: this.seedelfSide(view.owned, contract.seedelfPolicyId, held) };
      // The user switched account while it read: `cached` is the account left, never to be kept as the new one's.
      if (keys.account !== account) return { balances };
      try {
        await session.set(SESSION_BALANCES_PREFIX + network, balances);
        await session.remove(SESSION_PRIVATE_STALE_PREFIX + network);
        return { balances };
      } catch {
        // Too large to keep, as `keep` handles it: the next request reads it all again.
        await session.remove(SESSION_BALANCES_PREFIX + network, SESSION_ACCOUNT_UTXOS_PREFIX + network).catch(() => undefined);
        await session.set(SESSION_TOO_LARGE_PREFIX + network, balances.updatedAt).catch(() => undefined);
        return { balances, unkept: { owned: view.owned, account: utxos, updatedAt: balances.updatedAt } };
      }
    });
    // The history never holds up, or breaks, a balance reading. Pinned to the reading's phrase, as its own turns are: its
    // write waits its turn in the history's queue, which a Remove wallet and a restore can come before (chunk 51,
    // e4a#1's residue). With who spent the wallet's own rows, where the private index says (chunk 51, gap-g9#1).
    await this.deps.activity?.arrived(network, view.owned, pin, view.spentBy).catch(() => undefined);
    return reading;
  }

  /**
   * The reading with its pool's ticker, when the device has one now: a
   * reading never waits for it (staking.ts `readStake`), so the one asked
   * behind it shows from the next request on.
   */
  private async withPoolName(network: NetworkName, b: Balances): Promise<Balances> {
    const pool = b.cardano.staking.pool;
    if (!pool || pool.ticker) return b;
    const known = await knownPool(this.deps, network, pool.id).catch(() => undefined);
    return known ? { ...b, cardano: { ...b.cardano, staking: { ...b.cardano.staking, pool: known } } } : b;
  }

  /** The reading with what's locked on each side now: from its own UTxOs, `unkept`, when it wasn't kept. */
  private async withLocked(network: NetworkName, b: Balances, unkept?: ReadingUtxos): Promise<Balances> {
    const locked = await this.deps.coins.locked(network, unkept);
    return { ...b, seedelf: { ...b.seedelf, locked: locked.seedelf }, cardano: { ...b.cardano, locked: locked.cardano } };
  }

  /**
   * The reading as it stands now, from what the device keeps, fresh on every
   * request, with no request of its own (incoming.ts). Each side less what the
   * wallet has spent since it was read, as a reading made now would leave it
   * out; what the wallet's own sent transactions pay back to it that no
   * reading lists yet; and the account's rewards less what those withdraw,
   * which their change holds (blind test §9.1, §9.3). The private side is the
   * kept view of the contract, the newest the device has. It never breaks a
   * reading.
   */
  private async withIncoming(network: NetworkName, b: Balances, unkept?: ReadingUtxos): Promise<Balances> {
    const { wasm, wallet, session, contract = CONTRACT_V1 } = this.deps;
    try {
      return await wallet.withKeys(async (keys): Promise<Balances> => {
        const spent = await spentSet(session);
        // None kept (session storage was full): what a side lists isn't known. It's left as read, and nothing is
        // counted on it rather than a landed transaction's outputs twice (chunk 23's second review, fix round).
        const owned = unkept?.owned ?? (await keptContractView(session, network, contract))?.owned;
        const account = unkept?.account ?? (await session.get<PathedUtxo[]>(SESSION_ACCOUNT_UTXOS_PREFIX + network));
        const seedelf = owned ? { ...b.seedelf, ...lessSpent(spendableOwned(owned, contract.seedelfPolicyId), spent) } : b.seedelf;
        const cardano = account ? { ...b.cardano, ...lessSpent(account.map((p) => p.utxo), spent) } : b.cardano;
        // As long as what they spend is held back, not only 20 minutes (sent-txs.ts).
        const sent = await heldSent(session, network);
        if (!sent.length) return { ...b, seedelf, cardano };
        const addresses = await session.get<AccountAddresses>(SESSION_ACCOUNT_ADDRESSES_PREFIX + network);
        const { incoming, withdrawn } = incomingOf(wasm, sent, {
          account: account && new Set(account.map((p) => outpoint(p.utxo))),
          owned: owned && new Set(owned.map(outpoint)),
          spent,
          reserved: (await reservedSet(session, network)).inputs,
          keys: new Set(addresses?.keys ?? []),
          stake: rewardAccountHex(wasm, addresses?.stake),
          rewards: BigInt(b.cardano.staking.rewards),
          contract,
          ours: (utxos) => ownedUtxos(wasm, keys, utxos, contract),
          // The reading's own tokens too: a coin spent since took its token out of the lists, and its change has it.
          decimals: decimalsOf([...(account ?? []).map((p) => p.utxo), ...(owned ?? [])], [...b.cardano.tokens, ...b.seedelf.tokens]),
        });
        // What's withdrawn is in what's on its way: the rewards left are what can still be withdrawn, and what the
        // forms may spend with a payment (Home's spentRewards), and Home says only those are in the balance.
        const rewards = (BigInt(b.cardano.staking.rewards) - withdrawn).toString();
        return {
          ...b,
          seedelf: { ...seedelf, ...(incoming.seedelf ? { incoming: incoming.seedelf } : {}) },
          cardano: {
            ...cardano,
            ...(incoming.cardano ? { incoming: incoming.cardano } : {}),
            ...(withdrawn > 0n ? { staking: { ...cardano.staking, rewards }, withdrawing: withdrawn.toString() } : {}),
          },
        };
      });
    } catch (e) {
      if (isTrap(e)) throw e;
      return b;
    }
  }

  /**
   * A whole reading of public account `index`, the one active as it began: every key it uses is that account's.
   * `phrase`: the phrase it began under (`phraseOf`). A reading still out when the wallet is removed and another
   * phrase restored ends as a lock ends one: kept, it was that phrase's reading, its addresses that wallet's own, and
   * its private UTxOs went into that wallet's sealed history, the first reading's mark with them (chunk 51, e4a#1).
   */
  private async read(network: NetworkName, index: number, phrase: string): Promise<Reading> {
    const { wasm, wallet, session, now, contract = CONTRACT_V1 } = this.deps;
    const net = network === "mainnet" ? wasm.Network.Mainnet : wasm.Network.Preprod;
    const pin = phrasePin(phrase);

    // Network calls happen outside withKeys, so they never hold up a lock.
    const [spent, stake] = await Promise.all([
      wallet.withKeys((keys) => {
        pin(keys);
        return spentSet(session);
      }),
      wallet.withAccount(index, (keys) => {
        pin(keys);
        return keys.cardano.stakeAddress(net);
      }),
    ]);
    const [{ account, utxos }, view, staking] = await Promise.all([
      readAccountUtxos(this.deps, network, spent, { account: index, phrase }),
      // The contract: in full when due, otherwise only what's new (contract-scan.ts).
      readContractView(this.deps, network),
      readStake(this.deps, network, stake),
    ]);
    const recorded = await this.mintRecord(network);

    // The result is cached only while still unlocked, on the phrase it began under and the account it read.
    const reading = await wallet.withKeys(async (keys): Promise<Reading> => {
      pin(keys);
      const held = await this.held(network, recorded, index);
      const balances: Balances = {
        network,
        updatedAt: now(),
        seedelf: this.seedelfSide(view.owned, contract.seedelfPolicyId, held),
        cardano: this.cardanoSide(account, utxos, staking),
      };
      const unkept = { owned: view.owned, account: utxos, updatedAt: balances.updatedAt };
      // The user switched account while it read: kept, it would read as the new account's until Refresh (release
      // review C11). Only the page that switched away awaits it.
      if (keys.account !== index) return { balances, unkept };
      // Activity reads the account's transactions against these.
      const addresses: AccountAddresses = { stake: account.stake, addresses: account.addresses, keys: [...account.paths.keys()] };
      if (await keep(session, network, balances, utxos, addresses)) return { balances };
      return { balances, unkept };
    });
    // The history never holds up, or breaks, a balance reading. Pinned to the reading's phrase, as its own turns are: its
    // write waits its turn in the history's queue, which a Remove wallet and a restore can come before (chunk 51,
    // e4a#1's residue). With who spent the wallet's own rows, where the private index says (chunk 51, gap-g9#1).
    await this.deps.activity?.arrived(network, view.owned, pin, view.spentBy).catch(() => undefined);
    return reading;
  }

  /** `owned`: this wallet's contract UTxOs. `held`: what says who paid for each Seedelf. */
  private seedelfSide(owned: KoiosUtxo[], policyId: string, held: Held): Balances["seedelf"] {
    const seedelfs: SeedelfInfo[] = [];
    for (const utxo of owned) {
      const name = seedelfTokenOf(utxo, policyId);
      if (name) {
        const paid = paidByOf(utxo, name, { ...held, owned });
        // Every other token its UTxO holds, which goes with it when it's removed: anyone can mint a Seedelf beside
        // tokens of theirs, and its card said only the ADA (chunk 51, w1b#2's card).
        const tokens = sumValue([utxo]).tokens.filter((t) => !(t.policyId === policyId && t.assetName === name));
        seedelfs.push({
          outpoint: outpoint(utxo),
          assetName: name,
          label: seedelfLabel(name),
          lovelace: utxo.value,
          ...(tokens.length ? { tokens } : {}),
          ...(tokens.some((t) => t.policyId === policyId) ? { sharedDeposit: true } : {}),
          ...(paid ? { paidBy: paid.side } : {}),
          ...(paid?.account !== undefined ? { paidByAccount: paid.account } : {}),
        });
      }
    }
    const spendable = spendableOwned(owned, policyId);
    seedelfs.sort((a, b) => (a.label ?? "￿").localeCompare(b.label ?? "￿") || a.assetName.localeCompare(b.assetName));
    const { lovelace, tokens } = sumValue(spendable);
    return { lovelace: lovelace.toString(), tokens, utxos: spendable.length, seedelfs, locked: NOTHING };
  }

  private cardanoSide(account: Account, utxos: PathedUtxo[], staking: StakeInfo): Balances["cardano"] {
    const { lovelace, tokens } = sumValue(utxos.map((p) => p.utxo));
    return {
      lovelace: lovelace.toString(),
      tokens,
      utxos: utxos.length,
      addressesUsed: account.used,
      locked: NOTHING,
      staking,
    };
  }
}

/**
 * Keeps a reading for the next request, as contract-scan.ts keeps its view:
 * a write session storage refuses (it's full) never fails the reading, and
 * whether it was kept is returned. The addresses go first: they're small,
 * and Activity reads them. Then the balances, and the account's UTxOs, which
 * the UTxOs screen and what's locked read. If either can't be kept, neither
 * is, so nothing older is served in their place: the next request reads
 * again, and the lists say why they can't be shown (coin-control.ts).
 */
async function keep(
  session: Area,
  network: NetworkName,
  balances: Balances,
  utxos: PathedUtxo[],
  addresses: AccountAddresses,
): Promise<boolean> {
  const tooLarge = SESSION_TOO_LARGE_PREFIX + network;
  try {
    // A whole reading: neither side is behind.
    await session.remove(tooLarge, SESSION_PRIVATE_STALE_PREFIX + network);
    await session.set(SESSION_ACCOUNT_ADDRESSES_PREFIX + network, addresses);
    await session.set(SESSION_BALANCES_PREFIX + network, balances);
    await session.set(SESSION_ACCOUNT_UTXOS_PREFIX + network, utxos);
    return true;
  } catch {
    await session.remove(SESSION_BALANCES_PREFIX + network, SESSION_ACCOUNT_UTXOS_PREFIX + network).catch(() => undefined);
    await session.set(tooLarge, balances.updatedAt).catch(() => undefined);
    return false;
  }
}

/**
 * What the private balance counts of the wallet's contract UTxOs: those holding no seedelf (a seedelf's UTxO is
 * listed, not counted, as in the CLI), and none carrying a reference script, which can't be spent yet (see
 * script-spend.ts's spendable).
 */
function spendableOwned(owned: KoiosUtxo[], policyId: string): KoiosUtxo[] {
  return owned.filter((utxo) => !seedelfTokenOf(utxo, policyId) && !utxo.reference_script);
}

/**
 * Each token's decimals as Koios gave them in `utxos`, by `policy.asset`, where they aren't 0: what a transaction's
 * outputs don't carry, nor WebAssembly's token lists. A review built from those gives its tokens these (withdraw.ts
 * `buildRemove`), for a token off the wallet's list, which the screens otherwise show in raw units.
 */
export function decimalsOf(utxos: KoiosUtxo[], tokens: TokenAmount[] = []): Map<string, number> {
  const found = new Map<string, number>();
  for (const x of tokens) if (x.decimals) found.set(`${x.policyId}.${x.assetName}`, x.decimals);
  for (const u of utxos) {
    for (const a of u.asset_list ?? []) if (a.decimals) found.set(`${a.policy_id}.${a.asset_name}`, a.decimals);
  }
  return found;
}

/**
 * Whether `utxo` is at the wallet contract: its address's payment part the contract's SCRIPT. Koios lists a
 * credential's UTxOs by its 28 bytes, a key's and a script's alike, so asked for the contract's it lists one paid to the
 * KEY address with the same 28 bytes too. No key can spend that, and the wallet's evaluator refuses a spend that takes
 * it: under one of the user's registers it was counted in the private balance, and Max failed (chunk 51, x2#2; core's
 * `PoolBox::from_row` keeps a Lovejoin box to the same rule, `Protocol::spends_as_mix_box`).
 */
export function atContract(wasm: typeof Wasm, utxo: Pick<KoiosUtxo, "address">, contract: ContractConfig = CONTRACT_V1): boolean {
  const payment = paymentOf(wasm, utxo.address);
  return !!payment?.script && payment.hash.toLowerCase() === contract.walletContractHash;
}

/** The wallet-contract UTxOs whose register is ours (g^x == u, checked in WebAssembly), at the contract (`atContract`). */
export function ownedUtxos(wasm: typeof Wasm, keys: Keys, utxos: KoiosUtxo[], contract: ContractConfig = CONTRACT_V1): KoiosUtxo[] {
  return utxos.filter((utxo) => {
    if (!atContract(wasm, utxo, contract)) return false;
    const hex = registerOf(utxo);
    if (!hex) return false;
    const register = new wasm.Register(hex.generator, hex.publicValue);
    try {
      return keys.seedelf.isOwned(register);
    } catch (e) {
      // A trap is the WebAssembly broken, not an answer: the read stops (wasm.ts) rather than take the row for
      // someone else's, which the private index's sealed record would keep for good (contract-scan.ts).
      if (isTrap(e)) throw e;
      // Points that don't decode, or aren't in the prime-order subgroup, can't be ours to spend.
      return false;
    } finally {
      register.free();
    }
  });
}
