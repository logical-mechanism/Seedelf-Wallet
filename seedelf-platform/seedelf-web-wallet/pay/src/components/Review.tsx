// The payment as built, before the payer's wallet signs it: what it pays
// (Summary), and what the payment shows. And, when the wallet signed it and
// then failed to send it, the transaction to look up before paying again.

import type { NetworkName } from "../../../extension/src/networks";
import { Callout } from "../../../extension/src/ui/components/Callout";
import { HandleWarning } from "../../../extension/src/ui/components/HandleWarning";
import { ExternalIcon } from "../../../extension/src/ui/components/Icons";
import { explorerUrl } from "../../../extension/src/ui/format";
import { usePt } from "../i18n";
import type { PayResult } from "../lib/wasm";
import { Summary } from "./Summary";

export function Review({
  result,
  asked,
  units,
  network,
  walletName,
  signing,
  problem,
  maybeSent,
  onBack,
  onPay,
}: {
  result: PayResult;
  /** The lovelace each Seedelf was asked to be paid, before any raise to its minimum. */
  asked: string[];
  units: Record<string, number>;
  network: NetworkName;
  walletName: string;
  signing: boolean;
  problem?: string;
  /**
   * The wallet signed it and then rejected the submit. That doesn't prove it wasn't sent (a wallet whose server took
   * it and then timed out rejects all the same), so its id shows, to look up before a new payment is built.
   */
  maybeSent?: boolean;
  onBack: () => void;
  onPay: () => void;
}) {
  const pt = usePt();
  return (
    <section className="review" aria-labelledby="review-heading" data-testid="review">
      <h2 id="review-heading">{pt("pay.review.heading")}</h2>
      <Summary result={result} asked={asked} units={units} network={network} testId="review" notes />
      <HandleWarning tokens={result.payments.flatMap((p) => p.tokens)} />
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
      {maybeSent && (
        <>
          <p className="mono break" data-testid="maybe-sent-tx">
            {result.txHash}
          </p>
          <a className="link" href={explorerUrl(network, result.txHash)} target="_blank" rel="noopener noreferrer">
            {pt("pay.paid.explorer")} <ExternalIcon size={12} />
          </a>
        </>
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
