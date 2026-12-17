// The payment as built, before the payer's wallet signs it: what it pays
// (Summary), and what the payment shows.

import type { NetworkName } from "../../../extension/src/networks";
import { Callout } from "../../../extension/src/ui/components/Callout";
import { usePt } from "../i18n";
import type { PayResult } from "../lib/wasm";
import { Summary } from "./Summary";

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
  return (
    <section className="review" aria-labelledby="review-heading" data-testid="review">
      <h2 id="review-heading">{pt("pay.review.heading")}</h2>
      <Summary result={result} asked={asked} network={network} testId="review" notes />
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
