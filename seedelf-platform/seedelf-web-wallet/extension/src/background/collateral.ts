// giveme.my lends a Seedelf spend its collateral, so no user UTxO ever tags a
// private spend (privacy rule 2), unless Settings has the public account's put
// up instead (chunk 58, script-spend.ts `privateCollateral`). It checks a
// transaction against the chain, then answers `{ witness }`, whose last 64
// bytes are the collateral key's signature. WebAssembly checks that signature
// before adding it, so this client only carries the request and explains
// failures, each saying that the account's collateral can go up instead.

import { joinSentences, t } from "../i18n";
import type { RefusedBy } from "../shared/rpc";
import { SERVICE_FETCH, type FetchLike } from "./koios";

const TIMEOUT_MS = 20_000;

export class CollateralError extends Error {}

/**
 * A reviewed transaction that can't go as it is, and that building it again
 * from the chain as it is now fixes: the UI swaps its Send for "Refresh and
 * review again" (chunk 23's review, P-3), since Send again only meets the same
 * refusal. It crosses the port as the reply's `code: "stale"` (ui-port.ts).
 */
export class StaleReviewError extends Error {}

/**
 * giveme.my answered, and refused. It checks a transaction against the chain
 * first, so one reason is an input spent since the review: a stale review.
 * Send asks the device first (script-spend.ts), and one it knows was spent
 * since never gets here, so the screen names giveme.my as who refused rather
 * than guessing at the user's own money (blind test §9.5, T09). `busy`: an
 * outage or a limit (5xx, 429), which waiting fixes and a new review alone
 * doesn't. `status`: its answer's, which tells the two apart (a limit refuses
 * every transaction; a 5xx may be giveme.my failing on this one's body).
 * `notHere`: a 451, giveme.my not offered where the request came from (chunk
 * 58): no wait and no review changes that, and it says nothing of the chain,
 * only that the account's collateral (Settings) is the way on. A review built
 * again after that choice puts it up, which is why it's stale-coded too.
 */
export class CollateralRefusedError extends CollateralError {
  readonly stale = true;
  readonly notHere: boolean;
  constructor(
    message: string,
    readonly busy = false,
    readonly status?: number,
  ) {
    super(message);
    this.notHere = status === 451;
  }
}

/**
 * Who turned a stale-coded refusal away, as its reply says it (shared/rpc.ts `RefusedBy`): giveme.my, or nobody named.
 */
export function refusedBy(error: unknown): RefusedBy | undefined {
  if (!(error instanceof CollateralRefusedError)) return undefined;
  return error.notHere ? "givemeNotHere" : error.busy ? "givemeBusy" : "giveme";
}

/** giveme.my's words for a failure, then that Settings can put up the account's collateral in its place (chunk 58). */
const orAccount = (words: string) => joinSentences([words, t("worker.collateral.orAccount")]);

/**
 * What an answer of giveme.my's to a collateral request says of where it's offered, for Settings → Collateral's line
 * (giveme-status.ts): `notHere`, a 451; `served`, an answer of 2xx.
 */
export type GivemeHeard = "notHere" | "served";

export class Collateral {
  constructor(
    private readonly url: string,
    private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
    /** Told of a 451 and of a request served (giveme-status.ts `GivemeNotHere`): every caller of `witness` goes through it. */
    private readonly heard?: (answer: GivemeHeard) => Promise<void>,
  ) {}

  /** Tells `heard`, whose failure is never the request's. */
  private async tell(answer: GivemeHeard): Promise<void> {
    try {
      await this.heard?.(answer);
    } catch {
      // Storage that can't be written: the line asks giveme.my itself next time.
    }
  }

  /** giveme.my's answer for an unsigned transaction. Asked once per Send. */
  async witness(txCborHex: string): Promise<unknown> {
    let response: Response;
    let text: string;
    try {
      response = await this.fetchFn(this.url, {
        ...SERVICE_FETCH,
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ tx: txCborHex }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Its body too: the signal aborts one that stalls after the headers came, and a reset breaks one off. Read outside
      // this, either went up raw, none of giveme.my's words or the way round it (1.11.0's release review).
      text = await response.text();
    } catch (e) {
      const cause = e instanceof Error ? e.message : String(e);
      throw new CollateralError(orAccount(t("worker.collateral.unreachable", { cause })));
    }
    if (response.status === 451) await this.tell("notHere");
    else if (response.ok) await this.tell("served");
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = undefined;
    }
    if (!response.ok) {
      // giveme.my's own words, as they come, or its status when it gave none: each sentence places them, so a
      // language sets its own brackets and colon around them. An outage or a limit says so: the user waits, rather
      // than reading that something they own changed (blind test T09's verifier). A 451 is said in the wallet's own
      // words: giveme.my's are English, and say only that it isn't offered here.
      const busy = response.status >= 500 || response.status === 429;
      const detail = (answer as { detail?: unknown } | undefined)?.detail;
      throw new CollateralRefusedError(
        orAccount(
          response.status === 451
            ? t("worker.collateral.notHere")
            : busy
              ? t("worker.collateral.busy", { status: response.status })
              : typeof detail === "string"
                ? t("worker.collateral.refused.detail", { detail })
                : t("worker.collateral.refused.status", { status: response.status }),
        ),
        busy,
        response.status,
      );
    }
    if (answer === undefined) throw new CollateralError(orAccount(t("worker.collateral.notJson")));
    // Its signature, a witness in hex, or nothing goes on to be signed: WebAssembly said anything else in core's
    // English, with whatever the answer held in it (1.11.0's release review).
    const witness = (answer as { witness?: unknown } | null)?.witness;
    if (typeof witness !== "string" || !/^(?:[0-9a-fA-F]{2})+$/.test(witness)) {
      throw new CollateralError(orAccount(t("worker.collateral.unexpected")));
    }
    return answer;
  }
}
