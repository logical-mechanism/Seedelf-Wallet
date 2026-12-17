// One Seedelf to pay: its whole name, what the contract says of it, its ADA,
// and the tokens picked for it from what the connected wallet holds, in the
// wallet's own picker: search, tap the tokens, add them at once. A <select>
// listed every token the wallet holds, and a click could land on one.

import { useId, useState } from "react";

import { useT } from "../../../extension/src/i18n";
import { NETWORKS, type NetworkName } from "../../../extension/src/networks";
import { DEFAULT_PREFERENCES } from "../../../extension/src/shared/preferences";
import type { TokenAmount } from "../../../extension/src/shared/rpc";
import { seedelfLabel } from "../../../extension/src/shared/seedelf-name";
import { AdaInput } from "../../../extension/src/ui/components/AdaInput";
import { AmountField } from "../../../extension/src/ui/components/AmountField";
import { CloseIcon, PlusIcon } from "../../../extension/src/ui/components/Icons";
import { tokenRules, TokenPicker } from "../../../extension/src/ui/components/TokenAmounts";
import { sanitizeAmount, tokenKey } from "../../../extension/src/ui/format";
import { NetworkContext } from "../../../extension/src/ui/network";
import { PreferencesContext } from "../../../extension/src/ui/preferences";
import { viewToken } from "../../../extension/src/ui/tokens";
import type { Row, RowCheck } from "../form";
import { usePt } from "../i18n";

/** What the contract says of a whole name: still reading, there, not there, or unread (the server didn't answer). */
export type Lookup = "reading" | "found" | "missing" | "unread";

/**
 * The wallet's settings, as the picker reads them: read, and amounts shown. Unread, `useAmounts` masks every amount,
 * waiting for settings no page has; and the page shows what's held anyway, under each token picked.
 */
const SHOWN = { prefs: DEFAULT_PREFERENCES, loaded: true, set: async () => undefined };

export function Recipient({
  row,
  check,
  index,
  removable,
  network,
  lookup,
  held,
  onChange,
  onRemove,
}: {
  row: Row;
  check: RowCheck;
  index: number;
  removable: boolean;
  network: NetworkName;
  lookup?: Lookup;
  /** What the connected wallet holds; none before a wallet is connected. */
  held?: TokenAmount[];
  onChange: (row: Row) => void;
  onRemove: () => void;
}) {
  const pt = usePt();
  const tr = useT();
  const id = useId();
  const [picking, setPicking] = useState(false);
  const tag = check.name ? seedelfLabel(check.name) : undefined;
  const where = NETWORKS[network].label;
  const views = (held ?? []).map((token) => viewToken(network, token));
  const picked = views.filter((v) => tokenKey(v.token) in row.tokens);
  const unpicked = views.filter((v) => !(tokenKey(v.token) in row.tokens));

  return (
    <section className="recipient" aria-labelledby={`${id}-heading`} data-testid={`recipient-${index}`}>
      <div className="recipient__top">
        <h2 id={`${id}-heading`}>{pt("pay.recipient.heading", { n: index + 1 })}</h2>
        {removable && (
          <button type="button" className="text-button" onClick={onRemove}>
            {pt("pay.recipient.remove")}
          </button>
        )}
      </div>

      <label className="field-label" htmlFor={`${id}-name`}>
        {pt("pay.recipient.name")}
      </label>
      <textarea
        id={`${id}-name`}
        className="name-input"
        rows={2}
        spellCheck={false}
        autoComplete="off"
        placeholder="5eed0e1f…"
        value={row.name}
        aria-invalid={check.nameProblem ? true : undefined}
        onChange={(e) => onChange({ ...row, name: e.target.value })}
        data-testid={`name-${index}`}
      />
      {check.nameProblem && (
        <p className="field-note field-note--warn" data-testid={`name-${index}-note`}>
          {check.nameProblem}
        </p>
      )}
      {check.name && lookup && (
        <p className={`field-note${lookup === "missing" ? " field-note--warn" : ""}`} data-testid={`name-${index}-lookup`}>
          {lookup === "reading" && pt("pay.recipient.looking")}
          {lookup === "found" && (tag ? pt("pay.recipient.foundTag", { network: where, tag }) : pt("pay.recipient.found", { network: where }))}
          {lookup === "missing" && pt("pay.recipient.notFound", { network: where })}
        </p>
      )}

      <label className="field-label" htmlFor={`${id}-ada`}>
        {pt("pay.recipient.amount")}
      </label>
      <AdaInput id={`${id}-ada`} value={row.ada} onChange={(ada) => onChange({ ...row, ada })} autoFocus={false} />

      {picked.map((view) => {
        const key = tokenKey(view.token);
        const rules = tokenRules(view.token, view.label, view.decimals);
        // Left empty, it says what's held: the empty box is why Review waits. A warning only for what's typed.
        const problem = (row.tokens[key] ?? "").trim() === "" ? undefined : check.tokenProblems[key];
        return (
          <div className="picked-token" key={key} data-testid={`token-${index}-${key}`}>
            <div className="picked-token__name">
              <span className="picked-token__label">{view.label}</span>
              <span className={view.warn ? "picked-token__sub picked-token__sub--warn" : "picked-token__sub"}>{view.sub}</span>
            </div>
            <div className="amount-box">
              <AmountField
                id={`${id}-${key}`}
                placeholder="0"
                value={row.tokens[key] ?? ""}
                aria-label={view.label}
                aria-invalid={problem ? true : undefined}
                clean={(previous, typed) => sanitizeAmount(previous, typed, rules)}
                onChange={(value) => onChange({ ...row, tokens: { ...row.tokens, [key]: value } })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={pt("pay.tokens.remove", { label: view.label })}
                onClick={() => {
                  const { [key]: _gone, ...rest } = row.tokens;
                  onChange({ ...row, tokens: rest });
                }}
              >
                <CloseIcon size={14} />
              </button>
            </div>
            <p className={problem ? "field-note field-note--warn" : "field-note"}>{problem ?? pt("pay.tokens.held", { amount: view.amount })}</p>
          </div>
        );
      })}

      {unpicked.length > 0 && (
        <button type="button" className="text-button add" onClick={() => setPicking(true)} data-testid={`add-token-${index}`}>
          <PlusIcon size={14} /> {tr(picked.length ? "token.addMore" : "token.add")}
        </button>
      )}
      {picking && (
        <NetworkContext.Provider value={network}>
          <PreferencesContext.Provider value={SHOWN}>
            <TokenPicker
              tokens={unpicked.map((view) => view.token)}
              onClose={() => setPicking(false)}
              onPick={(keys) => {
                setPicking(false);
                onChange({ ...row, tokens: { ...row.tokens, ...Object.fromEntries(keys.map((key) => [key, ""])) } });
              }}
            />
          </PreferencesContext.Provider>
        </NetworkContext.Provider>
      )}
    </section>
  );
}
