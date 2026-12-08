// Lovejoin, the mixer, in the worker (roadmap chunk 16).
//
// A private session's spare ADA goes through Lovejoin on its way back.
// sessions.ts asks here for the chain: WebAssembly builds all of it before
// any of it is sent (the deposit, each box fanned out, then the return),
// measured against the deployed scripts and signed with the session's key.
// sessions.ts sends it in order, each transaction on the one before's change.
//
// The boxes come back later, each on its own, after a random delay (the
// settings' range). Then, on the minute's alarm while the wallet is unlocked,
// a box of ours in the pool is withdrawn into a fresh register, paid from
// itself, with giveme.my's collateral: nothing on its way back names the
// session or an account, though Koios and giveme.my see this device send
// both ends, and a box hides only among the fan-out's leaves whose owners
// also bring them back into a Seedelf (privacy review §2.6, §5.3).
// Never the moment the wallet unlocks (privacy review §3.1): a box that came
// due while it was locked waits a fresh draw inside the stretch the unlock
// keeps it open (UNLOCK_WAIT_MS), once, so a short unlock never holds it for
// good. Nor in a run that sent anything else, nor right after the wallet's
// own send (QUIET_AFTER_SEND_MS), one a lock or a closed browser made it
// forget included. One box a run: others due at the same time wait a fresh
// short delay each (WITHDRAW_SPREAD_MS), so a wallet locked for hours
// doesn't send them all in one burst. The box that goes is one that has
// waited the delay's least since a mix last moved it, and its own chain's
// delay's least (a swap's as approved) since that chain went in, or, moved
// by someone else's mix since, the longest of those of the chains that went
// in before that move; one someone else's mix has moved since the wallet's
// chain left it if there is one (§3.6); and then the one that has waited
// longest in the pool.
// Boxes aren't remembered, they're found: other people's mixes
// move them, and the Seedelf key's check finds them wherever they are, after a
// restore too. What's kept, sealed (`lovejoin.<network>`), is the due times
// and each chain the wallet sends: its deposit, its mixes and its leaves,
// recorded before any of it is sent. A restore (Remove wallet, Forgot
// password, another browser or device) has none of those records, so a box
// no record accounts for, found when more could come back than there are
// due times, is known by the transaction that made it (tx_info): a mix made
// it, and it comes back as any box does; a deposit did, and it's held, not
// mixed yet, as a recorded chain's box is; paid by one of the phrase's public
// accounts, it's that account's. Until Koios says, it's held, and asked of
// again at each pool read (independent review M14).
//
// A chain is sent over many blocks, and only while the wallet is unlocked; a
// lock, a closed browser or an update wipes what's left of it (it waits in
// chrome.storage.session). A box that one of the wallet's chains made and
// hadn't finished mixing is still traceable to where it came from, so it
// never comes back by itself: it's shown as not mixed yet, for Mix my boxes
// again. A chain cut short isn't sent on later: its later mixes were built
// with pool boxes other people's mixes may have spent by then, so it would
// stop at the first of them, while mixing again draws fresh ones. While any
// chain is being sent, no box is withdrawn at all.
//
// Before a chain is used, Koios's Ogmios measures its first mix, given the
// unsent deposit as extra UTxOs: the check that the wallet's evaluator costs
// scripts as the network does (a hard fork can change that). If it doesn't,
// the chain doesn't start: a session's return comes back directly instead,
// and says why.
//
// The Lovejoin tile mixes too, without a session to return: from the private
// balance through a one-time account (sessions.ts's mix sessions), or from
// the public account straight in (here): its deposit and mixes, paid by the
// account and put up against its collateral, the change left in it.
//
// Mix my boxes again fans the wallet's boxes in the pool out once more (a
// chain cut short, or boxes nobody has mixed since), with no deposit, paid
// from the private balance through a mix session. While one runs, no box is
// withdrawn: its chain spends them. Once its first mix is in, those boxes
// wait again, each a fresh delay. A box a mix from a public account put in
// is that account's, which paid for that mix in the open: paying for its
// mixes from the private balance would tie the two, so it's left out unless
// the user asks, and that account pays to mix it again instead, no new tie
// (publicAgainBuild, privacy review §2.10). Never another account: that
// would tie the two accounts, so each chain records the account that paid.
//
// Koios requests: one pool read and one evaluate for a chain; one pool read
// at each unlock, only on a network where the wallet has something open in
// Lovejoin: boxes on their way back, a chain, boxes not mixed yet (a
// restored wallet finds its boxes when the Lovejoin tile opens, and opening
// it with nothing there keeps no record, privacy review §2.18); one at a
// swap's review, when its return would go through Lovejoin, used again for
// five minutes (room, §2.7); a withdraw is giveme.my plus one submit. After
// a restore, one tx_info with a pool read, for the transactions that made
// the boxes no record accounts for, each asked of once, or again at each
// read until Koios answers for it (found). And in any wallet, where a box is
// taken (Mix my boxes again, a chain's build, Bring one back now, a box
// coming back by itself), one tx_info for the boxes it may take whose making
// isn't known yet: a box someone else's mix moved has no record (made,
// independent review M14).

import { joinSentences, t } from "../i18n";
import { mixesCollateral, ownsCollateral, type LovejoinDelay, type LovejoinDepth, type LovejoinWidth } from "../shared/preferences";
import { lovejoinOn, NETWORKS, type NetworkName } from "../networks";
import type {
  LeftOutUtxo,
  LovejoinBoxValue,
  LovejoinBringWait,
  LovejoinCrowd,
  LovejoinFunding,
  LovejoinChainTx,
  LovejoinChainView,
  LovejoinHeld,
  LovejoinMixView,
  LovejoinPublicSummary,
  LovejoinStatus,
  LovejoinTokenWay,
  LovejoinUnusable,
  PendingTx,
  TokenQuantity,
} from "../shared/rpc";
import {
  boxFrom,
  isHistoryClass,
  knownBox,
  madePrivate,
  merged,
  mixedBox,
  sessionClass,
  UNKNOWN,
  unplacedBox,
  type HistoryClass,
} from "../shared/histories";
import { nothingInAccount, readAccount } from "./account";
import { MAX_PROBE } from "./accounts";
import { SESSION_ACCOUNT_ADDRESSES_PREFIX, type AccountAddresses } from "./activity";
import { MAX_DEPTH, txInputs } from "./cbor";
import { fartherKeys, GAP_LIMIT } from "./chain";
import { COLLATERAL_LOVELACE } from "./coin-control";
import {
  KoiosBusyError,
  KoiosError,
  RawJson,
  RewardsChangedError,
  SpentInputError,
  TXS_PER_REQUEST,
  type Koios,
  type KoiosTxSpends,
  type KoiosUtxo,
} from "./koios";
import { balanceAfter, moved, readBalance, readsFor, rewardsField, takingFrom, type RewardRead } from "./lovejoin-rewards";
import { chainStatus, noteCursor, type Watching } from "./feed";
import { IndexDown, type IndexRow, utxoOf } from "./private-index";
import { MaybeSentWait, settleMaybeSent, watchSent } from "./pending";
import type { PreferencesService } from "./preferences";
import { UnreadableRecordError, type PrivateStore } from "./private-store";
import { NoOwnCollateral, nothingToSpend, ownRequest, privateCollateral, readContract, type ScriptSpendDeps } from "./script-spend";
import { forgetSent, heldSent } from "./sent-txs";
import {
  forgetSpent,
  outpoint,
  rememberSpent,
  reservationOf,
  reservations,
  reservedSet,
  SESSION_RESERVED_PREFIX,
  SPENT_KEEP_MS,
  spentAt,
  spentSet,
  unspent,
  type Reservation,
} from "./spent";
import { phrasePin, SESSION_BALANCES_PREFIX, SESSION_PRIVATE_STALE_PREFIX, WalletLocked, type Keys, type PhrasePin } from "./wallet";
import { isTrap } from "./wasm";
import { CollateralError, CollateralRefusedError, StaleReviewError } from "./collateral";

/** chrome.storage.session: a mix from the public account, built and signed, waiting for Send. */
export const SESSION_LOVEJOIN_PUBLIC = "seedelf.lovejoin.public";
/** chrome.storage.session: a mix from the public account being sent, a window at a time, per network: `seedelf.lovejoin.sending.<network>`. */
export const SESSION_LOVEJOIN_SENDING = "seedelf.lovejoin.sending.";

/** A built mix is only sent within this long; after that, build again. */
const BUILT_TTL_MS = 10 * 60_000;

/**
 * Ends the refusal when Lovejoin's pool is under its floor and a Bootstrap
 * could start it instead (chunk 34: Bootstrap replaces the seed). The
 * Lovejoin page matches on it to offer that, so the worker and the page keep
 * one wording between them. It lived in `networks.ts` until chunk 19: that
 * module is imported by `vite.config.ts` (through `manifest.ts`), so a `t()`
 * there pulled i18next and all three locale files into the build's own
 * config graph.
 */
export const POOL_BOOTSTRAP = () => t("lj.poolBootstrap");

/** A mix from the public account is built or sent while the last one from it is still being sent. */
const PUBLIC_STILL_SENDING = () => t("lj.mixSending");
/**
 * A chain kept for Send whose pool's reward balance moved since it was built (rewardsMoved, chunk 43): it would be
 * refused, so it's built again rather than sent. A stale review, as the account's own staking's is.
 */
export const REWARDS_MOVED_REVIEW = () => t("lj.rewardsMovedReview");
/**
 * The network refused a Lovejoin transaction because its pool's reward balance moved as it was sent (koios.ts
 * RewardsChangedError): said in Lovejoin's words, never staking's, where a chain stops or a box's way back fails.
 */
export const REWARDS_MOVED = () => t("lj.warn.rewardsMoved");
/** The mix kept for Send isn't the one asked for, or something took its place since. */
const NOT_READY = () => t("lj.mixNotReady");
/**
 * A mix from the public account is built while a transaction of the last one
 * may have gone through, unseen yet, and the wallet is sure of it `left` ms
 * from now at the latest: one that never reached a node shows nothing, so
 * it's only known never to have gone once the wallet stops holding what it
 * spends (SPENT_KEEP_MS, two hours), and the copy says so (independent
 * review L5). Past that, only Koios not answering keeps it unsure.
 */
const publicMaybeWait = (left: number) => {
  if (left <= 0) {
    return t("lj.mixMaybeNoKoios");
  }
  const minutes = Math.max(1, Math.ceil(left / 60_000));
  const hours = Math.floor(minutes / 60);
  const hoursText = (n: number) => t("lj.hours", { count: n });
  const minutesText = (n: number) => t("lj.minutes", { count: n });
  // Hours and minutes together in one key, which places both: Spanish joins them with "y".
  const about = !hours
    ? minutesText(minutes)
    : minutes % 60
      ? t("lj.hoursMinutes", { hours: hoursText(hours), minutes: minutesText(minutes % 60) })
      : hoursText(hours);
  return t("lj.mixMaybeWait", { about });
};

/**
 * A mix from the public account stopped at a transaction that may have gone
 * through: the progress Home, the UTxOs page and the Lovejoin page ask for
 * looks for it (tx_status, and utxo_info when that says nothing) at most this
 * often on a network, as the alarm does a payment that may still go through.
 * Its Review and Send look each time (independent review L5).
 */
export const PUBLIC_LOOK_MS = 2 * 60_000;

/** A chained transaction Koios didn't answer, or asked to slow down for: tried again this many times, waiting CHAIN_BUSY_MS longer each time. */
export const CHAIN_RETRIES = 4;
export const CHAIN_BUSY_MS = 10_000;
/**
 * A chained transaction refused as spending what's already spent: tried
 * again (and looked for on chain) every CHAIN_SPENT_MS, CHAIN_SPENT_TRIES
 * times, about three minutes, several blocks. Either Koios hasn't seen its
 * parent yet, or it's this very transaction, sent by a try Koios never
 * answered and waiting in the mempool for a block (found on preprod: a
 * 49-transaction chain stopped at its 7th, which landed 15 s later).
 */
export const CHAIN_SPENT_MS = 10_000;
export const CHAIN_SPENT_TRIES = 18;

/** How one chained transaction's tries have gone so far. */
export interface ChainTries {
  /** Koios didn't answer, or asked to slow down: the transaction may have gone in. */
  busy: number;
  /** Refused as spending what's spent. */
  spent: number;
  /**
   * It may have gone in before these tries: it was sent already and hasn't
   * landed, or a send of it began and never finished (a worker stopped
   * during a back-off).
   */
  maybeSent?: boolean;
}

/**
 * How long to wait before sending a chain's transaction `i` again after `e`
 * (counting it in `tries`), or undefined when sending it again can't help.
 * Koios didn't answer, or hasn't seen a parent yet, or the transaction went
 * in already: the same transaction again, a little later, is safe, and the
 * sender looks for it on chain each time. The first transaction's inputs are
 * all on chain, so a spent one is spent, unless a try Koios didn't answer
 * sent it.
 */
export function chainRetryMs(i: number, tries: ChainTries, e: unknown): number | undefined {
  if (e instanceof KoiosBusyError) {
    if (tries.busy >= CHAIN_RETRIES) return undefined;
    tries.busy++;
    return CHAIN_BUSY_MS * tries.busy;
  }
  if (e instanceof SpentInputError && (i > 0 || tries.busy > 0 || tries.maybeSent)) {
    if (tries.spent >= CHAIN_SPENT_TRIES) return undefined;
    tries.spent++;
    return CHAIN_SPENT_MS;
  }
  return undefined;
}

/**
 * A chained transaction refused as spending what's spent while Koios
 * couldn't say whether it's on chain (tx_status didn't answer). Sent before,
 * it may be this very transaction, landed or waiting in a mempool (mayBeIn).
 */
export class SpentUnread extends SpentInputError {}

/**
 * After a submit of `txHash` refused as spending what's spent (`e`): returns
 * when it's on chain after all (sent already, by a Send pressed twice or a
 * try that got through), else throws `e`, or SpentUnread when Koios couldn't
 * say.
 */
export async function sentAlready(koios: Koios, txHash: string, e: SpentInputError): Promise<void> {
  const status = await koios.txStatus([txHash]).catch(() => undefined);
  if (!status) throw new SpentUnread(e.message);
  if (status.get(txHash) == null) throw e;
}

/**
 * Whether a send of a chain's transaction that ended in `e` may have gone in
 * after all: refused as spending what's spent while Koios couldn't say
 * whether it's on chain (SpentUnread), when it was sent before or a try
 * Koios didn't answer may have sent it. Then it's taken as sent, never
 * counted against CHAIN_SPENT_TRIES: the chain goes back to looking for it
 * on chain, and sends it again after CHAIN_RESEND_MS, however long tx_status
 * is down (final review lovejoin-6). Only a read that says it isn't on chain
 * counts, so one that can't land still stops its chain.
 */
export function mayBeIn(tries: ChainTries, e: unknown): boolean {
  return e instanceof SpentUnread && (tries.maybeSent === true || tries.busy > 0);
}

/**
 * The most transactions of a chain waiting in the mempool at once. A block
 * may use 20 billion CPU steps in scripts and a mix uses about 5.8 billion
 * (5.73 measured on preprod, 5.80 on mainnet), so a block takes 3 mixes, and
 * a node's mempool holds about two blocks' worth. A submit past that waits
 * for a block to make room, longer than Koios answers (found on preprod: a
 * long chain's submits timed out from its 7th on). Four leaves room for
 * other people's transactions; fewer would let a block take fewer of ours,
 * and make every chain longer. On mainnet other people's scripts share the
 * blocks too, so a long chain takes longer there.
 */
export const CHAIN_WINDOW = 4;
/**
 * CHAIN_WINDOW for a chain of four-box mixes (chunk 34's D3): each uses about
 * 9.9 billion steps, so a block takes two at most, and four in flight would
 * fill what a node's mempool holds (docs/lovejoin-mix-width.md).
 */
export const CHAIN_WINDOW_FOUR = 2;
/** How many of a chain whose mixes take `width` boxes wait in the mempool at once. */
export const chainWindow = (width: number) => (width >= 4 ? CHAIN_WINDOW_FOUR : CHAIN_WINDOW);
/** How often a chain being sent looks for its transactions on chain. */
export const CHAIN_POLL_MS = 5_000;
/**
 * A chain's oldest transaction in the mempool that hasn't landed after this
 * long (several blocks) is sent again: a node may have dropped it, and with
 * it every transaction of the chain after it, so they all go again, in order
 * (independent review L25). The ledger takes each once.
 */
export const CHAIN_RESEND_MS = 3 * 60_000;
/**
 * The most one call sends a chain for: about a block. The rest goes on at
 * the next call (the runner's step, the page, the alarm), so no request runs
 * near Chrome's five minutes.
 */
export const CHAIN_PUMP_MS = 20_000;

/**
 * How many of other people's boxes a session's collateral's mix draws: one mix, three wide (Tail). What a mix
 * session's review and Stop's dialog count too, to say whether that mix goes (sessions.ts tailReserve, stopCost).
 */
export const TAIL_DRAWS = 2;

/**
 * How long a session's collateral's mix keeps trying after its deposit is in (giveme.my behind or busy, a box it
 * drew gone, a lock), and how many times it's built (Tail): past either it's over, and the box waits, not mixed
 * yet, for Mix my boxes again.
 */
export const TAIL_KEEP_MS = 24 * 60 * 60_000;
export const TAIL_TRIES = 2;

/**
 * How long a session's return waits on its collateral's mix before its page offers to bring the rest back without it
 * (tailHeld): an hour from its deposit going in (the owner, 2026-10-28; 1.6.0's release review, 323-worker#3).
 * giveme.my usually signs well within it; past it the mix may still go, but nobody need wait the day (TAIL_KEEP_MS).
 */
export const TAIL_OFFER_MS = 60 * 60_000;

/**
 * How long a return waits on a collateral's deposit that isn't on chain yet, from when its chain stopped (the owner,
 * 2026-10-23): one that hasn't landed by then most likely never will (a node dropped it), and the return goes. Safe
 * even if it lands after all: it and the return spend the same UTxOs, and the network takes only one of them.
 */
export const TAIL_UNLANDED_MS = 60 * 60_000;

/**
 * How long a chain all sent is taken to be on its way into its pools, until a pool read lists a box its last
 * transaction that makes one made (mayLand): a chain ends at its last submit (pumpChain), with up to its window still
 * in the mempool, and a read lists the tip alone, so its boxes aren't there yet (1.6.0's release review,
 * 321-lj-worker#0). Several resend windows: past it a node most likely dropped them, as it may a chain's last mix after
 * it was all sent, and nothing waits for good on that. And how long a session's collateral's box, its deposit known in,
 * may be missing from a listing behind the chain before it's taken for one a mix moved (tailChain, 323-worker#5).
 */
export const LANDING_MS = 5 * CHAIN_RESEND_MS;

/** A chain being sent, kept in chrome.storage.session between calls. */
export interface ChainProgress {
  txs: LovejoinChain["txs"];
  /** The next to send. */
  next: number;
  /** Sent, and not seen on chain yet. */
  flying: string[];
  /** When each of `flying` was last sent (ms), in its order. */
  sentAt?: number[];
  /**
   * When each transaction was first tried (ms), by hash, before its submit:
   * never moved by a retry or a resend, so a private watch reads the pool's
   * feed from a cursor the wallet had before it (feed.ts).
   */
  firstTried?: Record<string, number>;
  /**
   * The transaction a send began for and hadn't finished when this was
   * saved: it may be in the mempool already, if the worker stopped partway
   * (Chrome stops an idle worker during a long back-off).
   */
  sending?: number;
  /**
   * The next transaction, refused as spending what's spent, for which those
   * in the mempool were sent again (pumpChain): refused once more, the chain
   * stops.
   */
  resentFor?: number;
  /** How many of it wait in the mempool at once (chainWindow): CHAIN_WINDOW when none, as every chain before four-box mixes. */
  window?: number;
}

/**
 * When `hashes` were first tried, for the pool's feed (feed.ts): the chain's
 * own record of it, or, on progress saved before it kept one, when each was
 * last sent.
 */
export function firstTries(chain: Pick<ChainProgress, "firstTried" | "sentAt">, hashes: string[]): number[] | undefined {
  const tried = hashes.map((h) => chain.firstTried?.[h]);
  return tried.every((at) => at !== undefined) ? (tried as number[]) : chain.sentAt;
}

/**
 * A chain's transactions as its progress has them: what each is, and whether
 * it's on chain (sent, and no longer waiting to be seen), sent and not seen
 * yet (`flying`), being sent, or not sent yet (from `next` on). For the
 * Lovejoin page, which opens each in Transaction details (chunk 25).
 *
 * The next is being sent while a send of it began and hasn't finished
 * (`sending`, through every back-off), or once a try of it Koios didn't
 * answer may have put it in (a public mix's `reached`): it may be in a
 * mempool, or on chain, already, so it's never said not to be sent
 * (independent review L5's rule; 1.3.0's release review, C29). Nor is it said to
 * be sent: the count beside the list counts only sends that finished (`next`).
 */
export function chainTxsOf(progress: ChainProgress & { reached?: number }): LovejoinChainTx[] {
  const flying = new Set(progress.flying);
  const begun = progress.sending === progress.next || progress.reached === progress.next;
  return progress.txs.map((tx, i) => ({
    txHash: tx.txHash,
    kind: tx.kind,
    state:
      i < progress.next ? (flying.has(tx.txHash) ? "sent" : "landed") : i === progress.next && begun ? "sending" : "waiting",
  }));
}

/**
 * Sends more of a chain, in order, with at most its window (CHAIN_WINDOW, or
 * the chain's own `window`) of it waiting in the mempool: it sends while there's room, looks for what it sent on chain
 * every CHAIN_POLL_MS, and returns true once all of it is sent, or false
 * after about `budgetMs`, the rest for the next call. `send` sends transaction
 * `i` (its retries included; `maybeSent`: it may be in the mempool already),
 * `onChain` says which hashes are on chain, and `save` keeps the progress
 * after each change. A read of what's on chain that Koios doesn't answer sees
 * nothing yet; once the oldest in the mempool has waited CHAIN_RESEND_MS,
 * every one there is sent again, in order. A resend refused as spent while
 * Koios still can't say is no failure: `send` returns (mayBeIn), and it's
 * looked for again. A transaction refused as spending what's spent, after
 * its tries, while those it builds on are still in the mempool as far as the
 * wallet knows, is no failure yet either: a node dropped them (the one before
 * them landed, or a block was rolled back), so they go again, in order, and
 * it goes once more at the next call, which stays well short of Chrome's
 * five minutes (independent review L25).
 */
export async function pumpChain(
  chain: ChainProgress,
  io: {
    send(i: number, maybeSent: boolean): Promise<void>;
    onChain(hashes: string[]): Promise<Set<string>>;
    save(): Promise<void>;
    sleep(ms: number): Promise<void>;
    now(): number;
    /**
     * giveme.my's signature on transaction `i` (`giveme`), put on it: true once it is, false while giveme.my can't
     * yet, to be asked again at the next call. None: nothing of the chain asks for one.
     */
    witness?(i: number): Promise<boolean>;
  },
  budgetMs: number,
): Promise<boolean> {
  // A chain saved before sends were timed counts from now.
  if (chain.sentAt?.length !== chain.flying.length) chain.sentAt = chain.flying.map(() => io.now());
  const sentAt = () => chain.sentAt!;
  // Marked before the submit, so a send cut short is known to maybe be in.
  const send = async (i: number, again: boolean) => {
    const maybeSent = again || chain.sending === i;
    chain.sending = i;
    chain.firstTried = { ...chain.firstTried };
    chain.firstTried[chain.txs[i]!.txHash] ??= io.now();
    await io.save();
    await io.send(i, maybeSent);
    delete chain.sending;
  };
  // Every one in the mempool, sent again in order: each spends the change of
  // the one before, so a node that dropped one dropped every one after it.
  // One still waiting in a mempool is refused, and tried again until it lands
  // (CHAIN_SPENT_TRIES), so under heavy congestion all of them together can
  // take longer than Chrome lets one request run. Chrome then stops the
  // worker partway: what went is saved (`sending`, `sentAt`), and the next
  // call goes on from there, at worst stopping the chain at a `next` refused
  // again, as a send that can't go does (independent review L25).
  const resend = async () => {
    for (const [k, hash] of [...chain.flying].entries()) {
      const at = chain.txs.findIndex((t) => t.txHash === hash);
      if (at < 0) continue;
      await send(at, true);
      sentAt()[k] = io.now();
      await io.save();
    }
  };
  const window = chain.window ?? CHAIN_WINDOW;
  // giveme.my signs the collateral's mix only once every transaction before it is on chain: it runs the transaction
  // through Ogmios as it is, which knows nothing of the mempool (the owner, 2026-10-23).
  const unwitnessed = () => {
    const tx = chain.txs[chain.next];
    return !!tx?.giveme && !tx.witnessed;
  };
  for (let polls = Math.ceil(budgetMs / CHAIN_POLL_MS); ; polls--) {
    if (chain.flying.length >= window || (chain.flying.length && unwitnessed())) {
      const on = await io.onChain(chain.flying).catch((e: unknown) => {
        if (e instanceof KoiosError) return new Set<string>();
        throw e;
      });
      if (on.size) {
        chain.sentAt = sentAt().filter((_, k) => !on.has(chain.flying[k]!));
        chain.flying = chain.flying.filter((h) => !on.has(h));
        await io.save();
      } else if (io.now() - sentAt()[0]! >= CHAIN_RESEND_MS) {
        await resend();
      }
    }
    while (chain.next < chain.txs.length && chain.flying.length < window) {
      if (unwitnessed()) {
        if (chain.flying.length) break;
        if (!io.witness) throw new Error(t("lj.tail.noWitness"));
        if (!(await io.witness(chain.next))) return false;
      }
      try {
        await send(chain.next, false);
      } catch (e) {
        if (!(e instanceof SpentInputError) || !chain.flying.length || chain.resentFor === chain.next) throw e;
        chain.resentFor = chain.next;
        await resend();
        return false;
      }
      chain.flying.push(chain.txs[chain.next]!.txHash);
      sentAt().push(io.now());
      chain.next++;
      await io.save();
    }
    if (chain.next >= chain.txs.length) return true;
    if (polls <= 0) return false;
    await io.sleep(CHAIN_POLL_MS);
  }
}

/**
 * A chain's progress isn't where it waits anymore, or another chain's is
 * there in its place: a lock wiped it while a send of it waited (the wallet
 * may be unlocked again since). Nothing more of it is sent, and nothing of it
 * is written back; its record says it was cut (independent review L14).
 */
export class ChainGone extends Error {
  constructor() {
    super(CHAIN_CUT());
  }
}

/**
 * Why a chain doesn't start: the pool under its floor or too thin, the
 * wallet's boxes gone, the network measuring its scripts differently. A
 * session's return then comes back directly, and its warning shows `reason`
 * (sessions.ts leftOut), so each is named `lj.skip.warn.*`: the name is what
 * keeps it checked (tests/i18n-worker-reasons.test.ts).
 */
export class LovejoinSkipped extends Error {
  constructor(readonly reason: string) {
    super(t("lj.leftOut", { reason }));
  }
}

/**
 * The network doesn't know an input a chain's first mix spends: the pool
 * read was behind (a Koios backend lagging, or a box someone mixed since).
 * `unknown`: the inputs it names, when it does. Exported for a session's
 * return that comes back directly, whose collateral's mix is reserved as
 * it's built (sessions.ts buildBack; 1.8.0's release review, P2).
 */
export class StalePool extends Error {
  constructor(readonly unknown: string[]) {
    super(t("lj.stalePool"));
  }
}

/** How many times a chain is built again, from a fresh pool read, when the network doesn't know a box it drew. */
export const STALE_POOL_TRIES = 2;

/**
 * The inputs Ogmios's answer says it doesn't know (`txhash#index`): its
 * error 3117, or 3110 for a redeemer on one. Undefined when it says
 * nothing of the kind; empty when it doesn't name them. Ogmios names an
 * evaluation's unknown input only in a 3004's reason, never read here:
 * read, it reached tailWitness, unstale and Mix again together, which wait
 * for a rework (1.8.1's release review, r2-worker#1, r2-worker#2, r2-tests#1).
 */
export function unknownInputs(answer: unknown): string[] | undefined {
  type Failure = { code?: unknown; data?: unknown };
  const error = (answer as { error?: Failure } | null)?.error;
  if (!error || typeof error !== "object") return undefined;
  const items = (Array.isArray(error.data) ? error.data : []) as Array<{ error?: Failure } | null>;
  const stale = error.code === 3117 || items.some((i) => i?.error?.code === 3110 || i?.error?.code === 3117);
  if (!stale) return undefined;
  const named = [error.data, ...items.map((i) => i?.error?.data)].flatMap((d) => {
    const refs = (d as { unknownOutputReferences?: unknown } | null)?.unknownOutputReferences;
    return Array.isArray(refs) ? (refs as Array<{ transaction?: { id?: unknown }; index?: unknown }>) : [];
  });
  return named.flatMap((r) => (typeof r.transaction?.id === "string" && Number.isInteger(r.index) ? [`${r.transaction.id}#${r.index}`] : []));
}

// Where Lovejoin sits on each network (its `mix_box` hash) and the pool's
// floor come from networks.ts (`lovejoin`), which the UI reads too.

/** Every box of the classic pool holds exactly this. */
export const LOVEJOIN_DENOM = 10_000_000n;

/**
 * The classic pool's name where the worker keys pools in memory. Never
 * written to a record: a record that names no pool is the classic pool's, as
 * every record 1.5.0 wrote is (chunk 34, 34a′).
 */
export const CLASSIC = "classic";

/**
 * A token pool as discovery found it on chain (chunk 34's 34c), WebAssembly's
 * `PoolRef`: its reference UTxO at the holder (its NFT and datum), the seed
 * its launch spent, and the holder's rows that may carry its scripts.
 * WebAssembly verifies it from the bundled templates on every call that
 * names it.
 */
export interface PoolRef {
  reference: KoiosUtxo;
  seed: { txHash: string; txIndex: number };
  scripts?: KoiosUtxo[];
}

/**
 * A pool discovery hands over that the shown-pool rule leaves out, as an earlier launch of its values turned up after
 * this device read it (lovejoin-pools.ts' `known`): read for the boxes already in it, taking no new box, for good
 * (decision 30; the merged fixes' review, MERGED-1). Named apart from its PoolRef, which goes to WebAssembly as it is.
 */
export interface CopyRef {
  copy: PoolRef;
}

/** A pool the worker reads: the classic pool, or a token pool discovery found, verified. */
export interface LovejoinPool {
  /** Its NFT's policy, P, or CLASSIC. */
  id: string;
  /** Where its boxes sit: its `mix_box` script's hash. */
  mixBox: string;
  /** What every box holds: this much ADA, and `token`, in a token pool. */
  lovelace: bigint;
  token?: TokenQuantity;
  /** How WebAssembly is told of it; none for the classic pool. */
  ref?: PoolRef;
  /** A copy (CopyRef): its boxes are read, come back and are watched as any pool's, and it takes no new box (usableNow). */
  copy?: true;
  /** `v2` for a pool on Lovejoin v2's scripts (chunk 44); none for the classic pool and 8131b1d's, both retired. */
  version?: "v2";
}

/** WebAssembly's verified view of a token pool (`lovejoin::PoolView`). */
interface PoolView {
  id: string;
  version: string;
  boxLovelace: string;
  token?: TokenQuantity;
  mixBoxHash: string;
}

/** The pool box `b` is in: its own `pool`, or the classic pool's when it names none. */
const poolOf = (b: { pool?: string }) => b.pool ?? CLASSIC;

/** Those of `items` in pool `p`. */
const inPool = <T extends { pool?: string }>(items: T[], p: string) => items.filter((b) => poolOf(b) === p);

/** Box `b` as found in pool `p`: named by its pool, unless that's the classic pool, which a record never names. */
const inThe = (p: string) => (b: OutRef): OutRef => (p === CLASSIC ? b : { ...b, pool: p });

/**
 * Whether `pool` is retired (chunk 44, the owner's calls 1 and 2 of 2026-11-05): the classic pool and every pool on
 * 8131b1d's scripts. Its boxes come back as any pool's do; it takes no new box, and mixes none of the wallet's again.
 */
export const isRetired = (pool: Pick<LovejoinPool, "id" | "version">) => pool.id === CLASSIC || pool.version !== "v2";

/** The ids of those of `reads` that are retired (isRetired): their boxes all come back, none held (sortOut). */
const retiredOf = (reads: Array<{ pool: LovejoinPool }>) => new Set(reads.filter((r) => isRetired(r.pool)).map((r) => r.pool.id));

/**
 * Of `pools`, the one a return's spare ADA and its session's 5 ₳ collateral go into (the owner's call 4, 2026-11-05):
 * the v2 ADA pool whose box holds 5 ₳, never a copy. The shown rule shows one pool of a set and values, the earliest
 * launched. None until one is shown: a return comes back directly.
 */
const adaPoolOf = (pools: LovejoinPool[]) =>
  pools.find((p) => !p.token && p.ref && !p.copy && !isRetired(p) && p.lovelace === COLLATERAL_LOVELACE);

/** A chain as WebAssembly builds it (`lovejoin::ChainResult`). */
export interface LovejoinChain {
  /**
   * `tail`: the session's collateral's deposit or mix (`collateralTail`); `giveme`: giveme.my signs it too before it's
   * sent, once every transaction before it is on chain (the collateral's mix, pumpChain); `witnessed`: its signature is
   * on it, as it's sent.
   */
  txs: Array<{ kind: "deposit" | "mix" | "back"; txCbor: string; txHash: string; fee: string; tail?: true; giveme?: true; witnessed?: true }>;
  boxes: number;
  depth: number;
  /** Every fee of the chain, the return's too. */
  fees: string;
  /**
   * What the return brings back at once: the change, the collateral and the
   * token UTxOs' ADA, less its fee. A public account's chain has no return:
   * the change that stays in the account.
   */
  returned: string;
  /** The tokens it brings back with them. */
  tokens: TokenQuantity[];
  /** How many of the funding's Seedelf UTxOs the return merged into. */
  merged: number;
  leaves: Array<{ txHash: string; txIndex: number }>;
  /** The session's UTxOs the return leaves at its account (SessionBackSummary's `leftOut`). */
  leftOut: LeftOutUtxo[];
  /** Why nothing was built: the pool's boxes are too few to mix with (a session's chain only). */
  skipped?: string;
  /** The token pool it goes into, by its id, as the worker asked; none for the classic pool. */
  pool?: string;
  /**
   * A return's across pools (chunk 34's 34e): each pool's boxes, in the chain's order, the classic pool's with no
   * `pool`. Its leaves are named by their pools.
   */
  parts?: Array<{ pool?: string; boxes: number }>;
  /** A return's tokens, and what became of each: the pool each went into, or why it came back directly. */
  ways?: LovejoinTokenWay[];
  /** Four boxes a mix (chunk 34's D3); none: three. */
  width?: 4;
  /** Four was asked, and it went three: why. */
  fellBack?: string;
  /**
   * What a box holds in its pool, and in each token pool `ways` names, by its id, for the review (34f): the 5 ₳ pool's
   * too, which a return's ADA goes into (chunk 44). None for the classic pool, whose 10 ₳ every screen knows.
   */
  values?: Record<string, LovejoinBoxValue>;
  /**
   * The session's collateral, mixed once on its way into the 5 ₳ pool `ChainWay.collateralPool` named, when what the
   * chain leaves pays for it (the owner, 2026-10-23): its deposit's box (`box`), the box its mix made of ours
   * (`leaf`, not one of `leaves`), and what both cost. Its two transactions go before the return; `returned` leaves
   * its 5 ₳ out.
   */
  collateralTail?: CollateralTail;
  /**
   * What it withdraws from each pool's `mix_logic` reward account it names, as its build read it (lovejoin-rewards.ts
   * readsFor, chunk 43): read again at Send, where one that moved since makes it a review to make again. The worker's.
   */
  balances?: RewardRead[];
}

/** A session's collateral's tail, as WebAssembly builds it (`lovejoin::TailOut`). */
export interface CollateralTail {
  box: { txHash: string; txIndex: number };
  leaf: { txHash: string; txIndex: number };
  fee: string;
}

/**
 * The 5 ₳ pool a return's collateral is mixed into (collateralPool), and its rows at `mix_box` less what another chain
 * of the wallet's will spend: its mix draws two of them. `free`: how many of those are other people's, what it draws
 * from, for a mix session's review to say whether its own chain leaves it two there (sessions.ts tailReserve; 1.8.0's
 * release review, P1).
 */
export interface CollateralPool {
  pool: LovejoinPool;
  rows: KoiosUtxo[];
  free: number;
}

/**
 * What a box holds in each of `pools`, by its id, for a review to name them (34f); and, where `said` names it, what
 * its boxes can't do today (PoolSaid), for Change's list to say beside it (chunk 51, gap-g5#1).
 */
export function valuesOf(pools: LovejoinPool[], said?: ReadonlyMap<string, PoolSaid>): Record<string, LovejoinBoxValue> {
  return Object.fromEntries(
    pools
      .filter((p) => p.id !== CLASSIC)
      .map((p) => [p.id, { lovelace: p.lovelace.toString(), ...(p.token ? { token: p.token } : {}), ...said?.get(p.id) }]),
  );
}

/**
 * What a review says of a pool it offers, under the parameters it read (LovejoinService said): its boxes can't pay
 * their own way back (`stuck`, the owner's call 34), or come back and can't pay out part of themselves on their own,
 * under S0d's least (`cantPayPart`, chunk 51's gap-g5#1). Either way it's used as any pool, and said.
 */
export type PoolSaid = { stuck?: true; cantPayPart?: true };

/** What WebAssembly's usable measured of a pool (`lovejoin::UsableResult`), as the measures here read it. */
type Measured = { why?: string; has?: string; needs?: string; alone?: boolean };

/** Whether a box back then pays out part of itself on its own, as `m` says; null where it says nothing (chunk 51, gap-g5#1). */
const aloneOf = (m: Measured): boolean | null => (typeof m.alone === "boolean" ? m.alone : null);

/**
 * The escape hatch's pick would tie an account its question didn't name (chunk 51, gap-g2#2): nothing is sent, and the
 * page asks again from a fresh read, which names it. It crosses the port as `askAgain` (ui-port.ts).
 */
export class AskAgainError extends Error {}

/**
 * How a chain is to go (chain): the width its session was approved or funded at, Settings' when none; and, for a
 * return, its tokens' pools (acrossOf): `tokens`, the pool approved or reviewed for each token by its unit (a null
 * brings it back directly), and `fills`, transactions beside the session's own whose UTxOs holding a pool's token
 * its deposit may spend (a swap's fill). None: one pool, as a mix session's chain goes.
 */
export interface ChainWay {
  width?: LovejoinWidth;
  /**
   * `only`: the tokens `tokens` names alone go into pools, any other back directly, as a swap's approval has it.
   * `most`: at most this many boxes of each token, by its unit, as the approval showed (34e's review, 10).
   */
  returns?: { tokens?: Record<string, string | null>; fills?: string[]; only?: boolean; most?: Record<string, number> };
  /** A return's 5 ₳ pool for the session's collateral (collateralPool): the collateral is mixed once on its way in. */
  collateralPool?: CollateralPool;
  /** The session was funded for that (`COLLATERAL_TAIL_RESERVE`): its boxes are counted on what's left after it. */
  collateralReserve?: boolean;
  /**
   * Its approval priced its ADA's boxes in the classic pool's 10 ₳ (a swap approved before 1.8.0, sessions.ts
   * pricedClassic): no more of them go than that pricing counts for its ADA (1.8.0's release review, critic#4).
   */
  classic?: true;
}

/**
 * A review's choice of pools for a return's tokens (Change, chunk 34's 34e), as a page sent it: each token by its
 * unit (a policy and a name, hex), a pool's id, or null for back directly. Anything else is dropped.
 */
export function poolChoice(value: unknown): Record<string, string | null> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const kept = Object.entries(value as Record<string, unknown>).filter(
    ([unit, pool]) => /^[0-9a-f]{56}(?:[0-9a-f]{2}){0,32}$/.test(unit) && (pool === null || (typeof pool === "string" && /^[0-9a-f]{56}$/.test(pool))),
  );
  return kept.length ? (Object.fromEntries(kept) as Record<string, string | null>) : undefined;
}

/** What a session's chain is built from (chain, fanOut, acrossOf). */
interface ChainCall {
  owner: string;
  index: number;
  rows: KoiosUtxo[];
  /** What its mixes put up: none only for a Bootstrap's (depth 0), whose deposit runs no script. */
  collateral?: KoiosUtxo;
  params: unknown;
  merge: KoiosUtxo[];
  depth: number;
  again: boolean;
  own: string[];
  publicToo: boolean;
  pool: LovejoinPool;
  /** The width asked: approved, funded, or Settings'. */
  asked: LovejoinWidth;
  /** Where the return mixes the session's collateral, and whether the session was funded for it (ChainWay's). */
  collateralPool?: CollateralPool;
  collateralReserve?: boolean;
  /**
   * The chain leaves the collateral's mix its two draws in that pool, where it mixes there too (tailHold): a return,
   * whose boxes are as many as the pool has room for, and Mix my boxes again, whose are as many of the wallet's own as
   * fit, the one left waiting in the pool for the next press (againBoxes; 1.8.0's release review, P1). Never the tile's
   * Mix, whose count the user chose and paid for: short of room, its collateral comes back with the rest, as its review
   * says (sessions.ts tailReserve).
   */
  holdTail?: true;
  /** Each pool's `mix_logic` reward balance, as this build read it (rewardsOf): read once a build. */
  rewards?: RewardRead[];
}

/**
 * A return's chain call across pools (acrossOf): `pool`, the 5 ₳ pool its ADA goes into, none where none is shown, its
 * tokens then going alone (1.8.0's release review, O5).
 */
type AcrossCall = Omit<ChainCall, "pool"> & { pool?: LovejoinPool };

/**
 * How many boxes go into a pool with `free` of its boxes free, `draws` drawn for each (their mixes' others), where the
 * session's collateral's mix goes into that pool too: as many as leave that mix its two draws (TAIL_DRAWS), never at
 * the cost of the one box that fits, a box of the spare ADA the more worth mixing. That one box, where the pool has
 * room for it alone, leaves the mix fewer than two, so the mix goes only if enough is left by then, which Stop's dialog
 * says (sessions.ts stopCost; 1.8.0's release review, P1). A chain's (roomIn), Mix my boxes again's count
 * (againBoxes), and Stop's dialog's, which counts the boxes as the return's chain makes them (sessions.ts priced's
 * `held`; 1.8.0's review of its fixes, r2-worker#0).
 */
export function roomLeavingTail(free: number, draws: number): number {
  const fit = (n: number) => Math.floor(Math.max(0, n) / draws);
  return Math.max(fit(free - TAIL_DRAWS), Math.min(1, fit(free)));
}

/**
 * How many boxes chain call `c` puts in `pool`, `free` of its boxes free, `draws` drawn for each (its mixes' others):
 * as many as fit, leaving its collateral's mix its two draws where the collateral goes into that pool too (ChainCall
 * `holdTail`, roomLeavingTail), as a return's ADA and its collateral share the 5 ₳ pool (chunk 44). A chain that took
 * every box there left the collateral none, so it came back with the rest, unmixed.
 */
function roomIn(c: Pick<ChainCall, "collateralPool" | "holdTail">, pool: LovejoinPool, free: number, draws: number): number {
  if (!c.holdTail || c.collateralPool?.pool.id !== pool.id) return Math.floor(Math.max(0, free) / draws);
  return roomLeavingTail(free, draws);
}

/** A session's collateral as a plan's or a chain's request names it: none for a Bootstrap's, which has none. */
function outRefOf(collateral: KoiosUtxo | undefined) {
  return collateral ? { collateral: { txHash: collateral.tx_hash, txIndex: collateral.tx_index } } : {};
}

/**
 * What a chain's request names for its collateral's tail (`lovejoin::CollateralTail`): the 5 ₳ pool and its rows, and
 * whether the session was funded for it.
 */
function collateralAsked(c: Pick<ChainCall, "collateralPool" | "collateralReserve">, rows?: KoiosUtxo[]) {
  return {
    ...(c.collateralPool?.pool.ref ? { collateralPool: c.collateralPool.pool.ref, collateralBoxes: rows ?? c.collateralPool.rows } : {}),
    ...(c.collateralReserve ? { collateralReserve: true } : {}),
  };
}

/** A built chain's `balances`: the reads its transactions' withdrawals name (readsFor), none when it names none. */
function balancesOf(reads: readonly RewardRead[] | undefined, txs: LovejoinChain["txs"]): { balances?: RewardRead[] } {
  const named = readsFor(reads ?? [], txs);
  return named.length ? { balances: named } : {};
}

/**
 * What a chain's `balances` take, all told, which its change brings into the public account: a review of a mix from it
 * counts that in its "after" (LovejoinPublicSummary `taken`; 1.8.1's release review, readers#1). None when they take none.
 */
function takenOf(balances: readonly RewardRead[] | undefined): { taken?: string } {
  const taken = (balances ?? []).reduce((sum, r) => sum + BigInt(r.lovelace), 0n);
  return taken > 0n ? { taken: taken.toString() } : {};
}

/**
 * Several transactions' outputs as one Ogmios `additionalUtxo` array, each as WebAssembly wrote it (ogmiosUtxos):
 * the arrays' items, joined, never read as JavaScript numbers, which would round a token's large amount.
 */
function joinUtxos(arrays: string[]): string {
  if (arrays.length === 1) return arrays[0]!;
  const items = arrays.map((a) => a.trim().slice(1, -1).trim()).filter(Boolean);
  return `[${items.join(",")}]`;
}

/** What the review shows before a chain is built (`lovejoin::PlanResult`). */
export interface LovejoinPlan {
  boxes: number;
  spare: string;
  mixes: number;
  mixFees: string;
}

/**
 * The sealed schedule, `lovejoin.<network>`. Its fields from 1.5.0 are the
 * classic pool's, kept where they were and meaning what they meant: a wallet
 * that never touches a token pool keeps the record it had (chunk 34, 34a′).
 * Each token pool's own are under `pools`, and every mix is followed to its
 * end under `mixes`.
 */
interface Schedule {
  /** When each of the classic pool's boxes that's on its way back is due, in ms. */
  due: number[];
  /** Each chain the wallet sent here that may still hold a box, recorded before its first transaction was. */
  chains: ChainRecord[];
  /** How many of the wallet's boxes the last pool read found not mixed yet, for Home. */
  notMixed?: number;
  /** Of those, how many Koios hasn't said the making of yet, after a restore (found): they may be mixed (M14). */
  unsure?: number;
  /**
   * Of those, how many someone else, or another device, put in under the wallet's key (someoneElses): Home doesn't
   * flag them, since there's nothing to do (chunk 51, e1a#1).
   */
  someoneElse?: number;
  /** A withdraw whose submit Koios didn't answer: it may have gone through, and is looked for before another is built. */
  withdrawing?: Withdrawing;
  /** What put a due time off, by the time (ms): so none is put off for good. */
  marks?: Record<string, DueMark>;
  /**
   * The unlock (the wallet's `unlockedAt`) whose fresh draws were made: each
   * box due by then waits one, whichever run gets here first after it
   * (unlockDraws, independent review L10).
   */
  unlock?: number;
  /**
   * The leaves of chains whose records went (RECORD_KEEP_MS), `txhash#index`,
   * and whose chain made each (ownerOf): kept while the box is still
   * there, unmoved, so the box brought back is one someone else's mix has
   * moved since (backOrder, privacy review §3.6).
   */
  leaves?: Record<string, string>;
  /**
   * Of `leaves`, those a mix of their chain made, as its record said when it went: a box a mix moved, which a stealth
   * mint takes first (mixedBoxOf). A Bootstrap's or a seed's leaves are its deposit's own boxes, never here. Nor is a
   * leaf kept before chunk 51's round three, when nothing said which: it reads as a box whose making the wallet can't
   * place (chunk 51, l2rank#3, l2still#2). Kept while `leaves` keeps it.
   */
  mixedLeaves?: string[];
  /** What made each box no record accounts for, as Koios said, by the transaction that made it (found). */
  origins?: Record<string, Origin>;
  /**
   * The public account, or the private session, whose deposit put boxes where they still are, by that deposit, once
   * its chain's record went: a seed's or a Bootstrap's, no mix after it, whose leaves are the deposit's own boxes. Such
   * a box's way back ties that account, or that session, to the private UTxO it makes (depositAccountOf,
   * depositSessionOf), whatever its mix's count says by then: entries close by count, and another box counted first
   * closes one early (1.6.0's release review, 316#1; chunk 51, l2rank#3, l2still#2: a private one's too, and one an
   * open entry still names after 1.9.1 dropped its record). Kept as an Origin is, while a read lists a box there and
   * RECORD_KEEP_MS after. No rule of how boxes come back reads it, as an Origin's `mixed` would be: a Bootstrap's held
   * box would read as not mixed yet too.
   */
  depositors?: Record<string, { account?: number; session?: number; seen: number }>;
  /**
   * The transactions that made boxes no record accounts for that a pool read
   * asked Koios of and it didn't answer for, or didn't know: each is asked
   * of again at every pool read, however many due times there are, and its
   * boxes are held until Koios says (found). By transaction, when a pool
   * read last listed a box it made (ms), which goes as an Origin's `seen`
   * does. Not those asked of only where a box is taken (made).
   */
  asking?: Record<string, number>;
  /**
   * Each token pool's own due times and counts, by the pool's id, as the
   * fields above are the classic pool's. One that holds nothing goes.
   */
  pools?: Record<string, PoolSchedule>;
  /**
   * Every mix the wallet sent, from either side and in any pool, followed
   * until its last box is back (chunk 34's session 1, 5): the hub's list.
   * None on a record 1.5.0 wrote: its chains' entries are made at the first
   * change (entries), and never again once there's a list, empty or not.
   */
  mixes?: MixEntry[];
  /**
   * The pools the wallet started (chunk 34's 34d): kept here, in a record whose
   * name says nothing new, never in one of their own (§3). For the hub (34f),
   * and the start's two checks (recordLaunch); a pool is read from only once
   * discovery finds it.
   */
  launches?: LaunchRecord[];
  /**
   * The copies a pool's one-time read found the wallet's boxes in (ours), as discovery handed them (CopyRef): read
   * at every pool read from then on, as copies (readSet). Kept here, sealed, as everything that says what's the
   * user's: discovery's own record says only that each copy was read, as on every device that found it (round two's
   * review, R2-4).
   */
  copies?: PoolRef[];
  /** Bring every box back now, from Settings (the owner's test of 1.6.0): asked, and not over yet. */
  bringing?: Bringing;
  /**
   * Each box a withdraw of Bring every box back now went for, counted back then (countBack), by box (`txhash#index`):
   * its pool, and when that withdraw went (ms). Kept while a read of that pool lists it. A node may drop that withdraw,
   * the box held as spent for SPENT_KEEP_MS, then free, and it's taken again, by the run or, after Stop, at its own
   * time: counted back once, never twice, which closed another mix early, or let a Bootstrap's held box go (1.6.0's
   * release review, wlj-2's notes). Not a box's own withdraw's: 1.5.0's records stay as they were (its gate).
   */
  counted?: Record<string, { pool: string; at: number }>;
  /**
   * Bring every box back now stopped with withdraws it sent that may not be on chain: when the last of them is no longer
   * held as spent (SPENT_KEEP_MS), the pools are read once, so a box a node dropped one of them for gets its due time
   * back, as a box found with none does (scheduleFound). It had none: its withdraw took it (wlj-2's notes). And at once,
   * the read retireOnce owes for the boxes the first unlock's run hasn't taken, which have no due time: 1.7's counts
   * dropped, a 1.7 Bootstrap's let go (1.8.0's release review, critic#3). A Stop never puts an earlier read later, and the
   * pools are read again SPENT_KEEP_MS on while a box one of the run's withdraws went for is still listed and held as
   * spent (withdrawDueNow; 1.8.0's review of its fixes, r2-critic#0).
   */
  recheck?: number;
  /**
   * Bring every box back now stopped by Stop: how many withdraws it sent, and its pool when it was one pool's. Gone, a
   * run reads as over on every page that saw it go, so a Stop on another page or tab said Done there: this says Stopped
   * (BringAllBack.tsx; 1.6.0's release review, L2). Sealed, as the run's own record is, so a worker stopped meanwhile
   * says it too. Kept until it's asked again.
   */
  bringStopped?: { back: number; pool?: string; retired?: true };
  /**
   * When the first run on 1.8.0 retired the classic pool and 8131b1d's (retireOnce, chunk 44): their Bootstraps let
   * go, a collateral's mix waiting in one over, and Bring every box back asked over them. Once a network, for good.
   */
  retired?: number;
}

/**
 * Bring every box back now (the owner's test of 1.6.0, 2026-10-20: "an emergency … get everything out of lovejoin"):
 * every box of the wallet's in every pool comes back, one withdraw after another, each sent as soon as the last was
 * taken, with none of a box's waits (bringAllBackNow). Only what's there: nothing else stops meanwhile (the owner).
 * It goes until a run finds nothing of the wallet's left, or stops after EMPTY_FAILED_RUNS runs in a row sent nothing.
 */
interface Bringing {
  /** When it was asked (ms): only the boxes there then come back (madeSince). */
  at: number;
  /** One pool's alone, from its page (its id, `classic` for the classic pool's); none: every pool's, from Settings. */
  pool?: string;
  /**
   * The retired pools' alone, with no `pool` (chunk 44): the first run on 1.8.0 asked it (retireOnce, the owner's call 3
   * of 2026-11-05). Every pool's widens it, as it widens a pool's.
   */
  retired?: true;
  /** How many withdraws it sent. */
  back: number;
  /** How many of the wallet's boxes the last run left, a chain's included: none before its first run. */
  left?: number;
  /**
   * None left to send, and this many it sent still listed in their pool: their withdraws aren't on chain yet. It's over
   * once none is (the owner's test: "when it hits zero it becomes a, confirming on chain then the final done update").
   */
  confirming?: number;
  /** Why the last box that didn't go didn't, and how many runs in a row sent nothing. */
  why?: string;
  fails?: number;
  /** It stopped there, for `why`: Settings says so until it's asked again. */
  stopped?: true;
  /** A mix built and kept for Send holds what's left, which the last run waited for (bringAllBackNow): said so. */
  held?: true;
  /**
   * What else the last run waited for, said in place of an older run's reason (LovejoinBringWait; 1.6.0's release
   * review, 321-lj-worker#1): never words, which a later language would read wrong.
   */
  waiting?: LovejoinBringWait;
  /** A withdraw it's confirming hasn't reached the chain BRING_LATE_MS after it was sent: said, and Stop offered. */
  late?: true;
}

/** A pool the wallet started: its id, its launch, and who paid (the public account's index when it did). */
interface LaunchRecord {
  id: string;
  txHash: string;
  at: number;
  from: "private" | "public";
  account?: number;
  /**
   * The set its start ran: `v2` on every record 1.8.0 writes, as every start runs v2's scripts (chunk 44). None on a
   * record from before, whose start ran 8131b1d's, as FoundPool reads a pool that names none. A pool on one set is
   * never a copy of one on another, so a start's review says only a start of its own set (startedBefore; 1.8.0's
   * release review, pr363#0).
   */
  version?: "v2";
  /**
   * What its box holds: a start of the same values before a look finds this one would make a copy, which its review
   * says (lovejoin-launch.ts; 1.6.0's release review, 318-worker#1). None on a record from before.
   */
  box?: { lovelace: string; token?: TokenQuantity };
  /** The hash its review showed, where Send sent the build without the certificate in its place: Send asked again for it is told it went. */
  reviewed?: string;
}

/** A token pool's due times and counts, as the classic pool's are the schedule's own fields. */
interface PoolSchedule {
  due: number[];
  notMixed?: number;
  unsure?: number;
  someoneElse?: number;
}

/**
 * One mix, as the hub follows it to its end (chunk 34's session 1, 5): its
 * chain's (ChainRecord `id`), and how many of its boxes in each pool are
 * back. Its chain's record says how it's being sent, and goes as it always
 * did; this stays until every box is back, or taken into a later mix. No
 * rule of how boxes come back reads it, but Bootstrap's hold (bootstrapOf).
 */
interface MixEntry {
  id: string;
  /**
   * Its chain's deposit (ChainRecord `deposit`), where it has one: a Bootstrap's boxes are first looked for there
   * (bootstrapOf). Not `id`: a session's chain ends with its return, so its id is the return's.
   */
  deposit?: string;
  /** When its chain was recorded (ms). */
  at: number;
  /** A session's return or mix (its index); or the public account that paid (its index). */
  session?: number;
  account?: number;
  again?: true;
  seed?: true;
  /** Bootstrap: its boxes never come back by themselves (bootstrapOf), until `released`. */
  bootstrap?: true;
  /** Bring them all back: its boxes are no longer held, and come back by themselves, one a run. */
  released?: true;
  /**
   * A Bootstrap's: a pool read listed a box where its deposit put them, so it went in. One whose record goes with
   * none ever listed never landed (dropped, rolled back), and stops holding the wallet's other boxes in its place
   * (sortOut; 1.6.0's release review, STATE-5).
   */
  found?: true;
  /** Its boxes in each pool (`pool` none: the classic pool's), how many came back, and how many a later mix took. */
  shares: Array<{ pool?: string; boxes: number; back?: number; moved?: number }>;
  /** Cleared from Your mixes (the owner's test of 1.6.0): the hub's list alone reads it; nothing it does changes. */
  cleared?: true;
}

/**
 * What made one of the wallet's boxes that no record of its accounts for: a
 * restore (Remove wallet, Forgot password, another browser or device) has
 * none of its chains' records. Read from the transaction that made it
 * (tx_info), once, and kept, sealed, by that transaction (independent review
 * M14).
 */
interface Origin {
  /**
   * One of its inputs sat at Lovejoin's mix_box: a mix made it, so it was
   * mixed once at least, and it comes back as any box does. A chain cut after
   * its first mix counts as mixed here, though the device that sent it holds
   * a box its later mixes didn't reach as not mixed yet (unmixedOf): the
   * record that says so is gone. None did: a deposit made it, so it was never
   * mixed, and it's held as a recorded chain's box not mixed yet is. The
   * classic pool's `mix_box`; a token pool's is in `mixedIn` (mixedFor).
   */
  mixed: boolean;
  /** The token pools (their ids) whose `mix_box` one of its inputs sat at: a mix in that pool made its boxes there. */
  mixedIn?: string[];
  /**
   * One of its inputs was a public account's: its box, as one a mix from
   * the account put in is (fromPublic), which the private balance never pays
   * to mix unless asked (privacy review §2.10).
   */
  public?: true;
  /** Which public account's (its index), with `public`: none is account 0, as 1.1.0 kept it with one account. */
  account?: number;
  /**
   * Where no public account was found among its inputs: those inputs' payment and stake keys, those at a Lovejoin
   * mix_box left out, and the accounts (their indexes) they were judged against (accountKeys: the active one, every one
   * known, the first MAX_PROBE). An account the wallet comes to know later (one added back by its number after a
   * restore, 24 or more, is never derived unless known) has them judged again, on the device, asking nobody: kept as
   * judged then, its deposit's boxes read as the private balance's for good (chunk 51, gap-g6#2). None of the two: kept
   * before they were, judged against accounts no record names (rejudge). A deposit's inputs also say whether a
   * one-time account of the phrase's paid it, read as they're needed, or someone else did (someoneElsesOf, e1a#1).
   */
  inputs?: InputKeys[];
  judged?: number[];
  /**
   * When a pool read last listed a box it made (ms). It goes RECORD_KEEP_MS
   * after, as a chain's record does: a listing that's behind may not show a
   * box yet, and one looked up again costs a request.
   */
  seen: number;
}

/** A transaction's input as its payment and stake keys (hex): inputsOf's. */
type InputKeys = { cred?: string; stake?: string };

/** A public account's keys as accountKeys derives them (hex). */
type AccountKeys = { account: number; payment: Set<string>; stake?: string };

/** What Koios said made a box (madeBy), before it's kept. */
type Told = Pick<Origin, "mixed" | "mixedIn" | "public" | "account" | "inputs" | "judged">;

/**
 * Which public account spent one of `inputs`, by one of its payment keys: never by its stake key alone, which anyone
 * can pair with a payment key of their own (madeBy).
 */
const whoseInputs = (accounts: AccountKeys[], inputs: InputKeys[]): number | undefined =>
  inputs.map((k) => (k.cred === undefined ? undefined : accounts.find((a) => a.payment.has(k.cred!))?.account)).find((n) => n !== undefined);

/** Whether what made a box (`o`) says a mix in pool `p` made it: the classic pool's `mixed`, or a token pool's `mixedIn`. */
const mixedFor = (o: Pick<Origin, "mixed" | "mixedIn"> | undefined, p: string): boolean | undefined =>
  o === undefined ? undefined : p === CLASSIC ? o.mixed : (o.mixedIn ?? []).includes(p);

/** Why a due time was drawn again. */
interface DueMark {
  /**
   * At an unlock: a later unlock doesn't draw it again, so it goes at the
   * next run (privacy review §3.1). A push for a send the wallet forgot
   * leaves the next unlock its draw (quiet, independent review M10).
   */
  unlock?: true;
  /** How often the wallet's own sends pushed it: after QUIET_PUSHES, it goes anyway. */
  pushes?: number;
}

/**
 * A withdraw that may have gone through, signed as it was sent, and when it
 * was sent first and last (ms). Kept before it's first sent, so a lock, a
 * closed browser or a stopped worker while Koios is asked never loses it
 * (independent review M1).
 */
interface Withdrawing {
  txHash: string;
  txCbor: string;
  lovelace: string;
  fee: string;
  /** Its box's pool, a token pool's (none: the classic pool's), and the token it brings back with its ADA. */
  pool?: string;
  token?: TokenQuantity;
  /** Its box was one a Bootstrap held (bootstrapOf), brought back by hand: it counts against that Bootstrap (countBack). */
  bootstrap?: true;
  /**
   * Which Bootstrap held it (its MixEntry `id`), as the read it was taken from found it (holderOf), with `bootstrap`:
   * it counts against that one (1.6.0's release review, 316#0). None on one kept before, which countBack credits by
   * where its box sat.
   */
  holder?: string;
  /**
   * The public account paid its fee (chunk 34's escape hatch): its box is `box`, since the account's UTxO is an
   * input too, and which one comes first says nothing. One the private balance paid (the owner's call 36) names its
   * `box` too, with no `paid`: it spent a Seedelf UTxO beside it.
   */
  paid?: true;
  box?: { txHash: string; txIndex: number };
  /**
   * The private balance paid its fee (the owner's call 36): what its history says the private UTxO it makes came
   * from, the box's way back merged with the UTxO that paid, and any account `ties` names (tiedOrigin), as withdrawOne
   * wrote it. `lovelace` is then what came in: the output less that UTxO, which was private already. Or, paid or not,
   * what the wallet knows put the box there: a box a mix moved, marked so; a private session's deposit, its session's
   * money; anything else the wallet can't place, someone else's box under its key included, a box of unknown making
   * (unplacedBox; chunk 51, time#1, still#1, e1a#1, round three; the owner's answer 4 to B15).
   */
  origin?: HistoryClass;
  /**
   * The public accounts its way back ties to the private UTxO it makes, on chain: the one that paid its fee (`paid`),
   * and the one whose deposit made its box, when no mix moved it since (depositAccountOf). Its history says so
   * (tiedOrigin; 1.6.0's release review, PRIV-3). None: a box back from Lovejoin, tied to nothing.
   */
  ties?: number[];
  at: number;
  sentAt: number;
  /**
   * Not sent again before this (ms): a fresh draw at an unlock, or the
   * wallet's own send was too close (independent review M11).
   */
  waitUntil?: number;
  /** How often its own sends put it off since it was last sent: after QUIET_PUSHES, it goes anyway. */
  pushes?: number;
  /** Its wait was drawn at an unlock: a later unlock doesn't draw it again (DueMark `unlock`). */
  unlock?: true;
  /**
   * The due time its box had, taken out of `due` as this was kept: it goes
   * with the box once the withdraw went, and is back once it never did
   * (dropWithdrawing). So a record a lock kept in place never leaves a
   * second due time behind for a box already gone (final review F5).
   * Its pool's (`pool`).
   */
  due?: number;
  /**
   * Bring every box back now sent it: once it went, its box is kept as counted back (Schedule `counted`, 1.6.0's
   * release review, wlj-2's notes).
   */
  bring?: true;
}

/**
 * WebAssembly's words when no UTxO of the private balance pays for a box's way back (seedelf-wasm's NO_PRIVATE_PAYS):
 * told apart from its other errors, and said in the user's language (lj.privatePayNone).
 */
const NO_PRIVATE_PAYS = /holds no UTxO of ADA alone that pays for this box's way back/;

/** The box withdraw `w` spends: the one it names, or its one input, a box-paid withdraw's. */
function withdrawn(w: Withdrawing): OutRef | undefined {
  if (w.box) return { ...w.box, ...(w.pool ? { pool: w.pool } : {}) };
  try {
    const [first] = txInputs(hexBytes(w.txCbor));
    const at = first?.lastIndexOf("#") ?? -1;
    return first && at > 0 ? { txHash: first.slice(0, at), txIndex: Number(first.slice(at + 1)), ...(w.pool ? { pool: w.pool } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

/** Koios didn't answer a withdraw's submit: it may have gone through. */
class WithdrawMaybeSent extends Error {
  constructor(
    message = t("lj.boxMaybeSent"),
  ) {
    super(message);
  }
}

/**
 * Something else of the wallet's went out while a due box's withdraw was built (Koios read its pool's reward account,
 * giveme.my answered): sent now, the withdraw would follow it by seconds, the pairing the quiet after a send keeps
 * apart (QUIET_AFTER_SEND_MS; chunk 51, x4#1). Nothing of it is kept: its box keeps its due time, which the next run's
 * quiet pushes, as for any send. The runner's alone, which says nothing of it.
 */
class SentMeanwhile extends Error {}

/** A chain through Lovejoin, as the sealed schedule keeps it. */
interface ChainRecord {
  /** Its last transaction's hash: the return, or a public mix's last mix. */
  id: string;
  /** A session's return or mix (its index); none for a mix from the public account. */
  session?: number;
  /**
   * A mix from a public account: which account paid it (its index), whose keys built and signed it. None on one
   * 1.1.0 recorded, which had account 0 alone.
   */
  account?: number;
  /** Where it waits while it's being sent (chrome.storage.session). */
  progress: string;
  deposit?: string;
  mixes: string[];
  /** Where the wallet's boxes end up, mixed all the way: each in its pool (OutRef `pool`). */
  leaves: OutRef[];
  /** Its boxes, in every pool. */
  boxes: number;
  /**
   * Of `boxes`, how many went to each token pool, by its id; the rest are
   * the classic pool's (shareOf). None: all of them are. A chain may span
   * pools: one deposit, the mixes in each, one return.
   */
  pools?: Record<string, number>;
  /** The wallet's boxes mixed again, with no deposit. */
  again?: boolean;
  /**
   * A seed: a deposit with no mixes (publicBuild's `seed`). Its boxes sit in
   * the pool with no due time, for other people to mix with, until the user
   * brings one back: `sortOut` holds deposits back, and no due times are
   * drawn for it when it lands.
   */
  seed?: boolean;
  /**
   * Bootstrap (chunk 34's session 1, 6 and 18): a deposit with no mixes, as a
   * seed's is, whose boxes never come back by themselves. They stay for
   * other people to mix with, held by its MixEntry (bootstrapOf), until the
   * user brings them back.
   */
  bootstrap?: true;
  total: number;
  sent: number;
  at: number;
  /** Its boxes' withdraws are set: its deposit is in, or, mixing again, its first mix. */
  scheduled?: boolean;
  /** All sent. */
  done?: boolean;
  /** Why it stopped partway, in the language the worker had then: for the page, never for a rule to read. */
  stopped?: string;
  /**
   * It stopped because its progress went (CHAIN_CUT): a lock, a closed
   * browser or an update. A flag of its own, since `stopped` is words; a
   * record from before it has the words alone, in English (wasCut).
   */
  cut?: true;
  /** When it was all sent, or stopped. */
  ended?: number;
  /**
   * Its last transaction that makes a box is known in: a pool read listed a box it made, or every box the chain left
   * (landedBy), or a watch saw it land (landedDeposit). Every box of it is in its pool. Until then, once it's all sent,
   * its boxes may still be on their way, LANDING_MS at most (mayLand).
   */
  landed?: true;
  /**
   * How many of its boxes it left not mixed yet, whose due times went: they
   * never come back by themselves (unschedule). Counted so none goes twice.
   * The classic pool's; each token pool's in `unscheduledIn`, by its id.
   */
  unscheduled?: number;
  unscheduledIn?: Record<string, number>;
  /**
   * Once it stopped: how many of its boxes a pool read last found it left not
   * mixed yet, still the wallet's, and whether one ever found any of them
   * (`found`). Found, none left since, and nothing of it that may still have
   * gone through: it has nothing more to ask of the user, and the Lovejoin
   * page and Home no longer show it, while the record lives out its
   * RECORD_KEEP_MS for the rules that read it (shown). One whose boxes no
   * read has found yet (its deposit not in yet) is still shown.
   */
  left?: number;
  found?: true;
  /** Four boxes a mix (chunk 34's D3), for its view; none: three, as every chain before. No rule reads it. */
  width?: 4;
  /** How long its boxes wait, as its return was approved or reviewed; Settings' when none (independent review L21). */
  delay?: LovejoinDelay;
  /**
   * A mix from the public account's transaction that may have gone through
   * (independent review L5): the one it stopped at when Koios didn't answer
   * it (`unanswered`); or its first, which spends the account, marked from
   * just before it's first sent until it's known to have gone (chainSent) or
   * an answer says it never did, so a lock or a closed browser meanwhile
   * leaves it looked for. Its index, hash, what it spends, and when (ms).
   * Once the mix ended, and until it's settled (publicUnsettled), no other
   * mix from the account is built.
   */
  maybe?: { index: number; txHash: string; inputs: string[]; at: number; from?: number; unanswered?: true };
  /** A session's collateral, mixed once on its way into the 5 ₳ pool (the owner, 2026-10-23, Tail). */
  tail?: Tail;
  /**
   * It stopped with only its session's rest left (restOnly), and a return of that session that comes back directly
   * was sent since, or was seen on chain after a send Koios didn't answer (restBack): it reads as done (carriedOf). A
   * chain built in its place says so by its own record, and a pool read writes it here before that record goes, which
   * may be hours before this one (sortOut; 1.6.0's gate, last-5).
   */
  restBack?: true;
}

/**
 * A session's collateral's tail, as its chain's record keeps it: its deposit, which put the collateral into `box`,
 * then its mix under giveme.my's collateral, which made `leaf` (one of the chain's `leaves`), both sent last before
 * the return. The leaf's due time is drawn apart from the chain's boxes', when its mix is sent (`scheduled`), so it
 * never takes one of theirs. `landed`: when its deposit was first known on chain, from which its mix keeps trying
 * TAIL_KEEP_MS; `tries`: how many times its mix was built, this chain's and every one built again after it (the
 * session's resumeTail); `over`: it went, or won't, and isn't built again.
 */
interface Tail {
  deposit: string;
  mix: string;
  pool: string;
  box: OutRef;
  leaf: OutRef;
  landed?: number;
  tries: number;
  scheduled?: true;
  over?: true;
}

/**
 * Why a session's return waits for its collateral's mix to be built again (tailChain), as each says with how long it
 * may last (tailWaiting): its box isn't listed (`unlisted`: its deposit not in, TAIL_UNLANDED_MS at most, or in and not
 * listed yet, LANDING_MS at most), the 5 ₳ pool isn't in the read set (`noPool`), or it has too few of other people's
 * boxes free to draw (`fewBoxes`), each of those two TAIL_KEEP_MS at most. One set of words said all of them was a box
 * not in the pool yet, to try again in a minute (1.6.0's release review, 323-worker#2).
 */
export type TailWait = "unlisted" | "noPool" | "fewBoxes";

/** What a return that waits for its collateral's mix says (TailWait), in the worker's language. */
export const tailWaiting = (why: TailWait): string =>
  why === "noPool" ? t("lj.tail.noPool") : why === "fewBoxes" ? t("lj.tail.fewBoxes") : t("lj.tail.waiting");

/**
 * What chain `c` sends that makes the wallet's boxes, in the order it's sent: its deposit, its mixes, then its
 * collateral's deposit and mix (ChainRecord `tail`).
 */
const makers = (c: ChainRecord): string[] => [...(c.deposit ? [c.deposit] : []), ...c.mixes, ...(c.tail ? [c.tail.deposit, c.tail.mix] : [])];

/**
 * Whether chain `c`, being sent, has only its collateral's mix and its return left, the mix waiting for giveme.my's
 * signature, or for Koios to measure it: every transaction before it is on chain, since pumpChain asks giveme.my only
 * then, and witnessTail marks its Tail `landed` as it first does; and the mix isn't sent (`scheduled`). It puts no box
 * in, and spends only its collateral's box, the two boxes its mix drew (reserved, spent.ts) and the session's change,
 * yet may wait so for a day (TAIL_KEEP_MS): the withdraws, which take none of those, don't wait for it (1.6.0's release
 * review, x-scenarios-lj#1). Its return waits for it, as the owner chose (323-worker#3).
 */
const tailWaits = (c: ChainRecord) => !c.ended && !!c.tail && !c.tail.over && !c.tail.scheduled && c.tail.landed !== undefined;

/**
 * Whether chain `c` is being sent and still puts boxes in or mixes them, which the withdraws wait for: never one whose
 * collateral's mix alone waits (tailWaits). The lock countdown and Remove wallet count every chain being sent
 * (chainsSending).
 */
const mixing = (c: ChainRecord) => !c.ended && !tailWaits(c);

/**
 * Whether chain `c`'s collateral's mix may be built again at `now` (tailOf): its chain no longer being sent (a lock cut
 * it, giveme.my refused it, a box it drew went), its collateral's deposit sent and its mix not, within TAIL_TRIES builds
 * and TAIL_KEEP_MS of that deposit going in (or of its chain's end, before that was known). Only the last such chain of
 * a session is built again (tailBoxes). Never in a pool `old` names retired: no mix is built there again (tailChain).
 */
const tailBuildable = (c: ChainRecord, now: number, old: (pool: string) => boolean = () => false) =>
  !!c.tail &&
  !c.tail.over &&
  !!c.ended &&
  !c.tail.scheduled &&
  c.sent >= c.total - 2 &&
  c.tail.tries < TAIL_TRIES &&
  now - (c.tail.landed ?? c.ended) <= TAIL_KEEP_MS &&
  !old(c.tail.pool);

/**
 * The collateral's boxes, by `txhash#index`, that a session's collateral's mix will spend at `now`: one whose mix waits
 * for giveme.my, its chain still being sent (tailWaits), or one its session's return may build again (tailBuildable),
 * the last chain of each session's with a tail not over, as tailOf takes it. Bring every box back now leaves them to
 * those mixes (1.6.0's release review, the review's questions). Never one in a pool `old` names retired, where no such
 * mix is built: left to it, the run waited a day for a mix that never came (1.8.0's release review, R2). Nor, with
 * `mixes` false (private spends put up the account's collateral, `ownsCollateral`), one its return would build again:
 * no such mix is built then (tailOf; 1.11.0's release review, worker#2).
 */
function tailBoxes(s: Schedule, now: number, old: (pool: string) => boolean = () => false, mixes = true): Set<string> {
  const last = new Map<number, ChainRecord>();
  for (const c of s.chains) if (c.session !== undefined && c.tail && !c.tail.over) last.set(c.session, c);
  const left = s.chains.filter(
    (c) =>
      (tailWaits(c) && !old(c.tail!.pool)) || (mixes && c.session !== undefined && last.get(c.session) === c && tailBuildable(c, now, old)),
  );
  return new Set(left.map((c) => ref(c.tail!.box)));
}

/**
 * Whether chain `c` is all sent and its boxes may not all be in their pools yet, at `now`: a chain ends at its last
 * submit (pumpChain), with up to its window still in the mempool, and a pool read lists the tip alone. Until it's known
 * in (ChainRecord `landed`: landedBy, landedDeposit), LANDING_MS at most. Bring every box back now doesn't end
 * meanwhile, and no run drops its boxes' due times (1.6.0's release review, 321-lj-worker#0). So too one whose
 * collateral's mix alone waits (tailWaits), LANDING_MS from when what it sent before was first known in a block, as
 * tx_status said (Tail `landed`): the listing, another of Koios's backends, may not show those boxes yet, and the
 * withdraws don't wait for that chain (1.6.0's release review, R3-6). Never known in meanwhile, its tail's leaf not made
 * yet (landedBy): it holds the whole LANDING_MS, as a chain all sent whose last box no read lists does.
 */
const mayLand = (c: ChainRecord, now: number) =>
  ((!!c.done && c.ended !== undefined && now - c.ended < LANDING_MS) || (tailWaits(c) && now - c.tail!.landed! < LANDING_MS)) &&
  !c.landed &&
  makers(c).length > 0;

/**
 * Whether a pool read that lists `listed`, the wallet's boxes, spent or not, finds chain `c` in at `now`, one being sent
 * or all sent lately and not known in yet: a box of them its last transaction that makes one made, or every box it left
 * (its leaves). Every transaction before that one is in too: each spends the change of the one before, and a
 * collateral's mix goes only once all before it are in. Someone else's mix may move them before any read lists them:
 * then a watch that saw it land says so (landedDeposit), or LANDING_MS does.
 */
function landedBy(listed: OutRef[], now: number): (c: ChainRecord) => boolean {
  const txs = new Set(listed.map((b) => b.txHash));
  const refs = new Set(listed.map(ref));
  return (c) =>
    !c.landed &&
    (c.ended === undefined || now - c.ended < LANDING_MS) &&
    makers(c).length > 0 &&
    (txs.has(makers(c).at(-1)!) || (c.leaves.length > 0 && c.leaves.every((l) => refs.has(ref(l)))));
}

/**
 * A mix from the public account's transaction that may have gone through,
 * unsettled when the wallet was removed (ChainRecord `maybe`): kept, sealed,
 * on its own through Remove wallet (private-store.ts KEPT_ON_RESET), so the
 * same phrase restored here looks for it before another mix from the
 * account is built (keepOnReset, final review F1).
 */
interface KeptMaybe {
  txHash: string;
  inputs: string[];
  at: number;
  /** When it was first tried, if earlier than `at`: where the pool's feed is read from (feed.ts). */
  from?: number;
}

/** The record KeptMaybe is sealed in, on `network`. */
const keptMaybeName = (network: NetworkName) => `lovejoinMaybe.${network}` as const;

/** Why a chain whose progress is gone stopped: nothing is sending the rest. */
export const CHAIN_CUT = () => t("lj.chainCut");

/**
 * Whether chain `c` stopped because its progress went (CHAIN_CUT): its flag,
 * or, on a record from before the flag, its words, which the worker wrote in
 * English then. Never today's words: they're in whatever language is on now.
 */
const wasCut = (c: ChainRecord) => c.cut === true || c.stopped === t("lj.chainCut", { lng: "en" });

/**
 * A chain's record is kept this long after it ended, even when the pool
 * lists no box of it: a transaction of it a node dropped after the wallet
 * sent it leaves a box unmixed, and a listing that's behind (a Koios backend
 * lagging) may not show that box yet. The listing is read with what the
 * wallet spent (sortOut), so a box a sent transaction spends keeps its record
 * however long it's hidden.
 */
const RECORD_KEEP_MS = SPENT_KEEP_MS + 60 * 60_000;

interface KeptPublic extends LovejoinPublicSummary {
  chain: LovejoinChain["txs"];
  /** Each named by its pool, unless the classic pool's. */
  leaves: OutRef[];
  builtAt: number;
  /** The public account whose keys built and signed it: its record's (ChainRecord `account`). None: account 0. */
  account?: number;
  /** What it withdraws from its pool's reward account, as its build read it: read again at Send (LovejoinChain's). */
  balances?: RewardRead[];
}

/** The public account's own boxes mixed again, as a chain's review has them. */
type PublicAgain = LovejoinPublicSummary & { again: true };

/** A public mix being sent: its chain, how far it has got, and why it stopped, if it did. */
interface SendingPublic extends ChainProgress {
  network: NetworkName;
  boxes: number;
  stopped?: string;
  /** It stopped at this transaction, which may have gone through (ChainRecord `maybe`). */
  maybe?: number;
  /**
   * The next transaction, when a try of it may have reached a node (Koios
   * didn't answer it): kept with the progress, not only in one call, so a
   * resend of those before it (pumpChain, independent review L25) never
   * loses that, and a later call whose tries of it are all refused still
   * stops as "may have gone through" (final review F10). Goes once a send
   * of it goes.
   */
  reached?: number;
}

/** What a chain's transaction `i` is called, where a stop says which went and which may have. */
const stepName = (txs: LovejoinChain["txs"], i: number) =>
  txs[i]?.kind === "deposit" ? t("lj.step.deposit") : t("lj.step.transaction", { number: i + 1, total: txs.length });

export interface LovejoinDeps extends ScriptSpendDeps {
  store: PrivateStore;
  preferences: PreferencesService;
  /** In [0, 1): the delays' draw, secureRandom unless a test pins it. */
  random?: () => number;
  /** Whether the wallet's boxes are being mixed again (sessions.ts): no box is withdrawn meanwhile. */
  mixingAgain?: (network: NetworkName) => Promise<boolean>;
  /** The sessions alarm (chrome.alarms), which sends the rest of a public mix while the wallet is unlocked. */
  alarm?: { start(): Promise<void> };
  /** The public accounts the wallet knows of, by index (accounts.ts): whose keys may have paid a box in (madeBy). */
  knownAccounts?: () => Promise<number[]>;
  /**
   * Every private session index the wallet's book knows on `network` (sessions.ts `indices`): a deposit one of their
   * one-time accounts paid is the phrase's own (someoneElses; chunk 51, e1a#1). None: the first GAP_LIMIT alone.
   */
  sessionIndices?: (network: NetworkName) => Promise<number[]>;
  /**
   * The public accounts each private session on `network` is tied to by its fundings' collateral (sessions.ts `ties`,
   * chunk 58): a box one deposited, unmixed since, comes back carrying them too. None: no session is.
   */
  sessionTies?: (network: NetworkName) => Promise<Map<number, number[]>>;
  /**
   * The token pools the wallet reads on `network` beside the classic pool:
   * every shown pool discovery has found, from the device, with no request
   * (chunk 34's 34c). The same for every wallet, so no read names a pool of
   * the wallet's. None: the classic pool alone.
   */
  pools?: (network: NetworkName) => Promise<Array<PoolRef | CopyRef>>;
  /**
   * `pools` as discovery last kept them, asking nobody, not even the data layer for its list: what a swap's quote as
   * the user types and a return's first look use (34e's review, 9). None: `pools`.
   */
  known?: (network: NetworkName) => Promise<Array<PoolRef | CopyRef>>;
  /**
   * The copies discovery keeps that this device hasn't read for the wallet's boxes yet (lovejoin-pools.ts'
   * `copiesUnread`): the same for every device that found the same pools. The next pool read reads them once (ours),
   * so a restore finds what the wallet put in one before (the merged fixes' review, MERGED-1). None: no copy is read.
   */
  copies?: (network: NetworkName) => Promise<PoolRef[]>;
  /**
   * Those of `copies` a pool read read once. Which held the wallet's boxes isn't said: the service keeps those sealed
   * (Schedule `copies`; round two's review, R2-4).
   */
  copiesRead?: (network: NetworkName, read: PoolRef[]) => Promise<void>;
  /**
   * Every pool discovery keeps on `network`, each copy among them, read or not (lovejoin-pools.ts' `everyKept`): what a
   * site's transaction never pays into (mixLogicHashes). No request. None: the pools the wallet reads alone.
   */
  everyKept?: (network: NetworkName) => Promise<PoolRef[]>;
  /** Looks for pools launched since (lovejoin-pools.ts' `look`): the Lovejoin page, as it opens. */
  lookForPools?: (network: NetworkName) => Promise<void>;
  /**
   * The look an ask for the 5 ₳ pool makes where none is kept or listed (adaPool), and Settings' Bring every box back,
   * asked with no pool named, whatever is kept (bringAllBack): lovejoin-pools.ts' `lookSoon`, at most every REFRESH_MS
   * a network while that worker runs (its throttle is in memory: a worker Chrome started again looks at its first
   * ask), counting the page's looks, one under way joined (1.8.0's release review, O1 and critic#2; 1.8.0's review of
   * its fixes, r2-worker#3 and r2-critic#2). None: an ask reads the data layer's list alone, as before, and Settings'
   * press doesn't look.
   */
  lookSoon?: (network: NetworkName) => Promise<void>;
  /**
   * What discovery says of the pools it found, for the Lovejoin page (chunk 34's 34f): each one's launch
   * transaction, by pool id, and the data layer's crowds as its last list counted them (the classic pool's under
   * "classic"; none on Koios). From the device, no request.
   */
  facts?: (network: NetworkName) => Promise<{ launches: ReadonlyMap<string, string>; crowds?: ReadonlyMap<string, LovejoinCrowd> }>;
}

const HOUR = 3_600_000;

/**
 * How long a pool the wallet started is said to be on its way to the list, before no look has found it (34f); and how
 * long a start of the same values is said to make a copy of it (lovejoin-launch.ts, 1.6.0's release review, 318-worker#1).
 */
export const STARTED_SAID_MS = 24 * HOUR;

/**
 * Boxes due at once come back one a run; each of the others waits again,
 * somewhere in this range from then (ms), so no two go out together.
 */
export const WITHDRAW_SPREAD_MS: [number, number] = [5 * 60_000, 60 * 60_000];

/**
 * Nothing goes out the moment the wallet unlocks (privacy review §3.1): a
 * box that came due while it was locked, or a swap's step found then, waits
 * a fresh draw in this range from the unlock (ms), never past the auto-lock
 * less its low end, so it still goes in the stretch the unlock keeps the
 * wallet open (unlockWait).
 */
export const UNLOCK_WAIT_MS: [number, number] = [2 * 60_000, 20 * 60_000];

/**
 * No box goes back within this long of the wallet's own last send, on
 * either network (what spent.ts remembers): a withdraw minutes after a
 * payment says both are one owner's. A lock keeps the last one's time,
 * and a closed browser wipes it unseen, so one before the browser started
 * again may have been as late as that (wallet.ts `sends`, independent
 * review M10). It's pushed a fresh QUIET_PUSH_MS instead, at most
 * QUIET_PUSHES times, and then goes anyway, so none waits for good.
 */
export const QUIET_AFTER_SEND_MS = 5 * 60_000;

/**
 * Bring every box back now's run sends for this long at most, then leaves the rest to the next run (the alarm's,
 * a minute on): the sessions' and payments' work in between, and no single event the browser cuts short.
 */
export const BRING_RUN_MS = 2 * 60_000;

/** Bring every box back now stops after this many runs in a row that sent nothing, saying the last reason. */
export const BRING_FAILED_RUNS = 3;

/**
 * Whether a box's withdraw in Bring every box back now's run failed as every other box's would (chunk 51, e1b#1):
 * `every`, giveme.my out of reach, at its limit (a 429) or not offered here (a 451, chunk 58), or Koios not answering
 * (an error with a `trouble`: at its limit, a server's error, its node down, no grant, as data-layer.ts reads it);
 * `maybe`, giveme.my's 5xx, which may be its failing on that one transaction's body. None: the box's own (a refusal
 * naming it, a balance that moved, nothing private to pay its way), which passes it over for the next.
 */
function refusesEvery(e: unknown): "every" | "maybe" | undefined {
  // The account's collateral chosen, and none set aside: no box goes until there is (chunk 58).
  if (e instanceof NoOwnCollateral) return "every";
  if (e instanceof CollateralRefusedError) {
    return e.notHere || e.status === 429 ? "every" : !e.busy ? undefined : "maybe";
  }
  if (e instanceof CollateralError) return "every";
  return e instanceof KoiosError && e.trouble !== undefined ? "every" : undefined;
}

/**
 * Bring every box back now's wait for its withdraws to reach the chain is late once one has waited this long since it
 * was sent: a withdraw lands in a block or two, and one a node dropped leaves its box held as spent for SPENT_KEEP_MS,
 * the run waiting all that while. It still waits, and says so (Bringing `late`), and the page offers Stop then
 * (1.6.0's release review, 321-lj-worker#4).
 */
export const BRING_LATE_MS = 10 * 60_000;

/**
 * A due box of a pool whose boxes can't pay their own way back under today's
 * parameters (chunk 34's escape hatch) waits this long, and a fresh spread,
 * before it's tried again: the parameters may come back down, and nothing is
 * built every minute meanwhile. The public account can pay to bring one back
 * now (withdrawNow's `paid`).
 */
export const STUCK_WAIT_MS = 6 * 60 * 60_000;
export const QUIET_PUSH_MS: [number, number] = [3 * 60_000, 10 * 60_000];
export const QUIET_PUSHES = 3;

/** A draw in `range` (ms). */
const within = ([low, high]: [number, number], random: () => number) => Math.round(low + (high - low) * random());

/**
 * A fresh wait from an unlock (ms): in UNLOCK_WAIT_MS, and never past the
 * auto-lock (`lockAfterMs`) less its low end, since the unlock keeps the
 * wallet open at least that long. At the shortest auto-lock it's the low
 * end: a box then goes at the first unlock that lasts it, or the next run
 * after a later one (DueMark `unlock`).
 */
export function unlockWait(lockAfterMs: number, random: () => number = secureRandom): number {
  const [low, cap] = UNLOCK_WAIT_MS;
  return within([low, Math.max(low, Math.min(cap, lockAfterMs - low))], random);
}

/**
 * Whether a withdraw at `now` would be too close to the wallet's own send
 * (QUIET_AFTER_SEND_MS): "sent", its last send (`sent`) was; "forgotten",
 * a send it forgot may have been (`forgotten`, a closed browser's): a guess,
 * so the push it makes leaves the next unlock its draw (DueMark `unlock`).
 * 0 for none. Undefined when neither.
 */
function quiet(now: number, sent: number, forgotten: number): "sent" | "forgotten" | undefined {
  if (now - sent < QUIET_AFTER_SEND_MS) return "sent";
  if (now - forgotten < QUIET_AFTER_SEND_MS) return "forgotten";
  return undefined;
}

const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));

/**
 * A withdraw sent or seen: the next balance reading reads the private side again, where its box comes back, and
 * the account's too when the account `paid` for it, spending a UTxO of its own. Call it while unlocked.
 */
const stale = (session: ScriptSpendDeps["session"], network: NetworkName, paid?: boolean): Promise<void> =>
  paid ? session.remove(SESSION_BALANCES_PREFIX + network) : session.set(SESSION_PRIVATE_STALE_PREFIX + network, true);

/**
 * A withdraw that never went (refused, or a 429): its box is free, and it's no longer kept as sent either, so the
 * withdraw drawn again on that box counts alone as on its way back (incoming.ts), rather than neither, as two
 * spending one box do (chunk 23's second review, fix round). `at`: when it was held, as `forgetSpent` takes it.
 * Call it while unlocked.
 */
async function forgetWithdraw(
  session: ScriptSpendDeps["session"],
  network: NetworkName,
  txHash: string,
  bytes: Uint8Array,
  at?: number,
): Promise<void> {
  await forgetSpent(session, txInputs(bytes), at === undefined ? {} : { at });
  await forgetSent(session, network, txHash);
}

/** The mixes one box goes through, `depth` waves deep and `width` boxes a mix: three, or four (chunk 34's D3). */
export const mixesPerBox = (depth: number, width = 3) => (width ** depth - 1) / (width - 1);

/**
 * A uniform draw in [0, 1) from the browser's secure random source, with a
 * double's whole 53 bits. A box's delay is what keeps its withdraw from being
 * matched to its deposit by time, so it isn't drawn with Math.random, whose
 * generator can be worked out from a few of its outputs.
 */
export function secureRandom(): number {
  const [high, low] = crypto.getRandomValues(new Uint32Array(2));
  return ((high! >>> 5) * 2 ** 26 + (low! >>> 6)) / 2 ** 53;
}

/** A delay range's bounds, in hours. */
export function delayHours(delay: LovejoinDelay): [number, number] {
  const [low, high] = delay.split("-").map(Number);
  return [low!, high!];
}

/** The most boxes one mix from the tile takes. */
export const MAX_MIX_BOXES = 10;

/**
 * The most mixes one chain makes, any chain: ten boxes three waves deep, the
 * most a mix from the tile makes (about 15 s to build, and 44 blocks at
 * least to send). Mixing boxes again, and a return, take as many as fit
 * under it, the pool allowing.
 */
export const MAX_CHAIN_MIXES = MAX_MIX_BOXES * mixesPerBox(3);

/**
 * The most boxes one deposit into the classic pool makes: each is an output
 * of about 150 bytes, and a transaction holds 16 KiB (measured: 106 boxes
 * fit with one input, 108 don't). Room is left for a session holding a few
 * dozen UTxOs. That pool is retired (chunk 44): the wallet makes every
 * deposit into a pool on v2's scripts, 64 boxes at most in any, an ADA
 * pool's too (MAX_TOKEN_DEPOSIT_BOXES), and past that a return's spare ADA
 * comes back with its change (final review lovejoin-5; 1.8.0's release
 * review, last-docs#0). Mixing again has no deposit.
 */
export const MAX_DEPOSIT_BOXES = 96;

/** The most boxes one chain with a deposit takes at `depth`, `width` a mix: MAX_CHAIN_MIXES' worth, and what one deposit makes. */
export const chainBoxes = (depth: number, width = 3) =>
  Math.min(MAX_DEPOSIT_BOXES, Math.floor(MAX_CHAIN_MIXES / mixesPerBox(depth, width)));

/**
 * The most boxes one deposit into a pool on v2's scripts makes, a token pool's or an ADA pool's, as every deposit
 * since 1.8.0 is: a token box is an output of about 226 bytes at the worst its token can be, against a classic
 * box's 150 (measured: 71 fit with two inputs, and 64 with 31, seedelf-core's
 * `a_token_deposit_holds_the_worker_s_most_boxes`), and an ADA pool there is held to the same count. The same room
 * for inputs as MAX_DEPOSIT_BOXES leaves (1.8.0's release review, last-docs#0).
 */
export const MAX_TOKEN_DEPOSIT_BOXES = 64;

/**
 * The most boxes one Bootstrap of pool `pool` puts in: one deposit's, a pool on v2's scripts' or the classic pool's,
 * retired since 1.8.0.
 */
export const mostBootstrap = (pool?: string) => (pool && pool !== CLASSIC ? MAX_TOKEN_DEPOSIT_BOXES : MAX_DEPOSIT_BOXES);

/** A box in the pool, or anywhere: where it sits. */
export interface OutRef {
  txHash: string;
  txIndex: number;
  /** The token pool it's in, by its id; none in the classic pool, as every record before token pools has it. */
  pool?: string;
}

const ref = (r: OutRef) => `${r.txHash}#${r.txIndex}`;

/**
 * Pool `p`'s due times, as the schedule keeps them (the classic pool's are
 * its own `due`), to read. None kept is none due.
 */
const dueIn = (s: Schedule, p: string): number[] => (p === CLASSIC ? s.due : (s.pools?.[p]?.due ?? []));

/** Pool `p`'s due times, as the schedule keeps them, to change: a token pool's are made if there were none. */
function dueFor(s: Schedule, p: string): number[] {
  if (p === CLASSIC) return s.due;
  const pools = (s.pools ??= {});
  return (pools[p] ??= { due: [] }).due;
}

/** Sets pool `p`'s due times. */
function setDue(s: Schedule, p: string, due: number[]): void {
  if (p === CLASSIC) s.due = due;
  else ((s.pools ??= {})[p] ??= { due: [] }).due = due;
}

/** Every pool's due times, the classic pool's first, each with its pool. */
const everyDue = (s: Schedule): Array<{ pool: string; at: number }> => [
  ...s.due.map((at) => ({ pool: CLASSIC, at })),
  ...Object.keys(s.pools ?? {})
    .sort()
    .flatMap((pool) => s.pools![pool]!.due.map((at) => ({ pool, at }))),
];

/**
 * Pool `p`'s count of boxes not mixed yet, of those whose making Koios hasn't said, and of those someone else put in
 * (chunk 51, e1a#1), as the last read of it found.
 */
function countsIn(s: Schedule, p: string): { notMixed: number; unsure: number; someoneElse: number } {
  const kept = p === CLASSIC ? s : s.pools?.[p];
  return { notMixed: kept?.notMixed ?? 0, unsure: kept?.unsure ?? 0, someoneElse: kept?.someoneElse ?? 0 };
}

/** The pools a schedule keeps anything for: the classic pool, and each token pool with due times or counts. */
const scheduledPools = (s: Schedule) => [CLASSIC, ...Object.keys(s.pools ?? {}).sort()];

/** How many of chain `c`'s boxes went to pool `p`: its `pools` say each token pool's, and the rest are the classic pool's. */
function shareOf(c: { boxes: number; pools?: Record<string, number> }, p: string): number {
  if (p !== CLASSIC) return c.pools?.[p] ?? 0;
  return c.boxes - Object.values(c.pools ?? {}).reduce((a, b) => a + b, 0);
}

/** The pools chain `c` put boxes in, the classic pool first. */
const poolsOf = (c: { boxes: number; pools?: Record<string, number> }) =>
  [CLASSIC, ...Object.keys(c.pools ?? {}).sort()].filter((p) => shareOf(c, p) > 0);

/** How many of chain `c`'s boxes in pool `p` it left not mixed yet, whose due times went (ChainRecord `unscheduled`). */
const unscheduledOf = (c: ChainRecord, p: string) => (p === CLASSIC ? (c.unscheduled ?? 0) : (c.unscheduledIn?.[p] ?? 0));

/** One pool as a read found it (ours): its rows less what the wallet's sent transactions spend, and its boxes, each named by the pool. */
interface PoolRead {
  pool: LovejoinPool;
  rows: KoiosUtxo[];
  owned: OutRef[];
  listed: OutRef[];
  others: OutRef[];
}

/** The pool as WebAssembly reads it (`lovejoin::OwnedResult`): only real boxes count, never junk left at mix_box. */
interface Split {
  /** Every UTxO at mix_box, less any a sent transaction of ours spends. */
  pool: KoiosUtxo[];
  /** The wallet's boxes in it. */
  owned: OutRef[];
  /** The real boxes that aren't the wallet's: what a mix draws from. */
  others: OutRef[];
  /** What the wallet's other chains, built or being sent, will spend: never drawn again (spent.ts). */
  reserved: Set<string>;
}

/** `boxes` less those another chain of the wallet's will spend. */
const free = (boxes: OutRef[], reserved: Set<string>) => boxes.filter((b) => !reserved.has(ref(b)));

/** Whether two reservations spend the same. */
const sameInputs = (a: Reservation, b: Reservation) => a.inputs.length === b.inputs.length && a.inputs.every((o, k) => o === b.inputs[k]);

/** What a chain's reservation (spent.ts) and record are kept under: the session's, or the public account's. */
export const chainOwner = (index?: number) => (index === undefined ? "public" : `session.${index}`);

/**
 * What a leaf kept after its record went (`s.leaves`) says of a mix from public account `account`: "public" for
 * account 0, as 1.1.0 wrote it with one account, and "public.<n>" for account n. Its reservation stays
 * chainOwner()'s: one mix from the public side at a time, whichever account pays.
 */
const publicOwner = (account: number) => (account === 0 ? chainOwner() : `${chainOwner()}.${account}`);

/**
 * A chain's reservation (spent.ts), with whose it is where chainOwner() alone doesn't say: a mix from the public side
 * being sent, or what its stopped step holds, names the public account that pays it (`account`), none for account 0,
 * as publicOwner names account 0's. A site on the dApp account is told only of its own account's (dapp.ts chainHeld):
 * another's, named, ties the two accounts (chunk 51, e3a#1).
 */
export interface ChainReservation extends Reservation {
  account?: number;
}

/** The public account an owner names (publicOwner); undefined for a session's, or none. */
function accountOf(owner: string | undefined): number | undefined {
  if (owner === chainOwner()) return 0;
  const n = /^public\.(\d+)$/.exec(owner ?? "")?.[1];
  return n === undefined ? undefined : Number(n);
}

/** Whose chain `c` is: a session's, or a public account's, account 0 when it names none (1.1.0's). */
const ownerOf = (c: ChainRecord) => (c.session === undefined ? publicOwner(c.account ?? 0) : chainOwner(c.session));

/**
 * The wallet's boxes that a chain of its own made short of its last mixes:
 * not mixed yet, so still traceable to where they went in.
 */
function unmixedOf(chains: ChainRecord[], owned: OutRef[]): OutRef[] {
  const made = new Set(chains.flatMap(makers));
  const leaves = new Set(chains.flatMap((c) => c.leaves.map(ref)));
  return owned.filter((b) => made.has(b.txHash) && !leaves.has(ref(b)));
}

/**
 * Whether a record of the wallet's accounts for a box: one of its recorded
 * chains made it (its leaves too), or left it where it is (`leaves`, kept
 * after the record went).
 */
function recorded(s: Schedule): (b: OutRef) => boolean {
  const made = new Set(s.chains.flatMap(makers));
  return (b) => made.has(b.txHash) || s.leaves?.[ref(b)] !== undefined;
}

/**
 * Whether what made box `b` is known: a record of the wallet's accounts for
 * it (recorded), or Koios said (`origins`). Only such a box is taken into a
 * mix again from the private balance or brought back, and it isn't asked of
 * again (made, independent review M14).
 */
function knownOf(s: Schedule): (b: OutRef) => boolean {
  const known = recorded(s);
  return (b) => known(b) || s.origins?.[b.txHash] !== undefined;
}

/**
 * Whether box `b` may come back as a mixed box: a record of the wallet's
 * accounts for it (recorded: one its chain left not mixed yet is held
 * apart, unmixedOf), or Koios said a mix made it. Never one Koios said a
 * deposit made: a withdraw checks this against the schedule as it is when
 * it takes a box, since another lookup (Mix my boxes again pressed on the
 * page) can keep a deposit's answer after its boxes were sorted out
 * (independent review M14).
 */
function mixedOf(s: Schedule): (b: OutRef) => boolean {
  const known = recorded(s);
  return (b) => known(b) || mixedFor(s.origins?.[b.txHash], poolOf(b)) === true;
}

/**
 * The boxes of `owned` no record accounts for that a deposit made, as Koios
 * said (`origins`): not mixed yet. A mix in another pool made it is no mix
 * of its own pool's (mixedFor).
 */
function depositsOf(
  s: Schedule,
  owned: OutRef[],
  origins: Record<string, Pick<Origin, "mixed" | "mixedIn">> = s.origins ?? {},
): OutRef[] {
  const known = recorded(s);
  return owned.filter((b) => !known(b) && mixedFor(origins[b.txHash], poolOf(b)) === false);
}

/**
 * The wallet's boxes not mixed yet, as its records and what Koios said of the others have them: mixing again takes them
 * first, but from the private balance never one someone else put in under its key (someoneElsesOf; chunk 51, e1a#1).
 */
const notMixedYet = (s: Schedule, owned: OutRef[]) => [...unmixedOf(s.chains, owned), ...depositsOf(s, owned)];

/**
 * Whether more of the boxes of `owned` could come back than `s` has due
 * times for: some were found with none, which a restore's boxes are (found).
 * So are some after Mix my boxes again took boxes not mixed yet, which had
 * none: the due times its first mix took for them were other boxes' (chainSent).
 * A chain with a deposit being sent set all its boxes' due times as its
 * deposit went in (chainSent), while some of its boxes are still mixing or
 * on their way: its boxes in the pool (its deposit's and its mixes', the
 * leaves it has reached too) are left out of the count, and as many of its
 * due times as Koios lists boxes of its (`listed`), so a box a restore found
 * while one is sent (a swap's return, say) is looked up too (independent
 * review M14). As listed, not as `owned` has them: a box its own mix spends
 * is listed until that mix is in, and only then the box that mix made, so
 * no box of its on its way leaves its due time to a box no record accounts
 * for. All its due times while Koios lists none of its boxes: its deposit
 * isn't in yet. A box of its someone else's mix moved since is no longer
 * listed as its, and the box that mix made is counted as the wallet's
 * other boxes are, with the due time it kept, so a wallet in its steady
 * state asks nothing then either (every one moved, the boxes are looked up,
 * as they are once the chain stops). Not Mix my boxes again's:
 * the boxes it takes are the wallet's own, counted as they are until the mix
 * that spends each is sent, and it takes as many due times as it sets
 * (chainSent), so the count holds as it goes, and a wallet in its steady
 * state asks nothing while it's sent.
 *
 * Only the pool reads go by it (status, and withdrawDue's schedule): a count
 * can miss a box, a chain's last mix a node dropped after it was all sent
 * leaving its due time to one a restore found, say. Where a box is taken, it
 * isn't relied on: what made each is asked of then (made). Not by Bring every
 * box back now, nor the retired pools' run, which take every box and ask
 * nothing: one no record names comes back as a box whose making the wallet
 * can't place (withdrawOne; chunk 51, l2time#1).
 */
function moreThanDue(s: Schedule, owned: OutRef[], listed: OutRef[], p = CLASSIC, retired = false): boolean {
  // Per pool, each pool's boxes against its own due times: `owned` and `listed` are pool `p`'s. A Bootstrap's boxes
  // have none (bootstrapOf). In a retired pool none is held but a chain's being sent (sortOut, chunk 44).
  const held = new Set(
    (retired ? unmixedOf(s.chains.filter((c) => !c.ended), owned) : [...notMixedYet(s, owned), ...bootstrapOf(s, owned)]).map(ref),
  );
  const sending = s.chains.filter((c) => !c.ended && c.scheduled && c.deposit);
  const made = new Set(sending.flatMap(makers));
  const theirs = new Set(owned.filter((b) => made.has(b.txHash)).map(ref));
  const back = owned.filter((b) => !held.has(ref(b)) && !theirs.has(ref(b))).length;
  const theirDue = sending.reduce((n, c) => {
    // Its collateral's leaf, once its mix is sent, has a due time of its own here, and is among what it made.
    if (c.tail?.scheduled && c.tail.pool === p) n += 1;
    const share = shareOf(c, p);
    if (!share) return n;
    const its = new Set([c.deposit!, ...c.mixes]);
    const found = listed.filter((b) => its.has(b.txHash)).length;
    return n + (found ? Math.min(share, found) : share);
  }, 0);
  return back > dueIn(s, p).length - theirDue;
}

/**
 * How many boxes chain `c` stopped short of their last mix, as its record
 * says: a deposit's boxes whose last mix wasn't sent. None for mixing again,
 * where a box the chain didn't reach is as it was, maybe free to come back.
 */
function unfinished(c: ChainRecord, p = CLASSIC): number {
  if (!c.deposit || !c.scheduled) return 0;
  const sent = new Set([c.deposit, ...c.mixes].slice(0, c.sent));
  return Math.max(0, shareOf(c, p) - inPool(c.leaves, p).filter((l) => sent.has(l.txHash)).length);
}

/**
 * Chain `c` left `count` more of its boxes not mixed yet. They never come
 * back by themselves, so as many due times go (the latest, never leaving
 * fewer than `keep`, the boxes that can come back), and Home counts only
 * boxes on their way back. `c` counts them, so none goes twice. A box that
 * later goes back through Lovejoin (Mix my boxes again) gets a time afresh.
 */
function unschedule(s: Schedule, c: ChainRecord, count: number, keep = 0, p = CLASSIC): void {
  if (count <= 0) return;
  const due = dueFor(s, p);
  const drop = Math.max(0, Math.min(count, due.length - keep));
  due.sort((a, b) => a - b).splice(due.length - drop, drop);
  if (p === CLASSIC) c.unscheduled = (c.unscheduled ?? 0) + count;
  else (c.unscheduledIn ??= {})[p] = unscheduledOf(c, p) + count;
}

/** Chain `c`'s boxes in every pool it put boxes in that it hadn't mixed all the way, as its record says: their due times go (unschedule). */
function unscheduleUnfinished(s: Schedule, c: ChainRecord): void {
  for (const p of poolsOf(c)) unschedule(s, c, unfinished(c, p), 0, p);
}

/** When box `b` will have waited the delay's least (`least`, in hours) since a mix last moved it (Koios's `block_time`, in seconds), in ms. */
const waitedAt = (b: OutRef, rows: Map<string, KoiosUtxo>, least: number) => (rows.get(ref(b))?.block_time ?? 0) * 1000 + least * HOUR;

/**
 * `boxes` in the order they're brought back. First those that have waited
 * the delay's least since a mix last moved them: a box a mix moved minutes
 * ago says which mix it came from. Then one someone else's mix has moved
 * since a chain of the wallet's left it, not one of `leaves`: a box still
 * where the wallet's own last mix put it points back at that chain, while
 * one moved since hides among that mix's boxes too (privacy review §3.6).
 * Then the one that has sat longest in the pool.
 */
function backOrder(boxes: OutRef[], rows: Map<string, KoiosUtxo>, leaves: Set<string>, least: number, now: number): OutRef[] {
  const since = (b: OutRef) => rows.get(ref(b))?.block_time ?? 0;
  const early = (b: OutRef) => (waitedAt(b, rows, least) > now ? 1 : 0);
  const own = (b: OutRef) => (leaves.has(ref(b)) ? 1 : 0);
  return [...boxes].sort((a, b) => early(a) - early(b) || own(a) - own(b) || since(a) - since(b) || ref(a).localeCompare(ref(b)));
}

/**
 * Whose chain put box `b` where it is (ownerOf): a public account's, or a
 * session's; undefined when none of the wallet's recorded chains did (a
 * restore, or someone else's mix moved it since). After a restore, a public
 * account's when the transaction that made it spent that account's (Origin
 * `public`).
 */
function originOf(b: OutRef, s: Schedule): string | undefined {
  const made = s.chains.find((c) => makers(c).includes(b.txHash));
  if (made) return ownerOf(made);
  const told = s.origins?.[b.txHash];
  return s.leaves?.[ref(b)] ?? (told?.public ? publicOwner(told.account ?? 0) : undefined);
}

/** How many of chain `c`'s transactions make its own boxes, sent first: its deposit and its mixes. */
const ownTxs = (c: ChainRecord) => (c.deposit ? 1 : 0) + c.mixes.length;

/**
 * Whether chain `c` left its collateral's box in its pool waiting for its mix (Tail `box`): that box's deposit sent,
 * by `c` or by the chain whose collateral's mix `c` builds again (which sends that mix and the return alone, fewer than
 * makers and its return), and the mix not.
 */
const tailBoxOut = (c: ChainRecord) => !!c.tail && !c.tail.scheduled && (c.sent > ownTxs(c) || makers(c).length >= c.total);

/**
 * Whether chain `c` left nothing of its own to mix: it sent every transaction that makes one of its boxes, and left no
 * collateral's box waiting for its mix. What it didn't send was its session's rest: its return, and its collateral's
 * deposit and mix where that deposit never went, which the session's next return brings back (carriedOf).
 */
const restOnly = (c: ChainRecord) => c.sent >= ownTxs(c) && !tailBoxOut(c);

/**
 * The stopped chains of `s` whose session's return brought their rest back since (1.6.0's gate, LIVE-1): a session's
 * chain that sent every transaction that makes one of its boxes before it stopped (the usual way: a lock while its
 * collateral's mix waits for giveme.my), whose rest went since, in a chain of the same session's built in its place,
 * recorded after it and all sent (buildBack, Session 11's call 1), or in a return that comes back directly
 * (ChainRecord `restBack`). Where it left its collateral's box waiting for its mix, only a chain that took that box
 * over and mixed it (tailChain, the same deposit) brought its rest. Every box of such a chain went in and was mixed,
 * and comes back by itself: the pages show it as the done chain it is (shown, the list of mixes), where it said it
 * stopped partway, and Mix my boxes again offered to mix what was mixed, for as long as its record was kept. One a
 * node dropped a transaction of since leaves a box not mixed yet, said as a done chain's is. One stopped before its
 * last mix still says it stopped, its rest back or not; so does one whose rest is still to come back. One carried by a
 * chain built in its place keeps that on its own record before that chain's goes (sortOut; 1.6.0's gate, last-5).
 */
function carriedOf(s: Schedule): (c: ChainRecord) => boolean {
  return (c) => {
    if (c.session === undefined || !c.stopped || !c.ended || c.done || c.maybe || c.sent < ownTxs(c)) return false;
    if (c.restBack) return true;
    const at = s.chains.indexOf(c);
    return (
      at >= 0 &&
      s.chains.slice(at + 1).some((d) => d.session === c.session && !!d.done && (!tailBoxOut(c) || d.tail?.deposit === c.tail!.deposit))
    );
  };
}

/**
 * Whether the Lovejoin page and Home show chain `c`: one being sent, or one
 * that stopped with something still to do: boxes it left not mixed yet, a
 * transaction that may have gone through, or boxes no pool read has found
 * yet. One whose boxes were found, and all mixed again or brought back since,
 * isn't; nor one whose session's return brought its rest back (`carried`,
 * carriedOf).
 */
const shown = (c: ChainRecord, carried: (c: ChainRecord) => boolean) =>
  !c.done && !carried(c) && !(c.stopped && c.ended && c.found && c.left === 0 && !c.maybe);

/**
 * When chain `c`'s boxes may come back by its own wait (ms): its recorded
 * delay's least (a swap's as approved, a return's as reviewed) from when it
 * went in. 0 when it recorded none: Settings' least, since a mix last moved
 * a box, is the rule then (backOrder).
 */
const ownWaitAt = (c: ChainRecord) => (c.delay ? c.at + delayHours(c.delay)[0] * HOUR : 0);

/**
 * How far this device's clock (a chain's `at`) and the chain's (a box's
 * `block_time`) may be apart, as ripeAt asks which chains went in before a
 * box last moved: one recorded up to that much after still counts.
 */
const CLOCKS_APART_MS = 10 * 60_000;

/**
 * When box `b` may come back by the wait of the recorded chain that put it
 * where it is (ownWaitAt): another chain's earlier due time, drawn from a
 * shorter delay, never brings it back first (final review F9). A box whose
 * chain the wallet can't tell, someone else's mix having moved it since
 * (as §3.6 prefers), may be any recorded chain's that went in before that
 * move (Koios's `block_time` in `rows`): it waits the longest of theirs.
 * 0 at a leaf a record that went left (sortOut keeps one until its own wait
 * is over), or when no recorded chain went in before (a restore).
 */
function ripeAt(b: OutRef, s: Schedule, rows: Map<string, KoiosUtxo>): number {
  const made = s.chains.find((c) => makers(c).includes(b.txHash));
  if (made) return ownWaitAt(made);
  if (s.leaves?.[ref(b)] !== undefined) return 0;
  // Unknown when it last moved: it may be any recorded chain's.
  const time = rows.get(ref(b))?.block_time;
  const moved = time === undefined ? Infinity : time * 1000 + CLOCKS_APART_MS;
  return Math.max(0, ...s.chains.filter((c) => c.at <= moved).map(ownWaitAt));
}

/**
 * Whether box `b` may be a mix's the wallet recorded after `at`, Bring every box back now's ask: its own chain's, or,
 * someone else's mix having moved it since, any such chain's that went in before that move, as ripeAt reads it, and
 * mixed in its pool, its collateral's mix too: a box never leaves its pool. Pool-blind, a v2 return sent while the
 * retired pools' run went made it pass over a retired box someone else's mix had moved (1.8.0's release review,
 * critic#5). The run takes only what was there when it was asked (item 5's call: "only what's there now"): a mix sent
 * since, from the public account or a swap's return, keeps its waits, or its withdraw minutes after it would say which
 * mix it was.
 */
function madeSince(b: OutRef, s: Schedule, rows: Map<string, KoiosUtxo>, at: number): boolean {
  const made = s.chains.find((c) => makers(c).includes(b.txHash));
  if (made) return made.at > at;
  if (s.leaves?.[ref(b)] !== undefined) return false;
  const time = rows.get(ref(b))?.block_time;
  const moved = time === undefined ? Infinity : time * 1000 + CLOCKS_APART_MS;
  const mixedIn = (c: ChainRecord) => [...poolsOf(c), ...(c.tail ? [c.tail.pool] : [])];
  return s.chains.some((c) => c.at > at && c.at <= moved && mixedIn(c).includes(poolOf(b)));
}

/** The boxes of `boxes` a mix from any of the public accounts put where they are: the private balance leaves them out. */
const fromPublic = (boxes: OutRef[], s: Schedule) => boxes.filter((b) => accountOf(originOf(b, s)) !== undefined);

/**
 * Those public account `account`'s mix put in: only that account pays to mix them again, which ties nothing new.
 * Another account paying for their mixes would tie the two accounts together.
 */
const fromAccount = (boxes: OutRef[], s: Schedule, account: number) => boxes.filter((b) => accountOf(originOf(b, s)) === account);

/**
 * `boxes`, in backOrder's order, as the escape hatch takes one, paid from the private balance or from `active`, the
 * account on screen: that account's own and those no public account put in first, then another account's, the lowest
 * first (status's `otherAccounts`). Paid for from here, another account's box ties the two accounts, so it's taken only
 * where nothing else is, and its question names that account then (1.6.0's release review, R3-3).
 */
function hatchOrder(boxes: OutRef[], s: Schedule, active: number): OutRef[] {
  const rank = (b: OutRef) => {
    const account = accountOf(originOf(b, s));
    return account === undefined || account === active ? 0 : 1 + account;
  };
  return [...boxes].sort((a, b) => rank(a) - rank(b));
}

/**
 * The public account whose deposit put box `b` where it is, when one did and no mix has moved it since: a public
 * Bootstrap's box, a 1.5.0 public seed's whose record the update still found, a public mix's cut short at its
 * deposit; after a restore, a deposit Koios said spent that account's UTxO. The deposit spent the account and made the
 * box, so the box's way back ties the account to the private UTxO it makes (1.6.0's release review, PRIV-3). A box a
 * mix made, even one the account paid for, is one of its outputs, and stays a box back from Lovejoin, as 1.5.0 had it.
 * A 1.5.0 seed's whose record went before the update can't be told from a mix's last box without asking (316#1).
 */
function depositAccountOf(s: Schedule, b: OutRef): number | undefined {
  const chain = s.chains.find((c) => c.deposit === b.txHash);
  if (chain) return chain.session === undefined ? (chain.account ?? 0) : undefined;
  // Its record gone: its entry keeps the deposit (a public Bootstrap's or seed's is its id, its chain being the deposit alone).
  const entry = (s.mixes ?? []).find((e) => (e.deposit ?? (e.bootstrap || e.seed ? e.id : undefined)) === b.txHash);
  if (entry) return entry.session === undefined ? (entry.account ?? 0) : undefined;
  // Its entry closed too, by count, with this box still out: what its record said, kept by its deposit (316#1).
  const kept = s.depositors?.[b.txHash];
  if (kept) return kept.account;
  const told = s.origins?.[b.txHash];
  return told?.public && mixedFor(told, poolOf(b)) === false ? (told.account ?? 0) : undefined;
}

/**
 * The private session whose deposit put box `b` where it is, when one did and no mix has moved it since, as
 * depositAccountOf finds a public account's: a session's chain's deposit, its collateral's too (Tail `deposit`), or a
 * private Bootstrap's, kept by its deposit once its record and its mix went (`depositors`, chunk 51, l2rank#3,
 * l2still#2); after a restore, a deposit Koios said one of the phrase's one-time keys paid (`oneTime`: each
 * key, lower case, with its session index). A deposit's only, never a mix's: a mix a session's one-time account paid
 * has that key among its inputs too, and its boxes stay boxes, as PRIV-3 has a public mix's. The box's way back ties
 * that session to the private UTxO it makes, on chain (chunk 51, time#1, still#1, own#4, money#3).
 */
function depositSessionOf(s: Schedule, b: OutRef, oneTime: ReadonlyMap<string, number>): number | undefined {
  const chain = s.chains.find((c) => c.deposit === b.txHash || c.tail?.deposit === b.txHash);
  if (chain) return chain.session;
  const entry = (s.mixes ?? []).find((e) => (e.deposit ?? (e.bootstrap || e.seed ? e.id : undefined)) === b.txHash);
  if (entry) return entry.session;
  // Its entry closed too, by count, with this box still out: whose deposit it was, kept by that deposit (l2rank#3).
  const kept = s.depositors?.[b.txHash];
  if (kept) return kept.session;
  const told = s.origins?.[b.txHash];
  if (!told || told.public || mixedFor(told, poolOf(b)) !== false) return undefined;
  return told.inputs?.map((k) => (k.cred === undefined ? undefined : oneTime.get(k.cred.toLowerCase()))).find((i) => i !== undefined);
}

/** The deposits the wallet's records name: its chains' and their collaterals', its mixes' kept in the list, and a seed's or a Bootstrap's kept after its record went (`depositors`). */
const depositsNamed = (s: Schedule) =>
  new Set([
    ...s.chains.flatMap((c) => [...(c.deposit ? [c.deposit] : []), ...(c.tail ? [c.tail.deposit] : [])]),
    ...(s.mixes ?? []).flatMap((e) => {
      const d = e.deposit ?? (e.bootstrap || e.seed ? e.id : undefined);
      return d ? [d] : [];
    }),
    ...Object.keys(s.depositors ?? {}),
  ]);

/** Whose a deposit was, as `depositors` keeps it, seen `now`: a private session's, or else a public account's. */
const depositor = (session: number | undefined, account: number | undefined, now: number) =>
  session === undefined ? { account: account ?? 0, seen: now } : { session, seen: now };

/**
 * Keeps whose deposit each open seed's or Bootstrap's entry names (`depositors`), its record gone already: 1.9.1 kept
 * none for a private Bootstrap, whose record went 3 h after it ended, so its mix's count closing early left its box
 * read as one a mix moved (chunk 51, l2still#2). Done on every write (`update`), before its change: a run that closes
 * such an entry by count before any sortOut does (Bring every box back now, the retired pools' run, a withdraw maybe
 * sent that settles first) left that deposit's box of unknown making (l3time#2). It keeps nothing the entry doesn't name
 * already. A private one's id is its return's, never its deposit.
 */
function keepOpenDepositors(s: Schedule, now: number): void {
  for (const e of entries(s)) {
    if (!(e.bootstrap || e.seed) || s.chains.some((c) => c.id === e.id)) continue;
    const deposit = e.deposit ?? (e.session === undefined ? e.id : undefined);
    if (deposit) (s.depositors ??= {})[deposit] ??= depositor(e.session, e.account, now);
  }
}

/** The transactions of chain `c` that mix the wallet's boxes: its mixes, and its collateral's (ChainRecord `tail`). */
const mixesOf = (c: ChainRecord): string[] => [...c.mixes, ...(c.tail ? [c.tail.mix] : [])];

/**
 * Whether box `b` is where a mix put it, as the wallet's records or Koios's answer say: a leaf one of its chains' mixes
 * made, kept with its record, or after it where the record said a mix made it (`mixedLeaves`), or, with no record of
 * it, one Koios said a mix in its pool made. Never a deposit's box, a Bootstrap's or a seed's leaves included, whether
 * its mix's count closed and whatever records of it went (chunk 51, l2rank#3, l2still#2), nor one a chain of its own
 * made short of its last mixes, which it holds as not mixed yet (unmixedOf). A leaf kept before the record said, which
 * may be either, isn't one either. Its way back alone is what a stealth mint takes first (chunk 51, the owner's answer
 * 4 to B15).
 */
function mixedBoxOf(s: Schedule, b: OutRef): boolean {
  if (depositsNamed(s).has(b.txHash)) return false;
  if (s.chains.some((c) => mixesOf(c).includes(b.txHash) && c.leaves.some((l) => ref(l) === ref(b)))) return true;
  if (s.mixedLeaves?.includes(ref(b))) return true;
  return !recorded(s)(b) && mixedFor(s.origins?.[b.txHash], poolOf(b)) === true;
}

/**
 * Whether box `b` is one a mix of the wallet's own recorded chains made short of its last mixes (unmixedOf): no box a
 * mix moved all the way, but a box whose making the wallet knows, as PRIV-3 has a mix's output.
 */
const ownMixOf = (s: Schedule, b: OutRef): boolean => s.chains.some((c) => mixesOf(c).includes(b.txHash));

/**
 * What a box back from Lovejoin, withdraw `txHash`, leaves in the private balance's history (activity.ts `origin`):
 * a box's own, merged with each public account in `ties` (Withdrawing `ties`), as money made private from it is. Coin
 * selection then keeps it apart from what isn't that account's, and a review that spends it beside other money says
 * which accounts it ties (shared/histories.ts). None tied: nothing, and the history calls it a box (classOf).
 */
const tiedOrigin = (txHash: string, ties: number[] | undefined) =>
  ties?.length ? { origin: merged([boxFrom(txHash), ...ties.map(madePrivate)]) } : {};

/**
 * The public accounts history `c` names, money made private from each (shared/histories.ts): "public:<n>", or the bare
 * "public" of a wallet from before several accounts, account 0's.
 */
const accountsIn = (c: HistoryClass | undefined): number[] =>
  (c?.id.split("+") ?? []).flatMap((p) => (p === "public" ? [0] : /^public:\d+$/.test(p) ? [Number(p.slice("public:".length))] : []));

/** Where the wallet's own chains left its boxes, mixed all the way: each recorded chain's leaves, and those kept after its record went. */
const ownLeaves = (s: Schedule) => new Set([...s.chains.flatMap((c) => c.leaves.map(ref)), ...Object.keys(s.leaves ?? {})]);

/** Moves pool `p`'s due time `from` to `to`, with its marks, changed by `mark`. */
function moveDue(s: Schedule, from: number, to: number, mark?: (m: DueMark) => void, p = CLASSIC): void {
  const due = dueFor(s, p);
  const at = due.indexOf(from);
  if (at < 0) return;
  due[at] = to;
  const m: DueMark = { ...s.marks?.[from] };
  if (s.marks) delete s.marks[from];
  mark?.(m);
  if (Object.keys(m).length) (s.marks ??= {})[to] = m;
}

/**
 * Takes due time `due`, or the earliest, out of the schedule (its marks go
 * with it): a withdraw about to be sent holds it (Withdrawing `due`).
 * Undefined when there's none.
 */
function takeDue(s: Schedule, due: number | "earliest" | undefined, p = CLASSIC): number | undefined {
  const kept = dueIn(s, p);
  if (due === undefined || !kept.length) return undefined;
  const times = dueFor(s, p).sort((a, b) => a - b);
  const at = due === "earliest" ? 0 : times.indexOf(due);
  return at < 0 ? undefined : times.splice(at, 1)[0];
}

/**
 * Whether a schedule holds nothing: no record is kept for it (privacy review
 * §2.18). An empty list of mixes is nothing.
 */
const empty = (s: Schedule) =>
  !s.due.length &&
  !s.chains.length &&
  !s.notMixed &&
  !s.withdrawing &&
  !Object.keys(s.leaves ?? {}).length &&
  !s.mixedLeaves?.length &&
  !Object.keys(s.origins ?? {}).length &&
  !Object.keys(s.depositors ?? {}).length &&
  !Object.keys(s.asking ?? {}).length &&
  !Object.keys(s.pools ?? {}).length &&
  !s.mixes?.length &&
  !s.launches?.length &&
  !s.copies?.length &&
  !s.bringing &&
  !s.bringStopped &&
  !Object.keys(s.counted ?? {}).length &&
  s.recheck === undefined;

/** What Bring every box back now's record may say it waits for (Bringing `waiting`): one a later build wrote, none. */
const BRING_WAITS: readonly LovejoinBringWait[] = ["again", "chain", "landing", "collateral", "withdraw", "payment"];

/** What Settings shows of Bring every box back now (LovejoinHeld `bringing`): the reason it stopped, once it did. */
const bringingView = (b: Bringing): NonNullable<LovejoinHeld["bringing"]> => ({
  back: b.back,
  ...(b.pool !== undefined ? { pool: b.pool } : {}),
  ...(b.retired && b.pool === undefined ? { retired: true as const } : {}),
  ...(b.left !== undefined ? { left: b.left } : {}),
  ...(b.confirming ? { confirming: b.confirming } : {}),
  ...(b.why !== undefined ? (b.stopped ? { stopped: b.why } : { why: b.why }) : {}),
  ...(b.held ? { held: true as const } : {}),
  ...(b.waiting !== undefined && BRING_WAITS.includes(b.waiting) ? { waiting: b.waiting } : {}),
  ...(b.late && b.confirming ? { late: true as const } : {}),
});

/** How many of entry `e`'s boxes in pool `p` are still out: neither back nor taken into a later mix. */
function outIn(e: MixEntry, p: string): number {
  const share = e.shares.find((x) => poolOf(x) === p);
  return share ? Math.max(0, share.boxes - (share.back ?? 0) - (share.moved ?? 0)) : 0;
}

/** Whether entry `e` has any box still out, in any pool. */
const open = (e: MixEntry) => e.shares.some((x) => x.boxes - (x.back ?? 0) - (x.moved ?? 0) > 0);

/** Entry `e`'s share in pool `p`, made if it had none: what's counted against it there. */
function shareIn(e: MixEntry, p: string): MixEntry["shares"][number] {
  let share = e.shares.find((x) => poolOf(x) === p);
  if (!share) e.shares.push((share = { ...(p === CLASSIC ? {} : { pool: p }), boxes: 0 }));
  return share;
}

/** Chain `c`'s entry in the list of mixes, as it's recorded: its boxes in each pool, none back yet. */
function entryOf(c: ChainRecord): MixEntry {
  return {
    id: c.id,
    ...(c.deposit ? { deposit: c.deposit } : {}),
    at: c.at,
    ...(c.session !== undefined ? { session: c.session } : {}),
    ...(c.session === undefined ? { account: c.account ?? 0 } : {}),
    ...(c.again ? { again: true as const } : {}),
    ...(c.seed ? { seed: true as const } : {}),
    ...(c.bootstrap ? { bootstrap: true as const } : {}),
    shares: poolsOf(c).map((p) => ({ ...(p === CLASSIC ? {} : { pool: p }), boxes: shareOf(c, p) })),
  };
}

/**
 * The list of mixes, made from the chains' records where a record 1.5.0 kept
 * has none: once, so an entry closed since never comes back (Schedule
 * `mixes`). A pool read squares their counts up with the boxes it finds
 * (squareUp).
 */
function entries(s: Schedule): MixEntry[] {
  return (s.mixes ??= s.chains.map(entryOf));
}

/** How many of entry `e`'s boxes its chain left not mixed yet, as the last pool read found (ChainRecord `left`): they stay its own. */
function leftOf(s: Schedule, e: MixEntry): number {
  const c = s.chains.find((r) => r.id === e.id);
  return c?.ended && c.stopped ? (c.left ?? 0) : 0;
}

/** The entries with a box still out in pool `p`, oldest first: Bootstraps' alone, or none of theirs. */
const openIn = (s: Schedule, p: string, bootstrap: boolean) =>
  entries(s)
    .filter((e) => outIn(e, p) > 0 && !!e.bootstrap === bootstrap)
    .sort((a, b) => a.at - b.at);

/**
 * One of the wallet's boxes in pool `p` came back (`box`, what its withdraw
 * spent), counted against a mix in the list. A box a Bootstrap held, against
 * the Bootstrap that held it (`holder`, as the read it was taken from found
 * it: holderOf), else the one whose deposit it sat at, else the pool's oldest
 * open Bootstrap: never one by age alone, which would close with its boxes
 * still where its deposit put them, and those would come back by themselves
 * (1.6.0's release review, 316#0). A box a recorded chain made and left not
 * mixed yet, against that chain's own: it's that chain's. One still where a
 * Bootstrap brought back all at once put it, against that Bootstrap. Any
 * other against the pool's oldest open mix with a mixed box still out, since
 * mixed boxes are interchangeable (chunk 34's session 1, 5), or a Bootstrap
 * brought back all at once; never one still holding its boxes, which would
 * then hold one fewer, and let one come back by itself. With none, it's no
 * mix's: a box from before the list, a restore's, another device's. Nor is a
 * box a Bootstrap's collateral's tail made, which its entry never counts
 * (chainSent).
 */
function countBack(s: Schedule, p: string, box: OutRef | undefined, bootstrap = false, holder?: string): void {
  const own = box && s.chains.find((c) => makers(c).includes(box.txHash));
  if (own?.bootstrap && own.tail && (box!.txHash === own.tail.deposit || box!.txHash === own.tail.mix)) return;
  const unmixed = own && !own.leaves.some((l) => ref(l) === ref(box!)) ? entries(s).find((e) => e.id === own.id && outIn(e, p) > 0) : undefined;
  const candidates = openIn(s, p, bootstrap);
  const released = bootstrap ? [] : openIn(s, p, true).filter((e) => e.released);
  // A Bootstrap's deposit made its boxes there alone: one still there is that Bootstrap's, held or let go.
  const atDeposit = box ? openIn(s, p, true).find((e) => depositOf(s, e) === box.txHash) : undefined;
  const its = bootstrap ? (candidates.find((e) => e.id === holder) ?? atDeposit) : atDeposit?.released ? atDeposit : undefined;
  const target = unmixed ?? its ?? candidates.find((e) => outIn(e, p) > leftOf(s, e)) ?? candidates[0] ?? released[0];
  if (!target) return;
  const share = shareIn(target, p);
  share.back = (share.back ?? 0) + 1;
}

/**
 * The wallet's boxes of `owned` in pool `p` that a Bootstrap may hold: never one a withdraw of Bring every box back now
 * went for, counted back as it went (Schedule `counted`). A node may drop that withdraw, the box free again two hours
 * on: held by count, it stood in for a box its Bootstrap still has out, which came back by itself counted against
 * nothing, and the Bootstrap never closed, holding another box of the wallet's for good. Free, it comes back by itself,
 * counted once (1.6.0's release review, R3-5).
 */
const holdable = (s: Schedule, owned: OutRef[], p: string) => inPool(owned, p).filter((b) => s.counted?.[ref(b)] === undefined);

/**
 * Which open Bootstrap holds box `b` (its MixEntry `id`), as a read that lists `owned`, the wallet's boxes, finds it:
 * the one whose deposit put it there; else, a box someone else's mix moved, the oldest whose deposit went in (`found`,
 * or a box of it there now) with more boxes out than are still where it put them, whose box that was, as bootstrapOf
 * holds them. Bringing it back counts it against that one (countBack): counted against another, that one would close
 * with its own boxes still at its deposit, and they'd come back by themselves, unmixed (1.6.0's release review,
 * 316#0). None for a box no Bootstrap holds.
 */
function holderOf(s: Schedule, owned: OutRef[], b: OutRef): string | undefined {
  const p = poolOf(b);
  const holding = openIn(s, p, true).filter((e) => !e.released);
  // As bootstrapOf counts them: a box counted back already is none of a Bootstrap's still out (holdable).
  const mine = holdable(s, owned, p);
  const there = (e: MixEntry) => mine.filter((x) => x.txHash === depositOf(s, e)).length;
  return (holding.find((e) => depositOf(s, e) === b.txHash) ?? holding.find((e) => (e.found || there(e) > 0) && outIn(e, p) > there(e)))?.id;
}

/**
 * Mixing again took `count` of the wallet's boxes in pool `p` into chain
 * `except`, as its first mix went: from the mixes they were out from, those
 * whose chain left boxes not mixed yet first (mixing again takes those
 * first), then the oldest. A Bootstrap's are never taken.
 */
function moveOn(s: Schedule, p: string, count: number, except: string): void {
  const from = openIn(s, p, false).filter((e) => e.id !== except);
  let left = count;
  for (const e of [...from.filter((x) => leftOf(s, x) > 0), ...from.filter((x) => leftOf(s, x) === 0)]) {
    if (left <= 0) break;
    const take = Math.min(left, outIn(e, p));
    const share = shareIn(e, p);
    share.moved = (share.moved ?? 0) + take;
    left -= take;
  }
}

/**
 * A pool read found `listed`, the wallet's boxes in pool `p`, spent or not,
 * with nothing of the wallet's being sent: fewer than the list's mixes have
 * out there, and the oldest are counted back for the rest. A box brought back
 * from another device, or a 1.5.0 chain's entry made after some of its boxes
 * came back, is squared up so. Only a mix whose chain's record went, or
 * ended RECORD_KEEP_MS ago, as a record is kept so long, is squared up: a
 * listing that's behind (a Koios backend lagging) may not show a box a
 * recent chain made yet, and those boxes aren't counted against the older
 * mixes either. Bootstraps last: closed, one would stop holding a box. Each
 * first for its boxes no longer where its deposit put them, then the oldest:
 * those still there are its own, and a Bootstrap counted for another's would
 * close and let them come back by themselves (1.6.0's release review, 316#0).
 */
function squareUp(s: Schedule, p: string, listed: OutRef[], now: number): void {
  const recent = s.chains.filter((c) => !c.ended || now - c.ended < RECORD_KEEP_MS);
  const theirs = new Set(recent.flatMap(makers));
  const recentIds = new Set(recent.map((c) => c.id));
  const found = listed.filter((b) => !theirs.has(b.txHash)).length;
  const older = (bootstrap: boolean) => openIn(s, p, bootstrap).filter((e) => !recentIds.has(e.id));
  let extra = [...older(false), ...older(true)].reduce((n, e) => n + outIn(e, p), 0) - found;
  // Counts up to `most` of entry `e`'s boxes back, of those still to square up.
  const back = (e: MixEntry, most: number) => {
    const take = Math.min(extra, most);
    if (take <= 0) return;
    const share = shareIn(e, p);
    share.back = (share.back ?? 0) + take;
    extra -= take;
  };
  for (const e of older(false)) back(e, outIn(e, p));
  const there = (e: MixEntry) => listed.filter((b) => b.txHash === depositOf(s, e)).length;
  for (const e of older(true)) back(e, outIn(e, p) - there(e));
  for (const e of older(true)) back(e, outIn(e, p));
}

/**
 * Where entry `e`'s chain put its boxes: its deposit, kept on the entry, or its chain's record has it (an entry made
 * before the entry kept it). A public Bootstrap's chain is its deposit alone, so its id is the deposit's too.
 */
const depositOf = (s: Schedule, e: MixEntry) => e.deposit ?? s.chains.find((c) => c.id === e.id)?.deposit ?? e.id;

/**
 * The wallet's boxes of `owned` that its Bootstraps hold, in each pool
 * (chunk 34's session 1, 6): as many as its open Bootstrap entries there
 * still have out, unless brought back all at once (`released`). First those
 * still where a Bootstrap's deposit put them, never mixed; then, for each
 * Bootstrap whose deposit went in (`found`, or a box of it there now), as
 * many as it has out beyond those: boxes no record of the wallet's accounts
 * for, which someone else's mix moved and can't be told from the wallet's
 * other boxes there. Never before its deposit went in: nothing of its is in
 * the pool for a mix to have moved, and the wallet's other boxes held in its
 * place, one brought back counted against it, would let one of its own go
 * once it lands (1.6.0's release review, 316#0). None comes back by itself:
 * it gets no due time, isn't counted as not mixed yet, and isn't taken to mix
 * again. Each comes back by hand, and counts against the Bootstrap that held
 * it (holderOf, countBack). Never one counted back already (holdable).
 */
function bootstrapOf(s: Schedule, owned: OutRef[]): OutRef[] {
  const holding = (s.mixes ?? []).filter((e) => e.bootstrap && !e.released);
  if (!holding.length) return [];
  const deposits = new Set(holding.map((e) => depositOf(s, e)));
  const known = recorded(s);
  const held: OutRef[] = [];
  for (const p of new Set(owned.map(poolOf))) {
    const wanted = holding.reduce((n, e) => n + outIn(e, p), 0);
    const mine = holdable(s, owned, p);
    const there = (e: MixEntry) => mine.filter((b) => b.txHash === depositOf(s, e)).length;
    const moved = holding.filter((e) => e.found || there(e) > 0).reduce((n, e) => n + Math.max(0, outIn(e, p) - there(e)), 0);
    const order = [...mine.filter((b) => deposits.has(b.txHash)), ...mine.filter((b) => !deposits.has(b.txHash) && !known(b)).slice(0, moved)];
    held.push(...order.slice(0, wanted));
  }
  return held;
}

/**
 * The boxes of `owned` someone else, or another device, put in under the wallet's key, as far as the wallet can tell
 * (chunk 51, e1a#1): a deposit made it (depositsOf, by `origins`), no record of the wallet's names that deposit (a
 * chain's, a mix in the list, a public deposit's account kept after its chain's record), and none of its inputs was
 * under a key of the phrase's: a public account's payment key (Origin `public`: fromPublic), or one of `oneTime`, its
 * one-time accounts' (oneTimeKeys). Anyone can deposit a box under a Seedelf's register, read off its name: one a
 * stranger put in, mixed again from the private balance, tells them that mix, its funding and its change are the
 * name's. One kept before origins kept their inputs (1.9.1's) can't be told either way: rejudge has it asked about once
 * more, its box held as unsure meanwhile, so Mix my boxes again waits for the answer rather than call a deposit of the
 * wallet's own someone else's and leave it out (chunk 51, time#4). Only in a retired pool, never asked again, does it
 * read as someone else's here. Another device's session past the book's indices reads as someone else's too. Each is
 * left out of Mix my boxes again, and brought back, comes back as every box whose making the wallet can't place does,
 * after money others paid (withdrawOne, unplacedBox; chunk 51, l2rank#1, l2time#3). A box a mix made is never one: a
 * mix's box inputs aren't traced, so one its depositor mixed themselves reads as the wallet's own, and they can still
 * follow it (chunk 51, own#3, the owner's call).
 */
function someoneElsesOf(s: Schedule, owned: OutRef[], oneTime: Pick<ReadonlySet<string>, "has">, origins: Record<string, Origin> = s.origins ?? {}): OutRef[] {
  const named = new Set([...(s.mixes ?? []).map((e) => depositOf(s, e)), ...Object.keys(s.depositors ?? {})]);
  const ours = (o: Origin | undefined) => !!o?.inputs?.some((k) => k.cred !== undefined && oneTime.has(k.cred.toLowerCase()));
  return depositsOf(s, owned, origins).filter((b) => !origins[b.txHash]?.public && !named.has(b.txHash) && !ours(origins[b.txHash]));
}

/**
 * Whether anything of the wallet's may still be in pool `p` as schedule `s` and a read's `listed` have it: a box
 * listed there, one due, one not mixed yet or unsure, a mix of its own with boxes out there (a Bootstrap's held boxes
 * too), a chain whose record names it, or a withdraw from it that may have gone through. What status lists a copy for
 * (listedHere), and what keeps a sealed copy read (sortOut; fix round two's last review, R3-1).
 */
function stillIn(s: Schedule, p: string, listed: OutRef[]): boolean {
  const counts = countsIn(s, p);
  return (
    inPool(listed, p).length > 0 ||
    dueIn(s, p).length > 0 ||
    counts.notMixed > 0 ||
    counts.unsure > 0 ||
    entries(s).some((e) => outIn(e, p) > 0) ||
    s.chains.some((c) => poolsOf(c).includes(p)) ||
    (!!s.withdrawing && poolOf(s.withdrawing) === p)
  );
}

/** How long a swap's review uses a reading of the pool again (room): reviews in a row ask Koios once. */
export const POOL_ROOM_MS = 5 * 60_000;

/**
 * A whole number of boxes, one to `most`, or why not. A mix is capped at
 * MAX_MIX_BOXES because each box costs a wave of mix transactions and the
 * chain has to be sent one after another. A Bootstrap makes no mixes at all:
 * it's one deposit, so only the transaction's size caps it (mostBootstrap),
 * and from the private balance what its funding's reserves pay the deposit
 * and its way back for (privateBootstrapMost). `bootstrap`: said as a
 * Bootstrap's range.
 */
export function checkBoxes(boxes: number, most: number = MAX_MIX_BOXES, bootstrap = most !== MAX_MIX_BOXES): void {
  if (!Number.isInteger(boxes) || boxes < 1 || boxes > most) {
    throw new Error(t(bootstrap ? "lj.boxRange.bootstrap" : "lj.boxRange.mix", { most }));
  }
}

/** The width a chain goes at, and why it goes three when four was asked (chunk 34's D3). */
export interface Way {
  width: LovejoinWidth;
  fellBack?: string;
}

/** Why a chain asked to go four boxes a mix goes three: its pool has too few boxes free for four. */
const FOUR_SHORT = () => t("lj.width.warn.short");
/** Why: four boxes a mix would make the chain longer than one goes (MAX_CHAIN_MIXES). */
const FOUR_LONG = () => t("lj.width.warn.long");
/** Why: four boxes a mix didn't build, or the network's check of its first mix refused it. */
const FOUR_REFUSED = () => t("lj.width.warn.refused");
/** Why: four boxes a mix cost more than the return's spare ADA pays for a box at, where three pays for one. */
const FOUR_COST = () => t("lj.width.warn.cost");

/**
 * Why a token pool takes no new box, in words (takesNewBoxes): the same keys the pool's page says it in, from its
 * status's `unusable` (1.6.0's release review, MONEY-3; since the owner's call 34, only what nothing can be built for).
 */
const unusableReason = (why: LovejoinUnusable["why"]) =>
  why === "belowMinimum"
    ? t("lj.unusable.warn.belowMinimum")
    : why === "retired"
      ? t("lj.unusable.warn.retired")
      : t("lj.unusable.warn.superseded");

/**
 * The width a chain of `boxes` boxes, `depth` waves deep, goes at (chunk 34's D3): `asked`, unless that's four and
 * four can't take them all, with `free` others in the pool (each four-box mix draws three), or in a chain no longer
 * than one goes (MAX_CHAIN_MIXES). Then three, as every chain went before, and why, for its review: never fewer
 * boxes for the width, nor a box back unmixed for it. A Bootstrap makes no mixes, so it has none.
 */
export function widthFor(asked: LovejoinWidth, boxes: number, depth: number, free: number): Way {
  if (asked !== 4 || depth === 0 || boxes < 1) return { width: 3 };
  const mixes = boxes * mixesPerBox(depth, 4);
  if (mixes > MAX_CHAIN_MIXES) return { width: 3, fellBack: FOUR_LONG() };
  if (free < mixes * 3) return { width: 3, fellBack: FOUR_SHORT() };
  return { width: 4 };
}

/**
 * The width a chain across `four.length` legs goes at, each leg's boxes four a mix (`four`: what the spare ADA pays
 * for, `pays`; what the pool has room for, `room`; what goes, `fits`) beside three a mix's (`three`), D3's rule for
 * every chain (fanOut, acrossOf, a swap's review): four when it takes a box at all, and on every leg all it pays for
 * or as many as three would, never fewer boxes for the width. Four costing more, so that the ADA pays for fewer, is
 * four's price; four paying for none where three pays for some goes three (FOUR_COST). Neither with room: three, so
 * that what a refusal says is what three needs (chunk 34's 34e review, 7), and with no reason, as wherever three takes
 * no box either: one would say it mixes three at a time beside why nothing mixes (1.6.0's release review, 319-worker#0).
 */
export function wayOver(four: Array<{ pays: number; fits: number; room: number }>, three: Array<{ fits: number }>): Way {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const pays = sum(four.map((l) => l.pays));
  if (pays >= 1 && sum(four.map((l) => l.fits)) >= 1 && four.every((l, i) => l.fits >= Math.min(l.pays, three[i]!.fits))) {
    return { width: 4 };
  }
  if (sum(three.map((l) => l.fits)) < 1) return { width: 3 };
  if (pays < 1) return { width: 3, fellBack: FOUR_COST() };
  return { width: 3, fellBack: four.some((l) => l.room < l.pays) ? FOUR_SHORT() : FOUR_LONG() };
}

/**
 * The width Mix my boxes again goes at, from either side (againBoxes, publicAgainBuild), `count` boxes at a width and
 * `most` in one chain, of `mine`: four where asked and it takes a box, with as many as fit at four, the rest left for
 * the next Mix my boxes again; three where four takes none, and why. Four went three wherever three took more boxes,
 * so with four asked a pool short of room for them all mixed every box three a mix (the owner's test of 1.6.0,
 * 2026-10-19: "Four now, rest next press"). The review says how many of the wallet's go, and what three would take.
 */
export function againWay(asked: LovejoinWidth, count: (w: LovejoinWidth) => number, most: (w: LovejoinWidth) => number, mine: number): Way {
  if (asked !== 4) return { width: 3 };
  if (count(4) >= 1) return { width: 4 };
  return { width: 3, fellBack: most(4) < Math.min(mine, count(3)) ? FOUR_LONG() : FOUR_SHORT() };
}

/** How many boxes three a mix would take where four takes fewer (`way` at four), for the review's switch; none else. */
const atThreeOf = (way: Way, count: (w: LovejoinWidth) => number): { atThree?: number } =>
  way.width === 4 && count(3) > count(4) ? { atThree: count(3) } : {};

/**
 * Whether a chain built four boxes a mix that failed may be built three a mix instead (FOUR_REFUSED): anything of
 * Lovejoin's own (the build, the network's check of its first mix), never what another try may mend (Koios, a stale
 * pool read, a lock) or WebAssembly that trapped.
 */
const narrower = (e: unknown) =>
  !(e instanceof KoiosError || e instanceof WalletLocked || e instanceof StalePool || e instanceof ChainGone || isTrap(e));

/**
 * A catch that takes any failure for `answer`, as it did, but a trap: WebAssembly that trapped is broken for good, so
 * it's handed on to where the wallet locks (sw.ts answerUi, runs.ts, as runs.ts' own unlessTrap does), never read on
 * from (1.6.0's release review, 314-wasm#0, L3).
 */
const unlessTrap =
  <T>(answer: T) =>
  (e: unknown): T => {
    if (isTrap(e)) throw e;
    return answer;
  };

/**
 * Whether WebAssembly's evaluator takes UTxO `u` (core's eval::refusal): no reference script on it, and an inline datum,
 * if it has one, the wallet can read. A deposit takes a session's own UTxO holding a pool's token only if so
 * (holdings_of): any other comes back with the return, so its tokens make no box of that pool (acrossOf; 1.6.0's
 * release review, rr-1's note on 319-rust#0). Bytes that aren't hex aren't read, as core doesn't read them either.
 */
export function evaluable(u: KoiosUtxo): boolean {
  if (u.reference_script) return false;
  const bytes = (u.inline_datum as { bytes?: unknown } | null | undefined)?.bytes;
  if (typeof bytes !== "string" || !/^([0-9a-fA-F]{2})*$/.test(bytes)) return true;
  return withinDepth(hexBytes(bytes));
}

/** Text in CBOR, as minicbor reads it: UTF-8, or not text at all. */
const utf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Whether `b` is one well-formed CBOR item with nothing after it, nested no deeper than `max`, each array, map and tag
 * counting as a level: core's cbor::within_depth, which holds a row's datum to MAX_DEPTH (eval::unreadable_datum), as
 * minicbor reads each item, held to core's vectors (lovejoin-pool-vectors.json `scriptRowDatums`). A walk, never a
 * recursion: anyone can put a datum thousands of levels deep on a UTxO they make.
 */
export function withinDepth(b: Uint8Array, max = MAX_DEPTH): boolean {
  let p = 0;
  // The head at `p`, read past: its major type and argument, null for an indefinite length; none if it can't be one.
  const head = (): { major: number; n: bigint | null } | undefined => {
    if (p >= b.length) return undefined;
    const major = b[p]! >> 5;
    const info = b[p]! & 0x1f;
    p += 1;
    if (info < 24) return { major, n: BigInt(info) };
    if (info === 31) return { major, n: null };
    if (info > 27) return undefined;
    const size = 1 << (info - 24);
    if (p + size > b.length) return undefined;
    let n = 0n;
    for (let i = 0; i < size; i++) n = (n << 8n) | BigInt(b[p + i]!);
    p += size;
    return { major, n };
  };
  // A string of `n` bytes at `p`, read past: text must be UTF-8.
  const string = (major: number, n: bigint): boolean => {
    if (n > BigInt(b.length - p)) return false;
    const end = p + Number(n);
    if (major === 3) {
      try {
        utf8.decode(b.subarray(p, end));
      } catch {
        return false;
      }
    }
    p = end;
    return true;
  };
  // What's left of each open array, map and tag: how many items are still to come, or null for an indefinite length.
  const open: Array<bigint | null> = [];
  for (;;) {
    const h = head();
    if (!h) return false;
    // The items this one opens, if it's an array, a map or a tag.
    let opens: bigint | null | undefined;
    if (h.major === 0 || h.major === 1) {
      if (h.n === null) return false;
    } else if (h.major === 2 || h.major === 3) {
      if (h.n !== null) {
        if (!string(h.major, h.n)) return false;
      } else {
        // In chunks until a break, each a whole string of its own kind.
        for (;;) {
          if (p >= b.length) return false;
          if (b[p] === 0xff) {
            p += 1;
            break;
          }
          const chunk = head();
          if (!chunk || chunk.major !== h.major || chunk.n === null || !string(h.major, chunk.n)) return false;
        }
      }
    } else if (h.major === 4) {
      opens = h.n;
    } else if (h.major === 5) {
      opens = h.n === null ? null : h.n * 2n;
      if (opens !== null && opens > 0xffff_ffff_ffff_ffffn) return false;
    } else if (h.major === 6) {
      if (h.n === null) return false;
      opens = 1n;
    } else if (h.n === null && open.pop() !== null) {
      // A break ends only an indefinite array or map; a simple value or a float nests nothing.
      return false;
    }
    if (opens !== undefined) {
      if (open.length === max) return false;
      if (opens !== 0n) {
        open.push(opens);
        continue;
      }
    }
    // An item is done: it counts toward each open one it finishes.
    for (;;) {
      if (!open.length) return p === b.length;
      const left = open[open.length - 1]!;
      if (left === null) break;
      if (left > 1n) {
        open[open.length - 1] = left - 1n;
        break;
      }
      open.pop();
    }
  }
}

export class LovejoinService {
  /**
   * The networks whose public mix is being sent right now: the Send, the
   * page and the alarm never send one twice at once. Claimed before anything
   * is awaited (independent review L26).
   */
  private pumping = new Set<NetworkName>();
  /** One task at a time on each record (inTurn). */
  private turns = new Map<string, Promise<unknown>>();
  /**
   * Who made each box in the pools the private index listed last, by the
   * transaction that made it (madeBy): what the index says of a box beside
   * it, so the wallet asks nobody about one box. `classic`: the classic pool
   * came from the index; `fed`: the token pools its combined feed covered
   * (chunk 34's 34c). A pool read from Koios has its boxes' makings asked of
   * Koios's tx_info instead.
   */
  private provenance = new Map<NetworkName, { made: Map<string, NonNullable<IndexRow["made_by"]>>; classic: boolean; fed: Set<string> }>();
  /**
   * The chains recorded whose progress is being put where they wait
   * (recordChain), by id: not cut meanwhile (cuts). In memory: a worker that
   * stops in between never put it there, and the chain was cut.
   */
  private starting = new Set<string>();
  /** Every pool as a swap's review last read it, by network, and by pool (rooms). */
  private roomsRead = new Map<NetworkName, { at: number; rooms: Map<string, { others: number; free: number }> }>();
  /**
   * Whether each token pool takes a new box under an epoch's parameters, by network and pool (usableNow): measured
   * once an epoch, since it builds a box. Why not, when it doesn't.
   */
  private usables = new Map<string, { epoch: string; why?: LovejoinUnusable["why"] }>();
  /** When progress last looked for a public mix's transaction that may have gone through, by network (PUBLIC_LOOK_MS). */
  private looked = new Map<NetworkName, number>();
  /**
   * Withdraws that never went (refused, or not sent at all) whose sealed
   * record a lock kept the wallet from dropping then (withdrawOne), by hash:
   * dropped at the next look, never sent again as one that may have gone
   * (dropRefused, final review F5). In memory, which a lock doesn't clear.
   * A worker that stopped since forgot them: such a record is then looked
   * for, and sent again under a new withdraw's rules, as one Koios didn't
   * answer is (independent review M11).
   */
  private refused = new Set<string>();
  /** Token pools WebAssembly verified, by network and reference UTxO: verified once, as their bytes never change. */
  private verified = new Map<string, PoolView>();
  /** What discovery last handed over, by network: kept for when it can't answer, as a shown pool stays shown. */
  private handed = new Map<NetworkName, Array<PoolRef | CopyRef>>();
  /**
   * Whether each token pool's boxes can pay their own way back, by network and pool, as WebAssembly measured it
   * under an epoch's parameters (cantComeBack): measured once an epoch, since it builds a withdraw. And, where they
   * can, whether one then pays out part of itself on its own (`alone`, cantPayPart; chunk 51, gap-g5#1): none where
   * that wasn't asked, null where WebAssembly didn't say.
   */
  private comeBack = new Map<string, { epoch: string; why?: { has: string; needs: string }; alone?: boolean | null }>();

  /** The most boxes a Bootstrap paid from the private balance puts in, by network, pool, epoch and its funding's UTxOs (privateBootstrapMost). */
  private bootstrapMosts = new Map<string, number>();
  /** Each pool's `mix_logic` and its reward account, by network and pool (mixLogicOf): they never change for a pool. */
  private mixLogics = new Map<string, { hash: string; stake: string }>();

  /** How each of the wallet's chain transactions is watched (watchOf), by network and hash: a chain's pools never change. */
  private watches = new Map<string, Pick<Watching, "feed" | "pools">>();

  constructor(private readonly deps: LovejoinDeps) {}

  /**
   * The pools the wallet reads on `network`: the classic pool, then each token
   * pool discovery hands it, once WebAssembly has verified it from the bundled
   * templates and its seed (chunk 34's §2). One that doesn't verify is left
   * out; so is one that's the classic pool's, or named twice. No request.
   */
  private async readSet(network: NetworkName, quiet = false): Promise<LovejoinPool[]> {
    const mixBox = NETWORKS[network].lovejoin?.mixBox;
    if (!mixBox) return [];
    const classic: LovejoinPool = { id: CLASSIC, mixBox, lovelace: LOVEJOIN_DENOM };
    // Discovery failing is no pool gone: the wallet reads what it last handed over, so a read and the look at what
    // made its boxes never see two sets. `quiet`: as discovery last kept them, asking nobody (34e's review, 9). But a
    // trap isn't discovery failing: WebAssembly is broken for good, and it's handed on to where the wallet locks (sw.ts
    // answerUi, runs.ts), never read on from (1.6.0's release review, 314-wasm#0).
    const kept = (e: unknown) => {
      if (isTrap(e)) throw e;
      return this.handed.get(network) ?? [];
    };
    const found = quiet && this.deps.known
      ? await this.deps.known(network).catch(kept)
      : ((await this.deps.pools?.(network).catch(kept)) ?? []);
    if (this.deps.pools && !(quiet && this.deps.known)) this.handed.set(network, found);
    const pools: LovejoinPool[] = [classic];
    for (const handed of found) {
      // A copy is read as any pool is, and named so: it takes no new box (usableNow; MERGED-1).
      const pool = "copy" in handed ? this.verifiedPool(network, handed.copy, true) : this.verifiedPool(network, handed);
      if (pool && !pools.some((p) => p.id === pool.id || p.mixBox === pool.mixBox)) pools.push(pool);
    }
    // And each copy a one-time read found the wallet's boxes in, as the sealed schedule keeps them: no request (R2-4).
    // Only where copies are read at all (discovery's `copies`), as only then is one kept. Locked, or a record that
    // can't be read, none: no read of the wallet's boxes is made then.
    const sealed = this.deps.copies ? await this.read(network).then((s) => s.copies ?? [], () => [] as PoolRef[]) : [];
    for (const ref of sealed) {
      const pool = this.verifiedPool(network, ref, true);
      if (pool && !pools.some((p) => p.id === pool.id || p.mixBox === pool.mixBox)) pools.push(pool);
    }
    return pools;
  }

  /** Token pool `ref` as WebAssembly verifies it from the bundled templates and its seed, once; undefined if it doesn't. */
  private verifiedPool(network: NetworkName, ref: PoolRef, copy = false): LovejoinPool | undefined {
    const key = `${network}:${ref.reference.tx_hash}#${ref.reference.tx_index}`;
    let view = this.verified.get(key);
    if (!view) {
      try {
        view = JSON.parse(this.deps.wasm.lovejoinVerifyPool(JSON.stringify({ network, pool: ref }))) as PoolView;
      } catch (e) {
        if (isTrap(e)) throw e;
        return undefined;
      }
      this.verified.set(key, view);
    }
    // The classic pool's own scripts, as a token pool, are never one.
    if (view.mixBoxHash === NETWORKS[network].lovejoin?.mixBox) return undefined;
    return {
      id: view.id,
      mixBox: view.mixBoxHash,
      lovelace: BigInt(view.boxLovelace),
      ...(view.token ? { token: view.token } : {}),
      ref,
      ...(copy ? { copy: true as const } : {}),
      ...(view.version === "v2" ? { version: "v2" as const } : {}),
    };
  }

  /**
   * The copies discovery keeps that this device hasn't read for the wallet's boxes yet, verified, but those `set`
   * reads already (MERGED-1): each with the PoolRef it was handed as, read or refused. No request.
   */
  private async unreadCopies(network: NetworkName, set: LovejoinPool[]): Promise<{ refs: PoolRef[]; pools: LovejoinPool[] }> {
    const refs = (await this.deps.copies?.(network).catch(() => undefined)) ?? [];
    const pools: LovejoinPool[] = [];
    for (const ref of refs) {
      const pool = this.verifiedPool(network, ref, true);
      if (pool && ![...set, ...pools].some((p) => p.id === pool.id || p.mixBox === pool.mixBox)) pools.push(pool);
    }
    return { refs, pools };
  }

  /**
   * How far the public account's mix being sent has got, if one is: sent so
   * far, of all, and why it stopped, if it did. `advance`: send more of it
   * first, if there's room (the Lovejoin page, while it's open).
   */
  async progress(
    network: NetworkName,
    advance = false,
  ): Promise<{ total: number; sent: number; stopped?: string; maybeSent?: true; txs?: LovejoinChainTx[] } | null> {
    // A send that failed is said where the mix stopped, and a look that failed looks again next time: the page reads on.
    // Never past a trap (unlessTrap; 1.6.0's release review, L3).
    if (advance) await this.pumpPublic(network, 0).catch(unlessTrap(undefined));
    let s = await this.sendingOf(network);
    // Stopped at a transaction that may have gone through: looked for first, now and then, and said as it now stands.
    if (s?.maybe !== undefined && this.lookDue(network)) {
      await this.publicUnsettled(network).catch(unlessTrap(undefined));
      s = await this.sendingOf(network);
    }
    const maybe = (m: unknown) => (m !== undefined ? { maybeSent: true as const } : {});
    if (s) {
      return {
        total: s.txs.length,
        sent: s.next,
        ...(s.stopped ? { stopped: s.stopped } : {}),
        ...maybe(s.maybe),
        // Each transaction and where it is, while it's being sent: the Lovejoin page lists them (chunk 25).
        ...(s.stopped ? {} : { txs: chainTxsOf(s) }),
      };
    }
    // Its progress is gone: a lock, a closed browser or an update cut it, and its record says how far it got.
    if (!this.available(network)) return null;
    await this.cuts(network);
    const lastOf = async () => (await this.read(network)).chains.filter((c) => c.session === undefined).at(-1);
    let last = await lastOf();
    if (last?.maybe && this.lookDue(network)) {
      await this.publicUnsettled(network).catch(unlessTrap(undefined));
      last = await lastOf();
    }
    return last?.stopped ? { total: last.total, sent: last.sent, stopped: last.stopped, ...maybe(last.maybe) } : null;
  }

  /**
   * Whether progress looks for a public mix's transaction that may have gone
   * through now: at most every PUBLIC_LOOK_MS on a network, however often
   * Home and the UTxOs page ask. Counted as it's asked, so calls at once look
   * once.
   */
  private lookDue(network: NetworkName): boolean {
    const now = this.deps.now();
    const last = this.looked.get(network);
    if (last !== undefined && now >= last && now - last < PUBLIC_LOOK_MS) return false;
    this.looked.set(network, now);
    return true;
  }

  /** Whether Lovejoin is deployed on `network` (networks.ts: the UI's gate is the same). */
  available(network: NetworkName): boolean {
    return lovejoinOn(network);
  }

  async settings(): Promise<{ depth: LovejoinDepth; delay: LovejoinDelay; width: LovejoinWidth }> {
    const p = await this.deps.preferences.get();
    return { depth: p.lovejoinDepth, delay: p.lovejoinDelay, width: p.lovejoinWidth };
  }

  /**
   * Which of `hashes`, Lovejoin's own transactions, are on chain: each spends
   * or pays a box, so they're looked for on its pools' feeds since before the
   * earliest of `sentAt` (feed.ts), which name no transaction; with tx_status
   * while a feed can't say. `feed`: the contract's, for a token pool's box
   * back into a Seedelf; none, each on the feeds of its chain's pools (watchOf).
   */
  private async onChain(network: NetworkName, hashes: string[], sentAt?: number[], feed?: Watching["feed"]): Promise<Set<string>> {
    const at = sentAt?.length ? Math.min(...sentAt) : undefined;
    const how = feed ? undefined : await this.watchOf(network, hashes);
    const txs: Watching[] = hashes.map((txHash) => ({ txHash, ...(feed ? { feed } : how!.get(txHash)), ...(at !== undefined ? { sentAt: at } : {}) }));
    const { statuses } = await chainStatus(this.deps, network, txs);
    return new Set(hashes.filter((h) => statuses.get(h) != null));
  }

  /**
   * How each of `hashes`, transactions of the wallet's chains through Lovejoin
   * (a deposit, a mix, a chain's last), is looked for on chain (feed.ts), by
   * the pools its chain's record names (ChainRecord `pools`): the classic
   * pool's on its feed, as every chain before chunk 34; a token pool's on the
   * token pools' feed, which is told each pool by its `mix_box`, from the
   * device (the read set as discovery kept it); a chain across pools on both.
   * The classic pool's feed lists none of a token pool's boxes: a token
   * pool's chain watched there was never seen, and stalled at its window
   * (1.6.0's release review, DATA-1). A hash no record names is the classic
   * pool's, as before; with the records unreadable, none is on a feed, and
   * tx_status says.
   */
  async watchOf(network: NetworkName, hashes: string[]): Promise<Map<string, Pick<Watching, "feed" | "pools">>> {
    const key = (h: string) => `${network}:${h}`;
    const ask = hashes.filter((h) => !this.watches.has(key(h)));
    const found = new Map<string, Pick<Watching, "feed" | "pools">>();
    if (ask.length) {
      const chains = await this.read(network).then((s) => s.chains, () => undefined);
      // A read that fails names each pool by its id, below; a trap is handed on (L3).
      const set = chains?.some((c) => c.pools || c.tail) ? await this.readSet(network, true).catch(unlessTrap([] as LovejoinPool[])) : [];
      for (const h of ask) {
        const c = chains?.find((r) => r.id === h || makers(r).includes(h));
        if (!chains || !c) {
          // Not kept: its record may be read, or written, later.
          found.set(h, chains ? { feed: "lovejoin" } : {});
          continue;
        }
        // The collateral's deposit and mix are the 5 ₳ pool's alone, a pool on the token pools' scripts.
        const tail = c.tail && (h === c.tail.deposit || h === c.tail.mix);
        const pools = tail ? [c.tail!.pool] : poolsOf(c).filter((p) => p !== CLASSIC);
        // A pool the read set doesn't have now is named by its id, which no answer covers: tx_status says, not "not there".
        const boxes = pools.map((p) => set.find((x) => x.id === p)?.mixBox);
        const how: Pick<Watching, "feed" | "pools"> = pools.length
          ? { feed: !tail && shareOf(c, CLASSIC) > 0 ? "lovejoin" : "tokens", pools: boxes.map((b, i) => b ?? pools[i]!) }
          : { feed: "lovejoin" };
        if (boxes.every((b) => b !== undefined)) this.watches.set(key(h), how);
        found.set(h, how);
      }
    }
    return new Map(hashes.map((h) => [h, this.watches.get(key(h)) ?? found.get(h) ?? { feed: "lovejoin" }]));
  }

  /** The classic pool, as networks.ts places it: what a swap's return draws from until chunk 34's 34e. */
  private classic(network: NetworkName): LovejoinPool {
    const mixBox = NETWORKS[network].lovejoin?.mixBox;
    if (!mixBox) throw new Error(t("lj.notOnNetwork"));
    return { id: CLASSIC, mixBox, lovelace: LOVEJOIN_DENOM };
  }

  /**
   * Pool `id` as the wallet reads it (chunk 34's 34d): the classic pool when none, else a token pool discovery
   * found and WebAssembly verified. One the wallet doesn't read is refused: a mix only goes into a pool every wallet
   * is shown.
   */
  async poolNamed(network: NetworkName, id?: string): Promise<LovejoinPool> {
    if (!id || id === CLASSIC) return this.classic(network);
    const found = (await this.readSet(network)).find((p) => p.id === id);
    if (!found) throw new Error(t("lj.poolUnknown"));
    return found;
  }

  /**
   * Why a box of `pool` can't pay its own way back under `params` (chunk 34's §2: a token pool launched with too
   * little ADA a box, once the price of a byte rose past it), or undefined when it can: what's left of a box after
   * the withdraw's fee, and what its Seedelf output needs. The classic pool's always can. Measured in WebAssembly,
   * a withdraw built for the purpose, once an epoch. A check that can't be made says nothing.
   */
  private cantComeBack(network: NetworkName, pool: LovejoinPool, params: Record<string, unknown>): { has: string; needs: string } | undefined {
    if (pool.id === CLASSIC || !pool.ref) return undefined;
    const key = `${network}:${pool.id}`;
    const epoch = String(params.epoch_no ?? "");
    const kept = this.comeBack.get(key);
    if (kept?.epoch === epoch) return kept.why;
    let why: { has: string; needs: string } | undefined;
    let alone: boolean | null = null;
    try {
      // Only the way back: a box already there comes back whatever a new box's minimum is now. And, where it does,
      // whether it then pays out part of itself on its own, from the same measure (cantPayPart).
      const request = { network, params, poolRef: pool.ref, registered: true, backOnly: true, alone: true };
      const usable = JSON.parse(this.deps.wasm.lovejoinUsable(JSON.stringify(request))) as Measured;
      if (usable.why === "cantComeBack" && usable.has && usable.needs) why = { has: usable.has, needs: usable.needs };
      alone = aloneOf(usable);
    } catch (e) {
      if (isTrap(e)) throw e;
    }
    this.comeBack.set(key, { epoch, ...(why ? { why } : { alone }) });
    return why;
  }

  /**
   * Whether a box of `pool` comes back but then can't pay out part of itself on its own under `params` (chunk 51,
   * gap-g5#1): its box is under S0d's least, so a payment of part of one is spent with other money, which ties the
   * two. Used as any pool (the owner's call 34), and said wherever it's offered. Measured beside cantComeBack, in the
   * same WebAssembly call (S0d's own steps, built at the pool's box value), once an epoch; false where a box can't
   * come back at all, which cantComeBack says, and where the check can't be made.
   */
  private cantPayPart(network: NetworkName, pool: LovejoinPool, params: Record<string, unknown>): boolean {
    if (pool.id === CLASSIC || !pool.ref) return false;
    const key = `${network}:${pool.id}`;
    const epoch = String(params.epoch_no ?? "");
    const kept = this.comeBack.get(key);
    // Kept from a measure that didn't ask it: measured again, for both.
    if (kept?.epoch === epoch && !kept.why && kept.alone === undefined) this.comeBack.delete(key);
    if (this.cantComeBack(network, pool, params)) return false;
    return this.comeBack.get(key)?.alone === false;
  }

  /**
   * What a review says of each of `pools` it offers, under this epoch's parameters, `known` or read now (PoolSaid):
   * its boxes can't pay their own way back, or come back and can't pay out part of themselves on their own. Each is
   * picked as any pool (the owner's call 34), and said beside it: its token's way, and Change's list (chunk 51,
   * gap-g5#1). The classic pool's say nothing.
   */
  async said(network: NetworkName, pools: LovejoinPool[], known?: unknown): Promise<Map<string, PoolSaid>> {
    const measured = pools.filter((p) => p.id !== CLASSIC && p.ref);
    if (!measured.length) return new Map();
    const params = (known ?? (await this.deps.koios(network).epochParams())) as Record<string, unknown>;
    return new Map(
      measured.flatMap((p): Array<[string, PoolSaid]> => {
        if (this.cantComeBack(network, p, params)) return [[p.id, { stuck: true }]];
        return this.cantPayPart(network, p, params) ? [[p.id, { cantPayPart: true }]] : [];
      }),
    );
  }

  /**
   * The most boxes a Bootstrap paid from the private balance puts into pool `pool` (none: the classic pool's) at
   * once: one deposit's (mostBootstrap), held to what its mix session's funding pays the deposit's fee and its way
   * back for, reserves that don't grow with the boxes (chunk 34's 34d review, 3): the deposit's, and the way back's
   * that sessions.ts mixFunding adds (lovejoinBootstrapReserve, priced from the parameters since 1.7.0), since with
   * no collateral its return sweeps the deposit's change alone (1.6.0's release review, 318-rust#0). Measured in
   * WebAssembly, by building the deposit and that sweep, once an epoch: one deposit's most, at a dearer byte too.
   * None, and why, in a pool that takes no new box (takesNewBoxes): a private Bootstrap asks this before anything is
   * built (sessions.ts mixOutBuild), and the form asks it for its bound (privateBootstrapBounds). `known`: the
   * parameters its review read, for its funding too (1.6.0's release review, 318-worker#3). `inputs`: the UTxOs its
   * funding pays the session, one a part where it went in parts, every one of which the deposit spends: asked once
   * the parts are built (sessions.ts mixFunding), never more than for one.
   */
  async privateBootstrapMost(network: NetworkName, pool?: string, known?: Record<string, unknown>, inputs = 1): Promise<number> {
    const read = await this.poolNamed(network, pool);
    const params = known ?? (await this.deps.koios(network).epochParams());
    await this.takesNewBoxes(network, read, params);
    const key = `${network}:${read.id}:${String(params.epoch_no ?? "")}:${inputs}`;
    const kept = this.bootstrapMosts.get(key);
    if (kept !== undefined) return kept;
    const request = {
      network,
      params,
      most: mostBootstrap(read.id),
      ...(inputs > 1 ? { inputs } : {}),
      ...(read.ref ? { poolRef: read.ref } : {}),
    };
    const most = JSON.parse(this.deps.wasm.lovejoinBootstrapMost(JSON.stringify(request))) as number;
    this.bootstrapMosts.set(key, most);
    return most;
  }

  /**
   * The Bootstrap form's bounds from the private balance, from one read of the parameters: the most boxes
   * (privateBootstrapMost), and the way back's reserve its funding carries beside the deposit's (`back`, lovelace:
   * lovejoinBootstrapReserve, as sessions.ts mixFunding adds it), so what the form says the balance must hold counts
   * that reserve at any price of a byte (1.6.0's release review, bootstrap's call 1; 1.7.0). Its room for the funding's
   * fee and change is the form's own, fixed (FEE_ROOM): the build decides exactly (1.7.0's release review, pr333#0).
   */
  async privateBootstrapBounds(network: NetworkName, pool?: string): Promise<{ most: number; back: string }> {
    const params = await this.deps.koios(network).epochParams();
    const most = await this.privateBootstrapMost(network, pool, params);
    return { most, back: this.deps.wasm.lovejoinBootstrapReserve(JSON.stringify(params)) };
  }

  /**
   * The token pools of token `unit` (its policy and name, hex) the wallet reads, in the read set's order (the
   * earliest shown first), each with its box value (chunk 34's 34e): what a swap's review offers its proceeds. No
   * request. Never a copy, nor a retired pool, which take no new box: as the user types, a swap's review takes the
   * first of these with no check of its own (the merged fixes' review, MERGED-1; chunk 44).
   */
  async poolsOf(network: NetworkName, unit: string, quiet = false): Promise<LovejoinPool[]> {
    if (!this.available(network) || unit === "lovelace") return [];
    return (await this.readSet(network, quiet)).filter(
      (p) => p.token && p.ref && !p.copy && !isRetired(p) && p.token.policyId + p.token.assetName === unit,
    );
  }

  /**
   * Those of `pools` that take a new box under this epoch's parameters (usableNow), one read of the parameters for
   * them all, or `known`, those the caller read: a swap's review asks before it funds a box of one.
   */
  async usable(network: NetworkName, pools: LovejoinPool[], known?: unknown): Promise<LovejoinPool[]> {
    // A retired pool takes none, whatever the parameters say (chunk 44).
    const live = pools.filter((p) => !isRetired(p));
    if (!live.length) return [];
    // The parameters a swap's review read for its funding, when it has them: one read for both (34e's review, 9).
    const params = known ?? (await this.deps.koios(network).epochParams());
    return live.filter((p) => !this.usableNow(network, p, params));
  }

  /**
   * Whether `pool`'s boxes can't pay their own way back under this epoch's parameters (cantComeBack), `known` or read
   * now: a swap's review says so beside its token's way into the pool, which it picks as any other (the owner's call
   * 34, 2026-10-19). The classic pool's always can.
   */
  async stuck(network: NetworkName, pool: LovejoinPool, known?: unknown): Promise<boolean> {
    if (pool.id === CLASSIC || !pool.ref) return false;
    const params = (known ?? (await this.deps.koios(network).epochParams())) as Record<string, unknown>;
    return !!this.cantComeBack(network, pool, params);
  }

  /**
   * Every pool's `mix_box` the wallet reads on `network`, the classic pool's first: what Activity names a box of
   * the public account's by (activity.ts describe). No request.
   */
  async mixBoxes(network: NetworkName): Promise<string[]> {
    if (!this.available(network)) return [];
    // Discovery's kept pools, asking nobody, as Activity's comment says (1.6.0's release review, PRIV-4). The classic
    // pool's where the read fails, never past a trap (L3).
    return (await this.readSet(network, true).catch(unlessTrap([this.classic(network)]))).map((p) => p.mixBox);
  }

  /**
   * `pools` as the private index or Koios lists them (a read), by pool, and what the wallet's sent transactions spend:
   * read on the wallet's own clock, as the withdraws and chains write them (1.6.0's release review, L4).
   */
  private async listing(network: NetworkName, pools: LovejoinPool[]): Promise<{ rows: Map<string, KoiosUtxo[]>; spent: Set<string> }> {
    if (!pools.length) throw new Error(t("lj.notOnNetwork"));
    const { wallet, session, now } = this.deps;
    const [rows, spent] = await Promise.all([this.poolRows(network, pools), wallet.withKeys(() => spentSet(session, now()))]);
    return { rows, spent };
  }

  /**
   * Each pool's rows at the tip, by pool. The classic pool's from the private
   * index where it's up, each box with who made it (`provenance`), as Koios
   * rows; from Koios's credential_utxos otherwise, as before (chunk 26b). The
   * token pools' from the data layer's combined feed of every shown pool, each
   * box with who made it too (chunk 34's 34c), for the pools it covers; a
   * pool it doesn't, or every one while it can't answer, from Koios, in one
   * request with the classic pool's when that goes to Koios too. The same
   * reads for every wallet.
   */
  private async poolRows(network: NetworkName, pools: LovejoinPool[]): Promise<Map<string, KoiosUtxo[]>> {
    const rows = new Map<string, KoiosUtxo[]>();
    const made = new Map<string, NonNullable<IndexRow["made_by"]>>();
    const fed = new Set<string>();
    const note = (listed: IndexRow[]) => {
      for (const r of listed) if (r.made_by) made.set(r.ref.slice(0, r.ref.lastIndexOf("#")), r.made_by);
    };
    const classic = pools.find((p) => p.id === CLASSIC);
    const tokens = pools.filter((p) => p.id !== CLASSIC);
    const index = await this.deps.index?.(network);
    if (classic && index) {
      try {
        const { rows: listed, cursors } = await index.poolNow();
        // For the private watches of mixes and withdraws (feed.ts).
        for (const cursor of new Set(cursors)) await noteCursor(this.deps.session, network, "lovejoin", cursor, this.deps.now());
        note(listed);
        rows.set(CLASSIC, listed.map((r) => utxoOf(r, classic.mixBox, network)));
      } catch (e) {
        if (!(e instanceof IndexDown)) throw e;
      }
    }
    if (tokens.length && index && (!classic || rows.has(CLASSIC))) {
      try {
        const { rows: listed, pools: covered, cursors } = await index.tokensNow();
        // For the private watches of a token pool's deposits and mixes, on the token pools' own feed (feed.ts; 1.6.0's
        // release review, DATA-1).
        for (const cursor of new Set(cursors)) await noteCursor(this.deps.session, network, "tokens", cursor, this.deps.now());
        const cover = new Set(covered);
        const credOf = (r: IndexRow) => this.keysOf({ bech32: r.address }).cred;
        for (const p of tokens) {
          if (!cover.has(p.mixBox)) continue;
          rows.set(p.id, listed.filter((r) => credOf(r) === p.mixBox).map((r) => utxoOf(r, p.mixBox, network)));
          fed.add(p.id);
        }
        note(listed);
      } catch (e) {
        if (!(e instanceof IndexDown)) throw e;
      }
    }
    if (rows.has(CLASSIC) || fed.size) this.provenance.set(network, { made, classic: rows.has(CLASSIC), fed });
    else this.provenance.delete(network);
    const ask = pools.filter((p) => !rows.has(p.id));
    if (!ask.length) return rows;
    const answer = await this.deps.koios(network).credentialUtxos(ask.map((p) => p.mixBox));
    if (ask.length === 1) {
      rows.set(ask[0]!.id, answer);
      return rows;
    }
    // Several pools in one answer: each row is its `mix_box`'s, by the credential Koios gives it, or its address's.
    const credOf = (u: KoiosUtxo) => u.payment_cred ?? this.keysOf({ bech32: u.address }).cred;
    for (const p of ask) rows.set(p.id, answer.filter((u) => credOf(u) === p.mixBox));
    return rows;
  }

  /**
   * Looks for token pools launched since the wallet last did, as the
   * Lovejoin page opens (chunk 34's 34c): the data layer's list, or Koios's
   * holder where there's none. What's found is read from the next pool read on.
   * `grew`: what that read reads changed with this look, so the hub, which
   * read the pools while the look went on, reads them again (1.6.0's
   * rehearsal, R10: a restored wallet's hub showed no token pool, nor its 8
   * boxes in them, until Refresh).
   */
  async lookForPools(network: NetworkName): Promise<{ grew: boolean }> {
    if (!this.available(network) || !this.deps.lookForPools) return { grew: false };
    const before = await this.wouldRead(network);
    await this.deps.lookForPools(network);
    const after = await this.wouldRead(network);
    return { grew: after.size !== before.size || [...after].some((k) => !before.has(k)) };
  }

  /**
   * What the next pool read reads beside the classic pool, as discovery keeps it, asking nobody: each pool handed
   * over, by reference UTxO and whether it's a copy, and each copy it reads once (MERGED-1). For lookForPools.
   */
  private async wouldRead(network: NetworkName): Promise<Set<string>> {
    const at = (ref: PoolRef) => `${ref.reference.tx_hash}#${ref.reference.tx_index}`;
    const handed = (await (this.deps.known ?? this.deps.pools)?.(network).catch(() => undefined)) ?? [];
    const copies = (await this.deps.copies?.(network).catch(() => undefined)) ?? [];
    return new Set([...handed.map((h) => ("copy" in h ? `copy:${at(h.copy)}` : at(h))), ...copies.map((c) => `unread:${at(c)}`)]);
  }

  /**
   * Every pool the wallet reads (a read): each one's rows less what a sent
   * transaction of the wallet's spends, the wallet's boxes in it, its boxes as
   * Koios lists them, those spent included (`listed`), and its others; and
   * the wallet's boxes in every pool together, each named by its pool. A box
   * a sent transaction spends may never go: that transaction can be dropped,
   * and Mix my boxes again's first mix spends boxes an older chain left not
   * mixed yet. Until it's gone from the listing, the record that says it
   * isn't mixed stays (sortOut).
   */
  private async ours(network: NetworkName): Promise<{ reads: PoolRead[]; owned: OutRef[]; listed: OutRef[] }> {
    const pools = await this.readSet(network);
    // Each copy discovery keeps that this device hasn't read yet, read once in this listing: every copy kept, so the
    // same for every device that found them. One holding the wallet's boxes is read from now on, as a copy: after a
    // restore, the boxes a mix put in it before are found again (the merged fixes' review, MERGED-1). None kept, as
    // for every device with no copy: the listing is as it was.
    const unread = await this.unreadCopies(network, pools);
    const { rows, spent } = await this.listing(network, [...pools, ...unread.pools]);
    const reads: PoolRead[] = [];
    const mine: PoolRef[] = [];
    for (const pool of [...pools, ...unread.pools]) {
      const all = rows.get(pool.id) ?? [];
      const { boxes: listed, otherBoxes } = await this.ownership(network, all, pool);
      if (unread.pools.includes(pool)) {
        if (!listed.length) continue;
        mine.push(pool.ref!);
      }
      reads.push({
        pool,
        rows: unspent(all, spent),
        owned: listed.filter((b) => !spent.has(ref(b))),
        listed,
        // What the floor counts: real boxes that aren't ours and aren't spent.
        others: otherBoxes.filter((b) => !spent.has(ref(b))),
      });
    }
    // Those holding the wallet's boxes kept sealed first, then all of them kept as read: a write that fails reads them
    // again at the next read, and finds the same (round two's review, R2-4).
    if (unread.refs.length) {
      const at = (r: PoolRef) => `${r.reference.tx_hash}#${r.reference.tx_index}`;
      const sealed = mine.length
        ? await this.update(network, (s) => {
            const have = new Set((s.copies ?? []).map(at));
            const more = mine.filter((r) => !have.has(at(r)));
            if (more.length) s.copies = [...(s.copies ?? []), ...more];
          }).then(
            () => true,
            () => false,
          )
        : true;
      if (sealed) await this.deps.copiesRead?.(network, unread.refs).catch(() => undefined);
    }
    return { reads, owned: reads.flatMap((r) => r.owned), listed: reads.flatMap((r) => r.listed) };
  }

  /**
   * How many boxes session `index`'s `rows` pay for at the set depth (`again`: the mixes alone), or at
   * `fixed`, the depth a swap was approved with (independent review L21).
   */
  async plan(
    network: NetworkName,
    index: number,
    rows: KoiosUtxo[],
    collateral: KoiosUtxo | undefined,
    again = false,
    fixed?: LovejoinDepth | 0,
    pool?: LovejoinPool,
    own: string[] = [],
    width: LovejoinWidth = 3,
    reserve = false,
  ): Promise<LovejoinPlan> {
    const depth = fixed ?? (await this.settings()).depth;
    // A token pool's own UTxOs holding its token pay for its boxes too (`own`: the session's transactions).
    const request = {
      network,
      index,
      utxos: rows,
      ...outRefOf(collateral),
      depth,
      again,
      ...(width !== 3 ? { width } : {}),
      ...(pool?.ref ? { poolRef: pool.ref, own } : {}),
      // Funded for its collateral's tail: that comes out first (collateralPool).
      ...(reserve ? { collateralReserve: true } : {}),
    };
    return this.deps.wallet.withKeys(
      (keys) => JSON.parse(this.deps.wasm.planLovejoin(keys.oneTime, JSON.stringify(request))) as LovejoinPlan,
    );
  }

  /**
   * Whether the pool has enough other boxes to mix `boxes` boxes at the set
   * depth with (a pool read), or why not: checked before a mix is funded.
   * The wallet's own boxes don't count: a mix never takes two of them.
   * `known`: the parameters the mix's review read, for its funding too
   * (1.6.0's release review, 318-worker#3).
   */
  async fits(network: NetworkName, boxes: number, pool?: string, asked?: LovejoinWidth, known?: unknown): Promise<Way | undefined> {
    const into = await this.poolNamed(network, pool);
    // A pool that takes no new box is refused one before it's read (1.6.0's release review, MONEY-3).
    await this.takesNewBoxes(network, into, known);
    const { others, reserved } = await this.split(network, undefined, undefined, into);
    // The tile's own mix (mixOutBuild) is the one place this is asked, so a
    // short pool here can say the public account could seed it instead. A
    // session's return never comes through here: it falls back to direct.
    this.floor(network, others.length, true);
    // Four boxes a mix where the form's switch has it (Settings' where none came: the owner's test of 1.6.0) and the
    // pool has room for it; three otherwise, which it must have.
    const { depth, width } = await this.settings();
    const room = free(others, reserved).length;
    const way = widthFor(asked ?? width, boxes, depth, room);
    await this.enough(room, boxes, way.width);
    // Nothing to say of three, as before four was offered.
    return way.width === 3 && !way.fellBack ? undefined : way;
  }

  /**
   * Lovejoin's pool as a swap's review sees it (privacy review §2.7): the
   * real boxes in it that aren't the wallet's (`others`, what the floor
   * counts), and those no chain of the wallet's will spend (`free`, what a
   * mix draws from). One pool read, used again for POOL_ROOM_MS, so reviews
   * in a row ask Koios once. Never throws but a trap (rooms): a pool it
   * can't read says nothing, and a return reads it again anyway. `pool`, by
   * its id, as every caller names it: a default of the 5 ₳ pool's was used by
   * tests alone (1.8.0's release review, adapool#6). `quiet`: that read
   * alone, asking nobody, none where nothing read lately says (a session
   * list's view, a site's connect window's card; 1.8.0's release review,
   * critic#1 and O3).
   */
  async room(network: NetworkName, pool: string, quiet = false): Promise<{ others: number; free: number } | undefined> {
    if (!quiet) return (await this.rooms(network))?.get(pool);
    const kept = this.roomsRead.get(network);
    return kept && this.deps.now() - kept.at < POOL_ROOM_MS ? kept.rooms.get(pool) : undefined;
  }

  /**
   * Every pool's room as a swap's review sees it (room), by pool: one read of every pool the wallet reads, as any
   * read is, used again for POOL_ROOM_MS. A review's every look at the pools is answered from it: its price, its
   * token's pools, its card's mark and its collateral's (collateralRoom). Never throws but a trap: a read that fails
   * says nothing. A trap is handed on (1.6.0's release review, L3): one outside withKeys, in the address of a data
   * layer's row or in the first check of a pool handed over, locks nothing on its way, and taken for a read that
   * failed, the funding after it was built on the broken instance (1.8.0's review of its fixes, r2-worker#1).
   */
  async rooms(network: NetworkName): Promise<Map<string, { others: number; free: number }> | undefined> {
    const kept = this.roomsRead.get(network);
    if (kept && this.deps.now() - kept.at < POOL_ROOM_MS) return kept.rooms;
    try {
      const splits = await this.splitAll(network);
      const rooms = new Map([...splits].map(([id, x]) => [id, { others: x.others.length, free: free(x.others, x.reserved).length }]));
      this.roomsRead.set(network, { at: this.deps.now(), rooms });
      return rooms;
    } catch (e) {
      if (isTrap(e)) throw e;
      return undefined;
    }
  }

  /**
   * How many of the wallet's boxes Mix my boxes again takes (a pool read), of
   * how many it has there: every one, as far as the pool has other boxes to
   * mix them with and one chain goes (MAX_CHAIN_MIXES). Paid from the private
   * balance, it leaves out the boxes a mix from the public account put in
   * (privacy review §2.10), and those someone else put in under the wallet's
   * key (chunk 51, e1a#1), unless `publicToo`: the user asked, knowing it
   * ties the two. It asks Koios first what made each box no record accounts
   * for, and refuses while Koios can't say (made, independent review M14).
   * `known`: the parameters its review read, for its funding too (1.6.0's
   * release review, 318-worker#3).
   */
  async againBoxes(
    network: NetworkName,
    publicToo = false,
    pool?: string,
    width?: LovejoinWidth,
    known?: unknown,
  ): Promise<{ boxes: number; owned: number; atThree?: number } & Partial<Way>> {
    // The review's switch where it was turned (the owner's test of 1.6.0), else Settings'.
    const { depth, width: setting } = await this.settings();
    const asked = width ?? setting;
    const into = await this.poolNamed(network, pool);
    // Mixing again makes new boxes there too: not in a pool that takes none (1.6.0's release review, MONEY-3). A copy
    // isn't such a pool for it: no deposit puts a box in, and a box not mixed yet there has no other private way out
    // (round two's review, R2-2).
    await this.takesNewBoxes(network, into, known, true);
    const split = await this.split(network, undefined, undefined, into);
    const { reserved } = split;
    if (!split.owned.length) throw new Error(t("lj.noneToMixAgain"));
    // What made each box no record accounts for says which the account put in: asked of now, whatever the pool
    // reads' count says, and none is paid for from the private balance while Koios hasn't said (independent review M14).
    if (!publicToo && (await this.made(network, split.owned)).untold.length) {
      throw new Error(
        t("lj.untoldSome"),
      );
    }
    // Nor those someone else, or another device, put in under the wallet's key (chunk 51, e1a#1), unless asked too.
    const schedule = await this.read(network);
    const theirs = publicToo ? [] : await this.someoneElses(network, schedule, split.owned);
    const owned = publicToo ? split.owned : this.privately(split.owned, schedule, theirs);
    if (!owned.length) {
      throw new Error(fromPublic(split.owned, schedule).length ? t("lj.privacy.fromAccount") : t("lj.privacy.someoneElse"));
    }
    this.floor(network, split.others.length);
    const others = free(split.others, reserved).length;
    const mine = free(owned, reserved).length;
    // Its collateral's mix goes into this pool too where Settings has the collateral go in and this is the 5 ₳ pool, as
    // funding's `tail` has it: the boxes leave that mix its two draws, as a return's do (roomLeavingTail), never at the
    // cost of the one box that fits. The count is the wallet's, as many of its boxes as fit, so this refuses nothing:
    // the box left waits for the next press, the ones not mixed yet going first (fanOut). Before, the boxes took the
    // room, and the 5 ₳ its review said was mixed came back with the rest, unmixed (1.8.0's release review, P1).
    const tailHere = mixesCollateral(await this.deps.preferences.get()) && adaPoolOf(await this.readSet(network, true))?.id === into.id;
    // As many as the pool has others for and one chain goes, at a width: four with as many as fit at four (againWay).
    const most = (w: LovejoinWidth) => Math.floor(MAX_CHAIN_MIXES / mixesPerBox(depth, w));
    const room = (w: LovejoinWidth) => {
      const draws = mixesPerBox(depth, w) * (w - 1);
      return tailHere ? roomLeavingTail(others, draws) : Math.floor(others / draws);
    };
    const count = (w: LovejoinWidth) => Math.min(mine, room(w), most(w));
    const way = againWay(asked, count, most, mine);
    const boxes = count(way.width);
    // None fits: say what the pool has.
    if (boxes < 1) await this.enough(others, 1, way.width);
    return {
      boxes,
      owned: owned.length,
      ...(way.width === 4 ? { width: 4 as const } : {}),
      ...(way.fellBack ? { fellBack: way.fellBack } : {}),
      ...atThreeOf(way, count),
    };
  }

  /**
   * `boxes` less those a mix from any public account put in, and `someoneElse`, those someone else, or another device,
   * put in under the wallet's key (someoneElses; chunk 51, e1a#1): what the private balance mixes again without tying
   * itself to one, or telling whoever put a box in that the mix is the name's.
   */
  private privately(boxes: OutRef[], s: Schedule, someoneElse: OutRef[] = []): OutRef[] {
    const theirs = new Set([...fromPublic(boxes, s), ...someoneElse].map(ref));
    return boxes.filter((b) => !theirs.has(ref(b)));
  }

  /**
   * Why a chain can't draw from a pool with only `others` real boxes that
   * aren't the wallet's (the network's `lovejoin.poolFloor`), or undefined when it can.
   */
  private floorShort(network: NetworkName, others: number): string | undefined {
    const floor = NETWORKS[network].lovejoin?.poolFloor ?? 0;
    if (others >= floor) return undefined;
    return t("lj.skip.warn.floorShort", { count: others, floor });
  }

  /**
   * Throws why, when the pool is below its floor (floorShort). `seedable`:
   * the public account could put boxes in instead, which needs no others, so
   * the refusal says so rather than only "try again later". The floor's
   * reason is a sentence of its own here, ended as each language ends one,
   * and the next is set after it as the language sets two.
   */
  private floor(network: NetworkName, others: number, seedable = false): void {
    if (!this.floorShort(network, others)) return;
    const floor = NETWORKS[network].lovejoin?.poolFloor ?? 0;
    const why = t("lj.floorShortSentence", { count: others, floor });
    throw new Error(joinSentences([why, seedable ? POOL_BOOTSTRAP() : t("lj.tryLater")]));
  }

  /** Whether `others` boxes in the pool mix `boxes` boxes at the set depth, `width` a mix, or why not. */
  private async enough(others: number, boxes: number, width: LovejoinWidth = 3): Promise<void> {
    const { depth } = await this.settings();
    const needed = boxes * mixesPerBox(depth, width) * (width - 1);
    if (others < needed) {
      // The depth with its own plural, as poolShort says it (sessions.ts): the count is the boxes'.
      throw new Error(t("lj.notEnough", { others, count: boxes, deep: t("sess.skip.warn.deep", { count: depth }), needed }));
    }
  }

  /**
   * What mixing `boxes` boxes at the set depth takes, before anything is built (`again`: the mixes alone), or
   * at `fixed`, the depth a swap was approved with (independent review L21). `pool`: a token pool's id, or the pool
   * as its caller read it already, which asks nobody (a swap's quote, 34e's review, 9).
   */
  async funding(
    network: NetworkName,
    boxes: number,
    again = false,
    fixed?: LovejoinDepth | 0,
    pool?: string | LovejoinPool,
    width?: LovejoinWidth,
  ): Promise<LovejoinFunding> {
    const set = await this.settings();
    const { delay } = set;
    const depth = fixed ?? set.depth;
    // Four boxes a mix where asked, or as Settings has it (chunk 34's D3); a Bootstrap makes no mixes, so has none.
    const wide = depth === 0 ? 3 : (width ?? set.width);
    // A token pool's boxes take its token too, which the funding names (`token`).
    const read =
      pool !== null && typeof pool === "object"
        ? pool.id === CLASSIC
          ? undefined
          : pool
        : pool && pool !== CLASSIC
          ? await this.poolNamed(network, pool)
          : undefined;
    const request = { network, boxes, depth, again, ...(wide !== 3 ? { width: wide } : {}), ...(read?.ref ? { poolRef: read.ref } : {}) };
    const found = JSON.parse(this.deps.wasm.lovejoinFunding(JSON.stringify(request))) as Omit<
      LovejoinFunding,
      "depth" | "delay" | "boxes" | "again"
    >;
    // What a mix from the private balance adds for its collateral's mix (sessions.ts tailReserve), and the shown 5 ₳
    // pool collateralPool would put it in, for the Mix form to count while that pool, in its own read, takes it (1.6.0's
    // release review, 320-screens#2). As discovery last kept the pools, asking nobody, as the form asks this. None for
    // a Bootstrap, whose deposit puts up no collateral, nor with Settings' switch off, nor with the account's collateral
    // for private spends (`mixesCollateral`, chunk 58).
    const tail = depth !== 0 && mixesCollateral(await this.deps.preferences.get()) ? adaPoolOf(await this.readSet(network, true)) : undefined;
    // A deposit with no mixes is named a seed, as 1.5.0 named it (its gate holds this function to that); a mix
    // session's makes it a Bootstrap, which replaces the seed (sessions.ts mixOutBuild, chunk 34's 34d).
    return {
      ...found,
      boxes,
      depth,
      delay,
      ...(again ? { again } : {}),
      ...(depth === 0 ? { seed: true } : {}),
      ...(read ? { pool: read.id } : {}),
      ...(wide === 4 ? { width: 4 } : {}),
      ...(tail ? { collateralReserve: this.deps.wasm.lovejoinCollateralReserve(), collateralPool: tail.id } : {}),
    };
  }

  /**
   * Session `index`'s whole chain through Lovejoin, or nothing when Lovejoin
   * isn't here or its spare ADA doesn't pay for a box (the return is plain).
   * The return at its end merges into `merge`, the funding's change. `boxes`:
   * at most this many (a mix session's), else all the spare ADA pays for.
   * `again`: the wallet's boxes in the pool mixed again, with no deposit.
   * `own`: the session's own transactions, whose UTxOs the return takes
   * first. `publicToo`: mixing again takes the boxes a mix from the public
   * account put in too (againBoxes). `fixed`: the depth a swap was approved
   * with, rather than Settings' now (independent review L21). `way`: the
   * width it was approved or funded at, and, for a return, its tokens' pools
   * (chunk 34's 34e, acrossOf). Throws LovejoinSkipped when the network
   * measures its first mix differently.
   */
  async chain(
    network: NetworkName,
    index: number,
    rows: KoiosUtxo[],
    collateral: KoiosUtxo | undefined,
    params: unknown,
    merge: KoiosUtxo[] = [],
    boxes?: number,
    again = false,
    own: string[] = [],
    publicToo = false,
    fixed?: LovejoinDepth | 0,
    pool?: string,
    way: ChainWay = {},
  ): Promise<LovejoinChain | undefined> {
    // Its mixes put the collateral up: only a Bootstrap's deposit alone (depth 0) goes without (the owner, 2026-10-23).
    if (!this.available(network) || (!collateral && (fixed !== 0 || again))) return undefined;
    // The pool its mix session was funded for (chunk 34's 34d), the classic pool's by its name (sessions.ts); a return's
    // ADA goes into the 5 ₳ pool (adaPool, the owner's call 4 of 2026-11-05), and comes back directly while none is shown.
    const into = pool === undefined && !again ? await this.adaPool(network, true) : await this.poolNamed(network, pool);
    if (!into) {
      // None shown: a return's tokens still go into their own pools, with no ADA leg (acrossOf), as they do under that
      // pool's floor, and its ADA and its collateral come back with the return. It all comes back directly only where no
      // token goes either (1.8.0's release review, O5; the owner, 2026-11-06: "when it exists it uses it").
      if (way.returns && !again && pool === undefined) {
        const set = await this.settings();
        const call: AcrossCall = {
          owner: chainOwner(index),
          index,
          rows,
          collateral,
          params,
          merge,
          depth: fixed ?? set.depth,
          again,
          own,
          publicToo,
          asked: way.width ?? set.width,
        };
        const across = await this.acrossOf(network, call, way.returns);
        if (across?.chain) return across.chain;
      }
      throw new LovejoinSkipped(t("sess.skip.warn.noAdaPool"));
    }
    // Checked at its review, that pool may take no new box by the time the funding lands and this builds (an earlier
    // pool of its values found since makes it a copy; an epoch it can't pay its way back under; a 1.7 session's pool,
    // retired since): the session comes back directly, saying why, never into it (34g's last review, CROSS-1; chunk
    // 44). Mixing again puts no new box in, but mixes none in a retired pool; a return's tokens' pools are checked in
    // acrossOf.
    if (!again || isRetired(into)) {
      try {
        await this.takesNewBoxes(network, into, params, again);
      } catch (e) {
        if (isTrap(e)) throw e;
        throw new LovejoinSkipped(e instanceof Error ? e.message : String(e));
      }
    }
    const set = await this.settings();
    const asked = way.width ?? set.width;
    const depth = fixed ?? set.depth;
    const owner = chainOwner(index);
    const c: ChainCall = {
      owner,
      index,
      rows,
      collateral,
      params,
      merge,
      depth,
      again,
      own,
      publicToo,
      pool: into,
      asked,
      ...(way.collateralPool ? { collateralPool: way.collateralPool } : {}),
      ...(way.collateralReserve ? { collateralReserve: true } : {}),
      // A return's boxes fill the room left; the tile's Mix's were paid for (`boxes`). Mix my boxes again's are the
      // wallet's own, as many as fit, so its chain leaves the draws too, as its review counted them, and as the pool is
      // when it's built: one fewer waits in the pool (againBoxes; 1.8.0's release review, P1).
      ...(way.collateralPool && (boxes === undefined || again) ? { holdTail: true as const } : {}),
    };
    // A return's tokens go through their own pools beside its ADA's, one chain (chunk 34's §7).
    let tokens: LovejoinTokenWay[] | undefined;
    let values: Record<string, LovejoinBoxValue> | undefined;
    // The pools as acrossOf read them, when no token went in: the 5 ₳ pool's chain is built from that read.
    let read: Split | undefined;
    if (way.returns && !again && pool === undefined) {
      const across = await this.acrossOf(network, c, way.returns);
      if (across?.chain) return across.chain;
      tokens = across?.tokens;
      values = across?.values;
      read = across?.ada;
    }
    // What the spare ADA pays for at a width, a mix session's no more than it was funded for. A swap's approved before
    // 1.8.0 no more than the classic pool's 10 ₳ boxes it was priced in (`way.classic`), counted as 1.7.2's return
    // counted them: the same ADA pays for about twice as many 5 ₳ boxes, with twice the mixes and their fees, which its
    // approval never showed, so the rest comes back at once (1.8.0's release review, critic#4). Its ADA is counted here
    // alone: such an approval named no v2 token pool, so no token of its goes into one beside it (acrossOf).
    const paid = new Map<LovejoinWidth, number>();
    const countAt = async (w: LovejoinWidth) => {
      if (!paid.has(w)) {
        const plan = await this.plan(network, index, rows, collateral, again, fixed, into, own, w, !!way.collateralReserve);
        const priced = way.classic
          ? await this.plan(network, index, rows, collateral, again, fixed, this.classic(network), own, w, !!way.collateralReserve)
          : plan;
        paid.set(w, Math.min(plan.boxes, boxes ?? plan.boxes, priced.boxes));
      }
      return paid.get(w)!;
    };
    // Four a mix may pay for none where three pays for some: then it goes three (fanOut), never back directly.
    if ((await countAt(asked)) < 1 && (asked === 3 || (await countAt(3)) < 1)) return undefined;
    const chain = await this.unstale(async (avoid) => {
      // Never what another chain of the wallet's will spend (this session's own
      // built before is being built again), nor a box the network didn't know.
      const split = read && !avoid.size ? read : await this.split(network, owner, avoid, into);
      read = undefined;
      return this.fanOut(network, split, c, countAt, avoid);
    });
    // What a box holds there too, for the review to name its boxes (the 5 ₳ pool's, chunk 44).
    const named = { ...valuesOf([into]), ...values };
    return { ...chain, ...(tokens?.length ? { ways: tokens } : {}), ...(Object.keys(named).length ? { values: named } : {}) };
  }

  /**
   * Session `owner`'s chain in one pool, built from `split` and checked by the network (chain): four boxes a mix
   * where asked and four takes as many boxes as three would (chunk 34's D3), three otherwise, and three again when
   * four didn't build or the network's check refused it. `countAt`: what the spare ADA pays for at a width.
   */
  private async fanOut(
    network: NetworkName,
    split: Split,
    c: ChainCall,
    countAt: (w: LovejoinWidth) => Promise<number>,
    avoid: Set<string>,
  ): Promise<LovejoinChain> {
    const { owner, index, rows, collateral, params, merge, depth, again, own, publicToo, pool, asked } = c;
    // A seed (depth 0) makes no mixes, so it draws nothing from the pool and
    // the floor doesn't apply: this is where a chain is really built, and
    // gating it here is what made a seed fund a session and return it unspent.
    const short = depth === 0 ? undefined : this.floorShort(network, split.others.length);
    if (short) throw new LovejoinSkipped(short);
    // Mixing again from the private balance never takes a box a mix from the public account put in, unless asked
    // (againBoxes), nor one whose making no record accounts for and Koios hasn't said: each it may take is asked of
    // now, whatever the pool reads' count says, and one Koios can't say of is left out: it may be the account's (M14).
    const untold = again && !publicToo ? (await this.made(network, free(split.owned, split.reserved))).untold : [];
    const schedule = await this.read(network);
    // Nor one someone else, or another device, put in under the wallet's key: mixed from here, it tells them this
    // mix, its funding and its change are the name's (chunk 51, e1a#1). Asked to take them too (`publicToo`), never
    // first (below).
    const theirs = again ? await this.someoneElses(network, schedule, split.owned) : [];
    const left = new Set(again && !publicToo ? [...fromPublic(split.owned, schedule), ...untold, ...theirs].map(ref) : []);
    const owned = free(split.owned, split.reserved).filter((b) => !left.has(ref(b)));
    const others = free(split.others, split.reserved);
    if (again && !owned.length) {
      throw new LovejoinSkipped(
        untold.length
          ? t("lj.skip.warn.untoldAll")
          : t("lj.skip.warn.noneLeft"),
      );
    }
    // How many boxes go at a width: what the spare ADA pays for, the pool has other boxes for (each mix takes
    // `width − 1`, never one twice, and never one of ours), one chain is long (MAX_CHAIN_MIXES), and one deposit
    // makes (MAX_TOKEN_DEPOSIT_BOXES, 64, in any pool on v2's scripts, an ADA pool's too; MAX_DEPOSIT_BOXES, 96, was
    // the classic pool's, retired), whatever the spare ADA pays for: what's left comes back with the return.
    const fit = async (w: LovejoinWidth) => {
      const perBox = mixesPerBox(depth, w);
      const deposits = pool.id === CLASSIC ? chainBoxes(depth, w) : Math.min(chainBoxes(depth, w), MAX_TOKEN_DEPOSIT_BOXES);
      const most = again ? Math.floor(MAX_CHAIN_MIXES / perBox) : deposits;
      const pays = again ? Math.min(await countAt(w), owned.length) : await countAt(w);
      const room = perBox ? roomIn(c, pool, others.length, perBox * (w - 1)) : Infinity;
      return { pays, count: Math.min(pays, room, most), room, perBox };
    };
    const three = await fit(3);
    let way: Way = { width: 3 };
    if (asked === 4 && depth > 0) {
      // Four goes when it takes all it pays for, or as many as three would: never fewer boxes for the width (wayOver).
      const four = await fit(4);
      way = wayOver([{ pays: four.pays, fits: four.count, room: four.room }], [{ fits: three.count }]);
    }
    // Mixing again takes the wallet's boxes in the pool's order: the ones not mixed yet go first, those a restore
    // found a deposit made too (independent review M14), but never someone else's (chunk 51, e1a#1).
    const elsewhere = new Set(theirs.map(ref));
    const unmixed = new Set(notMixedYet(schedule, owned).filter((b) => !elsewhere.has(ref(b))).map(ref));
    const first = (u: KoiosUtxo) => (unmixed.has(outpoint(u)) ? 0 : 1);
    const attempt = async (w: LovejoinWidth): Promise<LovejoinChain> => {
      const { count, perBox } = await fit(w);
      if (others.length < perBox * (w - 1)) {
        throw new LovejoinSkipped(t("lj.skip.warn.needsMore", { others: others.length, needed: perBox * (w - 1) }));
      }
      const request = {
        network,
        params,
        index,
        utxos: rows,
        ...outRefOf(collateral),
        pool: this.real(split)
          .filter((u) => !left.has(outpoint(u)))
          .sort((a, b) => first(a) - first(b)),
        depth,
        boxes: count,
        merge,
        again,
        own,
        ...(w !== 3 ? { width: w } : {}),
        ...(pool.ref ? { poolRef: pool.ref } : {}),
        ...collateralAsked(c, this.tailRows(c, avoid, c.collateralPool?.pool.id === pool.id ? split : undefined)),
        // Its first mix in each pool takes what sits in that pool's reward account (chunk 43). A Bootstrap's (depth 0) is
        // its deposit alone, which runs no script, and reads none, as from the public account (1.8.1's release review,
        // worker#5).
        ...(depth > 0 ? rewardsField(await this.rewardsOf(network, c, [pool, c.collateralPool?.pool])) : {}),
      };
      const built = await this.deps.wallet.withKeys(
        (keys) =>
          JSON.parse(this.deps.wasm.buildLovejoinChain(keys.oneTime, keys.seedelf, JSON.stringify(request))) as LovejoinChain,
      );
      if (built.skipped) throw new LovejoinSkipped(built.skipped);
      // Its leaves named by the pool they're in, as every record has them.
      const chain: LovejoinChain = {
        ...built,
        leaves: built.leaves.map(inThe(pool.id)),
        ...(pool.id !== CLASSIC ? { pool: pool.id } : {}),
        ...(w === 4 ? { width: 4 as const } : {}),
        ...balancesOf(c.rewards, built.txs),
      };
      // Kept for Send (or sent at once) as soon as it's built, before the network's check: no other chain draws its
      // boxes meanwhile, and one that took any since this pool read has it built again (independent review L27).
      const mine = await this.reserve(network, owner, chain.txs, this.deps.now() + BUILT_TTL_MS);
      await this.crossCheck(network, chain).catch(async (e: unknown) => {
        await this.unreserve(network, owner, mine).catch(() => undefined);
        throw e;
      });
      return chain;
    };
    if (way.width === 4) {
      try {
        return await attempt(4);
      } catch (e) {
        // Four didn't build, or the network's check of its first mix refused it: three, said so (D3's fallback).
        if (!narrower(e) || three.count < 1) throw e;
        return { ...(await attempt(3)), fellBack: FOUR_REFUSED() };
      }
    }
    const chain = await attempt(3);
    return way.fellBack ? { ...chain, fellBack: way.fellBack } : chain;
  }

  /**
   * A return's chain across pools (chunk 34's §6 and §7): each token the session's own UTxOs (or its swap's fill,
   * `returns.fills`) hold a box's worth of goes into a pool of it, the token pools' boxes paid for first, and its
   * ADA into the 5 ₳ pool (`c.pool`, adaPool) with what they leave, one deposit and one chain; with none shown, the
   * tokens alone, and the ADA back with the return (1.8.0's release review, O5). A token's pool is the
   * one approved or reviewed for it (`returns.tokens`, by the token's unit, a null back directly); otherwise its most
   * used pool that can take a box now (the most boxes not the wallet's, the earliest shown first), under its floor
   * never, nor one whose boxes couldn't come back, nor a retired one (chunk 44). None that can: the token comes back
   * directly, and says why.
   *
   * Undefined when the session holds a box's worth of no token pool's token: the return goes into the 5 ₳ pool alone,
   * as before. `chain` none, with `tokens`: no token goes into a pool this time, and the 5 ₳ pool's chain is the
   * return's (`ada`, its read), told what became of each. So it is when a token's pool can't take its boxes after all
   * (its first mix refused, the deposit too large): the ADA still goes in, as it did before token pools (34e's review,
   * 1).
   */
  private async acrossOf(
    network: NetworkName,
    c: AcrossCall,
    returns: NonNullable<ChainWay["returns"]>,
  ): Promise<{ chain?: LovejoinChain; tokens: LovejoinTokenWay[]; ada?: Split; values?: Record<string, LovejoinBoxValue> } | undefined> {
    // The pools as discovery last kept them, with no request: a return whose spare pays for no box asks for no list,
    // as before token pools (34e's review, 9). Its pool read below lists them as any read does. A retired pool takes
    // no token's boxes (chunk 44).
    const tokenPools = (await this.readSet(network, true)).filter((p) => p.token && p.ref && !isRetired(p));
    if (!tokenPools.length) return undefined;
    const unitOf = (p: LovejoinPool) => p.token!.policyId + p.token!.assetName;
    // At most as many boxes of a token as its approval showed (34e's review, 10); the ADA pool's, as many as pay.
    const capOf = (p: LovejoinPool) => (p.token ? returns.most?.[unitOf(p)] : undefined);
    // What the deposit may spend of each token: the session's own UTxOs', and its swap's fill's (WebAssembly holds to it).
    const mayGo = new Set([...c.own, ...(returns.fills ?? [])]);
    // The pool named for a token: a pool's id, null for back directly (never read as unnamed), or none named. An
    // approved swap's review named every token it takes into a pool, so any other comes back directly.
    const namedFor = (unit: string): string | null | undefined =>
      returns.tokens && unit in returns.tokens ? (returns.tokens[unit] as string | null) : returns.only ? null : undefined;
    const held = new Map<string, bigint>();
    for (const u of c.rows) {
      // Only what the deposit takes, as WebAssembly counts it (holdings_of): a UTxO its evaluator can't take comes back
      // with the return, so its tokens are no pool's this time, never a way that takes no box, said as too little ADA
      // (1.6.0's release review, rr-1's note on 319-rust#0).
      if (!mayGo.has(u.tx_hash) || !evaluable(u)) continue;
      for (const a of u.asset_list ?? []) held.set(a.policy_id + a.asset_name, (held.get(a.policy_id + a.asset_name) ?? 0n) + BigInt(a.quantity));
    }
    const byToken = new Map<string, LovejoinPool[]>();
    for (const p of tokenPools) {
      if ((held.get(unitOf(p)) ?? 0n) < BigInt(p.token!.quantity)) continue;
      byToken.set(unitOf(p), [...(byToken.get(unitOf(p)) ?? []), p]);
    }
    if (!byToken.size) return undefined;
    // The return's ADA pool, as chain() named it: none where none is shown, and its tokens go alone (O5).
    const ada = c.pool;
    const { depth, asked, owner } = c;
    // Before any pool read: whether the spare ADA pays for a box at all, each token in the pool named for it, or the
    // first shown. A return that pays for none reads no pool, as before.
    // A token's pool not named: its cheapest box, as the most used may be any of them (its fixes' review, 7).
    const guess = [...byToken].flatMap(([unit, pools]) => {
      const named = namedFor(unit);
      if (named === null) return [];
      return [pools.find((p) => p.id === named) ?? pools.reduce((a, b) => (b.lovelace < a.lovelace ? b : a))];
    });
    // A guess Lovejoin can't make is no reason to bring the ADA back unmixed: the ADA pool alone, as before.
    const guessed = await this.planAcross(
      network,
      c,
      [...guess, ...(ada ? [ada] : [])].map((pool) => ({ pool, ...(capOf(pool) !== undefined ? { most: capOf(pool) } : {}) })),
      3,
      returns.fills,
    ).catch((e: unknown) => {
      if (!narrower(e)) throw e;
      return undefined;
    });
    if (!guessed || guessed.every((n) => n < 1)) return undefined;
    // What its tokens' pools' boxes can't do today, under the parameters it read: each is picked as any pool, and said
    // beside it, on its token's way and in Change's list (the owner's call 34; chunk 51, gap-g5#1).
    const said = await this.said(network, [...byToken.values()].flat(), c.params);
    // What a box holds in each pool a token could go into, for the review's names and Change (34f), and the ADA's.
    const values = valuesOf([...[...byToken.values()].flat(), ...(ada ? [ada] : [])], said);
    return this.unstale(async (avoid) => {
      const splits = await this.splitAll(network, owner, avoid);
      const tokens: LovejoinTokenWay[] = [];
      const legs: Array<{ pool: LovejoinPool; split: Split }> = [];
      const othersIn = (p: LovejoinPool) => splits.get(p.id)?.others.length ?? 0;
      for (const [unit, pools] of [...byToken].sort(([a], [b]) => a.localeCompare(b))) {
        // Its pools that take a box now, the most used first; the earliest shown first among equals (the read set's order).
        const works: LovejoinPool[] = [];
        for (const p of pools) {
          const x = splits.get(p.id);
          if (!x || this.floorShort(network, x.others.length)) continue;
          if (free(x.others, x.reserved).length < mixesPerBox(depth) * 2) continue;
          if (this.usableNow(network, p, c.params)) continue;
          works.push(p);
        }
        works.sort((a, b) => othersIn(b) - othersIn(a));
        const named = namedFor(unit);
        const chosen = named === null ? undefined : named === undefined ? works[0] : works.find((p) => p.id === named);
        const skipped =
          chosen || named === null ? undefined : named === undefined ? t("lj.tokens.skip.warn.noPool") : t("lj.tokens.skip.warn.poolCant");
        tokens.push({
          policyId: pools[0]!.token!.policyId,
          assetName: pools[0]!.token!.assetName,
          ...(chosen ? { pool: chosen.id, quantity: chosen.token!.quantity } : {}),
          boxes: 0,
          ...(named === null ? { direct: true as const } : {}),
          pools: works.map((p) => p.id),
          ...(skipped ? { skipped } : {}),
          // Its boxes there can't pay their own way back today, or can't then pay out part of themselves on their own:
          // picked as any pool, and said on the review (call 34; chunk 51, gap-g5#1).
          ...(chosen ? said.get(chosen.id) : {}),
        });
        if (chosen) legs.push({ pool: chosen, split: splits.get(chosen.id)! });
      }
      // No token goes into a pool: the ADA pool's chain is the return's, from this same read.
      if (!legs.length) return { tokens, ...(ada ? { ada: splits.get(ada.id)! } : {}), values };
      const adaSplit = ada ? splits.get(ada.id)! : undefined;
      if (ada && adaSplit) legs.push({ pool: ada, split: adaSplit });
      // The ADA's pool under its floor takes no box this time, as none shown takes none: the tokens go, and the ADA left
      // comes back with the return. Why, where no token's box goes either.
      const adaFloor = adaSplit && depth > 0 ? this.floorShort(network, adaSplit.others.length) : undefined;
      const adaShort = !!adaFloor;
      const counts = async (w: LovejoinWidth) => {
        const perBox = mixesPerBox(depth, w);
        const room = (l: (typeof legs)[number]) =>
          l.pool === ada && adaShort ? 0 : roomIn(c, l.pool, free(l.split.others, l.split.reserved).length, perBox * (w - 1));
        const paid = (l: (typeof legs)[number]) => (l.pool === ada && adaShort ? 0 : capOf(l.pool));
        const pays = await this.planAcross(
          network,
          c,
          legs.map((l) => ({ pool: l.pool, ...(paid(l) !== undefined ? { most: paid(l) } : {}) })),
          w,
          returns.fills,
        );
        const fits = await this.planAcross(
          network,
          c,
          legs.map((l) => ({ pool: l.pool, most: Math.min(room(l), capOf(l.pool) ?? Infinity) })),
          w,
          returns.fills,
        );
        // One deposit holds MAX_TOKEN_DEPOSIT_BOXES of them, and one chain MAX_CHAIN_MIXES' worth: what's past either
        // comes back with the return, the ADA's first, then the last token's.
        let over = fits.reduce((a, b) => a + b, 0) - Math.min(MAX_TOKEN_DEPOSIT_BOXES, Math.floor(MAX_CHAIN_MIXES / perBox));
        for (let i = fits.length - 1; i >= 0 && over > 0; i--) {
          const cut = Math.min(fits[i]!, over);
          fits[i]! -= cut;
          over -= cut;
        }
        return { pays, fits, room: legs.map(room) };
      };
      let three: Awaited<ReturnType<typeof counts>> | undefined;
      const attempt = async (w: LovejoinWidth): Promise<LovejoinChain> => {
        // Each token's way as this try makes it: one before that failed told of its own boxes.
        for (const tokenWay of tokens) {
          if (!tokenWay.pool) continue;
          tokenWay.boxes = 0;
          delete tokenWay.skipped;
        }
        const { fits } = w === 3 ? (three ??= await counts(3)) : await counts(w);
        // None goes after all: the ADA's pool under its floor, or none shown, and the tokens' boxes not paid for.
        if (fits.every((n) => n < 1)) {
          throw new LovejoinSkipped(adaFloor ?? (ada ? t("sess.skip.warn.noBox") : t("sess.skip.warn.noAdaPool")));
        }
        const request = {
          network,
          params: c.params,
          index: c.index,
          utxos: c.rows,
          ...outRefOf(c.collateral),
          pool: [],
          depth,
          merge: c.merge,
          again: false,
          own: c.own,
          legs: legs.map((l, i) => ({ ...(l.pool.ref ? { poolRef: l.pool.ref } : {}), pool: this.real(l.split), most: fits[i] })),
          fills: returns.fills ?? [],
          ...(w !== 3 ? { width: w } : {}),
          ...collateralAsked(c, this.tailRows(c, avoid, c.collateralPool ? splits.get(c.collateralPool.pool.id) : undefined)),
          ...rewardsField(await this.rewardsOf(network, c, [...legs.map((l) => l.pool), c.collateralPool?.pool])),
        };
        const built = await this.deps.wallet.withKeys(
          (keys) =>
            JSON.parse(this.deps.wasm.buildLovejoinChain(keys.oneTime, keys.seedelf, JSON.stringify(request))) as LovejoinChain & {
              legs?: number[];
            },
        );
        if (built.skipped) throw new LovejoinSkipped(built.skipped);
        // Each leg's leaves, in its order, named by its pool; each leg's first mix, which the network checks.
        const made = built.legs ?? [];
        const leaves: OutRef[] = [];
        const firsts: number[] = [];
        let k = 0;
        let at = 1;
        const parts: NonNullable<LovejoinChain["parts"]> = [];
        made.forEach((n, i) => {
          const id = legs[i]!.pool.id;
          for (const leaf of built.leaves.slice(k, k + n)) leaves.push(inThe(id)(leaf));
          k += n;
          if (n > 0) {
            parts.push({ ...(id !== CLASSIC ? { pool: id } : {}), boxes: n });
            if (depth > 0) firsts.push(at);
            at += n * mixesPerBox(depth, w);
          }
        });
        for (const way of tokens) {
          const i = legs.findIndex((l) => l.pool.id === way.pool);
          if (i < 0) continue;
          way.boxes = made[i] ?? 0;
          // Its pool takes it, but the ADA left pays for no box of it this time, or one chain holds no more.
          if (way.boxes < 1) way.skipped = t("sess.skip.warn.noBox");
          else delete way.skipped;
        }
        const chain: LovejoinChain = {
          ...built,
          leaves,
          parts,
          ways: tokens,
          values,
          ...(w === 4 ? { width: 4 as const } : {}),
          ...balancesOf(c.rewards, built.txs),
        };
        const mine = await this.reserve(network, owner, chain.txs, this.deps.now() + BUILT_TTL_MS);
        await this.crossCheck(network, chain, firsts).catch(async (e: unknown) => {
          await this.unreserve(network, owner, mine).catch(() => undefined);
          throw e;
        });
        return chain;
      };
      const across = async (): Promise<LovejoinChain> => {
        three = await counts(3);
        let way: Way = { width: 3 };
        if (asked === 4 && depth > 0) {
          const four = await counts(4);
          way = wayOver(
            four.pays.map((pays, i) => ({ pays, fits: four.fits[i]!, room: four.room[i]! })),
            three.fits.map((fits) => ({ fits })),
          );
        }
        if (way.width === 4) {
          try {
            return await attempt(4);
          } catch (e) {
            if (!narrower(e) || three.fits.every((n) => n < 1)) throw e;
            return { ...(await attempt(3)), fellBack: FOUR_REFUSED() };
          }
        }
        const chain = await attempt(3);
        return way.fellBack ? { ...chain, fellBack: way.fellBack } : chain;
      };
      try {
        return { chain: await across(), tokens };
      } catch (e) {
        // A token's pool that can't take its boxes after all (the network refuses its first mix, the deposit is too
        // large, its leg is short) never sends the ADA back unmixed: the ADA pool's chain is the return's, from this
        // same read, and each token that was to go in comes back directly, saying why (34e's review, 1). What another
        // try may mend is thrown as it is.
        if (!narrower(e)) throw e;
        // Each that was to take boxes says so; one whose pool would have taken none this time keeps saying why.
        for (const tokenWay of tokens) {
          if (!tokenWay.pool) continue;
          tokenWay.boxes = 0;
          tokenWay.skipped ??= t("lj.tokens.skip.warn.failed");
        }
        return { tokens, ...(adaSplit ? { ada: adaSplit } : {}), values };
      }
    });
  }

  /**
   * The rows of chain call `c`'s collateral's pool a try of its build draws that mix's two boxes from (collateralAsked):
   * this try's own read of that pool, `read`, where it has one (the chain mixes there too); else the rows collateralPool
   * read, less what the tries before found taken (`avoid`). The rows read once, before the chain, were handed to every
   * try: a box another chain reserved since was drawn again each time, until the build gave up, since the return's ADA,
   * the collateral and the mixes from either side share the 5 ₳ pool (chunk 44).
   */
  private tailRows(c: AcrossCall, avoid: Set<string>, read?: Split): KoiosUtxo[] | undefined {
    if (!c.collateralPool) return undefined;
    return read ? this.real(read) : c.collateralPool.rows.filter((u) => !avoid.has(outpoint(u)));
  }

  /** Each leg's boxes for a return across pools (WebAssembly's plan across pools), in `legs`' order, `width` a mix. */
  private async planAcross(
    network: NetworkName,
    c: AcrossCall,
    legs: Array<{ pool: LovejoinPool; most?: number }>,
    width: LovejoinWidth,
    fills: string[] = [],
  ): Promise<number[]> {
    const request = {
      network,
      index: c.index,
      utxos: c.rows,
      ...outRefOf(c.collateral),
      depth: c.depth,
      again: false,
      own: c.own,
      legs: legs.map((l) => ({ ...(l.pool.ref ? { poolRef: l.pool.ref } : {}), ...(l.most !== undefined ? { most: l.most } : {}) })),
      fills,
      params: c.params,
      ...(width !== 3 ? { width } : {}),
      // Counted on what's left after its collateral's mix, as the chain across pools counts them.
      ...(c.collateralReserve ? { collateralReserve: true } : {}),
    };
    const plan = await this.deps.wallet.withKeys(
      (keys) => JSON.parse(this.deps.wasm.planLovejoin(keys.oneTime, JSON.stringify(request))) as LovejoinPlan & { legs?: number[] },
    );
    return plan.legs ?? legs.map(() => 0);
  }

  /**
   * Why token pool `pool` takes no new box under `params` (WebAssembly's usable), or undefined when it does: only a
   * box below the network's minimum, which no mix can make (nor a private Bootstrap, which would spend its funding
   * first). Measured once an epoch. The classic pool's always does. A standard pool's credential is registered by its
   * launch (34c). A box that couldn't pay its own way back today, or a check that couldn't be made, refuses nothing
   * (the owner's call 34, 2026-10-19: what the ledger takes goes; the page warns, and Bring one back is the way out),
   * and every flow picks such a pool as any other (the owner, the same day). A copy takes none, before anything:
   * every way a new box goes in asks here, a return's and a swap's choice of pool too (MERGED-1). `again`: mixing the
   * boxes already there again, which puts no new box in a pool, so a copy is no reason to refuse it; a box's minimum
   * is, as in any pool (round two's review, R2-2). A retired pool takes neither, before anything (chunk 44, the
   * owner's call 2): the classic pool, and every pool on 8131b1d's scripts.
   */
  private usableNow(network: NetworkName, pool: LovejoinPool, params: unknown, again = false): LovejoinUnusable["why"] | undefined {
    if (isRetired(pool)) return "retired";
    if (pool.copy && !again) return "superseded";
    if (!pool.ref) return undefined;
    const key = `${network}:${pool.id}`;
    const epoch = String((params as { epoch_no?: unknown } | undefined)?.epoch_no ?? "");
    const kept = this.usables.get(key);
    if (kept?.epoch === epoch) return kept.why;
    let why: LovejoinUnusable["why"] | undefined;
    try {
      const request = { network, params, poolRef: pool.ref, registered: true, alone: true };
      const usable = JSON.parse(this.deps.wasm.lovejoinUsable(JSON.stringify(request))) as Measured & { usable: boolean };
      if (!usable.usable && usable.why === "belowMinimum") why = usable.why;
      // Past the minimum, it built and measured the same withdraw cantComeBack would: its answer is kept for that
      // too, so a pool read measures each pool once an epoch, not twice (session 5's review, L4). So is whether a box
      // back then pays out part of itself on its own (cantPayPart; chunk 51, gap-g5#1).
      const back = usable.why === "cantComeBack" && usable.has && usable.needs ? { has: usable.has, needs: usable.needs } : undefined;
      if ((usable.usable || back) && this.comeBack.get(key)?.epoch !== epoch) {
        this.comeBack.set(key, { epoch, ...(back ? { why: back } : { alone: aloneOf(usable) }) });
      }
    } catch (e) {
      // A check that couldn't be made: the build says what's wrong, if anything is.
      if (isTrap(e)) throw e;
    }
    this.usables.set(key, { epoch, ...(why ? { why } : {}) });
    return why;
  }

  /**
   * Refuses a new box in pool `pool` when it takes none under this epoch's parameters (usableNow), in words that say
   * why: the tile's mix, a Bootstrap and mixing again, from either side, each ask before anything is built (1.6.0's
   * release review, MONEY-3). Only a box below the network's minimum, or a copy, since the owner's call 34: a pool whose
   * boxes can't pay their own way back today takes new ones, with the page's warning first, and they wait there for
   * the fees, or come back by Bring one back. `params`: the caller's, or one read now, the same request any build makes.
   * A retired pool takes none, asking nothing (chunk 44). `again`: mixing again, whose mixes make boxes from the
   * wallet's own there, with no deposit (usableNow).
   */
  private async takesNewBoxes(network: NetworkName, pool: LovejoinPool, params?: unknown, again = false): Promise<void> {
    // A retired pool, and a copy, are refused with no parameters read: nothing about the epoch changes either (MERGED-1).
    const why = isRetired(pool)
      ? "retired"
      : !pool.ref
        ? undefined
        : pool.copy && !again
          ? "superseded"
          : this.usableNow(network, pool, params ?? (await this.deps.koios(network).epochParams()), again);
    if (why) throw new Error(unusableReason(why));
  }

  /**
   * The pool a return's spare ADA goes into, and its session's collateral (adaPoolOf, the owner's call 4 of
   * 2026-11-05: the earliest v2 5 ₳ ADA pool), as discovery last kept the pools, asking nobody. None until one is
   * shown: a return comes back directly. `ask`: with none kept, discovery is asked once (the data layer's list, on
   * mainnet), as a pool read asks it: before chunk 44 a return's pool, the classic pool, needed no discovery, so a
   * wallet that never opened Lovejoin's page knew of no 5 ₳ pool, and brought every return back unmixed. With none
   * listed either, it looks (lookSoon): Koios's holder, as Lovejoin's page reads it, where the data layer doesn't
   * answer (preprod, Koios-only, the data layer down), at most every REFRESH_MS a network while the worker runs (its
   * throttle is in memory). So a 5 ₳ pool launched after a device's head start is found and used without the page (the
   * owner, 2026-11-06; 1.8.0's release review, O1). Not any pool: with one kept, an ask asks nobody, so on those paths
   * a token pool launched later is found as Lovejoin's page opens, at a pool's start, or at Settings' Bring every box
   * back (1.8.0's review of its fixes, r2-critic#1 and #2). A look that fails finds none, as discovery failing elsewhere
   * is no pool gone: the return comes back directly, saying what the wallet knew. A trap is handed on.
   */
  async adaPool(network: NetworkName, ask = false): Promise<LovejoinPool | undefined> {
    if (!this.available(network)) return undefined;
    const kept = adaPoolOf(await this.readSet(network, true));
    if (kept || !ask) return kept;
    const listed = adaPoolOf(await this.readSet(network));
    if (listed || !this.deps.lookSoon) return listed;
    await this.deps.lookSoon(network).catch(unlessTrap(undefined));
    return adaPoolOf(await this.readSet(network, true));
  }

  /**
   * Whether a pool, by its id, is retired as discovery last kept the pools, asking nobody (chunk 44): the classic pool,
   * and every pool the read set has that isn't on v2's scripts. Undecided (`undefined`) for one the set lacks. Every
   * pool a record names was in it once, and the set only grows (STATE-2), so one missing says the read fell back:
   * discovery's kept record couldn't be read, which a worker started since answers with no pool at all. Taken for
   * 1.7's, such a read retired every v2 pool, its Bootstraps let go for good (1.8.0's release review, R3).
   */
  private async retiredIds(network: NetworkName): Promise<(id: string) => boolean | undefined> {
    const set = await this.readSet(network, true).catch(unlessTrap([] as LovejoinPool[]));
    const read = new Map(set.map((p) => [p.id, p]));
    return (id) => {
      const pool = id === CLASSIC ? { id } : read.get(id);
      return pool ? isRetired(pool) : undefined;
    };
  }

  /**
   * Retires the classic pool and every pool on 8131b1d's scripts (chunk 44, the owner's call 3 of 2026-11-05: "right
   * away"), at the first run that finds the wallet with something there, which on a wallet that used them is 1.8.0's
   * first unlock: each Bootstrap holding boxes in one lets them go, a session's collateral's mix left to build again in
   * one is over, and Bring every box back runs over them from this run on. Back-to-back withdraws are easier to match
   * than the 1–6 h draw; the owner chose speed. Once a network: what a retired pool holds after it (a 1.7 device's
   * mix) comes back as any pool's does, or by Bring one back. Nothing is written for a wallet with nothing there.
   */
  private async retireOnce(network: NetworkName): Promise<void> {
    if ((await this.read(network)).retired !== undefined) return;
    // The chains the update cut (a lock or a closed browser too, with no unlock since) are marked so first, as tailOf,
    // status and held do: a 1.7 chain cut while its collateral's mix waited in a retired pool is ended, and its tail
    // over below. Left to the run's own read, that tail was left to a mix nothing builds there, and the run waited on
    // its box for a day, every pool's withdraws behind it (1.8.0's release review, R2).
    await this.cuts(network);
    const before = await this.read(network);
    if (before.retired !== undefined) return;
    const kind = await this.retiredIds(network);
    const old = (p: string) => kind(p) === true;
    const going = (s: Schedule) => (s.bringing && !s.bringing.stopped ? s.bringing : undefined);
    // A collateral's mix left to build again there counts too: its box has no due time, nor counts as not mixed yet.
    const tails = (s: Schedule) => s.chains.filter((c) => c.ended && c.tail && !c.tail.over && old(c.tail.pool));
    const named = new Set([
      ...scheduledPools(before),
      ...entries(before).flatMap((e) => e.shares.map(poolOf)),
      ...before.chains.flatMap((c) => [...poolsOf(c), ...(c.tail ? [c.tail.pool] : [])]),
      ...(going(before)?.pool !== undefined ? [going(before)!.pool!] : []),
    ]);
    // One the read set lacks is undecided (retiredIds): nothing is decided this run, and a later one decides (R3).
    if ([...named].some((p) => kind(p) === undefined)) return;
    if (!tails(before).length && ![...named].some((p) => old(p) && stillIn(before, p, []))) return;
    const now = this.deps.now();
    await this.update(network, (s) => {
      if (s.retired !== undefined) return;
      const b = going(s);
      // A v2 pool's run, its page's, asked before a late first run (a second device's mix in a retired pool), covers no
      // retired pool and stays as asked: nothing is decided while it goes, and the run after it asks theirs (R1).
      if (b?.pool !== undefined && !old(b.pool)) return;
      s.retired = now;
      // Let go, a Bootstrap's boxes have no due time, and held() counts them no more: the read below is owed for them.
      let released = false;
      for (const e of entries(s)) {
        if (!e.bootstrap || !e.shares.some((x) => old(poolOf(x)))) continue;
        if (!e.released) released = true;
        e.released = true;
      }
      for (const c of tails(s)) c.tail!.over = true;
      // Nothing there waits for Mix my boxes again now (the owner, 2026-11-06): 1.7's counts of its boxes not mixed yet
      // go, as the run's end drops them, so Home never says they wait while they come back (critic#3). A read is owed
      // for those boxes all the same, and for a Bootstrap's let go above: nothing reads the pools for them but this
      // run, and one that stopped before it took them left them out of Home, with no due time, for two hours after a
      // Stop, or for good where it sent nothing (`recheck`, at once; a 1.7 Stop's, owed later, at once too, read again
      // while one of its withdraws is held as spent: withdrawDueNow; 1.8.0's review of its fixes, r2-critic#0).
      let counted = false;
      for (const p of scheduledPools(s).filter(old)) {
        const counts: Pick<PoolSchedule, "notMixed" | "unsure" | "someoneElse"> | undefined = p === CLASSIC ? s : s.pools?.[p];
        if (!counts || (!counts.notMixed && !counts.unsure)) continue;
        counted = true;
        // The classic pool's count is kept even at none, as sortOut keeps it.
        if (p === CLASSIC) counts.notMixed = 0;
        else delete counts.notMixed;
        delete counts.unsure;
        delete counts.someoneElse;
      }
      if (counted || released) s.recheck = Math.min(s.recheck ?? now, now);
      if (!b) {
        // None going, or one that stopped: asked afresh, as a press would.
        s.bringing = { at: now, back: 0, retired: true };
        delete s.bringStopped;
      } else if (b.pool !== undefined) {
        // A retired pool's, its page's run 1.7 left going: widened to the retired pools', keeping when it was asked and
        // what it sent, as every pool's widens a pool's. Kept as it was, the first unlock's bring-back never came for
        // the other retired pools' boxes (R1). Every pool's, or the retired pools', covers them as it is.
        delete b.pool;
        b.retired = true;
      }
    });
  }

  /**
   * The pool a session's return mixes its 5 ₳ collateral into (the owner, 2026-10-22 and 2026-10-23): the v2 ADA pool
   * whose box holds exactly the collateral's 5 ₳ (adaPoolOf, chunk 44), as discovery last kept it, while it takes a
   * new box (usableNow), and its rows. Only one pool of a set and value is ever shown. None on a network that has
   * none: the collateral comes back with the rest, as before.
   *
   * Nor one under the network's floor (the owner, 2026-10-23): the box mixes with other people's, so it waits for the
   * crowd a mix waits for. Its mix draws two boxes that aren't the wallet's, nor what another of its chains will
   * spend (`owner`'s own aside, built again), so one with fewer is none either. Read as every read is (split), on
   * every network: a read that fails leaves the collateral out rather than the return. A trap is handed on: the build
   * after it would go on on the broken instance (1.6.0's release review, L3). `tell`: a read that fails is thrown,
   * not answered as none, for a funding's look to tell the two apart (sessions.ts tailReserve, a mix's review's; the
   * others' read collateralRoom): that pool may still take the collateral as the session comes back (1.6.0's review of
   * the fixes, fx-may; last-3d, 2).
   */
  async collateralPool(network: NetworkName, params: unknown, owner?: string, tell = false): Promise<CollateralPool | undefined> {
    if (!this.available(network)) return undefined;
    const pool = await this.adaPool(network, true);
    if (!pool || this.usableNow(network, pool, params)) return undefined;
    const read = this.split(network, owner, undefined, pool);
    const split = await (tell ? read : read.catch(unlessTrap(undefined)));
    if (!split || this.floorShort(network, split.others.length)) return undefined;
    const left = free(split.others, split.reserved).length;
    if (left < TAIL_DRAWS) return undefined;
    return { pool, rows: this.real(split), free: left };
  }

  /**
   * collateralPool's answer at a review, from the review's one read of every pool (rooms, kept POOL_ROOM_MS), which its
   * price, its token's pools and its card's mark read too: a site's funding review read every pool twice, and a swap's
   * Review has since 1.6.0, the collateral's look a split of its own (1.8.0's review of its fixes, r2-worker#1). The pool
   * and how many of its boxes are free; none by collateralPool's rules (shown, taking new boxes, at the floor, with its
   * mix's two draws free). Up to POOL_ROOM_MS old, which only decides whether the review sets the user's own ADA aside
   * for that mix: what it doesn't spend comes back with the change. `"failed"`: the read failed, which the funding tells
   * from none (sessions.ts tailReserve's maybe). A read kept from before the pool was found has no room for it, which is
   * no failure: that pool is read afresh, as collateralPool reads it. A mix's review weighs its own draws against a
   * fresh read instead (collateralPool), which sees what the wallet's chains reserved since. A trap is handed on.
   */
  async collateralRoom(network: NetworkName, params: unknown): Promise<Pick<CollateralPool, "pool" | "free"> | "failed" | undefined> {
    if (!this.available(network)) return undefined;
    const pool = await this.adaPool(network, true);
    if (!pool || this.usableNow(network, pool, params)) return undefined;
    const rooms = await this.rooms(network);
    if (!rooms) return "failed";
    const room = rooms.get(pool.id);
    if (!room) return this.collateralPool(network, params, undefined, true);
    if (this.floorShort(network, room.others) || room.free < TAIL_DRAWS) return undefined;
    return { pool, free: room.free };
  }

  /**
   * Whether the 5 ₳ pool collateralPool reads takes a session's collateral, as the wallet last read it, asking nobody:
   * a swap's quote as the user types, for its form's Max, Stop's dialog, and a funding's look after a read that failed
   * (sessions.ts quote, stopCost and tailReserve; 1.6.0's release review, 323-worker#0, R3-11, L1, fx-may). By collateralPool's rule, as the Mix form's tailReserveOf keeps it: "no"
   * where none is shown, it took no new box when last measured (usableNow), the data layer's last count of its boxes
   * is under the network's floor (everyone's boxes, so fewer others still), or a pool read within POOL_ROOM_MS has too
   * few others or too few free for its mix; "yes" where that read has enough of both; "maybe" where nothing read lately
   * says. Whether it takes it at a review is collateralRoom's, read then, and at a mix's review or a build collateralPool's
   * (1.8.0's review of its fixes, r2-worker#1).
   */
  async collateralPoolTakes(network: NetworkName): Promise<"yes" | "no" | "maybe"> {
    if (!this.available(network)) return "no";
    const pool = adaPoolOf(await this.readSet(network, true));
    if (!pool || this.usables.get(`${network}:${pool.id}`)?.why) return "no";
    const floor = NETWORKS[network].lovejoin?.poolFloor ?? 0;
    const crowd = floor ? (await this.deps.facts?.(network).catch(() => undefined))?.crowds?.get(pool.id) : undefined;
    if (crowd && crowd.boxes < floor) return "no";
    const kept = this.roomsRead.get(network);
    const room = kept && this.deps.now() - kept.at < POOL_ROOM_MS ? kept.rooms.get(pool.id) : undefined;
    if (!room) return "maybe";
    return room.others >= floor && room.free >= TAIL_DRAWS ? "yes" : "no";
  }

  /**
   * Session `index`'s collateral's tail that its chain left short of its mix (Tail): its deposit sent, its mix not,
   * and the chain no longer being sent (a lock cut it, giveme.my refused it, a box it drew went). Its mix may be built
   * again (tailChain) for TAIL_KEEP_MS after its deposit went in, and TAIL_TRIES builds in all: past either it's
   * over, and its box waits, not mixed yet, for Mix my boxes again. With the id of the chain whose record holds it.
   * A chain a lock cut is marked so first (cuts), whatever page asked before: never taken for one still being sent.
   * Bring every box back now leaves its box to it by the same rule (tailBuildable, tailBoxes). With private spends
   * putting up the account's collateral (`ownsCollateral`), it's over at once: no new collateral's mix is built,
   * nor giveme.my asked for one, and the rest comes back (chunk 58's decision 2; 1.11.0's release review, worker#2).
   */
  async tailOf(network: NetworkName, index: number): Promise<{ id: string; tail: Tail; ended: number } | undefined> {
    if (!this.available(network)) return undefined;
    await this.cuts(network);
    const c = (await this.read(network)).chains.filter((r) => r.session === index && r.tail && !r.tail.over).at(-1);
    if (!c?.tail || !c.ended || c.tail.scheduled || c.sent < c.total - 2) return undefined;
    if (!tailBuildable(c, this.deps.now()) || ownsCollateral(await this.deps.preferences.get())) {
      await this.tailOver(network, c.id);
      return undefined;
    }
    return { id: c.id, tail: { ...c.tail }, ended: c.ended };
  }

  /**
   * Session `index`'s collateral's mix built again (tailOf), with two boxes drawn afresh, and its return after it:
   * the chain the session sends in place of a plain return. Why, while it can't be built yet (TailWait): its box isn't
   * listed (its deposit not in, for TAIL_UNLANDED_MS at most, or in and not listed yet, for LANDING_MS at most), the
   * 5 ₳ pool isn't shown, or it has too few boxes to draw; a plain return meanwhile would take what pays for its mix.
   * None, with no tail to build, or once it's over (tailOver): its box moved by a mix, someone else's or the wallet's
   * own, and then comes back as any box a mix made does; its deposit not in after TAIL_UNLANDED_MS; or nothing at the
   * account left to pay for its mix. Koios's error where it can't say whether that deposit is in. `own`: the session's
   * own transactions, which the return takes first.
   */
  async tailChain(
    network: NetworkName,
    index: number,
    rows: KoiosUtxo[],
    params: unknown,
    own: string[],
  ): Promise<{ chain: LovejoinChain; tail: Tail; resumes: string } | TailWait | undefined> {
    const found = await this.tailOf(network, index);
    if (!found) return undefined;
    const { id, tail, ended } = found;
    const pool = (await this.readSet(network, true)).find((p) => p.id === tail.pool);
    if (!pool?.ref) return "noPool";
    // A 1.7 session's in a pool retired since mixes no more there (chunk 44): over, its box comes back as any box there.
    if (isRetired(pool)) {
      await this.tailOver(network, id);
      return undefined;
    }
    const split = await this.split(network, chainOwner(index), undefined, pool);
    if (!split.owned.some((b) => ref(b) === ref(tail.box))) {
      // Not listed: its deposit isn't in yet, or a mix moved its box since, which its deposit in says. Koios not
      // answering says neither, and its own error says why the return waits (1.6.0's release review, 323-worker#2).
      if (tail.landed === undefined && !(await this.onChain(network, [tail.deposit])).has(tail.deposit)) {
        if (this.deps.now() - ended < TAIL_UNLANDED_MS) return "unlisted";
        await this.tailOver(network, id);
        return undefined;
      }
      // In, and known so from now if not before (its day runs from then). A listing behind the feed or tx_status may not
      // show its box yet: taken for moved only once one has had LANDING_MS to, as a chain's boxes are (mayLand), or at
      // once where a send of the wallet's own spent it (Mix my boxes again, Bring one back now). Sooner, the return
      // would sweep what pays for its mix (323-worker#5). The marks read on the wallet's own clock, as they're written
      // (1.6.0's release review, L4).
      const landed = await this.tailLanded(network, id);
      const ours = (await this.deps.wallet.withKeys(() => spentSet(this.deps.session, this.deps.now()))).has(ref(tail.box));
      if (!ours && this.deps.now() - landed < LANDING_MS) return "unlisted";
      await this.tailOver(network, id);
      return undefined;
    }
    // Kept with the tail it hands on, so the chain built again keeps the day from this deposit, not from its own.
    tail.landed = await this.tailLanded(network, id);
    // Its mix takes what sits in the pool's reward account (chunk 43).
    const reads = await this.rewardsIn(network, [pool]);
    const request = {
      network,
      params,
      index,
      utxos: rows,
      box: { txHash: tail.box.txHash, txIndex: tail.box.txIndex },
      poolRef: pool.ref,
      pool: this.real(split),
      own,
      ...rewardsField(reads),
    };
    try {
      const built = await this.deps.wallet.withKeys(
        (keys) => JSON.parse(this.deps.wasm.buildCollateralMix(keys.oneTime, keys.seedelf, JSON.stringify(request))) as LovejoinChain,
      );
      return { chain: { ...built, ...balancesOf(reads, built.txs) }, tail, resumes: id };
    } catch (e) {
      if (isTrap(e) || e instanceof WalletLocked) throw e;
      // Too few boxes to draw from waits for more; anything else won't build later either.
      if (/pool has \d+ boxes/.test(e instanceof Error ? e.message : String(e))) return "fewBoxes";
      await this.tailOver(network, id);
      return undefined;
    }
  }

  /**
   * giveme.my's signature on a session's collateral's mix, every input of it on chain now (giveme.my runs it through
   * Ogmios as it is): the network measures it first, so giveme.my's coin is never put up against budgets it would
   * measure higher, and isn't asked for a mix a box of which is gone. Returns it finished, to send. Throws StalePool
   * when a box it drew is gone, LovejoinSkipped when the network measures it higher, giveme.my's errors as they are.
   * `ours`: the transactions whose outputs it spends that the wallet sent, found on chain already (its deposit, the
   * chain's change): an Ogmios that doesn't know only those is behind another read, not a box gone, and is asked again.
   */
  async tailWitness(network: NetworkName, txCbor: string, ours: Set<string> = new Set()): Promise<{ txCbor: string; txHash: string }> {
    const { wasm } = this.deps;
    const answer = await this.deps.koios(network).evaluate(txCbor);
    const unknown = unknownInputs(answer);
    if (unknown?.length && unknown.every((o) => ours.has(o.split("#")[0]!))) throw new KoiosError(t("sess.notCaughtUp"));
    if (unknown) throw new StalePool(unknown);
    const checked = JSON.parse(wasm.declaredCovers(txCbor, JSON.stringify(answer))) as { covers: boolean; reason?: string };
    if (!checked.covers) throw new LovejoinSkipped(checked.reason ?? t("lj.skip.warn.measuredDifferently"));
    const collateral = await this.deps.collateral(network).witness(txCbor);
    return JSON.parse(wasm.finishLovejoinWithdraw(JSON.stringify({ txCbor, collateral }))) as { txCbor: string; txHash: string };
  }

  /** When chain `id`'s collateral's deposit was first known in (Tail `landed`): now, the first time it's asked. */
  async tailLanded(network: NetworkName, id: string): Promise<number> {
    const now = this.deps.now();
    let landed = now;
    await this.update(network, (s) => {
      const tail = s.chains.find((c) => c.id === id)?.tail;
      if (!tail) return;
      tail.landed ??= now;
      landed = tail.landed;
    });
    return landed;
  }

  /**
   * Whether session `index`'s return is held at its collateral's mix: the last of its chains with a tail not over, its
   * deposit in, the mix waiting for giveme.my while the chain is sent (tailWaits) or to be built again (tailBuildable).
   * `id`: that chain's; `offerAt`: from when its page offers to bring the rest back without it (TAIL_OFFER_MS). From
   * the device alone.
   */
  async tailHeld(network: NetworkName, index: number): Promise<{ id: string; offerAt: number } | undefined> {
    if (!this.available(network)) return undefined;
    const c = (await this.read(network)).chains.filter((r) => r.session === index && r.tail && !r.tail.over).at(-1);
    if (!c?.tail || c.tail.landed === undefined) return undefined;
    // One its return would build again holds it only where that mix is built at all (tailOf's `ownsCollateral`).
    const buildable = tailBuildable(c, this.deps.now()) && !ownsCollateral(await this.deps.preferences.get());
    if (!tailWaits(c) && !buildable) return undefined;
    return { id: c.id, offerAt: c.tail.landed + TAIL_OFFER_MS };
  }

  /** Whether chain `id`'s collateral's tail is over (tailOver): a chain still being sent stops at its mix. */
  async tailIsOver(network: NetworkName, id: string): Promise<boolean> {
    return !!(await this.read(network)).chains.find((c) => c.id === id)?.tail?.over;
  }

  /** Chain `id`'s collateral's tail won't go: its box waits, not mixed yet, and the session's rest comes back. */
  async tailOver(network: NetworkName, id: string): Promise<void> {
    await this.update(network, (s) => {
      const tail = s.chains.find((c) => c.id === id)?.tail;
      if (tail) tail.over = true;
    });
  }

  /**
   * Builds with `build` until the network knows every input its chain's
   * first mix spends. A read of the pool that was behind isn't a reason to
   * leave Lovejoin out: the boxes the network names are left out of the next
   * read (`avoid`), STALE_POOL_TRIES times, then it's Koios's error, to try
   * again later, never a skip.
   */
  private async unstale<T>(build: (avoid: Set<string>) => Promise<T>): Promise<T> {
    const avoid = new Set<string>();
    for (let tries = 0; ; tries++) {
      try {
        return await build(avoid);
      } catch (e) {
        if (!(e instanceof StalePool)) throw e;
        if (tries >= STALE_POOL_TRIES) {
          // Koios is behind: another try, later, may find it caught up.
          throw new KoiosError(t("lj.poolDrifted"));
        }
        for (const o of e.unknown) avoid.add(o);
      }
    }
  }

  /**
   * The `mix_logic` hash of every pool the wallet knows on `network`, asking nobody: the classic pool's, and every pool
   * discovery keeps, the retired ones and every copy among them, read or not (everyKept). A site's transaction that
   * pays into one's reward account is never signed (dapp.ts). Money there stops every mix and way back in that pool
   * until someone takes it, and anyone may (the owner, 2026-11-06). The copies sealed as holding the wallet's boxes are
   * among those kept, so they never change the answer a site hears (1.8.1's release review, guard#1 and v-guard#1).
   */
  async mixLogicHashes(network: NetworkName): Promise<Set<string>> {
    const pools = await this.readSet(network, true);
    // Discovery's record failing is no pool gone: the pools the wallet reads are refused still. A trap isn't swallowed.
    for (const ref of (await this.deps.everyKept?.(network).catch(unlessTrap(undefined))) ?? []) {
      const pool = this.verifiedPool(network, ref);
      if (pool) pools.push(pool);
    }
    return new Set(pools.map((p) => this.mixLogicOf(network, p).hash));
  }

  /** Pool `pool`'s `mix_logic` hash and its reward account's bech32, as WebAssembly derives them. */
  private mixLogicOf(network: NetworkName, pool: LovejoinPool): { hash: string; stake: string } {
    const key = `${network}:${pool.id}`;
    let found = this.mixLogics.get(key);
    if (!found) {
      found = JSON.parse(
        this.deps.wasm.lovejoinMixLogic(JSON.stringify({ network, ...(pool.ref ? { poolRef: pool.ref } : {}) })),
      ) as { hash: string; stake: string };
      this.mixLogics.set(key, found);
    }
    return found;
  }

  /**
   * What each of `pools` holds in its `mix_logic` reward account now, as a build there takes it (chunk 43,
   * lovejoin-rewards.ts): one account_info a pool, as any public read goes, which names the pool and never the wallet.
   * What the wallet's own transactions on their way take counts as taken. One account_info doesn't answer for is none,
   * as before (`unread`). `known`: reads this build made already, kept as they are, so a pool is read once a build:
   * its tries again with other boxes (unstale) and four's fall to three included.
   */
  async rewardsIn(network: NetworkName, pools: ReadonlyArray<LovejoinPool | undefined>, known: readonly RewardRead[] = []): Promise<RewardRead[]> {
    const fresh = [...new Map(pools.filter((p): p is LovejoinPool => !!p && !known.some((k) => k.pool === p.id)).map((p) => [p.id, p])).values()];
    if (!fresh.length) return [...known];
    const header = network === "mainnet" ? "f1" : "f0";
    const accounts = fresh.map((pool) => {
      const { hash, stake } = this.mixLogicOf(network, pool);
      return { pool: pool.id, hash, stake, account: header + hash };
    });
    return [...known, ...(await this.readRewards(network, accounts))];
  }

  /** Each of `accounts` read (rewardsIn), what the wallet's own transactions on their way take of it counted as taken. */
  private async readRewards(network: NetworkName, accounts: ReadonlyArray<Omit<RewardRead, "lovelace" | "unread">>): Promise<RewardRead[]> {
    const { wallet, session, now } = this.deps;
    const koios = this.deps.koios(network);
    const [sent, spent, kept] = await wallet.withKeys(() =>
      Promise.all([heldSent(session, network, now()), spentSet(session, now()), reservations(session, network, now())]),
    );
    const sending = Object.values(kept).filter((r) => r.until === undefined);
    return Promise.all(
      accounts.map(async ({ pool, hash, stake, account }): Promise<RewardRead> => {
        const info = await koios.accountInfo(stake).then(
          (row) => ({ row }),
          (e: unknown) => {
            if (isTrap(e) || e instanceof WalletLocked) throw e;
            return undefined;
          },
        );
        const lovelace = balanceAfter(readBalance(info?.row?.rewards_available ?? "0"), takingFrom(sent, spent, sending, account));
        return { pool, hash, stake, account, lovelace: lovelace.toString(), ...(info ? {} : { unread: true as const }) };
      }),
    );
  }

  /** `c`'s reads, with those of `pools` it hasn't made yet (rewardsIn): kept on it for the rest of its build. */
  private async rewardsOf(network: NetworkName, c: { rewards?: RewardRead[] }, pools: ReadonlyArray<LovejoinPool | undefined>): Promise<RewardRead[]> {
    c.rewards = await this.rewardsIn(network, pools, c.rewards);
    return c.rewards;
  }

  /**
   * Whether what a chain kept for Send withdraws from a pool's reward account (`reads`, readsFor) moved since it was
   * built: an epoch's start paid more there, or another wallet's Lovejoin transaction took it. It would be refused,
   * so it's a review to make again before any of it goes. Each read again, as a build reads it.
   */
  async rewardsMoved(network: NetworkName, reads: readonly RewardRead[] | undefined): Promise<boolean> {
    if (!reads?.length) return false;
    return moved(reads, await this.readRewards(network, reads));
  }

  /**
   * Reserves what chain `owner`'s transactions spend and put up as
   * collateral (spent.ts), in place of its reservation before: kept for Send
   * until `until`, or, without it, being sent. Never what another chain of
   * the wallet's reserved: one built at the same time drew from the pool
   * before this one's reservation was there, and the one that reserves
   * second is refused (StalePool, which builds it again without those
   * boxes), so no two chains spend one box (independent review L27). A mix
   * from the public account kept for Send, never in place of the one being
   * sent; and, `held`, sent only while its own reservation as it was kept
   * for Send still stands: another build since (a second page's Review) took
   * its place, and may have drawn its boxes (independent review L30). A
   * session's builds and sends go one at a time (SessionService), none while
   * its chain is on its way, so what it holds as being sent is left over
   * from one that stopped: its return takes its place, as before, never the
   * session's return sent directly for it. `account`: the public account
   * that pays a mix from the public side being sent, kept with it
   * (ChainReservation). Returns the reservation made.
   */
  async reserve(
    network: NetworkName,
    owner: string,
    txs: LovejoinChain["txs"],
    until?: number,
    held = false,
    account?: number,
  ): Promise<Reservation> {
    const mine: ChainReservation = { ...reservationOf(txs, until), ...(account ? { account } : {}) };
    await this.reserving(network, (kept) => {
      const was = kept[owner];
      if (owner === chainOwner() && until !== undefined && was && was.until === undefined) throw new Error(PUBLIC_STILL_SENDING());
      if (held && !(was?.until !== undefined && sameInputs(was, mine))) throw new Error(NOT_READY());
      const others = new Set(Object.entries(kept).flatMap(([chain, r]) => (chain === owner ? [] : r.inputs)));
      const taken = mine.inputs.filter((o) => others.has(o));
      if (taken.length) throw new StalePool(taken);
      kept[owner] = mine;
    });
    return mine;
  }

  /**
   * Takes back `mine`, chain `owner`'s reservation, if it still holds it: its
   * build went no further (the network's check refused it, say). What the
   * owner held before isn't put back: a chain built meanwhile may have drawn
   * those boxes, so the review before is built again rather than sent.
   */
  private unreserve(network: NetworkName, owner: string, mine: Reservation): Promise<void> {
    return this.reserving(network, (kept) => {
      const r = kept[owner];
      if (r && r.until === mine.until && sameInputs(r, mine)) delete kept[owner];
    });
  }

  /** Chain `owner` is all sent, stopped, or won't be sent: nothing is reserved for it. */
  release(network: NetworkName, owner: string): Promise<void> {
    return this.reserving(network, (kept) => {
      delete kept[owner];
    });
  }

  /**
   * The mix from the public account being sent (`txs`) stopped at `step`,
   * which may have gone through: in place of what the whole chain reserved,
   * only what `step` spends stays held, still as being sent, until it's
   * settled (publicUnsettled). The mixes after it never go, so their pool
   * boxes are free for another chain's draw (independent review L5), and
   * the collateral for a site's transaction, a mix's too: no mix of the
   * chain waits for it anymore (final review F2). Only while the
   * reservation there is still that chain's, and with the account that pays
   * it, as it was (ChainReservation).
   */
  private holdOnly(network: NetworkName, txs: LovejoinChain["txs"], step: LovejoinChain["txs"][number]): Promise<void> {
    const whole = reservationOf(txs);
    return this.reserving(network, (kept) => {
      const r: ChainReservation | undefined = kept[chainOwner()];
      if (r && r.until === undefined && sameInputs(r, whole)) {
        // What it takes of a pool's reward balance stays held with it: it may be on its way (chunk 43).
        const held = reservationOf([step]);
        const stays: ChainReservation = {
          inputs: held.inputs,
          collateral: [],
          ...(held.takes ? { takes: held.takes } : {}),
          ...(r.account ? { account: r.account } : {}),
        };
        kept[chainOwner()] = stays;
      }
    });
  }

  /** Changes the reservations, one change at a time, dropping those kept for Send past their time. */
  private reserving(network: NetworkName, change: (kept: Record<string, Reservation>) => void): Promise<void> {
    const { wallet, session, now } = this.deps;
    return this.inTurn(`reserved.${network}`, () =>
      wallet.withKeys(async () => {
        const kept = await reservations(session, network, now());
        change(kept);
        await session.set(SESSION_RESERVED_PREFIX + network, kept);
      }),
    );
  }

  /** Runs `task` after every other task of `name`'s, so read-change-writes of one record never overlap. */
  private inTurn<T>(name: string, task: () => Promise<T>): Promise<T> {
    const run = (this.turns.get(name) ?? Promise.resolve()).then(task, task);
    this.turns.set(name, run.catch(() => undefined));
    return run;
  }

  /**
   * Has Koios's Ogmios measure the chain's first mix, with the deposit it
   * spends (not on chain yet) as extra UTxOs, and compares that with what the
   * mix declares, which the wallet measured. A chain with no deposit (mixing
   * again) starts with a mix whose inputs are all on chain. Throws
   * LovejoinSkipped when the network measures more or refuses a script: then
   * the wallet's evaluator is behind the network (a hard fork), and sending
   * would risk the collateral. A Koios error is thrown as it is, to be tried
   * again. Never its collateral's mix (`tail`), which draws from a read of
   * its own and is measured again before giveme.my is asked (tailWitness):
   * a chain of depth 0 has no mix of its own to check.
   */
  private async crossCheck(network: NetworkName, chain: LovejoinChain, at?: number[]): Promise<void> {
    const { wasm } = this.deps;
    // The first mix, or, across pools, each pool's first: each runs scripts of its own (chunk 34's §8).
    const firsts = at ?? [chain.txs.findIndex((t) => t.kind === "mix" && !t.tail)];
    // The chain's own deposit, never its collateral's, which goes after its mixes: Mix again has none of its own.
    const deposit = chain.txs.find((t) => t.kind === "deposit" && !t.tail);
    for (const i of firsts) {
      const mix = chain.txs[i];
      if (i < 0 || mix?.kind !== "mix") continue;
      // What it spends that isn't on chain yet: the deposit's boxes, and the change of the transaction before it.
      // As WebAssembly wrote them: a token's amount can pass what a JavaScript number holds exactly.
      const before = chain.txs[i - 1];
      const parents = [deposit, before && before !== deposit && before.kind !== "back" ? before : undefined].filter((tx) => tx !== undefined);
      const additional = parents.length ? new RawJson(joinUtxos(parents.map((tx) => wasm.ogmiosUtxos(tx.txCbor)))) : undefined;
      const answer = await this.deps.koios(network).evaluate(mix.txCbor, additional);
      // An input it doesn't know is a pool read that was behind, not a disagreement: built again.
      const unknown = unknownInputs(answer);
      if (unknown) throw new StalePool(unknown);
      const checked = JSON.parse(wasm.declaredCovers(mix.txCbor, JSON.stringify(answer))) as { covers: boolean; reason?: string };
      if (!checked.covers) throw new LovejoinSkipped(checked.reason ?? t("lj.skip.warn.measuredDifferently"));
    }
  }

  /**
   * Builds `boxes` boxes from the public account straight into Lovejoin: the
   * deposit and every mix, signed by the account's keys and checked against
   * the network, kept for Send. Its collateral backs every mix. `pool`: a
   * token pool's id, whose boxes take its token from the account too; none
   * for the classic pool.
   *
   * `bootstrap` puts them in with no mixes (depth 0), and holds them there
   * (chunk 34's session 1, 6 and 18: it replaces the seed). A mix takes two
   * other people's boxes for each of its own, so an empty pool can't be mixed
   * in, and the wallet's own boxes never count towards the floor: without a
   * deposit that needs nothing, no pool could ever start. A Bootstrap is
   * honest about what it buys, which is nothing for whoever puts it in: the
   * box goes back to the same owner and the chain shows it, so it only gives
   * other people boxes to mix with. Its boxes stay in the pool with no due
   * time, held for its entry (bootstrapOf), until brought back by hand.
   */
  async publicBuild(
    network: NetworkName,
    boxes: number,
    { pool, bootstrap = false, width }: { pool?: string; bootstrap?: boolean; width?: LovejoinWidth } = {},
  ): Promise<LovejoinPublicSummary> {
    if (!this.available(network)) throw new Error(t("lj.notOnNetwork"));
    // A Bootstrap is one deposit with no mixes, so it takes as many boxes as
    // the transaction holds, not the handful a mix chain can send.
    checkBoxes(boxes, bootstrap ? mostBootstrap(pool) : MAX_MIX_BOXES);
    const into = await this.poolNamed(network, pool);
    // A retired pool takes none, a Bootstrap's neither: refused before the account is read, as nothing about it changes
    // that (chunk 44; 1.8.0's release review, R8). Any other refusal is takesNewBoxes', under this epoch's parameters.
    if (isRetired(into)) throw new Error(unusableReason("retired"));
    await this.publicReady(network);
    // It spends the account: not while a payment from it may still go through (pending.ts).
    await settleMaybeSent(this.deps, network);
    const { wasm, wallet, now } = this.deps;
    const { params, utxos, collateral, held } = await readAccount(this.deps, network);
    // A mix or a Bootstrap: neither into a pool that takes no new box (1.6.0's release review, MONEY-3).
    await this.takesNewBoxes(network, into, params);
    // Only a mix puts collateral up: it spends the pool's scripts. A Bootstrap
    // is the deposit alone, which spends no script, so it asks for none.
    if (!collateral && !bootstrap) {
      throw new Error(t("lj.needCollateral"));
    }
    if (!utxos.length) {
      throw nothingInAccount(held, bootstrap ? t("lj.accountEmptyPutIn") : t("lj.accountEmptyMix"));
    }
    const { depth: chosen, delay, width: setting } = await this.settings();
    // The form's switch where it came (the owner's test of 1.6.0), else Settings'.
    const asked = width ?? setting;
    // A Bootstrap makes no mixes, so it draws nothing from the pool and the
    // floor doesn't apply: that's the point of it.
    const depth = bootstrap ? 0 : chosen;
    // Its first mix takes what sits in the pool's reward account (chunk 43); a Bootstrap runs no script, and reads none.
    const reads = bootstrap ? [] : await this.rewardsIn(network, [into]);
    const chain = await this.unstale(async (avoid) => {
      const split = await this.split(network, chainOwner(), avoid, into);
      if (!bootstrap) this.floor(network, split.others.length, true);
      // Four boxes a mix where Settings has it and the pool has room (chunk 34's D3); three otherwise.
      const way = widthFor(asked, boxes, depth, free(split.others, split.reserved).length);
      const build = async (w: LovejoinWidth) => {
        const request = {
          network,
          params,
          utxos,
          // A Bootstrap puts none up: its deposit spends no script. Passed, one WebAssembly can't take (a datum too deep
          // to read, a script it can't measure, the user's own choice) refused the Bootstrap (chunk 51, e8b#1's sibling).
          collateral: bootstrap ? null : (collateral ?? null),
          pool: this.real(split),
          depth,
          boxes,
          ...(w !== 3 ? { width: w } : {}),
          ...(into.ref ? { poolRef: into.ref } : {}),
          ...rewardsField(reads),
        };
        // The account whose keys sign it is the one its record names (ChainRecord `account`).
        const built = await wallet.withKeys((keys) => ({
          ...(JSON.parse(wasm.buildLovejoinFromAccount(keys.cardano, keys.seedelf, JSON.stringify(request))) as LovejoinChain),
          account: keys.account,
          ...(w === 4 ? { width: 4 as const } : {}),
        }));
        return this.checked(network, built);
      };
      if (way.width === 4) {
        try {
          return await build(4);
        } catch (e) {
          if (!narrower(e)) throw e;
          return { ...(await build(3)), fellBack: FOUR_REFUSED() };
        }
      }
      const built = await build(3);
      return way.fellBack ? { ...built, fellBack: way.fellBack } : built;
    });
    const last = chain.txs.at(-1)!;
    const token = into.token && { ...into.token, quantity: (BigInt(into.token.quantity) * BigInt(chain.boxes)).toString() };
    // What it withdraws from its pool's reward account: read again at Send, and what it takes counted on its review.
    const withdrawn = balancesOf(reads, chain.txs);
    const summary: LovejoinPublicSummary = {
      network,
      ...(bootstrap ? { bootstrap: true } : {}),
      ...(into.id !== CLASSIC ? { pool: into.id } : {}),
      ...(token ? { token } : {}),
      txHash: last.txHash,
      entry: chain.txs[0]!.txHash,
      boxes: chain.boxes,
      depth: chain.depth,
      delay,
      mixes: chain.txs.filter((t) => t.kind === "mix").length,
      txs: chain.txs.length,
      fees: chain.fees,
      change: chain.returned,
      ...takenOf(withdrawn.balances),
      ...(chain.width ? { width: chain.width } : {}),
      ...(chain.fellBack ? { fellBack: chain.fellBack } : {}),
    };
    const kept: KeptPublic = {
      ...summary,
      chain: chain.txs,
      leaves: chain.leaves.map(inThe(into.id)),
      builtAt: now(),
      account: chain.account,
      ...withdrawn,
    };
    await this.keep(network, kept, chain.reserved);
    return summary;
  }

  /**
   * Refuses a new mix from the public account while the last is still being
   * sent, or stopped at a transaction that may have gone through, unseen
   * yet: the account could pay for a mix twice (independent review L5).
   * Otherwise nothing is being sent from it, and a reservation left as being
   * sent (a write that failed) goes, rather than hold every mix back. In the
   * account's turn, so no Send starts meanwhile (independent review L30).
   */
  private publicReady(network: NetworkName): Promise<void> {
    return this.inTurn(`public.${network}`, async () => {
      const sending = await this.sendingOf(network);
      if (sending && !sending.stopped) throw new Error(PUBLIC_STILL_SENDING());
      const until = await this.publicUnsettledNow(network);
      if (until !== undefined) throw new Error(publicMaybeWait(until - this.deps.now()));
      await this.reserving(network, (kept) => {
        if (kept[chainOwner()] && kept[chainOwner()]!.until === undefined) delete kept[chainOwner()];
      });
    });
  }

  /**
   * A mix from the public account, just built: reserved at once, before the
   * network's check, which it then passes, or its reservation goes
   * (independent review L27).
   */
  private async checked<C extends LovejoinChain>(network: NetworkName, built: C): Promise<C & { reserved: Reservation }> {
    const reserved = await this.reserve(network, chainOwner(), built.txs, this.deps.now() + BUILT_TTL_MS);
    try {
      await this.crossCheck(network, built);
    } catch (e) {
      await this.unreserve(network, chainOwner(), reserved).catch(() => undefined);
      if (e instanceof LovejoinSkipped) throw new Error(t("lj.crossCheckFailed", { reason: e.reason }));
      throw e;
    }
    return { ...built, reserved };
  }

  /** Keeps a mix from the public account for Send, or lets its reservation go when it can't be kept. */
  private async keep(network: NetworkName, kept: KeptPublic, reserved: Reservation): Promise<void> {
    const { wallet, session } = this.deps;
    try {
      await wallet.withKeys(() => session.set(SESSION_LOVEJOIN_PUBLIC, kept));
    } catch (e) {
      await this.unreserve(network, chainOwner(), reserved).catch(() => undefined);
      throw e;
    }
  }

  /**
   * Mixes the wallet's boxes that a mix from the active public account put in
   * again, paid by that account (privacy review §2.10): it paid for their
   * deposit and mixes in the open already, so paying again ties nothing new,
   * where the private balance would tie itself to the account. Never another
   * account's boxes: paying for their mixes would tie the two accounts, so
   * with only those left it says which account to switch to. Every mix built,
   * signed by the account's keys and checked against the network, kept for
   * Send as a mix from it is (publicSubmit); no deposit, and the change stays
   * in the account. The boxes not mixed yet go first.
   */
  async publicAgainBuild(network: NetworkName, pool?: string, width?: LovejoinWidth): Promise<PublicAgain> {
    if (!this.available(network)) throw new Error(t("lj.notOnNetwork"));
    const into = await this.poolNamed(network, pool);
    // Mixing again in a retired pool: refused before the account is read, as a mix into one is (R8).
    if (isRetired(into)) throw new Error(unusableReason("retired"));
    await this.publicReady(network);
    // It spends the account: not while a payment from it may still go through (pending.ts).
    await settleMaybeSent(this.deps, network);
    const { wasm, wallet, now } = this.deps;
    // The account that pays, and whose boxes alone it takes: what made each judged against the accounts known now
    // (chunk 51, gap-g6#2).
    const account = await wallet.withKeys((keys) => keys.account);
    await this.rejudge(network);
    const { params, utxos, collateral, held } = await readAccount(this.deps, network);
    // Its mixes make new boxes: not in a pool that takes none (1.6.0's release review, MONEY-3). A copy isn't such a
    // pool for it, as for the private side's: no deposit puts a box in (round two's review, R2-2).
    await this.takesNewBoxes(network, into, params, true);
    if (!collateral) {
      throw new Error(t("lj.needCollateral"));
    }
    if (!utxos.length) throw nothingInAccount(held, t("lj.accountEmptyPay"));
    const { depth, delay, width: setting } = await this.settings();
    // The review's switch where it was turned (the owner's test of 1.6.0), else Settings'.
    const asked = width ?? setting;
    // Its first mix takes what sits in the pool's reward account (chunk 43).
    const reads = await this.rewardsIn(network, [into]);
    // The account's boxes in the pool, and what three a mix would take where four takes fewer: the review says both.
    let owned = 0;
    let three: { atThree?: number } = {};
    // How many the build that went asked for: WebAssembly takes as many as the account's largest UTxO of ADA alone
    // pays for, where that's fewer, and the review says so (chunk 51, gap-g2#1).
    let wanted = 0;
    const chain = await this.unstale(async (avoid) => {
      const split = await this.split(network, chainOwner(), avoid, into);
      this.floor(network, split.others.length);
      const schedule = await this.read(network);
      const theirs = free(fromAccount(split.owned, schedule, account), split.reserved);
      if (!theirs.length) {
        // Only another account's mix put boxes in: that account mixes them again, never this one.
        const [other] = free(fromPublic(split.owned, schedule), split.reserved)
          .map((b) => accountOf(originOf(b, schedule))!)
          .sort((a, b) => a - b);
        throw new Error(other === undefined ? t("lj.noneFromAccount") : t("lj.privacy.otherAccount", { number: other + 1 }));
      }
      const others = free(split.others, split.reserved).length;
      // As many as the pool has others for and one chain goes, at a width: four with as many as fit at four (againWay).
      const most = (w: LovejoinWidth) => Math.floor(MAX_CHAIN_MIXES / mixesPerBox(depth, w));
      const count = (w: LovejoinWidth) => Math.min(theirs.length, Math.floor(others / (mixesPerBox(depth, w) * (w - 1))), most(w));
      const way = againWay(asked, count, most, theirs.length);
      const boxes = count(way.width);
      owned = theirs.length;
      three = atThreeOf(way, count);
      if (boxes < 1) await this.enough(others, 1, way.width);
      // Only the account's own boxes are the wallet's in what it's given, the ones not mixed yet first.
      const mine = new Set(split.owned.map(ref));
      const taken = new Set(theirs.map(ref));
      const unmixed = new Set(notMixedYet(schedule, theirs).map(ref));
      const first = (u: KoiosUtxo) => (unmixed.has(outpoint(u)) ? 0 : 1);
      const pool = this.real(split)
        .filter((u) => !mine.has(outpoint(u)) || taken.has(outpoint(u)))
        .sort((a, b) => first(a) - first(b));
      const build = async (w: LovejoinWidth, n: number) => {
        wanted = n;
        const request = {
          network,
          params,
          utxos,
          collateral,
          pool,
          depth,
          boxes: n,
          ...(w !== 3 ? { width: w } : {}),
          ...(into.ref ? { poolRef: into.ref } : {}),
          ...rewardsField(reads),
        };
        const built = await wallet.withKeys((keys) => {
          // Still the account the boxes were picked for: a switch since would have another account pay for them.
          if (keys.account !== account) throw new Error(NOT_READY());
          return JSON.parse(wasm.buildLovejoinAgainFromAccount(keys.cardano, keys.seedelf, JSON.stringify(request))) as LovejoinChain;
        });
        return this.checked(network, w === 4 ? { ...built, width: 4 as const } : built);
      };
      if (way.width === 4) {
        try {
          return await build(4, boxes);
        } catch (e) {
          if (!narrower(e) || count(3) < 1) throw e;
          return { ...(await build(3, count(3))), fellBack: FOUR_REFUSED() };
        }
      }
      const built = await build(3, boxes);
      return way.fellBack ? { ...built, fellBack: way.fellBack } : built;
    });
    const last = chain.txs.at(-1)!;
    const withdrawn = balancesOf(reads, chain.txs);
    const summary: PublicAgain = {
      network,
      ...(into.id !== CLASSIC ? { pool: into.id } : {}),
      txHash: last.txHash,
      entry: chain.txs[0]!.txHash,
      boxes: chain.boxes,
      depth: chain.depth,
      delay,
      mixes: chain.txs.length,
      txs: chain.txs.length,
      fees: chain.fees,
      change: chain.returned,
      ...takenOf(withdrawn.balances),
      again: true,
      owned,
      ...(chain.width ? { width: chain.width, ...three } : {}),
      ...(chain.fellBack ? { fellBack: chain.fellBack } : {}),
      ...(chain.boxes < wanted ? { adaShort: true as const } : {}),
    };
    await this.keep(
      network,
      { ...summary, chain: chain.txs, leaves: chain.leaves.map(inThe(into.id)), builtAt: now(), account, ...withdrawn },
      chain.reserved,
    );
    return summary;
  }

  /**
   * Sends the public account's mix built last, in order, each transaction on
   * the one before's change; a child Koios hasn't seen the parent of yet is
   * tried again a little later. The boxes' withdraws are set once the
   * deposit is in. Home's banner watches the last mix.
   */
  async publicSubmit(network: NetworkName, txHash: string): Promise<PendingTx> {
    const { now } = this.deps;
    // One Send at a time on a network, and never while the last mix from the account is still being sent: its
    // progress stays its own (independent review L30).
    const { chain, bootstrap, boxes, pin } = await this.inTurn(`public.${network}`, () => this.publicStart(network, txHash));
    await this.deps.alarm?.start();
    // The first window now; the Lovejoin page and the alarm send the rest as blocks make room.
    await this.pumpPublic(network, 0);
    // A Bootstrap says so: its boxes are held, and Home's banner mustn't call them on their way back (318-worker#0).
    // And how many, so one box isn't called them (1.6.0's review of the fixes).
    const pending: PendingTx = {
      kind: "lovejoin-mix",
      network,
      txHash,
      submittedAt: now(),
      confirmations: null,
      chain,
      ...(bootstrap ? { bootstrap: true as const } : {}),
      boxes,
    };
    await this.deps.wallet.withKeys(() => this.deps.session.remove(SESSION_BALANCES_PREFIX + network));
    // On its pool's feed, as its chain is (watchOf): a token pool's mix never shows in the classic pool's (DATA-1). A
    // trap in the read of its pools is handed on once Home's watch is kept, on the classic pool's feed: the mix went
    // (1.6.0's release review, L3).
    let trap: unknown;
    const watch = await this.watchOf(network, [txHash]).then(
      (how) => how.get(txHash),
      (e: unknown) => {
        if (!isTrap(e)) throw e;
        trap = e;
        return undefined;
      },
    );
    // The Send's phrase's watch alone (publicStart's pin; chunk 51, l3time#1).
    await watchSent(this.deps, pending, { watch, pin });
    if (trap !== undefined) throw trap;
    return pending;
  }

  /**
   * Records the mix kept for Send (`txHash`), reserves what it spends, and puts its progress where it's sent from.
   * Returns what Home's watch names it by, whether it's a Bootstrap, its boxes, and the phrase it's sent under (`pin`):
   * its kept review goes here.
   */
  private async publicStart(
    network: NetworkName,
    txHash: string,
  ): Promise<{ chain: NonNullable<PendingTx["chain"]>; bootstrap: boolean; boxes: number; pin: PhrasePin }> {
    const { wallet, session, now } = this.deps;
    // The phrase it's sent under, pinned before Koios is asked (rewardsMoved, settleMaybeSent): the wallet removed and
    // another phrase restored meanwhile, neither its record nor its progress goes into that phrase's, and none of it is
    // sent (chunk 51, r2time#2, e4a#1's class).
    const pin = phrasePin();
    const built = await wallet.withKeys((keys) => {
      pin(keys);
      return session.get<KeptPublic>(SESSION_LOVEJOIN_PUBLIC);
    });
    if (!built || built.txHash !== txHash || built.network !== network) throw new Error(NOT_READY());
    if (now() - built.builtAt > BUILT_TTL_MS) throw new Error(t("lj.mixTooOld"));
    // What its first mix takes of its pool's reward balance moved since (an epoch's start, another wallet's mix): it
    // would be refused, so it's reviewed again before any of it goes (chunk 43).
    if (await this.rewardsMoved(network, built.balances)) throw new StaleReviewError(REWARDS_MOVED_REVIEW());
    // Its pool may have turned into a copy since the review (an earlier pool of its values found meanwhile): no new
    // box goes there (34g's last review, CROSS-1). Asking nobody: the read set as discovery last kept it. Mixing again
    // puts none in, and an epoch's other reasons wait for the next review, at most BUILT_TTL_MS away.
    if (built.pool && !built.again && (await this.readSet(network, true)).find((p) => p.id === built.pool)?.copy) {
      throw new Error(unusableReason("superseded"));
    }
    // A payment may have gone maybe sent since the review: nothing of the mix goes, or is kept for it, meanwhile.
    await settleMaybeSent(this.deps, network);
    const before = await this.sendingOf(network);
    if (before && !before.stopped) throw new Error(PUBLIC_STILL_SENDING());
    const until = await this.publicUnsettledNow(network);
    if (until !== undefined) throw new Error(publicMaybeWait(until - now()));
    // Four boxes a mix go fewer at a time (chainWindow).
    const sending: SendingPublic = {
      network,
      boxes: built.boxes,
      txs: built.chain,
      next: 0,
      flying: [],
      ...(built.width === 4 ? { window: chainWindow(4) } : {}),
    };
    // Recorded, sealed, before its progress is where anything can send it from (independent review L28). Its own
    // boxes mixed again: they wait afresh once its first mix is in (chainSent).
    // The account that built and signed it, not the one active at Send: its boxes are that account's (§2.10).
    const chain = {
      progress: SESSION_LOVEJOIN_SENDING + network,
      txs: built.chain,
      leaves: built.leaves ?? [],
      boxes: built.boxes,
      account: built.account ?? 0,
      // A token pool's boxes, all of them (chunk 34's 34d: one pool a mix from the tile).
      ...(built.pool ? { pools: { [built.pool]: built.boxes } } : {}),
      ...(built.width === 4 ? { width: 4 as const } : {}),
    };
    const kind = { ...(built.again ? { again: true } : {}), ...(built.seed ? { seed: true } : {}), ...(built.bootstrap ? { bootstrap: true } : {}) };
    await this.recordChain(network, { ...chain, ...kind }, async () => {
      // Being sent: its change to come and its collateral are the chain's too, as long as what its review
      // reserved is still its own. With the account that pays it, as its record has it (ChainReservation).
      await this.reserve(network, chainOwner(), built.chain, undefined, true, chain.account);
      try {
        // Its progress last: a write that fails before it leaves nothing that sends the chain, whose record and
        // reservation then go (independent review L28).
        await wallet.withKeys(async (keys) => {
          pin(keys);
          await session.remove(SESSION_LOVEJOIN_PUBLIC);
          await session.set(SESSION_LOVEJOIN_SENDING + network, sending);
        });
      } catch (e) {
        await this.release(network, chainOwner()).catch(() => undefined);
        throw e;
      }
    }, pin);
    return { chain: { first: built.chain[0]!.txHash, total: built.chain.length }, bootstrap: !!built.bootstrap, boxes: built.boxes, pin };
  }

  /**
   * More of the public mix being sent, for about `budgetMs` (a block by
   * default): a window at a time, so no more than a few of its mixes wait in
   * the mempool (pumpChain). Its Send sends the first, and the alarm and the
   * Lovejoin page the rest. Returns whether some is left to send. A
   * transaction that can't be sent stops it, and says why (progress). With
   * none being sent, one that stopped at a transaction that may have gone
   * through is looked for instead (publicLook), and returns whether it's
   * still unsettled.
   */
  async pumpPublic(network: NetworkName, budgetMs = CHAIN_PUMP_MS): Promise<boolean> {
    if (this.pumping.has(network)) return true;
    this.pumping.add(network);
    let more: boolean | undefined;
    try {
      more = await this.pumpPublicNow(network, budgetMs);
    } finally {
      this.pumping.delete(network);
    }
    return more ?? this.publicLook(network);
  }

  /**
   * With no mix from the public account being sent: whether one that
   * stopped at a transaction that may have gone through is still unsettled,
   * looked for at most every PUBLIC_LOOK_MS on a network, as the pages look
   * (lookDue). The worker's runs ask too, so what it holds (what that
   * transaction spends, which a site's transaction on the account is refused)
   * goes once it's settled with no wallet page open, and the alarm keeps
   * going for it meanwhile (final review F2).
   */
  private async publicLook(network: NetworkName): Promise<boolean> {
    if (!this.available(network)) return false;
    const { chains } = await this.read(network);
    // Or one Remove wallet kept, after the same phrase was restored here (final review F1).
    if (!chains.some((r) => r.session === undefined && r.maybe) && !(await this.keptMaybe(network))) return false;
    if (!this.lookDue(network)) return true;
    return (await this.publicUnsettled(network)) !== undefined;
  }

  /** Sends more of the public mix being sent (pumpPublic); undefined when none is. */
  private async pumpPublicNow(network: NetworkName, budgetMs: number): Promise<boolean | undefined> {
    const sending = await this.sendingOf(network);
    if (!sending || sending.stopped) return undefined;
    const { wallet, session } = this.deps;
    const koios = this.deps.koios(network);
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const key = SESSION_LOVEJOIN_SENDING + network;
    const id = sending.txs.at(-1)!.txHash;
    // Its progress is still where it waits, as this chain: a lock since (and an unlock after it) wiped it, or
    // another chain took its place, and nothing of it is sent or written back (independent review L14). Call it
    // while unlocked.
    const ours = async () => {
      if ((await session.get<SendingPublic>(key))?.txs?.at(-1)?.txHash !== id) throw new ChainGone();
    };
    const save = () =>
      wallet.withKeys(async () => {
        await ours();
        await session.set(key, sending);
      });
    // The next transaction, when a send of it gave up while it may have gone in all the same: a try that may have
    // reached a node, and none that says it's in (independent review L5). Cleared once a send of it goes.
    let unsure: number | undefined;
    // Whether its first transaction's record says it may have gone (chainMarked), and the next transaction, when
    // a send of it gave up on an answer that says it didn't go.
    let marked = false;
    let refused: number | undefined;
    try {
      const done = await pumpChain(
        sending,
        {
          send: async (i, maybeSent) => {
            const step = sending.txs[i]!;
            const bytes = hexBytes(step.txCbor);
            // Its first spends the account (a deposit, or mixing again's first mix): its record says, sealed, that
            // it may have gone before it's first sent, until it's known. A lock or a closed browser before an
            // answer then leaves it looked for, never a mix the account pays for twice (independent review L5).
            const first = i === 0 && sending.next === 0;
            const mark = async () => {
              await this.chainMarked(network, id, { index: 0, txHash: step.txHash, inputs: txInputs(bytes), at: this.deps.now() });
              marked = true;
            };
            if (first) await mark();
            // A try of it in an earlier call may have put it in too (`reached`, final review F10).
            const tries = { busy: 0, spent: 0, maybeSent: maybeSent || sending.reached === i };
            // Whether a try may have put it in: sent before, or one Koios didn't answer.
            let reached = tries.maybeSent;
            for (;;) {
              try {
                try {
                  const submitted = await koios.submitTx(bytes);
                  if (submitted !== step.txHash) throw new Error(t("worker.pending.otherTxId", { id: submitted }));
                } catch (e) {
                  if (!(e instanceof SpentInputError)) throw e;
                  await sentAlready(koios, step.txHash, e);
                }
                break;
              } catch (e) {
                // Refused while Koios couldn't say whether it's on chain, and it may be: looked for again (final review lovejoin-6).
                if (mayBeIn(tries, e)) break;
                // Koios didn't answer, or answered what isn't Koios's or the network's word (another id, a body it
                // couldn't read): it may have reached a node.
                if ((e instanceof KoiosBusyError && e.maybeSent) || !(e instanceof KoiosError)) reached = true;
                // Kept with the progress, which the next save writes: pumpChain may yet get past this send (L25).
                if (reached && i === sending.next) sending.reached = i;
                const wait = chainRetryMs(i, tries, e);
                if (wait === undefined) {
                  // Once a try may have put it in, a later answer says nothing of that one: Koios's node down, a
                  // gateway's page, even a refusal. Only answers to every try that say it didn't go let it go
                  // (independent review L5).
                  if (i === sending.next) {
                    if (reached) unsure = i;
                    else refused = i;
                  }
                  throw e;
                }
                // Every answer so far says it never went (Koios asked the wallet to slow down, say): its mark goes
                // while it waits, and is back before it's tried again, so a lock meanwhile holds no mix from the
                // account back for two hours.
                if (first && marked && !reached) {
                  await this.chainUnmarked(network, id, step.txHash);
                  marked = false;
                }
                await sleep(wait);
                // Never after a lock: the wallet may have locked while it waited, and locking stops the chain.
                await wallet.withKeys(ours);
                if (first && !marked) await mark();
              }
            }
            if (unsure === i) unsure = undefined;
            if (sending.reached === i) delete sending.reached;
            await wallet.withKeys(() => rememberSpent(session, network, bytes, this.deps.now()));
            await this.chainSent(network, id, i);
          },
          // Every transaction of a chain spends or pays a box: on the pool's feed, from before the first in the mempool
          // went (feed.ts).
          onChain: (hashes) => this.onChain(network, hashes, firstTries(sending, hashes)),
          save,
          sleep,
          now: this.deps.now,
        },
        budgetMs,
      );
      if (done) {
        await this.chainEnded(network, id);
        // What it held, and its progress, go: unless a lock took them already, and something else holds its place.
        const here = await wallet.withKeys(() => ours().then(() => true, () => false));
        if (here) {
          // Its reservation first: nothing takes its place while its progress is there (independent review L30).
          await this.release(network, chainOwner());
          await wallet.withKeys(() => session.remove(key));
        }
      }
      return !done;
    } catch (e) {
      // WebAssembly that trapped (its watch's read of its pools verifies them) is broken for good: handed on before
      // anything is recorded, as a session's chain hands one on (sessions.ts pump), to where the wallet locks (runs.ts,
      // the Lovejoin page's progress, its Send). The lock wipes its progress, and it reads as cut (cuts), its first
      // transaction's mark kept, never stopped for the trap's raw word (1.7.0's review of the fixes, worker#1).
      if (isTrap(e)) throw e;
      // A lock cut it: whatever holds its place now stays as it is, and its record says it was cut; its first
      // transaction's mark with it, unless that's known to have gone.
      if (e instanceof ChainGone) {
        await this.chainEnded(network, id, CHAIN_CUT(), sending.next > 0 ? null : undefined, true).catch(() => undefined);
        throw e;
      }
      // Stopped at a transaction that may have gone through: what it spends counts as spent, and stays reserved,
      // and it's looked for before another mix from the account is built (independent review L5). Nothing after
      // it is sent, so what the rest of the chain would have spent is free for other chains and sites. That's one
      // Koios didn't answer, or its first, marked, when nothing said whether it went (a write that failed after
      // it was sent, say). Otherwise its mark goes.
      const at = unsure ?? (marked && sending.next === 0 && refused === undefined ? 0 : undefined);
      const step = at === undefined ? undefined : sending.txs[at]!;
      const maybe = step && {
        index: at!,
        txHash: step.txHash,
        inputs: txInputs(hexBytes(step.txCbor)),
        at: this.deps.now(),
        // When it was first tried, for the pool's feed: `at` is the stop, after every retry (feed.ts).
        ...(sending.firstTried?.[step.txHash] !== undefined ? { from: sending.firstTried[step.txHash] } : {}),
        ...(unsure !== undefined ? { unanswered: true as const } : {}),
      };
      sending.stopped =
        unsure !== undefined
          ? t("lj.stepMaybeSent", { what: stepName(sending.txs, unsure) })
          : e instanceof RewardsChangedError
            ? REWARDS_MOVED()
            : e instanceof Error
              ? e.message
              : String(e);
      if (maybe) {
        sending.maybe = maybe.index;
        await wallet.withKeys(() => rememberSpent(session, network, hexBytes(step!.txCbor), maybe.at)).catch(() => undefined);
      }
      // Recorded as stopped, and what it held let go, before its progress says so: nothing takes its place until
      // all of that is done (independent review L30).
      await this.chainEnded(network, id, sending.stopped, maybe ?? null).catch(() => undefined);
      if (maybe) await this.holdOnly(network, sending.txs, step!).catch(() => undefined);
      else await this.release(network, chainOwner()).catch(() => undefined);
      // The runs look for it until it's settled (publicLook), with no page open too: the alarm goes on for that,
      // even when this is the alarm's own run, which takes this throw for nothing left to do and would stop it
      // (runs.ts never stops what was started while it went on) (final review F2).
      if (maybe) await this.deps.alarm?.start().catch(() => undefined);
      await save().catch(() => undefined);
      if (unsure !== undefined) throw new Error(sending.stopped);
      // Send and the runner show what's thrown: refused for its pool's reward balance, that's Lovejoin's words too,
      // never staking's, with its type kept (1.8.1's release review, worker#1).
      throw e instanceof RewardsChangedError ? new RewardsChangedError(REWARDS_MOVED(), e.trouble, e.failure) : e;
    }
  }

  private sendingOf(network: NetworkName): Promise<SendingPublic | undefined> {
    return this.deps.wallet.withKeys(() => this.deps.session.get<SendingPublic>(SESSION_LOVEJOIN_SENDING + network));
  }

  /** Sets `boxes` withdraws to come in pool `pool`, each after its own random delay. */
  async schedule(network: NetworkName, boxes: number, pool = CLASSIC): Promise<void> {
    const due = await this.draw(boxes);
    await this.update(network, (s) => dueFor(s, pool).push(...due));
  }

  /**
   * Gives the boxes found with no due time (a restore) one each, so there
   * are as many due times as `back`, the boxes that can come back: counted
   * from the schedule as it is when they're added, so two reads at once (the
   * page and the alarm) add them once (independent review M14). Each pool of
   * `pools` (those read) to its own boxes, the classic pool's first.
   */
  private async scheduleFound(network: NetworkName, back: OutRef[], pools: string[] = [CLASSIC]): Promise<void> {
    for (const p of pools) {
      const boxes = inPool(back, p).length;
      const known = dueIn(await this.read(network), p).length;
      if (boxes <= known) continue;
      const due = await this.draw(boxes - known);
      await this.update(network, (s) => {
        const kept = dueFor(s, p);
        kept.push(...due.slice(0, Math.max(0, boxes - kept.length)));
      });
      // The alarm brings each back at its time. A page's read can give the due times after the runs stopped the alarm,
      // having found nothing on its way back: a restore's token pools are known only once the hub's look has found them,
      // so their boxes waited for the next unlock (1.6.0's rehearsal, R12). Started twice, it's left alone (sw.ts).
      await this.deps.alarm?.start().catch(() => undefined);
    }
  }

  /** `boxes` due times, each a random delay (the settings' range, or `fixed`'s) from now. */
  private async draw(boxes: number, fixed?: LovejoinDelay): Promise<number[]> {
    const [low, high] = delayHours(fixed ?? (await this.settings()).delay);
    const random = this.deps.random ?? secureRandom;
    const now = this.deps.now();
    return Array.from({ length: boxes }, () => now + Math.round((low + (high - low) * random()) * HOUR));
  }

  /**
   * Records a chain before any of it is sent: its deposit, each mix and its
   * leaves, sealed, so the wallet knows which of its boxes it hasn't mixed
   * yet, after a lock too. `progress`: where it waits while it's sent.
   * `delay`: how long its boxes wait, as its return said (independent
   * review L21); Settings' when it's sent, without one. `start` then puts
   * it there (and reserves what it spends), so nothing can send a chain
   * with no record (independent review L28); meanwhile it isn't taken for
   * one a lock cut (cuts). One whose `start` fails never went: its record
   * goes. `account`: the public account that paid a mix from the public side.
   * `pools`: of `boxes`, how many go to each token pool (the rest to the
   * classic pool), with each leaf named by its pool. `bootstrap`: a
   * Bootstrap's deposit (ChainRecord `bootstrap`). Its mix goes in the list
   * of mixes with it, to be followed to the end (MixEntry). `tail`: the session's
   * collateral's deposit and mix among `txs` (ChainRecord `tail`), in the 5 ₳
   * pool `pool`; or, built again (resumeTail), its mix alone, the deposit sent
   * by chain `resumes`, whose tail this one takes over. `pin`: the phrase the
   * send began under, before its network waits (update): under another by
   * now, nothing is recorded or started (chunk 51, r2time#2).
   */
  async recordChain(
    network: NetworkName,
    chain: {
      session?: number;
      account?: number;
      progress: string;
      txs: LovejoinChain["txs"];
      leaves: OutRef[];
      boxes: number;
      pools?: Record<string, number>;
      again?: boolean;
      seed?: boolean;
      bootstrap?: boolean;
      delay?: LovejoinDelay;
      width?: 4;
      tail?: { pool: string; box: OutRef; leaf: OutRef; deposit?: string; resumes?: string; tries?: number; landed?: number };
    },
    start?: () => Promise<void>,
    pin?: PhrasePin,
  ): Promise<void> {
    const { txs } = chain;
    const tokenPools = Object.entries(chain.pools ?? {}).filter(([p, n]) => p !== CLASSIC && n > 0);
    // The collateral's deposit and mix apart from the chain's own: they make no box of `boxes`.
    const main = txs.filter((t) => !t.tail);
    const tailMix = txs.find((t) => t.tail && t.kind === "mix");
    const tailDeposit = chain.tail?.deposit ?? txs.find((t) => t.tail && t.kind === "deposit")?.txHash;
    const tail: Tail | undefined =
      chain.tail && tailMix && tailDeposit
        ? {
            deposit: tailDeposit,
            mix: tailMix.txHash,
            pool: chain.tail.pool,
            box: inThe(chain.tail.pool)(chain.tail.box),
            leaf: inThe(chain.tail.pool)(chain.tail.leaf),
            tries: chain.tail.tries ?? 1,
            // Built again, the day its mix keeps trying runs from when that deposit was first known in (TAIL_KEEP_MS).
            ...(chain.tail.landed !== undefined ? { landed: chain.tail.landed } : {}),
          }
        : undefined;
    const record: ChainRecord = {
      id: txs.at(-1)!.txHash,
      ...(chain.session !== undefined ? { session: chain.session } : {}),
      ...(chain.session === undefined && chain.account !== undefined ? { account: chain.account } : {}),
      progress: chain.progress,
      ...(main[0]?.kind === "deposit" ? { deposit: main[0].txHash } : {}),
      mixes: main.filter((t) => t.kind === "mix").map((t) => t.txHash),
      leaves: tail ? [...chain.leaves, tail.leaf] : chain.leaves,
      ...(tail ? { tail } : {}),
      boxes: chain.boxes,
      ...(tokenPools.length ? { pools: Object.fromEntries(tokenPools) } : {}),
      ...(chain.again ? { again: true } : {}),
      ...(chain.seed ? { seed: true } : {}),
      ...(chain.bootstrap ? { bootstrap: true as const } : {}),
      ...(chain.delay ? { delay: chain.delay } : {}),
      ...(chain.width === 4 ? { width: 4 as const } : {}),
      total: txs.length,
      sent: 0,
      at: this.deps.now(),
    };
    this.starting.add(record.id);
    // The chain whose collateral's mix this one builds again: its tail is this one's now, or again that chain's if
    // this one never starts, to be built again later.
    const resumes = chain.tail?.resumes;
    let handedOn = false;
    try {
      await this.update(network, (s) => {
        s.chains = [...s.chains.filter((c) => c.id !== record.id), record];
        s.mixes = [...entries(s).filter((e) => e.id !== record.id), entryOf(record)];
        const was = resumes ? s.chains.find((c) => c.id === resumes)?.tail : undefined;
        if (was && !was.over) {
          was.over = true;
          handedOn = true;
        }
      }, pin);
      try {
        await start?.();
      } catch (e) {
        await this.update(network, (s) => {
          s.chains = s.chains.filter((c) => c.id !== record.id);
          s.mixes = entries(s).filter((m) => m.id !== record.id);
          const was = handedOn ? s.chains.find((c) => c.id === resumes)?.tail : undefined;
          if (was) delete was.over;
        }).catch(() => undefined);
        throw e;
      }
    } finally {
      this.starting.delete(record.id);
    }
  }

  /**
   * Chain `id`'s transaction `i` is sent. Its first sets the boxes'
   * withdraws: a deposit's boxes, each a delay from now; boxes mixed again
   * wait afresh. Once only, however often it's sent.
   */
  async chainSent(network: NetworkName, id: string, i: number): Promise<void> {
    const record = (await this.read(network)).chains.find((c) => c.id === id);
    if (!record) return;
    // A seed's boxes get no due time in its record (they come back as boxes found with none do, scheduleFound);
    // nor a Bootstrap's, which stay in the pool for other people to mix with until the user brings them back by hand.
    // Each pool's boxes their own, drawn in turn, the classic pool's first.
    const draws: Array<[string, number[]]> = [];
    if (i === 0 && !record.scheduled && !record.seed && !record.bootstrap) {
      for (const p of poolsOf(record)) draws.push([p, await this.draw(shareOf(record, p), record.delay)]);
    }
    // Its collateral's mix, sent just before its return: that box's leaf comes back by itself, as any box a mix made
    // does, with a due time of its own, never one of the chain's boxes'.
    const tailDue = record.tail && !record.tail.scheduled && i === record.total - 2 ? await this.draw(1, record.delay) : [];
    await this.update(network, (s) => {
      const c = s.chains.find((r) => r.id === id);
      if (!c) return;
      c.sent = Math.max(c.sent, i + 1);
      // It went: marked as maybe gone while it was sent (pumpPublic), it's known now.
      if (c.maybe?.index === i) delete c.maybe;
      if (tailDue.length && c.tail && !c.tail.scheduled) {
        c.tail.scheduled = true;
        dueFor(s, c.tail.pool).push(...tailDue);
        // It's out under its chain's mix in the list, in its pool, until it comes back. Never a Bootstrap's: its
        // boxes there are held (bootstrapOf), and this one comes back by itself (countBack). A chain with no box of its
        // own (a return that comes back directly, a tail built again) has no entry, nothing of it being out when it was
        // recorded (update): it's made now, with this box alone (1.6.0's release review, 316#3).
        const e = entries(s).find((x) => x.id === c.id);
        if (e && !e.bootstrap) shareIn(e, c.tail.pool).boxes += 1;
        else if (!e && !c.bootstrap) entries(s).push({ ...entryOf(c), shares: [{ ...(c.tail.pool === CLASSIC ? {} : { pool: c.tail.pool }), boxes: 1 }] });
      }
      if (!draws.some(([, due]) => due.length) || c.scheduled) return;
      c.scheduled = true;
      for (const [p, due] of draws) {
        if (c.again) {
          // Its boxes had due times, which go with them; and their mixes in the list are over, these taking them on.
          const kept = dueFor(s, p).sort((a, b) => a - b);
          kept.splice(0, shareOf(c, p));
          moveOn(s, p, shareOf(c, p), c.id);
        }
        dueFor(s, p).push(...due);
      }
    });
  }

  /**
   * Chain `id` is all sent, or `stopped` partway, and why. Stopped, the due
   * times of the boxes it hadn't mixed all the way go (unschedule). `maybe`:
   * the transaction it stopped at may have gone through (ChainRecord
   * `maybe`); null, nothing it marked so may have; none, its mark stays as
   * it is. `cut`: it stopped because its progress went (ChainRecord `cut`).
   */
  async chainEnded(
    network: NetworkName,
    id: string,
    stopped?: string,
    maybe?: ChainRecord["maybe"] | null,
    cut = false,
  ): Promise<void> {
    const now = this.deps.now();
    await this.update(network, (s) => {
      const c = s.chains.find((r) => r.id === id);
      if (!c || c.ended) return;
      c.ended = now;
      if (stopped === undefined) {
        c.done = true;
        delete c.maybe;
      } else {
        c.stopped = stopped;
        if (cut) c.cut = true;
        if (maybe) c.maybe = maybe;
        else if (maybe === null) delete c.maybe;
        unscheduleUnfinished(s, c);
      }
    });
  }

  /**
   * Session `index`'s return that comes back directly was sent (sessions.ts sendBack), or was seen on chain after a
   * send Koios didn't answer or a lock cut off (noteLanded; 1.6.0's gate, last-5): each chain of its that stopped
   * with only that rest left (restOnly) reads as done from now (ChainRecord `restBack`, carriedOf; 1.6.0's gate,
   * LIVE-1). A chain a lock cut is marked so first (cuts). Nothing is written for any other chain. `sentAt`: when that
   * return was sent, where it's seen later: only a chain recorded by then left it its rest, never one the session
   * started since, paid again, whose own return is still to come back.
   */
  async restBack(network: NetworkName, index: number, sentAt?: number): Promise<void> {
    if (!this.available(network)) return;
    await this.cuts(network);
    const its = (c: ChainRecord) =>
      c.session === index &&
      (sentAt === undefined || c.at <= sentAt) &&
      !!c.ended &&
      !!c.stopped &&
      !c.done &&
      !c.maybe &&
      !c.restBack &&
      restOnly(c);
    if (!(await this.read(network)).chains.some(its)) return;
    await this.update(network, (s) => {
      for (const c of s.chains) if (its(c)) c.restBack = true;
    });
  }

  /**
   * Marks chain `id`'s transaction `maybe` as one that may have gone through
   * (ChainRecord `maybe`) while it's sent, unless the chain ended, or has a
   * mark already.
   */
  private chainMarked(network: NetworkName, id: string, maybe: NonNullable<ChainRecord["maybe"]>): Promise<void> {
    return this.update(network, (s) => {
      const c = s.chains.find((r) => r.id === id);
      if (c && !c.ended && !c.maybe) c.maybe = maybe;
    });
  }

  /** Takes chain `id`'s mark on `txHash` back (chainMarked) while it's sent: every answer so far says it never went. */
  private chainUnmarked(network: NetworkName, id: string, txHash: string): Promise<void> {
    return this.update(network, (s) => {
      const c = s.chains.find((r) => r.id === id);
      if (c && !c.ended && c.maybe?.txHash === txHash) delete c.maybe;
    });
  }

  /**
   * Looks for the transaction a mix from the public account stopped at
   * while it may have gone through (ChainRecord `maybe`): on chain, it went;
   * not, and a UTxO it spends is spent now, it can't go anymore, whether it
   * did or not; unseen as long as the wallet holds what it spends
   * (SPENT_KEEP_MS), it never went. Then the mix's record and progress say
   * so, and what it reserved goes. Returns, while it's still unsettled, when
   * it will be at the latest, as long as Koios answers (ms): no other mix
   * from the account is built meanwhile, or the account could pay for one
   * twice (independent review L5). It's only looked for, never sent again:
   * its mix stopped.
   */
  private publicUnsettled(network: NetworkName): Promise<number | undefined> {
    return this.inTurn(`public.${network}`, () => this.publicUnsettledNow(network));
  }

  /** publicUnsettled, in the account's turn. */
  private async publicUnsettledNow(network: NetworkName): Promise<number | undefined> {
    // One whose progress is gone ends first (cuts): only a mix that ended is settled here, never one still being
    // sent, whose first transaction's mark goes with its send (chainSent).
    await this.cuts(network);
    const c = (await this.read(network)).chains.find((r) => r.session === undefined && r.maybe && r.ended);
    const m = c?.maybe;
    if (!c || !m) return this.keptUnsettled(network);
    const by = m.at + SPENT_KEEP_MS;
    const how = await this.lookFor(network, m);
    if (!how) return by;
    const what = c.deposit === m.txHash ? t("lj.step.deposit") : t("lj.step.transaction", { number: m.index + 1, total: c.total });
    const lead = m.unanswered
      ? t("lj.lead.unanswered", { what })
      : wasCut(c)
        ? t("lj.lead.cut", { what })
        : t("lj.lead.stopped", { what });
    const why = {
      in: t("lj.why.in", { lead }),
      spent: t("lj.why.spent", { lead }),
      never: t("lj.why.never", { lead }),
    }[how];
    await this.update(network, (s) => {
      const r = s.chains.find((x) => x.id === c.id);
      if (r?.maybe?.txHash !== m.txHash) return;
      delete r.maybe;
      r.stopped = why;
      if (how === "in") r.sent = Math.max(r.sent, m.index + 1);
    });
    const { wallet, session } = this.deps;
    const key = SESSION_LOVEJOIN_SENDING + network;
    await wallet.withKeys(async () => {
      const p = await session.get<SendingPublic>(key);
      if (p?.txs?.at(-1)?.txHash !== c.id || p.maybe === undefined) return;
      delete p.maybe;
      p.stopped = why;
      if (how === "in") p.next = Math.max(p.next, m.index + 1);
      await session.set(key, p);
    });
    // Nothing of it can land later: what it held goes, as a stopped mix's does.
    await this.reserving(network, (kept) => {
      if (kept[chainOwner()] && kept[chainOwner()]!.until === undefined) delete kept[chainOwner()];
    });
    return undefined;
  }

  /**
   * Where transaction `m` of a mix from the public account, which may have
   * gone through, stands (publicUnsettled): on chain, it went ("in"); not,
   * and a UTxO it spends is spent now, it can't go anymore, whether it did or
   * not ("spent"); unseen as long as the wallet holds what it spends
   * (SPENT_KEEP_MS), it never went ("never"). Undefined while it's still
   * unsettled, or Koios didn't answer: looked for again next time. A trap in the read of its pools for the feed it's
   * looked for on (watchOf) is handed on (1.6.0's release review, L3).
   */
  private async lookFor(network: NetworkName, m: KeptMaybe): Promise<"in" | "spent" | "never" | undefined> {
    const koios = this.deps.koios(network);
    const seen = await this.onChain(network, [m.txHash], [m.from ?? m.at]).then((on) => (on.has(m.txHash) ? 1 : null), unlessTrap(undefined));
    if (seen === undefined) return undefined;
    if (seen !== null) return "in";
    const rows = (await koios.utxoInfo(m.inputs).catch(() => undefined)) as Array<KoiosUtxo & { is_spent?: boolean }> | undefined;
    if (!rows) return undefined;
    if (rows.some((r) => r.is_spent)) return "spent";
    return this.deps.now() >= m.at + SPENT_KEEP_MS ? "never" : undefined;
  }

  /** What Remove wallet kept of a mix from the public account that may have gone through (keepOnReset), if this phrase opens it. */
  private async keptMaybe(network: NetworkName): Promise<KeptMaybe | undefined> {
    try {
      const m = await this.deps.store.get<KeptMaybe | null>(keptMaybeName(network));
      return m?.txHash ? m : undefined;
    } catch (e) {
      // One that won't open was another wallet's (adoptKept).
      if (e instanceof UnreadableRecordError) return undefined;
      throw e;
    }
  }

  /**
   * After the same phrase was restored here: what Remove wallet kept of a
   * mix from the public account whose transaction may have gone through
   * (keepOnReset) is looked for as publicUnsettled looks, and goes once it's
   * settled. Returns, while it isn't, when it will be at the latest: no
   * other mix from the account is built meanwhile, or the account could pay
   * for one twice (final review F1).
   */
  private async keptUnsettled(network: NetworkName): Promise<number | undefined> {
    const name = keptMaybeName(network);
    const nonce = await this.deps.store.sealedAs(name);
    const m = await this.keptMaybe(network);
    if (!m || nonce === undefined) return undefined;
    if (!(await this.lookFor(network, m))) return m.at + SPENT_KEEP_MS;
    // Only the one looked for: never one kept since.
    await this.deps.store.removeIf(name, nonce);
    return undefined;
  }

  /**
   * Whether a mix from the public account stopped at a transaction that may
   * have gone through, unsettled yet, or Remove wallet kept one: Remove
   * wallet says so first (final review F1). No Koios request.
   */
  async publicMaybe(network: NetworkName): Promise<boolean> {
    if (!this.available(network)) return false;
    await this.cuts(network);
    if ((await this.read(network)).chains.some((r) => r.session === undefined && r.maybe && r.ended)) return true;
    return (await this.keptMaybe(network)) !== undefined;
  }

  /**
   * Just before Remove wallet deletes the Lovejoin records: a mix from the
   * public account whose transaction may have gone through, unsettled yet,
   * is kept, sealed, on its own (KeptMaybe), as a payment that may is: the
   * same phrase restored here looks for it before another mix from the
   * account is built, and another phrase's wallet deletes it (adoptKept,
   * final review F1). Unlocked only: Forgot password can't read it.
   */
  async keepOnReset(networks: NetworkName[]): Promise<void> {
    for (const network of networks) {
      const chains = await this.read(network).then((s) => s.chains, () => []);
      const m = chains.filter((r) => r.session === undefined && r.maybe).at(-1)?.maybe;
      const kept: KeptMaybe | undefined = m && { txHash: m.txHash, inputs: m.inputs, at: m.at, ...(m.from !== undefined ? { from: m.from } : {}) };
      if (kept) await this.deps.store.set(keptMaybeName(network), kept).catch(() => undefined);
    }
  }

  /**
   * After a wallet is made or restored: what Remove wallet kept of a mix
   * from the public account (keepOnReset) stays if this phrase opens it, and
   * is looked for; one it can't open was another wallet's, and goes (final
   * review F1).
   */
  async adoptKept(networks: NetworkName[]): Promise<void> {
    for (const network of networks) {
      await this.deps.store.get(keptMaybeName(network)).catch(async (e: unknown) => {
        if (e instanceof UnreadableRecordError) await this.deps.store.remove(keptMaybeName(network));
      });
    }
  }

  /**
   * Marks each chain recorded as being sent whose progress is gone as
   * stopped: a lock, a closed browser or an update wiped it partway, and
   * nothing sends the rest (CHAIN_CUT()); or, whose progress says it stopped,
   * with its reason. No Koios request.
   */
  async cuts(network: NetworkName): Promise<void> {
    const { wallet, session, now } = this.deps;
    const live = (await this.read(network)).chains.filter((c) => !c.ended);
    if (!live.length) return;
    const stopped = new Map<string, { why: string; cut?: true }>();
    for (const c of live) {
      // Its progress is being put where it waits (recordChain): not cut.
      if (this.starting.has(c.id)) continue;
      const progress = await wallet.withKeys(() => session.get<ChainProgress & { stopped?: string }>(c.progress));
      // Another chain's in its place is this one's gone too.
      if (progress?.txs?.at(-1)?.txHash !== c.id) stopped.set(c.id, { why: CHAIN_CUT(), cut: true });
      else if (progress.stopped) stopped.set(c.id, { why: progress.stopped });
    }
    if (!stopped.size) return;
    const at = now();
    await this.update(network, (s) => {
      for (const c of s.chains) {
        const end = stopped.get(c.id);
        if (end === undefined || c.ended) continue;
        c.stopped = end.why;
        if (end.cut) c.cut = true;
        c.ended = at;
        unscheduleUnfinished(s, c);
      }
    });
  }

  /** Whether a chain of the wallet's is being sent (recorded, and neither all sent nor stopped). Remove wallet says so first. */
  async chainsSending(network: NetworkName): Promise<boolean> {
    await this.cuts(network);
    return (await this.read(network)).chains.some((c) => !c.ended);
  }

  /**
   * Whether a chain of the wallet's being sent still puts boxes in or mixes them (mixing): what a withdraw waits for.
   * Not one whose collateral's mix alone waits for giveme.my, a day at most, which chainsSending still counts (1.6.0's
   * release review, x-scenarios-lj#1).
   */
  private async chainsMixing(network: NetworkName): Promise<boolean> {
    await this.cuts(network);
    return (await this.read(network)).chains.some(mixing);
  }

  /**
   * Whether a mix from the public account is being sent (a chain with no session): what a switch between public
   * accounts waits for, as its watch follows that account. Never a private session's chain, its collateral's mix
   * waiting for giveme.my a day at most: its one-time keys sign it, the Seedelf key's register takes what it pays, and
   * neither depends on the public account (1.6.0's release review, gap-1#0).
   */
  async publicChainsSending(network: NetworkName): Promise<boolean> {
    await this.cuts(network);
    return (await this.read(network)).chains.some((c) => !c.ended && c.session === undefined);
  }

  /**
   * The wallet's boxes, as its recorded chains leave them: not mixed yet (a
   * chain that ended left them so; one being sent is still mixing its own),
   * or free to come back. `owned` leaves out what a sent transaction of the
   * wallet's spends; `listed` doesn't. A record that ended long enough ago
   * and holds no box in the listing anymore goes, and Home's count of boxes
   * not mixed yet follows. A box only hidden by a spend that may never land
   * keeps its record (final review lovejoin-1). A box not mixed yet that no
   * record counted before (a mix of it a node dropped) loses its due time
   * here, never one a box that can come back needs. A record that goes
   * leaves its leaves still listed behind, and each goes once its box has
   * moved or come back (privacy review §3.6).
   *
   * A box no record accounts for, when more boxes could come back than there
   * are due times (a restore), is held as not mixed yet when a deposit made
   * it (`deposits`), or while Koios hasn't said what did (`unsure`, listed
   * last): found. So are the boxes of `force`, which Bring one back now is
   * about to choose from, asked of in the same request; one of those Koios
   * can't say of (`untold`) isn't free either, and isn't counted for Home.
   *
   * `owned` and `listed` are every pool's of `pools`, each box named by its
   * pool, and each pool's are counted against its own due times. A box a
   * Bootstrap holds (`bootstrap`) isn't free, nor counted as not mixed yet
   * (bootstrapOf). With nothing of the wallet's being sent, the list of
   * mixes is squared up with what each pool holds (squareUp).
   */
  private async sortOut(
    network: NetworkName,
    owned: OutRef[],
    listed: OutRef[],
    force: OutRef[] = [],
    pools: string[] = [CLASSIC],
    old: Set<string> = new Set(),
  ): Promise<{
    unmixed: OutRef[];
    free: OutRef[];
    unsure: OutRef[];
    deposits: OutRef[];
    untold: OutRef[];
    bootstrap: OutRef[];
    someoneElse: OutRef[];
  }> {
    const now = this.deps.now();
    // What made a box, judged against the accounts the wallet knows now (chunk 51, gap-g6#2), and a deposit's kept
    // without its inputs asked about once more (e1a#1), but in a retired pool, where every box comes back whatever made
    // it: one never asked again comes back as a box of unknown making (withdrawOne; chunk 51, l2time#3).
    await this.rejudge(network, owned.filter((b) => !old.has(poolOf(b))));
    const before = await this.read(network);
    const { chains } = before;
    const found = await this.found(network, owned, listed, before, force, pools, old);
    // In a retired pool (`old`) nothing waits for Mix my boxes again, which it refuses, nor for a Bootstrap's hold: its
    // boxes all come back, mixed or not, withdraw being all it does (the owner, 2026-11-06: "no mixing in retired pools
    // withdraw only. period"). Only a chain's box still being sent is held there.
    const waits = (b: OutRef) => !old.has(poolOf(b));
    const [unsure, untold] = [found.unsure.filter(waits), found.untold.filter(waits)];
    const deposits = depositsOf(before, owned, found.origins).filter(waits);
    // Of those, the ones someone else, or another device, put in under the wallet's key: held as the others are, and
    // counted apart, so Home doesn't flag them (chunk 51, e1a#1).
    const someoneElse = (await this.someoneElses(network, before, owned, found.origins)).filter(waits);
    const bootstrap = bootstrapOf(before, owned).filter(waits);
    const unmixed = [...unmixedOf(chains.filter((c) => c.ended), owned).filter(waits), ...deposits, ...unsure];
    const sending = unmixedOf(chains.filter((c) => !c.ended), owned);
    const held = new Set([...sending, ...unmixed, ...untold, ...bootstrap].map(ref));
    const free = owned.filter((b) => !held.has(ref(b)));
    const there = new Set(listed.map(ref));
    const listedTxs = new Set(listed.map((b) => b.txHash));
    await this.update(network, (s) => {
      // A chain whose last box this read lists is in (landedBy): its boxes are no longer taken to be on their way (mayLand).
      const landed = landedBy(listed, now);
      for (const c of s.chains) if (landed(c)) c.landed = true;
      for (const c of s.chains) {
        if (c.ended) {
          for (const p of pools.filter((x) => !old.has(x))) {
            unschedule(s, c, unmixedOf([c], inPool(owned, p)).length - unscheduledOf(c, p), inPool(free, p).length, p);
          }
        }
        // What a stopped chain still leaves to mix, as this read finds it: once its boxes were found, and none
        // is left the wallet's, the pages stop showing it (shown). Found counts what's listed, spent or not.
        if (c.ended && c.stopped) {
          c.left = unmixedOf([c], owned).length;
          if (unmixedOf([c], listed).length) c.found = true;
        }
      }
      // Kept while its boxes haven't waited its own delay's least, too: the withdraws read that from it (ripeAt).
      const keep = (c: ChainRecord) =>
        !c.ended || now - c.ended < RECORD_KEEP_MS || unmixedOf([c], listed).length > 0 || now < ownWaitAt(c);
      // A chain that stopped before any of it was known sent, whose record goes now with no box of it listed, put no
      // box in: its mix is over. Not sooner: a deposit Koios didn't answer may have gone in all the same, and a
      // listing that's behind may not show it yet, while a Bootstrap's would be let go (bootstrapOf).
      for (const e of entries(s)) {
        // A Bootstrap's is the rule below's: it knows a deposit a watch saw land (`found`), which a record saying
        // nothing was sent can't, and waits for every pool it put boxes in to be read (34g's last review, WORKER-1).
        if (e.bootstrap) continue;
        const c = s.chains.find((r) => r.id === e.id);
        if (!c?.ended || c.sent !== 0 || c.maybe || keep(c)) continue;
        const its = new Set(makers(c));
        if ([...listedTxs].some((tx) => its.has(tx))) continue;
        for (const share of e.shares) share.back = Math.max(0, share.boxes - (share.moved ?? 0));
      }
      // A Bootstrap whose deposit a read listed went in (MixEntry `found`). One whose record goes now, every pool it
      // put boxes in read and none of its boxes ever listed, never landed: a deposit Koios took that no block took,
      // or a rollback. It held the wallet's other boxes in its place, those no record accounts for, for good: it lets
      // go, as a chain that never went does (1.6.0's release review, STATE-5). Not sooner, for the same reasons, nor
      // while its deposit may still have gone through (`maybe`).
      for (const e of entries(s)) {
        if (!e.bootstrap) continue;
        // An entry made before it kept its deposit keeps it now, while its chain's record still has it: a private
        // Bootstrap's id is its return's, and with the record gone it would hold nothing (STATE-1's last gap).
        const fromRecord = e.deposit ? undefined : s.chains.find((r) => r.id === e.id)?.deposit;
        if (fromRecord) e.deposit = fromRecord;
        if (listedTxs.has(depositOf(s, e))) e.found = true;
        if (e.found) continue;
        const c = s.chains.find((r) => r.id === e.id);
        if (!c?.ended || c.maybe || keep(c) || !e.shares.every((x) => pools.includes(poolOf(x)))) continue;
        for (const share of e.shares) share.back = Math.max(0, share.boxes - (share.moved ?? 0));
      }
      // Each with whose chain it was, a public one's account too (ownerOf), and, apart, those a mix of it made: a box
      // a mix moved, which a Bootstrap's or a seed's leaves, its deposit's own boxes, are not (mixedBoxOf; chunk 51,
      // l2rank#3, l2still#2).
      const goes = s.chains.filter((c) => !keep(c));
      const gone = goes.flatMap((c) => c.leaves.map((l) => [ref(l), ownerOf(c)] as const));
      const leaves = Object.entries({ ...s.leaves, ...Object.fromEntries(gone) }).filter(([r]) => there.has(r));
      if (leaves.length) s.leaves = Object.fromEntries(leaves);
      else delete s.leaves;
      const mixedGone = goes.flatMap((c) => c.leaves.filter((l) => mixesOf(c).includes(l.txHash)).map(ref));
      const mixedLeaves = [...new Set([...(s.mixedLeaves ?? []), ...mixedGone])].filter((r) => s.leaves?.[r] !== undefined);
      if (mixedLeaves.length) s.mixedLeaves = mixedLeaves;
      else delete s.mixedLeaves;
      // A deposit no mix followed, a seed's or a Bootstrap's, keeps whose it was, a public account's or a private
      // session's: its boxes still there tie that account, or that session, on their way back, whatever their mix's
      // count says by then (depositAccountOf, depositSessionOf; 316#1, and chunk 51, l2rank#3, for a session's). It
      // goes as what made a box does, once no read has listed a box there for a while. One an open entry names, its
      // record gone already, every write keeps before its change (keepOpenDepositors; chunk 51, l2still#2, l3time#2).
      for (const c of s.chains) {
        if (keep(c) || !c.deposit || c.mixes.length) continue;
        (s.depositors ??= {})[c.deposit] ??= depositor(c.session, c.account, now);
      }
      const depositors = Object.entries(s.depositors ?? {}).flatMap(([tx, d]): Array<[string, NonNullable<Schedule["depositors"]>[string]]> =>
        listedTxs.has(tx) ? [[tx, { ...d, seen: now }]] : now - d.seen < RECORD_KEEP_MS ? [[tx, d]] : [],
      );
      if (depositors.length) s.depositors = Object.fromEntries(depositors);
      else delete s.depositors;
      // A chain the one built in its place carries (carriedOf) keeps that on its own record (ChainRecord `restBack`)
      // before the other's goes: a chain built in its place may record no delay of its own (a site's session has none
      // approved, nor a mix's from before chunk 51's w3#1), so its record may go hours before the one it carries, kept
      // for Settings' delay's least, which would read as stopped partway again (1.6.0's gate, last-5's first low).
      const carried = carriedOf(s);
      for (const c of s.chains) if (keep(c) && !c.restBack && carried(c)) c.restBack = true;
      s.chains = s.chains.filter(keep);
      // What made a box no record accounts for goes once no read has listed a box it made for a while.
      const origins = Object.entries(s.origins ?? {}).flatMap(([tx, o]): Array<[string, Origin]> =>
        listedTxs.has(tx) ? [[tx, { ...o, seen: now }]] : now - o.seen < RECORD_KEEP_MS ? [[tx, o]] : [],
      );
      if (origins.length) s.origins = Object.fromEntries(origins);
      else delete s.origins;
      // So does a transaction Koios is still asked of; one it has said of since goes at once.
      const asking = Object.entries(s.asking ?? {}).flatMap(([tx, seen]): Array<[string, number]> =>
        s.origins?.[tx] ? [] : listedTxs.has(tx) ? [[tx, now]] : now - seen < RECORD_KEEP_MS ? [[tx, seen]] : [],
      );
      if (asking.length) s.asking = Object.fromEntries(asking);
      else delete s.asking;
      // A box counted back goes from the record once a read of its pool doesn't list it: a withdraw of it is on chain.
      const counted = Object.entries(s.counted ?? {}).filter(([r, c]) => there.has(r) || !pools.includes(c.pool));
      if (counted.length) s.counted = Object.fromEntries(counted);
      else delete s.counted;
      for (const p of pools) {
        const counts: Pick<PoolSchedule, "notMixed" | "unsure" | "someoneElse"> = p === CLASSIC ? s : ((s.pools ??= {})[p] ??= { due: [] });
        const [notMixed, doubt, theirs] = [inPool(unmixed, p).length, inPool(unsure, p).length, inPool(someoneElse, p).length];
        // The classic pool's count is kept even at none, as 1.5.0 kept it.
        if (notMixed || p === CLASSIC) counts.notMixed = notMixed;
        else delete counts.notMixed;
        if (doubt) counts.unsure = doubt;
        else delete counts.unsure;
        if (theirs) counts.someoneElse = theirs;
        else delete counts.someoneElse;
      }
      if (!s.chains.some((c) => !c.ended) && !s.withdrawing) for (const p of pools) squareUp(s, p, inPool(listed, p), now);
      // A sealed copy this read read and found nothing of the wallet's in goes: the read that names it ends with the
      // boxes (fix round two's last review, R3-1). Nothing of it listed, due, not mixed yet, unsure or held; no mix of
      // the wallet's out there, no chain's record naming it, and no withdraw from it that may still have gone through.
      // A read that failed never gets here, and one that didn't read the pool leaves it.
      if (s.copies?.length) {
        const left = s.copies.filter((r) => {
          const id = this.verifiedPool(network, r, true)?.id;
          return !id || !pools.includes(id) || stillIn(s, id, listed);
        });
        if (left.length) s.copies = left;
        else delete s.copies;
      }
    });
    return { unmixed, free, unsure, deposits, untold, bootstrap, someoneElse };
  }

  /**
   * What made the boxes of `owned` that no record of the wallet's accounts
   * for (Origin), by transaction, as `s` keeps it; and the boxes of those
   * Koios hasn't said of (`unsure`). Only when more of the boxes could come
   * back than `s` has due times for (moreThanDue): that's a restore (Remove
   * wallet, Forgot password, another browser or device), whose chain records
   * are gone. A wallet in its steady state has a due time for each box that
   * can come back, boxes other people's mixes moved since included, and asks
   * Koios nothing (independent review M14). The transactions that made the
   * boxes with none kept are read (tx_info, with their inputs), in one
   * request, each only once: in the network's turn, so runs and pages at once
   * ask once, and what Koios says is kept, sealed, by the transaction. One
   * Koios doesn't answer for, or doesn't know, is kept as still asked of
   * (`asking`): its boxes are held, and it's asked of again at each later
   * pool read, however many due times there are by then, until Koios says.
   * The boxes of `force` with none kept, those Bring one back now may take,
   * are asked of too, in the same request, whatever the count says. One of
   * those alone Koios can't say of is returned apart (`untold`), and isn't
   * kept as still asked of: the pool reads go by their count.
   */
  private async found(
    network: NetworkName,
    owned: OutRef[],
    listed: OutRef[],
    s: Schedule,
    force: OutRef[] = [],
    pools: string[] = [CLASSIC],
    old: Set<string> = new Set(),
  ): Promise<{ origins: Record<string, Origin>; unsure: OutRef[]; untold: OutRef[] }> {
    const kept = s.origins ?? {};
    const known = recorded(s);
    const unknown = owned.filter((b) => !known(b) && !kept[b.txHash]);
    // Due times left over from something else never let a box Koios hasn't answered for go unasked, and free. Each
    // pool's boxes against its own due times.
    const counted = pools.flatMap((p) => {
      const theirs = inPool(unknown, p);
      return moreThanDue(s, inPool(owned, p), inPool(listed, p), p, old.has(p)) ? theirs : theirs.filter((b) => s.asking?.[b.txHash] !== undefined);
    });
    const holding = new Set(counted.map((b) => b.txHash));
    const forced = new Set(force.map(ref));
    const ask = unknown.filter((b) => holding.has(b.txHash) || forced.has(ref(b)));
    if (!ask.length) return { origins: kept, unsure: [], untold: [] };
    const origins = await this.lookUp(network, ask, holding);
    const silent = ask.filter((b) => !origins[b.txHash]);
    return { origins, unsure: silent.filter((b) => holding.has(b.txHash)), untold: silent.filter((b) => !holding.has(b.txHash)) };
  }

  /**
   * What made each box of `boxes` that no record of the wallet's accounts for
   * and Koios hasn't said of yet, asked of now, whatever the pool reads'
   * count says (moreThanDue): before the wallet takes one into a mix again
   * from the private balance, or brings one back by itself (independent
   * review M14). In one request, each transaction once. One Koios can't say
   * of is returned (`untold`), never taken, and isn't kept as still asked
   * of: the pool reads go by their count, and a wallet in its steady state
   * holds nothing for it.
   */
  private async made(network: NetworkName, boxes: OutRef[]): Promise<{ origins: Record<string, Origin>; untold: OutRef[] }> {
    await this.rejudge(network, boxes);
    const s = await this.read(network);
    const known = knownOf(s);
    const ask = boxes.filter((b) => !known(b));
    if (!ask.length) return { origins: s.origins ?? {}, untold: [] };
    const origins = await this.lookUp(network, ask, new Set());
    return { origins, untold: ask.filter((b) => !origins[b.txHash]) };
  }

  /**
   * Asks Koios what made the boxes of `ask` (madeBy), each transaction once,
   * those it said of before left out: in the network's turn, so runs and
   * pages at once ask once, and what it says is kept, sealed, by the
   * transaction (`origins`). Those of `holding` it doesn't answer for, or
   * doesn't know, are kept as still asked of (`asking`, found). Returns what
   * Koios has said, by transaction, then.
   */
  private lookUp(network: NetworkName, ask: OutRef[], holding: Set<string>): Promise<Record<string, Origin>> {
    return this.inTurn(`origins.${network}`, async () => {
      // The phrase whose boxes these are, pinned before Koios is asked: what it says goes into that phrase's record
      // alone (chunk 51, r2time#2).
      const pin = phrasePin();
      await this.deps.wallet.withKeys(pin);
      const was = await this.read(network);
      const said = was.origins ?? {};
      const asked = [...new Set(ask.map((b) => b.txHash))].filter((tx) => !said[tx]);
      // What the private index listed says who made each box it covered: a box of a pool read from Koios is
      // Koios's to say (a transaction that made boxes in both, Koios's too).
      const p = this.provenance.get(network);
      const covered = (pool: string) => (pool === CLASSIC ? p?.classic === true : p?.fed.has(pool) === true);
      const koios = new Set(ask.filter((b) => !covered(poolOf(b))).map((b) => b.txHash));
      const told = asked.length ? await this.madeBy(network, asked, koios) : new Map<string, Told>();
      const at = this.deps.now();
      const fresh = Object.fromEntries([...told].map(([tx, o]) => [tx, { ...o, seen: at }]));
      const silent = asked.filter((tx) => !told.has(tx) && holding.has(tx));
      if (told.size || silent.some((tx) => was.asking?.[tx] === undefined)) {
        await this.update(network, (x) => {
          if (told.size) x.origins = { ...x.origins, ...fresh };
          const asking = { ...x.asking };
          for (const tx of told.keys()) delete asking[tx];
          for (const tx of silent) asking[tx] ??= at;
          if (Object.keys(asking).length) x.asking = asking;
          else delete x.asking;
        }, pin);
      }
      return { ...said, ...fresh };
    });
  }

  /**
   * What made each of `txHashes`, as its inputs say (inputsOf: the private
   * index's pool listing, or Koios's tx_info): a mix, when one sat at
   * Lovejoin's mix_box; a public account, and which, when one was under one
   * of its payment keys (accountKeys), whichever
   * account is active: a restore opens on account 0, and the answer is kept.
   * Only a payment key says so: anyone can pay from an address of their own
   * payment key and an account's stake key, without the account's signature,
   * as activity.ts's accountMatcher says. An input that carries an account's
   * stake key under a payment key the wallet doesn't know has that account's
   * keys looked for further (fartherKeys): an address of the account's past
   * those known, before a balance reading found it. Those Koios doesn't know
   * are left out, and those of a request it doesn't answer and of every one
   * after it: each is asked of again at a later read, and what came back
   * before it is kept.
   */
  private async madeBy(network: NetworkName, txHashes: string[], koios: Set<string>): Promise<Map<string, Told>> {
    const mixBox = NETWORKS[network].lovejoin?.mixBox;
    const told = new Map<string, Told>();
    const spent = await this.inputsOf(network, txHashes, koios);
    if (!mixBox || !spent.length) return told;
    // Each token pool's mix_box too: a mix in that pool made its boxes there (Origin `mixedIn`).
    const pools = (await this.readSet(network)).filter((p) => p.id !== CLASSIC);
    const scripts = new Set([mixBox, ...pools.map((p) => p.mixBox)]);
    const { indexes, accounts } = await this.accountKeys(network);
    // Once for each transaction Koios says the making of: what it says is kept (lookUp).
    await this.fartherIn(accounts, spent.flatMap(([, keys]) => keys), scripts);
    for (const [tx_hash, keys] of spent) {
      const account = whoseInputs(accounts, keys);
      const mixedIn = pools.filter((p) => keys.some((k) => k.cred === p.mixBox)).map((p) => p.id);
      // No account's: what to judge again against an account the wallet comes to know later (rejudge).
      const inputs = keys.filter((k) => (k.cred !== undefined && !scripts.has(k.cred)) || (k.cred === undefined && k.stake !== undefined));
      told.set(tx_hash, {
        mixed: keys.some((k) => k.cred === mixBox),
        ...(mixedIn.length ? { mixedIn } : {}),
        // Account 0's kept as 1.1.0 kept it: `public` alone.
        ...(account !== undefined ? { public: true as const, ...(account ? { account } : {}) } : { inputs, judged: indexes }),
      });
    }
    return told;
  }

  /**
   * The stake key alone never makes an input an account's: an input that carries an account's stake key under a payment
   * key the wallet doesn't know has that account's payment keys looked for further (fartherKeys), and those found go
   * into its keys (independent review M14). `scripts`: the mix_box hashes, which are no one's payment key.
   */
  private async fartherIn(accounts: AccountKeys[], inputs: InputKeys[], scripts: ReadonlySet<string>): Promise<void> {
    for (const a of accounts) {
      if (a.stake === undefined) continue;
      const unknown = new Set(
        inputs.flatMap(({ cred, stake }) => (cred !== undefined && !scripts.has(cred) && stake === a.stake && !a.payment.has(cred) ? [cred] : [])),
      );
      if (!unknown.size) continue;
      const found = await this.deps.wallet.withAccount(a.account, ({ cardano }) =>
        fartherKeys((role, i) => cardano.paymentKeyHash(role, i), unknown),
      );
      for (const key of found) a.payment.add(key);
    }
  }

  /**
   * Judges again, on the device, what made a box no public account was found among the inputs of (Origin `inputs`),
   * where the wallet knows an account now that it wasn't judged against (`judged`): an account added back by its number
   * after a restore, say, past the first MAX_PROBE, which accountKeys derives only once it's known. Kept as judged then,
   * that account's deposit's boxes read as the private balance's for good: Mix my boxes again took them, and a box
   * brought back recorded no tie (chunk 51, gap-g6#2). From the inputs it kept, asking nobody. One kept before origins
   * kept their inputs (no `judged`) was judged against the accounts known then, which no record names: where the wallet
   * knows an account past the first MAX_PROBE, which it may have missed, it's asked about once more, at the next pool
   * read (`asking`, found), its boxes held meanwhile, and kept with its inputs from then on. Its `public`, once found,
   * stays: an input under an account's payment key is that account's whatever else is known. In the turn lookUp asks
   * in, before a read takes what made a box (sortOut, made, Mix again from my public account). So is a deposit's kept
   * before then that made one of `boxes`, whatever accounts the wallet knows: whose deposit it was, a one-time
   * account's or someone else's, can't be told without its inputs (someoneElsesOf; chunk 51, e1a#1).
   */
  private rejudge(network: NetworkName, boxes: OutRef[] = []): Promise<void> {
    return this.inTurn(`origins.${network}`, async () => {
      const s = await this.read(network);
      const unnamed = Object.entries(s.origins ?? {}).filter(([, o]) => !o.public);
      if (!unnamed.length) return;
      const blind = new Set(depositsOf(s, boxes).filter((b) => s.origins?.[b.txHash]?.inputs === undefined).map((b) => b.txHash));
      const now = await this.accountIndexes();
      const missed = (o: Origin) => (o.judged ? now.some((i) => !o.judged!.includes(i)) : now.some((i) => i >= MAX_PROBE));
      const stale = unnamed.filter(([tx, o]) => missed(o) || blind.has(tx));
      if (!stale.length) return;
      const kept = stale.filter(([, o]) => o.judged !== undefined && o.inputs !== undefined);
      const again = new Set(stale.filter(([, o]) => o.judged === undefined || o.inputs === undefined).map(([tx]) => tx));
      const judged = new Map<string, number | undefined>();
      let against: number[] = now;
      if (kept.length) {
        const mixBox = NETWORKS[network].lovejoin?.mixBox;
        const scripts = new Set([...(mixBox ? [mixBox] : []), ...(await this.readSet(network)).map((p) => p.mixBox)]);
        const { indexes, accounts } = await this.accountKeys(network);
        against = indexes;
        await this.fartherIn(accounts, kept.flatMap(([, o]) => o.inputs!), scripts);
        for (const [tx, o] of kept) judged.set(tx, whoseInputs(accounts, o.inputs!));
      }
      const at = this.deps.now();
      await this.update(network, (x) => {
        const origins = { ...x.origins };
        for (const [tx, account] of judged) {
          const o = origins[tx];
          if (!o || o.public) continue;
          const { inputs, judged: _was, ...rest } = o;
          // Found now: as madeBy keeps an account's, its inputs no longer needed.
          origins[tx] = account === undefined ? { ...rest, inputs: inputs ?? [], judged: against } : { ...rest, public: true, ...(account ? { account } : {}) };
        }
        const asking = { ...x.asking };
        for (const tx of again) {
          if (!origins[tx] || origins[tx]!.public) continue;
          delete origins[tx];
          asking[tx] ??= at;
        }
        if (Object.keys(origins).length) x.origins = origins;
        else delete x.origins;
        if (Object.keys(asking).length) x.asking = asking;
        else delete x.asking;
      });
    });
  }

  /**
   * Each of `txHashes`' inputs, as their payment and stake keys: what the
   * private index's last pool listing said made each box (`provenance`),
   * asking nobody; or, for those of `koios` (their pool came from Koios), its
   * tx_info. A transaction the index's row has no inputs for (Kupo answered)
   * is left out, as one Koios doesn't answer for, and asked of again at the
   * next look.
   */
  private async inputsOf(
    network: NetworkName,
    txHashes: string[],
    askKoios: Set<string>,
  ): Promise<Array<readonly [string, Array<{ cred?: string; stake?: string }>]>> {
    const made = this.provenance.get(network)?.made;
    const listed = txHashes
      .filter((tx) => !askKoios.has(tx))
      .flatMap((tx) => {
        const inputs = made?.get(tx)?.inputs;
        if (!inputs?.length) return [];
        return [[tx, inputs.map(([cred, stake]) => ({ ...(cred ? { cred } : {}), ...(stake ? { stake } : {}) }))] as const];
      });
    const unlisted = txHashes.filter((tx) => askKoios.has(tx));
    if (!unlisted.length) return listed;
    // The data layer answers this for every box alike, from the pool's listing (above): asked about the wallet's own
    // boxes while its private part is down, it would learn which are the wallet's. So Koios alone is asked, as the
    // privacy policy says.
    const koios = this.deps.koios(network).koiosAlone();
    const rows: KoiosTxSpends[] = [];
    for (let i = 0; i < unlisted.length; i += TXS_PER_REQUEST) {
      try {
        rows.push(...(await koios.txSpends(unlisted.slice(i, i + TXS_PER_REQUEST))));
      } catch (e) {
        if (e instanceof KoiosError) break;
        throw e;
      }
    }
    const asked = new Set(unlisted);
    const read = rows.filter((r) => asked.has(r.tx_hash) && Array.isArray(r.inputs) && r.inputs.length > 0);
    return [...listed, ...read.map(({ tx_hash, inputs }) => [tx_hash, inputs!.map((i) => this.keysOf(i.payment_addr))] as const)];
  }

  /**
   * Each public account's keys as the wallet knows them (hex): its payment
   * keys, the first GAP_LIMIT of each chain, and the active account's that
   * the last balance reading found past them; and its stake key, which each
   * of its base addresses carries however far past them (madeBy looks further
   * for one of those). Every account the wallet knows, the active one, and the
   * first MAX_PROBE: a restore's look for accounts runs in the background, and
   * finds none used only on the other network. Derived on the device, as Make
   * public's own-account check is: no request.
   */
  private async accountKeys(network: NetworkName): Promise<{ indexes: number[]; accounts: AccountKeys[] }> {
    const { wallet, session, wasm } = this.deps;
    const net = network === "mainnet" ? wasm.Network.Mainnet : wasm.Network.Preprod;
    const { active, found } = await wallet.withKeys(async ({ account }) => ({
      active: account,
      found: (await session.get<AccountAddresses>(SESSION_ACCOUNT_ADDRESSES_PREFIX + network))?.keys ?? [],
    }));
    const indexes = await this.accountIndexes(active);
    const keys: AccountKeys[] = [];
    for (const index of indexes) {
      keys.push(
        await wallet.withAccount(index, ({ cardano, account }) => {
          const first = Array.from({ length: GAP_LIMIT }, (_, i) => [cardano.paymentKeyHash(0, i), cardano.paymentKeyHash(1, i)]).flat();
          const { stake } = this.keysOf({ bech32: cardano.stakeAddress(net) });
          const payment = new Set([...first, ...(account === active ? found : [])]);
          return { account, payment, ...(stake !== undefined ? { stake } : {}) };
        }),
      );
    }
    return { indexes, accounts: keys };
  }

  /**
   * The accounts accountKeys derives, by index, lowest first: the active one (`active`, read when not given), every one
   * the wallet knows, and the first MAX_PROBE. No key is derived.
   */
  private async accountIndexes(active?: number): Promise<number[]> {
    const current = active ?? (await this.deps.wallet.withKeys(({ account }) => account));
    const known = (await this.deps.knownAccounts?.().catch(() => [])) ?? [];
    return [...new Set([current, ...known, ...Array.from({ length: MAX_PROBE }, (_, i) => i)])].sort((a, b) => a - b);
  }

  /**
   * The phrase's one-time accounts' payment keys (hex, lower case), as a deposit's inputs name them, each with its
   * session index: every private session index the book knows (`sessionIndices`), and GAP_LIMIT past the highest, as a
   * restore's scan looks past the last one used. Derived on the device, asking nobody (chunk 51, e1a#1; which session's,
   * still#1).
   */
  private async oneTimeKeys(network: NetworkName): Promise<Map<string, number>> {
    const known = (await this.deps.sessionIndices?.(network).catch(() => [])) ?? [];
    const next = known.length ? Math.max(...known) + 1 : 0;
    const indices = [...new Set([...known, ...Array.from({ length: GAP_LIMIT }, (_, i) => next + i)])];
    return this.deps.wallet.withKeys((keys) => new Map(indices.map((i) => [keys.oneTime.keyHash(i).toLowerCase(), i] as const)));
  }

  /**
   * The boxes of `owned` someone else, or another device, put in under the wallet's key (someoneElsesOf), by what made
   * each as `origins` has it. The one-time accounts' keys are derived only where a deposit no record accounts for and
   * no public account paid is among them.
   */
  private async someoneElses(network: NetworkName, s: Schedule, owned: OutRef[], origins: Record<string, Origin> = s.origins ?? {}): Promise<OutRef[]> {
    if (!someoneElsesOf(s, owned, new Set(), origins).length) return [];
    return someoneElsesOf(s, owned, await this.oneTimeKeys(network), origins);
  }

  /**
   * An address's payment credential (hex), a key's or a script's: Koios's
   * `cred`, or the address's own (CIP-19), when Koios gives none; and the
   * stake key it carries: a base address's, or a reward address's. Neither
   * for a Byron address, or one that can't be read.
   */
  private keysOf(address: { bech32: string; cred?: string | null }): { cred?: string; stake?: string } {
    let hex = "";
    try {
      hex = this.deps.wasm.cip30Address(address.bech32);
    } catch (e) {
      if (isTrap(e)) throw e;
    }
    const kind = Number.parseInt(hex.slice(0, 1), 16);
    const own = kind < 8 ? hex.slice(2, 58) : "";
    const cred = typeof address.cred === "string" ? address.cred : address.cred === null || own.length !== 56 ? undefined : own;
    const stake = kind === 0 || kind === 1 ? hex.slice(58, 114) : kind === 14 ? hex.slice(2, 58) : "";
    return { ...(cred !== undefined ? { cred } : {}), ...(stake.length === 56 ? { stake } : {}) };
  }

  /** The wallet's boxes a chain of its, built or being sent, will spend: none of them is withdrawn. */
  private async reservedBoxes(network: NetworkName): Promise<Set<string>> {
    const { wallet, session, now } = this.deps;
    return (await wallet.withKeys(() => reservedSet(session, network, { now: now() }))).inputs;
  }

  /**
   * The wallet's boxes in every pool it reads (a pool read), when they're
   * due, which aren't mixed yet, and its chains not all sent: being sent, or
   * stopped partway. A box found with no due time (a restore) gets one here,
   * once Koios said a mix made it (found, independent review M14). The
   * classic pool's figures where 1.5.0 had them; each token pool's under
   * `pools`.
   */
  async status(network: NetworkName): Promise<LovejoinStatus> {
    if (!this.available(network)) return { available: false, boxes: [], others: 0, floor: 0, lovelace: "0", due: [], notMixed: [], fromPublic: [], chains: [] };
    await this.cuts(network);
    const { reads, owned, listed } = await this.ours(network);
    const pools = reads.map((r) => r.pool.id);
    const { unmixed, free: back, unsure, deposits, bootstrap, someoneElse } = await this.sortOut(network, owned, listed, [], pools, retiredOf(reads));
    await this.scheduleFound(network, back, pools);
    const schedule = await this.read(network);
    // What a new mix draws from, as fits counts it: the device's own reservations, no request.
    const reserved = await this.reservedBoxes(network);
    const active = await this.deps.wallet.withKeys((keys) => keys.account);
    const floor = NETWORKS[network].lovejoin?.poolFloor ?? 0;
    const view = ({ pool, owned: mine, others }: PoolRead) => {
      const p = pool.id;
      // Every public account's boxes stay out of the private balance's mixes; another account's are its own to mix
      // again, never this one's (publicAgainBuild).
      const publicBoxes = fromPublic(mine, schedule);
      const otherAccounts = publicBoxes.flatMap((b) => {
        const account = accountOf(originOf(b, schedule))!;
        return account === active ? [] : [{ ...b, account }];
      });
      const held = inPool(bootstrap, p);
      const its = (boxes: OutRef[]) => inPool(boxes, p);
      // Its boxes a chain built and kept for Send will spend: the worker takes none of them back meanwhile, so the
      // escape hatch's question counts only the others, as the worker picks among them (chunk 51, gap-g2#2).
      const taken = mine.filter((b) => reserved.has(ref(b)));
      return {
        boxes: mine,
        // What the floor counts, and the floor itself: the page offers to seed
        // the pool when it's short, without waiting for a mix to be refused.
        others: others.length,
        // And what a mix could draw from, so the page says whether one fits before Review (chunk 23's second
        // review, LJ-1).
        free: free(others, reserved).length,
        floor,
        lovelace: (BigInt(mine.length) * pool.lovelace).toString(),
        due: [...dueIn(schedule, p)].sort((a, b) => a - b),
        notMixed: its(unmixed),
        ...(its(unsure).length ? { unsure: its(unsure) } : {}),
        ...(its(deposits).length ? { deposits: its(deposits) } : {}),
        // Of those, the ones someone else, or another device, put in under the wallet's key (chunk 51, e1a#1).
        ...(its(someoneElse).length ? { someoneElse: its(someoneElse) } : {}),
        fromPublic: publicBoxes,
        ...(otherAccounts.length ? { otherAccounts } : {}),
        ...(held.length ? { bootstrap: held } : {}),
        ...(taken.length ? { reserved: taken } : {}),
      };
    };
    const [classic, ...tokens] = reads;
    // A token pool whose boxes can't pay their own way back today (chunk 34's escape hatch): said, so the page offers
    // Bring one back where the wallet has some, and warns before a new box goes in, where it has some or not (the
    // owner's call 34). One request for the parameters, made whenever a token pool is read, the wallet's boxes there
    // or not: asked only by wallets that held one, it told whoever answers which do (1.6.0's release review, PRIV-4).
    const params = tokens.length ? await this.deps.koios(network).epochParams().catch(() => undefined) : undefined;
    const stuck = (r: PoolRead) => (params ? this.cantComeBack(network, r.pool, params) : undefined);
    // And one whose boxes come back but can't then pay out part of themselves on their own, under S0d's least: said
    // too, where nothing worse is, as the wallet uses it as any pool (chunk 51, gap-g5#1). From the same measure.
    const partShort = (r: PoolRead) => !!params && this.cantPayPart(network, r.pool, params);
    // Whether each takes a new box, the wallet's boxes there or not, from the same parameters: the page turns Mix and
    // Bootstrap off and says why, before Review (1.6.0's release review, MONEY-3): below a box's minimum, or a copy.
    // Measured once an epoch.
    const unusable = (r: PoolRead): LovejoinUnusable | undefined => {
      // A copy's why needs no parameters (MERGED-1), nor a retired pool's, which refuses mixing again too (chunk 44).
      const why = r.pool.copy || isRetired(r.pool) || params ? this.usableNow(network, r.pool, params) : undefined;
      if (!why) return undefined;
      if (why === "retired") return { why };
      // And in a copy, why mixing again its boxes is refused too, as the worker refuses it (againBoxes): a copy alone
      // doesn't, the pool's other reasons do (fix round two's last review, R3-2). Nothing more for any other pool.
      const again = r.pool.copy && params ? this.usableNow(network, r.pool, params, true) : undefined;
      return again === "belowMinimum" ? { why, again } : { why };
    };
    // A copy is listed only where the wallet has something in it: a box, one due, held or not mixed yet, or a mix,
    // chain or withdraw of its own still out there (stillIn, as a sealed copy is kept read for). One it has nothing in
    // is read, as every pool handed over is, and never offered: only the earliest launch of its values is (decision
    // 30; the merged fixes' review, MERGED-1). So is a retired pool, withdraw-only (chunk 44, the owner's call 1).
    const listedHere = (r: PoolRead) => !(r.pool.copy || isRetired(r.pool)) || stillIn(schedule, r.pool.id, r.listed);
    // What the hub says of each pool beside the read (chunk 34's 34f): its crowd, its launch, and whether this wallet
    // started it; and the starts no look has found yet. From the device alone.
    const facts = await this.deps.facts?.(network).catch(() => undefined);
    const crowdOf = (id: string) => facts?.crowds?.get(id === CLASSIC ? "classic" : id);
    const launched = schedule.launches ?? [];
    // A start no look has found within a day never will be (a copy that lost the race, a rollback): no longer said
    // to be on its way (34f's review, 11).
    const started = launched
      .filter((l) => !reads.some((r) => r.pool.id === l.id) && this.deps.now() - l.at < STARTED_SAID_MS)
      .map((l) => ({ id: l.id, txHash: l.txHash, at: l.at }));
    const classicCrowd = crowdOf(CLASSIC);
    return {
      available: true,
      ...view(classic!),
      // Retired, for good (chunk 44): the screens list it only while the wallet has something there.
      unusable: { why: "retired" },
      // Whether a chain's pools are retired, from this read's pools: no other read of them.
      chains: await this.rows(schedule, async () => reads.map((r) => r.pool)),
      ...(classicCrowd ? { crowd: classicCrowd } : {}),
      ...(started.length ? { started } : {}),
      ...(tokens.some(listedHere)
        ? {
            pools: tokens.filter(listedHere).map((r) => {
              const v = view(r);
              const token = r.pool.token;
              // Whether it takes a box first: its measure answers whether a box comes back too (L4).
              const notUsable = unusable(r);
              const cantComeBack = stuck(r);
              const crowd = crowdOf(r.pool.id);
              const launch = facts?.launches.get(r.pool.id);
              return {
                id: r.pool.id,
                ...(r.pool.version ? { version: r.pool.version } : {}),
                box: { lovelace: r.pool.lovelace.toString(), ...(token ? { token } : {}) },
                ...v,
                ...(token ? { token: { ...token, quantity: (BigInt(token.quantity) * BigInt(v.boxes.length)).toString() } } : {}),
                ...(cantComeBack ? { cantComeBack } : partShort(r) ? { cantPayPart: true as const } : {}),
                ...(notUsable ? { unusable: notUsable } : {}),
                ...(crowd ? { crowd } : {}),
                ...(launch ? { launch } : {}),
                ...(launched.some((l) => l.id === r.pool.id) ? { mine: true as const } : {}),
              };
            }),
          }
        : {}),
    };
  }

  /**
   * The wallet's chains not all sent, as status lists them, read again from
   * the device alone: no Koios request, so the Lovejoin page asks every few
   * seconds while one is being sent. A chain all sent, or stopped, since the
   * page read the pool then leaves its row, or says so, rather than listing
   * transactions the wallet no longer holds (1.3.0's release review, C28).
   */
  async chains(network: NetworkName): Promise<LovejoinChainView[]> {
    if (!this.available(network)) return [];
    await this.cuts(network);
    // The read set as discovery last kept it, asking nobody, and only where a row needs it: this is read every few
    // seconds while a chain is sent.
    return this.rows(await this.read(network), () => this.readSet(network, true).catch(unlessTrap([] as LovejoinPool[])));
  }

  /**
   * Every mix in the list, oldest first, from the device alone: its boxes in
   * each pool and how many are back, and its chain while the wallet keeps its
   * record (chunk 34's session 1, 5). A record 1.5.0 kept has its chains'
   * entries made here too, to be kept at the next change (entries).
   */
  async mixes(network: NetworkName): Promise<LovejoinMixView[]> {
    if (!this.available(network)) return [];
    await this.cuts(network);
    const schedule = await this.read(network);
    const carried = carriedOf(schedule);
    return entries(schedule)
      .filter(open)
      .sort((a, b) => a.at - b.at)
      // Its deposit is the hold's to know (bootstrapOf), not the page's; so is whether a read found it (STATE-5).
      .map(({ deposit: _deposit, found: _found, ...e }) => {
        const c = schedule.chains.find((r) => r.id === e.id);
        // Its session's return brought its rest back: done, as it is, not stopped (carriedOf; 1.6.0's gate, LIVE-1).
        const done = !!c && (!!c.done || carried(c));
        return {
          ...e,
          shares: e.shares.map((x) => ({ ...(x.pool ? { pool: x.pool } : {}), boxes: x.boxes, back: x.back ?? 0, moved: x.moved ?? 0 })),
          ...(c
            ? {
                chain: {
                  total: c.total,
                  sent: c.sent,
                  ...(done ? { done: true as const } : {}),
                  ...(c.stopped && !done ? { stopped: c.stopped } : {}),
                  ...(c.maybe && c.ended ? { maybeSent: true as const } : {}),
                  ...(c.width ? { width: c.width } : {}),
                },
              }
            : {}),
        };
      });
  }

  /**
   * Keeps, sealed, that the wallet started pool `launch.id` (chunk 34's 34d), with its values, its set and the hash its
   * review showed: for the hub, and for two checks in lovejoin-launch.ts. A start of the same values on the same set
   * before a look finds this one says so on its review (startedBefore; 1.8.0's release review, pr363#0), and Send asked
   * again for a review whose start went without the certificate says it went already (submit's `reviewed`; 1.6.0's
   * release review, 318-worker#1, R3-29). Pruning these, or dropping `box`, `version` or `reviewed`, turns them off.
   * The pool itself is read from once discovery finds it, as every wallet's is.
   */
  async recordLaunch(network: NetworkName, launch: Omit<LaunchRecord, "at">): Promise<void> {
    const at = this.deps.now();
    await this.update(network, (s) => {
      s.launches = [...(s.launches ?? []).filter((l) => l.txHash !== launch.txHash), { ...launch, at }];
    });
  }

  /** The pools the wallet started on `network`, oldest first, from the device alone. */
  async launches(network: NetworkName): Promise<LaunchRecord[]> {
    if (!this.available(network)) return [];
    return [...((await this.read(network)).launches ?? [])].sort((a, b) => a.at - b.at);
  }

  /**
   * Clears mixes `ids` from the hub's Your mixes (the owner's test of 1.6.0: "a clear button … or clear all that
   * clears all not in flight mixes"): a mark on each entry, which the list alone reads. Its boxes, due times, hold and
   * chain go on as before, and Activity keeps its transactions. One whose chain is still being sent isn't cleared.
   */
  async clearMixes(network: NetworkName, ids: string[]): Promise<void> {
    if (!this.available(network) || !ids.length) return;
    // A chain a lock or a restart cut reads as stopped first, as the list read it (mixes).
    await this.cuts(network);
    const asked = new Set(ids);
    await this.update(network, (s) => {
      for (const e of entries(s)) {
        if (!asked.has(e.id)) continue;
        const chain = s.chains.find((c) => c.id === e.id);
        if (chain && !chain.done && !chain.stopped) continue;
        e.cleared = true;
      }
    });
  }

  /**
   * Bring them all back, for pool `pool`'s Bootstraps (chunk 34's round
   * three, 24): their boxes are no longer held, and come back by themselves
   * as any box does, one a run, at random delays, never in one transaction.
   */
  async releaseBootstrap(network: NetworkName, pool: string): Promise<void> {
    if (!this.available(network)) return;
    await this.update(network, (s) => {
      for (const e of entries(s)) if (e.bootstrap && outIn(e, pool) > 0) e.released = true;
    });
  }

  /**
   * A watch saw `txHash` on chain: Home's of a mix from the public account (pending.ts), or a session's of its chain
   * (sessions.ts). Where it's a Bootstrap's deposit, the Bootstrap went in (MixEntry `found`), as a pool read listing a
   * box there would say: so it's never closed as never landed, though other people's mixes moved all its boxes before
   * a read listed one there, and its hold goes on (the merged fixes' review, MERGED-5). Only an entry nothing ever saw
   * is closed so. Where it's a chain's last transaction that makes a box (a Bootstrap's or a seed's deposit), the chain
   * is in (ChainRecord `landed`), its boxes no longer on their way, however they moved since (1.6.0's release review,
   * 321-lj-worker#0). Nothing is written for any other transaction.
   */
  async landedDeposit(network: NetworkName, txHash: string): Promise<void> {
    if (!this.available(network)) return;
    const its = (s: Schedule, e: MixEntry) => !!e.bootstrap && !e.found && depositOf(s, e) === txHash;
    const lands = (c: ChainRecord) => !c.landed && makers(c).at(-1) === txHash;
    const was = await this.read(network);
    if (!entries(was).some((e) => its(was, e)) && !was.chains.some(lands)) return;
    await this.update(network, (s) => {
      for (const e of entries(s)) if (its(s, e)) e.found = true;
      for (const c of s.chains) if (lands(c)) c.landed = true;
    });
  }

  /**
   * The rows the Lovejoin page lists for schedule `s`'s chains: those it shows (shown), each one's transactions while
   * it's sent. One stopped partway whose every pool is retired says so (`retired`): nothing mixes its boxes again there,
   * and a 1.7 chain stopped partway in the classic pool said Mix my boxes again mixes the boxes it didn't, which is
   * refused there (1.8.0's release review, W8). Retired: the classic pool, or a pool the read set has (`set`, asked only
   * for a token pool's chain stopped partway) that isn't on v2's scripts; one it lacks is left undecided, so said as
   * before.
   */
  private async rows(s: Schedule, set: () => Promise<LovejoinPool[]>): Promise<LovejoinChainView[]> {
    const carried = carriedOf(s);
    const listed = s.chains.filter((c) => shown(c, carried));
    const read = listed.some((c) => c.stopped && poolsOf(c).some((p) => p !== CLASSIC)) ? await set() : [];
    const old = (p: string) => p === CLASSIC || read.some((q) => q.id === p && isRetired(q));
    return Promise.all(
      listed.map(async (c) => {
        const txs = await this.chainTxs(c);
        const pools = poolsOf(c);
        return {
          ...(c.session !== undefined ? { session: c.session } : {}),
          boxes: c.boxes,
          total: c.total,
          sent: c.sent,
          at: c.at,
          ...(c.stopped ? { stopped: c.stopped } : {}),
          ...(c.maybe && c.ended ? { maybeSent: true as const } : {}),
          ...(c.width ? { width: c.width } : {}),
          ...(c.stopped && pools.length && pools.every(old) ? { retired: true as const } : {}),
          ...(txs ? { txs } : {}),
        };
      }),
    );
  }

  /**
   * Whether `txHash` is a transaction of one of the wallet's chains on
   * `network` its schedule still records (its deposit, a mix, or its last):
   * from the device alone. Transaction details asks it of a hash it no longer
   * holds, which a chain's list read earlier, or its review, named
   * (tx-view.ts).
   */
  async inChain(network: NetworkName, txHash: string): Promise<boolean> {
    if (!this.available(network)) return false;
    const wanted = txHash.trim().toLowerCase();
    return (await this.read(network)).chains.some((c) => c.id === wanted || makers(c).includes(wanted));
  }

  /**
   * A chain's transactions while it's being sent, from where it waits
   * (`progress`), for its row on the Lovejoin page: each one's kind, and
   * whether it's on chain, sent and not seen yet, being sent, or not sent
   * yet (chainTxsOf). None once it's all sent (its progress is gone), nor
   * once it's stopped (a session's progress is dropped as it stops; a
   * public mix's stays until its next mix or a lock, and is left out here),
   * nor while locked. The same record is what Transaction details
   * reads each from (tx-view.ts).
   */
  private async chainTxs(c: ChainRecord): Promise<LovejoinChainTx[] | undefined> {
    if (c.stopped) return undefined;
    const { wallet, session } = this.deps;
    const progress = await wallet.withKeys(() => session.get<ChainProgress>(c.progress)).catch(() => undefined);
    // Where a session's chain waits holds its newest: one of an older chain of that session isn't this one's.
    if (!progress?.txs?.length || progress.txs.at(-1)!.txHash !== c.id) return undefined;
    return chainTxsOf(progress);
  }

  /**
   * The boxes on their way back, from the schedule alone: one due time per
   * box that can come back by itself, kept to the pool's count at each scan
   * (a box a chain left not mixed yet has none: unschedule); how many
   * weren't mixed yet at the last one; and how many chains stopped partway.
   * No Koios request, so Home can ask whenever it shows. The classic pool's
   * where 1.5.0 had them; each token pool's with something there under
   * `pools`, valued as the read set has it. And each pool's boxes a
   * Bootstrap holds (`bootstrap`), which have no due time.
   */
  async held(network: NetworkName): Promise<LovejoinHeld> {
    if (!this.available(network)) return { boxes: 0, lovelace: "0", next: null, notMixed: 0, stopped: 0 };
    await this.cuts(network);
    const schedule = await this.read(network);
    const { due, chains, notMixed, unsure, someoneElse } = schedule;
    const carried = carriedOf(schedule);
    // What each pool's open Bootstraps hold, as many as their entries still have out there (bootstrapOf), from the
    // list of mixes alone: no due time, so Home's figures left them out, and the private balance dropped with nothing
    // said where it went. Home shows them apart (chunk 34's D2; 1.6.0's release review, MONEY-4).
    const holding = (schedule.mixes ?? []).filter((e) => e.bootstrap && !e.released);
    const heldIn = (p: string) => holding.reduce((n, e) => n + outIn(e, p), 0);
    const tokens = [
      ...new Set([...Object.keys(schedule.pools ?? {}), ...holding.flatMap((e) => e.shares.map(poolOf).filter((p) => p !== CLASSIC && heldIn(p) > 0))]),
    ].sort();
    // Discovery's kept pools, asking nobody: Home polls this every 20 s (1.6.0's release review, PRIV-4).
    const known = tokens.length ? await this.readSet(network, true) : [];
    const pools = tokens.flatMap((id) => {
      const times = dueIn(schedule, id);
      const counts = countsIn(schedule, id);
      const bootstrap = heldIn(id);
      if (!times.length && !counts.notMixed && !counts.unsure && !bootstrap) return [];
      const pool = known.find((p) => p.id === id);
      const token = pool?.token;
      return [
        {
          id,
          boxes: times.length,
          lovelace: pool ? (BigInt(times.length) * pool.lovelace).toString() : "0",
          ...(token ? { token: { ...token, quantity: (BigInt(token.quantity) * BigInt(times.length)).toString() } } : {}),
          next: times.length ? Math.min(...times) : null,
          notMixed: counts.notMixed,
          ...(counts.unsure ? { unsure: counts.unsure } : {}),
          ...(counts.someoneElse ? { someoneElse: counts.someoneElse } : {}),
          ...(bootstrap ? { bootstrap } : {}),
          ...(pool ? { box: { lovelace: pool.lovelace.toString(), ...(token ? { token } : {}) } } : {}),
          // Not read this time (retiredIds' undecided) is marked so too: Settings then never says the retired pools'
          // run left nothing of the wallet's in them while a box may be in one (doneOf; 1.8.0's release review, R3).
          ...(!pool || isRetired(pool) ? { retired: true as const } : {}),
        },
      ];
    });
    const classicHeld = heldIn(CLASSIC);
    return {
      boxes: due.length,
      lovelace: (BigInt(due.length) * LOVEJOIN_DENOM).toString(),
      next: due.length ? Math.min(...due) : null,
      notMixed: notMixed ?? 0,
      ...(unsure ? { unsure } : {}),
      ...(someoneElse ? { someoneElse } : {}),
      stopped: chains.filter((c) => c.stopped && shown(c, carried)).length,
      ...(classicHeld ? { bootstrap: classicHeld } : {}),
      ...(pools.length ? { pools } : {}),
      ...(schedule.bringing ? { bringing: bringingView(schedule.bringing) } : {}),
      ...(schedule.bringStopped ? { bringStopped: { ...schedule.bringStopped } } : {}),
    };
  }

  /**
   * Whether a box is on its way back on `network`, in any pool: one due, or
   * a withdraw that may have gone through, looked for and sent again only by
   * the alarm's runs, under a new withdraw's rules (independent review M11).
   * No Koios request.
   */
  async returning(network: NetworkName): Promise<boolean> {
    if (!this.available(network)) return false;
    await this.cuts(network);
    const schedule = await this.read(network);
    return (
      everyDue(schedule).length > 0 ||
      !!schedule.withdrawing ||
      (!!schedule.bringing && !schedule.bringing.stopped) ||
      schedule.recheck !== undefined
    );
  }

  /**
   * Withdraws a box that's due, one a run. `unlock` (the run as the wallet
   * unlocks) reads the pool even when nothing is due yet, on a network where
   * the wallet has something open in Lovejoin, so its boxes' due times follow
   * the pool; and sends nothing. Each box due by then waits a fresh draw
   * (privacy review §3.1), made by the first run after the unlock, this one
   * or another (unlockDraws). `since`: when the run began, so nothing goes
   * back in a run that sent anything else, or that began before the unlock.
   * One run at a time.
   */
  withdrawDue(network: NetworkName, unlock = false, since?: number): Promise<PendingTx[]> {
    if (!this.available(network)) return Promise.resolve([]);
    return this.inTurn(`withdraw.${network}`, () => this.withdrawDueNow(network, unlock, since));
  }

  private async withdrawDueNow(network: NetworkName, unlock: boolean, since: number | undefined): Promise<PendingTx[]> {
    // A withdraw a lock kept although it never went goes first, its due time back, so the unlock's draw takes that too.
    await this.dropRefused(network);
    // The first run on 1.8.0 that finds the wallet's boxes in a retired pool asks for them back, once (chunk 44).
    await this.retireOnce(network);
    // Bring every box back now, asked in Settings: none of the waits below, from the unlock's run on.
    const asked = (await this.read(network)).bringing;
    if (asked && !asked.stopped) return this.bringAllBackNow(network, asked);
    // The unlock's fresh draws come first, before any Koios read: a read that
    // fails can't leave a box due to go at the next run (independent review L10).
    const unlocked = await this.unlockDraws(network);
    // A run that began before this unlock (the wallet locked and unlocked
    // while it went on) is the unlock's from here: it sends nothing (L11).
    if (since !== undefined && since < unlocked) unlock = true;
    // A chain mixing them again spends them: they wait until it's sent.
    if (await this.deps.mixingAgain?.(network)) return [];
    // A chain being sent is still putting boxes in and mixing them: none comes back meanwhile. Not one whose
    // collateral's mix alone waits for giveme.my, a day at most (tailWaits; 1.6.0's release review, x-scenarios-lj#1).
    if (await this.chainsMixing(network)) return [];
    // Nor while the last withdraw may still be on its way: two a minute apart say they're one owner's.
    if (await this.settleWithdrawing(network, { unlock, since, unlocked })) return [];
    const now = this.deps.now();
    const before = await this.read(network);
    // Only a network with something of the wallet's open in Lovejoin reads its pool at unlock (privacy review §2.18).
    const notMixed = scheduledPools(before).some((p) => countsIn(before, p).notMixed > 0);
    const open = everyDue(before).length > 0 || before.chains.length > 0 || notMixed;
    // And the read owed (`recheck`): Stop's, its withdraws' boxes free again by then, and retireOnce's, at once.
    const recheck = before.recheck !== undefined && before.recheck <= now;
    if (!(unlock && open) && !recheck && !everyDue(before).some((d) => d.at <= now)) return [];
    const scheduled = new Set(before.chains.filter((c) => c.scheduled).map((c) => c.id));
    const { reads, owned, listed } = await this.ours(network);
    const pools = reads.map((r) => r.pool.id);
    // A box a chain of the wallet's made and hadn't finished mixing never
    // comes back by itself: it waits, not mixed yet, for Mix my boxes again;
    // after a restore, one a deposit made too, or one Koios hasn't said of (M14).
    // Nor one a Bootstrap holds.
    const { free: back } = await this.sortOut(network, owned, listed, [], pools, retiredOf(reads));
    // A box with no due time (a restore, a mix made it) gets one; a due time with no box
    // (withdrawn by hand, or a chain that didn't go through) goes, counted
    // from the schedule as it is then, not as it was read. A chain recorded
    // since the pool read, or whose deposit set its boxes' times since, has
    // boxes the read can't have found: nothing is dropped then, and no box
    // goes back while it's sent (independent review L29). Nor while one all
    // sent may still be landing, its last mixes in the mempool (mayLand,
    // 1.6.0's release review, 321-lj-worker#0). A box held while
    // Koios can't say what made it (a restore) can't come back meanwhile:
    // one due time it had goes too, drawn afresh once Koios says, so no due
    // time no box takes has the pool read every minute (M14). Each pool read
    // to its own boxes; one not read keeps its due times.
    await this.scheduleFound(network, back, pools);
    let sending = false;
    await this.update(network, (s) => {
      sending = s.chains.some((c) => mixing(c) || (c.scheduled && !scheduled.has(c.id)) || mayLand(c, now));
      if (!sending) for (const p of pools) setDue(s, p, [...dueIn(s, p)].sort((a, b) => a - b).slice(0, inPool(back, p).length));
      // Read: a box Stop's recheck was for has its due time now, unless one a withdraw of Bring every box back went for
      // (`counted`) is still listed and held as spent. A read owed sooner (retireOnce's) may come first, and that box,
      // its withdraw dropped by a node, takes its due time only once it's free: the read comes again then. Deleted,
      // nothing read the pools again, and the box never came back by itself (1.8.0's review of its fixes, r2-critic#0).
      if (s.recheck !== undefined && s.recheck <= now) {
        const unspentByUs = new Set(owned.map(ref));
        const unconfirmed = listed.filter((b) => !unspentByUs.has(ref(b)));
        if (unconfirmed.some((b) => s.counted?.[ref(b)] !== undefined)) s.recheck = now + SPENT_KEEP_MS;
        else delete s.recheck;
      }
    });
    const random = this.deps.random ?? secureRandom;
    // The unlock's run sends nothing (unlockDraws drew each box due's wait): it reads the pool, so due times follow it.
    if (unlock || sending) return [];
    const schedule = await this.read(network);
    // Every pool's that was read, in time, the classic pool's first at a tie: one box a run, whichever pool it's in.
    const kept = everyDue(schedule)
      .filter((d) => pools.includes(d.pool))
      .sort((a, b) => a.at - b.at);

    // One box a run. Boxes due together (the wallet stayed locked through
    // their delays) would otherwise go back to back, and a burst of withdraws
    // says they're one owner's: the others each wait a fresh delay of
    // WITHDRAW_SPREAD_MS from now, drawn on its own, and the alarm takes them
    // as they come due while the wallet is unlocked.
    const ready = kept.filter((d) => d.at <= now);
    const [first] = ready;
    if (first === undefined) return [];
    const { at: time, pool } = first;
    const read = reads.find((r) => r.pool.id === pool);
    if (!read) return [];
    // A token pool whose boxes can't pay their own way back today (chunk 34's escape hatch): its box waits
    // STUCK_WAIT_MS and a fresh spread, rather than be built and refused every minute. Nothing pays for it by itself:
    // the page offers Bring one back, paid from the private balance or the public account (withdrawNow's `paid`, the
    // owner's call 36). One request, for its parameters, which the withdraw uses too.
    const params = pool === CLASSIC ? undefined : await this.deps.koios(network).epochParams();
    if (params && this.cantComeBack(network, read.pool, params)) {
      await this.update(network, (s) => moveDue(s, time, now + STUCK_WAIT_MS + within(WITHDRAW_SPREAD_MS, random), undefined, pool));
      return [];
    }
    // Never a box a chain of the wallet's will spend, and in backOrder's turn.
    const reserved = await this.reservedBoxes(network);
    const rows = new Map(reads.flatMap((r) => r.rows).map((u) => [outpoint(u), u]));
    const [least] = delayHours((await this.settings()).delay);
    const candidates = free(inPool(back, pool), reserved);
    if (!candidates.length) return [];
    // Only a box that has waited its own chain's delay's least since that
    // chain went in: a swap approved to wait longer than Settings' delay now
    // keeps its wait, whichever chain's due time comes first, after someone
    // else's mix moved its box too (ripeAt, final review F9).
    const [box] = backOrder(
      candidates.filter((b) => ripeAt(b, schedule, rows) <= now),
      rows,
      ownLeaves(schedule),
      least,
      now,
    );
    // And only once it has waited the delay's least since a mix last moved
    // it: a box a mix moved minutes ago would say which mix it came from.
    // Until one has, the due time waits past the first that will, by a fresh
    // draw, so it isn't the very moment either.
    if (!box || waitedAt(box, rows, least) > now) {
      const earliest = Math.min(...candidates.map((b) => Math.max(waitedAt(b, rows, least), ripeAt(b, schedule, rows))));
      await this.update(network, (s) => moveDue(s, time, earliest + within(WITHDRAW_SPREAD_MS, random), undefined, pool));
      return [];
    }
    // Nor right after something else the wallet sent: in the same run (the
    // next takes it), or within QUIET_AFTER_SEND_MS, which pushes it a fresh
    // few minutes, a few times at most.
    const { sent, forgotten } = await this.deps.wallet.sends();
    if (since !== undefined && sent >= since) return [];
    const pushes = schedule.marks?.[time]?.pushes ?? 0;
    const push = quiet(now, sent, forgotten);
    if (push && pushes < QUIET_PUSHES) {
      const pushed = (m: DueMark) => {
        m.pushes = pushes + 1;
        if (push === "forgotten") delete m.unlock;
      };
      await this.update(network, (s) => moveDue(s, time, now + within(QUIET_PUSH_MS, random), pushed, pool));
      return [];
    }
    // Nor a box whose making no record of the wallet's accounts for and Koios hasn't said: it's asked of now, alone
    // (made, independent review M14). The pool read's count of boxes against due times can let one go unasked: a
    // chain's last mix a node dropped after it was all sent leaves its due time to a box a restore found, the box
    // that mix spent staying spent by it for hours, then held as not mixed yet; and the quiet after the chain's
    // sends is long over by the time one is due. A deposit's is held from then on (sortOut); one Koios can't say of
    // waits a fresh draw, and isn't taken meanwhile. Only a mix's answer lets it go: a deposit's kept since the
    // boxes were sorted out (Mix my boxes again pressed on the page asked meanwhile) holds it as well (mixedOf).
    // A retired pool's box comes back mixed or not (sortOut): what made it is no question there.
    if (!isRetired(read.pool) && !mixedOf(schedule)(box)) {
      const { origins, untold } = await this.made(network, [box]);
      if (untold.length) await this.update(network, (s) => moveDue(s, time, now + within(WITHDRAW_SPREAD_MS, random), undefined, pool));
      if (mixedFor(origins[box.txHash], pool) !== true) return [];
    }
    if (ready.length > 1) {
      // A fresh draw each, and a fresh start: a later unlock may draw it again.
      const fresh = (m: DueMark) => {
        delete m.unlock;
        delete m.pushes;
      };
      await this.update(network, (s) => {
        for (const d of ready.slice(1)) moveDue(s, d.at, now + within(WITHDRAW_SPREAD_MS, random), fresh, d.pool);
      });
    }
    try {
      // Its due time goes with it, sent or maybe sent (Withdrawing `due`).
      // As quiet as its check found the wallet: it isn't sent if anything else goes out meanwhile (x4#1).
      return [await this.withdrawOne(network, read, box, { unlocked, due: time, ...(params ? { params } : {}), quiet: sent })];
    } catch (e) {
      // A trap is handed on, so the wallet locks (runs.ts), never tried again on the broken instance (1.6.0's release
      // review, 314-wasm#0).
      if (isTrap(e)) throw e;
      // It never went: its due time is back, and it's tried again at the next unlock or alarm.
      return [];
    }
  }

  /**
   * Nothing goes back the moment the wallet unlocks: it's when the user is
   * about to act, and a site connected to the account sees it. Each box that
   * came due while it was locked, or comes due before the least of a fresh
   * wait would (independent review L13), waits a fresh draw inside the
   * stretch the unlock keeps it open, once: one drawn at an unlock before
   * (the wallet locked again first) goes at the next run instead. So does a
   * withdraw that may have gone through, before it's sent again (M11).
   * Drawn by whichever run gets here first after the unlock, the unlock's
   * own or one after it, from the sealed schedule alone: the unlock's run
   * failing on a Koios read, or coming after a run already under way, can't
   * skip it (L10). Returns the unlock.
   */
  private async unlockDraws(network: NetworkName): Promise<number> {
    const unlocked = await this.deps.wallet.unlockedAt();
    const before = await this.read(network);
    if (before.unlock === unlocked || (!everyDue(before).length && !before.withdrawing)) return unlocked;
    const lockAfter = await this.deps.preferences.lockAfterMs();
    const random = this.deps.random ?? secureRandom;
    const now = this.deps.now();
    await this.update(network, (s) => {
      if (s.unlock === unlocked) return;
      // Every pool's, the classic pool's first.
      for (const d of everyDue(s).filter((x) => x.at < now + UNLOCK_WAIT_MS[0] && !s.marks?.[x.at]?.unlock)) {
        moveDue(s, d.at, now + unlockWait(lockAfter, random), (m) => (m.unlock = true), d.pool);
      }
      const w = s.withdrawing;
      if (w && !w.unlock && Math.max(w.sentAt + CHAIN_RESEND_MS, w.waitUntil ?? 0) < now + UNLOCK_WAIT_MS[0]) {
        w.waitUntil = now + unlockWait(lockAfter, random);
        w.unlock = true;
      }
      s.unlock = unlocked;
    });
    return unlocked;
  }

  /**
   * Withdraws one of our boxes now, whatever its delay: `box`, or the one
   * that has waited longest. One not mixed yet only when asked `anyway`:
   * brought back, it ties where it went in to the private balance. Nor,
   * unless asked `anyway`, one whose making no record of the wallet's
   * accounts for and Koios hasn't said: it's asked of first, and one Koios
   * can't say of is refused (independent review M14). `pool`: with no `box`,
   * one of that pool's boxes (a pool's own page, chunk 34's 34f); none, any's.
   * `named`: the escape hatch's, the public account its question named as the
   * one whose box it takes; a pick that would tie one it didn't name is asked
   * again (AskAgainError), never sent (chunk 51, gap-g2#2).
   */
  withdrawNow(
    network: NetworkName,
    box?: OutRef,
    anyway = false,
    paid: boolean | "private" = false,
    pool?: string,
    named?: number,
  ): Promise<PendingTx> {
    return this.inTurn(`withdraw.${network}`, () => this.withdrawNowNow(network, box, anyway, paid, pool, named));
  }

  private async withdrawNowNow(
    network: NetworkName,
    box: OutRef | undefined,
    anyway: boolean,
    paid: boolean | "private",
    pool?: string,
    named?: number,
  ): Promise<PendingTx> {
    // The phrase it's pressed under, pinned before any network wait (its pool reads, giveme.my's witness, Koios's
    // submit): the wallet removed and another phrase restored meanwhile, none of it is kept, sent, written or watched
    // under that phrase (chunk 51, l3time#1). And the account on screen as it's pressed: the escape hatch's box is
    // picked for it (hatchOrder), and paid from the public account, it pays and signs, whatever account the wallet is
    // on by the build, and its landing reads that account again (r2time#1).
    const pin = phrasePin();
    const pressedOn = await this.deps.wallet.withKeys((keys) => {
      pin(keys);
      return paid ? keys.account : undefined;
    });
    if (await this.deps.mixingAgain?.(network)) {
      throw new Error(t("lj.mixingAgain"));
    }
    // Not for a chain whose collateral's mix alone waits for giveme.my: it spends no box this takes (x-scenarios-lj#1).
    if (await this.chainsMixing(network)) {
      throw new Error(t("lj.chainSending"));
    }
    if (await this.settleWithdrawing(network)) {
      throw new Error(t("lj.lastBoxMaybe"));
    }
    // Nor while a payment may still go through: Home's banner watches that one until it's settled (pending.ts).
    await settleMaybeSent(this.deps, network);
    const { reads, owned, listed } = await this.ours(network);
    const pools = reads.map((r) => r.pool.id);
    const old = retiredOf(reads);
    const reserved = await this.reservedBoxes(network);
    const [least] = delayHours((await this.settings()).delay);
    const rows = new Map(reads.flatMap((r) => r.rows).map((u) => [outpoint(u), u]));
    const before = await this.read(network);
    const known = knownOf(before);
    let chosen: OutRef | undefined;
    // A pool's own page brings back one of that pool's boxes; with none named, any pool's.
    const of = (boxes: OutRef[]) => (pool === undefined ? boxes : inPool(boxes, pool));
    // What made the box it may take, when no record of the wallet's accounts for it and Koios hasn't said, is asked
    // of now, in the pool read's request, whatever its count says (independent review M14): the box asked for, or
    // those ahead of the first whose making is known, in the order the pick below takes them: backOrder's, and paid
    // for, hatchOrder's. Asked of in backOrder's alone, a box no record names, which ties no account, that a mix moved
    // minutes ago went unasked behind another account's known box: the pick, which takes it first, had that one only,
    // and asked again at each press until it had waited the delay's least (chunk 51, time#2). `anyway`: the user's
    // call, taken as it is.
    let force: OutRef[] = [];
    if (box) {
      chosen = owned.find((b) => ref(b) === ref(box));
      if (!chosen) throw new Error(t("lj.boxGone"));
      if (reserved.has(ref(chosen))) throw new Error(t("lj.boxReserved"));
      if (!anyway && !known(chosen)) force = [chosen];
    } else {
      // Held but in a retired pool, whose boxes all come back (sortOut).
      const held = new Set([...notMixedYet(before, owned), ...bootstrapOf(before, owned)].filter((b) => !old.has(poolOf(b))).map(ref));
      const order = backOrder(free(of(owned).filter((b) => !held.has(ref(b))), reserved), rows, ownLeaves(before), least, this.deps.now());
      const ranked = paid && pressedOn !== undefined ? hatchOrder(order, before, pressedOn) : order;
      const first = ranked.findIndex(known);
      force = first < 0 ? ranked : ranked.slice(0, first);
    }
    const { unmixed, free: back, unsure, deposits, untold, bootstrap } = await this.sortOut(network, owned, listed, force, pools, old);
    // The box asked for.
    if (chosen) {
      // A box Koios hasn't said the making of may be a deposit's: after a restore, or where a count missed it (M14).
      if (!anyway && [...unsure, ...untold].some((b) => ref(b) === ref(chosen!))) {
        throw new Error(
          t("lj.privacy.boxUntold"),
        );
      }
      if (!anyway && unmixed.some((b) => ref(b) === ref(chosen!))) {
        // After a restore, one a deposit made: whose deposit, and why no mix followed it, the wallet can't know (M14).
        throw new Error(
          deposits.some((b) => ref(b) === ref(chosen!))
            ? t("lj.privacy.boxUnmixed")
            : t("lj.privacy.boxChainStopped"),
        );
      }
    } else {
      // One ahead Koios can't say of: none is taken in its place, which would bring back one backOrder puts after it.
      // A pool's page asks of its own boxes alone, and is told of them alone (34f's review, 6).
      if (of(untold).length) {
        throw new Error(
          t("lj.untoldSomeMixed"),
        );
      }
      // Only a box whose making is known now: a record accounts for it, or Koios said a mix made it. Never one
      // Koios said a deposit made, by an answer another lookup kept after the boxes were sorted out (mixedOf).
      const after = await this.read(network);
      const mixed = mixedOf(after);
      const order = backOrder(free(of(back), reserved).filter((b) => old.has(poolOf(b)) || mixed(b)), rows, ownLeaves(after), least, this.deps.now());
      // Paid for (the escape hatch): never another account's box where the account on screen's own, or one no public
      // account put in, is there to take (hatchOrder, R3-3). A box paying its own way ties no account to another.
      [chosen] = paid && pressedOn !== undefined ? hatchOrder(order, after, pressedOn) : order;
      if (!chosen) {
        // Mix my boxes again refuses while Koios hasn't said of a box (againBoxes): it's never "first" then. Those
        // known not to be mixed are said apart from those Koios hasn't said of, which may be (M14).
        const [unsureHere, unmixedHere] = [of(unsure), of(unmixed)];
        throw new Error(
          unsureHere.length && unsureHere.length === unmixedHere.length
            ? t("lj.untoldAllBack")
            : unsureHere.length
              ? t("lj.privacy.someUnmixed")
              : unmixedHere.length
                ? t("lj.privacy.allUnmixed")
                : // Boxes there all the same: a Bootstrap holds them, and they come back by hand alone (1.6.0's release
                  // review, UI-5), never "none of yours". Or a chain built and kept for Send will spend them (chunk 51,
                  // gap-g2#2's sibling).
                  of(bootstrap).length
                  ? t("lj.bootstrapHolds")
                  : of(owned).some((b) => reserved.has(ref(b)))
                    ? t("lj.boxReserved")
                    : t("lj.noneInPool"),
        );
      }
      // The escape hatch's backstop (chunk 51, gap-g2#2): paid for, its question names the account whose box it takes
      // where every box it can take is another account's (hatchAccountOf), from the page's own read. Another account's
      // box it didn't name, that read gone stale meanwhile (a review kept for Send holding the account's own), would tie
      // that account to what pays, after a question that never said so: nothing is sent, and the page asks again from a
      // fresh read, which names it. So where a box no record named, asked of above, was a deposit's or another
      // account's: the answer is kept, and that read holds it so (time#2).
      const whose = paid && pressedOn !== undefined ? accountOf(originOf(chosen, after)) : undefined;
      if (whose !== undefined && whose !== pressedOn && whose !== named) throw new AskAgainError(t("lj.boxReserved"));
    }
    // The earliest due time of its pool goes with a box that had one, sent or maybe sent (Withdrawing `due`). One a
    // Bootstrap held had none, and counts against that Bootstrap (countBack).
    const due = back.some((b) => ref(b) === ref(chosen!)) ? "earliest" : undefined;
    const held = bootstrap.some((b) => ref(b) === ref(chosen!));
    // Which Bootstrap held it, as this read finds it, never the pool's oldest by age (holderOf, 316#0).
    const holder = held ? holderOf(await this.read(network), owned, chosen) : undefined;
    const read = reads.find((r) => r.pool.id === poolOf(chosen!))!;
    // `paid`: the private balance (`"private"`, the page's default since the owner's call 36) or the public account
    // (`true`) pays (chunk 34's escape hatch), the user's call, said on the page with the tie it makes: a box that can't
    // pay its own way back comes back so. The account that pays is the one the wallet is on as it's pressed, from its
    // account's reading to its signature (`pressedOn`).
    const payer = paid === true ? pressedOn : undefined;
    const pending = await this.withdrawOne(network, read, chosen, {
      due,
      ...(held ? { bootstrap: true as const, ...(holder !== undefined ? { holder } : {}) } : {}),
      ...(paid ? { paid } : {}),
      ...(payer !== undefined ? { payer } : {}),
      pin,
    });
    // Home's banner watches it, as it does every send the user makes; the ones due by themselves stay out of it.
    // One the public account paid for spent the account too: its landing reads that account again (34d's review 9), and
    // only that one, while the wallet is on it: on another by then, asking Koios about the one on screen as the box lands
    // ties the two by timing (pending.ts paysAccounts; chunk 51, e5#2's sibling). A token pool's box goes into a Seedelf,
    // as settleWithdrawing looks for it: on the contract's feed, since the classic pool's never lists a token pool's
    // (1.6.0's release review, DATA-1).
    const watch = read.pool.id !== CLASSIC ? { watch: { feed: "contract" as const } } : {};
    await watchSent(this.deps, pending, { ...(payer !== undefined ? { paysAccounts: [payer] } : {}), ...watch, pin });
    return pending;
  }

  /**
   * Bring every box back now (Settings → Lovejoin; the owner's test of 1.6.0): every box of the wallet's in every
   * pool comes back from the next run on (bringAllBackNow), which the alarm keeps going until it's over; or, from a
   * pool's page, every box in `pool` alone (the owner, after: "on that pool mix page, something that allows that pool
   * specific"). Asked while one goes: every pool's widens a pool's, or the retired pools' (retireOnce), and a pool's is
   * in every pool's already, and in the retired pools' where it's retired; another pool's is refused, in words. Asked
   * after it stopped, it starts afresh. `retired`, with no `pool`: the retired pools' run asked again, Settings' Try
   * again once it stopped by itself. Asked as every pool's, it brought the v2 pools' boxes back too, back to back,
   * where its words say "the rest" (1.8.0's release review, R4). It widens a retired pool's that goes, and is refused,
   * in words, while a v2 pool's goes. Asked with no pool named, it looks first (lookSoon), as Lovejoin's page does as it
   * opens: with no data layer (preprod, Koios-only, the data layer down), a device that never kept a pool launched after
   * its head start, restored say, held the wallet's boxes there unseen until the page opened, and every pool's run passed
   * them over. Whatever is kept, at most once a REFRESH_MS a network while the worker runs (the throttle is in its
   * memory), a look that fails finding none, a trap handed on (1.8.0's release review, critic#2; 1.8.0's review of its
   * fixes, r2-worker#3 and r2-critic#2). A pool's page has looked already.
   */
  async bringAllBack(network: NetworkName, pool?: string, retired = false): Promise<void> {
    if (!this.available(network)) throw new Error(t("lj.notOnNetwork"));
    if (pool === undefined) await this.deps.lookSoon?.(network).catch(unlessTrap(undefined));
    const going = (b?: Bringing) => (b && !b.stopped ? b : undefined);
    const again = retired && pool === undefined;
    // A pool the read set lacks counts as no retired pool: the retired pools' run may not cover it (retiredIds, R3).
    const kind = pool !== undefined || again ? await this.retiredIds(network) : undefined;
    const old = (p: string) => kind?.(p) === true;
    const other = (b?: Bringing) => {
      const g = going(b);
      if (!g) return false;
      if (again) return g.pool !== undefined && !old(g.pool);
      if (pool === undefined) return false;
      return g.pool !== undefined ? g.pool !== pool : !!g.retired && !old(pool);
    };
    if (other((await this.read(network)).bringing)) throw new Error(t("lj.bringOtherPool"));
    await this.update(network, (s) => {
      const b = going(s.bringing);
      if (b) {
        if (again) {
          // Every pool's, or the retired pools', covers them already.
          if (b.pool !== undefined && old(b.pool)) {
            delete b.pool;
            b.retired = true;
          }
        } else if (pool === undefined) {
          delete b.pool;
          delete b.retired;
        }
        return;
      }
      s.bringing = { at: this.deps.now(), back: 0, ...(again ? { retired: true as const } : pool !== undefined ? { pool } : {}) };
      // A new run: the last one's Stop is said no more (Schedule `bringStopped`).
      delete s.bringStopped;
    });
    await this.deps.alarm?.start().catch(() => undefined);
  }

  /**
   * Stops Bring every box back now, or forgets that it stopped: the boxes left come back as before, each after its own
   * wait. One going is marked stopped, with how many it sent, so every page that saw it go says Stopped, not Done
   * (Schedule `bringStopped`; 1.6.0's release review, L2).
   */
  async stopBringingAllBack(network: NetworkName): Promise<void> {
    if (!this.available(network)) return;
    await this.update(network, (s) => {
      // A withdraw it sent that a node dropped leaves its box with no due time, held as spent until SPENT_KEEP_MS on:
      // the pools are read once then, so it gets one back (Schedule `recheck`; 1.6.0's release review, wlj-2's notes).
      // Never later than a read owed sooner: retireOnce's, at once, for the boxes the first unlock's run hadn't taken,
      // which have no due time either. Put two hours on, Home left them out till then. The read comes again while one
      // of the run's withdraws is held as spent (withdrawDueNow; 1.8.0's review of its fixes, r2-critic#0).
      if (s.bringing?.back) s.recheck = Math.min(s.recheck ?? Infinity, this.deps.now() + SPENT_KEEP_MS);
      const b = s.bringing;
      if (b && !b.stopped) {
        s.bringStopped = { back: b.back, ...(b.pool !== undefined ? { pool: b.pool } : b.retired ? { retired: true as const } : {}) };
      }
      delete s.bringing;
    });
  }

  /**
   * One run of Bring every box back now: every box of the wallet's in every pool it reads that was there when it was
   * asked (madeSince), mixed or not, a Bootstrap's held ones and those Koios hasn't said the making of too, each
   * withdrawn as soon as the last was taken (withdrawOne, as Bring one back now sends one), for BRING_RUN_MS at most.
   * None of a box's waits: its due time, an unlock's fresh draw, one a run, the quiet after the wallet's own send. A box
   * of a pool whose boxes can't pay their own way back is paid from the private balance (the owner's call 36). It
   * waits as Bring one back now does: while a chain is being sent or mixes boxes again (not one whose collateral's mix
   * alone waits for giveme.my: tailWaits), while a withdraw that may have gone through is looked for (sent again at
   * once, once due), and while a payment may still go through; and leaves a box a chain or a review of the wallet's
   * will spend to that, until it's spent or lapses, and a session's collateral's box to its mix while that mix waits or
   * may be built again, a day at most (tailBoxes). Each wait is said in a word (Bringing `waiting`, 321-lj-worker#1).
   * A box that doesn't go is passed over and its reason kept, but for a refusal every box would meet (refusesEvery),
   * which ends the run there; a run that sent nothing counts towards BRING_FAILED_RUNS, a wait never. A lock stops the
   * run, and the unlock's goes on. Over once a run finds none of those boxes left, and no chain of the wallet's all sent
   * may still be landing (mayLand, 321-lj-worker#0): its pools' due times and counts go then, as the next pool read
   * would have them, so Home says so at once; the boxes of a mix sent since keep theirs.
   */
  private async bringAllBackNow(network: NetworkName, asked: Bringing): Promise<PendingTx[]> {
    const { wallet, session, now } = this.deps;
    const scope = asked.pool;
    // The retired pools' alone (retireOnce): the pools this read finds that aren't on v2's scripts (chunk 44).
    // Waiting for something else now (that mix sent, say): said in a word of its own, in place of an older run's reason,
    // a mix kept for Send holding what's left, or the chain confirming its withdraws (1.6.0's release review,
    // 321-lj-worker#1). A wait is no run that sent nothing: it never counts towards BRING_FAILED_RUNS.
    const elsewhere = async (waiting: LovejoinBringWait): Promise<PendingTx[]> => {
      await this.bringSays(network, asked, (b) => {
        b.waiting = waiting;
        delete b.held;
        delete b.why;
        delete b.confirming;
        delete b.late;
      });
      return [];
    };
    if (await this.deps.mixingAgain?.(network)) return elsewhere("again");
    if (await this.chainsMixing(network)) return elsewhere("chain");
    if (await this.settleWithdrawing(network)) return elsewhere("withdraw");
    try {
      await settleMaybeSent(this.deps, network);
    } catch (e) {
      // A payment that may still go through: nothing goes beside it (pending.ts), and the run says so.
      if (e instanceof MaybeSentWait) return elsewhere("payment");
      throw e;
    }
    const unlocked = await wallet.unlockedAt();
    const locked = async () => (await wallet.unlockedAt().catch(() => undefined)) !== unlocked;
    // The chains whose boxes' due times were set before the pool read: one set since has boxes the read can't have
    // found, as withdrawDueNow keeps (independent review L29).
    const scheduled = new Set((await this.read(network)).chains.filter((c) => c.scheduled).map((c) => c.id));
    let found: Awaited<ReturnType<LovejoinService["ours"]>>;
    let reserved: Set<string>;
    try {
      found = await this.ours(network);
      reserved = await this.reservedBoxes(network);
    } catch (e) {
      // A pool read that failed is a run that sent nothing, and says why; a lock ends the run as it is. A trap is
      // handed on, so the wallet locks (runs.ts), never kept as the run's reason (1.6.0's release review, 314-wasm#0).
      if (isTrap(e)) throw e;
      if (!(await locked())) await this.bringNoted(network, 0, undefined, e instanceof Error ? e.message : String(e));
      return [];
    }
    const { reads, owned, listed } = found;
    const old = new Set(reads.filter((r) => isRetired(r.pool)).map((r) => r.pool.id));
    const covered = (p: string) => (scope !== undefined ? p === scope : !asked.retired || old.has(p));
    // One pool's, when it's asked from that pool's page; the retired pools', when the first run on 1.8.0 asked it.
    const inScope = (boxes: OutRef[]) => boxes.filter((b) => covered(poolOf(b)));
    const schedule = await this.read(network);
    // A chain all sent whose last box this read lists is in (landedBy), as a pool read through sortOut marks it: the
    // run's end no longer waits for it, though its box goes back, or moves, before the run reads again.
    const landed = landedBy(listed, now());
    if (schedule.chains.some(landed)) {
      await this.update(network, (s) => {
        for (const c of s.chains) if (landed(c)) c.landed = true;
      });
    }
    const rows = new Map(reads.flatMap((r) => r.rows).map((u) => [outpoint(u), u]));
    // What was there when it was asked, and of that, what no chain or review of the wallet's will spend. Nor a session's
    // collateral's box, left to its mix: while that mix waits for giveme.my, and once a lock or a refusal cut its chain
    // while its return may build the mix again (tailBoxes, as tailOf has it), a day at most. Brought back unmixed, it
    // would tie the session's collateral's deposit to the private balance (private by default; 1.6.0's release review,
    // the review's questions).
    const ours = inScope(owned).filter((b) => !madeSince(b, schedule, rows, asked.at));
    const tails = tailBoxes(schedule, now(), (p) => old.has(p), !ownsCollateral(await this.deps.preferences.get()));
    const takes = free(ours, reserved).filter((b) => !tails.has(ref(b)));
    const held = new Set(bootstrapOf(schedule, owned).map(ref));
    // A box a mix built and kept for Send holds (or a chain stopped at a transaction that may have gone through) was
    // there too: it waits for that to be sent or lapse, said as left and why, an older run's reason gone, rather than
    // end without it. One that lapses leaves it to the next run; one sent spends it, and its boxes keep their waits
    // (madeSince). A session's collateral's box alone, left to its mix, is said apart: that may take a day, and goes
    // whatever this does (x-scenarios-lj#1).
    if (!takes.length && ours.length) {
      const collateral = ours.every((b) => tails.has(ref(b)));
      await this.bringSays(network, asked, (b) => {
        b.left = ours.length;
        if (collateral) {
          b.waiting = "collateral";
          delete b.held;
        } else {
          b.held = true;
          delete b.waiting;
        }
        delete b.confirming;
        delete b.late;
        delete b.why;
      });
      return [];
    }
    // Its pools still list a box a withdraw of the wallet's spent: not on chain yet. Done means back. Only once it sent
    // one: another spend of the wallet's on its way says nothing of a run that sent none.
    const unspentByUs = new Set(owned.map(ref));
    const unconfirmed = inScope(listed).filter((b) => !unspentByUs.has(ref(b)));
    const confirming = unconfirmed.length;
    if (!takes.length && confirming && ((await this.read(network)).bringing?.back ?? 0) > 0) {
      // Late once the oldest of those spends, as the wallet keeps them (spent.ts), has waited BRING_LATE_MS: a node may
      // have dropped it, its box held as spent for two hours, and the page offers Stop (321-lj-worker#4).
      const at = now();
      const times = Object.values(await wallet.withKeys(() => spentAt(session, unconfirmed.map(ref), at)));
      const late = times.length > 0 && at - Math.min(...times) >= BRING_LATE_MS;
      await this.bringSays(network, asked, (b) => {
        b.left = 0;
        b.confirming = confirming;
        if (late) b.late = true;
        else delete b.late;
        delete b.held;
        delete b.waiting;
      });
      return [];
    }
    if (!takes.length) {
      // A chain of the wallet's all sent whose boxes may not be in their pools yet, its last mixes in the mempool
      // (mayLand): its boxes come once a read lists them, taken if it was there when this was asked, keeping their waits
      // if not. Never over before, nor saying none was left, nor dropping their due times, LANDING_MS at most
      // (1.6.0's release review, 321-lj-worker#0).
      if ((await this.read(network)).chains.some((c) => mayLand(c, now()))) return elsewhere("landing");
      await this.update(network, (s) => {
        // A chain recorded since the pool read, or whose deposit set its boxes' times since, or all sent since and not in
        // yet: a later run ends it.
        if (s.chains.some((c) => mixing(c) || (c.scheduled && !scheduled.has(c.id)) || mayLand(c, now()))) return;
        for (const { pool } of reads.filter((r) => covered(r.pool.id))) {
          // The boxes of a mix sent since it was asked, still there, keep as many due times, as a pool read keeps them.
          const since = inPool(inScope(owned), pool.id).length;
          setDue(s, pool.id, since ? [...dueIn(s, pool.id)].sort((a, b) => a - b).slice(0, since) : []);
          const counts: Pick<PoolSchedule, "notMixed" | "unsure" | "someoneElse"> | undefined = pool.id === CLASSIC ? s : s.pools?.[pool.id];
          delete counts?.notMixed;
          delete counts?.unsure;
          delete counts?.someoneElse;
        }
        delete s.bringing;
      });
      return [];
    }
    // One request for every withdraw's fees, and for which pools' boxes can't pay their own way back.
    let params: Awaited<ReturnType<ReturnType<LovejoinDeps["koios"]>["epochParams"]>>;
    try {
      params = await this.deps.koios(network).epochParams();
    } catch (e) {
      if (!(await locked())) await this.bringNoted(network, 0, takes.length, e instanceof Error ? e.message : String(e));
      return [];
    }
    const until = now() + BRING_RUN_MS;
    const sent: PendingTx[] = [];
    let why: string | undefined;
    // What's left, said from the start, and each box counted as it goes, so Settings and the pool's page follow it box
    // by box: counted only at the run's end, a run that took them all showed none sent, then done (the owner's test).
    await this.update(network, (s) => {
      if (!s.bringing) return;
      s.bringing.left = takes.length;
      delete s.bringing.confirming;
      delete s.bringing.late;
      delete s.bringing.held;
      delete s.bringing.waiting;
    });
    // The boxes this run sent: no longer where they were, as the Bootstrap that held each is found (holderOf).
    const gone = new Set<string>();
    // The box before met giveme.my's 5xx too (refusesEvery's `maybe`).
    let busy = false;
    // The classic pool's first, as the runs take them.
    for (const box of [...inPool(takes, CLASSIC), ...takes.filter((b) => poolOf(b) !== CLASSIC)]) {
      // Stopped from Settings meanwhile, or out of time: the next run, if any, goes on.
      if (now() >= until || !(await this.read(network)).bringing) break;
      const read = reads.find((r) => r.pool.id === poolOf(box));
      if (!read) continue;
      const stuck = read.pool.id !== CLASSIC && !!this.cantComeBack(network, read.pool, params);
      try {
        // A Bootstrap's held one counts against the Bootstrap that held it, as Bring one back now's does (316#0).
        const current = await this.read(network);
        const holder = held.has(ref(box)) ? holderOf(current, owned.filter((b) => !gone.has(ref(b))), box) : undefined;
        // Taken before by a withdraw that went, which a node dropped: it took its due time and was counted back then,
        // so it takes no other box's (Schedule `counted`; wlj-2's notes). Settings counts it once, as one box back: this
        // run's own earlier withdraw counted it already, one from before it was asked didn't.
        const taken = current.counted?.[ref(box)];
        const again = taken !== undefined;
        const already = taken !== undefined && taken.at >= asked.at;
        const pending = await this.withdrawOne(network, read, box, {
          unlocked,
          // A box that had a due time takes its pool's earliest, as Bring one back now's does; a Bootstrap's held one
          // had none, and counts against its Bootstrap (countBack).
          ...(held.has(ref(box))
            ? { bootstrap: true as const, ...(holder !== undefined ? { holder } : {}) }
            : again
              ? {}
              : { due: "earliest" as const }),
          params,
          ...(stuck ? { paid: "private" as const } : {}),
          bring: true,
        });
        sent.push(pending);
        gone.add(ref(box));
        busy = false;
        await this.update(network, (s) => {
          const b = s.bringing;
          if (!b) return;
          if (!already) b.back += 1;
          b.left = Math.max(0, takes.length - sent.length);
          delete b.why;
          delete b.fails;
        });
      } catch (e) {
        // A trap ends it, handed on so the wallet locks (runs.ts): no box goes on the broken instance, and it's never
        // kept as the run's reason (1.6.0's release review, 314-wasm#0).
        if (isTrap(e)) throw e;
        // One that may have gone through is looked for first (settleWithdrawing), and a lock ends the run: the next goes on.
        if (e instanceof WithdrawMaybeSent || (await locked())) break;
        why = e instanceof Error ? e.message : String(e);
        // giveme.my or Koios turning away every box alike ends the run too, its reason kept, and the next run tries
        // again: box by box, each box's withdraw was built and giveme.my asked of it, three runs over, while it asked
        // the wallet to slow down (chunk 51, e1b#1). A 5xx ends it at the second in a row: one may be giveme.my failing
        // on that box's own transaction, and every run takes the boxes in the same order.
        const every = refusesEvery(e);
        if (every === "every" || (every === "maybe" && busy)) break;
        busy = every === "maybe";
      }
    }
    // Each sent was counted as it went: what's left now counts the run that sent nothing towards its stop.
    await this.bringNoted(network, 0, takes.length - sent.length, sent.length ? undefined : why);
    return sent;
  }

  /**
   * What a run of Bring every box back now did: `sent` withdraws, `left` boxes it could take still there (none: it
   * couldn't read them), and `why` the last that didn't go didn't. One that sent nothing for a reason counts towards
   * BRING_FAILED_RUNS, and the last of them stops it; one that sent anything starts the count again.
   */
  private bringNoted(network: NetworkName, sent: number, left: number | undefined, why: string | undefined): Promise<void> {
    return this.update(network, (s) => {
      const b = s.bringing;
      if (!b) return;
      // It read, or tried: no longer waiting for anything else, whose word would stand in place of this run's reason.
      delete b.held;
      delete b.waiting;
      b.back += sent;
      if (left !== undefined) b.left = Math.max(0, left);
      if (sent) {
        delete b.why;
        delete b.fails;
      } else if (why !== undefined) {
        b.why = why;
        b.fails = (b.fails ?? 0) + 1;
        if (b.fails >= BRING_FAILED_RUNS) {
          b.stopped = true;
          // Stopped, as Stop does it: a box a withdraw it sent was dropped for gets its due time back (wlj-2's notes),
          // and a read owed sooner stays as soon (r2-critic#0).
          if (b.back) s.recheck = Math.min(s.recheck ?? Infinity, this.deps.now() + SPENT_KEEP_MS);
        }
      }
    });
  }

  /**
   * Changes Bring every box back now's record by `change`, unless it says that already as the run found it (`asked`):
   * a run that waits as the last did, every minute for as long as a collateral's mix may wait (a day), seals nothing.
   * The change goes on the record as it is then, so nothing asked meanwhile (Stop, every pool's) is undone.
   */
  private async bringSays(network: NetworkName, asked: Bringing, change: (b: Bringing) => void): Promise<void> {
    const next = { ...asked };
    change(next);
    if (JSON.stringify(next) === JSON.stringify(asked)) return;
    await this.update(network, (s) => {
      if (s.bringing) change(s.bringing);
    });
  }

  /**
   * The pool (a read), the wallet's boxes in it, the real boxes that aren't,
   * and what the wallet's chains will spend, `except` one chain's own, with
   * the boxes to `avoid` (the network didn't know them).
   */
  private async split(network: NetworkName, except?: string, avoid: Set<string> = new Set(), of?: LovejoinPool): Promise<Split> {
    const { wallet, session, now } = this.deps;
    // Pool `of`'s, the classic pool's when none: a swap's return draws from it alone until chunk 34's 34e. Never the
    // boxes a Bootstrap holds: they're for other people's mixes (bootstrapOf).
    const read = of ?? this.classic(network);
    // Every pool the wallet reads is listed, as a status read lists them, and this one's rows taken: a read of one
    // pool alone would name the pool the wallet is about to mix in (chunk 34's §3, 34d's review 1).
    const set = await this.readSet(network);
    const [{ rows, spent }, { inputs }] = await Promise.all([
      this.listing(network, set.some((p) => p.id === read.id) ? set : [...set, read]),
      wallet.withKeys(() => reservedSet(session, network, { except, now: now() })),
    ]);
    const pool = unspent(rows.get(read.id) ?? [], spent);
    const { boxes, otherBoxes } = await this.ownership(network, pool, read);
    const held = new Set(bootstrapOf(await this.read(network), boxes).map(ref));
    return { pool, owned: boxes.filter((b) => !held.has(ref(b))), others: otherBoxes, reserved: new Set([...inputs, ...avoid]) };
  }

  /**
   * split, for every pool the wallet reads at once (chunk 34's 34e): one listing, as every read is, and each pool's
   * Split, by its id. For a chain across pools, and the rooms a review reads.
   */
  private async splitAll(network: NetworkName, except?: string, avoid: Set<string> = new Set()): Promise<Map<string, Split & { read: LovejoinPool }>> {
    const { wallet, session, now } = this.deps;
    const set = await this.readSet(network);
    const [{ rows, spent }, { inputs }] = await Promise.all([
      this.listing(network, set),
      wallet.withKeys(() => reservedSet(session, network, { except, now: now() })),
    ]);
    const schedule = await this.read(network);
    const reserved = new Set([...inputs, ...avoid]);
    const splits = new Map<string, Split & { read: LovejoinPool }>();
    for (const read of set) {
      const pool = unspent(rows.get(read.id) ?? [], spent);
      const { boxes, otherBoxes } = await this.ownership(network, pool, read);
      const held = new Set(bootstrapOf(schedule, boxes).map(ref));
      splits.set(read.id, { read, pool, owned: boxes.filter((b) => !held.has(ref(b))), others: otherBoxes, reserved });
    }
    return splits;
  }

  /** The pool's real boxes alone, the wallet's and others', that no other chain will spend: what a chain is built from. */
  private real({ pool, owned, others, reserved }: Split): KoiosUtxo[] {
    const real = new Set([...owned, ...others].map(ref));
    return pool.filter((u) => real.has(outpoint(u)) && !reserved.has(outpoint(u)));
  }

  /** WebAssembly's reading of the pool: the wallet's boxes, and the real boxes that aren't. */
  private async ownership(network: NetworkName, rows: KoiosUtxo[], pool: LovejoinPool): Promise<{ boxes: OutRef[]; otherBoxes: OutRef[] }> {
    const request = JSON.stringify({ network, pool: rows, ...(pool.ref ? { poolRef: pool.ref } : {}) });
    const found = await this.deps.wallet.withKeys(
      (keys) => JSON.parse(this.deps.wasm.lovejoinOwned(keys.seedelf, request)) as { boxes: OutRef[]; otherBoxes: OutRef[] },
    );
    // Each named by its pool, unless it's the classic pool's.
    return { boxes: found.boxes.map(inThe(pool.id)), otherBoxes: found.otherBoxes.map(inThe(pool.id)) };
  }

  /**
   * Builds, signs and sends box's withdraw. `unlocked`: the unlock a run
   * checked it under (unlockDraws); the wallet locked and unlocked again
   * since, while Koios and giveme.my answered, it isn't sent, and waits the
   * new unlock's draw (independent review L11). `due`: the box's due time,
   * or the earliest, which the withdraw takes while it's kept (Withdrawing
   * `due`), and gives back if it never went. `read`: the box's pool as the
   * last read found it, which WebAssembly is told of (a token pool's).
   * `bootstrap`: a box a Bootstrap held, brought back by hand, and `holder`
   * the one that held it (Withdrawing `bootstrap`, `holder`). `paid`: the
   * public account (`true`) or the private balance (`"private"`) pays its
   * fee, for a box that can't pay its own way back. The box's register takes
   * what sits in its pool's reward account (chunk 43); refused because that
   * moved since it was read, it's built again once, at once (`again`).
   * `quiet`: the runner's, when the wallet last sent anything as its quiet
   * check read it: anything sent since, while Koios and giveme.my answered,
   * and it isn't sent (SentMeanwhile; chunk 51, x4#1). `payer`: with `paid`
   * true, the public account that pays, read and signed for whatever account
   * the wallet is on by then (chunk 51, r2time#1); none, the active one.
   * `pin`: the phrase its caller began under, before its own network waits
   * (Bring one back's, as it's pressed); none, it pins the phrase in as it
   * starts. Every write it makes is that phrase's alone (chunk 51, l3time#1).
   */
  private async withdrawOne(
    network: NetworkName,
    read: PoolRead,
    box: OutRef,
    {
      unlocked,
      due,
      bootstrap,
      holder,
      params: known,
      paid,
      payer: pays,
      bring,
      again,
      quiet,
      pin: given,
    }: {
      unlocked?: number;
      due?: number | "earliest";
      bootstrap?: true;
      holder?: string;
      params?: Record<string, unknown>;
      paid?: true | "private";
      payer?: number;
      /** Bring every box back now's: once it went, its box is kept as counted back (Schedule `counted`). */
      bring?: true;
      /** Built again after its pool's reward balance moved: refused once more, it goes as any refusal. */
      again?: true;
      quiet?: number;
      pin?: PhrasePin;
    } = {},
  ): Promise<PendingTx> {
    const { wasm, wallet, session, now } = this.deps;
    const koios = this.deps.koios(network);
    const { pool } = read;
    const boxRef = { txHash: box.txHash, txIndex: box.txIndex };
    // The phrase it's sent under, pinned before its first network wait: what it keeps before the submit, and writes
    // once Koios answers, goes into that phrase's records alone. The wallet removed and another phrase restored while
    // giveme.my or Koios answered (a 429's hold and a slow node, a minute and more), the first phrase's withdraw went
    // into the next one's schedule, history and watch (chunk 51, r2time#2, l3time#1).
    const pin = given ?? phrasePin();
    await wallet.withKeys(pin);
    const rewards = rewardsField(await this.rewardsIn(network, [pool]));
    type Built = { txCbor: string; txHash: string; fee: string; lovelace: string; token?: TokenQuantity };
    let built: Built;
    let finished: { txCbor: string; txHash: string };
    // The public account that pays, whose keys sign: tied to the box on chain (Withdrawing `ties`).
    let payer: number | undefined;
    // The private UTxO that pays, when one does: its ADA, and its history, which the box's way back now carries.
    let spent: { lovelace: string; class: HistoryClass } | undefined;
    if (paid === true) {
      // The public account pays its fee and puts up its own collateral, and signs (chunk 34's escape hatch): no
      // giveme.my. Its UTxO and change are in the same transaction as the box, which the page said before. The account
      // it was pressed on (`pays`), whatever the wallet is on by now: a switch during its reads had another account pay
      // while the watch named the first (chunk 51, r2time#1).
      const { params, utxos, collateral, held } = await readAccount(this.deps, network, pays !== undefined ? { account: pays } : {});
      if (!collateral) throw new Error(t("lj.needCollateral"));
      if (!utxos.length) throw nothingInAccount(held, t("lj.accountEmptyPay"));
      const request = { network, params, pool: read.rows, boxRef, utxos, collateral, ...(pool.ref ? { poolRef: pool.ref } : {}), ...rewards };
      const build = (keys: Keys) => {
        payer = keys.account;
        return JSON.parse(wasm.buildLovejoinWithdrawPaid(keys.cardano, keys.seedelf, JSON.stringify(request))) as Built;
      };
      built = await (pays !== undefined ? wallet.withAccount(pays, build) : wallet.withKeys(build));
      finished = { txCbor: built.txCbor, txHash: built.txHash };
    } else if (paid === "private") {
      // The private balance pays (the owner's call 36): one of its UTxOs of ADA alone goes in beside the box, with its
      // own proof under a one-time key, and comes back with it in one private UTxO, under giveme.my's collateral as any
      // Seedelf spend. Nothing locked or reserved; first a box back from Lovejoin whose making the wallet knows, which
      // ties no account (one of unknown making ties whoever put it in, so it goes with the rest): one a mix moved
      // first, then other boxes alone; then one made private from no public account but the box's, where it's a public
      // account's box: its deposit's (a Bootstrap's, a seed's), its mix's cut short, or its mix's leaf, as status's
      // `fromPublic` has it. Another's, beside the box, would tie the two accounts, which the wallet never picks for the
      // user where it needn't, and the questions say it avoids (1.6.0's release review, x-privacy#0, R3-2, R3-3); then
      // the smallest. WebAssembly takes the first that pays. What its history ties (`ties`, below) is still the
      // deposit's alone, as PRIV-3 has it.
      // Under giveme.my's collateral, or the account's where Settings has it (chunk 58).
      const lent = await privateCollateral(this.deps, network);
      const { view, params, utxos, classes, returning, waiting } = await readContract(this.deps, network, known);
      // A box a mix moved first, which ties nothing (chunk 51, the owner's answer 4 to B15), as a funding and a Send
      // take one where one box pays (l3rank#3); then other boxes alone, a way back 1.9.1 kept with no record of what
      // made the box among them, which may be a session's seed or a planted box (l4code#2); not first a box of unknown
      // making, a planted one's way back among them, which anyone reading the register it copied can follow: it goes
      // with the rest (l3time#3, l3still#2, l5still#5).
      const fromLovejoin = (u: KoiosUtxo) => {
        const c = classes[outpoint(u)];
        return c?.origin === "mixed" ? 0 : knownBox(c) ? 1 : 2;
      };
      const schedule = await this.read(network);
      const owner = depositAccountOf(schedule, box) ?? accountOf(originOf(box, schedule));
      const another = (u: KoiosUtxo) => (owner !== undefined && accountsIn(classes[outpoint(u)]).some((a) => a !== owner) ? 1 : 0);
      const order = [...utxos].sort(
        (a, b) => fromLovejoin(a) - fromLovejoin(b) || another(a) - another(b) || Number(BigInt(a.value) - BigInt(b.value)),
      );
      const request = {
        network,
        params,
        pool: read.rows,
        boxRef,
        utxos: order,
        ...(pool.ref ? { poolRef: pool.ref } : {}),
        ...rewards,
        ...ownRequest(lent),
      };
      type Private = Built & { seed: string; spent: string; spentLovelace: string };
      let made: Private;
      try {
        made = await wallet.withKeys((keys) => JSON.parse(wasm.buildLovejoinWithdrawPrivate(keys.seedelf, JSON.stringify(request))) as Private);
      } catch (e) {
        if (!(e instanceof Error && NO_PRIVATE_PAYS.test(e.message))) throw e;
        // Nothing free at all: what holds it, as any Seedelf spend says it (locked, or waiting for a return or a
        // payment's parts being sent), never "make some ADA private" for a balance that has some (session 5's review, L3).
        // Bring every box back now offers no public payer, so it names the ways it has: Bring one back's question did
        // offer one (1.6.0's release review, 321-lj-screens#5).
        const none = t(bring ? "lj.bring.warn.privatePayNone" : "lj.privatePayNone");
        throw utxos.length ? new Error(none) : nothingToSpend(this.deps, view, none, returning, waiting);
      }
      built = made;
      spent = { lovelace: made.spentLovelace, class: classes[made.spent] ?? UNKNOWN };
      type Signed = { txCbor: string; txHash: string };
      if (lent) {
        // The account's key signs for its collateral beside the one-time key, giveme.my asked nothing: that account is
        // tied to the box's way back on chain, as one that pays is (`ties`).
        payer = lent.account;
        const sign = JSON.stringify({ network, txCbor: made.txCbor, seed: made.seed, collateral: lent.pathed });
        finished = await wallet.withAccount(
          lent.account,
          (keys) => JSON.parse(wasm.signScriptSpendOwn(keys.seedelf, keys.cardano, sign)) as Signed,
        );
      } else {
        const collateral = await this.deps.collateral(network).witness(built.txCbor);
        finished = await wallet.withKeys(
          (keys) => JSON.parse(wasm.signScriptSpend(keys.seedelf, JSON.stringify({ txCbor: made.txCbor, seed: made.seed, collateral }))) as Signed,
        );
      }
    } else {
      // Under giveme.my's collateral, or the account's where Settings has it (chunk 58).
      const lent = await privateCollateral(this.deps, network);
      const params = known ?? (await koios.epochParams());
      const request = { network, params, pool: read.rows, boxRef, ...(pool.ref ? { poolRef: pool.ref } : {}), ...rewards };
      if (lent) {
        // Built and signed in one call by the account's key for its collateral, as an account-paid way back is: a box
        // that pays its own way has no one-time key to sign later. That account is tied to the way back (`ties`).
        payer = lent.account;
        const asked = JSON.stringify({ ...request, ...ownRequest(lent) });
        built = await wallet.withAccount(
          lent.account,
          (keys) => JSON.parse(wasm.buildLovejoinWithdrawOwn(keys.cardano, keys.seedelf, asked)) as Built,
        );
        finished = { txCbor: built.txCbor, txHash: built.txHash };
      } else {
        built = await wallet.withKeys((keys) => JSON.parse(wasm.buildLovejoinWithdraw(keys.seedelf, JSON.stringify(request))) as Built);
        const collateral = await this.deps.collateral(network).witness(built.txCbor);
        finished = JSON.parse(wasm.finishLovejoinWithdraw(JSON.stringify({ txCbor: built.txCbor, collateral }))) as {
          txCbor: string;
          txHash: string;
        };
      }
    }
    if (finished.txHash !== built.txHash) throw new Error(t("lj.signingChanged"));
    if (unlocked !== undefined && (await wallet.unlockedAt()) !== unlocked) {
      throw new Error(t("lj.lockedWhileBuilding"));
    }
    // Nor, the runner's, when anything else went out since its quiet check (a page's Send, a payment's part, a site's):
    // read again here, with no network wait left before the submit, as the unlock is (chunk 51, x4#1).
    if (quiet !== undefined && (await wallet.sends()).sent > quiet) throw new SentMeanwhile();
    const bytes = hexBytes(finished.txCbor);
    // Kept, sealed, and its box counted as spent, before it's sent: a lock, a
    // closed browser or a stopped worker while Koios is asked leaves it to be
    // looked for (settleWithdrawing), never a withdraw the wallet forgot it
    // sent (independent review M1). Nothing is sent if it can't be kept.
    const at = now();
    let ties: number[] | undefined;
    // Paid from the private balance, what came in is the box's own: the UTxO that paid was private already.
    const lovelace = spent ? (BigInt(built.lovelace) - BigInt(spent.lovelace)).toString() : built.lovelace;
    // What made the box, as the wallet's records and what Koios said already have it: nothing more is asked for its
    // class. A deposit Koios said one of the phrase's one-time keys paid, after a restore: which session's is told by
    // the key, derived on the device for such a box alone (chunk 51, still#1).
    const before = await this.read(network);
    const told = before.origins?.[box.txHash];
    const oneTime = told && !told.public && mixedFor(told, poolOf(box)) === false ? await this.oneTimeKeys(network) : new Map<string, number>();
    // The accounts a session's fundings' collateral tied it to (chunk 58), for a box it deposited, unmixed since.
    const sessionTies = (await this.deps.sessionTies?.(network).catch(() => undefined)) ?? new Map<number, number[]>();
    let origin: HistoryClass | undefined;
    await this.update(network, (s) => {
      const time = takeDue(s, due, pool.id);
      // What its way back ties to the private UTxO it makes, on chain: the account that paid, and the one whose
      // deposit made the box when no mix moved it since (1.6.0's release review, PRIV-3).
      const deposited = depositAccountOf(s, box);
      const tied = [...new Set([payer, deposited].filter((a): a is number => a !== undefined))].sort((a, b) => a - b);
      ties = tied.length ? tied : undefined;
      // Classed by what the wallet knows of the box (chunk 51, round three; the owner's answers of 2026-11-18):
      // - one a mix moved, as its records or Koios say, never a deposit's own box: marked so, its way back alone, the
      //   box a stealth mint takes first (answer 4 to B15, time#1; l2rank#3, l2still#2);
      // - one a private session deposited, no mix since: that session's money, which anyone can follow back to the
      //   session and what funded it, as a public account's deposit ties that account (`ties`, PRIV-3; still#1, own#4,
      //   money#3);
      // - one a mix of the wallet's own chains made short of its last mixes: a box, as PRIV-3 has a mix's output;
      // - anything else, one someone else put in under the wallet's key (a register copied as found included), one
      //   Koios hasn't said of, one nobody asked about (Bring every box back now and the retired pools' run ask
      //   nothing), a 1.9.1 answer kept with no inputs that says a deposit no public account paid made the box: a box
      //   whose making the wallet can't place, which a stealth mint and a funding take after money others paid, and
      //   selection still takes last, merging it only where none of the choices the box rule tries pays without it,
      //   and then beside as few as pay, within the margins box_rank's doc names (unplacedBox, core's box rule;
      //   l7words#1, l8words#1; e1a#1's approved (4), l2rank#1, l2time#1, l2time#3, l2still#1,
      //   l4code#1), unless other money paid its way back (below).
      const session = depositSessionOf(s, box, oneTime);
      const own = mixedBoxOf(s, box)
        ? mixedBox(built.txHash)
        : session !== undefined
          ? merged([boxFrom(built.txHash), sessionClass(session), ...(sessionTies.get(session) ?? []).map(madePrivate)])
          : deposited !== undefined || ownMixOf(s, box)
            ? boxFrom(built.txHash)
            : unplacedBox(built.txHash);
      // The private UTxO that paid is in the one it comes back into: its history goes with the box's (call 36). Merged,
      // a box a mix moved is marked mixed no longer, and the way back reads as the furthest tie it carries (`merged`):
      // a box beside another box or money of no history, else as the money that paid (l3rank#2).
      const besides = [...(spent ? [spent.class] : []), ...(ties ?? []).map(madePrivate)];
      // Written but for a box's alone, which the history reads from the withdraw's kind (activity.ts classOf), the
      // accounts its way back ties added there (tiedOrigin). Unwritten, a box whose making the wallet can't place read
      // as a box alone (l2still#1).
      const plain = own.origin === "lovejoin" && own.id === boxFrom(built.txHash).id;
      origin = spent || !plain ? (besides.length ? merged([own, ...besides]) : own) : undefined;
      s.withdrawing = {
        txHash: built.txHash,
        txCbor: finished.txCbor,
        lovelace,
        fee: built.fee,
        ...(pool.id !== CLASSIC ? { pool: pool.id } : {}),
        ...(built.token ? { token: built.token } : {}),
        ...(bootstrap ? { bootstrap, ...(holder !== undefined ? { holder } : {}) } : {}),
        ...(paid === true ? { paid, box: boxRef } : paid ? { box: boxRef } : {}),
        ...(origin ? { origin } : {}),
        ...(ties ? { ties } : {}),
        at,
        sentAt: at,
        ...(time !== undefined ? { due: time } : {}),
        ...(bring ? { bring } : {}),
      };
    }, pin);
    try {
      await wallet.withKeys((keys) => {
        pin(keys);
        return rememberSpent(session, network, bytes, at);
      });
    } catch (e) {
      // A lock came first: nothing was sent (final review F5).
      await this.neverWent(network, built.txHash);
      throw e;
    }
    let submitted: string;
    try {
      submitted = await koios.submitTx(bytes);
    } catch (e) {
      // Refused (Koios said why), or never passed on (a 429, which Koios's
      // gateway answers first): nothing went. Anything else (Koios didn't
      // answer, failed after passing it on, or its answer broke off) and it
      // may be in, and it's looked for.
      const refused = e instanceof KoiosError && !(e instanceof KoiosBusyError && e.maybeSent);
      if (!refused) throw new WithdrawMaybeSent();
      // It isn't looked for, its box is free, and its due time is back for a
      // later run, under the same rules (independent review M11), after a
      // lock meanwhile too (final review F5).
      await this.neverWent(network, built.txHash);
      await wallet.withKeys(() => forgetWithdraw(session, network, built.txHash, bytes)).catch(() => undefined);
      // Its pool's reward balance moved since it was read (an epoch's start, another wallet's Lovejoin transaction):
      // read again and built again once, giveme.my asked again too, with its due time taken back as before. Refused
      // again, it's said in Lovejoin's words, and its due time waits for a later run (chunk 43).
      if (e instanceof RewardsChangedError) {
        if (!again) {
          return this.withdrawOne(network, read, box, { unlocked, due, bootstrap, holder, params: known, paid, payer: pays, bring, again: true, quiet, pin });
        }
        throw new KoiosError(REWARDS_MOVED());
      }
      throw e;
    }
    if (submitted !== built.txHash) {
      throw new WithdrawMaybeSent(
        t("lj.withdrawOtherTxId", { id: submitted }),
      );
    }
    // Sent: what's left is best effort. A lock before its history is written
    // leaves it looked for, and settleWithdrawing writes it once it's seen.
    // Each step goes whatever the one before did. A trap among them is handed on once they've all run, so the wallet
    // locks with the withdraw kept as sent and its box counted back, never sent twice (1.6.0's release review, L3).
    let trap: unknown;
    const bestEffort = (e: unknown) => {
      if (isTrap(e)) trap ??= e;
    };
    // The box comes back into the private balance: the next reading reads that side again, and not the
    // account's (independent review M8), unless the account paid for it (stale). Each write below goes only into the
    // phrase it was sent under (`pin`): under another, every one is skipped, as the old phrase's records went with
    // Remove wallet (chunk 51, r2time#2).
    await wallet
      .withKeys((keys) => {
        pin(keys);
        return stale(session, network, paid === true);
      })
      .catch(bestEffort);
    const pending: PendingTx = { kind: "lovejoin-withdraw", network, txHash: built.txHash, submittedAt: now(), confirmations: null };
    // A token pool's box brings its token back with its ADA. One the public account paid for paid no fee of its own.
    // One its way back ties to a public account is that account's money too (tiedOrigin, PRIV-3); one the private
    // balance paid for carries that UTxO's history too (call 36).
    const back = {
      lovelace,
      ...(paid === true ? {} : { fee: built.fee }),
      ...(built.token ? { tokens: [built.token] } : {}),
      ...(origin ? { origin } : tiedOrigin(built.txHash, ties)),
    };
    await this.deps.activity?.sent(network, pending, back, pin).catch(bestEffort);
    await this.dropWithdrawing(network, built.txHash, false, true, pin).catch(bestEffort);
    if (trap !== undefined) throw trap;
    return pending;
  }

  /**
   * Stops looking for withdraw `txHash`: seen, sent and in the history, or
   * it never went. `back`: it never went, so the due time it took is its
   * box's again (Withdrawing `due`), in its pool. `gone`: it went, so its box
   * is back, counted against a mix in the list (countBack): one a Bootstrap
   * held, against the one that held it (Withdrawing `holder`). Once: a box
   * Bring every box back now's withdraw went for before, a node having dropped
   * that one, is counted already (Schedule `counted`; 1.6.0's release review,
   * wlj-2's notes). `pin`: the phrase it was sent under (update).
   */
  private dropWithdrawing(network: NetworkName, txHash: string, back = false, gone = false, pin?: PhrasePin): Promise<void> {
    return this.update(network, (s) => {
      const w = s.withdrawing;
      if (w?.txHash !== txHash) return;
      if (back && w.due !== undefined) dueFor(s, poolOf(w)).push(w.due);
      if (gone) {
        const box = withdrawn(w);
        if (!box || s.counted?.[ref(box)] === undefined) {
          countBack(s, poolOf(w), box, w.bootstrap === true, typeof w.holder === "string" ? w.holder : undefined);
        }
        if (box && w.bring) (s.counted ??= {})[ref(box)] = { pool: poolOf(w), at: w.at };
      }
      delete s.withdrawing;
    }, pin);
  }

  /**
   * Withdraw `txHash` never went: its record goes, and its box's due time is
   * back. A lock that came meanwhile keeps the record sealed, so it's
   * remembered as never sent (refused), and the next look drops it rather
   * than send it again (final review F5).
   */
  private async neverWent(network: NetworkName, txHash: string): Promise<void> {
    this.refused.add(txHash);
    await this.dropWithdrawing(network, txHash, true).then(
      () => this.refused.delete(txHash),
      () => undefined,
    );
  }

  /**
   * A withdraw that never went, whose record a lock kept (neverWent): the
   * record goes, its box is free, and its due time is back, before anything
   * looks for it or sends it again (final review F5). A run does this before
   * the unlock's draws, so a due time back that's past waits one too.
   */
  private async dropRefused(network: NetworkName): Promise<void> {
    if (!this.refused.size) return;
    const { withdrawing: w } = await this.read(network);
    if (!w || !this.refused.has(w.txHash)) return;
    await this.dropWithdrawing(network, w.txHash, true);
    this.refused.delete(w.txHash);
    const { wallet, session } = this.deps;
    await wallet.withKeys(() => forgetWithdraw(session, network, w.txHash, hexBytes(w.txCbor), w.sentAt)).catch(() => undefined);
  }

  /**
   * A withdraw Koios didn't answer may have gone through, so it's looked for
   * (tx_status) before any other is built. On chain, it goes in the history,
   * and that's that. Not yet, it's sent again as it was, at most every
   * CHAIN_RESEND_MS (the ledger takes it once), and its box is held as spent
   * again after a lock. After SPENT_KEEP_MS it never went: its box shows in
   * the pool again, and comes back in turn. Returns whether it's still being
   * looked for.
   *
   * `run`: the unlock's or the alarm's run, where a resend may be its first
   * real send (a submit that never reached a node), so it keeps a new
   * withdraw's rules (independent review M11): never in the unlock's run,
   * but a fresh draw into it (unlockDraws, privacy review §3.1), nor in a
   * run that sent anything else, nor within QUIET_AFTER_SEND_MS of the
   * wallet's own send (resends). The user's ask (withdrawNow) sends it again
   * at once, once a wait already drawn is over. Each resend is the wallet's
   * send too, which what comes after keeps away from (L8). `run.unlocked`:
   * the unlock the run checked it under (unlockDraws); the wallet locked and
   * unlocked again since, while Koios answered, it isn't sent then, and
   * waits the new unlock's draw, as a new withdraw does (L11, final review
   * F6).
   */
  private async settleWithdrawing(network: NetworkName, run?: { unlock: boolean; since?: number; unlocked?: number }): Promise<boolean> {
    // One that never went isn't looked for, nor sent again (final review F5).
    await this.dropRefused(network);
    const { withdrawing: w } = await this.read(network);
    if (!w) return false;
    const { wallet, session } = this.deps;
    const koios = this.deps.koios(network);
    const bytes = hexBytes(w.txCbor);
    // The phrase whose record holds it, pinned before Koios is asked: what's written once it answers goes into that
    // phrase's records alone (chunk 51, r2time#2).
    const pin = phrasePin();
    // A lock or a closed browser wiped what the wallet spent: its box is held again, as when it was sent.
    await wallet.withKeys(async (keys) => {
      pin(keys);
      const spent = await spentSet(session, this.deps.now());
      if (txInputs(bytes).some((o) => !spent.has(o))) await rememberSpent(session, network, bytes, w.sentAt);
    });
    const drop = (gone = false) => this.dropWithdrawing(network, w.txHash, false, gone, pin);
    // A token pool's: the data layer's pool feed lists the classic pool alone, and the box goes into a Seedelf.
    const feed = w.pool ? "contract" : "lovejoin";
    const seen = await this.onChain(network, [w.txHash], [w.at], feed).then((on) => (on.has(w.txHash) ? 1 : null), () => undefined);
    // Taken once Koios answered, which can take a minute (final review F6).
    const now = this.deps.now();
    if (seen != null) {
      const pending: PendingTx = { kind: "lovejoin-withdraw", network, txHash: w.txHash, submittedAt: w.at, confirmations: seen };
      // As withdrawOne would have written it: what its way back ties, kept on it (PRIV-3), and the history of the
      // private UTxO that paid, where one did (call 36).
      const back = {
        lovelace: w.lovelace,
        ...(w.paid ? {} : { fee: w.fee }),
        ...(w.token ? { tokens: [w.token] } : {}),
        ...(isHistoryClass(w.origin)
          ? { origin: w.origin }
          : tiedOrigin(w.txHash, Array.isArray(w.ties) ? w.ties.filter((a) => Number.isInteger(a)) : undefined)),
      };
      // Under another phrase by now, nothing of it is written: it throws as a lock does (pin).
      await this.deps.wallet.withKeys(pin);
      await this.deps.activity?.sent(network, pending, back, pin).catch((e: unknown) => {
        if (e instanceof WalletLocked) throw e;
      });
      // Only the private side is read again (independent review M8), unless the account paid for it (stale).
      await this.deps.wallet.withKeys((keys) => {
        pin(keys);
        return stale(this.deps.session, network, w.paid);
      });
      await drop(true);
      return false;
    }
    // Koios didn't answer this either: looked for again next time.
    if (seen === undefined) return true;
    if (now - w.at >= SPENT_KEEP_MS) {
      await drop();
      return false;
    }
    if (now - w.sentAt >= CHAIN_RESEND_MS && (w.waitUntil ?? 0) <= now && (await this.resends(network, w, now, run))) {
      // Never at the moment of an unlock that came while Koios answered: the next run draws its wait into it.
      if (run?.unlocked !== undefined && (await wallet.unlockedAt().catch(() => undefined)) !== run.unlocked) return true;
      // Refused as spent, it's in the mempool already, or its box moved: either way it's looked for again.
      await koios.submitTx(bytes).catch(() => undefined);
      await wallet.withKeys((keys) => {
        pin(keys);
        return rememberSpent(session, network, bytes, now);
      });
      await this.update(network, (s) => {
        if (s.withdrawing?.txHash !== w.txHash) return;
        s.withdrawing.sentAt = now;
        delete s.withdrawing.waitUntil;
        delete s.withdrawing.pushes;
        delete s.withdrawing.unlock;
      }, pin);
    }
    return true;
  }

  /**
   * Whether withdraw `w`, due to go again and not seen yet, goes in this
   * `run` (settleWithdrawing). Not in the unlock's run. Nor in one that sent
   * anything else, nor within QUIET_AFTER_SEND_MS of the wallet's own send
   * since `w` last went (its own isn't another's), one a closed browser made
   * it forget included: that pushes it a fresh QUIET_PUSH_MS, QUIET_PUSHES
   * times at most, as a box due is.
   */
  private async resends(network: NetworkName, w: Withdrawing, now: number, run?: { unlock: boolean; since?: number }): Promise<boolean> {
    if (!run) return true;
    if (run.unlock) return false;
    const known = await this.deps.wallet.sends();
    const sent = known.sent > w.sentAt ? known.sent : 0;
    const forgotten = known.forgotten > w.sentAt ? known.forgotten : 0;
    if (run.since !== undefined && sent >= run.since) return false;
    const pushes = w.pushes ?? 0;
    const push = quiet(now, sent, forgotten);
    if (!push || pushes >= QUIET_PUSHES) return true;
    const random = this.deps.random ?? secureRandom;
    await this.update(network, (s) => {
      if (s.withdrawing?.txHash !== w.txHash) return;
      s.withdrawing.waitUntil = now + within(QUIET_PUSH_MS, random);
      s.withdrawing.pushes = pushes + 1;
      if (push === "forgotten") delete s.withdrawing.unlock;
    });
    return false;
  }

  private async read(network: NetworkName): Promise<Schedule> {
    const kept = await this.deps.store.get<Partial<Schedule>>(`lovejoin.${network}` as const);
    const record = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
    return {
      due: Array.isArray(kept?.due) ? kept.due.filter((t) => typeof t === "number") : [],
      // Kept before chains were recorded: none.
      chains: Array.isArray(kept?.chains) ? kept.chains : [],
      ...(typeof kept?.notMixed === "number" ? { notMixed: kept.notMixed } : {}),
      ...(typeof kept?.unsure === "number" ? { unsure: kept.unsure } : {}),
      ...(typeof kept?.someoneElse === "number" ? { someoneElse: kept.someoneElse } : {}),
      ...(kept?.withdrawing ? { withdrawing: kept.withdrawing } : {}),
      // Kept before due times were drawn again, or leaves kept: none.
      ...(record(kept?.marks) ? { marks: { ...kept!.marks } } : {}),
      ...(record(kept?.leaves) ? { leaves: { ...kept!.leaves } } : {}),
      // Kept before a restore's boxes were looked up: none. One that doesn't read as an Origin is asked of again. Its
      // inputs and the accounts they were judged against, kept only in their shape: else it reads as one kept before
      // they were (rejudge).
      ...(record(kept?.origins)
        ? {
            origins: Object.fromEntries(
              Object.entries(kept!.origins!)
                .filter(([, o]) => record(o) && typeof o.mixed === "boolean" && typeof o.seen === "number")
                .map(([tx, o]) => {
                  const { inputs, judged, ...rest } = o;
                  const text = (v: unknown) => v === undefined || typeof v === "string";
                  const shaped =
                    Array.isArray(inputs) &&
                    inputs.every((k) => record(k) && text(k.cred) && text(k.stake)) &&
                    Array.isArray(judged) &&
                    judged.every((n) => Number.isSafeInteger(n) && n >= 0);
                  return [tx, shaped ? { ...rest, inputs, judged } : rest];
                }),
            ),
          }
        : {}),
      // Kept before a deposit's account was (316#1): none. One that doesn't read as one is left out: an account's, or,
      // since chunk 51's round three, a private session's (l2rank#3).
      ...(record(kept?.depositors)
        ? {
            depositors: Object.fromEntries(
              Object.entries(kept!.depositors!).filter(
                ([, d]) => record(d) && (Number.isInteger(d.account) || Number.isInteger(d.session)) && typeof d.seen === "number",
              ),
            ),
          }
        : {}),
      // Kept before the leaves a mix made were (chunk 51, l2rank#3): none, and those kept read as either.
      ...(Array.isArray(kept?.mixedLeaves) ? { mixedLeaves: kept.mixedLeaves.filter((r) => typeof r === "string") } : {}),
      ...(record(kept?.asking)
        ? { asking: Object.fromEntries(Object.entries(kept!.asking!).filter(([, seen]) => typeof seen === "number")) }
        : {}),
      ...(typeof kept?.unlock === "number" ? { unlock: kept.unlock } : {}),
      // Kept before token pools: none. A pool's that doesn't read as one holds nothing.
      ...(record(kept?.pools)
        ? {
            pools: Object.fromEntries(
              Object.entries(kept!.pools!).flatMap(([id, p]): Array<[string, PoolSchedule]> => {
                if (!record(p) || !Array.isArray(p.due)) return [];
                return [
                  [
                    id,
                    {
                      due: p.due.filter((t) => typeof t === "number"),
                      ...(typeof p.notMixed === "number" ? { notMixed: p.notMixed } : {}),
                      ...(typeof p.unsure === "number" ? { unsure: p.unsure } : {}),
                      ...(typeof p.someoneElse === "number" ? { someoneElse: p.someoneElse } : {}),
                    },
                  ],
                ];
              }),
            ),
          }
        : {}),
      // Kept before pools were started here: none. One that doesn't read as one is left out.
      ...(Array.isArray(kept?.launches)
        ? {
            launches: kept.launches.filter(
              (l) => record(l) && typeof l.id === "string" && typeof l.txHash === "string" && typeof l.at === "number",
            ),
          }
        : {}),
      // Kept before copies were sealed (R2-4): none. One that doesn't read as a pool's reference is left out.
      ...(Array.isArray(kept?.copies)
        ? {
            copies: kept.copies.filter(
              (r) => record(r) && record(r.reference) && typeof r.reference.tx_hash === "string" && typeof r.reference.tx_index === "number" && record(r.seed),
            ),
          }
        : {}),
      // Kept before the list of mixes (1.5.0): none, and update makes it from the chains. An entry that doesn't read
      // as one is left out.
      ...(Array.isArray(kept?.mixes)
        ? {
            mixes: kept.mixes.filter(
              (e) => record(e) && typeof e.id === "string" && typeof e.at === "number" && Array.isArray(e.shares) && e.shares.every((x) => record(x) && typeof x.boxes === "number"),
            ),
          }
        : {}),
      // Kept before Bring every box back now: none. One that doesn't read as one is none too.
      ...(record(kept?.bringing) && typeof kept!.bringing!.at === "number" && typeof kept!.bringing!.back === "number"
        ? { bringing: { ...kept!.bringing! } }
        : {}),
      // Kept before a box counted back was (wlj-2's notes): none. One that doesn't read as one is left out.
      ...(record(kept?.counted)
        ? {
            counted: Object.fromEntries(
              Object.entries(kept!.counted!).filter(
                ([, c]) => record(c) && typeof c.pool === "string" && typeof c.at === "number",
              ),
            ),
          }
        : {}),
      ...(typeof kept?.recheck === "number" ? { recheck: kept.recheck } : {}),
      // Kept before a Stop was marked (L2): none. One that doesn't read as one is none too.
      ...(record(kept?.bringStopped) && typeof kept!.bringStopped!.back === "number"
        ? {
            bringStopped: {
              back: kept!.bringStopped!.back,
              ...(typeof kept!.bringStopped!.pool === "string" ? { pool: kept!.bringStopped!.pool } : {}),
              ...(kept!.bringStopped!.retired === true ? { retired: true as const } : {}),
            },
          }
        : {}),
      // Kept before chunk 44 retired the old pools: none, and the first run that finds the wallet's boxes in one asks
      // for them back (retireOnce).
      ...(typeof kept?.retired === "number" ? { retired: kept.retired } : {}),
    };
  }

  /**
   * Changes the sealed schedule, one change at a time: the runner, the chains
   * and the page never undo each other's. A due time's marks go with it. One
   * that holds nothing isn't kept where none was: opening the Lovejoin tile on
   * a network the wallet hasn't used leaves nothing behind (§2.18). `pin`: the
   * phrase the work that changes it began under, taken before its network
   * wait (wallet.ts phrasePin), checked in this turn before the read and the
   * write: the wallet removed and another phrase restored meanwhile, it throws
   * as a lock does and writes nothing (chunk 51, r2time#2, e4a#1's class).
   */
  private update(network: NetworkName, change: (s: Schedule) => void, pin?: PhrasePin): Promise<void> {
    return this.inTurn(`lovejoin.${network}`, async () => {
      const key = `lovejoin.${network}` as const;
      if (pin) await this.deps.wallet.withKeys(pin);
      const schedule = await this.read(network);
      // A record 1.5.0 kept has no list of mixes: it's made from its chains, before anything changes (entries).
      entries(schedule);
      // Whose deposit an open entry names, its record gone, kept before a change can close the entry by count (chunk
      // 51, l3time#2).
      keepOpenDepositors(schedule, this.deps.now());
      change(schedule);
      // A due time's marks go with it, in whichever pool it is.
      const due = new Set(everyDue(schedule).map((d) => d.at));
      const marks = Object.entries(schedule.marks ?? {}).filter(([t]) => due.has(Number(t)));
      if (marks.length) schedule.marks = Object.fromEntries(marks);
      else delete schedule.marks;
      // A token pool's that holds nothing goes; so does a mix whose boxes are all back.
      const pools = Object.entries(schedule.pools ?? {}).filter(([, p]) => p.due.length || p.notMixed || p.unsure);
      if (pools.length) schedule.pools = Object.fromEntries(pools);
      else delete schedule.pools;
      schedule.mixes = (schedule.mixes ?? []).filter(open);
      if (empty(schedule) && (await this.deps.store.get(key)) === undefined) return;
      if (pin) await this.deps.wallet.withKeys(pin);
      await this.deps.store.set(key, schedule);
    });
  }
}
