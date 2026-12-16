// The payer's browser wallet, through CIP-30: whatever wallets put an entry
// in `window.cardano`. The page asks only for what a payment needs: the
// network, the UTxOs, the change address, a signature and a submit.

import type { NetworkName } from "../../../extension/src/networks";

/** What the page calls on an enabled wallet (CIP-30's API). */
export interface Cip30Api {
  getNetworkId(): Promise<number>;
  getUtxos(): Promise<string[] | null | undefined>;
  getChangeAddress(): Promise<string>;
  signTx(tx: string, partialSign?: boolean): Promise<string>;
  submitTx(tx: string): Promise<string>;
}

export interface BrowserWallet {
  /** Its key in `window.cardano`. */
  key: string;
  name: string;
  /** Only a `data:` image: the page loads nothing from anywhere else. */
  icon?: string;
  enable(): Promise<Cip30Api>;
}

interface Injected {
  name?: unknown;
  icon?: unknown;
  enable?: unknown;
}

/** The longest name the page shows for a wallet: whatever it calls itself, a wallet's name is a stranger's text. */
const NAME_CHARS = 40;

/**
 * The browser wallets the page can see, each once (some put the same wallet under two keys), by name. An entry with no
 * name or no `enable` isn't a wallet.
 */
export function browserWallets(cardano: unknown = (globalThis as { cardano?: unknown }).cardano): BrowserWallet[] {
  if (!cardano || typeof cardano !== "object") return [];
  const seen = new Set<string>();
  const found: BrowserWallet[] = [];
  for (const [key, value] of Object.entries(cardano as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const wallet = value as Injected;
    if (typeof wallet.enable !== "function" || typeof wallet.name !== "string" || !wallet.name.trim()) continue;
    const name = wallet.name.trim().slice(0, NAME_CHARS);
    const icon = typeof wallet.icon === "string" && wallet.icon.startsWith("data:image/") ? wallet.icon : undefined;
    const id = `${name}\n${icon ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const enable = wallet.enable as () => Promise<Cip30Api>;
    found.push({ key, name, ...(icon ? { icon } : {}), enable: () => enable.call(wallet) });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

/** CIP-30's network id: 1 is mainnet, 0 a test network, which the page reads as preprod. */
export function networkOf(id: number): NetworkName | undefined {
  return id === 1 ? "mainnet" : id === 0 ? "preprod" : undefined;
}

/** CIP-30's `TxSignError` code 2: the user declined to sign. */
export function declined(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === 2;
}

/** A wallet's error, in its own words when it gave any. */
export function walletWords(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const info = (e as { info?: unknown; message?: unknown }).info ?? (e as { message?: unknown }).message;
    if (typeof info === "string" && info) return info;
  }
  return String(e);
}
