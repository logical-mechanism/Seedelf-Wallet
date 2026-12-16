// The form's rows and what each asks, checked with the wallet's own rules:
// a Seedelf's whole name (shared/seedelf-name.ts), an ADA amount
// (AdaInput's `lovelaceToSend`) and token amounts (TokenAmounts'
// `tokenChoices`), so the page refuses what Send refuses, in its words.

import type { NetworkName } from "../../extension/src/networks";
import type { TokenAmount, TokenQuantity } from "../../extension/src/shared/rpc";
import { seedelfName, SEEDELF_NAME_RULE } from "../../extension/src/shared/seedelf-name";
import { lovelaceToSend } from "../../extension/src/ui/components/AdaInput";
import { tokenChoices } from "../../extension/src/ui/components/TokenAmounts";
import { formatQuantity, parseAda, tokenKey } from "../../extension/src/ui/format";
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
  /** A whole name, an amount and every token's amount. Whether the Seedelf exists is the contract's to say. */
  ready: boolean;
}

export function checkRow(row: Row, network: NetworkName, held: TokenAmount[]): RowCheck {
  const name = seedelfName(row.name);
  const nameProblem = !name && row.name.trim() !== "" ? SEEDELF_NAME_RULE() : undefined;
  const { sent, problems, ok } = tokenChoices(network, held, row.tokens);
  const lovelace = parseAda(row.ada) === undefined && row.ada.trim() !== "" ? undefined : lovelaceToSend(row.ada, sent.length > 0);
  return {
    ...(name ? { name } : {}),
    ...(nameProblem ? { nameProblem } : {}),
    ...(lovelace !== undefined ? { lovelace } : {}),
    tokens: sent,
    tokenProblems: problems,
    ready: !!name && lovelace !== undefined && ok,
  };
}

/** Every token the wallet holds, across its UTxOs, as the wallet lists holdings. */
export function holdings(utxos: readonly UtxoRow[]): TokenAmount[] {
  const total = new Map<string, TokenAmount & { sum: bigint }>();
  for (const utxo of utxos) {
    for (const a of utxo.asset_list ?? []) {
      const token = { policyId: a.policy_id, assetName: a.asset_name };
      const key = tokenKey(token);
      const known = total.get(key);
      const sum = (known?.sum ?? 0n) + BigInt(a.quantity);
      total.set(key, { ...token, quantity: sum.toString(), decimals: 0, fingerprint: "", sum });
    }
  }
  return [...total.values()].map(({ sum: _sum, ...token }) => token);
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
