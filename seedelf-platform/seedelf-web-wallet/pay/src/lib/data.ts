// The page's reads, from the wallet's data layer, and only these two: every Seedelf with the row that holds it, and the
// protocol parameters (seedelf-data/README.md, The pay page's reads). A Seedelf is found among the names on this device,
// so no request names one. The payer's UTxOs come from their wallet, and the payment goes out through it: the server
// never sees the payer's addresses. Not Koios: its public tier sends a page on another site no CORS header.

import { epochAt, type NetworkName } from "../../../extension/src/networks";
import { assetFingerprint } from "../../../extension/src/shared/fingerprint";
import { WALLET_CONTRACT_HASH } from "./contract";

/** The data layer's server, the wallet's own (`NETWORKS.mainnet.data`), which answers the page on both networks. */
export const SERVER = "https://mainnet.seedelf.logicalmechanism.io";

/** How long a payment stays valid: two hours past the tip, as the wallet's (background/account.ts `VALID_FOR_MS`). */
export const VALID_FOR_SECONDS = 2 * 60 * 60;

/** The server didn't answer, or answered with something that isn't what was asked. */
export class ServerDown extends Error {}

/** A UTxO at the contract, as the page's WebAssembly takes it (seedelf-koios `UtxoResponse`). */
export interface ContractRow {
  tx_hash: string;
  tx_index: number;
  address: string;
  asset_list?: Array<{ policy_id: string; asset_name: string; quantity: string }> | null;
  [field: string]: unknown;
}

/** A row of the names answer (seedelf-data/README.md, A row). */
export interface NameRow {
  /** `<tx hash>#<index>`. */
  ref: string;
  address: string;
  lovelace: string;
  /** `[policy, name, quantity, decimals]`. */
  assets?: Array<[string, string, string, number]>;
  /** The inline datum's CBOR, hex. */
  datum?: string;
  /** It carries a reference script. */
  script?: boolean;
  created: { slot: number; time: number };
}

interface NamesAnswer {
  network: string;
  tip: { slot: number; hash: string; time: number };
  complete: true;
  mintHistoryComplete: true;
  ambiguous: string[];
  names: Array<{ name: string; row: NameRow }>;
}

/** Every Seedelf's row on a network, and the tip they were read at. */
export interface Names {
  tipSlot: number;
  rows: ContractRow[];
  ambiguous: string[];
}

/**
 * One of the page's routes. A GET with nothing but `Accept`, which needs no CORS preflight; no cookie and no referrer
 * go with it.
 */
async function read<T>(network: NetworkName, route: "names" | "params"): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${SERVER}/pay/v1/${network}/${route}`, {
      headers: { accept: "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
    });
  } catch (e) {
    throw new ServerDown(e instanceof Error ? e.message : String(e));
  }
  if (!response.ok) throw new ServerDown(`the server answered ${response.status}`);
  try {
    return (await response.json()) as T;
  } catch {
    throw new ServerDown("the server's answer isn't JSON");
  }
}

/** Every Seedelf at the contract with the row that holds it, as the page's WebAssembly takes them, and the tip. */
export async function seedelfNames(network: NetworkName): Promise<Names> {
  const answer = await read<NamesAnswer>(network, "names");
  if (answer?.network !== network || typeof answer.tip?.slot !== "number" || answer.complete !== true ||
      answer.mintHistoryComplete !== true ||
      !Array.isArray(answer.ambiguous) || !answer.ambiguous.every((name) => typeof name === "string") ||
      !Array.isArray(answer.names)) {
    throw new ServerDown("the server's names aren't this network's");
  }
  return { tipSlot: answer.tip.slot, rows: answer.names.map(({ row }) => contractRow(row, network)), ambiguous: answer.ambiguous };
}

/**
 * A names answer's row as the wallet's worker makes one for its WebAssembly (background/private-index.ts `utxoOf`,
 * which tests/data.test.ts holds this to): Koios's fields, the epoch from the row's time, no height, each token's
 * fingerprint worked out here.
 */
export function contractRow(row: NameRow, network: NetworkName): ContractRow {
  const at = row.ref.lastIndexOf("#");
  return {
    tx_hash: row.ref.slice(0, at),
    tx_index: Number(row.ref.slice(at + 1)),
    address: row.address,
    value: row.lovelace,
    stake_address: null,
    payment_cred: WALLET_CONTRACT_HASH,
    block_height: 0,
    block_time: row.created.time,
    inline_datum: row.datum === undefined ? null : { bytes: row.datum, value: null },
    datum_hash: null,
    asset_list: (row.assets ?? []).map(([policy_id, asset_name, quantity, decimals]) => ({
      policy_id,
      asset_name,
      quantity,
      decimals: typeof decimals === "number" ? decimals : 0,
      fingerprint: assetFingerprint({ policyId: policy_id, assetName: asset_name }),
    })),
    reference_script: row.script ? { hash: null, size: null, type: null, bytes: null } : null,
    epoch_no: epochAt(network, row.created.time * 1000),
    is_spent: false,
  };
}

/** The current epoch's protocol parameters: one `epoch_params` row, as the page's WebAssembly takes it. */
export async function protocolParams(network: NetworkName): Promise<unknown> {
  const rows = await read<unknown>(network, "params");
  const row: unknown = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || typeof row !== "object") throw new ServerDown("the server gave no protocol parameters");
  return row;
}
