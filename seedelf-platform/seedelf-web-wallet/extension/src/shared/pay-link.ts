// A pay link: the pay page's address with a Seedelf, and maybe an amount and a
// network, in its fragment: `…/#to=5eed0e1f…&ada=25&network=preprod`. The pay
// page (seedelf-web-wallet/pay/) lets any browser wallet pay a Seedelf, and
// Receive copies a link to it for each of yours. A browser never sends the
// fragment to the server, nor in a Referer, so the host never learns which
// Seedelf a visitor came to pay.
//
// The page reads it (pay/src/lib/link.ts) and the wallet writes it, both with
// this module, so the two can't drift. No `network` means mainnet: a page that
// pays on mainnet reads mainnet first.

import type { NetworkName } from "../networks";

/** Where the pay page is published (pay-page-deploy.yml). A custom domain later changes this. */
export const PAY_PAGE = "https://logical-mechanism.github.io/Seedelf-Wallet/";

export interface PayLink {
  /** A Seedelf's whole name. */
  to?: string;
  /** An amount of ADA, as written. */
  ada?: string;
  network?: NetworkName;
}

/** The pay link for `link`, on the page at `page` (its address; a fragment it has is dropped). */
export function payLink(page: string, link: PayLink): string {
  const params = new URLSearchParams();
  if (link.to) params.set("to", link.to);
  if (link.ada) params.set("ada", link.ada);
  if (link.network === "preprod") params.set("network", "preprod");
  return `${page.split("#")[0]}#${params.toString()}`;
}
