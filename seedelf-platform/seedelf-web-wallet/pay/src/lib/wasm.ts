// The page's WebAssembly (pay/wasm, the crate seedelf-pay-wasm): the payer's
// UTxOs read from their wallet's bytes, the payment built as the wallet's
// Send builds one to a Seedelf, and the wallet's signature added to it.

import init, { attachWitnesses, buildPayment, readUtxos } from "../../wasm/pkg/seedelf_pay_wasm.js";
import type { ContractRow } from "./koios";

let ready: Promise<unknown> | undefined;

/** The module, loaded once. */
export const loaded = (): Promise<unknown> => (ready ??= init());

/** A UTxO as the builders take it (seedelf-koios `UtxoResponse`). */
export interface UtxoRow {
  tx_hash: string;
  tx_index: number;
  value: string;
  asset_list?: Array<{ policy_id: string; asset_name: string; quantity: string }> | null;
  [field: string]: unknown;
}

export interface Utxos {
  rows: UtxoRow[];
  /** How many the payer's key can't spend alone: a script's, or a Byron address's. */
  leftOut: number;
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
