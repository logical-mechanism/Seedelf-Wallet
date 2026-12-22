import type { ContractRow } from "./data";
import { SEEDELF_POLICY_ID } from "./contract";

/**
 * The contract UTxO holding the Seedelf `name`, found among the contract's rows on this device, as the wallet's
 * worker finds one (background/transfer.ts `seedelfUtxo`). A duplicate cannot
 * choose its recipient by row order. `buildPayment` also checks the selected
 * row before paying its register (`recipient_register`).
 */
export function seedelfRow(rows: readonly ContractRow[], name: string): ContractRow | undefined {
  const holders = rows.filter((row) => row.asset_list?.some((a) =>
    a.policy_id === SEEDELF_POLICY_ID && a.asset_name === name));
  return holders.length === 1 && holders[0]?.asset_list?.some((a) =>
    a.policy_id === SEEDELF_POLICY_ID && a.asset_name === name && a.quantity === "1") ? holders[0] : undefined;
}
