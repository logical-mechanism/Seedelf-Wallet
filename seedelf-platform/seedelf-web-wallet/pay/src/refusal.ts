// Why a payment couldn't be built, in the page's words. Shown as it came, a
// refusal was core's own sentence: English whatever the page's language, and
// about "the Cardano account", Seedelf Wallet's name for a place this page
// has none of. And a wallet that rejected a call with CIP-30's `{ code, info }`
// read "[object Object]". Core's wording is read here only to tell which
// refusal it is, as the wallet's worker reads it (background/short.ts);
// nothing translated is ever read back.

import { t } from "../../extension/src/i18n";
import { pt } from "./i18n";
import { ServerDown } from "./lib/data";
import { NotLoaded } from "./lib/load";

/** The payer's wallet rejected a call the page made of it: `message` is the wallet's own words. */
export class WalletFailed extends Error {}

/** Core's shortfall of an account payment (seedelf-core build.rs `SEND_SHORT`). */
const SHORT = /Not enough ADA in the Cardano account/;

/** Core's refusals of a token the UTxOs don't hold, or hold less of, than is asked (build.rs, an account's inputs). */
const TOKEN_SHORT = /The Cardano account (?:doesn't hold|holds only \d+ of) the token/;

/** Core's refusal of a transaction, or one of its outputs, bigger than the ledger takes (build.rs `TooLarge`). */
const TOO_LARGE = /would be \d+ bytes, over the network's limit|would hold \d+ bytes of tokens, over the network's limit/;

/** The page's module's refusal of UTxOs on another network than the page read the wallet on (cip30.rs `OtherNetwork`). */
const OTHER_NETWORK = /the wallet's UTxOs are on another network/;

/** Why Review went back to the form: `e` is what `review()` caught, `wallet` the connected wallet's name. */
export function whyNot(e: unknown, wallet: string): string {
  if (e instanceof ServerDown) return pt("pay.serverDown");
  if (e instanceof NotLoaded) return pt("pay.notLoaded");
  if (e instanceof WalletFailed) return pt("pay.wallet.failed", { name: wallet, why: e.message });
  const why = e instanceof Error ? e.message : String(e);
  if (SHORT.test(why)) return pt("pay.short.ada");
  if (TOKEN_SHORT.test(why)) return pt("pay.short.token");
  // The wallet's own sentence: its worker says the same of a payment its Send can't fit (background/short.ts).
  if (TOO_LARGE.test(why)) return t("worker.parts.tooLarge");
  if (OTHER_NETWORK.test(why)) return pt("pay.wallet.movedNetwork", { name: wallet });
  return pt("pay.cantBuild", { why });
}
