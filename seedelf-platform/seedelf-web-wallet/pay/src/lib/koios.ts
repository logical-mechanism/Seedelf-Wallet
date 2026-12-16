// The page's reads, all from Koios, and only these three: the whole contract
// (a Seedelf is found among its rows on this device, so no request names
// one), the protocol parameters and the tip. The payer's UTxOs come from their
// wallet, and the payment goes out through it: Koios never sees the payer's
// addresses.

import { NETWORKS, type NetworkName } from "../../../extension/src/networks";
import { WALLET_CONTRACT_HASH } from "./contract";

/** The most rows Koios answers one request with. */
const PAGE_SIZE = 1000;

/** How long a payment stays valid: two hours past the tip, as the wallet's (background/account.ts `VALID_FOR_MS`). */
export const VALID_FOR_SECONDS = 2 * 60 * 60;

/** Koios didn't answer, or answered with something that isn't what was asked. */
export class KoiosDown extends Error {}

/** A UTxO at the contract, as Koios gives it: passed to `buildPayment` as it is. */
export interface ContractRow {
  tx_hash: string;
  tx_index: number;
  address: string;
  asset_list?: Array<{ policy_id: string; asset_name: string; quantity: string }> | null;
  [field: string]: unknown;
}

async function call<T>(network: NetworkName, method: "GET" | "POST", path: string, body?: unknown, query = ""): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${NETWORKS[network].koios}/${path}${query ? `?${query}` : ""}`, {
      method,
      headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  } catch (e) {
    throw new KoiosDown(e instanceof Error ? e.message : String(e));
  }
  if (!response.ok) throw new KoiosDown(`Koios answered ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Every UTxO at the contract. Paged as the wallet pages it (background/koios.ts `paged`): each page starts after the
 * last row of the one before, never at an offset, since a UTxO spent between requests would shift an offset.
 */
export async function contractRows(network: NetworkName): Promise<ContractRow[]> {
  const rows = new Map<string, ContractRow>();
  let last: ContractRow | undefined;
  for (;;) {
    const after = last && `or=(tx_hash.gt.${last.tx_hash},and(tx_hash.eq.${last.tx_hash},tx_index.gt.${last.tx_index}))`;
    const query = [after, `order=tx_hash.asc,tx_index.asc&limit=${PAGE_SIZE}`].filter(Boolean).join("&");
    const page = await call<ContractRow[]>(network, "POST", "credential_utxos", { _payment_credentials: [WALLET_CONTRACT_HASH], _extended: true }, query);
    if (!Array.isArray(page)) throw new KoiosDown("Koios's answer isn't a list");
    const known = rows.size;
    for (const row of page) rows.set(`${row.tx_hash}#${row.tx_index}`, row);
    if (page.length < PAGE_SIZE || rows.size === known) return [...rows.values()];
    last = page.at(-1);
  }
}

/** The current epoch's protocol parameters: one `epoch_params` row, as the page's WebAssembly takes it. */
export async function protocolParams(network: NetworkName): Promise<unknown> {
  const [row] = await call<unknown[]>(network, "GET", "epoch_params", undefined, "limit=1");
  if (!row) throw new KoiosDown("Koios gave no protocol parameters");
  return row;
}

/** The chain's current slot. */
export async function tipSlot(network: NetworkName): Promise<number> {
  const [row] = await call<Array<{ abs_slot?: unknown }>>(network, "GET", "tip");
  if (typeof row?.abs_slot !== "number") throw new KoiosDown("Koios gave no tip");
  return row.abs_slot;
}
