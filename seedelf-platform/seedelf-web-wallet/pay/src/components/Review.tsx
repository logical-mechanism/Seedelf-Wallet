// The payment as built, before the payer's wallet signs it: each Seedelf by
// its whole name and what it's paid, the fee, the total, and what the
// payment shows.

import { NETWORKS, type NetworkName } from "../../../extension/src/networks";
import { seedelfLabel } from "../../../extension/src/shared/seedelf-name";
import { amountText, MinimumNote } from "../../../extension/src/ui/components/AdaInput";
import { Callout } from "../../../extension/src/ui/components/Callout";
import { adaText, tokenKey } from "../../../extension/src/ui/format";
import { tokenAmountText } from "../../../extension/src/ui/tokens";
import { usePt } from "../i18n";
import type { PayResult } from "../lib/wasm";

/** A whole name in eights, to read against the one the person being paid has: "5eed0e1f 616c6963 …". */
export const inEights = (name: string): string => name.match(/.{1,8}/g)?.join(" ") ?? name;

export function Review({
  result,
  asked,
  network,
  walletName,
  signing,
  problem,
  onBack,
  onPay,
}: {
  result: PayResult;
  /** The lovelace each Seedelf was asked to be paid, before any raise to its minimum. */
  asked: string[];
  network: NetworkName;
  walletName: string;
  signing: boolean;
  problem?: string;
  onBack: () => void;
  onPay: () => void;
}) {
  const pt = usePt();
  const total = result.payments.reduce((sum, p) => sum + BigInt(p.lovelace), BigInt(result.fee));
  return (
    <section className="review" aria-labelledby="review-heading" data-testid="review">
      <h2 id="review-heading">{pt("pay.review.heading")}</h2>
      <ol className="review__list">
        {result.payments.map((p, i) => {
          const tag = seedelfLabel(p.to);
          return (
            <li className="review__item" key={`${i}-${p.to}`} data-testid={`review-${i}`}>
              <div className="review__who">{tag ?? pt("pay.recipient.heading", { n: i + 1 })}</div>
              <div className="review__name" data-testid={`review-${i}-name`}>
                {inEights(p.to)}
              </div>
              <div className="review__amount">{amountText(p.lovelace, p.minimum, asked[i] ?? p.lovelace)}</div>
              {p.tokens.map((token) => (
                <div className="review__token" key={tokenKey(token)}>
                  {tokenAmountText(network, token)}
                </div>
              ))}
              <MinimumNote lovelace={p.lovelace} minimum={p.minimum} asked={asked[i] ?? p.lovelace} tokens={p.tokens.length} />
            </li>
          );
        })}
      </ol>
      <dl className="review__totals">
        <div>
          <dt>{pt("pay.review.fee")}</dt>
          <dd data-testid="review-fee">{adaText(result.fee)}</dd>
        </div>
        <div>
          <dt>{pt("pay.review.total")}</dt>
          <dd data-testid="review-total">{adaText(total.toString())}</dd>
        </div>
        <div>
          <dt>{pt("pay.review.network")}</dt>
          <dd>{NETWORKS[network].label}</dd>
        </div>
      </dl>
      <Callout tone="privacy" testId="privacy-what-shows">
        {pt("pay.privacy.whatShows")}
      </Callout>
      <Callout tone="warn" testId="warn-check-name">
        {pt("pay.warn.checkName")}
      </Callout>
      {problem && (
        <p className="field-note field-note--warn" role="alert" data-testid="pay-problem">
          {problem}
        </p>
      )}
      {signing && <p className="field-note">{pt("pay.signing", { name: walletName })}</p>}
      <div className="actions">
        <button type="button" className="button button--quiet" onClick={onBack} disabled={signing}>
          {pt("pay.back")}
        </button>
        <button type="button" className="button" onClick={onPay} disabled={signing} data-testid="pay">
          {pt("pay.pay")}
        </button>
      </div>
    </section>
  );
}
