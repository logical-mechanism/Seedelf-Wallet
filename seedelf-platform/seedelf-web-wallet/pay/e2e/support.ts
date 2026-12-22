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

const bytes = (n: number, width: number): string => n.toString(16).padStart(2 * width, "0");
/** CBOR's unsigned integer, up to four bytes of it: all a made-up UTxO needs. */
const uint = (n: number): string => {
  if (!Number.isInteger(n) || n < 0 || n > 0xffff_ffff) throw new Error(`not a number a made-up UTxO holds: ${n}`);
  return n < 24 ? bytes(n, 1) : n < 0x100 ? `18${bytes(n, 1)}` : n < 0x1_0000 ? `19${bytes(n, 2)}` : `1a${bytes(n, 4)}`;
};
/** CBOR's byte string, of `hex`. */
const bstr = (hex: string): string => {
  const n = hex.length / 2;
  return `${n < 24 ? bytes(0x40 + n, 1) : n < 0x100 ? `58${bytes(n, 1)}` : `59${bytes(n, 2)}`}${hex}`;
};

export interface MadeUtxo {
  /** Its output index: what tells one made-up UTxO from another. */
  index: number;
  lovelace: number;
  token?: { policy: string; name: string; quantity: number };
  /** An inline datum's CBOR, in hex. */
  datum?: string;
}

/**
 * A made-up UTxO at `address` (CIP-30's hex, as change.json holds one), as `getUtxos` hands one over: the legacy
 * array, or the map when it carries an inline datum. For what the recorded wallet doesn't hold: a token of a
 * test's choosing, or a UTxO a stranger sent.
 */
export function utxo(address: string, made: MadeUtxo): string {
  const value = made.token
    ? `82${uint(made.lovelace)}a1${bstr(made.token.policy)}a1${bstr(made.token.name)}${uint(made.token.quantity)}`
    : uint(made.lovelace);
  const input = `82${bstr("7e".repeat(32))}${uint(made.index)}`;
  const output = made.datum === undefined ? `82${bstr(address)}${value}` : `a300${bstr(address)}01${value}028201d818${bstr(made.datum)}`;
  return `82${input}${output}`;
}

export interface FakeWallet {
  name?: string;
  /** 1 is mainnet: the wallet then holds the mainnet fixtures' UTxOs and change address. */
  networkId?: number;
  utxos?: string[];
  /**
   * What it answers from its second answer on, where the first was Connect's: another account's change address
   * after a switch in the wallet, or its UTxOs once one was spent somewhere else.
   */
  later?: { utxos?: string[]; change?: string };
  /** CIP-30's `TxSignError`: code 2 is the user declining. */
  signError?: { code: number; info: string };
  /** CIP-30's `TxSendError`: `submitTx` rejects with it, whatever became of the transaction. */
  submitError?: { code: number; info: string };
  /** How many submits reject with `submitError` before one goes through: all of them, unless told. */
  submitFails?: number;
}

/** A browser wallet called "Demo" (or `name`), at `window.cardano.demo`. What it's asked to sign and submit is kept on `window.__wallet`. */
export async function fakeWallet(page: Page, wallet: FakeWallet = {}): Promise<void> {
  await page.addInitScript(
    ({ name, networkId, utxos, later, signError, submitError, submitFails, witnesses, change }) => {
      const seen = { signed: [] as string[], submitted: [] as string[] };
      (window as unknown as { __wallet: typeof seen }).__wallet = seen;
      const asked = { utxos: 0, change: 0 };
      const api = {
        getNetworkId: async () => networkId,
        getUtxos: async () => (asked.utxos++ > 0 ? (later?.utxos ?? utxos) : utxos),
        getChangeAddress: async () => (asked.change++ > 0 ? (later?.change ?? change) : change),
        signTx: async (tx: string) => {
          seen.signed.push(tx);
          if (signError) throw signError;
          return witnesses;
        },
        submitTx: async (tx: string) => {
          seen.submitted.push(tx);
          if (submitError && seen.submitted.length <= (submitFails ?? Infinity)) throw submitError;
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
      later: wallet.later,
      signError: wallet.signError,
      submitError: wallet.submitError,
      submitFails: wallet.submitFails,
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
  /** It answers the names with none: a Seedelf made a moment ago isn't among them yet. */
  empty: boolean;
  /** Names the chain found in more than one contract output. */
  ambiguous?: string[];
  /** The parameters wait for it: an answer on a slow connection. */
  slow?: Promise<void>;
}

/**
 * The data layer's server (src/lib/data.ts `SERVER`), answering each network's names and parameters from the fixtures. As
 * the real one, it lets the page read `/pay/v1/` alone (seedelf-data's `edge::cors`), so a read anywhere else fails
 * as it would. Nothing else is answered: Koios, which sends a page no CORS, isn't faked, and a read of it fails.
 */
export async function fakeServer(page: Page): Promise<FakeServer> {
  const server: FakeServer = { calls: [], sent: [], down: false, empty: false };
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
    const names = (all: typeof NAMES) => server.empty ? { ...all, names: [] } : server.ambiguous?.length
      ? { ...all, ambiguous: server.ambiguous, names: all.names.filter((n) => !server.ambiguous!.includes(n.name)) }
      : all;
    if (url.pathname.endsWith("/params")) await server.slow;
    if (url.pathname === "/pay/v1/preprod/names") return json(200, names(NAMES));
    if (url.pathname === "/pay/v1/preprod/params") return json(200, PARAMS);
    if (url.pathname === "/pay/v1/mainnet/names") return json(200, names(MAINNET_NAMES));
    if (url.pathname === "/pay/v1/mainnet/params") return json(200, PARAMS);
    return json(404, { error: "not found" });
  });
  await page.route(/koios\.rest/, (route) => route.abort());
  return server;
}
