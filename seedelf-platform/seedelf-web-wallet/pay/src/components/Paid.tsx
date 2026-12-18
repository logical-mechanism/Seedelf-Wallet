// Sent: what was paid (Summary), the transaction's id and where to see it,
// and the way to pay with the payer hidden too, which is Seedelf Wallet's.

import type { NetworkName } from "../../../extension/src/networks";
import { Callout } from "../../../extension/src/ui/components/Callout";
import { ExternalIcon } from "../../../extension/src/ui/components/Icons";
import { explorerUrl } from "../../../extension/src/ui/format";
import { usePt } from "../i18n";
import type { PayResult } from "../lib/wasm";
import { Summary } from "./Summary";

/** Seedelf Wallet's listing on the Chrome Web Store (the README's). */
export const STORE = "https://chromewebstore.google.com/detail/seedelf-wallet/dkefopeefhophfkjkkdebhoklagjdmcp";

export function Paid({
  result,
  asked,
  units,
  network,
  onAgain,
}: {
  /** The payment as built and signed: its id is the transaction's. */
  result: PayResult;
  asked: string[];
  units: Record<string, number>;
  network: NetworkName;
  onAgain: () => void;
}) {
  const pt = usePt();
  const txHash = result.txHash;
  return (
    <section className="paid" aria-labelledby="paid-heading" data-testid="paid">
      <h2 id="paid-heading">{pt("pay.paid.heading")}</h2>
      <p>{pt("pay.paid.sent")}</p>
      <Summary result={result} asked={asked} units={units} network={network} testId="paid" notes={false} />
      <p className="field-label">{pt("pay.paid.transaction")}</p>
      <p className="mono break" data-testid="paid-tx">
        {txHash}
      </p>
      <a className="link" href={explorerUrl(network, txHash)} target="_blank" rel="noopener noreferrer">
        {pt("pay.paid.explorer")} <ExternalIcon size={12} />
      </a>
      <Callout tone="privacy" testId="privacy-use-wallet">
        {pt("pay.privacy.useWallet")}{" "}
        <a className="link" href={STORE} target="_blank" rel="noopener noreferrer">
          {pt("pay.getWallet")}
        </a>
      </Callout>
      <div className="actions">
        <button type="button" className="button" onClick={onAgain}>
          {pt("pay.paid.again")}
        </button>
      </div>
    </section>
  );
}
