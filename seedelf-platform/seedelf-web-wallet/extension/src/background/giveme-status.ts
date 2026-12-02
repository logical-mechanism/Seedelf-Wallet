// Whether giveme.my can lend collateral now: the light on Settings → Collateral, beside the switch that chooses whose
// collateral private spends put up (the owner, 2026-12-02). The page asks as it opens and when the switch changes, and
// the worker answers a state, never words (`GivemeStatus`):
//
//   unused   the account's collateral is chosen: giveme.my is asked nothing, this included.
//   notHere  a collateral request on this network was answered 451 in the last hour, remembered where `Collateral`
//            hears it (`GivemeNotHere`): giveme.my isn't offered where this device is. Its health check answers
//            everywhere, the 451's places too, so it alone would say up to someone giveme.my turns away.
//   up       its health check, `GET /healthz` at the collateral address's origin, answered 200 with `status: "ok"`.
//   down     anything else: no answer, a timeout, a 5xx, a body that isn't that.
//
// One GET, kept a minute in memory, so reopening the page doesn't ask again. No polling and no alarm: nothing while the
// page is closed. It needs no unlocked wallet and no keys, and sends nothing of the wallet's: giveme.my sees the IP
// address, as at any request.

import { NETWORKS, type NetworkName } from "../networks";
import type { Preferences } from "../shared/preferences";
import type { GivemeStatus } from "../shared/rpc";
import type { GivemeHeard } from "./collateral";
import { SERVICE_FETCH, type FetchLike } from "./koios";
import type { Area } from "./storage";

/** How long a 451 from giveme.my is remembered on its network. */
export const NOT_HERE_MS = 60 * 60_000;

/** How long the health check's answer is kept. */
export const KEEP_MS = 60_000;

/** The health check's wait: it answers at once when it's up. */
export const HEALTH_TIMEOUT_MS = 10_000;

/** chrome.storage.session: until when (ms) giveme.my counts as not offered here, by network. */
export const SESSION_GIVEME_NOT_HERE = "seedelf.giveme.notHere";

/** giveme.my's health check, at the origin of `collateral`, a network's collateral address. */
export const healthUrl = (collateral: string): string => new URL("/healthz", collateral).href;

/**
 * giveme.my's 451s, by network, each for an hour from the last: `Collateral` tells it what every collateral request
 * heard, and one served on that network forgets it. Kept in session storage too, so a worker Chrome started again still
 * knows (a lock wipes that copy, and this instance's memory keeps it), as the data layer's holds are (data-layer.ts).
 */
export class GivemeNotHere {
  private until: Partial<Record<NetworkName, number>> = {};
  private restored?: Promise<void>;

  constructor(
    private readonly session?: Area,
    private readonly now: () => number = Date.now,
  ) {}

  /** What a collateral request on `network` heard. */
  async heard(network: NetworkName, answer: GivemeHeard): Promise<void> {
    await this.restore();
    if (answer === "notHere") this.until[network] = this.now() + NOT_HERE_MS;
    else if (this.until[network] === undefined) return;
    else delete this.until[network];
    await this.session?.set(SESSION_GIVEME_NOT_HERE, this.until).catch(() => undefined);
  }

  /** Whether a collateral request on `network` was answered 451 in the last hour. */
  async notHere(network: NetworkName): Promise<boolean> {
    await this.restore();
    return (this.until[network] ?? 0) > this.now();
  }

  private restore(): Promise<void> {
    this.restored ??= (async () => {
      const kept = await this.session?.get<Partial<Record<NetworkName, number>>>(SESSION_GIVEME_NOT_HERE).catch(() => undefined);
      for (const network of Object.keys(NETWORKS) as NetworkName[]) {
        const at = kept?.[network];
        if (typeof at === "number") this.until[network] = Math.max(this.until[network] ?? 0, at);
      }
    })();
    return this.restored;
  }
}

export interface GivemeStatusDeps {
  /** The user's choice of collateral for private spends, read at each ask. */
  preferences: { get(): Promise<Pick<Preferences, "privateCollateral">> };
  notHere: GivemeNotHere;
  fetch?: FetchLike;
  now?: () => number;
  /** A network's collateral address, whose origin the health check is at: networks.ts's unless given. */
  collateral?: (network: NetworkName) => string;
}

/** Settings → Collateral's line (`giveme-status`). */
export class GivemeStatusService {
  /** The health check's last answer, by its URL: one for both networks today. */
  private kept = new Map<string, { status: "up" | "down"; at: number }>();
  /** A check under way, by its URL: a second ask meanwhile waits for it rather than asking again. */
  private asking = new Map<string, Promise<"up" | "down">>();

  constructor(private readonly deps: GivemeStatusDeps) {}

  async status(network: NetworkName): Promise<GivemeStatus> {
    if ((await this.deps.preferences.get()).privateCollateral === "account") return "unused";
    if (await this.deps.notHere.notHere(network)) return "notHere";
    const url = healthUrl(this.deps.collateral?.(network) ?? NETWORKS[network].collateral);
    const now = this.now();
    const kept = this.kept.get(url);
    if (kept && kept.at <= now && now - kept.at < KEEP_MS) return kept.status;
    let asking = this.asking.get(url);
    if (!asking) {
      asking = this.ask(url)
        .then((status) => {
          this.kept.set(url, { status, at: this.now() });
          return status;
        })
        .finally(() => this.asking.delete(url));
      this.asking.set(url, asking);
    }
    return asking;
  }

  private async ask(url: string): Promise<"up" | "down"> {
    const get = this.deps.fetch ?? ((u: string, init: RequestInit) => fetch(u, init));
    try {
      const response = await get(url, { ...SERVICE_FETCH, method: "GET", signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
      if (response.status !== 200) return "down";
      const body = (await response.json()) as { status?: unknown } | null;
      return body?.status === "ok" ? "up" : "down";
    } catch {
      return "down";
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }
}
