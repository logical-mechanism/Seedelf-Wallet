// Reading the Cardano account: every UTxO under one of its payment keys,
// whatever the address's staking part. A base address, an enterprise address
// (no staking part), or our key paired with someone else's stake key: it's
// our money either way, and the wallet can spend it. What this wallet has
// already spent is left out (spent.ts), and each UTxO comes with its key's
// path for WebAssembly to sign (which checks the address's payment key
// against that path before signing).
//
// Which keys: the receive and change chains, walked with the gap limit over
// the addresses Koios lists under the account's stake key
// (`account_addresses`); then every payment key in that range is asked about
// by credential (`credential_utxos`). Two requests, one after the other, and a
// move-in, mint or send adds `epoch_params` alongside, and the chain's `tip`
// for its slot (`validUntil`).
//
// A public Lovejoin mix being sent pays each mix from the one before's change
// at the account and puts up its collateral (lovejoin.ts). Until it's all
// sent, that change is the chain's: it's left out here, so no payment spends
// it from under the chain, and no site connected to the account is offered
// it; neither is its collateral spent (spent.ts's reservations). A site that
// names it anyway is refused when it asks for a signature (dapp.ts).
//
// To spend, what the user locked and the collateral are left out
// (coin-control.ts); the collateral comes back on its own, for a mint. When
// the user spends staking rewards (preferences.ts), `account_info` is read
// alongside too, and the whole reward balance rides along, if the account's
// vote is delegated: Conway pays out nothing otherwise.

import { t } from "../i18n";
import type * as Wasm from "@seedelf/wasm";

import type { NetworkName } from "../networks";
import { discoverChain } from "./chain";
import { paymentOf, rewardAccountHex, withdrawingOf } from "./incoming";
import { heldSent } from "./sent-txs";
import type { CoinControlService } from "./coin-control";
import type { Koios, KoiosAccountInfo, KoiosUtxo } from "./koios";
import type { PreferencesService } from "./preferences";
import { outpoint, readFresh, reservedSet, spentSet, unspent } from "./spent";
import type { Area } from "./storage";
import { phrasePin, type Keys, type Wallet } from "./wallet";

export interface AccountDeps {
  wasm: typeof Wasm;
  wallet: Wallet;
  session: Area;
  koios: (network: NetworkName) => Koios;
  /** Waits between reads of a Koios backend that's behind (spent.ts); tests don't. */
  sleep?: (ms: number) => Promise<void>;
}

/** Where a payment key sits: chain (0 receive, 1 change) and index. */
export interface KeyPath {
  role: 0 | 1;
  index: number;
}

export type PathedUtxo = { utxo: KoiosUtxo } & KeyPath;

/**
 * A credential lookup matches the 28 bytes of a key or a script alike.
 * Count only outputs the requested payment keys control, whatever their
 * staking part. WebAssembly checks every input again before signing.
 */
export async function readKeyUtxos(wasm: typeof Wasm, koios: Koios, keys: string[]): Promise<KoiosUtxo[]> {
  const wanted = new Set(keys);
  return (await koios.credentialUtxos(keys)).filter((u) => {
    const payment = paymentOf(wasm, u.address);
    return payment && !payment.script && payment.hash === u.payment_cred && wanted.has(payment.hash);
  });
}

/** The account's keys in range, as discovery found them. */
export interface Account {
  stake: string;
  /** Each payment key hash (hex) in range, with its path. */
  paths: Map<string, KeyPath>;
  /** The base addresses in range, for Activity. */
  addresses: string[];
  /** How many of them have been used. */
  used: number;
  /** The ones used, receive chain first (the dApp connector's `getUsedAddresses`). */
  usedAddresses: string[];
}

/**
 * The receive and change chains, each walked from index 0 until 20
 * addresses in a row are unused. `used` is the set of addresses Koios lists
 * under the account's stake key.
 */
export function discoverAccount(keys: Keys, net: Wasm.Network, used: ReadonlySet<string>): Omit<Account, "stake"> {
  const receive = discoverChain(used, (i) => keys.cardano.receiveAddress(net, i));
  const change = discoverChain(used, (i) => keys.cardano.changeAddress(net, i));
  const paths = new Map<string, KeyPath>();
  receive.addresses.forEach((_, index) => paths.set(keys.cardano.paymentKeyHash(0, index), { role: 0, index }));
  change.addresses.forEach((_, index) => paths.set(keys.cardano.paymentKeyHash(1, index), { role: 1, index }));
  const addresses = [...receive.addresses, ...change.addresses];
  return { paths, addresses, used: receive.used + change.used, usedAddresses: addresses.filter((a) => used.has(a)) };
}

/**
 * The account's keys, and every unspent UTxO under them.
 *
 * `account`: which public account to read, when it isn't the one the wallet
 * is working on — the dApp connector reads the account **sites** use, which
 * is chosen once and doesn't follow the picker (dapp.ts, chunk 18).
 *
 * Every key it reads is one phrase's, `phrase` when the caller began under
 * one (`phrasePin`): the wallet removed and another phrase restored while
 * Koios answered ends the read, as a lock does, so Koios is never asked about
 * that phrase's keys beside this one's stake address (chunk 51, e4a#1).
 */
export async function readAccountUtxos(
  deps: AccountDeps,
  network: NetworkName,
  spent: ReadonlySet<string>,
  { account, phrase }: { account?: number; phrase?: string } = {},
): Promise<{ account: Account; utxos: PathedUtxo[] }> {
  const { wasm, wallet } = deps;
  const koios = deps.koios(network);
  const net = network === "mainnet" ? wasm.Network.Mainnet : wasm.Network.Preprod;
  const pin = phrasePin(phrase);
  const withAccount = <T,>(task: (keys: Keys) => T | Promise<T>): Promise<T> => {
    const pinned = (keys: Keys) => {
      pin(keys);
      return task(keys);
    };
    return account === undefined ? wallet.withKeys(pinned) : wallet.withAccount(account, pinned);
  };
  // Network calls happen outside withKeys, so they never hold up a lock.
  const [stake, reserved] = await withAccount(
    async ({ cardano }) => [cardano.stakeAddress(net), await reservedSet(deps.session, network, { sending: true })] as const,
  );
  const [found, rows] = await readFresh(
    spent,
    async () => {
      const used = await koios.accountAddresses(stake);
      const found = await withAccount((keys) => discoverAccount(keys, net, new Set(used)));
      return [found, await readKeyUtxos(wasm, koios, [...found.paths.keys()])] as const;
    },
    ([, rows]) => rows,
    deps.sleep,
  );
  const utxos = unspent(rows, spent).flatMap((utxo) => {
    const path = utxo.payment_cred ? found.paths.get(utxo.payment_cred) : undefined;
    return path && !reserved.inputs.has(outpoint(utxo)) ? [{ utxo, ...path }] : [];
  });
  return { account: { ...found, stake }, utxos };
}

/** Why the account has nothing to pay with: `held` from readAccount, `empty` for an empty account. */
export function nothingInAccount(held: number, empty: string): Error {
  return new Error(
    held
      ? t("worker.account.allLocked")
      : empty,
  );
}

export interface SpendingAccount {
  params: Record<string, unknown>;
  /** What may be spent: not locked, not the collateral. */
  utxos: PathedUtxo[];
  collateral?: PathedUtxo;
  /** How many UTxOs the account holds in all. */
  held: number;
  /** The stake key's standing, when it was read; undefined too when it was never registered. */
  stake?: KoiosAccountInfo;
  /** The rewards to withdraw along with the payment (lovelace), when the user spends them and can. */
  withdrawal?: string;
  /**
   * One of the wallet's own transactions on its way withdraws the rewards `stake` still reports: nothing built now
   * may withdraw them again, as the ledger takes one withdrawal of them (staking.ts).
   */
  rewardsOnTheWay?: boolean;
}

/**
 * To spend from the account (a move-in, an account-paid mint, a send, a
 * staking transaction): the UTxOs that may be spent, fresh, the collateral,
 * and the protocol parameters. The stake key is read too for `stake`, or
 * when the user spends rewards. `params`: the protocol parameters, when the
 * caller read them already for the same review (a pool's start, 1.6.0's
 * release review, 318-worker#3). `account`: that public account's, whichever
 * is active (Bring one back paid from the account it was pressed on; chunk
 * 51, r2time#1).
 */
export async function readAccount(
  deps: AccountDeps & { coins: CoinControlService; preferences?: PreferencesService },
  network: NetworkName,
  { stake: readStake = false, params: known, account }: { stake?: boolean; params?: Record<string, unknown>; account?: number } = {},
): Promise<SpendingAccount> {
  const { wasm, wallet } = deps;
  const net = network === "mainnet" ? wasm.Network.Mainnet : wasm.Network.Preprod;
  const [spent, stakeAddress, preferences, reserved, sent] = await Promise.all([
    wallet.withKeys(() => spentSet(deps.session)),
    account === undefined
      ? wallet.withKeys(({ cardano }) => cardano.stakeAddress(net))
      : wallet.withAccount(account, ({ cardano }) => cardano.stakeAddress(net)),
    deps.preferences?.get(),
    wallet.withKeys(() => reservedSet(deps.session, network, { sending: true })),
    wallet.withKeys(() => heldSent(deps.session, network)),
  ]);
  const spendRewards = preferences?.spendRewards ?? false;
  const koios = deps.koios(network);
  const [{ utxos }, params, stake] = await Promise.all([
    readAccountUtxos(deps, network, spent, account === undefined ? {} : { account }),
    known ?? koios.epochParams(),
    readStake || spendRewards ? koios.accountInfo(stakeAddress) : undefined,
  ]);
  // The wallet's own builds' reading: a chosen collateral WebAssembly can't put up counts as none here (chunk 51, e8b#1).
  const { spendable, collateral } = await deps.coins.account(network, utxos, account, true);
  // Not the rewards one of the wallet's own transactions on its way withdraws: Koios reports them until its block,
  // its change holds them, and only one withdrawal of them can land. Home's forms leave them out too (balances.ts,
  // blind test §9.1).
  // One whose change these fresh UTxOs list has landed, and taken the rewards with it: what Koios reports now is
  // new, and can be withdrawn. Kept as sent for as long as what it spent is held back, it held an epoch's new
  // rewards back for up to two hours, and had Withdraw and Stop staking say it wasn't confirmed (the fix round's
  // second review). Should account_info be behind the UTxOs, the withdrawal is refused at Send, nothing lost.
  const landed = new Set(utxos.map((p) => p.utxo.tx_hash));
  const taking = stake ? withdrawingOf(sent.filter((s) => !landed.has(s.txHash)), spent, rewardAccountHex(wasm, stakeAddress)) : 0n;
  const onTheWay = !!stake && taking > 0n && BigInt(stake.rewards_available) >= taking;
  const withdrawable =
    spendRewards && stake?.status === "registered" && stake.delegated_drep && BigInt(stake.rewards_available) > 0n && !onTheWay;
  return {
    params,
    // A mix being sent puts up its collateral, even one no longer the account's: it's never spent meanwhile.
    utxos: spendable.filter((p) => !reserved.collateral.has(outpoint(p.utxo))),
    collateral,
    held: utxos.length,
    stake,
    ...(withdrawable ? { withdrawal: stake.rewards_available } : {}),
    ...(onTheWay ? { rewardsOnTheWay: true } : {}),
  };
}

/** How long a transaction built from the account stays valid. */
export const VALID_FOR_MS = 2 * 60 * 60_000;

/**
 * The slot a transaction built from the account now stops being valid at,
 * two hours on: its `invalidHereafter`. Past it, one that never landed can't
 * land any more, so paying again can't pay twice. Two hours on by the
 * chain's clock, from its tip (a slot a second on both networks), not this
 * device's: one hours off would have it valid for hours more than Home says,
 * and payments held back as long (final review money-submit-5).
 */
export async function validUntil(koios: Koios): Promise<number> {
  return (await koios.tipSlot()) + VALID_FOR_MS / 1000;
}
