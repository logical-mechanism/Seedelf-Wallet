// A pay link: the page's address with a Seedelf, and maybe an amount and a
// network, in its fragment: `…/#to=5eed0e1f…&ada=25&network=preprod`. A
// browser never sends the fragment to the server, nor in a Referer, so the
// host never learns which Seedelf a visitor came to pay. The wallet writes
// them with the same module (extension/src/shared/pay-link.ts), for Receive.

import type { PayLink } from "../../../extension/src/shared/pay-link";
import { seedelfName } from "../../../extension/src/shared/seedelf-name";
import { parseAda } from "../../../extension/src/ui/format";

export { payLink, type PayLink } from "../../../extension/src/shared/pay-link";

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
