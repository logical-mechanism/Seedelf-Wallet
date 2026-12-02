// The transaction view: the transaction itself, under every review, under
// the connector's sign window, and in the Lovejoin page's list of a chain
// being sent. Eternl is the model — a detail view with a way to read the CBOR.
//
// It is a modal of its own, for that one transaction, closed with Escape, a
// click around it or its Close button. Nothing of the transaction lives here:
// the worker holds the bytes and this asks for them by hash (tx-view.ts), so
// opening or closing it can't strand a signed transaction, and Send still
// sends exactly what was reviewed.
//
// What it leads with is where the value goes: what the transaction spends and
// what it pays, with the room; the fee, the validity, the certificates, the
// redeemers, the scripts and the metadata follow. The second tab is the raw
// CBOR, with a copy button, so the bytes can be taken to any other decoder.
//
// Nothing here links out. A click-through to an explorer would tell that
// explorer, from the user's own address, exactly which transaction they are
// reading — a third party that is otherwise not in this wallet's trust set at
// all. Copying the hash costs nothing and goes nowhere.

import { useEffect, useState, type ReactNode } from "react";
import { type I18nKey, joinList, t, useT } from "../../i18n";

import type { NetworkName } from "../../networks";
import type { TxAsset, TxDetail as Detail, TxMetadatum, TxOutpoint, TxOutput, TxView, TxVote, TxYours } from "../../shared/rpc";
import { nameOf, useAccounts } from "../accounts";
import { call } from "../background";
import { Callout } from "./Callout";
import { CopyButton } from "./CopyButton";
import { HintButton, HintText, useHint } from "./Hint";
import { PlutusTree } from "./PlutusTree";
import { ChevronLeftIcon, ChevronRightIcon, ExpandIcon, SpinnerIcon } from "./Icons";
import { Modal } from "./Modal";
import { Row, ReviewRows } from "./ReviewRows";
import { Tabs } from "./Tabs";
import { adaText, formatAda, formatQuantity, proposalWords, shortHex } from "../format";
import { useNetwork } from "../network";
import { tokenDecimals, tokenText } from "../tokens";

/**
 * The control that opens the view, for a transaction the wallet is holding:
 * every review's, a site's waiting for a signature, and each of a chain's
 * through Lovejoin being sent. `label` names it where "Transaction details"
 * doesn't read right. `site`: the site built it and sends it, and the wallet
 * only adds its signature (the connector's sign window). `lookedUp`: the
 * wallet built it, and looked up the inputs it doesn't hold to read it (a
 * session's cancel, its swap against a DEX's pools); `site` implies it.
 * `parts`: a payment too large for one transaction, as its review's summary
 * lists them, `txHash` the first's; the view steps through every one (1.7.0).
 * `onOpen`: the page opens the view itself (TxDetailModal), where a list that
 * can go while it's open would take a view of its own with it (the Lovejoin
 * page's chains, 1.3.0's release review, C28).
 */
export function TxDetailButton({
  txHash,
  parts,
  label,
  testId = "tx-detail",
  site = false,
  lookedUp = false,
  onOpen,
}: {
  txHash: string;
  parts?: ReadonlyArray<{ txHash: string }>;
  label?: string;
  testId?: string;
  site?: boolean;
  lookedUp?: boolean;
  onOpen?: () => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="tx-detail__open">
        <button type="button" className="chip" onClick={() => (onOpen ? onOpen() : setOpen(true))} data-testid={`${testId}-open`}>
          <ExpandIcon size={13} />
          {label ?? tr("tx.detailsButton")}
        </button>
      </div>
      {/* By the transaction: a review built again in place under the open view is a new one (each build signs with a
          new one-time key), and its view starts afresh, on its first (1.7.0's release review, pr335#0). */}
      {open && (
        <TxDetailModal
          key={txHash}
          txHash={txHash}
          parts={parts?.map((p) => p.txHash)}
          testId={testId}
          site={site}
          lookedUp={lookedUp}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * What the button says where a chain's first transaction is the one shown. It
 * can't be "Transaction details" when the review counts twelve of them: the
 * review shows the one the money goes in through, and names it (the owner,
 * 2026-10-01). A chain of one — a seed, a deposit with no mixes — is just its
 * transaction, so it keeps the plain label.
 */
export function entryLabel({ txs, again }: { txs: number; again?: boolean }): string | undefined {
  if (txs <= 1) return undefined;
  // Mixing its own boxes again puts nothing in: it begins at the first mix.
  return t(again ? "tx.entry.firstMix" : "tx.entry.deposit");
}

type Tab = "transaction" | "cbor";

/**
 * The view itself, for transaction `txHash`: what TxDetailButton opens, or a
 * page that keeps which one is open (TxDetailButton `onOpen`). It asks the
 * worker for the bytes as it opens, and shows them until it's closed. With
 * `parts` (more than one), a stepper above them goes from one transaction of
 * the payment to the next, asking for each as it's shown: a review in parts
 * opened only the first's (1.6.0's release review, 321-parts-worker#5).
 */
export function TxDetailModal({
  txHash,
  parts,
  testId,
  site = false,
  lookedUp = false,
  onClose,
}: {
  txHash: string;
  parts?: readonly string[];
  testId: string;
  site?: boolean;
  lookedUp?: boolean;
  onClose: () => void;
}) {
  const tr = useT();
  const network = useNetwork();
  // The worker's answer, with the hash it was asked for, and shown only under that one: another transaction of the
  // payment shows nothing of the last one's while it's asked for, not even for the render before (1.7.0's release
  // review, pr335#3).
  const [read, setRead] = useState<{ of: string; view?: TxView; error?: string }>();
  const [tab, setTab] = useState<Tab>("transaction");
  const many = parts && parts.length > 1 ? parts : undefined;
  const [shown, setShown] = useState(0);
  // Never past the last: a view left open while its review was built again in fewer parts (pr335#0).
  const at = many ? Math.min(shown, many.length - 1) : 0;
  const hash = many?.[at] ?? txHash;
  const view = read?.of === hash ? read.view : undefined;
  const error = read?.of === hash ? read.error : undefined;

  useEffect(() => {
    let gone = false;
    call("tx-detail", { txHash: hash }).then(
      (answer) => !gone && setRead({ of: hash, view: answer }),
      (e: Error) => !gone && setRead({ of: hash, error: e.message }),
    );
    return () => {
      gone = true;
    };
  }, [hash]);

  return (
    <Modal title={tr("tx.title")} titleId={`${testId}-title`} onClose={onClose}>
      <div className="stack" data-testid={testId}>
        {many && (
          <div className="stepper" data-testid={`${testId}-parts`}>
            <button
              type="button"
              className="icon-button"
              aria-label={tr("tx.partPrevious")}
              disabled={at === 0}
              onClick={() => setShown(at - 1)}
              data-testid={`${testId}-part-previous`}
            >
              <ChevronLeftIcon size={16} />
            </button>
            <output className="stepper__value" data-testid={`${testId}-part`}>
              {tr("tx.partOf", { n: at + 1, total: many.length })}
            </output>
            <button
              type="button"
              className="icon-button"
              aria-label={tr("tx.partNext")}
              disabled={at === many.length - 1}
              onClick={() => setShown(at + 1)}
              data-testid={`${testId}-part-next`}
            >
              <ChevronRightIcon size={16} />
            </button>
          </div>
        )}
        {/* The id of the bytes shown, worked out from them, once they're here:
            the hash the view was asked for until then. They are the same for
            anything the wallet holds, and this way the id can't be one thing
            while the bytes under it are another. */}
        <div className="tx-detail__hash">
          <code
            className="tx-detail__hash-value"
            data-testid={`${testId}-hash`}
            data-value={view?.detail.txHash ?? hash}
            title={view?.detail.txHash ?? hash}
          >
            {shortHex(view?.detail.txHash ?? hash, 16, 8)}
          </code>
          <CopyButton value={view?.detail.txHash ?? hash} label={tr("tx.copyId")} />
        </div>
        {error && (
          <p className="error" role="alert" data-testid={`${testId}-error`}>
            {error}
          </p>
        )}
        {!view && !error && (
          <p className="note" data-testid={`${testId}-loading`}>
            <SpinnerIcon size={14} /> {tr("destination.reading")}
          </p>
        )}
        {view && (
          <>
            <Tabs<Tab>
              label={tr("tx.tabsLabel")}
              prefix={`${testId}-`}
              value={tab}
              onChange={setTab}
              tabs={[
                { value: "transaction", label: tr("tx.tab.transaction") },
                { value: "cbor", label: tr("tx.tab.cbor") },
              ]}
            />
            <div id={`${testId}-panel-${tab}`} role="tabpanel" aria-labelledby={`${testId}-tab-${tab}`} className="stack">
              {tab === "transaction" ? (
                <TxDetailBody
                  detail={view.detail}
                  network={network}
                  testId={testId}
                  site={site}
                  lookedUp={lookedUp}
                  chain={view.chain === true}
                />
              ) : (
                <Raw cbor={view.cbor} testId={testId} />
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** What the raw bytes are, behind the icon beside them. */
const rawHint = () => t("tx.rawHint");

/** The bytes themselves, to take to any other decoder. */
function Raw({ cbor, testId }: { cbor: string; testId: string }) {
  const tr = useT();
  const { open, toggle, id } = useHint();
  return (
    <>
      <div className="field-row">
        <span className="note">{tr("tx.cborBytes", { bytes: cbor.length / 2 })}</span>
        <span className="tx-detail__head">
          <HintButton
            text={rawHint()}
            open={open}
            onToggle={toggle}
            controls={id}
            testId={`${testId}-cbor-hint`}
          />
          <CopyButton value={cbor} label={tr("tx.copyCbor")} />
        </span>
      </div>
      {open && <HintText text={rawHint()} id={id} testId={`${testId}-cbor-note`} />}
      <pre className="dapp-message" data-testid={`${testId}-cbor`} data-value={cbor}>
        {cbor}
      </pre>
    </>
  );
}

/**
 * One section with a heading, and what it holds. `hint` is the paragraph that
 * explains it: it sits behind an icon in the heading rather than under the rows,
 * where a few of them together crowded out what the section was for (the owner,
 * 2026-10-01). Hovering the icon shows it; clicking puts it on the page.
 */
function Section({ title, id, hint, children }: { title: string; id: string; hint?: string; children: ReactNode }) {
  const { open, toggle, id: hintId } = useHint();
  return (
    <section className="section" aria-labelledby={id}>
      <div className="tx-detail__head">
        <h2 id={id} className="tx-detail__heading">
          {title}
        </h2>
        {hint && <HintButton text={hint} open={open} onToggle={toggle} controls={hintId} testId={`${id}-hint`} />}
      </div>
      {hint && open && <HintText text={hint} id={hintId} testId={`${id}-hint-text`} />}
      {children}
    </section>
  );
}

/**
 * The outpoints of a list, as the transaction names them. Keyed by position:
 * nothing stops a transaction naming the same UTxO twice, and two rows sharing
 * a key would render as one.
 */
function Outpoints({ list, testId }: { list: TxOutpoint[]; testId: string }) {
  const tr = useT();
  return (
    <ul className="list" data-testid={testId}>
      {list.map((o, i) => (
        <li key={i} className="list__row">
          <code className="tx-detail__ref" data-value={`${o.txHash}#${o.index}`} title={`${o.txHash}#${o.index}`}>
            {shortHex(o.txHash, 12, 6)}#{o.index}
          </code>
          <CopyButton value={`${o.txHash}#${o.index}`} label={tr("tx.copyUtxo")} />
        </li>
      ))}
    </ul>
  );
}

/** The transaction, field by field: exported for its tests. */
export function TxDetailBody({
  detail: d,
  network,
  testId,
  site = false,
  lookedUp = false,
  chain = false,
}: {
  detail: Detail;
  network: NetworkName;
  testId: string;
  /** A site's transaction, in the connector's sign window: the wallet neither prepared it nor sends it. */
  site?: boolean;
  /**
   * The wallet's own, for which it looked up the inputs it doesn't hold (a session's cancel spends orders, a swap
   * against a DEX's pools a pool): the inputs hint says so, as a site's does, and nothing else changes (1.9.0's
   * release review, cross#1).
   */
  lookedUp?: boolean;
  /**
   * One of a chain through Lovejoin being sent, or stopped partway (the worker
   * found it there, TxView `chain`): its Send was pressed, or a mix's own run
   * sent it, and the wallet sends each in turn with no confirm of its own.
   */
  chain?: boolean;
}) {
  const tr = useT();
  const amount = (t: TxAsset) => {
    const q = BigInt(t.quantity);
    return formatQuantity((q < 0n ? -q : q).toString(), tokenDecimals(network, t));
  };
  const name = (t: TxAsset) => tokenText(network, t).label;
  return (
    <>
      {!d.valid && (
        <Callout tone="warn" testId={`${testId}-invalid`}>
          {tr("tx.warn.invalid")}
        </Callout>
      )}
      {d.metadataHashMatches === false && (
        <Callout tone="warn" testId={`${testId}-metadata-hash`}>
          {tr("tx.warn.metadataHash")}
        </Callout>
      )}
      {d.unknown.length > 0 && (
        <Callout tone="warn" testId={`${testId}-unknown`}>
          {tr("tx.warn.unknownFields", { count: d.unknown.length })}
        </Callout>
      )}

      <Section
        title={tr("tx.spends", { count: d.inputs.length })}
        id={`${testId}-inputs`}
        hint={tr(site || lookedUp ? "tx.privacy.inputsHintSite" : "tx.privacy.inputsHint")}
      >
        <Outpoints list={d.inputs} testId={`${testId}-input-list`} />
      </Section>

      <Section title={tr("tx.paysOutputs", { count: d.outputs.length })} id={`${testId}-outputs`}>
        <ul className="list" data-testid={`${testId}-output-list`}>
          {d.outputs.map((o, i) => (
            <Output key={i} output={o} amount={amount} name={name} />
          ))}
        </ul>
      </Section>

      {d.referenceInputs.length > 0 && (
        <Section
          title={tr("tx.reads", { count: d.referenceInputs.length })}
          id={`${testId}-reference`}
          hint={tr("tx.referenceHint")}
        >
          <Outpoints list={d.referenceInputs} testId={`${testId}-reference-list`} />
        </Section>
      )}

      {(d.collateral.length > 0 || d.collateralReturn || d.totalCollateral) && (
        <Section
          title={d.collateral.length ? tr("tx.collateralCount", { count: d.collateral.length }) : tr("utxos.tag.collateral")}
          id={`${testId}-collateral`}
          // Whose collateral, and what "Comes back" means: T04b asked whose money it was (blind test §9.5). Its return the
          // user's, in one the wallet prepared, it's theirs: a private spend under the account's collateral (Settings,
          // chunk 58) said giveme.my lent it (1.11.0's release review). A site's keeps the general words.
          hint={tr(d.collateralReturn?.yours && !site ? "review.privacy.ownCollateralHint" : "tx.privacy.collateralHint")}
        >
          {d.collateral.length > 0 && <Outpoints list={d.collateral} testId={`${testId}-collateral-list`} />}
          <ReviewRows testId={`${testId}-collateral-rows`}>
            {d.totalCollateral && <Row label={tr("tx.mostTaken")} value={adaText(d.totalCollateral)} />}
            {d.collateralReturn && (
              <Row label={tr("tx.comesBack")} value={adaText(d.collateralReturn.lovelace)} />
            )}
          </ReviewRows>
          {d.collateralReturn?.yours && <YoursTag yours={d.collateralReturn.yours} testId={`${testId}-collateral-yours`} />}
        </Section>
      )}

      {d.mint.length > 0 && (
        <Section title={tr("tx.mints")} id={`${testId}-mint`}>
          <ul className="list" data-testid={`${testId}-mint-list`}>
            {d.mint.map((t, i) => (
              <li key={i} className="list__row">
                <span className="tx-detail__name">
                  {name(t)}
                  <span className="tx-detail__line">
                    <code className="tx-detail__ref" data-value={t.policyId} title={t.policyId}>
                      {shortHex(t.policyId, 10, 6)}
                    </code>
                    <CopyButton value={t.policyId} label={tr("tx.copyPolicyId")} />
                  </span>
                </span>
                <span className="dapp-amount">
                  {BigInt(t.quantity) < 0n ? "−" : "+"}
                  {amount(t)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title={tr("tx.title")} id={`${testId}-body`}>
        <ReviewRows testId={`${testId}-rows`}>
          <Row label={tr("review.fee")} value={adaText(d.fee)} strong />
          {d.validFrom !== null && <Row label={tr("tx.validFrom")} value={d.validFrom} />}
          {d.validUntil !== null && <Row label={tr("tx.validUntil")} value={d.validUntil} />}
          {d.networkId !== null && <Row label={tr("network.label")} value={d.networkId === 1 ? "Mainnet" : tr("tx.testNetwork")} />}
          <Row label={tr("tx.size")} value={tr("tx.sizeValue", { size: d.size, body: d.bodySize })} />
          {/* What matters is whether anything has signed it, not what else the
              witness set carries: a transaction with its redeemers and no
              signature is unsigned. Signed, a review's still hasn't gone, and
              says so: "2 signatures so far" before Send read as sent (chunk
              23's second review, PY-7). Counted, not "Signed": on a review,
              before its button or a password, "Signed 3 signatures" read as
              consent already given (blind test §4 entry 16; T12, T14, T14r,
              E04). The wallet signs as it prepares a review, so it can show
              the exact transaction. A site's arrives as the site prepared it,
              and the site sends it: the wallet promises only what it does,
              adding the user's signature on Sign (the pass-two cross-area
              review). A chain's being sent was signed whole as it was
              prepared, and no confirm waits: the line says only when its
              signatures were made, and the chain's list beside it says where
              each one is (1.3.0's release review, C17). */}
          <Row
            label={tr("tx.signed")}
            value={
              d.signatures.length
                ? tr(site ? "tx.siteSignatures" : chain ? "tx.chainSignatures" : "tx.signaturesSoFar", {
                    count: d.signatures.length,
                  })
                : tr("tx.notYet")
            }
          />
          {d.bootstrapWitnesses > 0 && (
            <Row label={tr("tx.byronWitnesses")} value={tr("tx.witnessCount", { count: d.bootstrapWitnesses })} />
          )}
          {d.scriptDataHash && (
            <Row label={tr("tx.scriptDataHash")} value={shortHex(d.scriptDataHash, 10, 6)} title={d.scriptDataHash} />
          )}
          {d.auxiliaryDataHash && (
            <Row label={tr("tx.metadataHash")} value={shortHex(d.auxiliaryDataHash, 10, 6)} title={d.auxiliaryDataHash} />
          )}
          {d.donation && <Row label={tr("tx.toTreasury")} value={adaText(d.donation)} />}
          {d.treasuryValue && <Row label={tr("tx.treasuryValue")} value={adaText(d.treasuryValue)} />}
        </ReviewRows>
      </Section>

      {d.certificates.length > 0 && (
        <Section title={tr("tx.certificates", { count: d.certificates.length })} id={`${testId}-certs`}>
          <ul className="list" data-testid={`${testId}-cert-list`}>
            {d.certificates.map((c, i) => (
              <li key={i} className="list__row tx-detail__wrap">
                <span className="tx-detail__name">{certificateWords(c.kind)}</span>
                <span className="dapp-amount">
                  {c.deposit && tr("tx.depositAmount", { amount: formatAda(c.deposit) })}
                  {c.refund && tr("tx.backAmount", { amount: formatAda(c.refund) })}
                </span>
                {(c.pool || c.drep) && (
                  <span className="dapp-address">{[c.pool, c.drep].filter(Boolean).join(" · ")}</span>
                )}
                <div className="tx-detail__tree">
                  <Fields of={c} skip={["kind", "pool", "drep", "deposit", "refund"]} labels={CERT_FIELDS} />
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.withdrawals.length > 0 && (
        <Section title={tr("tx.withdrawsRewards")} id={`${testId}-withdrawals`}>
          <ul className="list" data-testid={`${testId}-withdrawal-list`}>
            {d.withdrawals.map((w, i) => (
              <li key={i} className="list__row dapp-paid">
                <span className="tx-detail__line tx-detail__line--wide">
                  <span className="dapp-address" data-value={w.address}>
                    {w.address}
                  </span>
                  <CopyButton value={w.address} label={tr("tx.copyRewardAddress")} />
                </span>
                {/* Whose reward address it is, where it's the user's, by its stake key (tx-view.ts, chunk 39). */}
                {w.yours && <YoursTag yours={w.yours} testId="tx-withdrawal-yours" />}
                <span className="dapp-amount">{adaText(w.lovelace)}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(d.votes.length > 0 || d.proposals.length > 0) && (
        <Section title={tr("tx.governance")} id={`${testId}-governance`}>
          <ul className="list" data-testid={`${testId}-governance-list`}>
            {d.votes.map((v, i) => (
              <li key={`v${i}`} className="list__row tx-detail__stack">
                <span className="tx-detail__name">
                  {tr(VOTES[v.vote], { voter: tr(v.voter === "drep" ? "tx.voter.drep" : v.voter === "pool" ? "tx.voter.pool" : "tx.voter.committee") })}
                </span>
                <span className="tx-detail__line">
                  <code
                    className="tx-detail__ref"
                    data-value={`${v.action.txHash}#${v.action.index}`}
                    title={`${v.action.txHash}#${v.action.index}`}
                  >
                    {shortHex(v.action.txHash, 12, 6)}#{v.action.index}
                  </code>
                  <CopyButton value={`${v.action.txHash}#${v.action.index}`} label={tr("tx.copyActionId")} />
                </span>
              </li>
            ))}
            {d.proposals.map((p, i) => (
              <li key={`p${i}`} className="list__row tx-detail__wrap">
                <span className="tx-detail__name">{tr("tx.proposes", { what: proposalWords(p.action) })}</span>
                <span className="dapp-amount">{tr("tx.depositAmount", { amount: formatAda(p.deposit) })}</span>
                {/* Where the deposit goes back to when the action ends, which a site can make anyone's: the whole
                    address, and whose it is where it's the user's, as an output's (chunk 39). */}
                <span className="note tx-detail__line--wide">{tr("tx.proposalField.rewardAccount")}</span>
                <span className="tx-detail__line tx-detail__line--wide">
                  <span className="dapp-address" data-value={p.rewardAccount}>
                    {p.rewardAccount}
                  </span>
                  <CopyButton value={p.rewardAccount} label={tr("tx.copyRewardAddress")} />
                </span>
                {p.yours && <YoursTag yours={p.yours} testId="tx-proposal-yours" />}
                <div className="tx-detail__tree">
                  <Fields
                    of={{ ...p, parameters: p.parameters.length ? p.parameters : null, withdrawals: p.withdrawals.length ? p.withdrawals : null }}
                    skip={["action", "deposit", "rewardAccount", "yours"]}
                    labels={PROPOSAL_FIELDS}
                  />
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(d.redeemers.length > 0 || d.scripts.length > 0 || d.datums.length > 0 || d.requiredSigners.length > 0) && (
        <Section
          title={tr("tx.contracts")}
          id={`${testId}-contracts`}
          hint={tr("tx.contractsHint")}
        >
          {d.redeemers.length > 0 && (
            <ul className="list" data-testid={`${testId}-redeemer-list`}>
              {d.redeemers.map((r, i) => (
                <li key={i} className="list__row tx-detail__stack">
                  <span className="tx-detail__name">
                    {tr("tx.runsScript", { what: redeemerWords(r.tag), number: r.index })}
                  </span>
                  {/* Its own line, under the script it belongs to: a budget runs
                      to ten digits and more, and beside the words it squeezed
                      them to a column (the owner, 2026-10-01). */}
                  <span className="tx-detail__budget">
                    {/* Grouped through bigint: a budget can be bigger than a JavaScript number holds. */}
                    {tr("tx.budget", { mem: formatQuantity(r.mem, 0), steps: formatQuantity(r.steps, 0) })}
                  </span>
                  {r.argument ? (
                    <PlutusTree
                      label={tr("tx.itsArgument")}
                      copyLabels={{ cbor: tr("tx.copyArgumentCbor"), json: tr("tx.copyArgumentJson") }}
                      hex={r.data}
                      value={r.argument}
                      testId={`${testId}-redeemer-${i}`}
                    />
                  ) : (
                    <span className="tx-detail__line">
                      <code className="tx-detail__ref" data-value={r.data} title={r.data}>
                        {shortHex(r.data, 24, 12)}
                      </code>
                      <CopyButton value={r.data} label={tr("tx.copyRedeemer")} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {d.scripts.length > 0 && (
            <ul className="list" data-testid={`${testId}-script-list`}>
              {d.scripts.map((s, i) => (
                <li key={`${s.hash}${i}`} className="list__row tx-detail__stack">
                  <span className="tx-detail__name">
                    {tr("tx.scriptLine", { kind: scriptWords(s.kind), size: s.size, where: scriptWhere(s.source) })}
                  </span>
                  <span className="tx-detail__line">
                    <code className="tx-detail__ref" data-value={s.hash} title={s.hash}>
                      {shortHex(s.hash, 12, 8)}
                    </code>
                    <CopyButton value={s.hash} label={tr("tx.copyScriptHash")} />
                  </span>
                </li>
              ))}
            </ul>
          )}
          {d.datums.length > 0 && (
            <ul className="list" data-testid={`${testId}-datum-list`}>
              {d.datums.map((datum, i) => (
                <li key={i} className="list__row tx-detail__stack">
                  {/* Nothing here says whose datum it is: one in the witness set
                      belongs to whichever output names its hash, which could be
                      any contract at all. */}
                  <span className="tx-detail__name">{tr("tx.aDatum")}</span>
                  <span className="tx-detail__line">
                    <code className="tx-detail__ref" data-value={datum.hash} title={tr("tx.itsHash", { hash: datum.hash })}>
                      {shortHex(datum.hash, 12, 8)}
                    </code>
                    <CopyButton value={datum.hash} label={tr("tx.copyDatumHash")} />
                  </span>
                  <PlutusTree
                    label={tr("tx.theDatum")}
                    copyLabels={{ cbor: tr("tx.copyDatumCbor"), json: tr("tx.copyDatumJson") }}
                    hex={datum.hex}
                    value={datum.data}
                    testId={`${testId}-datum-${i}`}
                  />
                </li>
              ))}
            </ul>
          )}
          {d.requiredSigners.length > 0 && (
            <ReviewRows testId={`${testId}-signers`}>
              {d.requiredSigners.map((hash, i) => (
                <Row
                  key={i}
                  label={tr(d.yourSigners?.includes(hash) ? "tx.mustBeSignedByYou" : "tx.mustBeSignedBy")}
                  value={shortHex(hash, 10, 6)}
                  title={hash}
                />
              ))}
            </ReviewRows>
          )}
        </Section>
      )}

      {d.note && (
        <Section
          title={tr("tx.itsNote")}
          id={`${testId}-note`}
          hint={tr("tx.privacy.noteHint")}
        >
          <pre className="dapp-message" data-testid={`${testId}-note-text`}>
            {d.note.join("\n")}
          </pre>
        </Section>
      )}

      {d.metadata.length > 0 && (
        <Section
          title={tr("tx.metadata")}
          id={`${testId}-metadata`}
          hint={tr("tx.privacy.metadataHint")}
        >
          <ul className="list" data-testid={`${testId}-metadata-list`}>
            {d.metadata.map((m, i) => (
              <li key={i} className="list__row tx-detail__wrap">
                <span className="tx-detail__name">{tr("tx.metadataLabel", { label: m.label })}</span>
                <div className="tx-detail__tree">
                  <Metadatum value={m.value} />
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {d.unknown.length > 0 && (
        <Section title={tr("tx.notNamed")} id={`${testId}-unknown-fields`}>
          <ul className="list" data-testid={`${testId}-unknown-list`}>
            {d.unknown.map((u, i) => (
              <li key={i} className="list__row tx-detail__wrap">
                <span className="tx-detail__name">
                  {tr("tx.unknownField", {
                    where: tr(u.at === "body" ? "tx.where.body" : u.at === "witnesses" ? "tx.where.witnesses" : "tx.where.metadata"),
                    field: u.field,
                  })}
                </span>
                <CopyButton value={u.hex} label={tr("tx.copyField")} />
                <code className="dapp-address" data-value={u.hex}>
                  {u.hex}
                </code>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/**
 * One output: the whole address on its own line, then what goes there.
 *
 * The address is the one thing here read rather than carried — a payment is
 * checked by reading all of it — so it isn't shortened the way the ids are. The
 * button is for carrying it anyway (the owner, 2026-10-01).
 */
function Output({
  output: o,
  amount,
  name,
}: {
  output: TxOutput;
  amount: (t: TxAsset) => string;
  name: (t: TxAsset) => string;
}) {
  const tr = useT();
  return (
    <li className="list__row dapp-paid">
      <span className="tx-detail__line tx-detail__line--wide">
        <span className="dapp-address" data-value={o.address.bech32}>
          {o.address.bech32}
        </span>
        <CopyButton value={o.address.bech32} label={tr("tx.copyAddress")} />
      </span>
      {/* Whose it is, where it's the user's: testers told their own change by an address's last letters, as the
          words below describe an address by its shape alone (blind test §9.9, T18). The worker works it out on
          the device (tx-view.ts). */}
      {o.yours && <YoursTag yours={o.yours} testId="tx-output-yours" />}
      <span className="note">
        {`#${o.index} · ${addressWords(o.address.kind, o.address.payment)}`}
        {/* `form` isn't shown: the CDDL calls the list and the map forms "equally
            valid and interchangeable", cardano-cli writes a list for any output
            that needs neither an inline datum nor a script, and the two mean
            exactly the same to the ledger. Saying it on every row would read as
            a warning about nothing. The Raw CBOR tab has the bytes. */}
        {o.address.seedelf && ` · ${tr("tx.out.seedelfContract")}`}
        {/* Who could spend it: its key's holder, anyone (an identity public value, whose proof anyone can make), or no
            one ever (chunk 51, d1#3: an identity public value read as "nobody could"). */}
        {o.register &&
          ` · ${tr(o.register.payable ? "tx.out.underRegister" : o.register.anyone ? "tx.out.warn.anyoneCanSpend" : "tx.out.deadRegister")}`}
        {o.inlineDatum && !o.register && ` · ${tr("tx.out.withDatum")}`}
        {o.datumHash && ` · ${tr("tx.out.datumByHash")}`}
        {/* At the contract, a datum kept by hash is no register: no Seedelf Wallet reads one from anywhere but the
            inline datum, so none finds such a payment, as the sign window warns (chunk 51, r2sign#1). */}
        {o.address.seedelf && o.datumHash && ` · ${tr("tx.out.warn.seedelfByHash")}`}
        {o.scriptRef && ` · ${tr("tx.out.carriesScript", { kind: scriptWords(o.scriptRef.kind) })}`}
      </span>
      <span className="dapp-amount">
        {adaText(o.lovelace)}
        {o.assets.map((t, i) => (
          // The name can be anyone's choice, so the policy and the name in hex
          // stay within reach of it.
          <span key={i} className="note" title={`${t.policyId}.${t.assetName}`}>
            {amount(t)} {name(t)}
          </span>
        ))}
      </span>
      {/* Whatever contract it is for: the shape is all that can be shown of it. */}
      {o.datum && o.inlineDatum && (
        <PlutusTree
          label={tr("tx.itsDatum")}
          copyLabels={{ cbor: tr("tx.copyItsDatumCbor"), json: tr("tx.copyItsDatumJson") }}
          hex={o.inlineDatum}
          value={o.datum}
        />
      )}
    </li>
  );
}

/**
 * An output's owner, or a reward address's, where it's the user: the account by name when there's more than one, as
 * the windows do.
 */
function YoursTag({ yours, testId }: { yours: TxYours; testId: string }) {
  const tr = useT();
  const { accounts, several } = useAccounts();
  // Under the user's register beside a reference script: theirs, but no Seedelf Wallet spends it yet and the private
  // balance leaves it out, said in the warning's colour, as the UTxOs page marks such a row (chunk 51, l3sign#1).
  if (yours.kind === "unspendable") {
    return (
      <span className="tx-detail__line tx-detail__line--wide">
        <span className="utxo-tag utxo-tag--warn" data-testid={testId}>
          {tr("tx.yours.warn.unspendable")}
        </span>
      </span>
    );
  }
  let words: string;
  if (yours.kind === "account") {
    words = several ? tr("tx.yours.named", { account: nameOf(accounts, yours.account) }) : tr("tx.yours.account");
  } else if (yours.kind === "session") {
    words = tr("tx.yours.session", { number: yours.index + 1 });
  } else {
    words = tr(yours.kind === "seedelf" ? "tx.yours.seedelf" : "tx.yours.private");
  }
  return (
    <span className="tx-detail__line tx-detail__line--wide">
      <span className="utxo-tag" data-testid={testId}>
        {words}
      </span>
      {/* One of the account's payment keys under a stake part none of the accounts' (someone else's, a pointer, or
          none): the account's, but its stake works for whoever holds that part meanwhile, as Send's review and the
          sign window say (tx-view.ts; chunk 51, x1a#1). */}
      {yours.kind === "account" && yours.stakeElsewhere && (
        <span className="utxo-tag utxo-tag--warn" data-testid={`${testId}-stake-elsewhere`}>
          {tr("tx.yours.warn.stakeElsewhere")}
        </span>
      )}
    </span>
  );
}

/**
 * Every field of a certificate or a proposal beyond the ones the row says in
 * words, each under its own name. It walks the object rather than naming the
 * fields it knows, so a field the decoder gains is never silently left out —
 * which is the same rule the decoder follows for the bytes.
 */
function Fields({ of, skip, labels }: { of: object; skip: string[]; labels: Record<string, I18nKey> }) {
  const tr = useT();
  const rows = Object.entries(of).filter(([key, value]) => !skip.includes(key) && value !== null && value !== undefined);
  if (!rows.length) return null;
  return (
    <ul className="tx-detail__branch">
      {rows.map(([key, value]) => (
        <li key={key}>
          {/* The table holds keys, not words: a field the table doesn't name
              keeps its own name, as it did. */}
          <span className="tx-detail__key">{labels[key] ? tr(labels[key]) : key}</span>
          <span className="tx-detail__leaf">{fieldText(value)}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A vote as a whole sentence, one for each: in Spanish an abstention changes
 * the verb ("Se abstiene como…"), so the vote can't be a word put into one.
 */
const VOTES = {
  yes: "tx.vote.yes",
  no: "tx.vote.no",
  abstain: "tx.vote.abstain",
} as const satisfies Record<TxVote["vote"], I18nKey>;

/** One of those fields as text: an amount, a list, an anchor, a nested thing. */
function fieldText(value: unknown): string {
  if (Array.isArray(value)) return joinList(value.map(fieldText));
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    // An anchor, a credential, an action id: the shapes the decoder makes.
    if (typeof o.url === "string") return `${o.url} (${String(o.contentHash)})`;
    if (typeof o.hash === "string") {
      // A credential is a key's or a script's; any other kind is shown as it came, as an unknown certificate is.
      if (o.kind === "key") return t("tx.credential.key", { hash: o.hash });
      if (o.kind === "script") return t("tx.credential.script", { hash: o.hash });
      return `${String(o.kind)} ${o.hash}`;
    }
    if (typeof o.txHash === "string") return `${String(o.txHash)}#${String(o.index)}`;
    if (typeof o.field === "string") return t("tx.numberedField", { field: o.field, hex: String(o.hex) });
    if (typeof o.address === "string") return `${String(o.address)} ${adaText(String(o.lovelace))}`;
    return JSON.stringify(value);
  }
  return String(value);
}

/** The names the view gives a certificate's and a proposal's own fields. */
const CERT_FIELDS: Record<string, I18nKey> = {
  credential: "tx.certField.credential",
  cold: "tx.certField.cold",
  hot: "tx.certField.hot",
  vrfKeyHash: "tx.certField.vrfKeyHash",
  pledge: "tx.certField.pledge",
  cost: "tx.certField.cost",
  margin: "tx.certField.margin",
  rewardAccount: "tx.certField.rewardAccount",
  owners: "tx.certField.owners",
  relays: "tx.certField.relays",
  metadata: "tx.certField.metadata",
  anchor: "tx.certField.anchor",
  epoch: "tx.certField.epoch",
};

const PROPOSAL_FIELDS: Record<string, I18nKey> = {
  follows: "tx.proposalField.follows",
  parameters: "tx.proposalField.parameters",
  withdrawals: "tx.proposalField.withdrawals",
  script: "tx.proposalField.script",
  version: "tx.proposalField.version",
  anchor: "tx.proposalField.anchor",
};

/** A metadatum, as the tree it is. */
function Metadatum({ value }: { value: TxMetadatum }) {
  switch (value.type) {
    case "int":
      return <code className="tx-detail__leaf">{value.value}</code>;
    case "text":
      return <span className="tx-detail__leaf">{value.text}</span>;
    case "bytes":
      return (
        <code className="tx-detail__leaf" data-value={value.hex} title={value.hex}>
          {value.text ?? shortHex(value.hex, 16, 8)}
        </code>
      );
    case "list":
      return (
        <ul className="tx-detail__branch">
          {value.items.map((item, i) => (
            <li key={i}>
              <Metadatum value={item} />
            </li>
          ))}
        </ul>
      );
    case "map":
      return (
        <ul className="tx-detail__branch">
          {value.entries.map((entry, i) => (
            <li key={i}>
              <span className="tx-detail__key">
                <Metadatum value={entry.key} />
              </span>
              <Metadatum value={entry.value} />
            </li>
          ))}
        </ul>
      );
  }
}

/** A certificate's kind in words. An unknown one is shown as it came. */
export function certificateWords(kind: string): string {
  const words: Record<string, I18nKey> = {
    stakeRegistration: "tx.cert.stakeRegistration",
    stakeDeregistration: "tx.cert.stakeDeregistration",
    stakeDelegation: "tx.cert.stakeDelegation",
    poolRegistration: "tx.cert.poolRegistration",
    poolRetirement: "tx.cert.poolRetirement",
    registration: "tx.cert.registration",
    deregistration: "tx.cert.deregistration",
    voteDelegation: "tx.cert.voteDelegation",
    stakeVoteDelegation: "tx.cert.stakeVoteDelegation",
    stakeRegistrationDelegation: "tx.cert.stakeRegistrationDelegation",
    voteRegistrationDelegation: "tx.cert.voteRegistrationDelegation",
    stakeVoteRegistrationDelegation: "tx.cert.stakeVoteRegistrationDelegation",
    committeeHotAuth: "tx.cert.committeeHotAuth",
    committeeColdResign: "tx.cert.committeeColdResign",
    drepRegistration: "tx.cert.drepRegistration",
    drepDeregistration: "tx.cert.drepDeregistration",
    drepUpdate: "tx.cert.drepUpdate",
  };
  const key = words[kind];
  return key ? t(key) : kind;
}

/** What a redeemer's tag is for. */
export function redeemerWords(tag: string): string {
  const words: Record<string, I18nKey> = {
    spend: "tx.redeemer.spend",
    mint: "tx.redeemer.mint",
    cert: "tx.redeemer.cert",
    reward: "tx.redeemer.reward",
    vote: "tx.redeemer.vote",
    propose: "tx.redeemer.propose",
  };
  const key = words[tag];
  return key ? t(key) : t("tx.redeemer.unknown", { tag });
}

export function scriptWords(kind: string): string {
  return kind === "native" ? t("tx.script.native") : t("tx.script.plutus", { version: kind.replace("plutus", "") });
}

function scriptWhere(source: string): string {
  return t(source === "output" ? "tx.scriptWhere.output" : source === "metadata" ? "tx.scriptWhere.metadata" : "tx.scriptWhere.witness");
}

/** What an address is, from its own bytes. */
export function addressWords(kind: string, payment: string | null): string {
  if (kind === "unreadable") return t("tx.address.unreadable");
  if (kind === "byron") return t("tx.address.byron");
  if (kind === "reward") return t("tx.address.reward");
  const who = t(payment === "script" ? "tx.address.contract" : "tx.address.key");
  if (kind === "base") return t("tx.address.thatStakes", { who });
  if (kind === "pointer") return t("tx.address.withPointer", { who });
  return who;
}
