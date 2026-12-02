// Service worker entry. Listeners are registered synchronously, before any
// await, so the event that woke the worker is never lost.

import { enabledNetworks, NETWORKS, relayOrigin } from "../networks";
// The engine alone: `../i18n` is the screens' half too, React and all.
import { startI18n, t } from "../i18n/core";
import { APIError, DAPP_ORIGINS, DAPP_PORT, isDappMethod, type DappAnswer, type DappCall } from "../shared/dapp";
import { applyOpenIn, readOpenIn, showWalletTab } from "../shared/open-in";
import { LOCAL_LANGUAGE } from "../shared/preferences";
import { DAPP_CHANGED, MESSAGING_CHANGED, STATE_CHANGED, type BuildStage, type Message } from "../shared/rpc";
import { ActivityService } from "./activity";
import { BalanceService } from "./balances";
import { CoinControlService } from "./coin-control";
import { Collateral } from "./collateral";
import { applyConnector, reachOpenPages } from "./connector";
import { CONTRACT_V1 } from "./balances";
import { registerOf, seedelfTokenOf } from "./chain";
import { ContactsService } from "./contacts";
import { keptContractView, readContractView } from "./contract-scan";
import { MessagingService, revealedRegistersFrom, seedelfRegisterFrom } from "./messaging";
import { RelayClient } from "./relay";
import { answerSite, DappError, DappService, SITE_TRAPPED, type DappSession } from "./dapp";
import { approvalWindow } from "./dapp-window";
import { handle, type Context } from "./handlers";
import { chainClient, DataParts } from "./data-layer";
import { GivemeNotHere, GivemeStatusService } from "./giveme-status";
import { privateIndexClient } from "./private-index";
import { excludedProtocols, Minswap } from "./minswap";
import { MintService } from "./mint";
import { MoveInService } from "./move-in";
import { PartsService } from "./parts";
import { PendingService } from "./pending";
import { AccountsService, activeAccount } from "./accounts";
import { LOCAL_NETWORK, NetworkChoice, PreferencesService } from "./preferences";
import { NftImageService } from "./nft-image";
import { PriceService } from "./prices";
import { runNetworks, type Runner } from "./runs";
import { PrivateStore } from "./private-store";
import { SendService } from "./send";
import { SessionService } from "./sessions";
import { StakingService } from "./staking";
import { TransferService } from "./transfer";
import { WithdrawService } from "./withdraw";
import { LovejoinService } from "./lovejoin";
import { LovejoinLaunchService } from "./lovejoin-launch";
import { PoolDiscovery, serviceDeps } from "./lovejoin-pools";
import { chromeArea } from "./storage";
import { guardedConnector, keepStorageFromSites } from "./storage-access";
import { serveUi } from "./ui-port";
import { hasEntropy, noteStart, stackScrub, Wallet, WalletLocked, WASM_BROKEN } from "./wallet";
import { freshWasm, isTrap, loadWasm } from "./wasm";
import { renewWasm } from "./wasm";

const extensionOrigin = chrome.runtime.getURL("");

// The worker speaks the user's language, as the pages do (i18n/core.ts): the
// one stored, else the system's, and each change a page makes after. What it
// says goes out as finished words (ui-port.ts, the connector's window, what a
// session records), so every path that says anything waits for this first:
// getContext, which each request, each site's call and the sessions alarm go
// through. A site hears English whatever the language (dapp.ts `Words`).
const language = startI18n().catch(() => undefined);

// Storage is kept from content scripts at every start (storage-access.ts).
// Where Chrome won't do it for local storage, the dApp connector stays off.
const storageProtected = keepStorageFromSites(chrome.storage);
const connector = guardedConnector(storageProtected, applyConnector);

// A closed browser, or the extension's update, wiped what the wallet
// remembered of its sends unseen: one before the worker's first start since
// may have been as late as then (wallet.ts noteStart, independent review M10).
void noteStart(chromeArea(chrome.storage.session), Date.now()).catch(() => undefined);

const AUTO_LOCK_ALARM = "seedelf.auto-lock";
/** Wakes a swap that runs itself (sessions.ts), a chain being sent, and Lovejoin boxes waiting to come back, every minute while the wallet is unlocked. */
const SESSIONS_ALARM = "seedelf.sessions";

// Worker timers don't survive restarts, so auto-lock runs off an alarm that
// checks the last activity once a minute.
const autoLock = {
  start: () => chrome.alarms.create(AUTO_LOCK_ALARM, { periodInMinutes: 1 }),
  stop: async () => {
    await chrome.alarms.clear(AUTO_LOCK_ALARM);
  },
};

// Chrome 116's shortest period is a minute. Asking again doesn't restart the
// clock: an alarm that's there is left alone. Each start is counted, so a run
// never stops what was started while it went on (runs.ts).
let sessionsStarts = 0;
const sessionsAlarm = {
  start: async () => {
    sessionsStarts++;
    if (!(await chrome.alarms.get(SESSIONS_ALARM))) await chrome.alarms.create(SESSIONS_ALARM, { periodInMinutes: 1 });
  },
  stop: async () => {
    await chrome.alarms.clear(SESSIONS_ALARM);
  },
  starts: () => sessionsStarts,
};

/** Seedelf Messaging's reads of the relay (messaging.ts): every minute while a network's switch is on and the wallet is unlocked. */
const MESSAGING_ALARM = "seedelf.messaging";
const messagingAlarm = {
  start: async () => {
    if (!(await chrome.alarms.get(MESSAGING_ALARM))) await chrome.alarms.create(MESSAGING_ALARM, { periodInMinutes: 1 });
  },
  stop: async () => {
    await chrome.alarms.clear(MESSAGING_ALARM);
  },
};

/** A run nothing waits for, as an alarm's: WebAssembly that trapped under it locks the wallet (runs.ts). */
const lockOnTrap = (ctx: Pick<Worker, "wallet">) => async (e: unknown) => {
  if (isTrap(e)) await ctx.wallet.trapped().catch(() => undefined);
};

/**
 * The worker's services. The network isn't one of them: each request is on
 * the network the user has chosen as it comes in (`answerUi`), and the
 * background runs go through every network the build has.
 */
type Worker = Omit<Context, "network">;

/** The run going on, if one is, and whether another is asked for after it (the unlock's, if any asked for one). */
let running: Promise<void> | undefined;
let asked: { unlock: boolean } | undefined;

/**
 * One run of runSessionsNow at a time: the alarm and an unlock can both ask
 * while one goes on (a chain pumps for up to a block), and two at once would
 * send two withdraws seconds apart. Asked during a run, it runs once more
 * after it.
 */
function runSessions(ctx: Runner, unlock = false): Promise<void> {
  if (running) {
    asked = { unlock: unlock || !!asked?.unlock };
    return running;
  }
  running = (async () => {
    try {
      await runSessionsNow(ctx, unlock);
      while (asked) {
        const next = asked;
        asked = undefined;
        await runSessionsNow(ctx, next.unlock);
      }
    } finally {
      running = undefined;
    }
  })();
  return running;
}

/** The next step of everything that runs itself, on every network (runs.ts); `unlock`: the run as the wallet unlocks, which sends nothing. */
function runSessionsNow(ctx: Runner, unlock = false): Promise<void> {
  return runNetworks(ctx, sessionsAlarm, unlock);
}

let context: Promise<Worker> | undefined;

// No page open means nobody is listening; that's fine.
const broadcast = (message: object) => void chrome.runtime.sendMessage(message).catch(() => undefined);

function getContext(): Promise<Worker> {
  if (context) return context;
  // The language first, so a worker whose WebAssembly won't load says so in
  // the user's words too (wasm.ts). It was asked for as the worker started,
  // so by now it's there, or a storage read away.
  context = language.then(() => Promise.all([loadWasm(), storageProtected])).then(([wasm, protectedStorage]) => {
    const session = chromeArea(chrome.storage.session);
    const local = chromeArea(chrome.storage.local);
    const preferences = new PreferencesService(local);
    const networks = enabledNetworks(__MAINNET_ENABLED__);
    // The user's choice, read for each request and each site's call (Settings switches it).
    const networkChoice = new NetworkChoice(local, networks);
    let worker: Worker | undefined;
    let dapp: DappService | undefined;
    let messaging: MessagingService | undefined;
    const wallet = new Wallet({
      wasm,
      local,
      session,
      now: Date.now,
      autoLock,
      lockAfterMs: () => preferences.lockAfterMs(),
      // Which public account to derive, read at every key use: a switch
      // writes the choice and the next use follows it (accounts.ts).
      activeAccount: () => activeAccount(local),
      fresh: freshWasm,
      // A lock's scrub of WebAssembly's stack, after its keys are freed (wallet.ts `free`).
      scrub: stackScrub(wasm),
      // Then the instance itself: a fresh one in its place, the old one's memory zeroed (wasm.ts).
      renew: renewWasm,
      changed: () => {
        broadcast(STATE_CHANGED);
        // Sites waiting for an unlock go on. A swap that runs itself, and
        // Lovejoin's boxes due back, go on a few minutes in: nothing goes out
        // the moment the wallet unlocks (runs.ts, privacy review §3.1).
        void dapp?.stateChanged();
        if (worker) void runSessions(worker, true).catch(() => undefined);
        // Messages: read at unlock where a switch is on; the alarm stops at a lock (messaging.ts syncAll).
        if (worker) void messaging?.syncAll(networks).catch(lockOnTrap(worker));
      },
    });
    // Mainnet reads the wallet's own data layer first where the build has one, each part falling back to Koios on
    // its own, and the Koios-only switch read at each request (data-layer.ts). Every request to Koios waits its turn
    // under its public-tier limit, whatever the network.
    const dataParts = new DataParts(session);
    const dataDeps = { koiosOnly: async () => (await preferences.get()).koiosOnly, parts: dataParts };
    const koios = chainClient(dataDeps);
    // The contract and Lovejoin's pool from the private index, its own part (private-index.ts).
    const index = privateIndexClient(dataDeps);
    const store = new PrivateStore({ wallet, local });
    const accounts = new AccountsService({ wasm, wallet, store, local, session, koios, now: Date.now });
    const prices = new PriceService({ session, local, preferences, now: Date.now });
    const nftImages = new NftImageService({ koios });
    // Every Lovejoin pool's mix box names what the account did there (chunk 34): read from the service made below.
    const activity = new ActivityService({ wasm, wallet, session, store, koios, local, mixBoxes: (n) => lovejoin.mixBoxes(n) });
    const contacts = new ContactsService({ wasm, store });
    const coins = new CoinControlService({ wallet, session, store, now: Date.now, activity, activeAccount: () => activeAccount(local) });
    const balances = new BalanceService({ wasm, wallet, session, local, koios, index, now: Date.now, activity, coins, store });
    const moveIn = new MoveInService({ wasm, wallet, session, koios, index, now: Date.now, activity, coins, preferences, store });
    // giveme.my's 451s, heard by every collateral request, for Settings → Collateral's line (giveme-status.ts).
    const givemeNotHere = new GivemeNotHere(session);
    const collateral = (network: keyof typeof NETWORKS) =>
      new Collateral(NETWORKS[network].collateral, undefined, (heard) => givemeNotHere.heard(network, heard));
    const giveme = new GivemeStatusService({ preferences, notHere: givemeNotHere });
    const spends = {
      wasm,
      wallet,
      session,
      koios,
      index,
      collateral,
      now: Date.now,
      activity,
      coins,
      preferences,
      store,
      // So paying your own public account from Seedelf is flagged whichever
      // account it is, not only the active one (destination.ts).
      knownAccounts: () => accounts.known().then((all) => all.map((a) => a.index)),
      // A maybe-sent mix from the public account can be settled by whichever flow looks first (settleMaybeSent), not
      // only Home's watch: each tells Lovejoin it landed (the merged fixes' review, MERGED-5).
      depositLanded: (n: keyof typeof NETWORKS, txHash: string) => lovejoin.landedDeposit(n, txHash),
    };
    const mint = new MintService(spends);
    const transfer = new TransferService(spends);
    // A Remove sent withdraws the Seedelf's certificates from Messages' list (chunk 55, X-M3).
    const withdraw = new WithdrawService({ ...spends, seedelfRemoved: (n, name, register) => messaging?.seedelfRemoved(n, name, register) ?? Promise.resolve() });
    const send = new SendService(spends);
    const staking = new StakingService({ ...spends, local });
    // Home's watch tells Lovejoin a mix from the public account it saw land: a Bootstrap's then never counts as never
    // landed (the merged fixes' review, MERGED-5).
    const pending = new PendingService({
      wallet,
      session,
      koios,
      index,
      now: Date.now,
      activity,
      store,
      alarm: sessionsAlarm,
      depositLanded: (n, txHash) => lovejoin.landedDeposit(n, txHash),
    });
    const minswap = (network: keyof typeof NETWORKS) =>
      new Minswap(NETWORKS[network].swaps, undefined, excludedProtocols(network));
    // Lovejoin's token pools: the data layer's list at each pool read, Koios's holder as the Lovejoin page opens
    // (chunk 34's 34c), and, at most every five minutes while this worker runs (the throttle is this instance's, in
    // memory), where a return, a review or a funding asks for the 5 ₳ pool and none is kept, and at Settings' Bring
    // every box back asked with no pool named, whatever is kept (serviceDeps' lookSoon; 1.8.0's release review, O1;
    // 1.8.0's review of its fixes, r2-worker#3 and r2-critic#2).
    const discovery = new PoolDiscovery({ local, wasm, koios, index, now: Date.now });
    // No box is withdrawn while a chain mixing them again may still spend it.
    const lovejoin: LovejoinService = new LovejoinService({
      ...spends,
      store,
      preferences,
      mixingAgain: (n) => sessions.mixingAgain(n),
      // The session indexes whose one-time accounts' deposits are the phrase's own (chunk 51, e1a#1).
      sessionIndices: (n) => sessions.indices(n),
      // The accounts a session's fundings' collateral tied it to (chunk 58).
      sessionTies: (n) => sessions.ties(n),
      alarm: sessionsAlarm,
      // The pools handed over, each copy named one, and the copies a pool read reads once (lovejoin-pools.ts; the
      // merged fixes' review, MERGED-1).
      ...serviceDeps(discovery),
      lookForPools: (n) => discovery.look(n),
      // The hub's facts of each pool (chunk 34's 34f): its launch, and the data layer's crowds. No request.
      // Every kept pool's launch: a copy the sealed schedule reads is no pool discovery hands over (R2-4).
      facts: async (n) => ({
        launches: await discovery.launches(n),
        crowds: discovery.crowdsOf(n),
      }),
    });
    const sessions = new SessionService({ ...spends, store, minswap, alarm: sessionsAlarm, lovejoin });
    // Seedelf Messaging (chunk 54's 54e): its relay on the data layer's server, a pool per network.
    messaging = new MessagingService({
      wasm,
      wallet,
      store,
      local,
      session,
      preferences,
      relay: (n) => new RelayClient({ origin: relayOrigin(n, __DATA_ORIGIN__), pool: NETWORKS[n].relay.pool }),
      // The Seedelfs under the key in the view the last reading kept, with no request (undefined: none kept); or, `read`,
      // in what's new in the contract read now. `admit`: the kept view's turn in the wallet's queue, as Messages' gate has it.
      ownSeedelfs: async (n, read, admit) =>
        (read ? await readContractView(spends, n) : await wallet.withKeys(() => keptContractView(session, n), admit))?.owned.flatMap((utxo) => {
          const name = seedelfTokenOf(utxo, CONTRACT_V1.seedelfPolicyId);
          const register = name ? registerOf(utxo) : undefined;
          return name && register ? [{ name, register }] : [];
        }),
      // Writing first reads the contract now, as Send's build does for a Seedelf it pays (reactions#7).
      seedelfRegister: seedelfRegisterFrom((n) => readContractView(spends, n)),
      // Reveals' Seedelfs, as pay-by-name finds one, in the contract read now when the user asks: the whole of it, so
      // nothing names the one looked for, and in full on Koios, never a view kept from before a Seedelf moved.
      revealedRegisters: revealedRegistersFrom((n, options) => readContractView(spends, n, options)),
      // Which other networks' Messages the overview says are on: those this build syncs.
      networks,
      // The device's clock, for what runs on it; every wait kept in memory runs on performance.now() (W14).
      now: Date.now,
      // What the whole area holds, Chrome's own count: Messages leaves its reserve free for payments (W11).
      bytesInUse: () => chrome.storage.local.getBytesInUse(null),
      // What one key holds, the same count with no value read: the rooms' sizes (the 1.10.0 gate's round 5).
      bytesOf: (key) => chrome.storage.local.getBytesInUse(key),
      // The ticks the worker expects, by Chrome's own schedule (the 1.10.0 gate's round 5): Messages' alarm, whose run
      // reads the relay, and the sessions' alarm, whose run reads the data layer, on mainnet the relay's own server.
      // Messages' background work keeps off both, and off each open page's poll.
      ticks: async () => {
        const [messages, runs] = await Promise.all([chrome.alarms.get(MESSAGING_ALARM), chrome.alarms.get(SESSIONS_ALARM)]);
        return [...(messages ? [{ at: messages.scheduledTime, lane: true }] : []), ...(runs ? [{ at: runs.scheduledTime, lane: false }] : [])];
      },
      // Chrome's pattern for a bounded task ("Keep a service worker alive until a long-running operation is
      // finished"): any call to Chrome resets the idle timer, which would otherwise stop the worker partway through a
      // post's or a first message's work, lost with it. Messages calls it between that work's slices, at most every
      // 10 s, and only while the work is still wanted (messaging.ts `solve`): no timer of its own, so it ends with the
      // solve, at a lock and at Remove wallet, and for a post's work at the switch turned off too (a first message's
      // work asks only that the wallet is still unlocked). The continuous keep-alive is another thing, and not used
      // (below).
      keepAlive: () => chrome.runtime.getPlatformInfo().then(() => undefined),
      changed: (n) => broadcast({ ...MESSAGING_CHANGED, network: n }),
      alarm: messagingAlarm,
    });
    // A payment's parts that wait for the one before to be in a block; a session's funding is told when they won't all
    // go, and asked before each goes whether it still may.
    const parts = new PartsService({
      ...spends,
      stopped: (n, w) => sessions.partsStopped(n, w),
      mayGo: (n, w) => sessions.partsMayGo(n, w),
    });
    // Starting a pool, from either side (chunk 34's 34d): what's shown already is discovery's.
    const launch = new LovejoinLaunchService({ ...spends, lovejoin, discovery });
    dapp = new DappService({
      ...spends,
      preferences,
      store,
      sessions,
      lovejoin,
      network: () => networkChoice.get(),
      activeAccount: () => activeAccount(local),
      window: approvalWindow,
      changed: () => broadcast(DAPP_CHANGED),
    });
    worker = {
      wasm,
      wallet,
      session,
      balances,
      moveIn,
      mint,
      transfer,
      withdraw,
      send,
      pending,
      parts,
      contacts,
      messaging,
      activity,
      coins,
      staking,
      preferences,
      prices,
      nftImages,
      accounts,
      dapp,
      sessions,
      lovejoin,
      launch,
      connector,
      reachOpenPages,
      ...(protectedStorage ? {} : { connectorBlocked: "storage" as const }),
      version: __VERSION__,
      networks,
      networkChoice,
      dataParts,
      giveme,
    };
    return worker;
  });
  // Don't keep a failed start (the WASM didn't load): the next request tries again.
  context.catch(() => (context = undefined));
  return context;
}

// The toolbar button, when the wallet opens in a tab (a side panel opens
// without the worker): bring back the wallet's tab if one is open, or open one.
chrome.action.onClicked.addListener(() => void showWalletTab());

// Chrome keeps what the button does, and the dApp connector's scripts, but
// both are set again whenever the extension starts, in case they weren't (an
// update, a profile copied over). Neither needs the wallet unlocked.
const preferences = () => new PreferencesService(chromeArea(chrome.storage.local)).get();
const applyKept = () => {
  void readOpenIn().then(applyOpenIn).catch(() => undefined);
  void preferences()
    .then((p) => connector(p.dappConnector))
    .catch(() => undefined);
};
chrome.runtime.onInstalled.addListener(applyKept);
chrome.runtime.onStartup.addListener(applyKept);

// This worker is never kept alive. Chrome stops it about 30 seconds after its last activity, the wallet still
// unlocked, and the minute's alarm, or a page, starts it again: a restarted worker finds the unlock in session storage
// and derives the keys again (wallet.ts). So what must outlive a stop belongs in storage, never in memory alone.
// Chrome allows a continuous keep-alive on managed enterprise or education devices only ("It is not allowed in other
// cases and the Chrome extension team reserves the right to take action against those extensions in the future", its
// guide to service workers): no timer here calls an extension API to reset the idle timer, and none may come back
// (tests/worker-messaging-wiring.test.ts holds it). The one call that does reset it is `keepAlive` above, the same
// guide's pattern for one long operation, made by that operation alone.

// The network changed (Settings' switch, or a test harness before the wallet
// starts): every open page follows, and what sites were asking on the network
// the wallet left is declined. Local storage's own event: session storage's,
// which carries the entropy, never reaches this listener.
chrome.storage.local.onChanged.addListener((changes) => {
  // The language a page chose. core.ts follows it once it has started; one
  // chosen while it was still reading the last is caught here, where Chrome
  // hands every change (a listener added after an await may miss one).
  if (LOCAL_LANGUAGE in changes) void language.then(startI18n).catch(() => undefined);
  if (!(LOCAL_NETWORK in changes)) return;
  broadcast(STATE_CHANGED);
  void context?.then((ctx) => ctx.dapp.networkChanged()).catch(() => undefined);
});

// The user took the wallet's access to sites away in Chrome's own settings:
// the connector is off, and nothing a site asked for waits on it.
chrome.permissions.onRemoved.addListener((removed) => {
  if (!removed.origins?.some((o) => DAPP_ORIGINS.includes(o))) return;
  void context?.then((ctx) => ctx.dapp.connectorOff()).catch(() => undefined);
  void new PreferencesService(chromeArea(chrome.storage.local))
    .set({ dappConnector: false })
    .then(() => applyConnector(false))
    .catch(() => undefined);
});

// A site's page (the connector's bridge, shared/dapp.ts). Its origin is
// Chrome's word for it, never the page's: a top frame on https, or on
// localhost for a dApp in development.
function dappSession(sender: chrome.runtime.MessageSender | undefined): DappSession | undefined {
  if (sender?.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 || !sender.origin) return undefined;
  const url = new URL(sender.origin);
  const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return undefined;
  return { id: crypto.randomUUID(), origin: sender.origin, title: sender.tab.title };
}

/**
 * A request from one of the wallet's pages. WebAssembly that traps under it
 * outside the wallet's queue locks the wallet, as a trap inside does.
 */
async function answerUi(message: Message, report: (stage: BuildStage) => void): Promise<unknown> {
  const worker = await getContext();
  // On the network the user has chosen as it comes in: a switch needs no restart.
  const ctx: Context = { ...worker, network: await worker.networkChoice.get(), progress: report };
  try {
    return await handle(message, ctx);
  } catch (e) {
    if (!isTrap(e)) throw e;
    await ctx.wallet.trapped();
    throw new WalletLocked(WASM_BROKEN());
  }
}

chrome.runtime.onConnect.addListener((port) => {
  // The wallet's own pages ask on ports of their own (ui-port.ts).
  if (serveUi(port, extensionOrigin, answerUi)) return;
  if (port.name !== DAPP_PORT) return;
  const session = dappSession(port.sender);
  if (!session) {
    port.disconnect();
    return;
  }
  let open = true;
  const answer = (a: DappAnswer) => {
    if (!open) return;
    try {
      port.postMessage(a);
    } catch {
      // The page went away as it was answered.
    }
  };
  port.onMessage.addListener((call: Partial<DappCall> & { ping?: boolean }) => {
    // Pings only keep the worker running while a prompt waits.
    if (call.ping || typeof call.id !== "string") return;
    const id = call.id;
    if (!isDappMethod(call.method) || !Array.isArray(call.args)) {
      // In English, as everything a site hears (dapp.ts `Words`): it needs no language, nor anything else started.
      answer({ id, error: { code: APIError.InvalidRequest, info: t("dapp.unknownMethod", { lng: "en" }) } });
      return;
    }
    const method = call.method;
    const args = call.args;
    getContext()
      // A trap under it locks the wallet, as one under answerUi does (dapp.ts).
      .then((ctx) => answerSite(ctx.dapp, ctx.wallet, session, method, args))
      .then(
        (value) => answer({ id, value }),
        (e: unknown) =>
          answer({
            id,
            // Anything else's words may be in the user's language (Koios's, the lock's): the site hears only that it
            // wasn't answered, in English, as everything it hears.
            error: e instanceof DappError ? e.failure : { code: APIError.InternalError, info: SITE_TRAPPED("en") },
          }),
      );
  });
  port.onDisconnect.addListener(() => {
    open = false;
    void context?.then((ctx) => ctx.dapp.gone(session)).catch(() => undefined);
  });
});

// The connector's window closed: whatever sites were waiting for is
// declined. Only a running worker has anything waiting.
chrome.windows.onRemoved.addListener(() => {
  void context?.then((ctx) => ctx.dapp.windowClosed()).catch(() => undefined);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === MESSAGING_ALARM) {
    // The alarm's own run, said so: it alone serves the alarm's tick for Messages' gate (messaging.ts `live`).
    void getContext()
      .then((ctx) => ctx.messaging.syncAll(ctx.networks, { alarm: true }).catch(lockOnTrap(ctx)))
      .catch(() => undefined);
    return;
  }
  if (alarm.name === SESSIONS_ALARM) {
    void getContext()
      .then(runSessions)
      .catch(() => undefined);
    return;
  }
  if (alarm.name !== AUTO_LOCK_ALARM) return;
  // Reading the state applies auto-lock once the user has been idle too long.
  // Already locked (a browser restart keeps the alarm but not the entropy),
  // the alarm just stops, without starting WebAssembly. A worker that can't
  // start says why on the next request, not here.
  void (async () => {
    if (!(await hasEntropy(chromeArea(chrome.storage.session)))) return autoLock.stop();
    await (await getContext()).wallet.state();
  })().catch(() => undefined);
});
