// Test doubles for the Chrome APIs the wallet uses.
import { readFileSync } from "node:fs";

import * as wasm from "@seedelf/wasm";

import { ActivityService } from "../src/background/activity";
import { BalanceService } from "../src/background/balances";
import { CoinControlService } from "../src/background/coin-control";
import { Collateral } from "../src/background/collateral";
import { ContactsService } from "../src/background/contacts";
import { DappService, type ApprovalWindow } from "../src/background/dapp";
import { DataParts } from "../src/background/data-layer";
import { Minswap, type Estimate } from "../src/background/minswap";
import { MintService } from "../src/background/mint";
import { MoveInService } from "../src/background/move-in";
import {
  Koios,
  type FetchLike,
  type KoiosAccountInfo,
  type KoiosDrepInfo,
  type KoiosDrepName,
  type KoiosDrepProfile,
  type KoiosDrepStanding,
  type KoiosProposal,
  type KoiosVote,
  type KoiosPool,
  type KoiosPoolInfo,
  type KoiosPoolEpoch,
  type KoiosAccountUpdate,
  type KoiosReward,
  type KoiosTxInfo,
  type KoiosUtxo,
} from "../src/background/koios";
import { PendingService } from "../src/background/pending";
import { NetworkChoice, PreferencesService } from "../src/background/preferences";
import { NftImageService } from "../src/background/nft-image";
import { PriceService } from "../src/background/prices";
import { SendService } from "../src/background/send";
import { LovejoinService, type PoolRef } from "../src/background/lovejoin";
import { LovejoinLaunchService } from "../src/background/lovejoin-launch";
import { SessionService } from "../src/background/sessions";
import { StakingService } from "../src/background/staking";
import { AccountsService, activeAccount } from "../src/background/accounts";
import { PrivateStore } from "../src/background/private-store";
import { MessagingService } from "../src/background/messaging";
import { fakeRelay } from "./fake-relay";
import { TransferService } from "../src/background/transfer";
import { WithdrawService } from "../src/background/withdraw";
import type { Area } from "../src/background/storage";
import type { SwapAsk } from "../src/shared/rpc";
import { NETWORKS, type NetworkName } from "../src/networks";
import { bech32, bech32Bytes } from "./fixtures/bech32";
import { txIdOf } from "./fixtures/cbor";
import { asAsked } from "./fixtures/minswap-echo";
import { ORDER_DATUM, ORDER_DATUM_HASH } from "./fixtures/swap-tx";
import { Wallet, type WalletDeps } from "../src/background/wallet";

/** An in-memory chrome.storage area. Values go through JSON, as Chrome's do. */
export type MemoryArea = Area & { data: Map<string, unknown> };

export function memoryArea(): MemoryArea {
  const data = new Map<string, unknown>();
  return {
    data,
    async get<T>(key: string) {
      const raw = data.get(key);
      return raw === undefined ? undefined : (JSON.parse(raw as string) as T);
    },
    async set(key, value) {
      data.set(key, JSON.stringify(value));
    },
    async remove(...keys) {
      for (const k of keys) data.delete(k);
    },
    async clear() {
      data.clear();
    },
    async keys(prefix: string) {
      return [...data.keys()].filter((k) => k.startsWith(prefix));
    },
  };
}

let wasmReady = false;

/** The real WebAssembly module, built by ../wasm/build.sh. */
export function loadTestWasm(): typeof wasm {
  if (!wasmReady) {
    wasm.initSync({ module: readFileSync(new URL("../../wasm/pkg/seedelf_wasm_bg.wasm", import.meta.url)) });
    wasmReady = true;
  }
  return wasm;
}

/** A wallet over fake storage and a controllable clock. */
export function testWallet(shared?: {
  local?: MemoryArea;
  session?: MemoryArea;
  clock?: { now: number };
  /** The networks whose messaging key the wallet derives at unlock (wallet.ts `messagingNetworks`): Messages' own otherwise. */
  messagingNetworks?: readonly NetworkName[];
}) {
  const local = shared?.local ?? memoryArea();
  const session = shared?.session ?? memoryArea();
  const clock = shared?.clock ?? { now: 1_800_000_000_000 };
  const events = { changed: 0, alarm: "stopped" as "started" | "stopped" };
  const deps: WalletDeps = {
    wasm: loadTestWasm(),
    local,
    session,
    now: () => clock.now,
    autoLock: {
      start: async () => void (events.alarm = "started"),
      stop: async () => void (events.alarm = "stopped"),
    },
    changed: () => void events.changed++,
    // As the worker wires it (sw.ts): the account to derive is read at every
    // key use, so a test that switches sees the next one re-derive.
    activeAccount: () => activeAccount(local),
    ...(shared?.messagingNetworks ? { messagingNetworks: shared.messagingNetworks } : {}),
  };
  return { wallet: new Wallet(deps), local, session, clock, events };
}

/** Moves the clock on by `ms` with the user busy all along, so the wallet doesn't lock itself. */
export async function busyFor(t: { clock: { now: number }; wallet: Wallet }, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 10 * 60_000) {
    t.clock.now += Math.min(left, 10 * 60_000);
    await t.wallet.touch();
  }
}

export const vectors = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../seedelf-crypto/tests/vectors/${name}`, import.meta.url), "utf8"))
    .vectors as Array<Record<string, any>>;

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as Record<string, any>;

/** Real preprod Koios responses (tests/fixtures/record-koios.mjs). */
export const koiosPreprod = fixture("koios-preprod.json") as {
  wallet_contract: string;
  contract_utxos: KoiosUtxo[];
  accounts: Record<string, { account_addresses: Array<{ addresses: string[] }>; account_utxos: KoiosUtxo[] }>;
};
/** Synthetic contract UTxOs owned by the 12-word vector phrase. */
export const ownedUtxos = fixture("owned-utxos.json").owned_utxos as KoiosUtxo[];
/** A real account-paid mint evaluated on preprod (tests/fixtures/record-account-mint.mjs). */
export const accountMintPreprod = fixture("account-mint-preprod.json") as { evaluation: unknown };
/** A real transfer on preprod: its request and Ogmios's evaluation (tests/fixtures/record-transfer.mjs). */
/**
 * The 12-word phrase's real preprod account: its transactions by the payment keys the balance reading asks about,
 * newest first (`credential_txs`'s answer, kept under `account_txs`), and their tx_info, each input and output with
 * its payment key (tests/fixtures/record-activity.mjs).
 */
export const activityPreprod = fixture("activity-preprod.json") as {
  stake: string;
  account_txs: Array<{ tx_hash: string; block_height: number; block_time: number }>;
  tx_info: Array<{ tx_hash: string; block_height: number }>;
};
/** That account's payment keys holding something: `credential_txs` answers with its transactions when asked about one. */
const RECORDED_KEYS = new Set(koiosPreprod.accounts[activityPreprod.stake]!.account_utxos.flatMap((u) => u.payment_cred ?? []));

export const transferPreprod = fixture("transfer-preprod.json") as {
  to: string;
  lovelace: string;
  tokens: Array<{ policyId: string; assetName: string; quantity: string }>;
  evaluation: unknown;
  draft: { draftCbor: string; inputs: Array<{ txHash: string; txIndex: number }> };
  final: { fee: { total: string }; txCbor: string; txHash: string };
};
/** Real withdrawals on preprod: an amount, Max and a removal (tests/fixtures/record-withdraw.mjs). */
export const withdrawPreprod = fixture("withdraw-preprod.json") as Record<
  "amount" | "max" | "remove",
  { request: Record<string, any>; evaluation: unknown; final: { fee: { total: string } } }
>;
/** The 12-word phrase's stake key, every live pool, and two DReps, on preprod (tests/fixtures/record-staking.mjs). */
export const stakingPreprod = fixture("staking-preprod.json") as {
  stake: string;
  account_info: KoiosAccountInfo[];
  totals: Array<{ epoch_no: number; supply: string }>;
  epoch_params: Array<{ optimal_pool_count: number }>;
  pool_list: KoiosPool[];
  pool_info: KoiosPoolInfo[];
  drep_info: KoiosDrepInfo[];
  drep_metadata: KoiosDrepName[];
};

/**
 * The 12-word phrase's delegation history on preprod, oldest first as the wallet asks: 12 certificates in 7
 * transactions, registered twice, stopped once, two pools and three votes; and those transactions' certificates
 * (tests/fixtures/record-delegations.mjs).
 */
export const delegationsPreprod = fixture("delegations-preprod.json") as {
  stake: string;
  account_update_history: KoiosAccountUpdate[];
  tx_info: KoiosTxInfo[];
};

/**
 * Koios's `pool_history` as the wallet asks it, newest first, 18 epochs: preprod's LOGIC and largest pool, and a
 * mainnet pool. Most Koios instances leave out every other epoch's rewards (`deleg_rewards` null with blocks made),
 * on both networks (tests/fixtures/record-pool-history.mjs).
 */
export const poolHistoryFixture = fixture("pool-history.json") as {
  preprod: Record<string, KoiosPoolEpoch[]>;
  mainnet: Record<string, KoiosPoolEpoch[]>;
};

/** The 12-word phrase's rewards history on preprod, newest first: 87, all from pools (tests/fixtures/record-rewards.mjs). */
export const rewardsPreprod = fixture("rewards-preprod.json") as { stake: string; account_reward_history: KoiosReward[] };

/** Live governance actions on both networks, and a mainnet DRep with a profile and votes (tests/fixtures/record-governance.mjs). */
export const governanceFixture = fixture("governance.json") as {
  drep: string;
  proposal_list: { preprod: KoiosProposal[]; mainnet: KoiosProposal[] };
  drep_info: KoiosDrepStanding[];
  drep_metadata: KoiosDrepProfile[];
  vote_list: KoiosVote[];
};

/** A real mint round trip on preprod (tests/fixtures/record-mint.mjs). */
/** Minswap's recorded preprod quote: 10 ADA to MIN. */
export const minswapEstimate = fixture("minswap-estimate-preprod.json") as { ask: SwapAsk; estimate: Estimate };
/** Session 0 of the 12-word phrase, its UTxO, and a swap from it (wasm/tests/session_test.rs). */
export const sessionSwap = fixture("session-swap.json") as {
  address: string;
  keyHash: string;
  utxo: { tx_hash: string; tx_index: number; address: string; value: string };
  swapCbor: string;
};

export const mintPreprod = fixture("mint-preprod.json") as {
  evaluation: unknown;
  collateral: { status: number; answer: unknown };
};

export interface FakeKoios {
  fetch: FetchLike;
  calls: Array<{ path: string; query: string; body: any }>;
  /** While set, requests wait for it to resolve. */
  hold?: Promise<void>;
  /** Transactions submitted, as bytes. */
  submitted: Uint8Array[];
  /** When set, submits fail with this message. */
  rejectSubmit?: string;
  /** What `tx_status` reports for every transaction. */
  confirmations: number | null;
  /** Transactions `tx_status` doesn't know, whatever `confirmations` says: never on chain. */
  missing: Set<string>;
  /** Ogmios's answer to every evaluation: the recorded preprod mint's, unless replaced; or a function of the request. */
  evaluation: unknown;
  /** Who holds each NFT, by `policy.name`, for `asset_nft_address`. */
  nfts: Map<string, string>;
  /** Positive mint events by policy.name; defaults to one for fixture names. */
  mintCounts: Map<string, number>;
  /** Simulate an incomplete mint-history answer. */
  missingMintHistory: Set<string>;
  /** Outpoints (`txhash#index`) this Koios has seen spent: left out of its UTxO answers. */
  spent: Set<string>;
  /** More wallet-contract UTxOs, as if added on chain since the fixtures were recorded. */
  added: KoiosUtxo[];
  /** More UTxOs under account payment keys: at an enterprise address, say. */
  addedToAccounts: KoiosUtxo[];
  /** Each stake key's `account_info`, by stake address: the recorded 12-word account's to begin with. */
  stakes: Map<string, KoiosAccountInfo>;
  /** Each stake key's rewards history, by stake address, served in the order asked: the recorded 12-word account's to begin with. */
  rewards: Map<string, KoiosReward[]>;
  /** Each stake key's delegation history (`account_update_history`), by stake address, served in the order asked: the recorded 12-word account's to begin with. */
  delegations: Map<string, KoiosAccountUpdate[]>;
  /** Each pool's `pool_history`, by pool ID, served newest first: preprod's recorded two to begin with. */
  poolHistory: Map<string, KoiosPoolEpoch[]>;
  /** More of a transaction's `tx_info`, by hash: its certificates, withdrawals or metadata, say. */
  txExtras: Map<string, Partial<KoiosTxInfo>>;
  /** What transactions the recordings don't hold spent, for `tx_info`, by hash: one that made a Lovejoin box, say. */
  txSpends: Map<string, Array<{ payment_addr: { bech32: string; cred?: string | null }; tx_hash?: string; tx_index?: number }>>;
  /** Where those paid, for `tx_info` with their inputs, by hash: a one-time account's swap, its order and its change, say. */
  txOutputs: Map<string, Array<{ payment_addr: { bech32: string; cred?: string | null }; tx_index: number }>>;
  /** More accounts' transactions for `account_txs`, newest first, by stake address: a one-time account's, say. */
  accountTxs: Map<string, Array<{ tx_hash: string; block_height: number; block_time: number }>>;
  /** More transactions for `credential_txs`, by payment key: one at an enterprise address of the account, say. */
  credentialTxs: Map<string, Array<{ tx_hash: string; block_height: number; block_time: number }>>;
  /** Whole `tx_info` rows the recordings don't hold, by hash: such a transaction's, say. */
  txRows: Map<string, KoiosTxInfo>;
  /** Stake addresses some address has used, as far as `account_addresses` goes: one-time accounts used before, say. */
  usedStakes: Set<string>;
  /** The slot of the newest block, as `tip` answers. */
  tip: number;
  /** More DReps for `drep_info`, by ID: the account's own, registered, say. */
  dreps: Map<string, KoiosDrepStanding>;
  /** What `drep_metadata` found at each DRep's profile, by ID, when the wallet asks whether it's valid. */
  drepProfiles: Map<string, KoiosDrepProfile>;
  /** The live governance actions `proposal_list` answers with: preprod's, as recorded. */
  proposals: KoiosProposal[];
  /** Every DRep's votes, for `vote_list`. */
  votes: Array<KoiosVote & { voter_id: string }>;
  /** Datums by hash, for `datum_info`: the swap's order's (fixtures/swap-tx.ts) to begin with. */
  datums: Map<string, string>;
  /** Changes to the protocol parameters `epoch_params` answers with: a higher price of a byte, say. */
  params?: Record<string, unknown>;
}

/**
 * The preprod DEX order scripts' reference UTxOs a session's own cancel reads
 * (seedelf-core's orders.json), as Koios lists them with their scripts: read
 * from chain on 2026-10-07 (seedelf-core/tests/fixtures/order_cancels.json).
 */
const dexReferences: KoiosUtxo[] = [
  ...new Map(
    (
      JSON.parse(readFileSync(new URL("../../../seedelf-core/tests/fixtures/order_cancels.json", import.meta.url), "utf8")) as Array<{
        network: string;
        reference: (Partial<KoiosUtxo> & { tx_hash: string; tx_index: number }) | null;
      }>
    )
      .filter((f) => f.network === "preprod" && f.reference)
      .map((f) => [
        `${f.reference!.tx_hash}#${f.reference!.tx_index}`,
        {
          stake_address: null,
          // Its address's payment part, as Koios gives it.
          payment_cred: Buffer.from(bech32Bytes(f.reference!.address!)).toString("hex").slice(2, 58),
          epoch_no: 300,
          block_height: 4_000_000,
          block_time: 1_700_000_000,
          inline_datum: null,
          datum_hash: null,
          asset_list: [],
          is_spent: false,
          ...f.reference!,
        } as KoiosUtxo,
      ]),
  ).values(),
];

/** An order as Minswap's `pending-orders` lists it: what the fake aggregator answers, which the wallet no longer asks (chunk 24, Step 3). */
export interface PendingOrder {
  owner_address: string;
  protocol: string;
  token_in: unknown;
  token_out: unknown;
  amount_in: string;
  min_amount_out: string;
  created_at: number;
  /** The order's UTxO, `txhash#index`. */
  tx_in: string;
  dex_fee: string;
  deposit: string;
}

/** Real preprod protocol parameters (the CLI's and core's test fixture). */
export const epochParams = JSON.parse(
  readFileSync(new URL("../../../seedelf-core/tests/fixtures/epoch_params.json", import.meta.url), "utf8"),
) as unknown[];

/**
 * Koios says a mix made each of `txs` (tx_info: one of its inputs sat at
 * Lovejoin's mix_box): a box of the wallet's that someone else's mix moved,
 * whose making the wallet asks of before it takes it (independent review M14).
 */
export function madeByMix(koios: Pick<FakeKoios, "txSpends">, ...txs: string[]): void {
  const box = NETWORKS.preprod.lovejoin!.mixBox;
  const input = { payment_addr: { bech32: bech32("addr_test", Uint8Array.from([0x70, ...Buffer.from(box, "hex")])), cred: box } };
  for (const tx of txs) koios.txSpends.set(tx, [input]);
}

/**
 * PostgREST's `order` (`column.asc,column.desc,…`) over rewards: a null after
 * every value, as PostgreSQL sorts (last ascending, first descending). A fake
 * that served its own order would hide a wrong one asked (1.5.0's release
 * review, C24).
 */
function rewardsOrderedAs(order: string | null): (a: KoiosReward, b: KoiosReward) => number {
  const keys = (order ?? "")
    .split(",")
    .filter(Boolean)
    .map((key) => {
      const [column, direction] = key.split(".");
      return { column: column as keyof KoiosReward, desc: direction === "desc" };
    });
  return (a, b) => {
    for (const { column, desc } of keys) {
      const [x, y] = [a[column], b[column]];
      if (x === y) continue;
      const before = x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
      return desc ? -before : before;
    }
    return 0;
  };
}

/** A fetch that answers from the fixtures, paging like Koios does. */
export function fakeKoios({ owned = true } = {}): FakeKoios {
  const fake: FakeKoios = {
    calls: [],
    submitted: [],
    confirmations: null,
    missing: new Set(),
    evaluation: mintPreprod.evaluation,
    nfts: new Map(),
    mintCounts: new Map(),
    missingMintHistory: new Set(),
    spent: new Set(),
    added: [],
    addedToAccounts: [],
    stakes: new Map(stakingPreprod.account_info.map((a) => [a.stake_address, a])),
    rewards: new Map([[rewardsPreprod.stake, rewardsPreprod.account_reward_history]]),
    delegations: new Map([[delegationsPreprod.stake, delegationsPreprod.account_update_history]]),
    poolHistory: new Map(Object.entries(poolHistoryFixture.preprod)),
    txExtras: new Map(),
    txSpends: new Map(),
    txOutputs: new Map(),
    accountTxs: new Map(),
    credentialTxs: new Map(),
    txRows: new Map(),
    usedStakes: new Set(),
    tip: 0,
    dreps: new Map(),
    drepProfiles: new Map(),
    proposals: governanceFixture.proposal_list.preprod,
    votes: [],
    datums: new Map([[ORDER_DATUM_HASH, ORDER_DATUM]]),
    fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      const path = pathname.split("/").pop()!;
      if (path === "submittx") {
        const bytes = new Uint8Array(init.body as Uint8Array);
        fake.calls.push({ path, query: "", body: null });
        fake.submitted.push(bytes);
        if (fake.rejectSubmit) return new Response(fake.rejectSubmit, { status: 400 });
        return Response.json(txIdOf(bytes), { status: 202 });
      }
      const body = init.body ? JSON.parse(String(init.body)) : null;
      fake.calls.push({ path, query: searchParams.toString(), body });
      if (fake.hold) await fake.hold;
      let rows: unknown[];
      if (path === "ogmios") {
        const answer = typeof fake.evaluation === "function" ? (fake.evaluation as (body: any) => unknown)(body) : fake.evaluation;
        const failed = (answer as { error?: unknown }).error !== undefined;
        return Response.json(answer, { status: failed ? 400 : 200 });
      }
      if (path === "asset_nft_address") {
        const holder = fake.nfts.get(`${searchParams.get("_asset_policy")}.${searchParams.get("_asset_name")}`);
        rows = holder ? [{ payment_address: holder }] : [];
      } else if (path === "asset_info" && searchParams.get("select") === "policy_id,asset_name,mint_cnt") {
        rows = (body._asset_list as Array<[string, string]>)
          .filter(([policy, name]) => !fake.missingMintHistory.has(`${policy}.${name}`))
          .map(([policy_id, asset_name]) => ({
            policy_id,
            asset_name,
            mint_cnt: fake.mintCounts.get(`${policy_id}.${asset_name}`) ?? 1,
          }));
      } else if (path === "epoch_params") {
        rows = fake.params ? (epochParams as object[]).map((p) => ({ ...p, ...fake.params })) : epochParams;
      } else if (path === "tip") {
        rows = [{ abs_slot: fake.tip }];
      } else if (path === "tx_status") {
        rows = body._tx_hashes.map((tx_hash: string) => ({
          tx_hash,
          num_confirmations: fake.missing.has(tx_hash) ? null : fake.confirmations,
        }));
      } else if (path === "credential_utxos") {
        // The wallet contract's, or the accounts' by payment key, whatever their staking part. The recorded account's
        // are koios-preprod.json's `account_utxos`, read by its stake key on 2026-09-24 at 01:04Z: they lack its
        // outputs under no stake key or another's (38ccfdf0#0, 0e8d3924#1, 84d3e93a#0), and activity-preprod.json,
        // recorded to a later block, goes on to transactions that spend all six (record-activity.mjs UNTIL).
        const credentials: string[] = body._payment_credentials;
        const contract = [...koiosPreprod.contract_utxos, ...(owned ? ownedUtxos : []), ...fake.added];
        const accounts = [...Object.values(koiosPreprod.accounts).flatMap((a) => a.account_utxos), ...fake.addedToAccounts];
        rows = credentials.includes(koiosPreprod.wallet_contract)
          ? contract
          : accounts.filter((u) => u.payment_cred && credentials.includes(u.payment_cred));
        // PostgREST's filter, as the contract scan uses it: `block_height=gt.N`.
        const after = /^gt\.(\d+)$/.exec(searchParams.get("block_height") ?? "");
        if (after) rows = (rows as KoiosUtxo[]).filter((u) => (u.block_height ?? 0) > Number(after[1]));
      } else if (path === "account_txs") {
        // What the tests add, newest first; from a block on, or a page of it. Koios and the data layer take
        // `_after_block_height`'s own block too (release review C03). The recorded account's are by its keys.
        const all = fake.accountTxs.get(body._stake_address) ?? [];
        const after = body._after_block_height;
        rows = after === undefined ? all : all.filter((t) => t.block_height >= after);
      } else if (path === "credential_txs") {
        // The recorded account's, asked by its payment keys, and any added by key: newest first, each once; from a
        // block on, that block too, as Koios and the data layer answer.
        const credentials: string[] = body._payment_credentials;
        const recorded = credentials.some((c) => RECORDED_KEYS.has(c)) ? activityPreprod.account_txs : [];
        const all = [...new Map([...recorded, ...credentials.flatMap((c) => fake.credentialTxs.get(c) ?? [])].map((t) => [t.tx_hash, t])).values()].sort(
          (a, b) => b.block_height - a.block_height || (a.tx_hash < b.tx_hash ? -1 : 1),
        );
        const after = body._after_block_height;
        rows = after === undefined ? all : all.filter((t) => t.block_height >= after);
      } else if (path === "tx_info") {
        // The recorded delegation history's transactions: their certificates on a row Activity's recording has too.
        const delegationTx = (hash: string) => delegationsPreprod.tx_info.find((t) => t.tx_hash === hash);
        const certified = (t: { tx_hash: string }) => {
          const d = delegationTx(t.tx_hash);
          return d ? { certificates: d.certificates, withdrawals: d.withdrawals } : {};
        };
        rows = [
          ...activityPreprod.tx_info
            .filter((t) => body._tx_hashes.includes(t.tx_hash))
            .map((t) => ({ ...t, ...certified(t), ...fake.txExtras.get(t.tx_hash) })),
          ...delegationsPreprod.tx_info.filter(
            (t) => body._tx_hashes.includes(t.tx_hash) && !activityPreprod.tx_info.some((a) => a.tx_hash === t.tx_hash),
          ),
          ...[...fake.txRows.values()].filter((t) => body._tx_hashes.includes(t.tx_hash)),
          // And a row for every transaction an account's `account_txs` lists, as Koios always has one: nothing spent at a
          // key the tests know, unless they say (1.5.0's release review, C14).
          ...[...new Set([...fake.txSpends.keys(), ...fake.txOutputs.keys(), ...[...fake.accountTxs.values()].flat().map((t) => t.tx_hash)])]
            .filter((h) => body._tx_hashes.includes(h))
            .map((tx_hash) => ({
              tx_hash,
              inputs: fake.txSpends.get(tx_hash) ?? [],
              ...(fake.txOutputs.has(tx_hash) ? { outputs: fake.txOutputs.get(tx_hash) } : {}),
            })),
        ];
      } else if (path === "utxo_info") {
        // Any UTxO the fixtures know, spent or not, as Koios answers; and the DEX order scripts' references.
        const refs: string[] = body._utxo_refs;
        const every = [
          ...koiosPreprod.contract_utxos,
          ...ownedUtxos,
          ...fake.added,
          ...Object.values(koiosPreprod.accounts).flatMap((a) => a.account_utxos),
          ...fake.addedToAccounts,
          ...dexReferences,
        ];
        rows = every
          .filter((u) => refs.includes(`${u.tx_hash}#${u.tx_index}`))
          .map((u) => ({ ...u, is_spent: fake.spent.has(`${u.tx_hash}#${u.tx_index}`) }));
      } else if (path === "datum_info") {
        rows = (body._datum_hashes as string[]).flatMap((h) => {
          const bytes = fake.datums.get(h);
          return bytes ? [{ datum_hash: h, bytes }] : [];
        });
      } else if (path === "address_utxos") {
        const addresses: string[] = body._addresses;
        rows = [...fake.addedToAccounts, ...fake.added].filter(
          (u) => addresses.includes(u.address) && !fake.spent.has(`${u.tx_hash}#${u.tx_index}`),
        );
      } else if (path === "account_addresses") {
        const asked: string[] = body._stake_addresses;
        rows = [
          ...(koiosPreprod.accounts[asked[0]!]?.account_addresses ?? []),
          ...asked.filter((a) => fake.usedStakes.has(a)).map((stake_address) => ({ stake_address, addresses: [`addr_of_${stake_address}`] })),
        ];
      } else if (path === "account_utxos") {
        rows = koiosPreprod.accounts[body._stake_addresses[0]]?.account_utxos ?? [];
      } else if (path === "account_info") {
        rows = body._stake_addresses.flatMap((s: string) => fake.stakes.get(s) ?? []);
      } else if (path === "account_update_history") {
        // PostgREST's `action_type=neq.withdrawal`, and the order asked: by slot, hash and kind, ascending or not.
        const not = searchParams.get("action_type")?.replace(/^neq\./, "");
        const descending = searchParams.get("order")?.startsWith("absolute_slot.desc");
        rows = body._stake_addresses
          .flatMap((s: string) => fake.delegations.get(s) ?? [])
          .filter((r: KoiosAccountUpdate) => r.action_type !== not)
          .sort(
            (a: KoiosAccountUpdate, b: KoiosAccountUpdate) =>
              (a.absolute_slot - b.absolute_slot ||
                (a.tx_hash < b.tx_hash ? -1 : a.tx_hash > b.tx_hash ? 1 : 0) ||
                (a.action_type < b.action_type ? -1 : a.action_type > b.action_type ? 1 : 0)) * (descending ? -1 : 1),
          );
      } else if (path === "account_reward_history") {
        rows = body._stake_addresses.flatMap((s: string) => fake.rewards.get(s) ?? []).sort(rewardsOrderedAs(searchParams.get("order")));
      } else if (path === "pool_list") {
        rows = stakingPreprod.pool_list;
      } else if (path === "totals") {
        rows = stakingPreprod.totals;
      } else if (path === "pool_info") {
        rows = stakingPreprod.pool_info.filter((p) => body._pool_bech32_ids.includes(p.pool_id_bech32));
      } else if (path === "pool_history") {
        // Koios's own order, newest first; PostgREST's `limit` below.
        rows = [...(fake.poolHistory.get(searchParams.get("_pool_bech32") ?? "") ?? [])].sort((a, b) => b.epoch_no - a.epoch_no);
      } else if (path === "drep_info") {
        rows = [...stakingPreprod.drep_info, ...fake.dreps.values()].filter((d) => body._drep_ids.includes(d.drep_id));
      } else if (path === "drep_metadata") {
        // Asked whether a profile is valid (the account's own DRep), or for names alone (any DRep's).
        rows = searchParams.get("select")?.includes("is_valid")
          ? [...fake.drepProfiles.values()].filter((d) => body._drep_ids.includes(d.drep_id))
          : stakingPreprod.drep_metadata.filter((d) => body._drep_ids.includes(d.drep_id));
      } else if (path === "proposal_list") {
        rows = fake.proposals;
      } else if (path === "vote_list") {
        // PostgREST's filters, as the wallet uses them: `voter_id=eq.X&proposal_id=in.(a,b)`.
        const voter = searchParams.get("voter_id")?.replace(/^eq\./, "");
        const ids = /^in\.\((.*)\)$/.exec(searchParams.get("proposal_id") ?? "")?.[1]?.split(",") ?? [];
        rows = fake.votes
          .filter((v) => v.voter_id === voter && ids.includes(v.proposal_id))
          .sort((a, b) => b.block_time - a.block_time)
          .map(({ voter_id: _voter, ...v }) => v);
      } else {
        return new Response("not found", { status: 404 });
      }
      if (path === "credential_utxos" || path === "account_utxos") {
        rows = (rows as KoiosUtxo[]).filter((u) => !fake.spent.has(`${u.tx_hash}#${u.tx_index}`));
      }
      const offset = Number(searchParams.get("offset") ?? 0);
      const limit = Number(searchParams.get("limit") ?? 1000);
      return Response.json(rows.slice(offset, offset + limit));
    },
  };
  return fake;
}

/**
 * A stranger's UTxO like `template`, 3 ₳, as Koios's raw JSON: with an
 * inline datum nested `levels` deep (a Plutus list of lists), or with
 * `script`, the template's datum and a native reference script nested as
 * deep. Too deep for JSON.stringify, so it's written by hand.
 */
export function deepRow(template: KoiosUtxo, levels: number, { script = false, txHash = "ee".repeat(32) } = {}): string {
  const { inline_datum: _datum, reference_script: _script, ...rest } = template;
  const plain = JSON.stringify({ ...rest, tx_hash: txHash, tx_index: 0, value: "3000000", asset_list: [] }).slice(0, -1);
  const datum = script
    ? JSON.stringify(template.inline_datum)
    : `{"bytes":"${"81".repeat(levels)}00","value":${'{"list":['.repeat(levels)}{"int":0}${"]}".repeat(levels)}}`;
  const reference = script
    ? `{"hash":"${"ab".repeat(28)}","size":${3 * levels + 1},"type":"timelock","bytes":null,"value":${'{"type":"all","scripts":['.repeat(levels)}{"type":"sig","keyHash":"${"cd".repeat(28)}"}${"]}".repeat(levels)}}`
    : "null";
  return `${plain},"inline_datum":${datum},"reference_script":${reference}}`;
}

/** Koios lists `rows` (raw JSON) too, whenever it's asked about `credential`. */
export function withRawRows(fake: FakeKoios, credential: string, rows: string[]): void {
  const real = fake.fetch;
  fake.fetch = async (url, init) => {
    const answer = await real(url, init);
    const asked = init.body ? (JSON.parse(String(init.body)) as { _payment_credentials?: string[] }) : undefined;
    if (!url.includes("/credential_utxos") || !asked?._payment_credentials?.includes(credential)) return answer;
    const listed = (await answer.text()).slice(1, -1);
    return new Response(`[${[listed, ...rows].filter(Boolean).join(",")}]`);
  };
}

export interface FakeCollateral {
  fetch: FetchLike;
  /** The transactions giveme.my was asked to witness (CBOR hex). */
  asked: string[];
  /** Its answer: status and JSON body. */
  answer: { status: number; body: unknown };
}

/** giveme.my: by default it refuses, as it did the recorded mint (inputs it can't find). */
export function fakeCollateral(): FakeCollateral {
  const fake: FakeCollateral = {
    asked: [],
    answer: { status: mintPreprod.collateral.status, body: mintPreprod.collateral.answer },
    fetch: async (_url, init) => {
      fake.asked.push(JSON.parse(String(init.body)).tx);
      return Response.json(fake.answer.body, { status: fake.answer.status });
    },
  };
  return fake;
}

export interface FakeMinswap {
  fetch: FetchLike;
  calls: Array<{ path: string; body: any }>;
  /** `estimate`'s answer, for the amount and tokens asked unless `echo` is off (fixtures/minswap-echo.ts). */
  estimate: Estimate;
  /** On: the estimate is for what was asked, as Minswap's is. Off: `estimate` as it is, whatever was asked. */
  echo: boolean;
  /** `build-tx`'s transaction. */
  swapCbor: string;
  /** `pending-orders`' answer. */
  orders: PendingOrder[];
  /** `cancel-tx`'s transaction. */
  cancelCbor: string;
}

/** Minswap's aggregator: the recorded quote, and the session's swap. */
export function fakeMinswap(): FakeMinswap {
  const fake: FakeMinswap = {
    calls: [],
    estimate: minswapEstimate.estimate,
    echo: true,
    swapCbor: sessionSwap.swapCbor,
    orders: [],
    cancelCbor: "",
    fetch: async (url, init) => {
      const path = new URL(url).pathname.split("/").pop()!;
      const body = init.body ? JSON.parse(String(init.body)) : null;
      fake.calls.push({ path, body });
      if (path === "estimate") return Response.json(fake.echo ? asAsked(fake.estimate, body) : fake.estimate);
      if (path === "build-tx") {
        // Minswap quotes again, at the slippage asked, and won't build under the minimum it's given (as it does live).
        const own = BigInt(Math.floor(Number(fake.estimate.amount_out) / (1 + body.estimate.slippage / 100)));
        if (BigInt(body.min_amount_out) > own) {
          return Response.json(
            {
              error: "InvalidOrderOptionsError",
              message: "Invalid order options: Minimum amount out is less than or equal to the estimated minimum amount out.",
              details: { min_amount_out: body.min_amount_out, new_min_amount_out: own.toString() },
            },
            { status: 400 },
          );
        }
        return Response.json({ cbor: fake.swapCbor });
      }
      if (path === "pending-orders") return Response.json({ orders: fake.orders, amount_in_decimal: false });
      if (path === "cancel-tx") return Response.json({ cbor: fake.cancelCbor });
      return new Response("not found", { status: 404 });
    },
  };
  return fake;
}

/** A wallet plus the balance, move-in, mint, transfer, withdraw, send and pending services over the fake Koios and giveme.my. */
/**
 * `pools`: the pools discovery hands Lovejoin (chunk 34's 34c), none by default: the classic pool alone, retired since
 * chunk 44, so the sessions below come back directly. A test that mixes gives v2's 5 ₳ pool (v2-pools.ts ADA_POOL).
 */
export function testBalances(options?: {
  owned?: boolean;
  sleep?: (ms: number) => Promise<void>;
  pools?: PoolRef[];
  /** The networks Messages is open on (networks.ts `MESSAGING_NETWORKS` otherwise): a test of a closed network's. */
  messagingNetworks?: readonly NetworkName[];
}) {
  const t = testWallet(options?.messagingNetworks ? { messagingNetworks: options.messagingNetworks } : undefined);
  const koios = fakeKoios(options);
  const collateral = fakeCollateral();
  const store = new PrivateStore({ wallet: t.wallet, local: t.local });
  let ids = 0;
  const koiosFor = () => new Koios("https://preprod.koios.rest/api/v1", koios.fetch, async () => undefined);
  const activity = new ActivityService({
    wasm: loadTestWasm(),
    wallet: t.wallet,
    session: t.session,
    store,
    koios: koiosFor,
    local: t.local,
    now: () => t.clock.now,
  });
  const coins = new CoinControlService({ wallet: t.wallet, session: t.session, store, now: () => t.clock.now, activity, activeAccount: () => activeAccount(t.local) });
  const preferences = new PreferencesService(t.local, options?.messagingNetworks);
  // Preprod first, as the fakes answer; a test can switch to mainnet as Settings does.
  const networkChoice = new NetworkChoice(t.local, ["preprod", "mainnet"]);
  const coingecko = fakeCoinGecko();
  const minswap = fakeMinswap();
  const dappWindow = fakeWindow();
  const relay = fakeRelay(t.clock);
  let dappChanged = 0;
  const deps = {
    wasm: loadTestWasm(),
    wallet: t.wallet,
    session: t.session,
    local: t.local,
    koios: koiosFor,
    now: () => t.clock.now,
    sleep: options?.sleep ?? (async () => undefined),
    activity,
    coins,
    preferences,
    store,
    knownAccounts: () => accounts.known().then((all) => all.map((a) => a.index)),
  };
  const accounts = new AccountsService(deps);
  const sessions = new SessionService({
    ...deps,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    store,
    minswap: () => new Minswap("https://aggr.monorepo-testnet-preprod.minswap.org/aggregator", minswap.fetch),
  });
  // Lovejoin on its own: the default sessions above come back plainly, as
  // their tests expect; lovejoin.test.ts wires one in.
  const pools = options?.pools;
  const lovejoin = new LovejoinService({
    ...deps,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    store,
    preferences,
    ...(pools ? { pools: async () => pools } : {}),
  });
  // Starting a pool: no pool shown, unless a test gives its own discovery.
  const launch = new LovejoinLaunchService({
    ...deps,
    collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    lovejoin,
    discovery: { known: async () => [], look: async () => undefined },
  });
  return {
    ...t,
    koios,
    collateral,
    deps,
    lovejoin,
    launch,
    balances: new BalanceService(deps),
    moveIn: new MoveInService(deps),
    mint: new MintService({
      ...deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    }),
    transfer: new TransferService({
      ...deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    }),
    withdraw: new WithdrawService({
      ...deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    }),
    send: new SendService({
      ...deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    }),
    staking: new StakingService({
      ...deps,
      collateral: () => new Collateral("https://www.giveme.my/preprod/collateral/", collateral.fetch),
    }),
    pending: new PendingService(deps),
    minswap,
    sessions,
    store,
    activity,
    coins,
    preferences,
    coingecko,
    prices: new PriceService({ session: t.session, local: t.local, preferences, now: () => t.clock.now, fetch: coingecko.fetch }),
    nftImages: new NftImageService({ koios: koiosFor, allowed: async () => true }),
    contacts: new ContactsService({ wasm: deps.wasm, store, random: () => `c${++ids}` }),
    relay,
    // Messages off, as every wallet starts: nothing here reaches the fake relay unless a test turns it on.
    messaging: new MessagingService({
      wasm: deps.wasm,
      wallet: t.wallet,
      store,
      local: t.local,
      preferences,
      relay: (n) => relay.client(n),
      ownSeedelfs: async () => [],
      seedelfRegister: async () => {
        throw new Error("no Seedelf in these fakes");
      },
      revealedRegisters: async () => () => undefined,
      now: () => t.clock.now,
      wait: async () => undefined,
      // A switch on alone stays on at a run, as tests here set it (messaging-harness.ts `offWhenIdle`).
      offWhenIdle: false,
    }),
    accounts,
    dappWindow,
    dappChanged: () => dappChanged,
    networkChoice,
    dataParts: new DataParts(t.session, () => t.clock.now),
    dapp: new DappService({
      ...deps,
      store,
      sessions,
      lovejoin,
      fundingPollMs: 1,
      network: () => networkChoice.get(),
      activeAccount: () => activeAccount(t.local),
      window: dappWindow,
      changed: () => void dappChanged++,
    }),
  };
}

/** The connector's window: counts how often it's shown and closed, and whether it's open. */
export function fakeWindow(): ApprovalWindow & { shown: number; closed: number; open: boolean } {
  const fake = {
    shown: 0,
    closed: 0,
    open: false,
    async show() {
      fake.shown++;
      fake.open = true;
    },
    async isOpen() {
      return fake.open;
    },
    async close() {
      fake.closed++;
      fake.open = false;
    },
  };
  return fake;
}

/** CoinGecko's simple price, answering ADA in every currency asked; `fail` makes it refuse. */
export function fakeCoinGecko(rates: Record<string, number> = { usd: 0.25, eur: 0.22, gbp: 0.19, jpy: 39.65 }) {
  const state = { urls: [] as string[], fail: false, rates };
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    state.urls.push(url);
    if (state.fail) return new Response("rate limited", { status: 429 });
    const asked = new URL(url).searchParams.get("vs_currencies")?.split(",") ?? [];
    const cardano = Object.fromEntries(asked.filter((c) => c in state.rates).map((c) => [c, state.rates[c]]));
    return new Response(JSON.stringify({ cardano }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { ...state, state, fetch };
}
