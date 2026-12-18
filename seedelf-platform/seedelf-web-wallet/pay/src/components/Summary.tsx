// What a payment pays: each Seedelf by its whole name and what it's paid,
// then the fee, the total and the network. The review shows it before the
// wallet signs, and Paid keeps it after.

import { NETWORKS, type NetworkName } from "../../../extension/src/networks";
import { seedelfLabel } from "../../../extension/src/shared/seedelf-name";
import { amountText, MinimumNote } from "../../../extension/src/ui/components/AdaInput";
import { adaText, tokenKey } from "../../../extension/src/ui/format";
import { tokenAmountText } from "../../../extension/src/ui/tokens";
import { usePt } from "../i18n";
import type { PayResult } from "../lib/wasm";

/** A whole name in eights, to read against the one the person being paid has: "5eed0e1f 616c6963 …". */
export const inEights = (name: string): string => name.match(/.{1,8}/g)?.join(" ") ?? name;

export function Summary({
  result,
  asked,
  units,
  network,
  testId,
  notes,
}: {
  result: PayResult;
  /** The lovelace each Seedelf was asked to be paid, before any raise to its minimum. */
  asked: string[];
  /** Each token's decimals by `tokenKey`, as its box showed it (form.ts `unitsOf`): the payment's own tokens carry none. */
  units: Record<string, number>;
  network: NetworkName;
  /** Each line's test id starts with it: `review-0`, `paid-0`. */
  testId: string;
  /** Says why an amount is the minimum, before signing; Paid leaves it out. */
  notes: boolean;
}) {
  const pt = usePt();
  const total = result.payments.reduce((sum, p) => sum + BigInt(p.lovelace), BigInt(result.fee));
  return (
    <>
      <ol className="summary__list">
        {result.payments.map((p, i) => {
          const tag = seedelfLabel(p.to);
          return (
            <li className="summary__item" key={`${i}-${p.to}`} data-testid={`${testId}-${i}`}>
              <div className="summary__who">{tag ?? pt("pay.recipient.heading", { n: i + 1 })}</div>
              <div className="summary__name" data-testid={`${testId}-${i}-name`}>
                {inEights(p.to)}
              </div>
              <div className="summary__amount">{amountText(p.lovelace, p.minimum, asked[i] ?? p.lovelace)}</div>
              {p.tokens.map((token) => (
                <div className="summary__token" key={tokenKey(token)}>
                  {tokenAmountText(network, { ...token, decimals: units[tokenKey(token)] ?? 0 })}
                </div>
              ))}
              {notes && <MinimumNote lovelace={p.lovelace} minimum={p.minimum} asked={asked[i] ?? p.lovelace} tokens={p.tokens.length} />}
            </li>
          );
        })}
      </ol>
      <dl className="summary__totals">
        <div>
          <dt>{pt("pay.review.fee")}</dt>
          <dd data-testid={`${testId}-fee`}>{adaText(result.fee)}</dd>
        </div>
        <div>
          <dt>{pt("pay.review.total")}</dt>
          <dd data-testid={`${testId}-total`}>{adaText(total.toString())}</dd>
        </div>
        <div>
          <dt>{pt("pay.review.network")}</dt>
          <dd>{NETWORKS[network].label}</dd>
        </div>
      </dl>
    </>
  );
}
