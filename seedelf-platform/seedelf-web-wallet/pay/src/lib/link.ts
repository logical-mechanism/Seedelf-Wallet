// A pay link: the page's address with a Seedelf, and maybe an amount and a
// network, in its fragment: `…/#to=5eed0e1f…&ada=25&network=preprod`. A
// browser never sends the fragment to the server, nor in a Referer, so the
// host never learns which Seedelf a visitor came to pay.

import type { NetworkName } from "../../../extension/src/networks";
import { seedelfName } from "../../../extension/src/shared/seedelf-name";
import { parseAda } from "../../../extension/src/ui/format";

export interface PayLink {
  /** A Seedelf's whole name. */
  to?: string;
  /** An amount of ADA, as written. */
  ada?: string;
  network?: NetworkName;
}

/** What a pay link asks, from its fragment. Anything that isn't a whole name, an amount or a network is ignored. */
export function readLink(hash: string): PayLink {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const to = seedelfName(params.get("to") ?? "");
  const ada = params.get("ada")?.trim() ?? "";
  const network = params.get("network");
  return {
    ...(to ? { to } : {}),
    ...(ada && parseAda(ada) !== undefined && parseAda(ada) !== "0" ? { ada } : {}),
    ...(network === "preprod" || network === "mainnet" ? { network } : {}),
  };
}

/** The pay link for `link`, on the page at `page` (its address, without a fragment). */
export function payLink(page: string, link: PayLink): string {
  const params = new URLSearchParams();
  if (link.to) params.set("to", link.to);
  if (link.ada) params.set("ada", link.ada);
  if (link.network === "preprod") params.set("network", "preprod");
  return `${page.split("#")[0]}#${params.toString()}`;
}
