import type { ContractRow } from "./koios";
import { SEEDELF_POLICY_ID } from "./contract";

/**
 * The contract UTxO holding the Seedelf `name`, found among the contract's rows on this device, as the wallet's
 * worker finds one (background/transfer.ts `seedelfUtxo`). `buildPayment` checks the row before paying its register
 * (`recipient_register`: at the contract's own address, holding that Seedelf), so a wrong row is refused, never paid.
 */
export function seedelfRow(rows: readonly ContractRow[], name: string): ContractRow | undefined {
  return rows.find((row) => row.asset_list?.some((a) => a.policy_id === SEEDELF_POLICY_ID && a.asset_name === name));
}
