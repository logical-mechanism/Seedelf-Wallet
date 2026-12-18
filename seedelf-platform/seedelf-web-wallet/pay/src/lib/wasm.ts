// The page's WebAssembly (pay/wasm, the crate seedelf-pay-wasm): the payer's
// UTxOs read from their wallet's bytes, the payment built as the wallet's
// Send builds one to a Seedelf, and the wallet's signature added to it.

import init, { attachWitnesses, buildPayment, readUtxos } from "../../wasm/pkg/seedelf_pay_wasm.js";
import type { ContractRow } from "./data";

/** One of the page's own files didn't load: its WebAssembly, or the token registry's decimals (lib/decimals.ts). */
export class NotLoaded extends Error {}

/**
 * A file of the page's, loaded once: `load`'s promise is kept only while it holds. A load that failed (a moment
 * offline, the host answering an error) is tried again by the next call, as the wallet's own loader does
 * (background/wasm.ts); kept, every later Connect failed until a reload, and the wallet was named for it.
 */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () =>
    (kept ??= load().catch((e: unknown) => {
      kept = undefined;
      throw new NotLoaded(e instanceof Error ? e.message : String(e));
    }));
}

/** The module, loaded once. */
export const loaded: () => Promise<unknown> = once(() => init());

/** A UTxO as the builders take it (seedelf-koios `UtxoResponse`). */
export interface UtxoRow {
  tx_hash: string;
  tx_index: number;
  value: string;
  /** `decimals`: the token registry's, put in by lib/decimals.ts; the wallet's bytes carry none. */
  asset_list?: Array<{ policy_id: string; asset_name: string; quantity: string; decimals?: number }> | null;
  [field: string]: unknown;
}

export interface Utxos {
  rows: UtxoRow[];
  /** How many the payer's key can't spend alone: a script's, or a Byron address's. */
  leftOut: number;
  /** How many the page can't read, left out too: anyone can send a wallet a UTxO, so one never costs it the rest. */
  unread: number;
}

export function walletUtxos(cbors: readonly string[], network: string): Utxos {
  return JSON.parse(readUtxos(JSON.stringify(cbors), network)) as Utxos;
}

export interface Payment {
  to: string;
  recipient: ContractRow;
  lovelace: string;
  tokens: Array<{ policyId: string; assetName: string; quantity: string }>;
}

export interface PayRequest {
  network: string;
  params: unknown;
  utxos: UtxoRow[];
  payments: Payment[];
  changeAddress: string;
  invalidHereafter: number;
}

export interface Paid {
  to: string;
  lovelace: string;
  minimum: string | null;
  tokens: Array<{ policyId: string; assetName: string; quantity: string }>;
}

export interface PayResult {
  txCbor: string;
  txHash: string;
  payments: Paid[];
  fee: string;
  inputs: number;
}

export function payment(request: PayRequest): PayResult {
  return JSON.parse(buildPayment(JSON.stringify(request))) as PayResult;
}

export { attachWitnesses };
