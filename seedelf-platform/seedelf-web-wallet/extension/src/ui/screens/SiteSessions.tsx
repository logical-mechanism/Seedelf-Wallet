// A site's private session (chunk 15c, private CIP-30), from the wallet's
// side. The dApps page lists each under Sites; its page shows what its
// one-time account holds, with Top up (another payment from the private
// balance), Bring it back (everything at the account into the private
// balance; the site stays connected, to an empty account) and Disconnect
// (once it's empty: the session ends, and the site's next connect asks
// again). The site's own requests go through the connector's window.
//
// Disconnect waits while anything is on its way, to the account or from it
// (a funding, a top-up, a return or its chain through Lovejoin), and asks
// first: nothing reads a closed session again (launch review H7). A funded
// session whose site another request connected meanwhile says so, and its
// money comes back from here (#43).

import { useState, type FormEvent } from "react";
import { joinList, joinSentences, t, useT } from "../../i18n";

import type {
  Balances,
  DappSite,
  PendingTx,
  RefusedBy,
  SessionBackSummary,
  SessionOutSummary,
  SessionView,
} from "../../shared/rpc";
import { call, isStale, refusedByOf } from "../background";
import { AdaInput, lovelaceToSend, MinimumHint } from "../components/AdaInput";
import { Callout } from "../components/Callout";
import { GivemeNote } from "../components/GivemeNote";
import { HandleWarning } from "../components/HandleWarning";
import { HistoriesNote } from "../components/HistoriesNote";
import { PaidRows } from "../components/PaidRows";
import {
  chainText,
  CollateralHeldWayOut,
  CollateralReserveRow,
  CollateralTailNote,
  CollateralTailRow,
  IntoRow,
  LovejoinNote,
  LovejoinRows,
  LovejoinSkipped,
  LovejoinSwitch,
  TokenWays,
  ReturnLinks,
  reviewAfterSkip,
  useSendingLabel,
} from "../components/LovejoinReturn";
import { CopyButton } from "../components/CopyButton";
import { ExplorerLink, ExplorerNote } from "../components/ExplorerLink";
import { GlobeIcon } from "../components/Icons";
import { Modal } from "../components/Modal";
import { RefreshRow } from "../components/RefreshRow";
import { ReviewRows, Row } from "../components/ReviewRows";
import { homeBalance, TotalRows } from "../components/ReviewTotals";
import { Screen } from "../components/Screen";
import { SendButton } from "../components/SendButton";
import { unsentWhyText } from "../components/SessionRefused";
import { againOrForm, StaleFoot } from "../components/StaleReview";
import { entryLabel, TxDetailButton } from "../components/TxDetail";
import { LeftBehindNote, ReturnLeftOut } from "../components/SessionLeft";
import { TokenAmounts, tokenChoices } from "../components/TokenAmounts";
import { TokenAmountRow } from "../components/TokenList";
import { formatAda, lockedAside, shortHex, tokenKey, whenOf } from "../format";
import { useNetwork } from "../network";
import { useAmounts } from "../preferences";
import { tokenAmountText, tokenQuantity } from "../tokens";
import { SwapTag, type SwapTone } from "./Swaps";

/** A site's private session that isn't over. */
export const isSiteSession = (s: SessionView) => !!s.site && s.stage !== "closed";

const hostOf = (s: SessionView) => new URL(s.site!.origin).host;

/** The sites connected on this network (`dapp-sites`), or undefined until they're read. */
export type ConnectedSites = DappSite[] | undefined;

/**
 * Whether the session's site talks to it: the site is connected, to this
 * session. Another of its requests may have connected it meanwhile, to the
 * public account or another session (#43). Undefined until the sites are read.
 */
export function attachedTo(s: SessionView, sites: ConnectedSites): boolean | undefined {
  return sites && sites.some((x) => x.origin === s.site?.origin && x.session === s.index);
}

/**
 * Whether the session's site is connected at all, to this session or to
 * something else: a connect cancelled after its funding went out leaves it
 * connected to nothing, and the page mustn't say another request connected
 * it (chunk 23's second review, CW-6). Undefined until the sites are read.
 */
export function siteConnected(s: SessionView, sites: ConnectedSites): boolean | undefined {
  return sites && sites.some((x) => x.origin === s.site?.origin);
}

/**
 * Something on its way to the session's account or from it: its funding,
 * its return, or the return's chain through Lovejoin, sent but not all on
 * chain, and not cut short or stopped. Nothing sends a stopped chain's rest:
 * it waits at the account for Bring it back, as Swaps' `chainGoing` reads
 * it (cross-area review X10), and the worker's own Disconnect check still
 * waits for what the chain sent before it stopped.
 */
const moving = (s: SessionView) =>
  s.stage === "funding" || s.stage === "returning" || (!!s.chain && !s.chain.cut && !s.chain.stopped && s.chain.confirmed < s.chain.total);

/**
 * Why Disconnect waits, if it does: anything on its way to the account or
 * from it (the worker refuses too, and says the same), or what the account
 * still holds (launch review H7). Settings' Connected sites has no Refresh
 * (`canRefresh: false`): an account it hasn't read is left to the worker's
 * own check, which reads it.
 */
export function disconnectWait(s: SessionView, { canRefresh = true }: { canRefresh?: boolean } = {}): string | undefined {
  if (s.stage === "funding") return t("sites.wait.funding");
  if (moving(s)) return t("sites.wait.returning");
  if (s.stage === "failed") return undefined;
  if (!s.holding) return canRefresh ? t("sites.wait.refresh") : undefined;
  if (s.holding.utxos > 0) return t("sites.wait.bringBack");
  return undefined;
}

/** A site session's tag: connected, its funding or return on its way, a funding that never landed, or its site talking to something else. */
function tagOf(s: SessionView, attached?: boolean): { tone: SwapTone; label: string } {
  if (s.stage === "failed") return { tone: "bad", label: t("swaps.step.notFunded") };
  if (s.stage === "funding") return { tone: "live", label: t("sites.tag.funding") };
  // Funded in parts, and short of one: the site isn't given it, and what came waits to be brought back.
  if (s.parts?.short && s.stage === "open") return { tone: "wait", label: t("swaps.step.fundingShort") };
  if (s.stage === "returning") return { tone: "live", label: t("swaps.stage.returning") };
  if (attached === false) return { tone: "wait", label: t("sites.tag.notConnected") };
  return { tone: "done", label: t("sites.tag.connected") };
}

/** A site's private session in the dApps page's list: the site, the session, and its tag. */
export function SiteRow({ session: s, attached, onOpen }: { session: SessionView; attached?: boolean; onOpen: () => void }) {
  const tr = useT();
  return (
    <button type="button" className="token-row swap-row" onClick={onOpen}>
      <span className="swap-pair" aria-hidden="true">
        <span className="avatar activity__icon">
          <GlobeIcon size={16} />
        </span>
      </span>
      <span className="token-row__label">{hostOf(s)}</span>
      <SwapTag {...tagOf(s, attached)} />
      <span className="token-row__sub">{tr("lovejoin.privateSession", { number: s.index + 1 })}</span>
    </button>
  );
}

type Page = "main" | "top-up";

/** One site's private session: what it holds, and Top up, Bring it back and Disconnect. */
export function SiteSession({
  session: s,
  attached,
  connected,
  seedelf,
  reading,
  updatedAt,
  onRefresh,
  onBack,
  onPending,
  onDisconnected,
}: {
  session: SessionView;
  /** Whether its site talks to it (attachedTo); undefined until the sites are read. */
  attached?: boolean;
  /** Whether its site is connected to anything (siteConnected); undefined until the sites are read. */
  connected?: boolean;
  seedelf: Balances["seedelf"];
  reading: boolean;
  updatedAt?: number;
  onRefresh: () => void;
  onBack: () => void;
  /** A top-up was sent: Home's banner watches it. */
  onPending: (pending: PendingTx) => void;
  onDisconnected: () => void;
}) {
  const tr = useT();
  const network = useNetwork();
  const amounts = useAmounts();
  const [page, setPage] = useState<Page>("main");
  const [back, setBack] = useState<SessionBackSummary>();
  // Which way the return shown was built: through Lovejoin as Settings has it, or directly, by its switch.
  const [backThrough, setBackThrough] = useState(true);
  // Change on its review (chunk 34's 34e): the pool each token goes into, by its unit, null for back directly.
  const [backPools, setBackPools] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState(false);
  // What's busy is its return being built, Bring it back or its review's switch or Change, not Send (1.6.0's release
  // review, 320-screens#3).
  const [rebuilding, setRebuilding] = useState(false);
  const [error, setError] = useState<string>();
  const [disconnecting, setDisconnecting] = useState(false);
  // A return through Lovejoin: its Send button counts the chain's transactions.
  const backSending = useSendingLabel(s.index, busy && !rebuilding && !!back?.lovejoin);

  const act = async (task: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (page === "top-up") {
    return (
      <TopUp
        session={s}
        seedelf={seedelf}
        onCancel={() => setPage("main")}
        onSent={(pending) => {
          onPending(pending);
          setPage("main");
          onRefresh();
        }}
      />
    );
  }

  /** Builds the return through Lovejoin, as Settings has it, or directly: Bring it back, then its review's switch. */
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

  if (back) {
    return (
      <Screen
        title={tr("swaps.back.title")}
        titleId="site-back-review"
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
                setBack(undefined);
                onRefresh();
              })
            }
          />
        }
      >
        {/* The way back first, a switch, where it can't be missed (blind test §9.8; Stop's, 5289dcf). */}
        <LovejoinSwitch back={back} through={backThrough} busy={busy} onThrough={buildBack} />
        <ReviewRows testId="site-back-review">
          <LovejoinRows back={back} />
          <Row
            label={tr(back.lovejoin ? "swaps.back.backNow" : "swaps.back.intoPrivate")}
            value={`${formatAda(back.lovelace)}\u00a0₳`}
            strong
          />
          {back.tokens.map((t) => (
            <TokenAmountRow key={tokenKey(t)} label="" token={t} amount={tokenQuantity(network, t)} />
          ))}
          <Row label={tr(back.lovejoin ? "lovejoin.review.fees" : "review.fee")} value={`${formatAda(back.fee)}\u00a0₳`} />
          <Row
            label={tr("swaps.back.from")}
            value={tr("sites.back.fromValue", { utxos: tr("amount.utxos", { count: back.inputs }), number: s.index + 1 })}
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
        {/* Through Lovejoin, its chain's first transaction, the deposit, named, as a swap's return review opens it:
            `txHash` is the return, the last of the chain, which spends what isn't sent yet (chunk 51, x1b#1). */}
        <TxDetailButton
          txHash={back.lovejoin?.entry ?? back.txHash}
          label={back.lovejoin && entryLabel(back.lovejoin)}
          testId="site-back-tx"
        />
        <ReturnLeftOut leftOut={back.leftOut} />
        <HandleWarning tokens={back.tokens} returning />
        <LovejoinNote back={back} />
        <CollateralTailNote back={back} />
        <p className="note">{tr("sites.back.staysConnected")}</p>
        <ReturnLinks back={back} />
      </Screen>
    );
  }

  const holding = s.holding;
  const empty = !!holding && holding.utxos === 0;
  const failed = s.stage === "failed";
  const wait = disconnectWait(s);
  const bringBack = () => buildBack(true);
  // Asked first; the worker checks again, and its refusal shows here.
  const disconnect = () => {
    setDisconnecting(false);
    void act(async () => {
      await call("dapp-disconnect-session", { index: s.index });
      onDisconnected();
    });
  };
  // Funded, and its site doesn't talk to it: its money waits here for Bring it back (#43).
  const detached = attached === false && (s.stage === "open" || s.stage === "returning");
  // Why each action that can't be pressed can't, on the page and not only in a tooltip (chunk 23's second review,
  // CW-6). A wait the page's own note already gives (a funding or a return on its way) isn't said twice.
  const topUpWhy = failed ? undefined : s.stage === "funding" ? tr("sites.why.topUpFunding") : detached ? tr("sites.why.topUpDetached", { host: hostOf(s) }) : undefined;
  const backWhy = failed ? undefined : !holding ? tr("sites.why.unread") : empty ? tr("sites.why.backEmpty") : undefined;
  const disconnectWhy = wait && !moving(s) ? tr(holding ? "sites.why.disconnectHolds" : "sites.why.unread") : undefined;
  const why = [topUpWhy, backWhy, disconnectWhy].filter((w, i, all) => w && all.indexOf(w) === i);

  return (
    <Screen
      title={hostOf(s)}
      titleId="site-session-title"
      onBack={onBack}
      aside={tr("lovejoin.privateSession", { number: s.index + 1 })}
      error={error}
      // Three actions and why some wait: kept in view, they covered the page's warnings at 360 px, so they follow
      // them instead (chunk 23's second review, CW-6).
      footSticky={false}
      foot={
        <div className="stack">
          {!failed && (
            <div className="actions">
              <button
                type="button"
                className="secondary"
                onClick={() => setPage("top-up")}
                disabled={busy || !!topUpWhy}
                title={topUpWhy}
              >
                {tr("sites.topUp")}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || !holding || empty}
                title={!holding ? tr("sites.wait.refresh") : empty ? tr("sites.holdsNothing") : undefined}
                onClick={bringBack}
              >
                {busy ? "…" : tr("swaps.foot.bringBack")}
              </button>
            </div>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => setDisconnecting(true)}
            disabled={busy || !!wait}
            title={wait}
            data-testid="site-disconnect"
          >
            {tr("sites.disconnect")}
          </button>
          {why.length > 0 && (
            <p className="note" data-testid="site-session-why">
              {joinSentences(why)}
            </p>
          )}
        </div>
      }
    >
      <RefreshRow reading={reading} updatedAt={updatedAt} onRefresh={onRefresh} />
      <div className="field-row">
        <SwapTag {...tagOf(s, attached)} />
        {/* The account on Cardanoscan, where what the site did with it shows: the note goes under the row. */}
        <ExplorerLink network={network} address={s.address} private note={false}>
          {tr("sites.onCardanoscan")}
        </ExplorerLink>
      </div>
      <ExplorerNote what="account" />
      <ReviewRows testId="site-session-rows">
        {/* A balance: hidden while balances are (launch review #56). Its tokens on the same labelled row, not rows
            with none (chunk 23's second review, DX-5). */}
        <Row
          label={tr("swaps.rows.itHolds")}
          value={
            holding
              ? joinList([`${amounts.ada(holding.lovelace)}\u00a0₳`, ...holding.tokens.map((t) => amounts.text(tokenAmountText(network, t)))])
              : tr("sites.refreshToRead")
          }
          strong
        />
        <Row label={tr("lovejoin.review.account")} value={shortHex(s.address, 16, 8)} title={s.address} />
        <Row label={tr("swaps.rows.started")} value={whenOf(s.createdAt, new Date())} />
        {s.chain && (s.chain.cut || s.chain.confirmed < s.chain.total) && (
          <Row label={tr("sites.throughLovejoin")} value={chainText(s.chain, !s.auto)} />
        )}
      </ReviewRows>
      {/* Its return held at its collateral's mix past the hour: the rest back without it, then the page reads again (1.7.0),
          and its return's review opens, as Bring it back's does: nothing brings a site's session back by itself (1.7.0's
          release review, pr337#1). */}
      <CollateralHeldWayOut
        held={s.collateralHeld}
        busy={busy}
        onSkip={() =>
          void act(async () => {
            const after = await call("session-skip-collateral-mix", { index: s.index });
            onRefresh();
            if (reviewAfterSkip(after, s.holding)) await reviewBack(true);
          })
        }
      />
      <div className="field-row">
        <span className="note">{tr("sites.addressNote")}</span>
        <CopyButton value={s.address} label={tr("sites.copyAddress")} />
      </div>
      {detached && (
        <Callout tone="warn" testId="site-session-detached">
          <div className="stack-tight">
            {/* Connected to nothing, after a cancelled connect, say: no other request connected it (CW-6). Or its
                funding fell short of a part, and the site wasn't given it (the owner's call, 2026-10-21). */}
            <span>
              {s.parts?.short
                ? tr("sites.warn.short", { host: hostOf(s), landed: s.parts.landed, total: s.parts.total })
                : tr(connected === false ? "sites.warn.notConnected" : "sites.warn.detached", { host: hostOf(s) })}
            </span>
            {!empty && holding && (
              <button type="button" className="link align-start" onClick={bringBack} disabled={busy}>
                {tr("swaps.foot.bringBack")}
              </button>
            )}
          </div>
        </Callout>
      )}
      {moving(s) && (
        <p className="note" data-testid="site-session-wait">
          {tr(s.stage === "funding" ? "sites.movingFunding" : "sites.movingReturn")}
        </p>
      )}
      <LovejoinSkipped reason={s.lovejoinSkipped} />
      <LeftBehindNote leftBehind={s.leftBehind} />
      {failed ? (
        <p className="note" data-testid="site-session-failed">
          {/* Turned away: why, when the worker knew (DX-5). */}
          {s.unsent ? joinSentences([unsentWhyText(s.unsentWhy), tr("sites.failed.neverSent")]) : tr("sites.failed.unseen")}
        </p>
      ) : (
        <Callout tone="info" testId="site-session-positions">{tr("sites.positions")}</Callout>
      )}
      <Callout tone="privacy">{tr("sites.privacy.onlyThisAccount")}</Callout>
      {disconnecting && (
        <DisconnectSession
          session={s}
          attached={attached}
          connected={connected}
          busy={busy}
          onKeep={() => setDisconnecting(false)}
          onDisconnect={disconnect}
        />
      )}
    </Screen>
  );
}

/** Disconnect asks first: what ends, and that the wallet stops reading the account. Exported for its test. */
export function DisconnectSession({
  session: s,
  attached,
  connected,
  busy,
  onKeep,
  onDisconnect,
}: {
  session: SessionView;
  attached?: boolean;
  /** Whether its site is connected to anything: one connected to nothing isn't said to stay connected (CW-6). */
  connected?: boolean;
  busy: boolean;
  onKeep: () => void;
  onDisconnect: () => void;
}) {
  const tr = useT();
  return (
    <Modal
      title={tr("sites.disconnectTitle", { host: hostOf(s) })}
      titleId="site-disconnect-title"
      onClose={onKeep}
      foot={
        <>
          <button type="button" className="secondary" onClick={onKeep} disabled={busy}>
            {/* Settings' own disconnect asks the same, and Spanish needs the site's gender, not a box's. */}
            {tr("sites.keepIt")}
          </button>
          <button type="button" className="danger" onClick={onDisconnect} disabled={busy} data-testid="site-disconnect-confirm">
            {tr("sites.disconnectConfirm")}
          </button>
        </>
      }
    >
      <p className="note">
        {joinSentences([
          tr(
            attached !== false
              ? "sites.disconnect.attached"
              : connected === false
                ? "sites.disconnect.notConnected"
                : "sites.disconnect.detached",
            { number: s.index + 1, host: hostOf(s) },
          ),
          tr("sites.disconnect.stopsReading"),
        ])}
      </p>
    </Modal>
  );
}

/**
 * Why a top-up puts a new 5 ₳ collateral back, and how it comes back: with the next return, or, where a 5 ₳ pool may
 * take it (the top-up's `summary`: `collateralMix`, its reserve, `collateralReserve`, paid or not), mixed once at that
 * return only if enough is left then, since what the site's transactions leave decides, and back by itself later
 * (1.6.0's release review, 323-worker#6, R3-9; its review of the fixes, fx-promise). Required, so no review can leave
 * it out (R3-1). Exported for its test.
 */
export function TopUpCollateralNote({ summary }: { summary: Pick<SessionOutSummary, "collateralReserve" | "collateralMix"> }) {
  const tr = useT();
  const mixed = !!summary.collateralMix;
  return (
    <p className="note" data-testid="top-up-collateral">
      {tr(mixed ? "sites.topUp.collateralMixed" : "sites.topUp.collateral")}
    </p>
  );
}

/** Another payment into a site's private session: an amount and tokens, reviewed, then sent. */
function TopUp({
  session: s,
  seedelf,
  onCancel,
  onSent,
}: {
  session: SessionView;
  seedelf: Balances["seedelf"];
  onCancel: () => void;
  onSent: (pending: PendingTx) => void;
}) {
  const tr = useT();
  const amounts = useAmounts();
  const [amount, setAmount] = useState("");
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [review, setReview] = useState<SessionOutSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The worker's words for a top-up that can't go as it is: Send gives way to building it again (chunk 23's
  // second review, DX-1, as private Send's does), and who refused it when that's giveme.my (blind test §9.5).
  const [stale, setStale] = useState<{ detail: string; by?: RefusedBy }>();

  const tokens = tokenChoices(useNetwork(), seedelf.tokens, typed);
  const withTokens = tokens.sent.length > 0;
  const lovelace = lovelaceToSend(amount, withTokens);
  const tooMuch = !!lovelace && BigInt(lovelace) > BigInt(seedelf.lovelace);
  const ready = !!lovelace && !tooMuch && tokens.ok;

  async function make() {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setReview(await call("session-top-up-build", { index: s.index, lovelace: lovelace!, tokens: tokens.sent }));
      setStale(undefined);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function build(e: FormEvent) {
    e.preventDefault();
    void make();
  }

  async function send() {
    if (!review || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onSent(await call("session-top-up-submit", { txHash: review.txHash }));
    } catch (err) {
      if (isStale(err)) setStale({ detail: (err as Error).message, by: refusedByOf(err) });
      else setError((err as Error).message);
      setBusy(false);
    }
  }

  function toForm() {
    setReview(undefined);
    setStale(undefined);
    setError(undefined);
  }

  if (review) {
    const [topUp, collateral] = review.payments;
    // Less what it pays for its collateral's mix, which a row of its own shows. Each token as the private side holds
    // it, with Koios's decimals from the rows the top-up spends: WebAssembly's token lists carry none, and a token off
    // the wallet's list showed in raw units, as Make public's review never does (chunk 51, r2sign#3's sibling). The
    // wallet's list still comes first (tokens.ts `tokenDecimals`).
    const paid = topUp && {
      ...topUp,
      lovelace: (BigInt(topUp.lovelace) - BigInt(review.collateralReserve ?? "0")).toString(),
      tokens: topUp.tokens.map((tk) => ({ ...seedelf.tokens.find((h) => tokenKey(h) === tokenKey(tk)), ...tk })),
    };
    return (
      <Screen
        title={tr("sites.topUp.reviewTitle")}
        titleId="top-up-review"
        review
        onBack={toForm}
        backDisabled={busy}
        aside={tr("review.nothingSent")}
        error={error}
        foot={
          stale ? (
            <StaleFoot detail={stale.detail} by={stale.by} busy={busy} onAgain={againOrForm(ready, make, toForm)} />
          ) : (
            <button type="button" className="primary" onClick={() => void send()} disabled={busy}>
              {busy ? tr("common.sending") : tr("common.send")}
            </button>
          )
        }
      >
        <ReviewRows testId="top-up-review">
          <Row label={tr("lovejoin.review.to")} value={tr("lovejoin.privateSession", { number: review.index + 1 })} strong />
          <PaidRows label={tr("sites.topUp.amount")} paid={paid} />
          {collateral && <Row label={tr("lovejoin.review.itsCollateral")} value={tr("swaps.review.comesBack", { ada: formatAda(collateral.lovelace) })} />}
          <CollateralReserveRow reserve={review.collateralReserve} />
          <Row label={tr("review.fee")} value={`${formatAda(review.fee.total)}\u00a0₳`} />
          {/* What leaves the private balance, and what it holds after, as a session's funding says them, not its change
              (blind test §9.8, T16). */}
          <TotalRows
            side="private"
            leaving={review.payments.reduce((sum, p) => sum + BigInt(p.lovelace), BigInt(review.fee.total))}
            before={homeBalance(seedelf)}
            tokens={paid?.tokens.length ?? 0}
          />
        </ReviewRows>
        <TxDetailButton txHash={review.txHash} testId="top-up-tx" />
        {collateral && <TopUpCollateralNote summary={review} />}
        <Callout tone="privacy">{tr("sites.topUp.privacy.links")}</Callout>
        <HistoriesNote histories={review.histories} session={review.index} testId="top-up-histories" />
        <GivemeNote funding account={review.collateralAccount} />
      </Screen>
    );
  }

  return (
    <Screen
      onSubmit={build}
      title={tr("sites.topUp")}
      titleId="top-up-title"
      onBack={onCancel}
      // The side Home hands it, said as Make public says it: "available", and what's locked beside it (chunk 12's #23).
      // Called the private balance, 40 ₳ of 100 ₳ with 60 ₳ locked read as all of it (chunk 51, r2screens#1's class).
      aside={
        seedelf.locked.utxos
          ? tr("withdraw.asideAvailable", { amount: amounts.ada(seedelf.lovelace) }) + lockedAside(seedelf, amounts.ada)
          : tr("sites.topUp.aside", { ada: amounts.ada(seedelf.lovelace) })
      }
      error={error}
      foot={
        <button type="submit" className="primary" disabled={!ready || busy}>
          {tr(busy ? "common.building" : "common.review")}
        </button>
      }
    >
      <div className="field">
        <label htmlFor="top-up-amount">{tr("sites.topUp.amount")}</label>
        <AdaInput
          id="top-up-amount"
          value={amount}
          onChange={setAmount}
          placeholder={withTokens ? tr("sites.topUp.minimum") : "0"}
        />
        {tooMuch && (
          <p className="field-note">
            {tr("withdraw.tooMuch", {
              amount: amounts.ada(seedelf.lovelace),
              available: tr(seedelf.locked.utxos ? "withdraw.available" : "withdraw.inPrivate"),
            })}
          </p>
        )}
      </div>
      {withTokens && <MinimumHint />}
      <TokenAmounts held={seedelf.tokens} typed={typed} onChange={setTyped} />
      <p className="note">{tr("sites.topUp.into", { number: s.index + 1, host: hostOf(s) })}</p>
    </Screen>
  );
}
