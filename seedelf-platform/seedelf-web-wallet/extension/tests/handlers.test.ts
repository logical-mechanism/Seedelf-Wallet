// The service-worker handlers with the real WebAssembly module and the
// wallet over in-memory storage, checked against the same vectors as
// seedelf-crypto (Lace-verified Cardano addresses, frozen Seedelf keys).
import { describe, expect, it, vi } from "vitest";

import { DOWN_MS } from "../src/background/data-layer";
import { handle, SWITCH_AT_STAKE, type Context } from "../src/background/handlers";
import { NetworkChoice } from "../src/background/preferences";
import { SESSION_RESTORED } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import type { Account, Balances, Message, Status, UnlockResult, UtxoLists } from "../src/shared/rpc";
import { isMessage } from "../src/shared/rpc";
import { loadTestWasm, testBalances, vectors } from "./fakes";

const PASSWORD = "correct horse battery";

function context(t = testBalances(), networks: NetworkName[] = ["preprod"]): Context {
  const { wallet, session, balances, moveIn, mint, transfer, withdraw, send, pending, contacts, messaging, activity, coins, staking, preferences, prices, nftImages, dapp, sessions, lovejoin, launch, accounts, dataParts } =
    t;
  return {
    wasm: loadTestWasm(),
    wallet,
    session,
    balances,
    moveIn,
    mint,
    transfer,
    withdraw,
    send,
    pending,
    contacts,
    messaging,
    activity,
    coins,
    staking,
    preferences,
    prices,
    nftImages,
    dapp,
    sessions,
    lovejoin,
    launch,
    accounts,
    dataParts,
    connector: async (on) => on,
    version: "1.0.0",
    network: "preprod",
    networks,
    networkChoice: new NetworkChoice(t.local, networks),
  };
}

/** A request as the worker answers it (sw.ts `answerUi`): on the network chosen as it comes in. */
async function ask(message: Message, ctx: Context) {
  return handle(message, { ...ctx, network: await ctx.networkChoice.get() });
}

describe("handlers", () => {
  it("reports status", async () => {
    expect(await handle({ type: "status" }, context())).toEqual({
      state: "no-wallet",
      version: "1.0.0",
      network: "preprod",
      networks: ["preprod"],
      retryAfterMs: 0,
    } satisfies Status);
  });

  it("generates 24-word phrases and serves the word list", async () => {
    const ctx = context();
    const { phrase } = (await handle({ type: "generate-phrase" }, ctx)) as { phrase: string };
    expect(phrase.split(" ")).toHaveLength(24);
    const words = (await handle({ type: "wordlist" }, ctx)) as string[];
    expect(words).toHaveLength(2048);
    expect(phrase.split(" ").every((w) => words.includes(w))).toBe(true);
  });

  it("restores, locks and unlocks through the RPC", async () => {
    const ctx = context();
    const v = vectors("cardano_account.json").find((v) => v.account === 0)!;
    const key = vectors("seedelf_key_v1.json").find((k) => k.phrase === v.phrase && k.account === 0)!;

    const restored = (await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx)) as Status;
    expect(restored.state).toBe("unlocked");
    expect(await handle({ type: "account" }, ctx)).toEqual({
      receiveAddress: v.preprod.receive_0,
      stakeAddress: v.preprod.stake,
      seedelfPublicValue: key.public_value,
      account: 0,
    } satisfies Account);
    expect(await handle({ type: "activity" }, ctx)).toBeNull();

    expect(((await handle({ type: "lock" }, ctx)) as Status).state).toBe("locked");
    await expect(handle({ type: "account" }, ctx)).rejects.toThrow("locked");
    // A locked wallet shows no tokens, so it asks nobody about one's image (chunk 20).
    const nft = { type: "nft-image", policyId: "ab".repeat(28), assetName: "01" } as const;
    await expect(handle(nft, { ...ctx, nftImages: { show: () => Promise.reject(new Error("asked")) } as never })).rejects.toThrow(
      "The wallet is locked.",
    );

    const wrong = (await handle({ type: "unlock", password: "not the password" }, ctx)) as UnlockResult;
    expect(wrong).toEqual({ unlocked: false, wrongPassword: true, retryAfterMs: 1000 });
    const status = (await handle({ type: "status" }, ctx)) as Status;
    expect(status.state).toBe("locked");
    expect(status.retryAfterMs).toBeGreaterThan(0);
  });

  it("says the wallet locked itself when its WebAssembly stopped working, until it's unlocked (launch review #17)", async () => {
    const ctx = context();
    const v = vectors("cardano_account.json").find((v) => v.account === 0)!;
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    await ctx.wallet.trapped();
    expect(await handle({ type: "status" }, ctx)).toMatchObject({ state: "locked", lockedBy: "trap" });
    await handle({ type: "unlock", password: PASSWORD }, ctx);
    expect(await handle({ type: "status" }, ctx)).not.toHaveProperty("lockedBy");
    expect(((await handle({ type: "lock" }, ctx)) as Status).lockedBy).toBeUndefined();
  });

  describe("a run a request starts without waiting (1.6.0's release review, the docs check's finding 1)", () => {
    const v = () => vectors("cardano_account.json").find((v) => v.account === 0)!;
    const trap = () => new WebAssembly.RuntimeError("unreachable");
    /** Every callback a run's failure queued has run. */
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    // Each request with its run failing as `fail` says: the restore's scan, the parts Home's poll pumps, and Bring every
    // box back now's first run. The last two on a created wallet, which starts no scan of its own.
    const runs: Array<[string, (ctx: Context, fail: () => Error) => Promise<unknown>]> = [
      [
        "a restore's scan",
        (ctx, fail) => {
          vi.spyOn(ctx.sessions, "scan").mockImplementation((_, after) => {
            // The look for public accounts it waits for, taken as the real scan takes it.
            void after?.catch(() => undefined);
            return Promise.reject(fail());
          });
          return handle({ type: "restore-wallet", phrase: v().phrase, password: PASSWORD }, ctx);
        },
      ],
      [
        "the parts Home's poll pumps",
        async (ctx, fail) => {
          await handle({ type: "create-wallet", phrase: v().phrase, password: PASSWORD }, ctx);
          const parts = { pump: () => Promise.reject(fail()), shown: async () => null } as unknown as Context["parts"];
          return handle({ type: "pending-tx" }, { ...ctx, parts });
        },
      ],
      [
        "Bring every box back now's first run",
        async (ctx, fail) => {
          await handle({ type: "create-wallet", phrase: v().phrase, password: PASSWORD }, ctx);
          vi.spyOn(ctx.lovejoin, "bringAllBack").mockResolvedValue(undefined);
          vi.spyOn(ctx.lovejoin, "withdrawDue").mockImplementation(() => Promise.reject(fail()));
          return handle({ type: "lovejoin-bring-all-back" }, ctx);
        },
      ],
    ];

    it.each(runs)("locks the wallet when WebAssembly traps under %s, as a page's request does", async (_, start) => {
      const ctx = context();
      // The request itself may hear the lock, as the poll's does when its run traps before it reads.
      await start(ctx, trap).catch(() => undefined);
      await vi.waitFor(async () => expect(await handle({ type: "status" }, ctx)).toMatchObject({ state: "locked", lockedBy: "trap" }));
    });

    it.each(runs)("leaves the wallet unlocked when %s fails otherwise: its failure is its own", async (_, start) => {
      const ctx = context();
      await start(ctx, () => new Error("Koios is down"));
      await settled();
      expect(await handle({ type: "status" }, ctx)).toMatchObject({ state: "unlocked" });
    });
  });

  it("marks a restore for whichever page opens Home next, the fact alone, until it's seen (blind test T20a, T20b)", async () => {
    const v = vectors("cardano_account.json").find((v) => v.account === 0)!;
    const ctx = context();
    expect(await handle({ type: "restored" }, ctx)).toBe(false);
    // Refused, it leaves no mark.
    await expect(handle({ type: "restore-wallet", phrase: v.phrase, password: "short" }, ctx)).rejects.toThrow();
    expect(await handle({ type: "restored" }, ctx)).toBe(false);
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    expect(await handle({ type: "restored" }, ctx)).toBe(true);
    expect(await ctx.session.get(SESSION_RESTORED)).toBe(true);
    // Seen by one Home, it's seen for all.
    expect(await handle({ type: "restored", seen: true }, ctx)).toBe(false);
    expect(await handle({ type: "restored" }, ctx)).toBe(false);

    // Not seen before a lock: the lock wipes it, so the next unlock isn't called a restore.
    const locked = context();
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, locked);
    await handle({ type: "lock" }, locked);
    await handle({ type: "unlock", password: PASSWORD }, locked);
    expect(await handle({ type: "restored" }, locked)).toBe(false);

    // Nor is a new wallet: Get started is its welcome.
    const created = context();
    const { phrase } = (await handle({ type: "generate-phrase" }, created)) as { phrase: string };
    await handle({ type: "create-wallet", phrase, password: PASSWORD }, created);
    expect(await handle({ type: "restored" }, created)).toBe(false);
  });

  it("creates a wallet and resets it", async () => {
    const ctx = context();
    const { phrase } = (await handle({ type: "generate-phrase" }, ctx)) as { phrase: string };
    expect(((await handle({ type: "create-wallet", phrase, password: PASSWORD }, ctx)) as Status).state).toBe(
      "unlocked",
    );
    expect(await handle({ type: "phrase-words" }, ctx)).toEqual({ words: 24 });
    expect(((await handle({ type: "reset-wallet" }, ctx)) as Status).state).toBe("no-wallet");
    // With no wallet unlocked, there's no phrase to count.
    await expect(handle({ type: "phrase-words" }, ctx)).rejects.toThrow();
  });

  it("validates typed phrases with the Rust core's reason", async () => {
    const ctx = context();
    const v = vectors("cardano_account.json")[0]!;
    expect(await handle({ type: "validate-phrase", phrase: ` ${v.phrase.toUpperCase()} ` }, ctx)).toBeNull();
    await expect(handle({ type: "validate-phrase", phrase: "abandon abandon" }, ctx)).rejects.toThrow(
      "12, 15 or 24 words, got 2",
    );
    const swapped = v.phrase.split(" ").reverse().join(" ");
    await expect(handle({ type: "validate-phrase", phrase: swapped }, ctx)).rejects.toThrow("checksum");
  });

  it("checks a written phrase, sets preferences, and asks no price on preprod", async () => {
    const t = testBalances();
    const ctx = context(t);
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    const other = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 24)!;
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    expect(await handle({ type: "check-phrase", phrase: v.phrase }, ctx)).toEqual({ matches: true });
    expect(await handle({ type: "check-phrase", phrase: other.phrase }, ctx)).toEqual({ matches: false });
    expect(isMessage({ type: "check-phrase", phrase: v.phrase })).toBe(true);
    // The check opens on as many boxes as this wallet's phrase has words (chunk 23's second review, FR-11).
    expect(await handle({ type: "phrase-words" }, ctx)).toEqual({ words: 12 });
    expect(isMessage({ type: "phrase-words" })).toBe(true);

    expect(await handle({ type: "preferences-set", hideBalances: true, currency: "eur" }, ctx)).toMatchObject({
      hideBalances: true,
      currency: "eur",
    });
    expect(await handle({ type: "price" }, ctx)).toBeNull();
    expect(t.coingecko.state.urls).toEqual([]);

    // Another dApp account tells the connector, which declines a site's signature checked for the one it left
    // (chunk 25); any other setting doesn't. Once it's written: a request being read looks at the account last
    // before it's shown, and is refused or waiting by then (1.3.0's release review, C27).
    const told: number[] = [];
    ctx.dapp.dappAccountChanged = async () => {
      told.push((await t.preferences.get()).dappAccount);
    };
    await handle({ type: "preferences-set", dappAccount: 1 }, ctx);
    await handle({ type: "preferences-set", hideBalances: false }, ctx);
    expect(told).toEqual([1]);
  });

  it("keeps a wallet from before the switch on preprod, and a new one on the network it's made on", async () => {
    // Every build was preprod only until the switch: a vault with no choice kept is a preprod wallet.
    const old = testBalances();
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    await ask({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, context(old, ["preprod"]));
    await old.local.remove("seedelf.network");
    const updated = context(old, ["mainnet", "preprod"]);
    expect(((await ask({ type: "status" }, updated)) as Status).network).toBe("preprod");
    expect(((await ask({ type: "account" }, updated)) as Account).receiveAddress).toBe(v.preprod.receive_0);

    // A fresh install starts on mainnet, and its wallet keeps mainnet once its vault exists.
    const fresh = testBalances();
    const ctx = context(fresh, ["mainnet", "preprod"]);
    await ask({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    expect(await fresh.local.get("seedelf.network")).toBe("mainnet");
    expect(((await ask({ type: "status" }, ctx)) as Status).network).toBe("mainnet");

    // One restored after choosing preprod on the welcome screen stays there.
    const chose = testBalances();
    const picked = context(chose, ["mainnet", "preprod"]);
    await ask({ type: "network-set", network: "preprod" }, picked);
    await ask({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, picked);
    expect(((await ask({ type: "account" }, picked)) as Account).receiveAddress).toBe(v.preprod.receive_0);
  });

  it("switches networks in a mainnet build: mainnet first, every request on the one chosen, nothing kept sent on the other", async () => {
    const t = testBalances();
    const ctx = context(t, ["mainnet", "preprod"]);
    expect(((await ask({ type: "status" }, ctx)) as Status).network).toBe("mainnet");
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    await ask({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    expect(((await ask({ type: "account" }, ctx)) as Account).receiveAddress).toBe(v.mainnet.receive_0);

    const moved = (await ask({ type: "network-set", network: "preprod" }, ctx)) as Status;
    expect(moved).toMatchObject({ network: "preprod", networks: ["mainnet", "preprod"], state: "unlocked" });
    expect(await t.local.get("seedelf.network")).toBe("preprod");
    expect(((await ask({ type: "account" }, ctx)) as Account).receiveAddress).toBe(v.preprod.receive_0);

    // A payment built on preprod and kept for Send is never sent once the wallet is on mainnet.
    const other = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 15)!;
    const built = (await ask({ type: "send-build", payments: [{ to: other.preprod.receive_0, lovelace: "2000000", tokens: [] }] }, ctx)) as {
      txHash: string;
    };
    await ask({ type: "network-set", network: "mainnet" }, ctx);
    await expect(ask({ type: "send-submit", txHash: built.txHash }, ctx)).rejects.toThrow("isn't ready to send");
    expect(t.koios.submitted).toHaveLength(0);
    // Back on preprod, it goes.
    await ask({ type: "network-set", network: "preprod" }, ctx);
    expect(await ask({ type: "send-submit", txHash: built.txHash }, ctx)).toMatchObject({ network: "preprod", txHash: built.txHash });
  });

  // Chunk 51, t1j#3: once Settings writes the network, the connector declines what sites asked on the one it left
  // (dapp.ts `networkChanged`); a signature read for preprod was otherwise answered on mainnet's keys and reads.
  it("tells the connector once the network is written, so sites asking on the one it left hear no", async () => {
    const t = testBalances();
    const ctx = context(t, ["mainnet", "preprod"]);
    const told: unknown[] = [];
    ctx.dapp.networkChanged = async () => {
      told.push(await t.local.get("seedelf.network"));
    };
    await ask({ type: "network-set", network: "preprod" }, ctx);
    await ask({ type: "network-set", network: "mainnet" }, ctx);
    expect(told).toEqual(["preprod", "mainnet"]);
  });

  // Chunk 51, t1j#12: a switch while a payment Koios didn't answer may still go through would leave its watch on the
  // account the user left (accounts.ts `use`); refused, as a public mix being sent is (lovejoin-planner.test.ts).
  it("refuses a switch of public account while a payment from this one may still go through", async () => {
    const t = testBalances();
    const ctx = context(t);
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    await ask({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    await t.accounts.add(1);
    const other = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 15)!;
    const summary = await t.send.build("preprod", [{ to: other.preprod.receive_0, lovelace: "2000000", tokens: [] }]);
    const real = t.koios.fetch;
    let left = 1;
    t.koios.fetch = async (url, init) => {
      const answer = await real(url, init);
      if (url.endsWith("/submittx") && left-- > 0) throw new DOMException("signal timed out", "TimeoutError");
      return answer;
    };
    expect(await t.send.submit("preprod", summary.txHash)).toMatchObject({ maybeSent: true });
    await expect(ask({ type: "account-use", index: 1 }, ctx)).rejects.toThrow(SWITCH_AT_STAKE());
    expect(await t.wallet.withKeys(({ account }) => account)).toBe(0);
  });

  it("keeps a preprod build on preprod", async () => {
    const t = testBalances();
    const ctx = context(t);
    await expect(ask({ type: "network-set", network: "mainnet" }, ctx)).rejects.toThrow("can't use Mainnet");
    await t.local.set("seedelf.network", "mainnet");
    expect(((await ask({ type: "status" }, ctx)) as Status).network).toBe("preprod");
  });

  it("tells Settings which of the data layer's parts are on Koios, locked or not, asking no server", async () => {
    const t = testBalances();
    const ctx = context(t);
    expect(await ask({ type: "data-layer" }, ctx)).toEqual({});
    await t.dataParts.down("submit");
    expect(await ask({ type: "data-layer" }, ctx)).toEqual({ submit: t.clock.now + DOWN_MS });
    expect(t.koios.calls).toEqual([]);
  });

  it("reads balances once unlocked", async () => {
    const ctx = context();
    await expect(handle({ type: "balances" }, ctx)).rejects.toThrow("locked");
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    const b = (await handle({ type: "balances", refresh: true }, ctx)) as Balances;
    expect(b.network).toBe("preprod");
    expect(b.seedelf.seedelfs.map((s) => s.label)).toEqual(["web-wallet"]);
  });

  it("refreshes UTxOs and the Seedelf history with a balance reading; opening them reads nothing", async () => {
    const t = testBalances();
    const ctx = context(t);
    const v = vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === 12)!;
    await handle({ type: "restore-wallet", phrase: v.phrase, password: PASSWORD }, ctx);
    const first = (await handle({ type: "balances" }, ctx)) as Balances;
    const reads = () => t.koios.calls.length;
    const before = reads();

    const lists = (await handle({ type: "utxos" }, ctx)) as UtxoLists;
    const history = (await handle({ type: "history", of: "seedelf" }, ctx)) as { updatedAt?: number };
    expect(lists.updatedAt).toBe(first.updatedAt);
    expect(history.updatedAt).toBe(first.updatedAt);
    expect(reads()).toBe(before);

    t.clock.now += 60_000;
    const fresh = (await handle({ type: "utxos", refresh: true }, ctx)) as UtxoLists;
    expect(fresh.updatedAt).toBe(t.clock.now);
    expect(reads()).toBe(before + 5);
    t.clock.now += 60_000;
    const again = (await handle({ type: "history", of: "seedelf", refresh: true }, ctx)) as { updatedAt?: number };
    expect(again.updatedAt).toBe(t.clock.now);
    expect(reads()).toBe(before + 10);
  });

  it("recognizes only known requests", () => {
    expect(isMessage({ type: "unlock", password: "x" })).toBe(true);
    expect(isMessage({ type: "mint-build", label: "" })).toBe(true);
    expect(isMessage({ type: "mint-submit", txHash: "ab" })).toBe(true);
    expect(isMessage({ type: "seedelf-lookup", to: "5eed0e1f" })).toBe(true);
    expect(isMessage({ type: "transfer-build", to: "", lovelace: "1", tokens: [] })).toBe(true);
    expect(isMessage({ type: "transfer-submit", txHash: "ab" })).toBe(true);
    for (const type of [
      "resolve-destination",
      "withdraw-build",
      "withdraw-submit",
      "remove-build",
      "remove-submit",
      "send-build",
      "send-submit",
    ]) {
      expect(isMessage({ type })).toBe(true);
    }
    expect(isMessage({ type: "preview" })).toBe(false);
    expect(isMessage({ event: "state-changed" })).toBe(false);
    expect(isMessage(null)).toBe(false);
  });
});
