// The pay page's e2e fakes: a CIP-30 wallet in `window.cardano` holding the
// test phrase's preprod UTxOs (or the same moved to mainnet), and the data
// layer's server answering the page's routes from e2e/fixtures.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export const UTXOS = fixture("wallet-utxos.json") as string[];
export const NAMES = fixture("names.json") as { names: Array<{ name: string }> };
export const PARAMS = fixture("params.json") as unknown[];
export const CHANGE = fixture("change.json") as string;
export const MAINNET_UTXOS = fixture("wallet-utxos-mainnet.json") as string[];
export const MAINNET_NAMES = fixture("names-mainnet.json") as typeof NAMES;
export const MAINNET_CHANGE = fixture("change-mainnet.json") as string;

/**
 * Which build is under test, as the build itself was told: the deploy and the pull request check set
 * VITE_ENABLE_MAINNET for both. Each build has tests of its own, and a build tested as the other fails them.
 */
export const MAINNET = process.env.VITE_ENABLE_MAINNET === "true";

/** The recorded preprod Seedelf ("This is a test.") and the fixture's "alice". */
export const TEST_NAME = NAMES.names[0]!.name;
export const ALICE = NAMES.names[1]!.name;

/** A witness set holding one made-up vkey witness: well formed, signing nothing. */
export const WITNESSES = `a10081825820${"11".repeat(32)}5840${"22".repeat(64)}`;

export interface FakeWallet {
  name?: string;
  /** 1 is mainnet: the wallet then holds the mainnet fixtures' UTxOs and change address. */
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
    {
      name: wallet.name ?? "Demo",
      networkId: wallet.networkId ?? 0,
      utxos: wallet.utxos ?? (wallet.networkId === 1 ? MAINNET_UTXOS : UTXOS),
      signError: wallet.signError,
      witnesses: WITNESSES,
      change: wallet.networkId === 1 ? MAINNET_CHANGE : CHANGE,
    },
  );
}

export interface FakeServer {
  /** Every request the server was sent, as `METHOD path?query`. */
  calls: string[];
  /** Every request's URL and body together: what the server learned. */
  sent: string[];
  down: boolean;
}

/**
 * The data layer's server (src/lib/data.ts `SERVER`), answering each network's names and parameters from the fixtures. As
 * the real one, it lets the page read `/pay/v1/` alone (seedelf-data's `edge::cors`), so a read anywhere else fails
 * as it would. Nothing else is answered: Koios, which sends a page no CORS, isn't faked, and a read of it fails.
 */
export async function fakeServer(page: Page): Promise<FakeServer> {
  const server: FakeServer = { calls: [], sent: [], down: false };
  await page.route("https://mainnet.seedelf.logicalmechanism.io/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    server.calls.push(`${request.method()} ${url.pathname}${url.search}`);
    server.sent.push(`${request.url()} ${request.postData() ?? ""}`);
    const origin = (await request.headerValue("origin")) ?? "";
    const cors: Record<string, string> = url.pathname.startsWith("/pay/v1/") && origin ? { "access-control-allow-origin": origin } : {};
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });
    if (server.down) return json(503, { error: "unavailable" });
    if (url.search) return json(400, { error: "no query here" });
    if (url.pathname === "/pay/v1/preprod/names") return json(200, NAMES);
    if (url.pathname === "/pay/v1/preprod/params") return json(200, PARAMS);
    if (url.pathname === "/pay/v1/mainnet/names") return json(200, MAINNET_NAMES);
    if (url.pathname === "/pay/v1/mainnet/params") return json(200, PARAMS);
    return json(404, { error: "not found" });
  });
  await page.route(/koios\.rest/, (route) => route.abort());
  return server;
}
