// How many decimal places a token's amounts have, for a token that isn't on
// the wallet's own list: the Cardano token registry's, from the file the data
// layer builds in (seedelf-data/api/data/token-decimals.json, mainnet's). The
// wallet gets these with every row its data layer or Koios sends
// (`asset_list`'s `decimals`). The page's rows come from the payer's wallet,
// whose bytes carry none, so the page brings the same file with it: one of its
// own files, fetched with its WebAssembly at Connect whatever the network, so
// no request says which tokens a wallet holds, or that it holds any.
//
// Without them a token off the wallet's list was typed and shown in its
// smallest unit: 12.5 of one read "12,500,000 held", and 10 typed sent 0.00001.
// A token the registry doesn't list has no decimals anywhere, and stays so.

import type { NetworkName } from "../../../extension/src/networks";
import { once, type Utxos } from "./wasm";

/** `<policy hex><name hex>` to decimals, for every registered token whose decimals aren't 0. */
export type Registry = Readonly<Record<string, number>>;

/** The registry's decimals, mainnet's, loaded once. */
export const registry: () => Promise<Registry> = once(
  async () => (await import("../../../../../seedelf-data/api/data/token-decimals.json")).default as Registry,
);

/**
 * `utxos` with each token's decimals from `registry`, as a row of the data layer's carries them; 0 where it lists
 * none, and for every token on preprod: the file is mainnet's.
 */
export function withDecimals(utxos: Utxos, network: NetworkName, registry: Registry): Utxos {
  const of = (policy: string, name: string): number => (network === "mainnet" ? (registry[`${policy}${name}`] ?? 0) : 0);
  return {
    ...utxos,
    rows: utxos.rows.map((row) =>
      row.asset_list ? { ...row, asset_list: row.asset_list.map((a) => ({ ...a, decimals: of(a.policy_id, a.asset_name) })) } : row,
    ),
  };
}
