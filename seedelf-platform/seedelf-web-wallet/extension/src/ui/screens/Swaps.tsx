// Swaps, each in a private session (background/sessions.ts): a one-time
// account is funded from the private balance, Minswap's aggregator builds the
// swap for it, the session's key signs it, and once it's filled everything
// comes back into the private balance. The public account isn't in its
// transactions; anyone can follow the money back through the funding, though
// (privacy review §2.12).
//
// Swaps       the sessions, newest first: those in progress, then past ones,
//             each with its pair and a tag for how it's doing. And New swap.
// NewSwap     Minswap's shape: You pay over You receive, a live quote under
//             them, then the swap and its funding payment to review.
// Session     one session: a timeline of the swap as it runs itself, with Stop,
//             or, for one from before, the next step as a button.
//
// Tokens are named as every text view names them (tokens.ts tokenText), and
// ADA is told by its ID, "lovelace", never by a label: anyone can mint a
// token called ₳ (launch review #18). What's received must be ADA, a token on
// the wallet's list, or one Minswap verifies by its ID: the quote says, and
// the wallet funds no other (#20). The least an order gives is what the
// wallet asks Minswap for; Minswap builds the order (#21).

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { currentLanguage, type I18nKey, joinList, joinSentences, sentenceGap, t, useT } from "../../i18n";

import type { NetworkName } from "../../networks";
import type {
  AdaPrice,
  Balances,
  PendingTx,
  SessionBackSummary,
  SessionOrder,
  SessionOutSummary,
  SessionAuto,
  SessionPause,
  SessionTx,
  SessionTxReview,
  SessionView,
  SwapAsk,
  SwapLovejoin,
  SwapQuote,
  SwapSide,
  SwapTokenInfo,
  TokenQuantity,
} from "../../shared/rpc";
import { call, isStale } from "../background";
import { AmountField } from "../components/AmountField";
import { Callout } from "../components/Callout";
import { CopyButton } from "../components/CopyButton";
import { GivemeNote } from "../components/GivemeNote";
import { ExplorerLink, ExplorerNote } from "../components/ExplorerLink";
import { HandleWarning } from "../components/HandleWarning";
import { HistoriesNote } from "../components/HistoriesNote";
import {
  chainText,
  CollateralHeldWayOut,
  COLLATERAL_MIX_COST,
  CollateralMixLine,
  CollateralReserveRow,
  CollateralTailNote,
  CollateralTailRow,
  delayText,
  IntoRow,
  LOVEJOIN_UNAUDITED,
  lovejoinHides,
  LovejoinNote,
  LovejoinRows,
  LovejoinSkipped,
  LovejoinSwitch,
  TokenWays,
  WidthNote,
  ReturnLinks,
  reviewAfterSkip,
  useSendingLabel,
  useSessionsWhile,
} from "../components/LovejoinReturn";
import {
  ArrowDownIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SlidersIcon,
  SpinnerIcon,
  SwapIcon,
  WalletIcon,
  WarnIcon,
} from "../components/Icons";
import { Modal } from "../components/Modal";
import { RefreshRow } from "../components/RefreshRow";
import { ReviewRows, Row } from "../components/ReviewRows";
import { homeBalance, TotalRows } from "../components/ReviewTotals";
import { Screen } from "../components/Screen";
import { SendButton } from "../components/SendButton";
import { refusalOf, SessionRefusedFoot, unsentWhyText, type Refusal } from "../components/SessionRefused";
import { RenewedNote, StaleFoot, useStale } from "../components/StaleReview";
import { TxDetailButton, entryLabel } from "../components/TxDetail";
import { LeftBehindNote, ReturnLeftOut } from "../components/SessionLeft";
import {
  ADA_RULES,
  adaText,
  type AmountRules,
  formatAda,
  formatFiat,
  formatPercent,
  formatQuantity,
  parseQuantity,
  sanitizeAmount,
  shortHex,
  tokenKey,
  whenOf,
} from "../format";
import { useNetwork } from "../network";
import { useAmounts } from "../preferences";
import { withoutStop, withStop } from "../sentence";
import {
  aboutAda,
  adaShort,
  followMax,
  fundParts,
  halfOf,
  impactLevel,
  intoPools,
  maxAdaIn,
  parseSlippage,
  POOL_SWAP_FEE_ESTIMATE,
  rateOf,
  sameAsk,
  SLIPPAGE_HIGH,
  SLIPPAGE_MAX,
  SLIPPAGE_MIN,
  SLIPPAGE_VERY_HIGH,
  slippageLoss,
  SESSION_FEE_ESTIMATE,
  swapCosts,
  toCents,
  wholeUnits,
} from "../swap";
import {
  initials,
  listedTokens,
  sortTokens,
  tint,
  tokenAmountText,
  tokenDecimals,
  tokenInfo,
  tokenMark,
  tokenText,
  viewToken,
} from "../tokens";

const ADA: SwapSide = { label: "₳", decimals: 6 };

/** One side of a swap: ADA ("lovelace") or a token, by Minswap's ID, and how it's shown. */
interface Pick {
  id: string;
  side: SwapSide;
}

const ADA_PICK: Pick = { id: "lovelace", side: ADA };

/**
 * An amount on one side of a swap: "10 ₳", "906.5941 MIN". ADA by its ID: a token may call itself ₳. `write` writes
 * the number: `useAmounts().quantity` for what the private balance holds, masked while balances are hidden (HM-9).
 */
function amountOf(quantity: string, pick: Pick, write = formatQuantity): string {
  return pick.id === "lovelace" ? `${write(quantity, 6)}\u00a0₳` : `${write(quantity, pick.side.decimals)} ${pick.side.label}`;
}

/** A side's name on its button and in the lists: ADA, or the token's name (tokenText). */
const nameOf = (p: Pick) => (p.id === "lovelace" ? "ADA" : p.side.label);

/** A token's side, by its Minswap ID: named by `tokenText`, with `decimals` (a quote's, or the list's). */
function pickOf(network: NetworkName, id: string, decimals: number): Pick {
  return id === "lovelace" ? ADA_PICK : { id, side: { label: tokenText(network, tokenOf(id)).label, decimals } };
}

/**
 * A session's two sides, named now as every text view names a token: its
 * recorded display keeps only their decimals, since a label recorded before
 * could pass for another token.
 */
function sidesOf(network: NetworkName, s: SessionView): { pay: Pick; get: Pick } | undefined {
  const d = s.swap?.display;
  if (!s.swap || !d) return undefined;
  return { pay: pickOf(network, s.swap.tokenIn, d.in.decimals), get: pickOf(network, s.swap.tokenOut, d.out.decimals) };
}

/** A session's swap in a line: "10 ₳ → MIN", "906.5941 MIN → ADA". */
export function pairOf(s: SessionView, network: NetworkName): string {
  // Found by the restore scan: what it was for isn't known (chunk 27).
  if (s.recovered) return t("swaps.found");
  const sides = sidesOf(network, s);
  if (!s.swap || !sides) return t("swaps.aSwap");
  return `${amountOf(s.swap.amount, sides.pay)} → ${nameOf(sides.get)}`;
}

const STAGE: Record<SessionView["stage"], I18nKey> = {
  funding: "swaps.stage.funding",
  open: "swaps.stage.open",
  returning: "swaps.stage.returning",
  closed: "swaps.stage.done",
  failed: "swaps.stage.failed",
};

const STEP: Record<SessionAuto["step"], I18nKey> = {
  funding: "swaps.stage.funding",
  ordering: "swaps.step.ordering",
  filling: "swaps.step.filling",
  cancelling: "swaps.step.cancelling",
  returning: "swaps.stage.returning",
  done: "swaps.stage.done",
};

/**
 * Back in the private balance, or never funded: nothing more happens. A
 * swap's funding the chain hasn't shown may still land, and waits on the
 * user's Try again or Forget it: that one isn't over (launch review #11).
 */
const isOver = (s: SessionView) => s.stage === "closed" || (s.stage === "failed" && (!!s.unsent || !s.auto));

/** A swap whose funding the chain hasn't shown yet, which may still land: it needs the user. */
export const fundingUnseen = (s: SessionView) => s.stage === "failed" && !s.unsent && !!s.auto;

/**
 * A return's chain through Lovejoin still being sent. The record's stage reads open until the chain's own return is
 * sent, though what the session held is on its way back and the worker refuses another return meanwhile. Not once
 * it stopped or was cut: what's left waits at the account for Bring it back (1.5.0's release review, C09).
 */
export const chainGoing = (s: SessionView) => !!s.chain && !s.chain.cut && !s.chain.stopped && s.chain.sent < s.chain.total;

/** Where a session brought back by hand is at, as its page and its row say it: coming back while its chain is sent. */
const byHandStage = (s: SessionView): SessionView["stage"] => (s.stage === "open" && chainGoing(s) ? "returning" : s.stage);

/** A swap that runs itself and isn't over: Home shows it. A mix (Lovejoin's) isn't a swap. */
export function isRunningSwap(s: SessionView): boolean {
  return !!s.auto && !s.mix && !isOver(s);
}

/** How a swap is doing at a glance: running, waiting on the user, done, stopped, or failed. */
export type SwapTone = "live" | "wait" | "done" | "off" | "bad";

/** A session's tag: a word or two, in its tone. */
function tagOf(s: SessionView): { tone: SwapTone; label: string } {
  // A funding the chain hasn't shown may still land: it waits on the user's Try again or Forget it.
  if (s.stage === "failed") {
    return s.unsent || !s.auto ? { tone: "bad", label: t("swaps.tag.failed") } : { tone: "wait", label: t("swaps.tag.notSeen") };
  }
  const a = s.auto;
  if (!a) {
    // From before, or found by a restore's scan: every step after the funding is the user's. A return on its way runs,
    // its chain through Lovejoin's while it's sent too (C09).
    const stage = byHandStage(s);
    if (stage === "closed") return { tone: "done", label: t("swaps.tag.done") };
    return stage === "open"
      ? { tone: "wait", label: t("swaps.tag.open") }
      : { tone: "live", label: t("swaps.tag.running") };
  }
  if (a.step === "done") {
    // A refunded order isn't a swap done (independent review M18).
    if (a.refunded) return { tone: "off", label: t("swaps.tag.refunded") };
    if (a.partly) return { tone: "done", label: t("swaps.tag.partly") };
    return a.filled ? { tone: "done", label: t("swaps.tag.done") } : { tone: "off", label: t("swaps.tag.stopped") };
  }
  if (a.paused) return { tone: "wait", label: t("swaps.tag.needsYou") };
  if (a.retry) return { tone: "wait", label: t("swaps.tag.retrying") };
  // Stopped, and waiting on an order it can't cancel yet: neither done nor an error (independent review L16).
  // Not once every order reads spent, its fill or refund told by the next run (chunk 51, l3screens#1).
  if (a.orderOpen !== undefined && !a.spent) return { tone: "off", label: t("swaps.tag.orderOpen") };
  return { tone: "live", label: t(a.stopping ? "swaps.tag.stopping" : "swaps.tag.running") };
}

const PAUSED: Record<SessionPause["why"], I18nKey> = {
  price: "swaps.paused.price",
  refused: "swaps.paused.refused",
  short: "swaps.paused.short",
};

/**
 * Whether a running swap's next step is held by the draw an unlock made (privacy review §3.1; the worker's waits): the
 * view carries it while it lasts, and nothing of it goes out until then, at most 20 minutes from when it was drawn
 * (UNLOCK_WAIT_MS), which may be a while after the unlock. Never once it's done.
 */
const heldByUnlock = (a: SessionAuto, now: number) => a.step !== "done" && a.waitsUntil !== undefined && a.waitsUntil > now;

/** A session's second line: what it's doing while it runs (its tag says if it's stopping), or when it ran. */
function subOf(s: SessionView, now: number): string {
  if (isOver(s)) return whenOf(s.createdAt, new Date(now));
  if (!s.auto) {
    const stage = byHandStage(s);
    return t(stage === "open" ? "swaps.sub.nextIsYours" : STAGE[stage]);
  }
  if (fundingUnseen(s)) return t("swaps.sub.fundingUnseen");
  // Refused after Stop, it was the cancel, which the wallet builds itself (chunk 24 Step 3; the 1.3.0 release
  // review, C15): stopping, the runner builds nothing else that can be refused (pauseText).
  if (s.auto.paused) {
    return s.auto.paused.why === "refused" && s.auto.stopping ? t("swaps.paused.cancelRefused") : t(PAUSED[s.auto.paused.why]);
  }
  // Every order read spent: it comes back next, its fill or refund told by the next run (chunk 51, l3screens#1).
  if (s.auto.spent && (s.auto.step === "filling" || s.auto.step === "cancelling")) return t(STEP.returning);
  if (s.auto.orderOpen !== undefined) return t("swaps.sub.orderOpen");
  // Its next step waits an unlock's draw (chunk 51, e7a#4).
  if (heldByUnlock(s.auto, now)) return t("swaps.sub.waiting");
  // A swap against a DEX's pools has no order to place: it's swapping, though Stop was pressed as it went out
  // (chunk 24). It lands as it is or not at all.
  if (s.auto.againstPools && s.auto.step === "ordering") return t("swaps.step.swapping");
  // Stopped before its order: it comes back rather than place one.
  if (s.auto.stopping && s.auto.step === "ordering") return t(STEP.returning);
  // Approved against a DEX's pools, before it goes out: no order to place either (release review C13).
  if (s.auto.approvedPools && s.auto.step === "ordering") return t("swaps.step.swapping");
  // Its fill or refund read, or a swap against a DEX's pools landed, which fills in itself: nothing waits on a DEX,
  // and its return goes next, once an unlock's wait or Koios's listing lets it (as the timeline's third step says).
  if (s.auto.step === "filling" || s.auto.step === "cancelling") {
    if (s.auto.refunded) return t("swaps.tag.refunded");
    if (s.auto.partly) return t("swaps.tag.partly");
    if (s.auto.filled || s.auto.againstPools) return t("swaps.plan.filled");
  }
  return t(STEP[s.auto.step]);
}

/**
 * Whether Stop still changes anything: before the order is filled or
 * refunded. Once it has been, everything is coming back anyway, and Stop's
 * dialog would speak of cancelling an order that's gone (chunk 23's second
 * review, DX-5). Nor once a swap against a DEX's pools has gone out: it has
 * no order to cancel, and lands as it is or not at all, when it's built
 * again and Stop is back (chunk 24).
 */
const stoppable = (a: SessionAuto) =>
  !a.stopping &&
  !a.filled &&
  !a.refunded &&
  !a.againstPools &&
  // Every order read spent, its fill or refund told by the next run: no cancel is left to build (chunk 51, l3screens#1).
  !a.spent &&
  (a.step === "funding" || a.step === "ordering" || a.step === "filling");

/**
 * What Stop's dialog makes of the record as it opens, which may be ahead of
 * the page's last reading (independent review L22): whether a swap has gone
 * out (`placed`), and whether there's nothing left to stop (`over`), as
 * `stoppable` has it: a swap against a DEX's pools went out, which can't be
 * cancelled (chunk 24; the 1.3.0 release review, C24), its order filled or
 * was refunded, or it's stopping already. Over, the dialog closes, rather
 * than speak of cancelling an order, and the page takes the record's reading,
 * which says where the swap is. Exported for its test.
 */
export function stopReading(fresh: SessionView | undefined): { over: boolean; placed: boolean } {
  return { over: !!fresh?.auto && !stoppable(fresh.auto), placed: !!fresh?.txs.some((t) => t.kind === "swap") };
}

/** A swap's state as a small pill: a live dot, a tick, a warning, a stop, or a cross. */
export function SwapTag({ tone, label }: { tone: SwapTone; label: string }) {
  return (
    <span className={`swap-tag swap-tag--${tone}`}>
      {tone === "done" ? (
        <CheckIcon size={12} />
      ) : tone === "wait" ? (
        <WarnIcon size={12} />
      ) : tone === "bad" ? (
        <CloseIcon size={12} />
      ) : (
        <span className="swap-tag__dot" aria-hidden="true" />
      )}
      {label}
    </span>
  );
}

/** A swap's two tokens, what's paid overlapping what's received. */
function SwapPair({ session: s }: { session: SessionView }) {
  const sides = sidesOf(useNetwork(), s);
  if (!sides) {
    return (
      <span className="swap-pair" aria-hidden="true">
        <span className="avatar activity__icon">
          <SwapIcon size={14} />
        </span>
      </span>
    );
  }
  return (
    <span className="swap-pair" aria-hidden="true">
      <SwapAvatar pick={sides.pay} />
      <SwapAvatar pick={sides.get} />
    </span>
  );
}

/**
 * A session in a list, which opens its page: the pair, what it's doing or when it ran, and its tag. Home shows the
 * running ones. `label`: another name for it (the dApps page's sessions found by a restore's scan, by number).
 */
export function SwapRow({ session: s, label, onOpen }: { session: SessionView; label?: string; onOpen: () => void }) {
  const tag = tagOf(s);
  const network = useNetwork();
  return (
    <button type="button" className="token-row swap-row" onClick={onOpen}>
      <SwapPair session={s} />
      <span className="token-row__label">{label ?? pairOf(s, network)}</span>
      <SwapTag {...tag} />
      <span className={tag.tone === "wait" ? "token-row__sub swap-row__sub--wait" : "token-row__sub"}>
        {subOf(s, Date.now())}
      </span>
    </button>
  );
}

/** A titled card of sessions. */
function SwapList({ title, sessions, onOpen }: { title: string; sessions: SessionView[]; onOpen: (index: number) => void }) {
  return (
    <section className="section" aria-label={title}>
      <h2>{title}</h2>
      <ul className="list">
        {sessions.map((s) => (
          <li key={s.index}>
            <SwapRow session={s} onOpen={() => onOpen(s.index)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Minswap's page lists its swaps alone: a site's private session (private CIP-30) is under the dApps page's Sites, a
 * mix under Lovejoin, and a session a restore's scan found, whatever it was for, under After a restore. So is what a
 * session's page hands back, every session, as Forget's answer is (1.5.0's release review, C20).
 */
export const swapsOnly = (all: SessionView[]) => all.filter((s) => !s.site && !s.mix && !s.recovered);

/** Minswap's page in the dApp browser: its swaps, each from a one-time account, and New swap. */
export function Swaps({
  seedelf,
  blocked,
  start,
  onBack,
  onPending,
}: {
  seedelf: Balances["seedelf"];
  /** Why a new swap can't start now: a transaction still waiting, say. */
  blocked?: string;
  /** A session to open first. */
  start?: number;
  onBack: () => void;
  /** A funding payment was sent: Home's banner watches it. */
  onPending: (pending: PendingTx) => void;
}) {
  const tr = useT();
  const [sessions, setSessions] = useState<SessionView[]>();
  const [updatedAt, setUpdatedAt] = useState<number>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<number | undefined>(start);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async (refresh: boolean) => {
    setReading(true);
    try {
      setSessions(swapsOnly(await call("sessions", { refresh })));
      if (refresh) setUpdatedAt(Date.now());
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  }, []);

  useEffect(() => {
    void load(false).then(() => load(true));
  }, [load]);

  if (starting) {
    const done = () => {
      setStarting(false);
      // A session may have started meanwhile, whether its funding went through or not.
      void load(true);
    };
    const started = (index: number, pending: PendingTx) => {
      onPending(pending);
      setStarting(false);
      // Straight to the swap's own page, where it runs.
      void load(false).then(() => setOpen(index));
    };
    // Refused, but it may have gone out: its page watches for it, and says whether it lands (DX-1).
    const watch = (index: number) => {
      setStarting(false);
      void load(true).then(() => setOpen(index));
    };
    return <NewSwap seedelf={seedelf} onCancel={done} onStarted={started} onWatch={watch} />;
  }
  const session = sessions?.find((s) => s.index === open);
  if (session) {
    return (
      <Session
        session={session}
        seedelf={seedelf}
        updatedAt={updatedAt}
        reading={reading}
        onRefresh={() => void load(true)}
        onBack={() => {
          setOpen(undefined);
          void load(false);
        }}
        onChanged={(all) => setSessions(swapsOnly(all))}
        onPending={onPending}
      />
    );
  }

  const noFunds = seedelf.utxos === 0 ? tr("swaps.noFunds") : undefined;
  const running = sessions?.filter((s) => !isOver(s)) ?? [];
  const over = sessions?.filter(isOver) ?? [];
  return (
    <Screen
      title="Minswap"
      titleId="swaps-title"
      onBack={onBack}
      aside={tr("swaps.aside")}
      error={error}
      foot={
        <button
          type="button"
          className="primary"
          onClick={() => setStarting(true)}
          disabled={!!(blocked ?? noFunds)}
          title={blocked ?? noFunds}
        >
          {tr("swaps.new")}
        </button>
      }
    >
      <RefreshRow reading={reading} updatedAt={updatedAt} onRefresh={() => void load(true)} />
      {sessions?.length === 0 && (
        <p className="note center empty" data-testid="swaps-empty">
          {tr("swaps.empty")}
        </p>
      )}
      {!!sessions?.length && (
        <div className="stack" data-testid="swaps">
          {running.length > 0 && <SwapList title={tr("swaps.inProgress")} sessions={running} onOpen={setOpen} />}
          {over.length > 0 && <SwapList title={tr("swaps.past")} sessions={over} onOpen={setOpen} />}
        </div>
      )}
      <Callout tone="privacy">{tr("swaps.privacy.oneTime")}</Callout>
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// A new swap
// ---------------------------------------------------------------------------

/** The most of one token a value can hold: 2⁶³ − 1. */
const TOKEN_MAX = 2n ** 63n - 1n;
/** How long typing pauses before Minswap is asked for a quote: it limits how often it's asked. */
const QUOTE_PAUSE_MS = 600;
/** A quote older than this is asked for again before the funding is built on it. */
const QUOTE_FRESH_MS = 60_000;

/** What the private balance holds of a side. */
function heldOf(seedelf: Balances["seedelf"], id: string): string {
  if (id === "lovelace") return seedelf.lovelace;
  return seedelf.tokens.find((t) => t.policyId + t.assetName === id)?.quantity ?? "0";
}

/** A held token in the picker: its side, its second line, what's held, and whether it's on the wallet's list. */
type OwnPick = Pick & { sub: string; held: string; listed: boolean };

/**
 * ADA, then the private balance's tokens by name, with a second line and
 * what's held: one that isn't on the wallet's list says so, with its
 * fingerprint. NFTs aren't swapped on a DEX.
 */
function ownPicks(network: NetworkName, seedelf: Balances["seedelf"]): OwnPick[] {
  const views = sortTokens(
    seedelf.tokens.map((t) => viewToken(network, t)),
    "name",
  ).filter((v) => !v.nft);
  return [
    { ...ADA_PICK, sub: t("swaps.cardano"), held: seedelf.lovelace, listed: true },
    ...views.map((v) => {
      const text = tokenText(network, v.token);
      const mark = tokenMark(text);
      return {
        id: v.token.policyId + v.token.assetName,
        side: { label: text.label, decimals: tokenDecimals(network, v.token) },
        sub: mark ? mark.charAt(0).toUpperCase() + mark.slice(1) : v.sub,
        held: v.token.quantity,
        listed: text.listed,
      };
    }),
  ];
}

/** What the amount box takes for a side: its decimals, and no more than there can be. */
function rulesFor(p: Pick): AmountRules {
  if (p.id === "lovelace") return ADA_RULES;
  const { label, decimals } = p.side;
  return {
    decimals,
    max: TOKEN_MAX,
    notANumber: t(decimals ? "swaps.rules.notANumber" : "swaps.rules.notAWholeNumber"),
    tooPrecise: decimals
      ? t("swaps.rules.tooPrecise", { token: label, count: decimals })
      : t("swaps.rules.wholeUnits", { token: label }),
    tooMuch: t("swaps.rules.tooMuch", { token: label }),
  };
}

/** A big amount's class: smaller type once it's long, so it fits beside its token. */
const amountClass = (text: string, extra = "") =>
  `swap-card__amount${text.length > 10 ? " swap-card__amount--long" : ""}${extra}`;

/** A side's logo: ₳ for ADA, the wallet's listed logo for a token, or two letters. */
function SwapAvatar({ pick }: { pick: Pick }) {
  const network = useNetwork();
  if (pick.id === "lovelace") {
    return (
      <span className="avatar avatar--ada" aria-hidden="true">
        ₳
      </span>
    );
  }
  const token = tokenOf(pick.id);
  const logo = tokenInfo(network, token)?.logo;
  if (logo) return <img className="avatar avatar--logo" src={logo} alt="" />;
  return (
    <span className={`avatar avatar--tint-${tint(token.policyId)}`} aria-hidden="true">
      {initials(nameOf(pick))}
    </span>
  );
}

/** A card's token: its logo, name and a chevron, or Select token. Opens the picker. */
function TokenButton({ pick, what, testId, onClick }: { pick?: Pick; what: string; testId: string; onClick: () => void }) {
  const tr = useT();
  if (!pick) {
    return (
      <button type="button" className="swap-token swap-token--empty" onClick={onClick} aria-haspopup="dialog" data-testid={testId}>
        <PlusIcon size={16} />
        {tr("swaps.selectToken")}
        <ChevronDownIcon size={16} />
      </button>
    );
  }
  return (
    <button
      type="button"
      className="swap-token"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-label={tr("swaps.changeTokenLabel", { token: nameOf(pick), what })}
      title={tr("swaps.changeToken", { what })}
      data-testid={testId}
    >
      <SwapAvatar pick={pick} />
      <span className="swap-token__name">{nameOf(pick)}</span>
      <ChevronDownIcon size={16} />
    </button>
  );
}

/** One row of a quote's details. */
function Detail({ label, value, tone }: { label: string; value: ReactNode; tone?: "ok" | "warn" | "high" }) {
  return (
    <div className="swap-details__row">
      <dt>{label}</dt>
      <dd className={tone && tone !== "ok" ? `swap-impact--${tone}` : undefined}>{value}</dd>
    </div>
  );
}

export function NewSwap({
  seedelf,
  onCancel,
  onStarted,
  onWatch,
}: {
  seedelf: Balances["seedelf"];
  onCancel: () => void;
  /** The funding was sent: session `index` runs from here. */
  onStarted: (index: number, pending: PendingTx) => void;
  /** The funding was refused, but may have gone out all the same: session `index`'s page watches for it (DX-1). */
  onWatch?: (index: number) => void;
}) {
  const tr = useT();
  const amounts = useAmounts();
  const [pay, setPay] = useState<Pick>(ADA_PICK);
  const [get, setGet] = useState<Pick>();
  const [amount, setAmount] = useState("");
  // What the last edit of the amount changed or refused.
  const [note, setNote] = useState<string>();
  // Max set the amount: it follows Max down (followMax; 1.6.0's release review, R3-12).
  const [maxed, setMaxed] = useState(false);
  const [slippage, setSlippage] = useState(1);
  const [picking, setPicking] = useState<"pay" | "get">();
  const [settings, setSettings] = useState(false);
  const [quoted, setQuoted] = useState<{ quote: SwapQuote; at: number }>();
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string>();
  // Bumped to ask Minswap again for the same swap.
  const [again, setAgain] = useState(0);
  const [details, setDetails] = useState(false);
  const [inverted, setInverted] = useState(false);
  const [price, setPrice] = useState<AdaPrice | null>(null);
  // The review: the funding built, with the quote, its time and the picks it was built on, which the approval names.
  // The form stays live while it builds: drawn with the form's picks as they were by then, a pick changed meanwhile
  // named another token over the funding Start swap sends (chunk 51, e7a#1).
  const [out, setOut] = useState<{
    summary: SessionOutSummary;
    quote: SwapQuote;
    lovejoin?: SwapLovejoin;
    pay: Pick;
    get: Pick;
    at: number;
  }>();
  // The approval's switch: through Lovejoin, as Settings starts it, or directly (privacy review §4.1).
  const [through, setThrough] = useState(true);
  // Change on the approval (chunk 34's 34e): the pool the token it gets goes into, by its unit, null for none.
  const [pools, setPools] = useState<Record<string, string | null>>({});
  // The switch turned off on this review: built without the token's boxes, it stays to be turned back on (34f).
  const [turnedOff, setTurnedOff] = useState(false);
  const [busy, setBusy] = useState(false);
  // What's busy is the switch or Change building the review again, not Start swap (1.6.0's release review, 320-screens#3).
  const [rebuilding, setRebuilding] = useState(false);
  const [error, setError] = useState<string>();
  // Send was refused: the review gives way to building it again, or to watching one that may have gone out (DX-1).
  const [refusal, setRefusal] = useState<Refusal>();

  useEffect(() => {
    call("price", {}).then(setPrice, () => setPrice(null));
  }, []);

  const held = heldOf(seedelf, pay.id);
  // Home hands the form the private balance's unlocked side: with some of it locked, its figures are what's available,
  // as Make public says it, never all of the private balance (chunk 51, l3still#4).
  const someLocked = seedelf.locked.utxos > 0;
  const raw = parseQuantity(amount, pay.side.decimals);
  const tooMuch = !!raw && BigInt(raw) > BigInt(held);
  const getId = get?.id;
  const ask = useMemo<SwapAsk | undefined>(
    () => (getId && raw && raw !== "0" ? { amount: raw, tokenIn: pay.id, tokenOut: getId, slippage } : undefined),
    [pay.id, getId, raw, slippage],
  );

  // Minswap's quote, asked again whenever the swap changes, once typing pauses.
  useEffect(() => {
    setQuoteError(undefined);
    if (!ask) {
      setQuoting(false);
      return;
    }
    let live = true;
    setQuoting(true);
    const timer = setTimeout(() => {
      call("swap-quote", ask).then(
        (quote) => {
          if (!live) return;
          setQuoted({ quote, at: Date.now() });
          setQuoting(false);
        },
        (e: Error) => {
          if (!live) return;
          setQuoteError(e.message);
          setQuoting(false);
        },
      );
    }, QUOTE_PAUSE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [ask, again]);

  const current = quoted && ask && sameAsk(quoted.quote.ask, ask) ? quoted.quote : undefined;
  // While a new amount is quoted, the last quote for the same pair stays, dimmed.
  const shown =
    ask && quoted && quoted.quote.ask.tokenIn === ask.tokenIn && quoted.quote.ask.tokenOut === ask.tokenOut
      ? quoted.quote
      : undefined;
  const short = current && !tooMuch ? adaShort(seedelf.lovelace, current) : undefined;
  // In whole units, as if typed: Minswap sees the amount, and Max and Half are worked out from the private balance (§2.13).
  const max = wholeUnits(pay.id === "lovelace" ? maxAdaIn(held, quoted?.quote) : held, pay.side.decimals);
  const half = wholeUnits(halfOf(held, max), pay.side.decimals);
  // A token that's neither on the wallet's list nor verified by Minswap: anyone can name one like a known one (#20).
  // A DEX's order takes it all the same, so Review waits behind "Swap into it anyway", off for each token it gets, as
  // the sign window's switch is for each request (chunk 51, gap-g8#8).
  const unverified = current?.verified === false;
  const [anywayFor, setAnywayFor] = useState<string>();
  const anyway = !!getId && anywayFor === getId;
  const ready = !!current && !tooMuch && !short && (!unverified || anyway) && !quoteError;
  const level = shown ? impactLevel(shown.priceImpact) : "ok";

  const setTyped = (value: string) => {
    setAmount(value);
    setNote(undefined);
    setMaxed(false);
  };
  const fill = (quantity: string) => setTyped(quantity === "0" ? "" : formatQuantity(quantity, pay.side.decimals));

  // Pressed before any quote, Max kept nothing aside for the collateral's mix the quote then names: the amount it set
  // follows it down, so what's reviewed is Max's, funded with that mix (followMax; 1.6.0's release review, R3-12). Never
  // to nothing: there it stays, funded without that mix (its review of the fixes, LM-2).
  const followed = followMax(maxed, pay.id, raw, max);
  useEffect(() => {
    if (followed !== undefined) setAmount(formatQuantity(followed, pay.side.decimals));
  }, [followed, pay.side.decimals]);

  /** What's received becomes what's paid, and the other way round. */
  function flip() {
    if (!get) return;
    setPay(get);
    setGet(pay);
    setTyped(current ? formatQuantity(current.amountOut, get.side.decimals) : "");
  }

  function choose(which: "pay" | "get", p: Pick) {
    setPicking(undefined);
    // The other side's token: they change places.
    if ((which === "pay" ? get : pay)?.id === p.id) return flip();
    if (which === "get") return setGet(p);
    if (p.id !== pay.id) {
      setPay(p);
      setTyped("");
    }
  }

  /**
   * Builds the funding on the quote shown, asked again first when it's over a
   * minute old (prices move). False: the fresh quote is more than the private
   * balance has, which the form then says. `keepWay`: a review built again
   * keeps the way back the user chose on the one before, its switch and its
   * Change, built that way (chunk 34's 34f: the switch's way decides whether
   * the token's boxes are funded). `way` sets them anew. Built again from the
   * review (`keepWay`), it's the review's swap, its quote and picks, never
   * the form's: a pick changed while the first one built would build the
   * other pair under the same approval (chunk 51, e7a#1).
   */
  async function buildOut(keepWay = false, way?: { through?: boolean; pools?: Record<string, string | null> }): Promise<boolean> {
    const from = keepWay && out ? out : current && quoted && get ? { quote: current, at: quoted.at, pay, get } : undefined;
    if (!from) return false;
    let { quote, at } = from;
    if (Date.now() - at > QUOTE_FRESH_MS) {
      quote = await call("swap-quote", quote.ask);
      at = Date.now();
      // The form's quote too, where it holds the same swap's when this answers: not once a pick changed meanwhile and
      // that pick's own quote landed. Read against the render Review was pressed in, MIN's took the place of SNEK's, and
      // Back found the form waiting on a quote nothing asked for again (chunk 51, r2screens#2).
      const fresh = { quote, at };
      setQuoted((was) => (!was || sameAsk(was.quote.ask, fresh.quote.ask) ? fresh : was));
      if (adaShort(seedelf.lovelace, quote)) return false;
    }
    const wantThrough = way?.through ?? (keepWay ? through : undefined);
    const wantPools = way?.pools ?? (keepWay ? pools : {});
    // A token Minswap doesn't verify goes only with "Swap into it anyway" on for it, which the worker checks (gap-g8#8).
    const confirmed = quote.verified === false && anywayFor === from.get.id;
    const { lovejoin, ...summary } = await call("session-out-build", {
      quote,
      display: { in: from.pay.side, out: from.get.side },
      ...(wantThrough !== undefined ? { through: wantThrough } : {}),
      ...(Object.keys(wantPools).length ? { pools: wantPools } : {}),
      ...(confirmed ? { anyway: true } : {}),
    });
    setThrough(wantThrough ?? lovejoin?.on ?? false);
    setPools(wantPools);
    setTurnedOff(way?.through === false || (keepWay && turnedOff && wantThrough === false));
    setOut({ summary, quote, lovejoin, pay: from.pay, get: from.get, at });
    return true;
  }

  /**
   * The approval's switch or Change moved: the funding is built again that way (chunk 34's 34f), since a token's
   * boxes are funded only through Lovejoin, and only in the pool chosen. Its review gives way to the new one.
   */
  async function rebuild(way: { through?: boolean; pools?: Record<string, string | null> }) {
    if (busy) return;
    setBusy(true);
    setRebuilding(true);
    setError(undefined);
    try {
      if (!(await buildOut(true, way))) setOut(undefined);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
      setRebuilding(false);
    }
  }

  async function review(e: FormEvent) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await buildOut();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** A refused funding, built again on the next unused account; back to the form when that can't be done (DX-1). */
  async function buildAgain() {
    if (busy) return;
    // The refusal stays until the new review is in, so its button says Building…, never Sending… (PY-1's lesson).
    setBusy(true);
    setError(undefined);
    try {
      if (!(await buildOut(true))) setOut(undefined);
    } catch (err) {
      setOut(undefined);
      setError((err as Error).message);
    } finally {
      setRefusal(undefined);
      setBusy(false);
    }
  }

  async function send() {
    if (!out || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      // What the approval says of Lovejoin is kept with the swap: it comes back that way.
      const direct = out.lovejoin ? { direct: !through } : {};
      onStarted(out.summary.index, await call("session-out-submit", { txHash: out.summary.txHash, ...direct }));
    } catch (err) {
      // Its session was recorded before it was sent, so Send can't go again: build it again, or watch it (DX-1).
      const refused = await refusalOf(err, out.summary.index, out.summary.txHash);
      if (refused) setRefusal(refused);
      else setError((err as Error).message);
      setBusy(false);
    }
  }

  if (out) {
    return (
      <Screen
        title={tr("swaps.review.title")}
        titleId="swap-fund-review"
        review
        onBack={() => {
          // The review's alert doesn't follow the user back to the form (DX-1).
          setOut(undefined);
          setRefusal(undefined);
          setError(undefined);
        }}
        backDisabled={busy}
        aside={tr("swaps.review.nothingSent")}
        error={error}
        foot={
          refusal ? (
            <SessionRefusedFoot
              refusal={refusal}
              busy={busy}
              onAgain={() => void buildAgain()}
              onWatch={onWatch && (() => onWatch(out.summary.index))}
            />
          ) : (
            <SendButton label={tr("swaps.review.start")} busy={busy} rebuilding={rebuilding} onClick={() => void send()} />
          )
        }
      >
        {/* The swap built, by the picks it was built on (e7a#1). */}
        <SwapApproval
          summary={out.summary}
          quote={out.quote}
          lovejoin={out.lovejoin}
          pay={out.pay}
          get={out.get}
          through={through}
          onThrough={(on) => void rebuild({ through: on })}
          onPool={(unit, pool) => void rebuild({ pools: { ...pools, [unit]: pool } })}
          turnedOff={turnedOff}
          // A refused funding's foot watches or builds it again: the switch and Change wait (34f's review, 2).
          busy={busy || !!refusal}
          before={homeBalance(seedelf)}
        />
        <TxDetailButton txHash={out.summary.txHash} parts={out.summary.parts} testId="swap-out-tx" />
      </Screen>
    );
  }

  const outText = shown && get ? formatQuantity(shown.amountOut, get.side.decimals) : "";
  const fiat = (id: string, quantity?: string) =>
    id === "lovelace" && quantity && quantity !== "0" && price ? `≈ ${formatFiat(quantity, price)}` : "";
  const cta = !get
    ? tr("swaps.cta.selectToken")
    : !raw || raw === "0"
      ? tr("swaps.cta.enterAmount")
      : tooMuch
        ? tr("swaps.cta.notEnough", { token: nameOf(pay) })
        : !current
          ? tr("swaps.cta.quoting")
          : unverified && !anyway
            ? tr("swaps.cta.unverified")
            : short
              ? tr("swaps.cta.notEnoughAda")
              : busy
                ? tr("common.building")
                : tr("swaps.cta.review");

  return (
    <Screen
      onSubmit={review}
      title={tr("swaps.form.title")}
      titleId="swap-title"
      onBack={onCancel}
      backDisabled={busy}
      aside={tr("swaps.form.aside")}
      error={error ?? quoteError}
      foot={
        quoteError && !error ? (
          <button type="button" className="primary" onClick={() => setAgain((n) => n + 1)}>
            {tr("common.tryAgain")}
          </button>
        ) : (
          <>
            {/* Over the button it unlocks, as the sign window's switch is: off for each token it gets (gap-g8#8). */}
            {unverified && getId && (
              <div className="setting-row" data-testid="swap-unverified-anyway">
                <span id="swap-unverified-anyway-label">{tr("swaps.warn.unverifiedAnyway")}</span>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-checked={anyway}
                  aria-labelledby="swap-unverified-anyway-label"
                  onClick={() => setAnywayFor(anyway ? undefined : getId)}
                  disabled={busy}
                />
              </div>
            )}
            <button type="submit" className="primary" disabled={!ready || busy}>
              {cta}
            </button>
          </>
        )
      }
    >
      {/* The slippage, said with its value where the swap is set up, not behind an unlabelled icon in the header;
          amber once it's high (chunk 23's second review, DX-4). */}
      <button
        type="button"
        className={slippage >= SLIPPAGE_HIGH ? "chip swap-slippage swap-slippage--high" : "chip swap-slippage"}
        onClick={() => setSettings(true)}
        aria-haspopup="dialog"
        data-testid="swap-slippage"
      >
        <SlidersIcon size={14} />
        {tr("swaps.slippageIs", { percent: formatPercent(slippage) })}
      </button>
      <div className="swap-cards">
        <div className="swap-card">
          <div className="swap-card__head">
            <label htmlFor="swap-amount">{tr("swaps.youPay")}</label>
            <span className="swap-card__quick">
              <button
                type="button"
                className="link"
                onClick={() => fill(half)}
                disabled={half === "0"}
                aria-label={tr("swaps.halfOf", { token: nameOf(pay) })}
                title={tr(pay.side.decimals ? "swaps.halfWhole" : "swaps.half")}
              >
                {tr("swaps.half")}
              </button>
              <button
                type="button"
                className="link"
                onClick={() => {
                  fill(max);
                  setMaxed(true);
                }}
                disabled={max === "0"}
                aria-label={tr("swaps.maxOf", { token: nameOf(pay) })}
                title={
                  pay.id === "lovelace"
                    ? tr("swaps.maxAda")
                    : pay.side.decimals
                      ? tr("swaps.maxToken", { token: pay.side.label })
                      : tr("swaps.maxAll")
                }
              >
                {tr("swaps.max")}
              </button>
            </span>
          </div>
          <div className="swap-card__main">
            <AmountField
              id="swap-amount"
              className={amountClass(amount)}
              placeholder="0.0"
              value={amount}
              clean={(previous, text) => sanitizeAmount(previous, text, rulesFor(pay))}
              onChange={(value, why) => {
                setAmount(value);
                setNote(why);
                setMaxed(false);
              }}
              aria-invalid={tooMuch || undefined}
              autoFocus
            />
            <TokenButton pick={pay} what={tr("swaps.what.pay")} testId="swap-from" onClick={() => setPicking("pay")} />
          </div>
          <div className="swap-card__foot">
            <span>{fiat(pay.id, raw)}</span>
            <span
              className={tooMuch ? "swap-card__held swap-card__held--short" : "swap-card__held"}
              title={tr(someLocked ? "swaps.inPrivateAvailable" : "swaps.inPrivate")}
              data-testid="swap-held"
            >
              <WalletIcon size={14} />
              {amounts.quantity(held, pay.side.decimals)}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="swap-flip"
          onClick={flip}
          disabled={!get}
          aria-label={tr("swaps.switchLabel")}
          title={tr("swaps.switch")}
        >
          <ArrowDownIcon size={18} />
        </button>
        <div className="swap-card">
          <div className="swap-card__head">
            <span className="label" id="swap-out-label">
              {tr("swaps.youReceive")}
            </span>
          </div>
          <div className="swap-card__main">
            <output
              className={amountClass(outText, !outText ? " swap-card__amount--empty" : quoting ? " swap-card__amount--waiting" : "")}
              aria-labelledby="swap-out-label"
              aria-busy={quoting}
              data-testid="swap-out"
            >
              {outText || "0.0"}
            </output>
            <TokenButton pick={get} what={tr("swaps.what.get")} testId="swap-to" onClick={() => setPicking("get")} />
          </div>
          <div className="swap-card__foot">
            <span>{get && fiat(get.id, shown?.amountOut)}</span>
            {get && (
              <span className="swap-card__held" title={tr(someLocked ? "swaps.inPrivateAvailable" : "swaps.inPrivate")}>
                <WalletIcon size={14} />
                {amounts.quantity(heldOf(seedelf, get.id), get.side.decimals)}
              </span>
            )}
          </div>
        </div>
      </div>
      {note && <p className="field-note">{note}</p>}
      {tooMuch && (
        <p className="field-note" data-testid="swap-short">
          {tr(someLocked ? "swaps.tooMuchAvailable" : "swaps.tooMuch", { held: amountOf(held, pay, amounts.quantity) })}
        </p>
      )}
      {/* Max is less than the balance: it says why, on the page, not only in its label (DX-4). With what its funding adds
          for its collateral's mix, kept aside where a 5 ₳ pool takes the collateral, and said as what that mix may take
          where it may not go: nothing the wallet read lately says the pool takes it, or the fill may not keep it, as the
          approval would say (1.6.0's release review, 323-worker#0, R3-11; its review of the fixes, fx-promise). */}
      {pay.id === "lovelace" && max !== "0" && raw === max && (
        <p className="note" data-testid="swap-max-note">
          {tr(
            !quoted?.quote.collateralReserve
              ? "swaps.maxNote"
              : quoted.quote.collateralMix === "mixed"
                ? "swaps.maxNoteMixed"
                : "swaps.maxNoteMaybe",
            { max: amounts.ada(max), aside: amounts.ada((BigInt(held) - BigInt(max)).toString()) },
          )}
        </p>
      )}
      {unverified && get && <Unverified pick={get} />}
      {short && current && (
        <p className="field-note" data-testid="swap-short">
          {tr(someLocked ? "swaps.shortAvailable" : "swaps.short", {
            takes: formatAda(current.fund.lovelace),
            collateral: formatAda(current.collateral),
            held: amounts.ada(seedelf.lovelace),
          })}
        </p>
      )}
      {shown && get && (
        <div className={current ? "swap-details" : "swap-details swap-details--stale"} data-testid="swap-details">
          <div className="swap-rate">
            <button
              type="button"
              className="swap-rate__text"
              onClick={() => setInverted(!inverted)}
              title={tr("swaps.turnRate")}
              data-testid="swap-rate"
            >
              {inverted
                ? tr("swaps.rate", {
                    one: nameOf(get),
                    rate: rateOf(shown.amountOut, get.side.decimals, shown.amountIn, pay.side.decimals),
                    other: nameOf(pay),
                  })
                : tr("swaps.rate", {
                    one: nameOf(pay),
                    rate: rateOf(shown.amountIn, pay.side.decimals, shown.amountOut, get.side.decimals),
                    other: nameOf(get),
                  })}
            </button>
            {level !== "ok" && !details && (
              <span className={`swap-rate__impact swap-impact--${level}`}>
                {tr("swaps.impact", { percent: formatPercent(shown.priceImpact) })}
              </span>
            )}
            <button
              type="button"
              className="icon-button icon-button--small"
              onClick={() => setAgain((n) => n + 1)}
              disabled={quoting}
              aria-label={tr("swaps.askAgain")}
              title={tr("swaps.askAgain")}
            >
              <span className={quoting ? "spin" : "swap-rate__icon"}>
                <RefreshIcon size={14} />
              </span>
            </button>
            <button
              type="button"
              className="icon-button icon-button--small"
              onClick={() => setDetails(!details)}
              aria-expanded={details}
              aria-controls="swap-quote-rows"
              aria-label={tr("swaps.quoteDetails")}
              title={tr(details ? "swaps.hideDetails" : "swaps.showDetails")}
            >
              <span className={details ? "swap-chevron swap-chevron--open" : "swap-chevron"}>
                <ChevronDownIcon size={16} />
              </span>
            </button>
          </div>
          {details && (
            <dl className="swap-details__rows" id="swap-quote-rows" data-testid="swap-quote-rows">
              <Detail label={tr("swaps.detail.atLeast")} value={amountOf(shown.minAmountOut, get)} />
              <Detail label={tr("swaps.detail.impact")} value={formatPercent(shown.priceImpact)} tone={level} />
              <Detail
                label={tr("swaps.slippage")}
                value={
                  <button type="button" className="link" onClick={() => setSettings(true)}>
                    {formatPercent(slippage)}
                  </button>
                }
              />
              <Detail label={tr("swaps.detail.route")} value={shown.route.join(tr("histories.list.comma"))} />
              <Detail label={tr("swaps.detail.dexFee")} value={`${formatAda(shown.dexFee)}\u00a0₳`} />
              {shown.aggregatorFee !== "0" && (
                <Detail label={tr("swaps.detail.minswapFee")} value={`${formatAda(shown.aggregatorFee)}\u00a0₳`} />
              )}
              {/* None for a swap against a DEX's pools: there's no order (chunk 24). */}
              {shown.deposits !== "0" && (
                <Detail
                  label={tr("swaps.detail.deposit")}
                  value={tr("swaps.detail.depositValue", { ada: formatAda(shown.deposits) })}
                />
              )}
            </dl>
          )}
        </div>
      )}
      {!shown && quoting && (
        <p className="note swap-asking">
          <span className="spin">
            <SpinnerIcon size={14} />
          </span>
          {tr("swaps.asking")}
        </p>
      )}
      {level === "high" && shown && (
        <Callout tone="warn" testId="swap-impact-warning">
          {tr("swaps.warn.impact", { percent: formatPercent(shown.priceImpact), token: nameOf(pay) })}
        </Callout>
      )}
      {/* On the form too, not only in the slippage's dialog (DX-4). */}
      <SlippageWarning slippage={slippage} testId="swap-slippage-high" />
      <Callout tone="privacy" testId="swap-quote-privacy">{tr("swaps.privacy.quote")}</Callout>
      {picking && (
        <TokenSelect
          which={picking}
          seedelf={seedelf}
          chosen={picking === "pay" ? pay.id : get?.id}
          onPick={(p) => choose(picking, p)}
          onClose={() => setPicking(undefined)}
        />
      )}
      {settings && <SlippageSettings value={slippage} onChange={setSlippage} onClose={() => setSettings(false)} />}
    </Screen>
  );
}

/**
 * A swap's approval, under its Send: the swap, the funding payment, what
 * then happens by itself, and how it comes back (LovejoinChoice).
 * `lovejoin`: the quote's Lovejoin, checked against the pool at Review.
 * `before`: the private balance as Home shows it, for "Private balance
 * after".
 */
export function SwapApproval({
  summary,
  quote,
  lovejoin: l,
  pay,
  get,
  through,
  onThrough,
  onPool,
  turnedOff = false,
  busy,
  before,
}: {
  summary: SessionOutSummary;
  quote: SwapQuote;
  lovejoin?: SwapLovejoin;
  pay: Pick;
  get: Pick;
  through: boolean;
  /** The switch moved: the funding is built again that way. */
  onThrough: (through: boolean) => void;
  /** Change picked another pool for the token it gets, by its unit, or none (null). */
  onPool?: (unit: string, pool: string | null) => void;
  /** The switch was turned off on this review: it stays, to be turned back on. */
  turnedOff?: boolean;
  busy: boolean;
  before?: string;
}) {
  const tr = useT();
  const network = useNetwork();
  const [swapPart, collateral] = summary.payments;
  const got = get.id === "lovelace" ? undefined : tokenText(network, tokenOf(get.id));
  const adaOut = quote.ask.tokenOut === "lovelace";
  // The token it gets, through a pool of it (chunk 34's 34e): its boxes are funded beside the swap, as built.
  const way = through ? l?.ways?.[0] : undefined;
  const tokenBoxes = way?.pool ? way.boxes : 0;
  const tokenFund = through && l?.fund ? BigInt(l.fund) : 0n;
  // Lovejoin would take something, now or after a stop or a refund, or the token's boxes, or it was turned off for
  // them: the approval says which way it comes back. Built with the switch off, the token's boxes aren't worked out,
  // so the switch stays, to turn back on (34f's review, 4).
  const any =
    !!l && ((turnedOff && !through) || l.boxes > 0 || !!l.of || !!l.ifStopped || !!l.ways?.some((w) => w.boxes > 0 || w.direct));
  // What of the token it gets goes into no box, which comes back directly beside its boxes (34f's review, 3). Less
  // than a box, or more: the boxes are counted on the least it asks for and capped by the pool's room and a chain, so
  // the note never calls it less than a box (1.6.0's release review, UI-3).
  const rest =
    way?.pool && way.boxes > 0 && way.quantity ? BigInt(quote.amountOut) - BigInt(way.boxes) * BigInt(way.quantity) : 0n;
  // What a stop brings back through Lovejoin instead: the funding's ADA for an ADA swap, and the token's boxes' (34f's
  // review, 8), as the worker prices it.
  const stopFunded = (quote.ask.tokenIn === "lovelace" ? BigInt(quote.fund.lovelace) : 0n) + BigInt(l?.fund ?? "0");
  // Its return goes through Lovejoin, and the pool takes a box: its mixes and their way back are costs too.
  const mixes = through && !!l && !l.skipped && l.boxes > 0;
  // What leaves now, what it all costs and what comes back, as the other reviews say it (blind test §9.8, T10: one
  // Start swap approves three transactions, and the tester added up Transaction details to find what left). The
  // token's boxes' mixes and their way back are Lovejoin's costs too; their ADA comes back with each box (34f).
  const paid = summary.payments.reduce((sum, p) => sum + BigInt(p.lovelace), 0n);
  const lovejoinCosts = mixes || tokenBoxes > 0 ? lovejoinOf(mixes ? l : undefined, tokenBoxes > 0 ? way : undefined) : undefined;
  // Its return mixes its collateral: its 5 ₳ comes back later, in a box of its own, giveme.my backing that mix
  // (1.6.0's release review, 323-worker#6, x-privacy#1). Said so only where the worker found its funding paid that mix's
  // reserve and its fill keeps it for that mix; where a 5 ₳ pool may take it otherwise, the Plan's words are the plain
  // ones and a line says it's mixed only if enough is left (the worker's `collateralMix`; its review of the fixes,
  // fx-promise).
  const collateralMixed = summary.collateralMix === "mixed";
  // A cost only where its funding paid for it, which the totals counted as coming back (323-worker#1).
  const mixCost = summary.collateralReserve ? COLLATERAL_MIX_COST : 0n;
  const costs = swapCosts(quote, { paid, fee: BigInt(summary.fee.total) }, lovejoinCosts, mixCost);
  // What the funding pays for the swap itself, apart from the token's boxes (34e's fixes' review, 2).
  // Less what it pays for its collateral's mix, which a row of its own shows.
  const forSwap = (BigInt(swapPart!.lovelace) - tokenFund - BigInt(summary.collateralReserve ?? "0")).toString();
  const tokensOut = new Set(summary.payments.flatMap((p) => p.tokens.map(tokenKey))).size;
  return (
    <>
      <div className="swap-summary" data-testid="swap-summary">
        <div className="swap-summary__row">
          <SwapAvatar pick={pay} />
          <span className="swap-summary__label">{tr("swaps.youPay")}</span>
          <span className="swap-summary__amount">{amountOf(quote.amountIn, pay)}</span>
        </div>
        <div className="swap-summary__row">
          <SwapAvatar pick={get} />
          <span className="swap-summary__label">{tr("swaps.youReceive")}</span>
          <span className="swap-summary__amount">≈ {amountOf(quote.amountOut, get)}</span>
        </div>
        <p className="swap-summary__foot">
          {tr("swaps.summary.foot", {
            least: amountOf(quote.minAmountOut, get),
            slippage: formatPercent(quote.ask.slippage),
            impact: formatPercent(quote.priceImpact),
            route: quote.route.join(tr("histories.list.comma")),
          })}
        </p>
        {got && !got.listed && quote.verified && (
          <p className="swap-summary__foot" data-testid="swap-out-unlisted">
            {tr("swaps.summary.unlisted", { token: got.label, fingerprint: got.fingerprint })}
          </p>
        )}
      </div>
      {/* By the minimum, its own line: the wallet asks Minswap for it, and can't read it back from the order Minswap
          builds (chunk 23's second review, DX-2). Reading it would mean decoding each DEX's order datum. A swap
          against Danogo's pools has no order: the wallet reads what it gives, and won't sign less (chunk 24). */}
      {!quote.againstPools && (
        <Callout tone="warn" testId="swap-minimum-trust">
          {tr("swaps.review.warn.minimum", { least: amountOf(quote.minAmountOut, get) })}
        </Callout>
      )}
      <SlippageWarning slippage={quote.ask.slippage} testId="swap-slippage-high" />
      <h2>{tr("lovejoin.review.firstFunded")}</h2>
      <ReviewRows testId="swap-fund-review">
        <Row label={tr("lovejoin.review.to")} value={tr("lovejoin.privateSession", { number: summary.index + 1 })} strong />
        <Row label={tr("lovejoin.review.account")} value={shortHex(summary.address, 16, 8)} title={summary.address} />
        {/* Not bold, and not "For the swap": above the 5 ₳ and the fee, it read as the total (blind test T10). The
            total is its own row now. */}
        <Row label={tr("swaps.review.forSwap")} value={fundText(forSwap, swapPart!.tokens, pay.side, network)} />
        <FundParts quote={quote} funded={forSwap} />
        {/* The token's boxes, funded beside the swap: their ADA comes back with each box, their mixes don't (34e). */}
        {tokenFund > 0n && way && (
          <TokenBoxesRows way={way} fund={tokenFund} box={way.pool ? l?.values?.[way.pool] : undefined} token={got?.label ?? ""} />
        )}
        <Row label={tr("lovejoin.review.itsCollateral")} value={tr("swaps.review.comesBack", { ada: formatAda(collateral!.lovelace) })} />
        <CollateralReserveRow reserve={summary.collateralReserve} />
        <Row label={tr("review.fee")} value={`${formatAda(summary.fee.total)}\u00a0₳`} />
        {/* Too much for one transaction: funded as several, every one needed (the owner's call, 2026-10-21). */}
        {summary.parts && <Row label={tr("review.parts")} value={String(summary.parts.length)} />}
        {/* What leaves, and the balance after, as every other review says them. The change isn't a row, as it isn't
            on theirs: beside the balance, "back to your private balance" read as what would be left (ReviewTotals). */}
        <TotalRows side="private" leaving={costs.leaving} before={before} tokens={tokensOut} />
      </ReviewRows>
      {summary.parts && (
        <p className="note" data-testid="swap-fund-parts">
          {joinSentences([
            tr("review.fundingPartsNote", { count: summary.parts.length }),
            summary.parts.some((p) => p.waits) && tr("review.partsWait", { count: summary.parts.filter((p) => p.waits).length }),
          ])}
        </p>
      )}
      <SwapCosts quote={quote} get={get} costs={costs} />
      <h2>{tr("lovejoin.review.thenItself")}</h2>
      <Plan lovejoin={mixes} adaOut={adaOut} pools={!!quote.againstPools} tokenBoxes={tokenBoxes > 0} collateral={collateralMixed} />
      <p className="note" data-testid="swap-approves">
        {tr(quote.againstPools ? "swaps.review.approvesPools" : "swaps.review.approves")}
      </p>
      {any && (
        <LovejoinChoice
          lovejoin={l!}
          funded={stopFunded.toString()}
          // A token a pool takes is on the wallet's list, so its ticker alone names it, with no mark to add.
          rest={rest > 0n ? `${formatQuantity(rest.toString(), get.side.decimals)} ${got?.label ?? get.side.label}` : undefined}
          through={through}
          onThrough={onThrough}
          onPool={onPool}
          busy={busy}
        />
      )}
      {l && !any && (
        <p className="note" data-testid="swap-lovejoin">
          {tr(collateralMixed ? "swaps.review.noBoxMixed" : "swaps.review.noBox")}
        </p>
      )}
      {/* What it gets makes no box of its pool: said, with no Change to make (34f). */}
      {l && !any && through && l.ways && <TokenWays ways={l.ways} values={l.values} busy={busy} funded />}
      <Callout tone="privacy">{tr("swaps.review.privacy.links")}</Callout>
      <HistoriesNote histories={summary.histories} session={summary.index} testId="swap-histories" />
      <GivemeNote funding account={summary.collateralAccount} />
      {/* Its return runs by itself, its collateral's mix under giveme.my's collateral: said where it's approved, as a
          return reviewed by hand says it (CollateralTailNote; 1.6.0's release review, x-privacy#1), by the one rule
          (fx-promise). */}
      <CollateralMixLine mix={summary.collateralMix} mixed="swaps.review.privacy.collateralMix" testId="swap-collateral-mix" />
    </>
  );
}

/**
 * What a swap costs, all told, and what comes back (blind test §9.8, T10):
 * the DEX's fee, Minswap's, the network fees of its transactions (this
 * payment's exact, the later ones' about SESSION_FEE_ESTIMATE each, a swap
 * against a DEX's pools POOL_SWAP_FEE_ESTIMATE, as nothing has built them
 * yet), and Lovejoin's when its return goes through
 * it; then what comes back into the private balance: what's received, and
 * the ADA that isn't used up. Exported for its test.
 */
export function SwapCosts({
  quote,
  get,
  costs,
}: {
  quote: SwapQuote;
  get: Pick;
  costs: ReturnType<typeof swapCosts>;
}) {
  const tr = useT();
  const about = (lovelace: bigint) => adaText(toCents(lovelace));
  return (
    <>
      <h2>{tr("swaps.costs.title")}</h2>
      {/* The total first, what it's made of set in under it, as Lovejoin's page says a mix's cost (visual review). */}
      <ReviewRows testId="swap-costs">
        <Row label={tr("swaps.costs.total")} value={about(costs.cost)} strong testId="swap-cost-total" />
        <Row label={tr("swaps.detail.dexFee")} value={adaText(quote.dexFee)} part />
        {quote.aggregatorFee !== "0" && <Row label={tr("swaps.detail.minswapFee")} value={adaText(quote.aggregatorFee)} part />}
        <Row label={tr("swaps.costs.network")} value={about(costs.networkFees)} part />
        {costs.lovejoin > 0n && <Row label={tr("swaps.costs.lovejoin")} value={about(costs.lovejoin)} part />}
        {/* Its collateral's mix, where the funding pays for it: its own part, so the parts still add up to the total. */}
        {costs.collateral > 0n && <Row label={tr("lovejoin.collateralMix.label")} value={about(costs.collateral)} part />}
        <Row
          label={tr("swaps.costs.back")}
          value={
            get.id === "lovelace"
              ? tr("swaps.costs.backAda", { ada: aboutAda(costs.back) })
              : tr("swaps.costs.backToken", { token: amountOf(quote.amountOut, get), ada: aboutAda(costs.back) })
          }
          testId="swap-comes-back"
        />
      </ReviewRows>
      {/* Which transactions the network fees are, and that the later ones come out of the room for them: "Three
          transactions, three network fees" gave a figure for the first only (blind test T10). This payment's own is
          its row above. */}
      <p className="note" data-testid="swap-costs-note">
        {quote.againstPools
          ? tr(costs.later > 2 ? "swaps.costs.notePoolsLovejoin" : "swaps.costs.notePools", {
              swap: aboutAda(POOL_SWAP_FEE_ESTIMATE),
              each: aboutAda(SESSION_FEE_ESTIMATE),
            })
          : tr(costs.later > 2 ? "swaps.costs.noteLovejoin" : "swaps.costs.note", { each: aboutAda(SESSION_FEE_ESTIMATE) })}
      </p>
    </>
  );
}

/** Each way back the Plan says, with the collateral's 5 ₳ in a Lovejoin box of its own, later (Plan `collateral`). */
const COLLATERAL_LATER = {
  "swaps.plan.backAdaOut": "swaps.plan.backAdaOutMixed",
  "swaps.plan.backDirect": "swaps.plan.backDirectMixed",
  "swaps.plan.backTokenOut": "swaps.plan.backTokenOutMixed",
  "swaps.plan.backTokenPool": "swaps.plan.backTokenPoolMixed",
} as const satisfies Record<string, I18nKey>;

/**
 * What happens after Send, as the swap's own page then shows it: the
 * timeline's four steps, none taken yet. `lovejoin`: the return goes through
 * Lovejoin first; `adaOut`: the proceeds are ADA, so they go through it too.
 * The least the order asks for is said above it, once. `pools`: the route
 * swaps against a DEX's pools (Danogo's), with no order, and is filled in
 * the swap itself (chunk 24). `collateral`: its collateral is mixed (the
 * worker's `collateralMix`), so its 5 ₳ comes back later, in a box of its
 * own, never with the rest (1.6.0's release review, 323-worker#6; its review
 * of the fixes, fx-promise).
 */
export function Plan({
  lovejoin,
  adaOut,
  pools = false,
  tokenBoxes = false,
  collateral = false,
}: {
  lovejoin: boolean;
  adaOut: boolean;
  pools?: boolean;
  /** The token it gets goes through a pool of its own, in boxes funded now (chunk 34's 34e). */
  tokenBoxes?: boolean;
  collateral?: boolean;
}) {
  const tr = useT();
  // The proceeds in boxes, the spare ADA too where it pays for a box; or the spare ADA alone; or nothing.
  const back = tokenBoxes
    ? lovejoin
      ? "swaps.plan.backAdaOut"
      : "swaps.plan.backTokenPool"
    : !lovejoin
      ? "swaps.plan.backDirect"
      : adaOut
        ? "swaps.plan.backAdaOut"
        : "swaps.plan.backTokenOut";
  const steps = [
    [tr("swaps.plan.funded"), tr("swaps.plan.fundedSub")],
    [tr(pools ? "swaps.plan.swapped" : "swaps.plan.ordered"), tr("swaps.plan.orderedSub")],
    [tr("swaps.plan.filled"), tr(pools ? "swaps.step.filledInSwap" : "swaps.plan.filledSub")],
    [tr("swaps.plan.back"), tr(collateral ? COLLATERAL_LATER[back] : back)],
  ];
  return (
    <div className="timeline" data-testid="swap-steps">
      <ol className="timeline__steps">
        {steps.map(([title, sub], i) => (
          <li key={title} className="timeline__step">
            <span className="timeline__icon" aria-hidden="true">
              {i + 1}
            </span>
            <span className="timeline__title">{title}</span>
            <p className="timeline__sub">{sub}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Why Lovejoin's pool takes nothing now, as the worker says it, opening a sentence of its own (swaps.lovejoin.warn.pool,
 * swaps.stop.poolShort): its first letter a capital, where its language has one, as asSentence gives it one. The
 * reason a return keeps for no 5 ₳ pool opens with the wallet, set after a colon in a return's own frames (1.8.0's
 * release review, O4).
 */
const opening = (why: string) => `${why.charAt(0).toUpperCase()}${why.slice(1)}`;

/**
 * How a swap comes back, on its approval (privacy review §4.1): a switch,
 * through Lovejoin as Settings starts it, or directly, kept with the swap.
 * Through it: what that takes (LovejoinCost), what a stop or a refund of an
 * ADA swap's order would take instead, since its whole funding then comes
 * back (`ifStopped`, §2.8), or why Lovejoin's pool takes nothing now
 * (`skipped`, §2.7). `funded`: the funding's ADA for the swap.
 */
export function LovejoinChoice({
  lovejoin: l,
  funded,
  rest,
  through,
  onThrough,
  onPool,
  busy,
}: {
  lovejoin: SwapLovejoin;
  funded: string;
  /** The token it gets that's less than a box, about: it comes back directly, beside its boxes. */
  rest?: string;
  through: boolean;
  onThrough: (through: boolean) => void;
  /** Change, for the token it gets (chunk 34's 34e): another of its pools, or none. */
  onPool?: (unit: string, pool: string | null) => void;
  busy: boolean;
}) {
  const tr = useT();
  // What goes through Lovejoin: the spare ADA's boxes, where the 5 ₳ pool takes them; the token's, in its pool.
  const tokenBoxes = through ? (l.ways ?? []).reduce((sum, w) => sum + (w.pool ? w.boxes : 0), 0) : 0;
  const ada = through && !l.skipped && l.boxes > 0;
  const cost = ada || tokenBoxes > 0;
  const stopped = through && !l.skipped ? l.ifStopped : undefined;
  return (
    <>
      <div className="setting-row">
        <span className="stack-tight">
          <span id="swap-lovejoin-label">{tr("swaps.lovejoin.label")}</span>
          {/* On while the pool has no room now: the switch says it doesn't apply as things are, as the note under
              it does (chunk 23's second review, DX-3). */}
          <span className="note" id="swap-lovejoin-note" data-testid="swap-lovejoin-choice">
            {tr(
              !through
                ? "swaps.lovejoin.privacy.off"
                : tokenBoxes > 0
                  ? "swaps.lovejoin.privacy.onToken"
                  : l.skipped
                    ? "swaps.lovejoin.privacy.onPoolShort"
                    : "swaps.lovejoin.privacy.on",
            )}
          </span>
        </span>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={through}
          aria-labelledby="swap-lovejoin-label"
          aria-describedby="swap-lovejoin-note"
          onClick={() => onThrough(!through)}
          disabled={busy}
          data-testid="swap-lovejoin-switch"
        />
      </div>
      {through && l.skipped && (
        <Callout tone="warn" testId="swap-lovejoin-pool">
          {tr("swaps.lovejoin.warn.pool", { why: opening(l.skipped) })}
        </Callout>
      )}
      {/* The token it gets, through a pool of it, with Change (chunk 34's 34e and 34f); its boxes' costs below. */}
      {through && l.ways && <TokenWays ways={l.ways} values={l.values} busy={busy} onChange={onPool} funded />}
      {through && tokenBoxes > 0 && rest && (
        <p className="note" data-testid="swap-token-rest">
          {tr("swaps.lovejoin.privacy.tokenRest", { rest })}
        </p>
      )}
      {cost && <LovejoinCost lovejoin={l} ada={ada} />}
      {/* Four boxes a mix asked, and it goes three: why (chunk 34's D3). Only where something goes through Lovejoin:
          where its pool takes nothing, the one true line is that it comes back directly (1.6.0's release review,
          319-worker#0). */}
      {cost && <WidthNote fellBack={l.fellBack} testId="swap-width-fell-back" />}
      {stopped && (
        <p className="note" data-testid="swap-lovejoin-stopped">
          {tr("swaps.lovejoin.ifStopped", {
            ada: formatAda(funded),
            boxes: boxesText(stopped),
            mixFees: formatAda(stopped.mixFees),
            backFees: formatAda(stopped.withdrawFees),
            delay: delayText(l.delay),
          })}
        </p>
      )}
      {through && !cost && (
        <p className="note" data-testid="lovejoin-unaudited">
          {LOVEJOIN_UNAUDITED()}
        </p>
      )}
    </>
  );
}

/**
 * About how many boxes of 5 ₳, the 5 ₳ pool's (sessions.ts priced, chunk 44): at most, or as many as the pool has room
 * for now (`of`: what the ADA pays for). They said 10 ₳, the classic pool's, after 44b moved them (1.8.0's release
 * review, W1).
 */
function boxesText(l: { boxes: number; of?: number }): string {
  return l.of
    ? t("swaps.boxes.roomFor", { count: l.boxes, of: l.of })
    : t("swaps.boxes.atMost", { count: l.boxes });
}

/**
 * What bringing the session back through Lovejoin is expected to take, from
 * the worker's quote: the boxes (at most: the pool may take fewer, or none;
 * or as many as the pool has room for at Review), their mixes and fees, and
 * the fees to bring each back, after its wait. Which money goes through it
 * (the proceeds too when they're ADA, launch review #26) is the Plan's last
 * step, said once.
 */
export function LovejoinCost({ lovejoin: l, ada = true }: { lovejoin: SwapLovejoin; ada?: boolean }) {
  const tr = useT();
  // The token's boxes, through its own pool (chunk 34's 34e): their mixes and their way back, beside the ADA's.
  const tokens = (l.ways ?? []).filter((w) => w.pool && w.boxes > 0);
  const mixes = (ada ? l.mixes : 0) + tokens.reduce((sum, w) => sum + w.mixes, 0);
  const mixFees = (ada ? BigInt(l.mixFees) : 0n) + tokens.reduce((sum, w) => sum + BigInt(w.mixFees), 0n);
  const withdrawFees = (ada ? BigInt(l.withdrawFees) : 0n) + tokens.reduce((sum, w) => sum + BigInt(w.withdrawFees), 0n);
  const mixed = tr("lovejoin.mix.depthAndMixes", { count: l.depth, mixes: tr("amount.mixes", { count: mixes }) });
  return (
    <>
      <h2>{tr("swaps.cost.title")}</h2>
      <ReviewRows testId="swap-lovejoin-cost">
        {ada && (
          <Row
            label={tr("swaps.cost.boxesLabel")}
            value={l.of ? tr("swaps.cost.boxesOf", { boxes: l.boxes, of: l.of }) : tr("swaps.cost.boxesAtMost", { boxes: l.boxes })}
          />
        )}
        <Row label={tr("lovejoin.mixedLabel")} value={l.width === 4 ? tr("lovejoin.review.fourWide", { value: mixed }) : mixed} />
        <Row label={tr("lovejoin.mix.feesLabel")} value={`${formatAda(mixFees.toString())}\u00a0₳`} />
        <Row label={tr("swaps.cost.backLabel")} value={`${formatAda(withdrawFees.toString())}\u00a0₳`} />
        <Row label={tr("lovejoin.backLater")} value={tr("lovejoin.eachBoxAfter", { delay: delayText(l.delay) })} stack />
      </ReviewRows>
      {/* The rows say the boxes, their fees and their wait: the note says only what they hide, and that this swap
          keeps them whatever Settings says later (independent review L21). */}
      <p className="note" data-testid="swap-lovejoin">
        {joinSentences([lovejoinHides(l.depth, l.width), tr("swaps.cost.settingsLater")])}
      </p>
      <p className="note" data-testid="lovejoin-unaudited">
        {LOVEJOIN_UNAUDITED()}
      </p>
    </>
  );
}

/**
 * A quote for a token neither on the wallet's list nor verified by Minswap,
 * by its ID (#20). It's named by its fingerprint and its full ID, to check,
 * and Review waits for the foot's "Swap into it anyway", which the worker
 * checks too: a DEX's order takes the token all the same (chunk 51,
 * gap-g8#8).
 */
export function Unverified({ pick }: { pick: Pick }) {
  const tr = useT();
  const text = tokenText(useNetwork(), tokenOf(pick.id));
  return (
    <Callout tone="warn" testId="swap-unverified">
      <div className="stack-tight">
        <strong>{tr("swaps.cta.unverified")}</strong>
        <span>{tr("swaps.warn.unverified", { token: text.label })}</span>
        <code className="swap-token-id">{text.fingerprint}</code>
        <code className="swap-token-id">{pick.id}</code>
      </div>
    </Callout>
  );
}

/**
 * What "For the swap" pays for, a row each, so the rows add up to it (chunk
 * 23's second review, DX-3): the ADA swapped, the DEX's fee, Minswap's, the
 * order's deposit, back with the proceeds (none against a DEX's pools, chunk
 * 24), and the room left for the network fees, whose rest comes back.
 * Nothing when they don't add up (fundParts).
 */
function FundParts({ quote, funded }: { quote: SwapQuote; funded: string }) {
  const tr = useT();
  const parts = fundParts(quote, funded);
  if (!parts) return null;
  const ada = (lovelace: string) => `${formatAda(lovelace)}\u00a0₳`;
  return (
    <>
      {/* Set in under "The swap and its costs": its parts, not more charges beside the total (visual review). */}
      {parts.swapped !== "0" && <Row label={tr("swaps.review.part.swapped")} value={ada(parts.swapped)} part />}
      <Row label={tr("swaps.detail.dexFee")} value={ada(parts.dexFee)} part />
      {parts.aggregatorFee !== "0" && <Row label={tr("swaps.detail.minswapFee")} value={ada(parts.aggregatorFee)} part />}
      {parts.deposits !== "0" && (
        <Row label={tr("swaps.detail.deposit")} value={tr("swaps.detail.depositValue", { ada: formatAda(parts.deposits) })} part />
      )}
      <Row label={tr("swaps.review.part.room")} value={tr("swaps.review.part.roomValue", { ada: formatAda(parts.room) })} part />
    </>
  );
}

/**
 * What the funding adds for the token's boxes, set apart from the swap's (34e's fixes' review, 2): each box's ADA,
 * which comes back with it, and its mixes, which don't. `box`: what a box holds in the pool chosen.
 */
function TokenBoxesRows({
  way,
  fund,
  box,
  token,
}: {
  way: NonNullable<SwapLovejoin["ways"]>[number];
  fund: bigint;
  box?: { lovelace: string };
  token: string;
}) {
  const tr = useT();
  const ada = (lovelace: bigint) => `${formatAda(lovelace.toString())}\u00a0₳`;
  const boxesAda = box ? BigInt(box.lovelace) * BigInt(way.boxes) : undefined;
  return (
    <>
      <Row label={tr("swaps.review.forTokenBoxes", { token })} value={ada(fund)} testId="swap-token-boxes" />
      {boxesAda !== undefined && (
        <Row label={tr("swaps.review.part.boxesAda", { count: way.boxes })} value={tr("swaps.review.comesBack", { ada: formatAda(boxesAda.toString()) })} part />
      )}
      <Row
        label={tr("swaps.review.part.boxesMixes")}
        value={tr("swaps.review.part.roomValue", { ada: formatAda((boxesAda !== undefined ? fund - boxesAda : BigInt(way.mixFees)).toString()) })}
        part
      />
    </>
  );
}

/**
 * Lovejoin's costs on a swap's way back, for its totals: the spare ADA's boxes' mixes and their way back where the
 * 5 ₳ pool takes them (`ada`), and the token's boxes' in its own pool (`token`, chunk 34's 34e).
 */
function lovejoinOf(
  ada: { mixFees: string; withdrawFees: string } | undefined,
  token: { mixFees: string; withdrawFees: string } | undefined,
): { mixFees: string; withdrawFees: string } {
  const sum = (key: "mixFees" | "withdrawFees") => (BigInt(ada?.[key] ?? "0") + BigInt(token?.[key] ?? "0")).toString();
  return { mixFees: sum("mixFees"), withdrawFees: sum("withdrawFees") };
}

/** What the funding carries for the swap, in words: each token named by `tokenAmountText`. */
function fundText(lovelace: string, tokens: TokenQuantity[], side: SwapSide, network: NetworkName): string {
  const ada = `${formatAda(lovelace)}\u00a0₳`;
  if (!tokens.length) return ada;
  return t("swaps.fundAndTokens", {
    ada,
    tokens: tokens.map((q) => tokenAmountText(network, { ...q, decimals: side.decimals })).join(t("histories.list.comma")),
  });
}

/** A token on the wallet's list that isn't held, as the picker offers it: its ticker, and the list's name under it. */
type ListedPick = Pick & { sub: string };

/**
 * What the picker finds for `query` without asking anyone (privacy review
 * §3.11): what's held (`own`) and, for what's received, the tokens on the
 * wallet's list that aren't held, by ticker, name or ID. Minswap is asked
 * only when neither has a match, or when the user asks it.
 */
export function localMatches(
  network: NetworkName,
  own: OwnPick[],
  query: string,
  which: "pay" | "get",
): { held: OwnPick[]; listed: ListedPick[] } {
  const lower = query.trim().toLowerCase();
  const hit = (p: Pick & { sub: string }) => !lower || [nameOf(p), p.sub, p.id].some((s) => s.toLowerCase().includes(lower));
  const listed =
    which === "get"
      ? listedTokens(network)
          .map((t) => ({ id: t.policyId + t.assetName, side: { label: t.info.ticker, decimals: t.info.decimals }, sub: t.info.name }))
          .filter((p) => !own.some((o) => o.id === p.id))
      : [];
  return { held: own.filter(hit), listed: listed.filter(hit) };
}

/**
 * Picks one side's token: ADA or one in the private balance, and for what's
 * received, one on the wallet's list, or any on Minswap's. The wallet's own
 * list is matched first, on the device; Minswap is asked only when nothing
 * here matches, or on Search Minswap, and then sees what's searched for
 * (privacy review §3.11). What's received lists held tokens that are
 * neither on the wallet's list nor found on Minswap's verified list apart,
 * after Minswap's, never first: anyone can put a token named like a known
 * one in a private balance (#20).
 */
export function TokenSelect({
  which,
  seedelf,
  chosen,
  onPick,
  onClose,
}: {
  which: "pay" | "get";
  seedelf: Balances["seedelf"];
  chosen?: string;
  onPick: (pick: Pick) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const network = useNetwork();
  // What's held: masked while balances are hidden, as on the form (HM-9).
  const amounts = useAmounts();
  // The second lines are words: made again when another page switches the language.
  const language = currentLanguage();
  const own = useMemo(() => ownPicks(network, seedelf), [network, seedelf, language]);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<SwapTokenInfo[]>();
  const [error, setError] = useState<string>();
  // The query the user asked Minswap about (Search Minswap), though something here matched it.
  const [asked, setAsked] = useState<string>();
  const q = query.trim();
  const { held: matching, listed } = useMemo(() => localMatches(network, own, q, which), [network, own, q, which]);
  const search = which === "get" && q.length >= 2 && (asked === q || (!matching.length && !listed.length));

  useEffect(() => {
    setFound(undefined);
    setError(undefined);
    if (!search) return;
    let live = true;
    // Asked once typing pauses, not on every key.
    const timer = setTimeout(() => {
      call("swap-tokens", { query: q }).then(
        (list) => live && setFound(list.filter((t) => t.id !== "lovelace")),
        (e: Error) => live && setError(e.message),
      );
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [search, q]);

  // Minswap's search lists verified tokens only: one of those held is as good as listed.
  const vouched = (p: OwnPick) => p.listed || !!found?.some((t) => t.id === p.id);
  const mine = which === "get" ? matching.filter(vouched) : matching;
  const others = which === "get" ? matching.filter((p) => !vouched(p)) : [];
  const theirs = found?.filter((t) => !own.some((p) => p.id === t.id) && !listed.some((p) => p.id === t.id));

  const row = (p: Pick, sub: string, held?: string) => (
    <li key={p.id}>
      <button
        type="button"
        className={p.id === chosen ? "token-row token-row--on" : "token-row"}
        aria-label={nameOf(p)}
        aria-current={p.id === chosen || undefined}
        onClick={() => onPick(p)}
      >
        <SwapAvatar pick={p} />
        <span className="token-row__label">{nameOf(p)}</span>
        <span className="token-row__amount">{held === undefined ? "" : amounts.quantity(held, p.side.decimals)}</span>
        <span className="token-row__sub">{sub}</span>
      </button>
    </li>
  );

  return (
    <Modal title={tr(which === "pay" ? "swaps.pick.pay" : "swaps.youReceive")} titleId="swap-pick-title" onClose={onClose}>
      <label className="search">
        <SearchIcon size={16} />
        <input
          type="search"
          aria-label={tr("swaps.pick.search")}
          placeholder={tr(which === "get" ? "swaps.pick.placeholderGet" : "swaps.pick.placeholderPay")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          autoFocus
        />
      </label>
      {which === "get" && (
        <p className="field-note">{tr("swaps.pick.privacy.ownListFirst")}</p>
      )}
      {/* What the private balance's unlocked side holds: what's available, where some of it is locked (l3still#4). */}
      <h3 className="swap-pick__heading">{tr(seedelf.locked.utxos ? "swaps.inPrivateAvailable" : "swaps.inPrivate")}</h3>
      {mine.length ? (
        <ul className="list" data-testid="swap-own-tokens">
          {mine.map((p) => row(p, p.sub, p.held))}
        </ul>
      ) : (
        <p className="note">
          {others.length ? tr("swaps.pick.noneVouched") : tr("swaps.pick.noneHeld", { query: q })}
        </p>
      )}
      {listed.length > 0 && (
        <>
          <h3 className="swap-pick__heading">{tr("swaps.pick.onOurList")}</h3>
          <ul className="list" data-testid="swap-listed-tokens">
            {listed.map((p) => row(p, p.sub))}
          </ul>
        </>
      )}
      {which === "get" && (
        <>
          <h3 className="swap-pick__heading">{tr("swaps.pick.onMinswap")}</h3>
          {!search &&
            (q.length >= 2 ? (
              <button type="button" className="link align-start" onClick={() => setAsked(q)} data-testid="swap-search-minswap">
                {tr("swaps.pick.searchMinswap", { query: q })}
              </button>
            ) : (
              <p className="note">{tr("swaps.pick.searchToFind")}</p>
            ))}
          {search && error && <p className="error">{error}</p>}
          {search && !found && !error && <p className="note">{tr("swaps.pick.searching")}</p>}
          {theirs?.length === 0 && <p className="note">{tr("swaps.pick.minswapNone")}</p>}
          {!!theirs?.length && (
            <ul className="list" data-testid="swap-tokens">
              {theirs.slice(0, 12).map((t) => {
                // Named as every text view names a token; Minswap's own name for it goes under.
                const pick = pickOf(network, t.id, t.decimals);
                const minswap = [t.ticker, t.name].filter(Boolean).join(" · ") || shortHex(t.id, 12, 6);
                return row(pick, tr("swaps.pick.verifiedBy", { name: minswap }));
              })}
            </ul>
          )}
          {others.length > 0 && (
            <>
              <h3 className="swap-pick__heading">{tr("swaps.pick.alsoHeld")}</h3>
              <p className="field-note" data-testid="swap-unverified-note">
                {tr(found ? "swaps.pick.warn.notListedNorMinswap" : "swaps.pick.warn.notListed")}
              </p>
              <ul className="list" data-testid="swap-unverified-tokens">
                {others.map((p) => row(p, p.sub, p.held))}
              </ul>
            </>
          )}
        </>
      )}
    </Modal>
  );
}

/** The slippage: a few usual ones, or the user's own. */
function SlippageSettings({
  value,
  onChange,
  onClose,
}: {
  value: number;
  onChange: (value: number) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const presets = [0.5, 1, 3];
  const [own, setOwn] = useState(presets.includes(value) ? "" : String(value));
  const typed = own.trim() ? parseSlippage(own) : undefined;
  return (
    <Modal
      title={tr("swaps.slippage")}
      titleId="swap-slippage-title"
      onClose={onClose}
      foot={
        <button type="button" className="primary" onClick={onClose}>
          {tr("swaps.slippage.done")}
        </button>
      }
    >
      <p className="note">{tr("swaps.slippage.note")}</p>
      <div className="segmented" role="group" aria-label={tr("swaps.slippage.usual")}>
        {presets.map((p) => {
          const on = value === p && !own.trim();
          return (
            <button
              key={p}
              type="button"
              className={on ? "segmented__item segmented__item--on" : "segmented__item"}
              aria-pressed={on}
              onClick={() => {
                setOwn("");
                onChange(p);
              }}
            >
              {formatPercent(p)}
            </button>
          );
        })}
      </div>
      <div className="field">
        <label htmlFor="swap-slippage-own">{tr("swaps.slippage.yourOwn")}</label>
        {/* No placeholder: a "2" there read as a value set while 1% was chosen (DX-4). */}
        <div className="amount-box">
          <input
            id="swap-slippage-own"
            inputMode="decimal"
            autoComplete="off"
            value={own}
            aria-invalid={(!!own.trim() && typed === undefined) || undefined}
            onChange={(e) => {
              setOwn(e.target.value);
              const n = parseSlippage(e.target.value);
              if (n !== undefined) onChange(n);
            }}
          />
          <span className="amount-box__unit">%</span>
        </div>
        {!!own.trim() && typed === undefined && (
          <p className="field-note">
            {tr("swaps.slippage.range", { min: formatPercent(SLIPPAGE_MIN), max: formatPercent(SLIPPAGE_MAX) })}
          </p>
        )}
      </div>
      <SlippageWarning slippage={value} testId="swap-slippage-warning" />
    </Modal>
  );
}

/**
 * A high slippage's warning, from SLIPPAGE_HIGH, on the form, the review and the slippage's dialog alike: how much less
 * than the quote the order may fill for, Minswap's minimum being amount_out / (1 + slippage%) (slippageLoss: 20%
 * allows 16.67% less, never 20%), and past SLIPPAGE_VERY_HIGH why that's rarely wise (chunk 51, gap-g8#7). Exported
 * for its test.
 */
export function SlippageWarning({ slippage, testId }: { slippage: number; testId: string }) {
  const tr = useT();
  if (slippage < SLIPPAGE_HIGH) return null;
  return (
    <Callout tone="warn" testId={testId}>
      {joinSentences([
        tr("swaps.slippage.warn.high", { percent: formatPercent(slippageLoss(slippage)) }),
        slippage > SLIPPAGE_VERY_HIGH && tr("swaps.slippage.warn.veryHigh", { percent: formatPercent(SLIPPAGE_VERY_HIGH) }),
      ])}
    </Callout>
  );
}

// ---------------------------------------------------------------------------
// One session
// ---------------------------------------------------------------------------

/** How often a running swap's page asks the runner for its next step. */
const ADVANCE_EVERY_MS = 20_000;

/**
 * What a return brought back by hand says last, after what it ties: that the account is never used again. Not while
 * it leaves something there for the next return, nor for a session a restore's scan found: its phrase may be open in
 * another browser whose swap or site still uses the account, as its page warns (1.5.0's release review, C18).
 * Exported for its test.
 */
export function neverAgain(s: SessionView, back: SessionBackSummary): string | undefined {
  return back.leftOut?.length || s.recovered ? undefined : t("swaps.back.privacy.neverAgain");
}

export function Session({
  session,
  seedelf,
  updatedAt,
  reading,
  onRefresh,
  onBack,
  onChanged,
  onPending,
}: {
  session: SessionView;
  /** The private balance, which 5 ₳ for a cancel's collateral comes from: its review's "after". */
  seedelf?: Balances["seedelf"];
  updatedAt?: number;
  reading: boolean;
  onRefresh: () => void;
  onBack: () => void;
  onChanged: (sessions: SessionView[]) => void;
  /** 5 ₳ for a cancel's collateral was sent: Home's banner watches it. */
  onPending?: (pending: PendingTx) => void;
}) {
  const tr = useT();
  const network = useNetwork();
  const amounts = useAmounts();
  const [s, setS] = useState(session);
  const [orders, setOrders] = useState<SessionOrder[]>();
  const [review, setReview] = useState<SessionTxReview>();
  const [back, setBack] = useState<SessionBackSummary>();
  // Which way the return shown was built: as the swap was approved, or directly, by its switch.
  const [backThrough, setBackThrough] = useState(true);
  // Change on its review (chunk 34's 34e): the pool each token goes into, by its unit, null for back directly.
  const [backPools, setBackPools] = useState<Record<string, string | null>>({});
  const [stopping, setStopping] = useState(false);
  // What Stop brings back through Lovejoin, read as its dialog opens: null, directly; "failed", not known (StopDialog).
  const [stopCost, setStopCost] = useState<StopCost>();
  // Stop's switch: through Lovejoin, as the swap was approved, until the user turns it off.
  const [stopThrough, setStopThrough] = useState(true);
  // Whether an order has gone out, as the record says as Stop's dialog opens: the page's last reading may be
  // behind the runner. And one went out before Stop took effect, though the dialog said none had (independent
  // review L22): an order, or a swap against a DEX's pools, which can't be cancelled (chunk 24).
  const [placedNow, setPlacedNow] = useState(false);
  const [stoppedLate, setStoppedLate] = useState<LateStop>();
  const [forgetting, setForgetting] = useState(false);
  // 5 ₳ from the private balance for its order's cancel, built for its review: a session the restore scan found
  // whose account holds no UTxO of ADA alone of 5 ₳ or more to put up as collateral (cancelCollateral). Or for its
  // return through Lovejoin (`collateralBack`), whose mixes put up exactly 5 ₳ (backCollateral). A refusal waits until
  // it's built again.
  const [collateral, setCollateral] = useState<SessionOutSummary>();
  const [collateralBack, setCollateralBack] = useState(false);
  const stale = useStale();
  const [busy, setBusy] = useState(false);
  // What's busy is its return being built, Bring it back or its review's switch or Change, not Send (1.6.0's release
  // review, 320-screens#3).
  const [rebuilding, setRebuilding] = useState(false);
  const [error, setError] = useState<string>();

  // The list read it again: take its reading.
  useEffect(() => setS(session), [session]);

  // A swap that runs itself takes its next step now and then while its page is open
  // (and once a minute without it, from the worker's alarm). Refresh takes it now.
  const runs = !!s.auto && s.stage !== "closed" && s.stage !== "failed";
  const [checkedAt, setCheckedAt] = useState<number>();
  const [checking, setChecking] = useState(false);
  const index = s.index;
  const advance = useCallback(
    async (now: boolean) => {
      setChecking(true);
      try {
        setS(await call("session-advance", { index, now }));
        setCheckedAt(Date.now());
        setError(undefined);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setChecking(false);
      }
    },
    [index],
  );
  useEffect(() => {
    if (!runs) return;
    void advance(false);
    const timer = setInterval(() => void advance(false), ADVANCE_EVERY_MS);
    return () => clearInterval(timer);
  }, [runs, advance]);
  // A return brought back by hand, through Lovejoin: its Send button counts the chain's transactions.
  const backSending = useSendingLabel(s.index, busy && !rebuilding && !!back?.lovejoin);
  // Once it's coming back, a chain through Lovejoin moves on with every transaction: read its progress from the record.
  const returning = runs && (s.auto!.step === "returning" || s.auto!.filled || !!s.auto!.refunded || s.auto!.stopping);
  useSessionsWhile(returning, (all) => {
    const now = all.find((x) => x.index === index);
    if (now) setS(now);
  });

  const swapped = s.txs.some((t) => t.kind === "swap");
  useEffect(() => {
    if (s.auto || s.stage !== "open" || !swapped) return;
    call("session-orders", { index: s.index }).then(setOrders, (e: Error) => setError(e.message));
  }, [s.auto, s.index, s.stage, swapped, updatedAt]);
  // Nothing left to stop, by the page's reading: a swap against a DEX's pools went out under Stop's dialog, say
  // (chunk 24). The dialog closes rather than speak of cancelling an order, unless its Stop is under way, and
  // doesn't come back by itself if the swap is built again.
  useEffect(() => {
    if (s.auto && !stoppable(s.auto) && !busy) setStopping(false);
  }, [s, busy]);

  const sides = sidesOf(network, s);
  const act = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** Builds its return as approved, or directly: Bring it back, then its review's switch. */
  /** Its return, built through Lovejoin or not; `pools`: Change's choices for its tokens, kept until it's built directly. */
  const reviewBack = async (through: boolean, pools: Record<string, string | null> = through ? backPools : {}) => {
    setRebuilding(true);
    try {
      setBack(await call("session-back-build", { index: s.index, ...(through ? {} : { direct: true }), ...(through && Object.keys(pools).length ? { pools } : {}) }));
      setBackThrough(through);
      setBackPools(pools);
    } finally {
      setRebuilding(false);
    }
  };
  const buildBack = (through: boolean, pools?: Record<string, string | null>) => void act(() => reviewBack(through, pools));
  /** Builds the 5 ₳ for the cancel's collateral, or the return's (`back`), for its review, or again after a refusal. */
  const buildCollateral = (back: boolean) =>
    void act(async () => {
      setCollateral(await call(back ? "session-back-collateral-build" : "session-cancel-collateral-build", { index: s.index }));
      setCollateralBack(back);
      stale.built();
    });
  /** Sends it as a site's top-up is: the page reads the account again, and says it's on its way until it's there. */
  const sendCollateral = (txHash: string) =>
    void act(async () => {
      try {
        const pending = await call("session-top-up-submit", { txHash });
        onPending?.(pending);
      } catch (err) {
        if (!isStale(err)) throw err;
        stale.refused(err);
        return;
      }
      setCollateral(undefined);
      stale.clear();
      onRefresh();
    });
  /** After a step sent by hand: a swap that runs itself goes on from there; one from before is read again. */
  const sent = async () => {
    setReview(undefined);
    setBack(undefined);
    if (s.auto) setS(await call("session-advance", { index: s.index, now: true }));
    else onRefresh();
  };

  if (review) {
    return (
      <SessionTxReviewScreen
        review={review}
        s={s}
        busy={busy}
        error={error}
        onBack={() => setReview(undefined)}
        onSend={() =>
          void act(async () => {
            await call(review.kind === "swap" ? "session-swap-submit" : "session-cancel-submit", { txHash: review.txHash });
            await sent();
          })
        }
      />
    );
  }

  if (back) {
    return (
      <Screen
        title={tr("swaps.back.title")}
        titleId="session-back-review"
        review
        onBack={() => {
          setBack(undefined);
          // Its Change goes with the review it was made on (34f's review, 10).
          setBackPools({});
        }}
        backDisabled={busy}
        aside={tr("review.nothingSent")}
        error={error}
        foot={
          <SendButton
            label={tr("common.send")}
            busy={busy}
            rebuilding={rebuilding}
            sending={backSending}
            onClick={() =>
              void act(async () => {
                await call("session-back-submit", { txHash: back.txHash });
                await sent();
              })
            }
          />
        }
      >
        {/* The way back first, a switch, where it can't be missed (blind test §9.8; Stop's, 5289dcf). */}
        <LovejoinSwitch back={back} through={backThrough} busy={busy} onThrough={buildBack} />
        <ReviewRows testId="session-back-review">
          <LovejoinRows back={back} />
          <Row
            label={tr(back.lovejoin ? "swaps.back.backNow" : "swaps.back.intoPrivate")}
            value={`${formatAda(back.lovelace)}\u00a0₳`}
            strong
          />
          {back.tokens.map((t) => (
            <Row key={tokenKey(t)} label="" value={heldText(t, s, network)} />
          ))}
          <Row label={tr(back.lovejoin ? "lovejoin.review.fees" : "review.fee")} value={`${formatAda(back.fee)}\u00a0₳`} />
          <Row
            label={tr("swaps.back.from")}
            value={tr("swaps.back.fromValue", { utxos: tr("amount.utxos", { count: back.inputs }), number: s.index + 1 })}
          />
          <IntoRow back={back} />
          <CollateralTailRow back={back} />
        </ReviewRows>
        {/* Its tokens, each through its own pool or back directly, with Change (chunk 34's 34e). */}
        <TokenWays
          ways={back.lovejoin?.ways ?? []}
          values={back.lovejoin?.values}
          busy={busy}
          onChange={(unit, pool) => buildBack(true, { ...backPools, [unit]: pool })}
        />
        {/* Through Lovejoin, its chain's first transaction: `txHash` is the
            return, the last of the chain, which spends what isn't sent yet. */}
        <TxDetailButton
          txHash={back.lovejoin?.entry ?? back.txHash}
          label={back.lovejoin && entryLabel(back.lovejoin)}
          testId="session-back-tx"
        />
        <ReturnLeftOut leftOut={back.leftOut} />
        <HandleWarning tokens={back.tokens} returning />
        <LovejoinNote back={back} />
        <CollateralTailNote back={back} />
        <ReturnLinks back={back} after={neverAgain(s, back)} />
      </Screen>
    );
  }

  if (collateral) {
    return (
      <CancelCollateralReview
        review={collateral}
        back={collateralBack}
        seedelf={seedelf}
        busy={busy}
        error={error}
        stale={stale}
        onBack={() => {
          setCollateral(undefined);
          setError(undefined);
          stale.clear();
        }}
        onAgain={() => buildCollateral(collateralBack)}
        onSend={() => sendCollateral(collateral.txHash)}
      />
    );
  }

  // Once it's over, an empty account says nothing: what it holds shows only while it holds something.
  const holding = s.holding && (!isOver(s) || s.holding.lovelace !== "0" || s.holding.tokens.length) ? s.holding : null;
  const rows = (
    <ReviewRows testId="session-rows">
      {!s.auto && (
        <Row
          label={tr("swaps.rows.whereAt")}
          value={tr(s.stage === "failed" && !s.unsent ? "swaps.rows.fundingNotShown" : STAGE[byHandStage(s)])}
          strong
        />
      )}
      {s.swap && sides && (
        <Row label={tr("swaps.rows.quoted")} value={tr("swaps.rows.about", { amount: amountOf(s.swap.amountOut, sides.get) })} />
      )}
      <Row label={tr("swaps.rows.started")} value={whenOf(s.createdAt, new Date())} />
      <Row label={tr("lovejoin.review.account")} value={shortHex(s.address, 16, 8)} title={s.address} />
      {/* What it holds is a balance: hidden while balances are (launch review #56). Its tokens on the same
          labelled row, not rows with none (chunk 23's second review, DX-5). */}
      {holding && (
        <Row
          label={tr("swaps.rows.itHolds")}
          value={joinList([`${amounts.ada(holding.lovelace)}\u00a0₳`, ...holding.tokens.map((t) => amounts.text(heldText(t, s, network)))])}
        />
      )}
      {/* Brought back by hand, its return's chain through Lovejoin as a site's page shows it: how far it's got, or
          that it stopped and the rest waits at the account for Bring it back (C09). A swap that runs itself says so
          on its timeline. */}
      {!s.auto && s.chain && !isOver(s) && (s.chain.cut || s.chain.confirmed < s.chain.total) && (
        <Row label={tr("sites.throughLovejoin")} value={chainText(s.chain, true)} />
      )}
      {/* Over: what came back, as its return's review said, when the wallet kept it (DX-5). Through Lovejoin, its
          boxes come back later, on their own. */}
      {s.stage === "closed" && s.received && (
        <Row
          label={tr(s.chain && !s.chain.cut ? "swaps.rows.receivedBesides" : "swaps.rows.received")}
          value={joinList([
            ...s.received.tokens.map((t) => amounts.text(heldText(t, s, network))),
            `${amounts.ada(s.received.lovelace)}\u00a0₳`,
          ])}
          strong
        />
      )}
    </ReviewRows>
  );
  // A funding turned away never went out; one the chain hasn't shown may still land, and a
  // forgotten session's account isn't looked at again: that one asks first (launch review #11).
  const forgetNow = () =>
    void act(async () => {
      onChanged(await call("session-forget", { index: s.index }));
      setForgetting(false);
    });
  const forget = () => (s.unsent || !s.auto ? forgetNow() : setForgetting(true));
  const lookAgain = () => void act(async () => setS(await call("session-resume", { index: s.index })));
  // Its return held at its collateral's mix past the hour: the rest back without it (1.7.0). A swap that runs itself sends
  // it in the press's own request; one brought back by hand opens its review, as Bring it back does (1.7.0's release
  // review, pr337#1).
  const skipCollateralMix = () =>
    void act(async () => {
      const after = await call("session-skip-collateral-mix", { index: s.index });
      setS(after);
      if (reviewAfterSkip(after, s.holding)) await reviewBack(true);
    });
  const forgetModal = forgetting && <ForgetSwap busy={busy} onKeep={() => setForgetting(false)} onForget={forgetNow} />;

  if (s.auto) {
    const auto = s.auto;
    const done = s.stage === "closed";
    const placed = s.txs.some((t) => t.kind === "swap");
    const openStop = () => {
      setStopCost(undefined);
      setStopThrough(true);
      setPlacedNow(false);
      setStopping(true);
      // The record as it is now (no Koios read), not the page's last reading: the runner may have placed the order
      // since, or sent a swap against a DEX's pools, which leaves nothing to stop (stopReading).
      call("sessions", {}).then(
        (all) => {
          const fresh = all.find((x) => x.index === index);
          const now = stopReading(fresh);
          if (fresh && now.over) {
            setS(fresh);
            setStopping(false);
            return;
          }
          setPlacedNow(now.placed);
        },
        () => undefined,
      );
      // A pool read the worker keeps five minutes. One it couldn't answer says nothing of which way, never null's
      // "directly": Stop brings it back as approved, which may be through Lovejoin (chunk 51, e7a#2).
      call("session-stop-cost", { index: s.index }).then(setStopCost, () => setStopCost("failed"));
    };
    return (
      <Screen
        title={pairOf(s, network)}
        titleId="session-title"
        onBack={onBack}
        aside={tr("lovejoin.privateSession", { number: s.index + 1 })}
        error={error}
        foot={
          done ? (
            <button type="button" className="primary" onClick={onBack}>
              {tr("common.done")}
            </button>
          ) : s.stage === "failed" ? (
            <div className="actions">
              {!s.unsent && (
                <button type="button" className="primary" onClick={lookAgain} disabled={busy} data-testid="session-look-again">
                  {tr(busy ? "swaps.looking" : "common.tryAgain")}
                </button>
              )}
              {/* Known never to have gone out, it only comes off the list; one that may still land asks first. */}
              <button type="button" className="secondary" onClick={forget} disabled={busy}>
                {tr(s.unsent ? "swaps.forget.remove" : "swaps.forget.confirm")}
              </button>
            </div>
          ) : !stoppable(auto) ? null : (
            <button type="button" className="secondary" onClick={openStop} disabled={busy}>
              {tr("lovejoin.mixes.stop")}
            </button>
          )
        }
      >
        {runs && <RefreshRow reading={checking} updatedAt={checkedAt} onRefresh={() => void advance(true)} />}
        {/* What it needs from the user comes first; the timeline under it shows where it stopped. */}
        {auto.paused && (
          <Callout tone="warn" testId="session-paused">
            <div className="stack-tight">
              <strong>{tr("swaps.paused.title")}</strong>
              <span data-testid="session-paused-why">
                {pauseText(auto.paused, auto.approvedMinOut, sides?.get, auto.stopping, !!auto.againstPools || !!auto.approvedPools)}
              </span>
              {/* Short of a part, the one way on is to bring back what came: Stop's dialog, the approval's way set. */}
              {auto.paused.why === "short" ? (
                <span className="row-links">
                  <button type="button" className="link" disabled={busy} onClick={openStop} data-testid="session-bring-back">
                    {tr("swaps.foot.bringBack")}
                  </button>
                </span>
              ) : (
              <span className="row-links">
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => void act(async () => setS(await call("session-resume", { index: s.index })))}
                >
                  {tr("common.tryAgain")}
                </button>
                {!placed && !auto.stopping && (
                  <button
                    type="button"
                    className="link"
                    disabled={busy}
                    onClick={() => void act(async () => setReview(await call("session-swap-build", { index: s.index })))}
                  >
                    {tr("swaps.paused.reviewMyself")}
                  </button>
                )}
              </span>
              )}
            </div>
          </Callout>
        )}
        {stoppedLate && <StoppedLate late={stoppedLate} />}
        <Timeline
          s={s}
          busy={busy}
          onRetry={() => void act(async () => setS(await call("session-resume", { index: s.index })))}
        />
        {/* A later part's reason, never said as the swap's own return's, which went through Lovejoin (l3screens#2). */}
        {laterSkip(s) ? (
          <Callout tone="warn" testId="session-lovejoin-skipped">
            {tr("swaps.warn.skippedLater", { why: withoutStop(s.lovejoinSkipped!) })}
          </Callout>
        ) : (
          <LovejoinSkipped reason={s.lovejoinSkipped} />
        )}
        {rows}
        <CollateralHeldWayOut held={s.collateralHeld} busy={busy} onSkip={skipCollateralMix} />
        <LeftBehindNote leftBehind={s.leftBehind} />
        {forgetModal}
        {/* Not once the page's own reading says there's nothing left to stop (a swap against a DEX's pools sent
            under it, say), unless its Stop is under way. */}
        {stopping && (stoppable(auto) || busy) && (
          <StopDialog
            placed={placed || placedNow}
            pools={!!auto.againstPools || !!auto.approvedPools}
            cost={stopCost}
            through={stopThrough}
            onThrough={setStopThrough}
            busy={busy}
            onClose={() => setStopping(false)}
            onStop={(direct) =>
              void act(async () => {
                const { ordered, orderedPools, ...stopped } = await call("session-stop", { index: s.index, ...(direct ? { direct } : {}) });
                setS(stopped);
                // The runner was placing it as the dialog said none was: Stop says what it does now.
                setStoppedLate(lateStopOf(ordered, placed || placedNow, stopped, orderedPools));
                setStopping(false);
              })
            }
          />
        )}
      </Screen>
    );
  }

  const waiting = !!orders?.length;
  return (
    <Screen
      title={tr("lovejoin.privateSession", { number: s.index + 1 })}
      titleId="session-title"
      onBack={onBack}
      aside={pairOf(s, network)}
      error={error}
      foot={
        <SessionFoot
          s={s}
          swapped={swapped}
          waiting={waiting}
          busy={busy}
          onSwap={() => void act(async () => setReview(await call("session-swap-build", { index: s.index })))}
          onCancel={() => void act(async () => setReview(await call("session-cancel-build", { index: s.index })))}
          onCollateral={() => buildCollateral(false)}
          onBackCollateral={() => buildCollateral(true)}
          onBack={() => buildBack(true)}
          onForget={forget}
        />
      }
    >
      <RefreshRow reading={reading} updatedAt={updatedAt} onRefresh={onRefresh} />
      {rows}
      <CollateralHeldWayOut held={s.collateralHeld} busy={busy} onSkip={skipCollateralMix} />
      {/* Found by a restore's scan: the browser that started it may still be running it (chunk 27). */}
      {s.recovered && s.stage !== "closed" && (
        <Callout tone="warn" testId="session-found-warning">
          {tr("swaps.warn.found")}
        </Callout>
      )}
      <LovejoinSkipped reason={s.lovejoinSkipped} />
      <LeftBehindNote leftBehind={s.leftBehind} />
      <p className="note" data-testid="session-next">
        {nextStep(s, swapped, waiting)}
      </p>
    </Screen>
  );
}

/**
 * A swap or a cancel built for one session, to read before its Send: Review
 * it myself on a paused swap, or a step of a session from before swaps ran
 * themselves. A swap against a DEX's pools (`againstPools`, read from the
 * transaction itself, chunk 24) has no order, and each of its outputs at the
 * pools' script is a pool's whole UTxO, the pool's reserves with what the
 * session puts in: it says what the session puts in (`intoPools`), that
 * nothing waits to fill and there's no Stop once it's sent, and that its
 * collateral's owner signs it too, and puts up no collateral of the
 * session's (the 1.3.0 release review, C10). A cancel is the wallet's own
 * build (chunk 24 Step 3, C15). Exported for its test.
 */
export function SessionTxReviewScreen({
  review,
  s,
  busy,
  error,
  onBack,
  onSend,
}: {
  review: SessionTxReview;
  s: SessionView;
  busy: boolean;
  error?: string;
  onBack: () => void;
  onSend: () => void;
}) {
  const tr = useT();
  const network = useNetwork();
  const sides = sidesOf(network, s);
  const pools = review.kind === "swap" && !!review.againstPools;
  // The pools' own outputs aren't what the session pays: what it puts into them is one row of its own.
  const paid = pools ? review.summary.paid.filter((p) => !p.script) : review.summary.paid;
  const into = pools ? intoPools(review.summary) : undefined;
  const collateral = review.summary.collateral;
  const after =
    review.kind === "cancel"
      ? tr("swaps.tx.afterCancel")
      : pools
        ? s.auto
          ? tr("swaps.tx.afterPoolsAuto")
          : tr("swaps.tx.afterPools")
        : s.auto
          ? tr("swaps.tx.afterOrderAuto")
          : tr("swaps.tx.afterOrder");
  return (
    <Screen
      title={review.kind === "cancel" ? tr("swaps.tx.reviewCancel") : pools ? tr("swaps.tx.reviewSwap") : tr("swaps.tx.reviewOrder")}
      titleId="session-tx-review"
      review
      onBack={onBack}
      backDisabled={busy}
      aside={review.kind === "cancel" ? tr("swaps.tx.asideCancel") : pools ? tr("swaps.tx.asidePools") : tr("swaps.tx.aside")}
      error={error}
      foot={
        <button type="button" className="primary" disabled={busy} onClick={onSend}>
          {busy ? tr("common.sending") : tr("common.send")}
        </button>
      }
    >
      <ReviewRows testId="session-tx-review">
        {review.kind === "swap" && review.quote && sides && (
          <>
            <Row label={tr("swaps.tx.getAbout")} value={amountOf(review.quote.amountOut, sides.get)} strong />
            <Row label={tr("swaps.tx.askedLeast")} value={amountOf(review.quote.minAmountOut, sides.get)} />
          </>
        )}
        {review.kind === "cancel" && (
          <Row label={tr("swaps.tx.cancels")} value={tr("swaps.tx.orderCount", { count: review.orders ?? 0 })} strong />
        )}
        {into && <Row label={tr("swaps.tx.intoPools")} value={poolsText(into, s, network)} testId="session-tx-into-pools" />}
        {paid.map((p, i) => (
          <Row
            key={i}
            label={p.script ? tr("swaps.tx.intoOrder") : tr("lovejoin.review.to")}
            value={
              p.tokens.length
                ? tr("format.adaAndTokens", { ada: formatAda(p.lovelace), count: p.tokens.length })
                : `${formatAda(p.lovelace)}\u00a0₳`
            }
            title={p.address}
          />
        ))}
        <Row label={tr("review.fee")} value={`${formatAda(review.summary.fee)}\u00a0₳`} />
        <Row label={tr("swaps.tx.backToSession")} value={`${formatAda(review.summary.returnedLovelace)}\u00a0₳`} />
        {/* Only what the session puts up itself: a swap against a DEX's pools carries its collateral owner's. */}
        {collateral && collateral.own > 0 && (
          <Row label={tr("swaps.tx.collateralAtRisk")} value={`${formatAda(collateral.atRisk)}\u00a0₳`} />
        )}
      </ReviewRows>
      {/* What it spends that the session doesn't hold, the wallet looked up to read it: a cancel's orders, and the
          pool and the collateral of a swap against a DEX's pools (sessions.ts inspect; 1.9.0's release review,
          cross#1). An order's spends only the session's own. */}
      <TxDetailButton txHash={review.txHash} testId="session-tx-detail" lookedUp={review.kind === "cancel" || pools} />
      {review.summary.note && (
        <p className="note">{tr("swaps.tx.minswapNote", { note: review.summary.note.join("") })}</p>
      )}
      <p className="note">{after}</p>
    </Screen>
  );
}

/**
 * 5 ₳ into a session brought back by hand, from the private balance, for
 * its order's cancel to put up as collateral (a session the restore scan
 * found, whose return from before chunk 24 took everything while the order
 * waited): to read before its Send, as a site's top-up is. `back`: for its
 * return's mixes through Lovejoin to put up instead (1.5.0's release review,
 * C53), the same payment with the same privacy note.
 */
export function CancelCollateralReview({
  review,
  back = false,
  seedelf,
  busy,
  error,
  stale,
  onBack,
  onAgain,
  onSend,
}: {
  review: SessionOutSummary;
  back?: boolean;
  seedelf?: Balances["seedelf"];
  busy: boolean;
  error?: string;
  stale: ReturnType<typeof useStale>;
  onBack: () => void;
  onAgain: () => void;
  onSend: () => void;
}) {
  const tr = useT();
  const [collateral] = review.payments;
  return (
    <Screen
      title={tr("sites.topUp.reviewTitle")}
      titleId="cancel-collateral-review"
      review
      onBack={onBack}
      backDisabled={busy}
      aside={tr("review.nothingSent")}
      error={error}
      foot={
        stale.detail !== undefined ? (
          <StaleFoot detail={stale.detail} by={stale.by} busy={busy} onAgain={onAgain} />
        ) : (
          <>
            <RenewedNote renewed={stale.renewed} />
            <button type="button" className="primary" onClick={onSend} disabled={busy}>
              {busy ? tr("common.sending") : tr("common.send")}
            </button>
          </>
        )
      }
    >
      <ReviewRows testId="cancel-collateral-review">
        <Row label={tr("lovejoin.review.to")} value={tr("lovejoin.privateSession", { number: review.index + 1 })} strong />
        {collateral && (
          <Row
            label={tr(back ? "swaps.backCollateral.row" : "swaps.collateral.row")}
            value={tr("swaps.review.comesBack", { ada: formatAda(collateral.lovelace) })}
          />
        )}
        <Row label={tr("review.fee")} value={`${formatAda(review.fee.total)}\u00a0₳`} />
        <TotalRows
          side="private"
          leaving={review.payments.reduce((sum, p) => sum + BigInt(p.lovelace), BigInt(review.fee.total))}
          before={seedelf && homeBalance(seedelf)}
        />
      </ReviewRows>
      <TxDetailButton txHash={review.txHash} testId="cancel-collateral-tx" />
      <p className="note">{tr(back ? "swaps.backCollateral.note" : "swaps.collateral.note")}</p>
      <Callout tone="privacy">{tr("sites.topUp.privacy.links")}</Callout>
      <HistoriesNote histories={review.histories} session={review.index} testId="cancel-collateral-histories" />
      <GivemeNote funding account={review.collateralAccount} />
    </Screen>
  );
}

/**
 * What a swap against a DEX's pools puts into them, in a line: its ADA, and
 * each token named as every text view names one, the one the swap pays in
 * the decimals it was approved with.
 */
function poolsText(into: ReturnType<typeof intoPools>, s: SessionView, network: NetworkName): string {
  const pay = sidesOf(network, s)?.pay;
  const tokens = into.tokens.map((q) =>
    pay && pay.id !== "lovelace" && tokenKey(q) === tokenKeyOf(pay.id) ? amountOf(q.quantity, pay) : tokenAmountText(network, q),
  );
  return joinList([...(into.lovelace !== "0" || !tokens.length ? [`${formatAda(into.lovelace)}\u00a0₳`] : []), ...tokens]);
}

/**
 * Forget asks first where the funding may still land: the account isn't
 * looked at again (launch review #11). Exported for its test.
 */
export function ForgetSwap({ busy, onKeep, onForget }: { busy: boolean; onKeep: () => void; onForget: () => void }) {
  const tr = useT();
  return (
    <Modal
      title={tr("swaps.forget.title")}
      titleId="session-forget-title"
      onClose={onKeep}
      foot={
        <>
          <button type="button" className="secondary" onClick={onKeep} disabled={busy}>
            {/* Its own words, not the unmixed box's: Spanish needs the swap's gender, as "Olvidarlo" beside it has. */}
            {tr("swaps.forget.keep")}
          </button>
          <button type="button" className="danger" onClick={onForget} disabled={busy}>
            {tr(busy ? "swaps.forget.working" : "swaps.forget.confirm")}
          </button>
        </>
      }
    >
      <p className="note">{tr("swaps.forget.note")}</p>
    </Modal>
  );
}

/** Stop's words for an order the runner may be placing as the dialog shows (independent review L22). */
const IF_ORDERED = () => t("swaps.stop.ifOrdered");
const IF_SWAPPING = () => t("swaps.stop.ifSwapping");

/** What Stop's dialog knows of its way back: the worker's cost, null for directly, "failed" for a read it couldn't make. */
export type StopCost = SwapLovejoin | null | "failed";

/**
 * Stop's dialog (privacy review §2.8, §4.1): what stopping does, and when it
 * would come back through Lovejoin (`cost`, as the worker works it out now:
 * undefined while it's read, null when it comes back directly anyway,
 * "failed" when the worker couldn't say), the approval's switch again,
 * first, on as approved (`through`), with what each way takes. Stop says
 * which way it goes. The way back directly was a link under the costs, and
 * the owner, stopping a real swap after a price drop, never saw it
 * (2026-10-05). Not known yet, or not known at all, it names no way and no
 * fee as the only one: Stop then brings it back as approved, which may be
 * through Lovejoin, and the direct way's words were false for that (chunk
 * 51, e7a#2).
 */
export function StopDialog({
  placed,
  pools = false,
  cost,
  through,
  onThrough,
  busy,
  onStop,
  onClose,
}: {
  placed: boolean;
  /** Against a DEX's pools, as approved: there's no order to cancel, and one going out lands as it is (release review C13). */
  pools?: boolean;
  cost?: StopCost;
  through: boolean;
  onThrough: (through: boolean) => void;
  busy: boolean;
  onStop: (direct: boolean) => void;
  onClose: () => void;
}) {
  const tr = useT();
  // Not known yet (undefined), or not known at all ("failed"): the words true either way (e7a#2).
  const unknown = cost === undefined || cost === "failed";
  const known = cost === undefined || cost === "failed" ? undefined : cost;
  const mixes = !!known && !known.skipped && known.boxes > 0;
  const lovejoin = mixes && through;
  // A swap against the pools has no order to cancel: before it goes out, Stop keeps it from going.
  const ordered = placed && !pools;
  const ifGoing = pools ? IF_SWAPPING : IF_ORDERED;
  // What it says of its collateral's mix, by the worker's one rule (`collateralMix`), wherever Stop doesn't bring it back
  // directly: with no box there's no switch, and it isn't (1.6.0's release review, L1; its review of the fixes,
  // fx-promise).
  const mix = through || !mixes ? known?.collateralMix : undefined;
  // No box: where its return mixes the collateral first, all but that 5 ₳ comes back, which comes back later, as the
  // approval says it, never everything for the return's fee alone (the last look, LW-1). Where it may, everything comes
  // back, no fee named as the only one, and the line under says when that 5 ₳ is mixed. So too while the way back isn't
  // known: the dialog's own hedged words, already true either way (e7a#2).
  const mixedBack = mix === "mixed" && !mixes;
  const hedged = (mix === "ifLeft" && !mixes) || unknown;
  return (
    <Modal
      title={tr("swaps.stop.title")}
      titleId="session-stop-title"
      onClose={onClose}
      foot={
        <>
          <button type="button" className="secondary" onClick={onClose} disabled={busy}>
            {tr("lovejoin.stop.keep")}
          </button>
          <button type="button" className="danger" disabled={busy} onClick={() => onStop(mixes && !through)}>
            {tr(busy ? "swaps.stop.stopping" : !mixes ? "swaps.stop.confirm" : through ? "swaps.stop.throughLovejoin" : "swaps.stop.direct")}
          </button>
        </>
      }
    >
      {mixes && (
        <div className="setting-row">
          <span className="stack-tight">
            <span id="session-stop-lovejoin-label">{tr("swaps.lovejoin.label")}</span>
            <span className="note" id="session-stop-lovejoin-note">
              {tr(through ? "swaps.lovejoin.privacy.on" : "swaps.stop.privacy.direct")}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={through}
            aria-labelledby="session-stop-lovejoin-label"
            aria-describedby="session-stop-lovejoin-note"
            onClick={() => onThrough(!through)}
            disabled={busy}
            data-testid="session-stop-lovejoin-switch"
          />
        </div>
      )}
      <p className="note" data-testid="session-stop-what">
        {lovejoin
          ? joinSentences([
              tr(ordered ? "swaps.stop.cancelled" : pools ? "swaps.stop.notSwapped" : "swaps.stop.notPlaced"),
              !ordered && ifGoing(),
              tr("swaps.stop.throughCost", {
                boxes: boxesText(known),
                mixFees: formatAda(known.mixFees),
                backFees: formatAda(known.withdrawFees),
                delay: delayText(known.delay),
              }),
              ordered && tr("swaps.stop.cancelFeeToo"),
            ])
          : ordered
            ? hedged
              ? joinSentences([tr("swaps.stop.cancelled"), tr("swaps.stop.cancelFeeToo")])
              : tr(mixedBack ? "swaps.stop.cancelledMixed" : "swaps.stop.cancelledDirect")
            : joinSentences([
                tr(
                  pools
                    ? mixedBack
                      ? "swaps.stop.notSwappedMixed"
                      : hedged
                        ? "swaps.stop.notSwapped"
                        : "swaps.stop.notSwappedDirect"
                    : mixedBack
                      ? "swaps.stop.notPlacedMixed"
                      : hedged
                        ? "swaps.stop.notPlaced"
                        : "swaps.stop.notPlacedDirect",
                ),
                ifGoing(),
              ])}
      </p>
      {known?.skipped && (
        <p className="note" data-testid="session-stop-pool">
          {tr("swaps.stop.poolShort", { why: opening(known.skipped) })}
        </p>
      )}
      {/* Four boxes a mix asked, and it would go three: why (chunk 34's D3). */}
      {lovejoin && <WidthNote fellBack={known.fellBack} testId="session-stop-width" />}
      {/* Its collateral mixed first, under giveme.my's collateral, or mixed only if enough is left, as the approval says
          it (1.6.0's release review, L1; fx-promise). Mixed, in its own words: the approval's "too" points at GivemeNote,
          which this dialog doesn't have (the last look, LW-1). */}
      <CollateralMixLine mix={mix} mixed="swaps.stop.privacy.collateralMix" testId="session-stop-collateral-mix" />
      {cost === undefined && <p className="note">{tr("swaps.stop.working")}</p>}
    </Modal>
  );
}

/** What went out before Stop took effect: an order, which the wallet cancels, or a swap against a DEX's pools. */
type LateStop = "order" | "pools";

/**
 * Whether a swap went out before Stop took effect though the dialog said none
 * had (independent review L22), and which: `ordered`, as Stop's answer says;
 * `shown`, the page or the dialog's fresh read had one; `stopped`, the page
 * as Stop left it, whose swap shown says if it went against a DEX's pools
 * (chunk 24; the 1.3.0 release review, C24); `pools`, Stop's answer that the
 * latest swap it counts did, one given up too, which the page doesn't show
 * (cross-area review X04). Exported for its test.
 */
export function lateStopOf(ordered: boolean | undefined, shown: boolean, stopped: SessionView, pools = false): LateStop | undefined {
  if (!ordered || shown) return undefined;
  return pools || stopped.auto?.againstPools ? "pools" : "order";
}

/**
 * Stop's warning when a swap went out before it took effect (independent
 * review L22): an order is cancelled unless it fills first; a swap against a
 * DEX's pools can't be, and lands as it is or not at all, and either way
 * everything comes back (the 1.3.0 release review, C24). Exported for its
 * test.
 */
export function StoppedLate({ late }: { late: LateStop }) {
  const tr = useT();
  return (
    <Callout tone="warn" testId="session-stop-ordered">
      {late === "pools" ? tr("swaps.warn.stoppedLatePools") : tr("swaps.warn.stoppedLate")}
    </Callout>
  );
}

/**
 * A token the session holds or brings back, as every text view names one
 * (`tokenAmountText`): what the swap gets is in the quote's decimals.
 */
function heldText(t: TokenQuantity, s: SessionView, network: NetworkName): string {
  const d = s.swap?.display;
  const decimals = d && tokenKey(t) === tokenKeyOf(s.swap!.tokenOut) ? d.out.decimals : undefined;
  return tokenAmountText(network, { ...t, ...(decimals === undefined ? {} : { decimals }) });
}

/**
 * Why a swap that runs itself waits for the user, in words: the price, or
 * which of the wallet's checks what Minswap built failed (`detail`, launch
 * review #21). `cancelling`: Stop was pressed, so a refusal is of the cancel,
 * which the wallet builds itself and asks Minswap nothing for (chunk 24 Step
 * 3; the 1.3.0 release review, C15): stopping, the runner never places the
 * swap, and its return is never refused. `pools`: approved or sent against a
 * DEX's pools, as the timeline under it says, so the price is what swapping
 * now would give, never an order (cross-area review X05). It shows in the
 * paused warning, built here rather than in its JSX, so its keys are named
 * `.warn.`: the name is what keeps them checked.
 */
export function pauseText(p: SessionPause, approvedMinOut: string, out?: Pick, cancelling = false, pools = false): string {
  // Its funding went in parts and fell short: nothing of it is swapped (the owner's call, 2026-10-21).
  if (p.why === "short") return t("swaps.pause.warn.short", { landed: p.landed, total: p.total });
  if (p.why === "refused") {
    return cancelling
      ? t("swaps.pause.warn.cancelRefused", { detail: withStop(p.detail) })
      : t("swaps.pause.warn.refused", { detail: withStop(p.detail) });
  }
  const amount = (q: string) => (out ? amountOf(q, out) : q);
  const amounts = { now: amount(p.amountOut), approved: amount(approvedMinOut) };
  return pools ? t("swaps.pause.warn.pricePools", amounts) : t("swaps.pause.warn.price", amounts);
}

/** When a failed step is tried again. */
function retryText(at: number): string {
  const ms = at - Date.now();
  if (ms <= 0) return t("swaps.retry.now");
  return ms < 60_000 ? t("swaps.retry.soon") : t("swaps.retry.in", { count: Math.ceil(ms / 60_000) });
}

type Retry = NonNullable<SessionAuto["retry"]>;

/** The plain words for each reason the worker gives a failed step (sessions.ts retryReasonOf). */
const RETRY_REASONS: Record<Exclude<NonNullable<Retry["reason"]>, "other">, I18nKey> = {
  "minswap-rate-limited": "swaps.retry.rateLimited",
  "koios-rate-limited": "swaps.retry.koiosRateLimited",
  "minswap-silent": "swaps.retry.minswapSilent",
  "koios-silent": "swaps.retry.koiosSilent",
  "funding-unseen": "swaps.retry.fundingUnseen",
  "minswap-build-failed": "swaps.retry.minswapBuildFailed",
};

/**
 * Why a step failed, in plain words, when the worker knew why; else the error
 * itself. A retry recorded before the worker gave a reason has only its
 * error, written in English, the one language the worker had then: that one
 * alone is still read by its words.
 */
export function retryReason({ error, reason }: Retry): string {
  if (reason) return reason === "other" ? error : t(RETRY_REASONS[reason]);
  if (/limiting requests/i.test(error)) return t("swaps.retry.rateLimited");
  if (/no wallet utxos|insufficient balance/i.test(error)) return t("swaps.retry.fundingUnseen");
  if (/couldn't reach minswap/i.test(error)) return t("swaps.retry.minswapSilent");
  if (/koios/i.test(error)) return t("swaps.retry.koiosSilent");
  return error;
}

type StepState = "done" | "now" | "paused" | "failed" | "todo" | "skipped";

/**
 * Where a swap's last step takes what's at its account: directly, as chosen or with Lovejoin left out; through
 * Lovejoin, what goes into its boxes coming back later, each by itself, and the rest at once, as its approval's plan
 * said, once its return goes that way, or before it's built when the swap was approved to; and where its chain was
 * cut short or stopped, the chain's own words. It said "Everything at the account, under fresh registers" whichever
 * way it went, while a swap's spare ADA, and since 34e its proceeds' boxes, went into Lovejoin's pools for hours
 * (1.6.0's rehearsal, step 4). Those words stay for a return that went directly with nothing for a box, and for a swap
 * from before the switch whose return isn't built, which goes as Settings has it. Once the swap's own return went, a
 * chain sent after it is a later return's, a stranger's payment brought back, say, which takes the session's chain
 * record: it never speaks for the swap's own, which then says only which way that went (chunk 51, r2docs#1). Nor a
 * later part's reason for leaving Lovejoin out (laterSkip; chunk 51, l3screens#2).
 */
function backStepText(s: SessionView): string {
  const auto = s.auto!;
  if (s.lovejoinSkipped && !laterSkip(s)) return t("swaps.step.directLeftOut");
  if (auto.direct) return t("swaps.step.directChosen");
  const own = ownReturnAt(s);
  if (own >= 0 && s.txs.slice(own + 1).some(mixed)) {
    return t(s.txs.slice(0, own).some(mixed) ? "swaps.step.throughLovejoin" : "swaps.step.freshRegisters");
  }
  if (s.chain) return s.chain.cut || s.chain.stopped ? chainText(s.chain) : t("swaps.step.throughLovejoin");
  return own < 0 && auto.direct === false ? t("swaps.step.throughLovejoin") : t("swaps.step.freshRegisters");
}

/**
 * Where the swap's own return is among the session's transactions: its first. The worker takes a return for one of
 * only what others paid the account (KeptBack `strangers`) once one of the session's own went, over the same returns a
 * view shows (sessions.ts `apart`), so the first is always the swap's own. A later one may bring back what a stranger
 * paid it before it closed: the Received row counts it beside the swap's, and the last step never names it in the
 * swap's place (chunk 51, r2docs#1). -1 before any.
 */
const ownReturnAt = (s: SessionView) => s.txs.findIndex((x) => x.kind === "back");

/** A return's transaction through Lovejoin: every one of a chain's comes before its return, the WebAssembly's last. */
const mixed = (x: SessionTx) => x.kind === "deposit" || x.kind === "mix";

/**
 * Whether the session's reason for leaving Lovejoin out is a later return's, not the swap's own: the return that wrote
 * it (`lovejoinSkippedBy`, as the worker records it) isn't the swap's own, its first, such as a late leg's fill that no
 * listing held until the first had gone and that came back directly (chunk 51, l3screens#2). Read off the return
 * itself, as the view can't tell the swap's own of its collateral's mix alone and then the return directly, its own
 * reason with it, from a chain of one box: read off what went before, that reason was called a later part's once a
 * stranger's return came after it (l4worker#1). A record from before the worker kept which, the swap's own.
 */
function laterSkip(s: SessionView): boolean {
  const own = s.txs[ownReturnAt(s)];
  return !!s.lovejoinSkipped && s.lovejoinSkippedBy !== undefined && !!own && s.lovejoinSkippedBy !== own.txHash;
}

/**
 * A swap that runs itself, as four steps: funded, the order placed, filled
 * (or cancelled), and back in the private balance. Each is waiting, done
 * (with its transaction), or paused; the whole card turns the success colour
 * once it's over. A funding that never reached the chain fails the first
 * step, and none of the others happen.
 */
function Timeline({ s, busy, onRetry }: { s: SessionView; busy: boolean; onRetry: () => void }) {
  const tr = useT();
  const network = useNetwork();
  const auto = s.auto!;
  const sides = sidesOf(network, s);
  const at = { funding: 0, ordering: 1, filling: 2, cancelling: 2, returning: 3, done: 4 }[auto.step];
  const tx = (kind: SessionTx["kind"]) => s.txs.findLast((t) => t.kind === kind);
  const failed = s.stage === "failed";
  // Stopped before any order: the order and its fill never happen.
  const unordered = auto.stopping && !tx("swap");
  // Stopped, but an order Koios can't find yet is still open: not cancelled (independent review L16).
  const open = auto.orderOpen !== undefined && !auto.spent;
  // Nor a swap against a DEX's pools that went out before Stop took effect: it has no order to cancel, and lands as
  // it is, filled in itself, or not at all (chunk 24; the 1.3.0 release review, C24). One that never lands isn't
  // shown, and reads as stopped before any.
  // Nor every order read spent, its fill or refund told by the next run: no cancel goes, and the step is named as the
  // plan names it till then (chunk 51, l4worker#2).
  const cancelled = !!tx("cancel") || (auto.stopping && !auto.filled && !auto.refunded && !auto.againstPools && !auto.spent);
  // Unless its cancel was refused: the order is still open at the DEX, its funds with it (release review C15).
  // Stopping, the cancel is all the runner builds that can be refused (subOf).
  const cancelRefused = cancelled && !tx("cancel") && auto.paused?.why === "refused";
  // Its words: a swap against a DEX's pools once one has gone out, or before, approved so (release review C13).
  const pools = !!auto.againstPools || !!auto.approvedPools;
  // Its funding went in parts and fell short: the funding step failed, and what came waits to be brought back.
  const short = !!s.parts?.short;
  const state = (i: number): StepState => {
    if (failed) return i === 0 ? "failed" : "skipped";
    if (short && i === 0) return "failed";
    if ((i === 1 || i === 2) && unordered) return "skipped";
    if (i < at) return "done";
    if (i > at) return "todo";
    return auto.paused || auto.retry ? "paused" : "now";
  };
  // What the order placed asks for, once one is; the approved least before (independent review L24).
  const least = sides ? amountOf((tx("swap") && auto.placedMinOut) || auto.approvedMinOut, sides.get) : undefined;
  const steps: Array<{ title: string; sub: string; tx?: SessionTx }> = [
    {
      title: tr(failed ? "swaps.step.notFunded" : short ? "swaps.step.fundingShort" : "swaps.plan.funded"),
      // Only one turned away is known never to have gone out: one unseen may still land. In parts, how many are in.
      sub: failed
        ? tr(s.unsent ? "swaps.step.neverReached" : "swaps.step.notShownYet")
        : s.parts && (short || s.stage === "funding")
          ? tr("swaps.step.partsIn", { landed: s.parts.landed, total: s.parts.total })
          : tr("swaps.plan.fundedSub"),
      tx: tx("out"),
    },
    {
      title: tr(unordered ? "swaps.step.noOrder" : pools ? "swaps.plan.swapped" : "swaps.plan.ordered"),
      sub: unordered
        ? tr("swaps.step.stoppedBefore")
        : least
          ? tr("swaps.step.askedLeast", { least })
          : tr("swaps.step.throughMinswap"),
      tx: tx("swap"),
    },
    {
      title: tr(
        unordered
          ? "swaps.step.nothingToFill"
          : open
            ? "swaps.step.waitingOnOrder"
            : cancelRefused
              ? "swaps.paused.cancelRefused"
              : cancelled
                ? "swaps.step.cancelled"
              : auto.refunded
                ? "swaps.tag.refunded"
                : auto.partly
                  ? "swaps.tag.partly"
                  : "swaps.plan.filled",
      ),
      sub: tr(
        unordered
          ? "swaps.step.nothingOrdered"
          : open
            ? "swaps.step.openAtDex"
            : cancelRefused
              ? "swaps.sub.orderOpen"
              : cancelled
                ? "swaps.step.fundsBack"
              : auto.refunded
                ? "swaps.step.refundedSub"
                : auto.partly
                  ? "swaps.step.partlySub"
                  : auto.filled
                    ? "swaps.step.proceedsAt"
                    : pools
                      ? "swaps.step.filledInSwap"
                      : "swaps.plan.filledSub",
      ),
      tx: tx("cancel"),
    },
    {
      title: tr("swaps.plan.back"),
      sub: backStepText(s),
      // The swap's own return, never a later one of what a stranger paid its account (ownReturnAt; r2docs#1).
      tx: s.txs[ownReturnAt(s)],
    },
  ];
  const done = auto.step === "done";
  return (
    <div className={done ? "timeline timeline--done" : "timeline"} data-testid="session-timeline">
      <ol className="timeline__steps">
        {steps.map((step, i) => {
          const st = state(i);
          return (
            <li key={step.title} className={`timeline__step timeline__step--${st}`} data-state={st}>
              <span className="timeline__icon" aria-hidden="true">
                {st === "done" ? (
                  <CheckIcon size={14} />
                ) : st === "now" ? (
                  <span className="spin">
                    <SpinnerIcon size={14} />
                  </span>
                ) : st === "paused" ? (
                  <WarnIcon size={13} />
                ) : st === "failed" ? (
                  <CloseIcon size={13} />
                ) : st === "skipped" ? (
                  "–"
                ) : (
                  i + 1
                )}
              </span>
              <span className="timeline__title">{step.title}</span>
              {step.tx && st === "done" && (
                <ExplorerLink network={network} tx={step.tx.txHash} private note={false} className="timeline__link">
                  {tr("swaps.cardanoscan")}
                </ExplorerLink>
              )}
              <p className="timeline__sub">{step.sub}</p>
            </li>
          );
        })}
      </ol>
      {auto.retry && !auto.paused ? (
        <div className="timeline__now timeline__now--retry" data-testid="session-retry">
          {/* Read aloud as it changes: why, and when. Not the transaction under Details, whose hex each new failure
              replaces, thousands of characters a screen reader read out in full (1.6.0's release review, 322#1). */}
          <div className="timeline__said" aria-live="polite">
            <p>
              {/* Why, then when. An error with no code is shown as it came, often with no stop of its own (the node's
                  raw refusal): it takes one, and Japanese, which sets nothing between sentences, still sets a space
                  after a Latin one, so the time never runs into it. */}
              {joinSentences([withStop(retryReason(auto.retry)), retryText(auto.retry.at)])}
              {sentenceGap()}
              <button type="button" className="link" disabled={busy} onClick={onRetry}>
                {tr("lovejoin.mixes.tryNow")}
              </button>
            </p>
            {retryReason(auto.retry) !== auto.retry.error && <p className="timeline__error">{auto.retry.error}</p>}
          </div>
          {/* What Minswap built and couldn't run: a few KB of hex, out of the way and ready to copy for a report. */}
          {auto.retry.cbor && (
            <details className="disclosure">
              <summary>{tr("common.details")}</summary>
              <div className="field-row">
                <span className="note">{tr("swaps.retry.cbor", { bytes: auto.retry.cbor.length / 2 })}</span>
                <CopyButton value={auto.retry.cbor} label={tr("tx.copyCbor")} />
              </div>
              {/* What sending it on ties, as the explorer's links say what opening them does (1.6.0's release review,
                  322#0): it names the session's one-time account, whose funding anyone can follow. */}
              <p className="note" data-testid="session-retry-cbor-privacy">
                {tr("swaps.retry.privacy.cbor")}
              </p>
              <pre className="dapp-message" data-testid="session-retry-cbor">
                {auto.retry.cbor}
              </pre>
            </details>
          )}
        </div>
      ) : (
        // Paused, the callout above says why and what to do.
        !auto.paused && (
          <p className="timeline__now" data-testid="session-now" aria-live="polite">
            {nowLine(s)}
          </p>
        )
      )}
      {/* Each step's link is to a transaction only this wallet can tell is the user's. */}
      {steps.some((step, i) => step.tx && state(i) === "done") && <ExplorerNote what="transactions" />}
    </div>
  );
}

/** A stopped swap waiting on an order Koios can't find yet (independent review L16). */
const ORDER_OPEN = () => t("swaps.now.orderOpen");

/**
 * What's happening now, in plain words. A swap against a DEX's pools has no
 * order: it's on its way, Stop pressed as it went out or not, then filled in
 * itself as it lands, and nothing is cancelled (chunk 24; the 1.3.0 release
 * review, C13, C24). Found as the wallet unlocked, its next step waits a fresh
 * draw first (privacy review §3.1), which it says till `now` is past it: it
 * said it was asking Minswap all through the wait (chunk 51, e7a#4).
 */
export function nowLine(s: SessionView, now = Date.now()): string {
  const a = s.auto!;
  if (s.stage === "failed") return s.unsent ? neverSent(s) : t("swaps.now.fundingUnseen");
  if (heldByUnlock(a, now)) return t("swaps.now.waiting");
  switch (a.step) {
    case "funding":
      return t(a.stopping ? "swaps.now.stoppingAtFunding" : "swaps.now.funding");
    case "ordering":
      if (a.againstPools) return t("swaps.now.swapOnItsWay");
      if (a.stopping) return t("swaps.now.stoppingBringingBack");
      if (s.txs.some((x) => x.kind === "swap")) return t("swaps.now.orderOnItsWay");
      return t(a.approvedPools ? "swaps.now.quotingPools" : "swaps.now.quoting");
    case "filling":
      // Filled or refunded, or landed against a DEX's pools: nothing waits on a DEX, and there's no Stop. Its return
      // goes next, once an unlock's wait or Koios's listing lets it. So too once every order reads spent, its fill or
      // refund told by the next run (chunk 51, l3screens#1).
      if (a.filled || a.refunded || a.againstPools || a.spent) return t("swaps.now.comingBackNext");
      return t("swaps.now.filling");
    case "cancelling":
      // An order Koios can't find yet can't be cancelled: what the swap waits on, plainly (independent review L16).
      if (a.orderOpen !== undefined && !a.spent) return ORDER_OPEN();
      // Stopped, but filled or refunded first, or landed against a DEX's pools: there's nothing to cancel.
      if (a.filled || a.refunded || a.againstPools || a.spent) return t("swaps.now.comingBackNext");
      return t("swaps.now.cancelling");
    case "returning":
      if (s.chain) {
        const how = chainText(s.chain, !s.auto);
        return t("swaps.now.throughLovejoin", { how: `${how.charAt(0).toLowerCase()}${how.slice(1)}` });
      }
      return t("swaps.now.returning");
    case "done":
      // Refunded, the swap didn't happen: never "Done" (independent review M18).
      if (a.refunded) return t("swaps.now.refunded");
      if (a.partly) return t("swaps.now.partly");
      return t(a.filled ? "swaps.now.done" : "swaps.now.stopped");
  }
}

/** A Minswap token ID as a policy ID and an asset name. */
function tokenOf(id: string): { policyId: string; assetName: string } {
  return { policyId: id.slice(0, 56), assetName: id.slice(56) };
}

/** A Minswap token ID as the wallet keys tokens. */
function tokenKeyOf(id: string): string {
  return tokenKey(tokenOf(id));
}

/** A funding turned away before it went out, and why, when the worker knew (chunk 23's second review, DX-5). */
function neverSent(s: SessionView): string {
  return joinSentences([t("swaps.now.neverSent"), unsentWhyText(s.unsentWhy), t("swaps.now.removeIt")]);
}

/**
 * A session from before swaps ran themselves, or one the restore scan found: what to do next, by hand. Its return's
 * chain through Lovejoin, while it's sent, is its return on its way (C09).
 */
export function nextStep(s: SessionView, swapped: boolean, waiting: boolean): string {
  switch (byHandStage(s)) {
    case "funding":
      return t("swaps.next.funding");
    case "failed":
      return s.unsent ? neverSent(s) : t("swaps.next.fundingUnseen");
    case "returning":
      return t("swaps.next.returning");
    case "closed":
      // Found by a restore's scan: over here only. Another browser may still use its account (C18), and one that ended
      // by itself brought nothing back from here (C02): its Received row and what stays say the rest (cross-area
      // review X09).
      return t(s.recovered ? "swaps.next.closedFound" : "swaps.next.closed");
    case "open":
      // Found by a restore's scan, it has no swap to place: what it holds comes back.
      if (!swapped && !s.recovered) return t("swaps.next.placeOrder");
      // Its cancel sent: the order reads open until it lands, and what it spent as gone (1.5.0's release review, C04).
      if (waiting && s.cancelling) return t("swaps.next.cancelling");
      // Its cancel needs ADA alone at the account as collateral: 5 ₳ goes in first (cancelCollateral).
      if (waiting && s.cancelCollateral === "missing") return t("swaps.next.noCollateral");
      if (waiting && s.cancelCollateral === "coming") return t("swaps.next.collateralComing");
      if (waiting) return t("swaps.next.waiting");
      // Found, its order over and nothing at its account at a refresh: it ends by itself, unless something comes in
      // (settling; cross-area review X01, the last review L4).
      if (s.settling) return t("swaps.next.settling");
      // Its return through Lovejoin needs 5 ₳ at the account for the mixes: put in, or it comes back directly
      // (backCollateral, C53).
      if (!s.cancelling && s.backCollateral === "missing") return t("swaps.next.noBackCollateral");
      if (!s.cancelling && s.backCollateral === "coming") return t("swaps.next.backCollateralComing");
      return t("swaps.next.bringBack");
  }
}

export function SessionFoot({
  s,
  swapped,
  waiting,
  busy,
  onSwap,
  onCancel,
  onCollateral,
  onBackCollateral,
  onBack,
  onForget,
}: {
  s: SessionView;
  swapped: boolean;
  waiting: boolean;
  busy: boolean;
  onSwap: () => void;
  onCancel: () => void;
  /** 5 ₳ for the cancel's collateral, where the account holds none: built for its review. */
  onCollateral: () => void;
  /** 5 ₳ for the collateral of its return's mixes through Lovejoin, where the account holds none: built for its review. */
  onBackCollateral: () => void;
  onBack: () => void;
  onForget: () => void;
}) {
  const tr = useT();
  if (s.stage === "failed") {
    return (
      <button type="button" className="secondary" onClick={onForget} disabled={busy}>
        {tr(s.unsent ? "swaps.forget.remove" : "swaps.forget.confirm")}
      </button>
    );
  }
  // Its return on its way, its chain through Lovejoin too: another would only be refused (C09).
  if (byHandStage(s) !== "open") return null;
  return (
    <div className="stack">
      {!swapped && !s.recovered && (
        <button type="button" className="primary" onClick={onSwap} disabled={busy}>
          {tr(busy ? "swaps.foot.asking" : "swaps.foot.placeOrder")}
        </button>
      )}
      {/* A cancel the account can't put up a collateral for would only be refused: its 5 ₳ goes in first, and
          until it's there, the cancel waits (cancelCollateral). While a cancel is on its way, no 5 ₳ goes in and Cancel
          the order waits too (cancelling). */}
      {waiting && !s.cancelling && s.cancelCollateral === "missing" && (
        <button type="button" className="secondary" onClick={onCollateral} disabled={busy}>
          {tr(busy ? "common.building" : "swaps.foot.putCollateral")}
        </button>
      )}
      {waiting && (s.cancelling || s.cancelCollateral !== "missing") && (
        <button
          type="button"
          className="secondary"
          onClick={onCancel}
          disabled={busy || !!s.cancelling || s.cancelCollateral === "coming"}
        >
          {tr("swaps.foot.cancelOrder")}
        </button>
      )}
      {/* While 5 ₳ for its return's mixes is on its way, the page says to wait for it: Bring it back, which before
          it lands comes back directly, isn't the main button then, though it stays, since that 5 ₳ may never land
          (cross-area review X20). Nor while a found session waits to end by itself, its account read empty: it
          stays, since it reads the account again and takes a payout a refresh missed (settling; X01, the last
          review L4). */}
      {!waiting && (
        <button
          type="button"
          className={(swapped || s.recovered) && s.backCollateral !== "coming" && !s.settling ? "primary" : "secondary"}
          onClick={onBack}
          disabled={busy}
        >
          {tr("swaps.foot.bringBack")}
        </button>
      )}
      {/* Its return through Lovejoin, the private way, but for 5 ₳ at the account for the mixes: a button of its
          own beside Bring it back, which brings it back directly (backCollateral; 1.5.0's release review, C53). */}
      {!waiting && !s.cancelling && s.backCollateral === "missing" && (
        <button type="button" className="secondary" onClick={onBackCollateral} disabled={busy}>
          {tr("swaps.foot.putBackCollateral")}
        </button>
      )}
    </div>
  );
}
