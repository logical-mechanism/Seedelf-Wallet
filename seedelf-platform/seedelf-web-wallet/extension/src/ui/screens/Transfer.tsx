// Send, on the private side: pay seedelfs from the private (Seedelf) balance,
// up to 100 at once, or the most possible (Max) to one, as the other Sends and
// Make public do (blind test §9.6).
// Each recipient is pasted by full name (tags aren't unique), looked up in the
// wallet contract, and shown before anything is built. With tokens, an amount
// may stay empty: only the ADA they need goes. An ordinary address pasted
// instead is offered both ways to pay it (blind test §9.7). The worker builds
// the transfer, measuring its spends in the wallet, and nothing is sent until
// the user has reviewed it and pressed Send.

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { joinSentences, useT } from "../../i18n";

import type { Balances, Contact, PendingTx, SeedelfLookup, TransferSummary } from "../../shared/rpc";
import { SEEDELF_NAME_RULE, seedelfName } from "../../shared/seedelf-name";
import { call, isStale } from "../background";
import { BuildStage } from "../components/BuildStage";
import { AdaInput, amountText, MinimumHint, MinimumNote } from "../components/AdaInput";
import { Callout } from "../components/Callout";
import { GivemeNote } from "../components/GivemeNote";
import { Clearable } from "../components/Clearable";
import { ContactEditor, ContactPicker, useContacts } from "../components/Contacts";
import { HintButton, HintText, useHint } from "../components/Hint";
import { LeftOutNote } from "../components/LeftOut";
import { SeedelfSearch } from "../components/SeedelfSearch";
import { nameLooksShared, readsAsName, searchSeedelfs, SEARCH_SHOWN, type NamedOthers } from "../seedelf-search";
import {
  AddRecipient,
  fieldId,
  heldFor,
  RecipientCard,
  recipientAmounts,
  ReviewRecipients,
  ReviewWait,
  TooMuchTogether,
  type ToState,
  useRecipients,
  waitingFor,
} from "../components/Recipients";
import { Row } from "../components/ReviewRows";
import { againOrForm, RenewedNote, StaleFoot, useStale } from "../components/StaleReview";
import { TotalRows } from "../components/ReviewTotals";
import { TxDetailButton } from "../components/TxDetail";
import { Screen } from "../components/Screen";
import { HandleWarning } from "../components/HandleWarning";
import { HistoriesNote } from "../components/HistoriesNote";
import { TokenAmounts } from "../components/TokenAmounts";
import { TokenAmountRow } from "../components/TokenList";
import { adaText, formatAda, lockedAside, shortCounterparty, tokenKey as key } from "../format";
import { useNetwork } from "../network";
import { useAmounts } from "../preferences";
import { withoutStop } from "../sentence";
import { tokenQuantity } from "../tokens";
import { MaxLeftNote } from "./Withdraw";

export type Found = { state: "idle" } | { state: "looking" } | { state: "found"; seedelf: SeedelfLookup } | { state: "error"; message: string };

/** Where an ordinary address pasted into Send is paid from instead: Make public, or the public account's Send. */
export type AddressRoute = "private" | "public";

/**
 * The amount an address's route hands on: what's typed, or nothing with Max on. The box keeps the figure typed
 * before Max, unused and out of sight, and Max isn't carried either: the public account is another balance, and
 * Make public's Max sends every token too, so the other form asks for its own amount (cross-area review).
 */
export const handedOnAmount = (typed: string, max: boolean): string => (max ? "" : typed);

export function Transfer({
  seedelf,
  total,
  onPayAddress,
  publicBlocked,
  picked,
  onCancel,
  onSent,
}: {
  seedelf: Balances["seedelf"];
  /**
   * An ordinary address was pasted: pay it from `route` instead, with the amount typed (P-1). Make public was the
   * only way offered, and two blind testers found the public account's Send only after it failed, or never (blind
   * test §9.7, T04b, T06).
   */
  onPayAddress?: (route: AddressRoute, to: string, amount: string) => void;
  /** Why the public account's Send can't pay now (nothing in it, a transaction on its way): said on its choice, which is off. */
  publicBlocked?: string;
  /** Tokens picked already, from a token's details: each asks for its amount. */
  picked?: Record<string, string>;
  /** The whole private balance, as Home shows it (locked UTxOs in): the review's balance after. */
  total?: string;
  onCancel: () => void;
  onSent: (pending: PendingTx) => void;
}) {
  const network = useNetwork();
  const t = useT();
  const list = useRecipients("", picked);
  const [found, setFound] = useState<Record<number, Found>>({});
  const [max, setMax] = useState(false);
  const [summary, setSummary] = useState<TransferSummary>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The worker's words for a review that can't go as it is: Send gives way to building it again.
  const stale = useStale();
  // A refusal is about what was asked: once the form changes, it's gone, not left to read as the new answer (T05).
  useEffect(() => setError(undefined), [list.drafts, max]);

  // Max pays a single Seedelf: everything but the fee and what the tokens that stay need. Tokens added go too.
  const maxed = max && !list.several;
  const amounts = recipientAmounts(network, seedelf.tokens, list.drafts, maxed);
  const foundOf = (id: number): Found => found[id] ?? { state: "idle" };
  // The builder decides exactly (fee, change); this catches the obvious case early.
  const tooMuch = !maxed && amounts.total > BigInt(seedelf.lovelace);
  const ready = list.drafts.every((d) => foundOf(d.id).state === "found") && amounts.ok && !tooMuch;
  const available = t(seedelf.locked.utxos ? "withdraw.available" : "withdraw.inPrivate");
  // The form's balance lines, hidden with the balances; the review shows what's sent in full (HM-9).
  const shown = useAmounts();
  const toState = (id: number, to: string): ToState => {
    const state = foundOf(id).state;
    if (to.trim() === "") return "empty";
    // Not a whole name yet ("idle" with text typed) is said under the field, as an error is.
    return state === "found" ? "ok" : state === "looking" ? "reading" : "bad";
  };
  const waiting = amounts.each.map((e) =>
    waitingFor({
      to: toState(e.draft.id, e.draft.to),
      amount: e.draft.amount,
      tokensPicked: e.picked,
      tokensOk: e.tokens.ok,
      tokensAway: e.away.length > 0,
      max: maxed,
      emptyTo: "review.why.seedelf",
    }),
  );

  async function build() {
    if (!ready || busy) return;
    setBusy(true);
    setError(undefined);
    // The refusal stays, and its foot says it's building, until the new review is in (PY-1).
    try {
      const payments = amounts.each.map(({ draft, lovelace, tokens }) => {
        const f = foundOf(draft.id);
        return { to: f.state === "found" ? f.seedelf.name : draft.to, lovelace: lovelace ?? null, tokens: tokens.sent };
      });
      setSummary(await call("transfer-build", { payments }));
      stale.built();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function review(e: FormEvent) {
    e.preventDefault();
    void build();
  }

  async function send() {
    if (!summary || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      onSent(await call("transfer-submit", { txHash: summary.txHash }));
    } catch (err) {
      if (isStale(err)) stale.refused(err);
      else setError((err as Error).message);
      setBusy(false);
    }
  }

  /** Back from the review: its error is the review's, so the form it goes back to starts clean, as a swap's does. */
  function toForm() {
    setSummary(undefined);
    setError(undefined);
    stale.clear();
  }

  if (summary) {
    const several = summary.payments.length > 1;
    // A payment to one of your own Seedelfs comes back to the private balance: it isn't leaving.
    const leaving = summary.payments.reduce((sum, p) => (p.toSelf ? sum : sum + BigInt(p.lovelace)), BigInt(summary.fee.total));
    const tokenKinds = new Set(summary.payments.filter((p) => !p.toSelf).flatMap((p) => p.tokens.map(key))).size;
    const recipientRows = (i: number) => {
      const p = summary.payments[i]!;
      return (
        <>
          {/* The whole name: a shortened one is what a lookalike matches (chunk 23's review, S-4). */}
          {p.label ? (
            <>
              <Row label={t("destination.to")} value={p.label} strong />
              <Row label={t("utxos.seedelfName")} value={p.to} whole />
            </>
          ) : (
            <Row label={t("destination.to")} value={p.to} whole />
          )}
          <Row label={t("common.amount")} value={amountText(p.lovelace, p.minimum, amounts.each[i]?.lovelace ?? "0")} strong />
          {p.tokens.map((tk, n) => {
            const held = seedelf.tokens.find((h) => key(h) === key(tk));
            return (
              <TokenAmountRow
                key={key(tk)}
                label={n === 0 ? t("review.tokens") : ""}
                token={held ?? tk}
                amount={tokenQuantity(network, { ...held, ...tk })}
              />
            );
          })}
        </>
      );
    };
    return (
      <Screen
        title={t("withdraw.review.title")}
        titleId="transfer-review"
        review
        onBack={toForm}
        backDisabled={busy}
        aside={t("review.nothingSent")}
        error={error}
        foot={
          stale.detail !== undefined ? (
            <StaleFoot detail={stale.detail} by={stale.by} busy={busy} onAgain={againOrForm(ready, build, toForm)} />
          ) : (
            <>
              <RenewedNote renewed={stale.renewed} />
              <button type="button" className="primary" onClick={send} disabled={busy}>
                {busy ? t("common.sending") : t("common.send")}
              </button>
            </>
          )
        }
      >
        <ReviewRecipients testId="transfer-review" payments={summary.payments} rows={recipientRows}>
          <Row label={t("review.fee")} value={adaText(summary.fee.total)} />
          {/* More than one transaction holds, by UTxOs or size: it goes as several (the owner's test of 1.6.0). */}
          {summary.parts && <Row label={t("review.parts")} value={String(summary.parts.length)} />}
          <TotalRows side="private" leaving={leaving} before={total} tokens={tokenKinds} />
        </ReviewRecipients>
        <TxDetailButton txHash={summary.txHash} parts={summary.parts} testId="transfer-tx" />
        {summary.parts && (
          <p className="note" data-testid="transfer-parts">
            {joinSentences([
              t("review.partsNote", { count: summary.parts.length }),
              summary.parts.some((p) => p.waits) && t("review.partsWait", { count: summary.parts.filter((p) => p.waits).length }),
            ])}
          </p>
        )}
        <HistoriesNote histories={summary.histories} max={summary.max} testId="transfer-histories" />
        {/* What Max leaves, and why it can't go: the balance after said it with no reason, and T05's tester took
            it for a bug (blind test §4.4). */}
        {summary.max && summary.changeTokens > 0 && (
          <p className="note" data-testid="transfer-max-kept">
            {t("transfer.maxKept", { amount: formatAda(summary.changeLovelace), count: summary.changeTokens })}
          </p>
        )}
        <MaxLeftNote of={summary} testId="transfer-left" />
        <LeftOutNote leftOut={summary.leftOut} testId="transfer-left-out" />
        {summary.payments.map((p, i) => (
          <MinimumNote
            key={i}
            lovelace={p.lovelace}
            minimum={p.minimum}
            asked={amounts.each[i]?.lovelace ?? "0"}
            tokens={p.tokens.length}
            who={several ? t("recipients.nth", { number: i + 1 }) : undefined}
          />
        ))}
        {/* With several, each of your own by its number: "one of these" didn't say which (PY-5). */}
        {summary.payments.map(
          (p, i) =>
            p.toSelf && (
              <Callout key={i} tone="warn" testId="transfer-to-self">
                {several ? t("transfer.warn.toSelfSeveral", { number: i + 1 }) : t("transfer.warn.toSelf")}
              </Callout>
            ),
        )}
        <p className="note">
          {joinSentences([t(several ? "send.review.onlyOwnerEach" : "send.review.onlyOwnerThis"), t("send.review.confirmTime")])}
        </p>
        <GivemeNote account={summary.collateralAccount} />
      </Screen>
    );
  }

  return (
    <Screen
      onSubmit={review}
      title={t("home.action.send")}
      titleId="transfer-title"
      onBack={onCancel}
      aside={
        seedelf.locked.utxos
          ? `${t("withdraw.asideAvailable", { amount: shown.ada(seedelf.lovelace) })}${lockedAside(seedelf, shown.ada)}`
          : t("withdraw.asidePrivate", { amount: shown.ada(seedelf.lovelace) })
      }
      error={error}
      foot={
        <>
          <BuildStage busy={busy} />
          <button type="submit" className="primary" disabled={!ready || busy}>
            {busy ? t("common.building") : t("common.review")}
          </button>
          {!ready && <ReviewWait reasons={waiting} tooMuch={tooMuch} busy={busy} />}
        </>
      }
    >
      {list.drafts.map((d, i) => {
        const f = foundOf(d.id);
        const e = amounts.each[i];
        const withTokens = (e?.tokens.sent.length ?? 0) > 0;
        return (
          <RecipientCard
            key={d.id}
            index={i}
            count={list.drafts.length}
            onRemove={() => {
              list.remove(d.id);
              setFound(({ [d.id]: _, ...rest }) => rest);
            }}
          >
            <SeedelfNameInput
              id={fieldId("transfer-to", d, i)}
              value={d.to}
              onChange={(to) => list.update(d.id, { to })}
              onFound={(result) => setFound((all) => ({ ...all, [d.id]: result }))}
              // One recipient only: the other form takes the address and the amount over, and others here would be lost.
              onPayAddress={
                list.several || !onPayAddress ? undefined : (route, to) => onPayAddress(route, to, handedOnAmount(d.amount, maxed))
              }
              publicBlocked={publicBlocked}
            />
            {f.state === "found" && f.seedelf.own && (
              <Callout tone="warn" testId="transfer-own">
                {t("transfer.warn.ownSeedelf")}
              </Callout>
            )}

            <div className="field">
              <label htmlFor={fieldId("transfer-amount", d, i)}>{t("common.amount")}</label>
              <AdaInput
                id={fieldId("transfer-amount", d, i)}
                value={d.amount}
                onChange={(amount) => list.update(d.id, { amount })}
                disabled={maxed}
                shown={t("common.maxUpTo", { amount: shown.ada(seedelf.lovelace) })}
                placeholder={withTokens ? t("common.minimum") : "0"}
                autoFocus={false}
              >
                {/* The most there is, as the other Sends and Make public have: T05's tester found it in about 15
                    guesses, without (blind test §9.6). */}
                {!list.several && (
                  <button type="button" className="chip" aria-pressed={max} onClick={() => setMax(!max)}>
                    {t("common.max")}
                  </button>
                )}
              </AdaInput>
              {!list.several && tooMuch && (
                <p className="field-note" data-testid="transfer-too-much">
                  {t("withdraw.tooMuch", { amount: shown.ada(seedelf.lovelace), available })}
                </p>
              )}
            </div>
            {maxed ? (
              <p className="note" data-testid="transfer-max-note">
                {t(seedelf.locked.utxos ? "transfer.privacy.maxLocked" : "transfer.privacy.max")}
              </p>
            ) : (
              withTokens && <MinimumHint />
            )}

            <TokenAmounts
              held={heldFor(network, seedelf.tokens, list.drafts, d)}
              typed={d.tokens}
              onChange={(tokens) => list.update(d.id, { tokens })}
            />
            <HandleWarning tokens={e?.tokens.sent ?? []} />
          </RecipientCard>
        );
      })}
      <AddRecipient
        count={list.drafts.length}
        onAdd={() => {
          setMax(false);
          list.add();
        }}
      />
      {list.several && (
        <TooMuchTogether total={amounts.total} available={seedelf.lovelace} testId="transfer-too-much" where={available} />
      )}

      <Callout tone="privacy">
        {t("transfer.privacy.timing")}
      </Callout>
    </Screen>
  );
}

/** An ordinary address or a $handle, which Send can't pay: Make public and the public account's Send can. */
const ADDRESS_LIKE = /^(addr1|addr_test1)[0-9a-z]+$|^\$[a-z0-9_.-]+$/i;

/** What New message's search is given (`SeedelfNameInput`'s `search`). */
export interface SeedelfSearchIn {
  /** The Seedelfs taking messages, as the worker's copy of the list holds them; none before its first answer. */
  names?: readonly string[];
  /** The user's conversations' names, which a row's tag is held to beside the list's and the contacts'. */
  others?: NamedOthers;
}

/**
 * A seedelf's name, looked up once it's whole, with Contacts to pick from and to save it to; reports what it
 * found. An ordinary address pasted here is said to be one, with the ways to pay it (chunk 23's review, P-1):
 * the rule for a Seedelf's name was all it said before, and the feature the user wanted was a screen away.
 * Both ways, each saying what it shows, as buttons: Make public alone was offered, and a tester who'd have paid
 * through it would never have learned the public account has an ordinary Send (blind test §9.7, T04b). What a
 * Seedelf's name is sits behind the label's ⓘ: two testers stopped at the word (T04b, T06).
 *
 * With `search` (New message, the owner's 2026-12-09 call), what's typed short of a whole name is a search of the
 * Seedelfs taking messages, never a wrong name: each found one a row that puts its whole name here (SeedelfSearch).
 * A whole name pasted is looked up as ever, and nothing is said of the list for it: the copy searched is as its last
 * read left it, maybe hours ago, while the first message's press reads the whole list. From 1.11.3's gate: what finds
 * no row and reads as a name pasted short of whole (a full stop with it, quotes, a character over or under, its short
 * form) gets the name's rule, as Send says it, never "a whole name pasted is still looked up" with nothing looked up
 * (messages#1, words#1); nothing is said of a list the worker hasn't answered with yet (messages#6); and a whole name
 * found whose tag reads like another Seedelf's says so under it, as its row did before the rows went.
 */
export function SeedelfNameInput({
  id,
  value,
  onChange,
  onFound,
  onPayAddress,
  publicBlocked,
  idleNote,
  addressNote,
  onContacts,
  search,
}: {
  id: string;
  value: string;
  onChange: (to: string) => void;
  onFound: (found: Found) => void;
  onPayAddress?: (route: AddressRoute, to: string) => void;
  /** Why the public account's Send can't pay now, said before its note, its button off. */
  publicBlocked?: string;
  /** What the empty field says, where it isn't a payment's: Messages' (chunk 54f). */
  idleNote?: string;
  /** What follows "That's an ordinary address", where an address can't be the way on at all: Messages'. */
  addressNote?: string;
  /** The contacts once one is saved here, for a page that names things by them too: Messages' (screens#9). */
  onContacts?: (contacts: Contact[]) => void;
  /** The Seedelfs taking messages, to search as the user types: Messages'. */
  search?: SeedelfSearchIn;
}) {
  const t = useT();
  const hint = useHint();
  const routeId = useId();
  const [found, setFound] = useState<Found>({ state: "idle" });
  const [contacts, reloadContacts] = useContacts();
  const [contactModal, setContactModal] = useState<"pick" | "save">();
  const report = useRef(onFound);
  report.current = onFound;
  const box = useRef<HTMLTextAreaElement>(null);

  const name = seedelfName(value);
  const saved = name ? contacts?.find((c) => c.kind === "seedelf" && c.value === name) : undefined;
  const hasContacts = !!contacts?.some((c) => c.kind === "seedelf");
  // Short of a whole name, and no address: a search, where there is one.
  const query = search && !name && !ADDRESS_LIKE.test(value.trim()) ? value.trim() : "";
  // What it finds, once the worker has answered with the list.
  const results = query && search?.names ? searchSeedelfs(query, search.names, contacts, SEARCH_SHOWN, search.others) : undefined;
  // A name pasted short of whole, which no row answers: the rule, never a search that found none.
  const notWhole = query !== "" && !results?.hits.length && readsAsName(query);
  const nameProblem = value.trim() !== "" && !name && (!query || notWhole) ? SEEDELF_NAME_RULE() : undefined;
  // The whole name found reads, by its tag, like another Seedelf's: its row's line, said again once the rows are gone.
  const sharedTag =
    !!search?.names &&
    !!name &&
    found.state === "found" &&
    found.seedelf.name === name &&
    !found.seedelf.own &&
    nameLooksShared(name, search.names, contacts, search.others);
  const hintText = search ? t("messages.searchHint") : t("transfer.nameHint");

  // Look the seedelf up once a whole name is pasted.
  useEffect(() => {
    if (!name) {
      setFound({ state: "idle" });
      return;
    }
    let current = true;
    setFound({ state: "looking" });
    call("seedelf-lookup", { to: name }).then(
      (s) => current && setFound({ state: "found", seedelf: s }),
      (e: Error) => current && setFound({ state: "error", message: e.message }),
    );
    return () => {
      current = false;
    };
  }, [name]);
  useEffect(() => report.current(found), [found]);

  return (
    <div className="field">
      <div className="field-row">
        <span className="hinted">
          <label htmlFor={id}>{t("utxos.seedelfName")}</label>
          <HintButton
            text={hintText}
            open={hint.open}
            onToggle={hint.toggle}
            controls={hint.id}
            testId={`${id}-name-hint-hint`}
          />
        </span>
        {hasContacts && (
          <button type="button" className="link" onClick={() => setContactModal("pick")}>
            {t("destination.contacts")}
          </button>
        )}
      </div>
      {/* A seedelf's name is 68 characters: the hardest field in the wallet to
          clear by hand (the owner, 2026-10-02). */}
      <Clearable id={id} value={value} onClear={() => onChange("")} what={t("destination.what.recipient")}>
        <textarea
          ref={box}
          id={id}
          className="seedelf-name"
          rows={2}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={search ? t("messages.searchPlaceholder") : "5eed0e1f…"}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          aria-invalid={nameProblem || found.state === "error" ? true : undefined}
          aria-describedby={`${id}-note`}
        />
      </Clearable>
      {hint.open && <HintText text={hintText} id={hint.id} testId={`${id}-name-hint`} />}
      <div id={`${id}-note`} data-testid={`${id}-note`}>
        {nameProblem && ADDRESS_LIKE.test(value.trim()) ? (
          <p className="field-note">
            {joinSentences([
              t("transfer.anAddress"),
              addressNote ?? t(onPayAddress ? "transfer.anAddressRoutes" : "transfer.anAddressSeveral"),
            ])}
          </p>
        ) : nameProblem ? (
          <p className="field-note">{nameProblem}</p>
        ) : query ? null : found.state === "looking" ? (
          <p className="note">{t("transfer.lookingUp")}</p>
        ) : found.state === "error" ? (
          <p className="field-note" role="alert">
            {found.message}
          </p>
        ) : found.state === "found" ? (
          <p className="note">
            {t("destination.found")}{" "}
            {/* Each "·" starts what it leads to, never ends a line (the visual review of pass two). */}
            {found.seedelf.label && <><strong>{found.seedelf.label}</strong>{" ·\u00a0"}</>}
            {/* Cut to its prefix, its last sixteen and its output index, which tells it from a Seedelf minted from
                another output of the same transaction (chunk 51, gap-g10#2; the 1.10.0 gate). Whole, on one line. */}
            <code className="note-part">{shortCounterparty(found.seedelf.name)}</code>
            {saved ? (
              <>{" ·\u00a0"}{t("destination.yourContact", { name: saved.name })}</>
            ) : (
              !found.seedelf.own &&
              contacts && (
                <>
                  {" "}
                  <span className="note-part">
                    {"·\u00a0"}
                    <button type="button" className="link" onClick={() => setContactModal("save")}>
                      {t("destination.saveToContacts")}
                    </button>
                  </span>
                </>
              )
            )}
          </p>
        ) : (
          <p className="note">{idleNote ?? t("transfer.pasteName")}</p>
        )}
        {sharedTag && (
          <p className="field-note" data-testid={`${id}-shared`}>
            {t("messages.warn.searchShared")}
          </p>
        )}
      </div>
      {results && !nameProblem && (
        <SeedelfSearch
          hits={results.hits}
          more={results.more}
          contacts={contacts}
          onPick={(picked) => {
            onChange(picked);
            // The row pressed goes with the search: focus back to the field, as Clearable's clear puts it.
            box.current?.focus();
          }}
        />
      )}
      {nameProblem && ADDRESS_LIKE.test(value.trim()) && onPayAddress && (
        // Two ways, each a button saying what it shows, the more private first (the owner's rule: choices, not
        // links). The address, and the amount typed, go over to the form chosen.
        <div className="stack" role="group" aria-label={t("transfer.routes")} data-testid={`${id}-routes`}>
          <div className="stack-tight">
            <button
              type="button"
              className="secondary"
              aria-describedby={`${routeId}-private`}
              onClick={() => onPayAddress("private", value.trim())}
            >
              {t("transfer.route.private")}
            </button>
            <p className="note" id={`${routeId}-private`}>
              {t("transfer.privacy.routePrivate")}
            </p>
          </div>
          <div className="stack-tight">
            <button
              type="button"
              className="secondary"
              aria-describedby={`${routeId}-public`}
              disabled={publicBlocked !== undefined}
              onClick={() => onPayAddress("public", value.trim())}
            >
              {t("transfer.route.public")}
            </button>
            <p className="note" id={`${routeId}-public`} data-testid={`${id}-route-public-note`}>
              {/* Why it can't pay now, first: the button is off, though it says what it would show. Home's reasons
                  end with no full stop, as a line under the actions does: this one ends as a sentence. */}
              {joinSentences([
                publicBlocked && t("common.sentence", { text: withoutStop(publicBlocked) }),
                t("transfer.privacy.routePublic"),
              ])}
            </p>
          </div>
        </div>
      )}
      {contactModal === "pick" && (
        <ContactPicker
          contacts={contacts ?? []}
          kind="seedelf"
          onClose={() => setContactModal(undefined)}
          onPick={(picked) => {
            onChange(picked);
            setContactModal(undefined);
          }}
        />
      )}
      {contactModal === "save" && name && (
        <ContactEditor
          value={name}
          onClose={() => setContactModal(undefined)}
          onSaved={(next) => {
            reloadContacts(next);
            onContacts?.(next);
            setContactModal(undefined);
          }}
        />
      )}
    </div>
  );
}
