// The user's settings, in chrome.storage.local: none of them says anything
// about the user's money, so they aren't sealed. Removing the wallet, or
// restoring it after a forgotten password, deletes them, and a new wallet
// starts from the defaults, but for `koiosOnly`, which is kept as the network
// is (handlers.ts reset-wallet): the restore after it, its look for accounts
// and its scan of the one-time accounts too, asks only the server the user
// chose (1.5.0's release review, C08).
//
// spendRewards      Staking rewards are withdrawn whenever the Cardano
//                   account pays (a send, a move-in, an account-paid mint),
//                   as other wallets do. Off, they wait for a withdrawal
//                   from the Staking page.
// hideBalances      Amounts are hidden where the wallet shows what it
//                   holds, as Eternl's eye does.
// lockAfterMinutes  Auto-lock, after this long without activity.
// currency          What ADA's value is shown in, on mainnet (prices.ts);
//                   "off" asks no one.
// dappConnector     Sites can connect (CIP-30, dapp.ts), each to the public
//                   account or a private session, chosen when it asks. Off
//                   by default; turning it on registers the content
//                   scripts, which needs Chrome's access to sites.
// dappPassword      A site's signature needs the password, typed in the
//                   connector's window, even while unlocked (dapp.ts). On by
//                   default.
// dappAccount       Which public account connected sites use. One account is
//                   the dApp account, chosen on purpose, and it does not
//                   follow the account picker (chunk 18).
// lovejoinReturns   A private session's spare ADA goes through Lovejoin on
//                   its way back (sessions.ts). On by default; off, it comes
//                   back directly. A swap's approval records its own.
// lovejoinCollateral With it, the session's 5 ₳ collateral goes into a 5 ₳
//                   Lovejoin pool as a box, where one is shown (sessions.ts).
//                   On by default; off, it comes back with the rest.
// lovejoinDepth,    How deep each box fans out, and the range its wait is
// lovejoinDelay     drawn from (lovejoin.ts).
// lovejoinWidth     How many boxes each mix takes: three, or four (chunk 34's
//                   D3). Where four can't go, the wallet goes three.
// koiosOnly         Everything goes through Koios, never the wallet's own
//                   data layer (data-layer.ts). Off by default; read at each
//                   request, so turning it on needs no restart. Kept when
//                   the wallet is removed (above).
// privateCollateral Whose collateral a private spend puts up (chunk 58):
//                   giveme.my's by default, or the public account's set-aside
//                   5 ₳, which ties the spend to that account
//                   (script-spend.ts `privateCollateral`).
// messaging         Seedelf Messaging, a switch for each network (chunk 54's
//                   call 9): while one is on and the wallet is unlocked,
//                   that network's relay pool is read every minute
//                   (messaging.ts). Off by default.
//
// Where the toolbar button opens the wallet isn't one of these: it's the
// browser's, not the wallet's (shared/open-in.ts). Nor is the network, which
// has a key of its own (`NetworkChoice`, below).

import { t } from "../i18n";
import { isNetworkName, MESSAGING_NETWORKS, messagingOpen, NETWORKS, type NetworkName } from "../networks";
import {
  DEFAULT_PREFERENCES,
  isAccountIndex,
  isCurrency,
  isLockAfter,
  isLovejoinDelay,
  isLovejoinDepth,
  isLovejoinWidth,
  isPrivateCollateral,
  LOCAL_NETWORK,
  LOCAL_PREFERENCES,
  messagingSwitches,
  type Preferences,
} from "../shared/preferences";
import type { Area } from "./storage";
import { VAULT_KEY } from "./vault";

export { LOCAL_NETWORK, LOCAL_PREFERENCES };

/**
 * The network the wallet is on: the user's choice (`seedelf.network`), among
 * the ones this build has, else the build's first (mainnet in a mainnet
 * build). The worker reads it at every request, so a switch needs no restart,
 * and every service takes the network it's asked about: what's kept per
 * network stays apart (docs/architecture.md, Networks).
 *
 * A wallet with no choice kept predates the switch, when every build was
 * preprod only, so it stays on preprod: an update never moves a test wallet
 * to mainnet. A new wallet keeps the network it's made on (`keep`, before the
 * vault is written), so it's never taken for one of those.
 */
export class NetworkChoice {
  constructor(
    private readonly local: Area,
    /** The build's networks, the default first (networks.ts `enabledNetworks`). */
    readonly networks: NetworkName[],
  ) {}

  async get(): Promise<NetworkName> {
    const kept = await this.local.get<unknown>(LOCAL_NETWORK);
    if (isNetworkName(kept) && this.networks.includes(kept)) return kept;
    if (this.networks.includes("preprod") && (await this.local.get<unknown>(VAULT_KEY)) !== undefined) return "preprod";
    return this.networks[0]!;
  }

  /** Keeps `network` as the choice if none is kept: a new wallet stays on the network it's made on. */
  async keep(network: NetworkName): Promise<void> {
    const kept = await this.local.get<unknown>(LOCAL_NETWORK);
    if (!(isNetworkName(kept) && this.networks.includes(kept))) await this.set(network);
  }

  /** Puts the wallet on `network`; refused for a network this build doesn't have. */
  async set(network: unknown): Promise<NetworkName> {
    if (!isNetworkName(network) || !this.networks.includes(network)) {
      throw new Error(
        isNetworkName(network) ? t("worker.network.notInBuild", { network: NETWORKS[network].label }) : t("worker.network.notANetwork"),
      );
    }
    await this.local.set(LOCAL_NETWORK, network);
    return network;
  }
}

/**
 * Every settings write in the worker, one at a time (worker-net#9): each reads what the last one left, so a write that
 * raced another (a Messages switch turned off, Chrome taking the sites' access away) never puts back what that one
 * changed. One chain for every PreferencesService, however many the worker makes over chrome.storage.local.
 */
let writing: Promise<unknown> = Promise.resolve();

export class PreferencesService {
  constructor(
    private readonly local: Area,
    /**
     * The networks Messages is open on (networks.ts `MESSAGING_NETWORKS`: both, since 1.11.2). The worker never
     * passes another; a test of a closed network's path does.
     */
    private readonly messagingNetworks: readonly NetworkName[] = MESSAGING_NETWORKS,
  ) {}

  /** Whether Messages can be turned on for `network` in this release. */
  messagingOpen(network: NetworkName): boolean {
    return messagingOpen(network, this.messagingNetworks);
  }

  async get(): Promise<Preferences> {
    const kept = (await this.local.get<Partial<Preferences>>(LOCAL_PREFERENCES)) ?? {};
    return {
      spendRewards: typeof kept.spendRewards === "boolean" ? kept.spendRewards : DEFAULT_PREFERENCES.spendRewards,
      hideBalances: typeof kept.hideBalances === "boolean" ? kept.hideBalances : DEFAULT_PREFERENCES.hideBalances,
      lockAfterMinutes: isLockAfter(kept.lockAfterMinutes) ? kept.lockAfterMinutes : DEFAULT_PREFERENCES.lockAfterMinutes,
      currency: isCurrency(kept.currency) ? kept.currency : DEFAULT_PREFERENCES.currency,
      dappConnector: typeof kept.dappConnector === "boolean" ? kept.dappConnector : DEFAULT_PREFERENCES.dappConnector,
      dappPassword: typeof kept.dappPassword === "boolean" ? kept.dappPassword : DEFAULT_PREFERENCES.dappPassword,
      dappAccount: isAccountIndex(kept.dappAccount) ? kept.dappAccount : DEFAULT_PREFERENCES.dappAccount,
      lovejoinReturns: typeof kept.lovejoinReturns === "boolean" ? kept.lovejoinReturns : DEFAULT_PREFERENCES.lovejoinReturns,
      lovejoinCollateral:
        typeof kept.lovejoinCollateral === "boolean" ? kept.lovejoinCollateral : DEFAULT_PREFERENCES.lovejoinCollateral,
      lovejoinDepth: isLovejoinDepth(kept.lovejoinDepth) ? kept.lovejoinDepth : DEFAULT_PREFERENCES.lovejoinDepth,
      lovejoinDelay: isLovejoinDelay(kept.lovejoinDelay) ? kept.lovejoinDelay : DEFAULT_PREFERENCES.lovejoinDelay,
      lovejoinWidth: isLovejoinWidth(kept.lovejoinWidth) ? kept.lovejoinWidth : DEFAULT_PREFERENCES.lovejoinWidth,
      koiosOnly: typeof kept.koiosOnly === "boolean" ? kept.koiosOnly : DEFAULT_PREFERENCES.koiosOnly,
      privateCollateral: isPrivateCollateral(kept.privateCollateral) ? kept.privateCollateral : DEFAULT_PREFERENCES.privateCollateral,
      // Off on a network Messages isn't open on, whatever is kept: every reader of the switches reads them here.
      messaging: messagingSwitches(kept.messaging, this.messagingNetworks),
    };
  }

  /**
   * Changes the settings given; anything that isn't one, or isn't a value it may take, is ignored. After every write
   * asked before it, reading what that one left.
   */
  set(change: Partial<Preferences>): Promise<Preferences> {
    const run = writing.then(
      () => this.write(change),
      () => this.write(change),
    );
    writing = run.catch(() => undefined);
    return run;
  }

  private async write(change: Partial<Preferences>): Promise<Preferences> {
    const next = { ...(await this.get()) };
    if (typeof change.spendRewards === "boolean") next.spendRewards = change.spendRewards;
    if (typeof change.hideBalances === "boolean") next.hideBalances = change.hideBalances;
    if (isLockAfter(change.lockAfterMinutes)) next.lockAfterMinutes = change.lockAfterMinutes;
    if (isCurrency(change.currency)) next.currency = change.currency;
    if (typeof change.dappConnector === "boolean") next.dappConnector = change.dappConnector;
    if (typeof change.dappPassword === "boolean") next.dappPassword = change.dappPassword;
    if (isAccountIndex(change.dappAccount)) next.dappAccount = change.dappAccount;
    if (typeof change.lovejoinReturns === "boolean") next.lovejoinReturns = change.lovejoinReturns;
    if (typeof change.lovejoinCollateral === "boolean") next.lovejoinCollateral = change.lovejoinCollateral;
    if (isLovejoinDepth(change.lovejoinDepth)) next.lovejoinDepth = change.lovejoinDepth;
    if (isLovejoinDelay(change.lovejoinDelay)) next.lovejoinDelay = change.lovejoinDelay;
    if (isLovejoinWidth(change.lovejoinWidth)) next.lovejoinWidth = change.lovejoinWidth;
    if (typeof change.koiosOnly === "boolean") next.koiosOnly = change.koiosOnly;
    if (isPrivateCollateral(change.privateCollateral)) next.privateCollateral = change.privateCollateral;
    // One network's switch at a time, the other kept: each is only ever a boolean. Never on where Messages isn't open:
    // `get` read such a kept switch as off, and one asked on is written off.
    if (typeof change.messaging === "object" && change.messaging !== null) {
      const asked = change.messaging as unknown as Partial<Record<string, unknown>>;
      next.messaging = messagingSwitches(
        {
          preprod: typeof asked.preprod === "boolean" ? asked.preprod : next.messaging.preprod,
          mainnet: typeof asked.mainnet === "boolean" ? asked.mainnet : next.messaging.mainnet,
        },
        this.messagingNetworks,
      );
    }
    await this.local.set(LOCAL_PREFERENCES, next);
    return next;
  }

  /** How long the wallet stays unlocked without activity. */
  async lockAfterMs(): Promise<number> {
    return (await this.get()).lockAfterMinutes * 60_000;
  }
}
