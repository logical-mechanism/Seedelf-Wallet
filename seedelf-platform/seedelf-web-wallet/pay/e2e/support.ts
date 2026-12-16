// The pay page's e2e fakes: a CIP-30 wallet in `window.cardano` holding the
// test phrase's preprod UTxOs, and Koios answering from e2e/fixtures.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export const UTXOS = fixture("wallet-utxos.json") as string[];
export const CONTRACT = fixture("contract.json") as Array<{ asset_list: Array<{ asset_name: string }> }>;
export const PARAMS = fixture("params.json") as unknown[];
export const CHANGE = fixture("change.json") as string;

/** The recorded preprod Seedelf ("This is a test.") and the fixture's "alice". */
export const TEST_NAME = CONTRACT[0]!.asset_list[0]!.asset_name;
export const ALICE = CONTRACT[1]!.asset_list[0]!.asset_name;

/** A witness set holding one made-up vkey witness: well formed, signing nothing. */
export const WITNESSES = `a10081825820${"11".repeat(32)}5840${"22".repeat(64)}`;

export interface FakeWallet {
  name?: string;
  networkId?: number;
  utxos?: string[];
  /** CIP-30's `TxSignError`: code 2 is the user declining. */
  signError?: { code: number; info: string };
}

/** A browser wallet called "Demo" (or `name`), at `window.cardano.demo`. What it's asked to sign and submit is kept on `window.__wallet`. */
export async function fakeWallet(page: Page, wallet: FakeWallet = {}): Promise<void> {
  await page.addInitScript(
    ({ name, networkId, utxos, signError, witnesses, change }) => {
      const seen = { signed: [] as string[], submitted: [] as string[] };
      (window as unknown as { __wallet: typeof seen }).__wallet = seen;
      const api = {
        getNetworkId: async () => networkId,
        getUtxos: async () => utxos,
        getChangeAddress: async () => change,
        signTx: async (tx: string) => {
          seen.signed.push(tx);
          if (signError) throw signError;
          return witnesses;
        },
        submitTx: async (tx: string) => {
          seen.submitted.push(tx);
          return "submitted";
        },
      };
      const icon = "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#7c5cff"/></svg>');
      (window as unknown as { cardano: Record<string, unknown> }).cardano = {
        demo: { name, icon, apiVersion: "0.1.0", enable: async () => api },
      };
    },
    { name: wallet.name ?? "Demo", networkId: wallet.networkId ?? 0, utxos: wallet.utxos ?? UTXOS, signError: wallet.signError, witnesses: WITNESSES, change: CHANGE },
  );
}

export interface FakeKoios {
  /** Every request Koios was sent, as `METHOD path?query`. */
  calls: string[];
  /** Every request's URL and body together: what Koios learned. */
  sent: string[];
  down: boolean;
}

/** Preprod's Koios, answered from the fixtures. */
export async function fakeKoios(page: Page): Promise<FakeKoios> {
  const koios: FakeKoios = { calls: [], sent: [], down: false };
  await page.route("https://preprod.koios.rest/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1/", "");
    koios.calls.push(`${route.request().method()} ${path}${url.search}`);
    koios.sent.push(`${route.request().url()} ${route.request().postData() ?? ""}`);
    if (koios.down) return route.fulfill({ status: 503, body: "down" });
    const body = path === "credential_utxos" ? CONTRACT : path === "epoch_params" ? PARAMS : path === "tip" ? [{ abs_slot: 100_000_000 }] : [];
    return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
  });
  return koios;
}
