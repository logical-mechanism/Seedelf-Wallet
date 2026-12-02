// Create a seedelf. A mint links the seedelf to whatever pays for it
// (privacy.md, Known links), so there are two ways to pay:
//
// account  The Cardano account pays (the CLI's `create`, `build::account_mint`).
//          The default: minted before any move-in, the seedelf is linked to
//          the account openly, and money moved in afterwards looks like
//          paying anyone's seedelf. Its own UTxO is the collateral, and
//          WebAssembly signs it with the account's keys at review, like a
//          move-in; Send only submits.
// seedelf  A stealth mint from the Seedelf balance (the CLI's `util mint`,
//          `build::mint`). It only hides the payer when that balance came
//          from other people's Seedelf payments or a mix, so it takes a box
//          the wallet knows is mixed first, then received money, then any
//          other box, and what an earlier spend of its own left after those,
//          before money made private, when the sealed history says which that
//          is (privacy review §2.3; chunk 51, B15, l2rank#6).
//
// Both are built by script-spend.ts's draft → Ogmios → finish, and kept in
// session storage until Send: signed for the account, unsigned with its
// one-time key's seed for a stealth mint, which giveme.my witnesses at Send.

import { t } from "../i18n";
import type { NetworkName } from "../networks";
import { leftBy, madePrivate, merged, type HistoryClass } from "../shared/histories";
import type { MintSource, MintSummary, PendingTx, BuildStage } from "../shared/rpc";
import { nothingInAccount, readAccount, validUntil } from "./account";
import { CONTRACT_V1 } from "./balances";
import { mintedRegister, rememberMint, rememberRegister } from "./minted-by";
import { settleMaybeSent } from "./pending";
import { isPublicShort, privateShort } from "./short";
import { WalletLocked } from "./wallet";
import {
  changeHistory,
  keep,
  measure,
  measureLocally,
  nothingToSpend,
  ownRequest,
  ownSummary,
  ownTies,
  privateCollateral,
  readContract,
  send,
  spentHistories,
  type Kept,
  type OutRef,
  type OwnCollateral,
  type ScriptSpendDeps,
} from "./script-spend";

/** chrome.storage.session: the mint built last, until it's sent or replaced. */
export const SESSION_MINT = "seedelf.mint.built";

type MintResult = Omit<MintSummary, "network" | "label" | "inputs" | "from" | "histories"> & {
  txCbor: string;
  seed?: string;
  inputs: OutRef[];
  collateral?: unknown;
  /** A stealth mint's: the classes it spends together. */
  classesMixed?: string[];
};

export type MintDeps = ScriptSpendDeps;

export class MintService {
  constructor(private readonly deps: MintDeps) {}

  async build(
    network: NetworkName,
    label: string,
    from: MintSource,
    progress?: (stage: BuildStage) => void,
  ): Promise<MintSummary> {
    progress?.("checking");
    await settleMaybeSent(this.deps, network);
    return from === "account" ? this.buildFromAccount(network, label, progress) : this.buildStealth(network, label, progress);
  }

  private async buildFromAccount(
    network: NetworkName,
    label: string,
    progress?: (stage: BuildStage) => void,
  ): Promise<MintSummary> {
    const { wasm, wallet } = this.deps;
    progress?.("reading");
    const [{ params, utxos, collateral, held, withdrawal }, invalidHereafter] = await Promise.all([
      readAccount(this.deps, network),
      validUntil(this.deps.koios(network)),
    ]);
    // The draft Ogmios measures and the finish hold the same slot.
    const request = { network, params, label, utxos, collateral, withdrawal, invalidHereafter };
    if (request.utxos.length === 0) {
      throw nothingInAccount(held, t("worker.mint.accountEmpty"));
    }

    // Ogmios measures this draft, so it's a request out, not a local measure.
    progress?.("measuring");
    const finished = await measure<MintResult>(
      this.deps,
      network,
      request,
      (keys, r) => wasm.draftAccountMint(keys.cardano, keys.seedelf, r),
      (keys, r) => wasm.finishAccountMint(keys.cardano, keys.seedelf, r),
    ).catch((e: unknown) => {
      // Core's shortfall in the user's words, naming the public account (chunk 23's second review, PY-10).
      throw isPublicShort(e) ? new Error(t("worker.short.mint")) : e;
    });
    // Its Seedelf's ADA comes back into the private balance, when it's
    // removed there, as money the account paid: the account that paid it, so
    // a later spend doesn't co-spend it with another account's (chunk 18).
    const origin = madePrivate(await wallet.withKeys((keys) => keys.account));
    return this.keep(network, label, "account", finished, origin, undefined, request.invalidHereafter);
  }

  private async buildStealth(
    network: NetworkName,
    label: string,
    progress?: (stage: BuildStage) => void,
  ): Promise<MintSummary> {
    const { wasm } = this.deps;
    progress?.("reading");
    // Under giveme.my's collateral, or the account's where Settings has it (chunk 58).
    const own = await privateCollateral(this.deps, network);
    const { view, utxos, params, returning, waiting, classes } = await readContract(this.deps, network);
    const request = { network, params, label, utxos, classes, ...ownRequest(own) };
    if (request.utxos.length === 0) {
      throw nothingToSpend(
        this.deps,
        view,
        t("worker.mint.privateEmpty"),
        returning,
        waiting,
      );
    }

    progress?.("measuring");
    const finished = await measureLocally<MintResult>(this.deps, request, (keys, r) => wasm.buildMint(keys.seedelf, r)).catch(
      (e: unknown) => {
        throw privateShort(e);
      },
    );
    const histories = spentHistories(classes, finished.inputs, finished.classesMixed);
    // Its change, and its Seedelf, are tied to this mint in the open: the next stealth mint or a funding takes money
    // others paid before them (chunk 51, money#2, own#1; the owner's answer 2 to B15).
    // The account's collateral beside it ties the account too (chunk 58).
    const origin = merged([changeHistory(classes, finished.inputs), leftBy(finished.txHash), ...ownTies(own)]);
    return this.keep(network, label, "seedelf", finished, origin, histories, undefined, own);
  }

  /**
   * `origin`: the history of what it leaves in the private balance; `histories`: a stealth mint's inputs'; `own`: the
   * account's collateral a stealth mint put up, which Send signs for.
   */
  private async keep(
    network: NetworkName,
    label: string,
    from: MintSource,
    finished: MintResult,
    origin: HistoryClass,
    histories?: HistoryClass[],
    invalidHereafter?: number,
    own?: OwnCollateral,
  ): Promise<MintSummary> {
    const { txCbor, seed, inputs, collateral: _collateral, classesMixed: _mixed, ...rest } = finished;
    const summary: MintSummary = {
      ...rest,
      network,
      label,
      from,
      inputs: inputs.length,
      ...(histories ? { histories } : {}),
      ...ownSummary(own),
    };
    await keep(this.deps, SESSION_MINT, { ...summary, txCbor, seed, invalidHereafter, origin, ...(own ? { own } : {}) });
    return summary;
  }

  /**
   * For a stealth mint, giveme.my first witnesses the collateral; an
   * account-paid one was signed at review. The register the transaction puts
   * the Seedelf under is kept first, sealed, read from its own bytes: the one
   * pair Seedelf Messaging shows as made here (minted-by.ts `mintedAt`, the
   * 1.10.0 gate's W8), listed only once its own switch is turned on (the 55h
   * gate's W8). Then who paid, whether or not the pair could be kept (56e),
   * naming the public account when one did, so removing the Seedelf defaults
   * to that side and warns if the wallet has since moved to another account
   * (minted-by.ts).
   */
  async submit(network: NetworkName, txHash: string): Promise<PendingTx> {
    const { wallet, session, store } = this.deps;
    const [built, account] = await wallet.withKeys(
      async (keys) => [await session.get<MintSummary & Pick<Kept, "account" | "txCbor">>(SESSION_MINT), keys.account] as const,
    );
    if (built?.txHash === txHash && built.network === network) {
      // In the wallet's queue: a decoding that traps locks the wallet, as every WebAssembly call does.
      const register = await wallet
        .withKeys(() => mintedRegister(this.deps.wasm, network, built.txCbor, CONTRACT_V1.seedelfPolicyId, built.tokenName))
        .catch((e: unknown) => {
          if (e instanceof WalletLocked) throw e;
          return undefined;
        });
      // A pair that couldn't be written (its record won't open, the browser refused the write) leaves that Seedelf
      // shown in Messages as one this browser didn't make, until Messages' one adoption takes it from the kept view
      // (messaging.ts `adopt`), and off either way, as every Seedelf is until its own switch is turned on (the 55h
      // gate's W8). The mint goes on.
      if (register !== undefined) {
        await rememberRegister(store, network, built.tokenName, register).catch((e: unknown) => {
          if (e instanceof WalletLocked) throw e;
        });
      }
      // Who paid, whatever the pair's write did (chunk 54's *Before Messages opens on mainnet*; 56e), so Remove defaults
      // to that side. Messages may then adopt it as one this browser made, which it is: since W8 that takes no first
      // message and shows nothing by itself. The account its review was built and signed on, which another window may
      // have switched from since, as Send's own records have it (pending.ts writeAhead); with none kept, the one active
      // now.
      await rememberMint(store, network, built.tokenName, built.from, built.account ?? account);
    }
    return send(this.deps, network, txHash, SESSION_MINT, "mint", "seedelf");
  }
}
