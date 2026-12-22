// One Seedelf to pay: its whole name, what the contract says of it, its ADA,
// and the tokens picked for it from what the connected wallet holds, in the
// wallet's own picker: search, tap the tokens, add them at once. A <select>
// listed every token the wallet holds, and a click could land on one. Once
// added, the first new token's box takes the keys: the closing dialog left
// them on nothing, so what was typed next went nowhere.

import { useEffect, useId, useMemo, useState } from "react";

import { useT } from "../../../extension/src/i18n";
import { i18n } from "../../../extension/src/i18n/core";
import { NETWORKS, type NetworkName } from "../../../extension/src/networks";
import { DEFAULT_PREFERENCES } from "../../../extension/src/shared/preferences";
import type { TokenAmount } from "../../../extension/src/shared/rpc";
import { seedelfLabel } from "../../../extension/src/shared/seedelf-name";
import { AdaInput } from "../../../extension/src/ui/components/AdaInput";
import { AmountField } from "../../../extension/src/ui/components/AmountField";
import { HandleWarning } from "../../../extension/src/ui/components/HandleWarning";
import { CloseIcon, PlusIcon } from "../../../extension/src/ui/components/Icons";
import { tokenRules, TokenPicker } from "../../../extension/src/ui/components/TokenAmounts";
import { sanitizeAmount, tokenKey } from "../../../extension/src/ui/format";
import { NetworkContext } from "../../../extension/src/ui/network";
import { PreferencesContext } from "../../../extension/src/ui/preferences";
import { viewToken } from "../../../extension/src/ui/tokens";
import type { Row, RowCheck } from "../form";
import { usePt } from "../i18n";

/** What the contract says of a whole name: still reading, there, not there, or unread (the server didn't answer). */
export type Lookup = "reading" | "found" | "missing" | "ambiguous" | "unread";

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
  onLookAgain,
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
  /** Reads the network's names again: a Seedelf made since the page read them isn't among them yet. */
  onLookAgain: () => void;
}) {
  const pt = usePt();
  const tr = useT();
  const id = useId();
  const [picking, setPicking] = useState(false);
  // The tokens the picker just added: the first of them, as listed, takes the keys once the picker is gone.
  const [added, setAdded] = useState<string[]>();
  // What the last edit of each box changed or refused, and the boxes typed in or left, as the wallet keeps them.
  const [notes, setNotes] = useState<Record<string, string | undefined>>({});
  const [touched, setTouched] = useState<Record<string, true>>({});
  const tag = check.name ? seedelfLabel(check.name) : undefined;
  const where = NETWORKS[network].label;
  // Once for what's held, not at every key typed: a wallet can hold hundreds, and each row names them all.
  const language = i18n.language;
  const views = useMemo(() => (held ?? []).map((token) => viewToken(network, token)), [held, network, language]);
  const picked = views.filter((v) => tokenKey(v.token) in row.tokens);
  const unpicked = views.filter((v) => !(tokenKey(v.token) in row.tokens));
  // A token's box, its note and its touched mark go together: one taken off and picked again starts clean.
  const forget = (keys: string[]) => {
    setNotes((was) => Object.fromEntries(Object.entries(was).filter(([key]) => !keys.includes(key))));
    setTouched((was) => Object.fromEntries(Object.entries(was).filter(([key]) => !keys.includes(key))));
  };
  const takeOff = (key: string) => {
    const { [key]: _gone, ...rest } = row.tokens;
    forget([key]);
    onChange({ ...row, tokens: rest });
  };

  // After the picker's own cleanup, which closes its dialog: focus given before that went back where it was.
  useEffect(() => {
    if (!added || picking) return;
    const first = picked.find((v) => added.includes(tokenKey(v.token)));
    if (first) document.getElementById(`${id}-${tokenKey(first.token)}`)?.focus();
    setAdded(undefined);
  }, [added, picking]);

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
        <p className={`field-note${lookup === "missing" || lookup === "ambiguous" ? " field-note--warn" : ""}`} data-testid={`name-${index}-lookup`}>
          {lookup === "reading" && pt("pay.recipient.looking")}
          {lookup === "found" && (tag ? pt("pay.recipient.foundTag", { network: where, tag }) : pt("pay.recipient.found", { network: where }))}
          {lookup === "missing" && pt("pay.recipient.notFound", { network: where })}
          {lookup === "ambiguous" && pt("pay.recipient.warn.ambiguous")}
        </p>
      )}
      {/* The names are read once a network: a Seedelf made a moment ago stayed missing until the page was reloaded. */}
      {check.name && (lookup === "missing" || lookup === "ambiguous") && (
        <button type="button" className="text-button add" onClick={onLookAgain} data-testid={`look-again-${index}`}>
          {pt("pay.recipient.lookAgain")}
        </button>
      )}

      <label className="field-label" htmlFor={`${id}-ada`}>
        {pt("pay.recipient.amount")}
      </label>
      <AdaInput id={`${id}-ada`} value={row.ada} onChange={(ada) => onChange({ ...row, ada })} autoFocus={false} />

      {picked.map((view) => {
        const key = tokenKey(view.token);
        const rules = tokenRules(view.token, view.label, view.decimals);
        // Just added and empty, it says what's held. Typed in, or left, it says what's wrong, Review waiting on it: an
        // empty box too. What an edit was refused for comes first, as the wallet's boxes say it: the box keeps what it
        // had, and nothing else says why.
        const empty = (row.tokens[key] ?? "").trim() === "";
        const problem = empty && !touched[key] ? undefined : check.tokenProblems[key];
        const note = notes[key] ?? problem;
        const touch = () => setTouched((was) => ({ ...was, [key]: true }));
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
                onChange={(value, said) => {
                  setNotes((was) => ({ ...was, [key]: said }));
                  touch();
                  onChange({ ...row, tokens: { ...row.tokens, [key]: value } });
                }}
                onBlur={touch}
              />
              <button type="button" className="icon-button" aria-label={pt("pay.tokens.remove", { label: view.label })} onClick={() => takeOff(key)}>
                <CloseIcon size={14} />
              </button>
            </div>
            <p className={note ? "field-note field-note--warn" : "field-note"} data-testid={`note-${index}-${key}`}>
              {note ?? pt("pay.tokens.held", { amount: view.amount })}
            </p>
          </div>
        );
      })}

      {/* Warn as soon as a handle is picked, before its amount puts it in check.tokens. */}
      <HandleWarning tokens={picked.map((view) => view.token)} />

      {/* Picked, and no longer in the wallet: no box to fill, so it says so and waits to be taken off. */}
      {check.gone.map((key) => {
        const [policyId = "", assetName = ""] = key.split(".");
        const view = viewToken(network, { policyId, assetName, quantity: "0", decimals: 0, fingerprint: "" });
        return (
          <div className="picked-token" key={key} data-testid={`gone-${index}-${key}`}>
            <div className="picked-token__gone">
              <div className="picked-token__name">
                <span className="picked-token__label">{view.label}</span>
                <span className={view.warn ? "picked-token__sub picked-token__sub--warn" : "picked-token__sub"}>{view.sub}</span>
              </div>
              <button type="button" className="icon-button" aria-label={pt("pay.tokens.remove", { label: view.label })} onClick={() => takeOff(key)}>
                <CloseIcon size={14} />
              </button>
            </div>
            <p className="field-note field-note--warn" role="alert">
              {pt("pay.tokens.warn.gone")}
            </p>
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
                setAdded(keys);
                // What an earlier box of the same token said, before a Disconnect cleared the tokens, isn't this one's.
                forget(keys);
                onChange({ ...row, tokens: { ...row.tokens, ...Object.fromEntries(keys.map((key) => [key, ""])) } });
              }}
            />
          </PreferencesContext.Provider>
        </NetworkContext.Provider>
      )}
    </section>
  );
}
