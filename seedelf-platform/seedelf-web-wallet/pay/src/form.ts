// The form's rows and what each asks, checked with the wallet's own rules:
// a Seedelf's whole name (shared/seedelf-name.ts), an ADA amount
// (AdaInput's `lovelaceToSend`) and token amounts (TokenAmounts'
// `tokenChoices` and `pickedAway`), so the page refuses what Send refuses, in
// its words.

import type { NetworkName } from "../../extension/src/networks";
import type { TokenAmount, TokenQuantity } from "../../extension/src/shared/rpc";
import { seedelfName, SEEDELF_NAME_RULE } from "../../extension/src/shared/seedelf-name";
import { lovelaceToSend } from "../../extension/src/ui/components/AdaInput";
import { pickedAway, tokenChoices } from "../../extension/src/ui/components/TokenAmounts";
import { adaText, formatQuantity, parseAda, tokenKey } from "../../extension/src/ui/format";
import { tokenDecimals, tokenLabel } from "../../extension/src/ui/tokens";
import { pt } from "./i18n";
import type { UtxoRow } from "./lib/wasm";

export interface Row {
  id: number;
  /** As typed or pasted. */
  name: string;
  /** ADA, as typed. */
  ada: string;
  /** Each token picked, by `tokenKey`, with its amount as typed. */
  tokens: Record<string, string>;
}

export interface RowCheck {
  /** The whole name, tidied, once what's typed is one. */
  name?: string;
  /** Why what's typed isn't a whole name, once something is typed. */
  nameProblem?: string;
  /** Lovelace to ask for: what's typed, or "0" (only the minimum) when it's empty and tokens go too. */
  lovelace?: string;
  tokens: TokenQuantity[];
  tokenProblems: Record<string, string>;
  /**
   * The tokens picked that the wallet no longer holds, by `tokenKey`: spent since they were picked, which the page
   * learns when it reads the wallet again at Review. No box is drawn for one and `tokenChoices` passes it by, so
   * the row waits until each is taken off, as the wallet's forms do (`pickedAway`): the payment went on without
   * the token, unsaid.
   */
  gone: string[];
  /** A whole name, an amount, every token's amount, and no token gone. Whether the Seedelf exists is the contract's to say. */
  ready: boolean;
}

export function checkRow(row: Row, network: NetworkName, held: TokenAmount[]): RowCheck {
  const name = seedelfName(row.name);
  const nameProblem = !name && row.name.trim() !== "" ? SEEDELF_NAME_RULE() : undefined;
  const { sent, problems, ok } = tokenChoices(network, held, row.tokens);
  const gone = pickedAway(held, row.tokens);
  const lovelace = parseAda(row.ada) === undefined && row.ada.trim() !== "" ? undefined : lovelaceToSend(row.ada, sent.length > 0);
  return {
    ...(name ? { name } : {}),
    ...(nameProblem ? { nameProblem } : {}),
    ...(lovelace !== undefined ? { lovelace } : {}),
    tokens: sent,
    tokenProblems: problems,
    gone,
    ready: !!name && lovelace !== undefined && ok && gone.length === 0,
  };
}

/**
 * Every token the wallet holds, across its UTxOs, as the wallet lists holdings: each with the decimals its rows
 * carry (lib/decimals.ts `withDecimals`), which a token off the wallet's own list is typed and shown by.
 */
export function holdings(utxos: readonly UtxoRow[]): TokenAmount[] {
  const total = new Map<string, TokenAmount & { sum: bigint }>();
  for (const utxo of utxos) {
    for (const a of utxo.asset_list ?? []) {
      const token = { policyId: a.policy_id, assetName: a.asset_name };
      const key = tokenKey(token);
      const known = total.get(key);
      const sum = (known?.sum ?? 0n) + BigInt(a.quantity);
      total.set(key, { ...token, quantity: sum.toString(), decimals: a.decimals ?? 0, fingerprint: "", sum });
    }
  }
  return [...total.values()].map(({ sum: _sum, ...token }) => token);
}

/** Each held token's decimals by `tokenKey`: what a review shows a paid token's amount by, as its box did. */
export function unitsOf(held: readonly TokenAmount[]): Record<string, number> {
  return Object.fromEntries(held.map((t) => [tokenKey(t), t.decimals]));
}

/**
 * What the page can spend, said when the rows together ask for more ADA than the wallet's spendable UTxOs hold: the
 * plain case, before Review, as the wallet's forms say it. The builder decides exactly, with the fee and what must
 * stay. Said, and never what Review waits on (App.tsx): it's from the wallet as it was when last read.
 */
export function overAda(checks: readonly RowCheck[], utxos: readonly UtxoRow[]): string | undefined {
  const asked = checks.reduce((sum, c) => sum + BigInt(c.lovelace ?? "0"), 0n);
  const held = utxos.reduce((sum, u) => sum + BigInt(u.value), 0n);
  return asked > held ? pt("pay.ada.warn.over", { amount: adaText(held.toString()) }) : undefined;
}

/**
 * The tokens all the rows together send more of than the wallet holds, each with why: each row is checked against
 * what's held on its own (`tokenChoices`), so two rows can each fit and still go over together.
 */
export function overAll(checks: readonly RowCheck[], held: readonly TokenAmount[], network: NetworkName): string[] {
  const sent = new Map<string, bigint>();
  for (const check of checks) {
    for (const t of check.tokens) sent.set(tokenKey(t), (sent.get(tokenKey(t)) ?? 0n) + BigInt(t.quantity));
  }
  return held
    .filter((t) => (sent.get(tokenKey(t)) ?? 0n) > BigInt(t.quantity))
    .map((t) =>
      pt("pay.tokens.warn.overAll", {
        label: tokenLabel(network, t),
        amount: formatQuantity(t.quantity, tokenDecimals(network, t)),
      }),
    );
}
