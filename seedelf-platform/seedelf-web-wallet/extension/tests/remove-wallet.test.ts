// Remove wallet, unlocked, first says what removing it would leave behind:
// a payment that may still go through, private sessions whose one-time
// accounts hold something (a restore's scan finds what the accounts hold,
// chunk 27, but not what each was for, nor what a site's session left open at
// the site), a chain through Lovejoin being sent.
// With any, it takes a second yes, and the worker refuses without one. A
// payment that may still go through is kept, sealed, through the reset, so
// the same phrase restored here watches it again and nothing pays beside it;
// another phrase's wallet deletes it (independent review M2, M5).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { handle, RESET_AT_STAKE, type Context } from "../src/background/handlers";
import { MAYBE_SENT_WAIT, pendingKey, submitWatched } from "../src/background/pending";
import { NetworkChoice } from "../src/background/preferences";
import { spentSet } from "../src/background/spent";
import { SESSION_TRANSFER } from "../src/background/transfer";
import type { NetworkName } from "../src/networks";
import type { AtStake, Message, Status } from "../src/shared/rpc";
import { loadTestWasm, testBalances, transferPreprod, vectors } from "./fakes";

const PASSWORD = "correct horse battery";
const account = (words: number) =>
  vectors("cardano_account.json").find((v) => v.account === 0 && v.phrase.split(" ").length === words)!;
const MINE = account(12).phrase;
const OTHER = account(24).phrase;
const THEIRS = account(15).preprod.receive_0 as string;
const SEALED = "seedelf.private.maybeSent.preprod";

// The screens read the page's URL when they load (ui/view.ts).
beforeAll(() => {
  vi.stubGlobal("location", { search: "" });
});

function context(t: ReturnType<typeof testBalances>): Context {
  const networks: NetworkName[] = ["preprod", "mainnet"];
  return {
    ...(t as unknown as Context),
    wasm: loadTestWasm(),
    connector: async (on) => on,
    version: "1.0.0",
    network: "preprod",
    networks,
    networkChoice: new NetworkChoice(t.local, networks),
  };
}

const ask = (message: Message, ctx: Context) => handle(message, ctx);

async function wallet(phrase = MINE) {
  const t = testBalances();
  const ctx = context(t);
  await ask({ type: "restore-wallet", phrase, password: PASSWORD }, ctx);
  return { t, ctx };
}

type W = Awaited<ReturnType<typeof wallet>>;

/** A public payment whose submit Koios didn't answer: maybe sent. */
async function maybeSent({ t }: W) {
  const summary = await t.send.build("preprod", [{ to: THEIRS, lovelace: "2000000", tokens: [] }]);
  const real = t.koios.fetch;
  let left = 1;
  t.koios.fetch = async (url, init) => {
    const answer = await real(url, init);
    if (url.endsWith("/submittx") && left-- > 0) throw new DOMException("signal timed out", "TimeoutError");
    return answer;
  };
  expect(await t.send.submit("preprod", summary.txHash)).toMatchObject({ maybeSent: true });
  return summary.txHash;
}

describe("Remove wallet's check", () => {
  it("finds nothing open on a wallet with nothing on its way, and removes it at the first yes", async () => {
    const w = await wallet();
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([]);
    expect(await ask({ type: "reset-wallet" }, w.ctx)).toMatchObject({ state: "no-wallet" });
  });

  it("lists a payment that may still go through, and removes the wallet only at a second yes", async () => {
    const w = await wallet();
    const txHash = await maybeSent(w);
    const stake = (await ask({ type: "reset-check" }, w.ctx)) as AtStake[];
    expect(stake).toEqual([{ network: "preprod", maybeSent: expect.objectContaining({ txHash, maybeSent: true }), sessions: [], chainSending: false }]);
    await expect(ask({ type: "reset-wallet" }, w.ctx)).rejects.toThrow(RESET_AT_STAKE());
    expect(((await ask({ type: "status" }, w.ctx)) as Status).state).toBe("unlocked");
    expect(await ask({ type: "reset-wallet", force: true }, w.ctx)).toMatchObject({ state: "no-wallet" });
  });

  it("lists private sessions: open ones, and closed ones with something left, but not one never funded", async () => {
    const w = await wallet();
    const out = (n: number, extra = {}) => [{ kind: "out", txHash: n.toString(16).padStart(64, "0"), at: 1, ...extra }];
    await w.t.store.set("sessions.mainnet", {
      next: 5,
      sessions: [
        { index: 0, createdAt: 1, txs: out(1), site: { origin: "https://app.example" } },
        { index: 1, createdAt: 1, txs: out(2), mix: { boxes: 2 } },
        { index: 2, createdAt: 1, txs: out(3, { unsent: true }) },
        { index: 3, createdAt: 1, txs: out(4), closedAt: 2 },
        { index: 4, createdAt: 1, txs: out(5), closedAt: 2, leftBehind: [{ txHash: "ab".repeat(32), txIndex: 0, reason: "fee", lovelace: "1000000" }] },
      ],
    });
    const stake = (await ask({ type: "reset-check" }, w.ctx)) as AtStake[];
    expect(stake).toEqual([
      {
        network: "mainnet",
        sessions: [
          { index: 0, kind: "site", origin: "https://app.example" },
          { index: 1, kind: "mix" },
          { index: 4, kind: "swap", leftBehind: true },
        ],
        chainSending: false,
      },
    ]);
    await expect(ask({ type: "reset-wallet" }, w.ctx)).rejects.toThrow(RESET_AT_STAKE());
  });

  it("lists a chain through Lovejoin still being sent, and not one the lock cut", async () => {
    const w = await wallet();
    const id = "cd".repeat(32);
    const progress = "seedelf.lovejoin.sending.preprod";
    const chain = { id, progress, mixes: [], leaves: [], boxes: 1, total: 3, sent: 1, at: 1 };
    await w.t.store.set("lovejoin.preprod", { due: [], chains: [chain] });
    await w.t.wallet.withKeys(() => w.t.session.set(progress, { txs: [{ txHash: id, txCbor: "" }], next: 1, flying: [] }));
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([{ network: "preprod", sessions: [], chainSending: true }]);
    // Its progress gone (a lock, a closed browser), it's stopped already: nothing is being sent.
    await w.t.wallet.withKeys(() => w.t.session.remove(progress));
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([]);
  });

  it("lists withdrawals still taking Seedelfs off Messages' list, and removes the wallet only at a second yes (the 55h gate's W2)", async () => {
    const w = await wallet();
    // Messages turned off, two withdrawals still waiting their turn (messaging.ts `queueWithdrawals`): their mark, and
    // the list record that queues them, which the reset deletes.
    await w.t.local.set("seedelf.private.messagingWithdraw.preprod", { id: "0123456789abcdef", off: true });
    await w.t.store.set("messagingList.preprod", { v: 1, queue: [1, 2].map((after) => ({ certificate: "AAAA", after, withdraw: true })) });
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([{ network: "preprod", sessions: [], chainSending: false, withdrawalsWaiting: 2 }]);
    await expect(ask({ type: "reset-wallet" }, w.ctx)).rejects.toThrow(RESET_AT_STAKE());
    expect(await ask({ type: "reset-wallet", force: true }, w.ctx)).toMatchObject({ state: "no-wallet" });
  });

  it("lists the withdrawals' mark with none queued as still making sure, never a count, and asks the second yes (the merged review's G4)", async () => {
    const w = await wallet();
    // Messages off, its mark standing, nothing queued yet (the list not read to its end, or no view of the contract).
    await w.t.local.set("seedelf.private.messagingWithdraw.preprod", { id: "0123456789abcdef", off: true });
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([{ network: "preprod", sessions: [], chainSending: false, withdrawalsChecking: true }]);
    await expect(ask({ type: "reset-wallet" }, w.ctx)).rejects.toThrow(RESET_AT_STAKE());
    expect(await ask({ type: "reset-wallet", force: true }, w.ctx)).toMatchObject({ state: "no-wallet" });
  });

  it("says a network whose records won't open, rather than nothing", async () => {
    const w = await wallet();
    await w.t.local.set("seedelf.private.sessions.preprod", { v: 1, nonce: "AAAA", data: "AAAA" });
    expect(await ask({ type: "reset-check" }, w.ctx)).toEqual([{ network: "preprod", sessions: [], chainSending: false, unreadable: true }]);
  });
});

describe("a payment that may still go through, across Remove wallet", () => {
  it("is kept sealed, and watched again when the same phrase is restored here: nothing pays beside it", async () => {
    const w = await wallet();
    const txHash = await maybeSent(w);
    await ask({ type: "reset-wallet", force: true }, w.ctx);
    expect(w.t.local.data.has(SEALED)).toBe(true);

    await ask({ type: "restore-wallet", phrase: MINE, password: PASSWORD }, w.ctx);
    expect(await w.t.pending.pending("preprod")).toMatchObject({ txHash, maybeSent: true });
    expect((await spentSet(w.t.session)).size).toBeGreaterThan(0);
    await expect(w.t.send.build("preprod", [{ to: THEIRS, lovelace: "2000000", tokens: [] }])).rejects.toThrow(MAYBE_SENT_WAIT());
    // It lands: settled, the record goes.
    w.t.koios.confirmations = 1;
    expect(await w.t.pending.pending("preprod")).toMatchObject({ txHash, confirmations: 1 });
    expect(w.t.local.data.has(SEALED)).toBe(false);
  });

  it("is kept through Forgot password too, which can't read it", async () => {
    const w = await wallet();
    const txHash = await maybeSent(w);
    await w.t.wallet.lock();
    await ask({ type: "reset-wallet" }, w.ctx);
    expect(w.t.local.data.has(SEALED)).toBe(true);
    await ask({ type: "restore-wallet", phrase: MINE, password: PASSWORD }, w.ctx);
    expect(await w.t.session.get(pendingKey("preprod"))).toBeUndefined();
    await expect(w.t.send.build("preprod", [{ to: THEIRS, lovelace: "2000000", tokens: [] }])).rejects.toThrow(MAYBE_SENT_WAIT());
    expect(await w.t.pending.pending("preprod")).toMatchObject({ txHash, maybeSent: true });
  });

  it("is deleted when a wallet of another phrase is made, which can't open it", async () => {
    const w = await wallet();
    await maybeSent(w);
    await ask({ type: "reset-wallet", force: true }, w.ctx);
    await ask({ type: "restore-wallet", phrase: OTHER, password: PASSWORD }, w.ctx);
    expect(w.t.local.data.has(SEALED)).toBe(false);
    expect(await w.t.pending.pending("preprod")).toBeNull();
  });

  // Chunk 51, e4a#1's family (pending.ts): a look for it already asking Koios when the wallet was removed, and another
  // phrase restored, went on under that phrase's keys: its landing went into that phrase's sealed history, as a
  // payment it sent. The look is the phrase's whose watch it read, as a reading is.
  it("still looked for when another phrase is restored, goes into nothing of that phrase's", async () => {
    const w = await wallet();
    const { t, ctx } = w;
    // A private payment Koios didn't answer: watched as maybe sent, with its review for the history once it's seen.
    t.koios.evaluation = transferPreprod.evaluation;
    const built = await t.transfer.build("preprod", [{ to: transferPreprod.to, lovelace: "2000000", tokens: [] }]);
    const kept = (await t.wallet.withKeys(() => t.session.get<{ txCbor: string }>(SESSION_TRANSFER)))!;
    const real = t.koios.fetch;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hit = new Promise<void>((r) => (reached = r));
    let timeouts = 1;
    t.koios.fetch = async (url, init) => {
      if (url.endsWith("/submittx") && timeouts-- > 0) throw new DOMException("signal timed out", "TimeoutError");
      // Home's look, as the wallet is removed: tx_status waits.
      if (url.endsWith("/tx_status")) {
        reached();
        await gate;
      }
      return real(url, init);
    };
    const sending = { network: "preprod", txHash: built.txHash, kind: "transfer", txCbor: kept.txCbor, key: SESSION_TRANSFER, kept } as const;
    expect(await submitWatched(t.deps, { ...sending, summary: built, contract: true, again: false })).toMatchObject({ maybeSent: true });
    t.koios.confirmations = 1;
    const look = t.pending.pending("preprod");
    look.catch(() => undefined);
    await hit;

    await ask({ type: "reset-wallet", force: true }, ctx);
    await ask({ type: "restore-wallet", phrase: OTHER, password: PASSWORD }, ctx);
    release();
    // It lands, and the look ends as a lock ends one: the other phrase's history, watch and reading know nothing of it.
    await expect(look).rejects.toThrow("The wallet is locked.");
    expect((await t.activity.seedelf("preprod")).map((e) => e.txHash)).toEqual([]);
    expect(await t.wallet.withKeys(() => t.session.get(pendingKey("preprod")))).toBeUndefined();
    expect(await t.pending.pending("preprod")).toBeNull();
  });

  // Chunk 51, r2time#2 (pending.ts submitWatched): one Koios took while the wallet was removed, at Remove wallet's second
  // yes, and another phrase restored: once Koios answered, its watch went into that phrase's session, and its entry into
  // that phrase's private history. What the send writes after Koios answers is the phrase's it began under now.
  it("taken by Koios as the wallet is removed and another phrase restored, goes into nothing of that phrase's", async () => {
    const { t, ctx } = await wallet();
    // A private payment, reviewed and kept for Send.
    t.koios.evaluation = transferPreprod.evaluation;
    const built = await t.transfer.build("preprod", [{ to: transferPreprod.to, lovelace: "2000000", tokens: [] }]);
    const kept = (await t.wallet.withKeys(() => t.session.get<{ txCbor: string }>(SESSION_TRANSFER)))!;
    let listed: AtStake[] | undefined;
    const real = t.koios.fetch;
    t.koios.fetch = async (url, init) => {
      if (!url.endsWith("/submittx")) return real(url, init);
      const taken = await real(url, init);
      // Remove wallet lists it, maybe sent (written ahead), and the user says yes twice; then the other phrase is restored.
      listed = (await ask({ type: "reset-check" }, ctx)) as AtStake[];
      await ask({ type: "reset-wallet", force: true }, ctx);
      await ask({ type: "restore-wallet", phrase: OTHER, password: PASSWORD }, ctx);
      return taken;
    };
    const sending = { network: "preprod", txHash: built.txHash, kind: "transfer", txCbor: kept.txCbor, key: SESSION_TRANSFER, kept } as const;
    await expect(submitWatched(t.deps, { ...sending, summary: built, contract: true, again: false })).rejects.toThrow("The wallet is locked.");
    t.koios.fetch = real;

    expect(listed?.find((a) => a.network === "preprod")?.maybeSent?.txHash).toBe(built.txHash);
    expect((await t.wallet.account("preprod")).receiveAddress).toBe(account(24).preprod.receive_0);
    // The other phrase's Home watches nothing of it, and its private Activity lists none of it.
    expect(await t.wallet.withKeys(() => t.session.get(pendingKey("preprod")))).toBeUndefined();
    expect((await t.activity.seedelf("preprod")).map((e) => e.txHash)).not.toContain(built.txHash);
  });

  it("leaves nothing sealed once settled, so Remove wallet deletes everything else as before", async () => {
    const w = await wallet();
    const txHash = await maybeSent(w);
    w.t.koios.confirmations = 1;
    expect(await w.t.pending.pending("preprod")).toMatchObject({ txHash, confirmations: 1 });
    await ask({ type: "reset-wallet" }, w.ctx);
    expect([...w.t.local.data.keys()].filter((k) => k.startsWith("seedelf.private."))).toEqual([]);
  });
});

// Chunk 51, r2time#2 (sessions.ts, e4a#1's class): a refresh of the sessions read one phrase's book, asked Koios, and
// wrote that book back once Koios answered: the wallet removed and another phrase restored meanwhile, the first
// phrase's sessions were sealed into the other's book. Each turn of the sessions' queue writes into the phrase it began
// under alone now (`turnPin`), and throws as a lock does under another.
describe("a sessions refresh Koios answers once the wallet is removed and another phrase restored (chunk 51, r2time#2)", () => {
  it("writes none of the first phrase's sessions into the other's book", async () => {
    const { t, ctx } = await wallet();
    const now = t.clock.now;
    // A site's session, its funding sent and not seen on chain yet: a refresh asks tx_status about it.
    await t.store.set("sessions.preprod", {
      next: 1,
      sessions: [{ index: 0, ownStake: true, createdAt: now, txs: [{ kind: "out", txHash: "ab".repeat(32), at: now }], site: { origin: "https://example.org" } }],
    });
    t.koios.confirmations = 1;
    const real = t.koios.fetch;
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const hit = new Promise<void>((r) => (reached = r));
    let once = true;
    t.koios.fetch = async (url, init) => {
      if (once && url.endsWith("/tx_status")) {
        once = false;
        reached();
        await gate;
      }
      return real(url, init);
    };
    const refresh = t.sessions.list("preprod", true);
    refresh.catch(() => undefined);
    await hit;

    // Remove wallet lists the session, and the user says yes twice; the other phrase is restored while Koios answers.
    await ask({ type: "reset-wallet", force: true }, ctx);
    const restored = ask({ type: "restore-wallet", phrase: OTHER, password: PASSWORD }, ctx);
    const other = account(24).preprod.receive_0 as string;
    const receive = () => t.wallet.account("preprod").then((a) => a.receiveAddress, () => undefined);
    for (let tries = 0; tries < 2_000 && (await receive()) !== other; tries++) await new Promise((r) => setTimeout(r, 5));
    expect(await receive()).toBe(other);
    release();
    // The funding has landed, and the refresh would write so: it ends as a lock ends one.
    await expect(refresh).rejects.toThrow("The wallet is locked.");
    await restored;
    expect((await t.store.get<{ sessions: unknown[] }>("sessions.preprod"))?.sessions ?? []).toEqual([]);
  });
});

describe("Remove wallet's screen", () => {
  it("promises back only what a restore finds, never what a site's session left open at the site (chunk 27)", async () => {
    const { RemoveWallet } = await import("../src/ui/screens/Settings");
    const html = renderToStaticMarkup(createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined }))
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " ");
    expect(html).not.toContain("your recovery phrase brings them back");
    // In plain words, not "private sessions' one-time accounts" (chunk 23's second review, SE-4). Only the accounts
    // a restore looks at, in order: never one added by number past an unused one (release review C09). Of a private
    // session, only what its account holds: the scan can't see a listing, or an order at a contract the wallet
    // doesn't pin, and after a restore no site connects to that session again to close it (1.5.0's release review, C17).
    expect(html).toContain(
      "Your recovery phrase brings back your private balance, Lovejoin boxes, accounts up to the first unused one and what private sessions' accounts hold, not what a site's session left open at the site, like a listing or an order the wallet can't cancel: close it there first.",
    );
    expect(html).not.toContain("private sessions' money");
    // Until the worker says what's open, it can't be removed.
    expect(html).toContain("Checking…");
    // The screen its warning names is a link to it, inside the sentence (chunk 23's second review, SE-4).
    const linked = renderToStaticMarkup(
      createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined, onShowPhrase: () => undefined }),
    );
    expect(linked).toContain('Without your recovery phrase (<button type="button" class="link">Show recovery phrase</button>), removing');
  });

  it("lists what's left behind in plain words", async () => {
    const { atStakeLines } = await import("../src/ui/screens/Settings");
    const lines = atStakeLines([
      {
        network: "mainnet",
        maybeSent: { kind: "send", network: "mainnet", txHash: "ab".repeat(32), submittedAt: 0, confirmations: null, maybeSent: true },
        sessions: [
          { index: 0, kind: "site", origin: "https://app.example" },
          { index: 2, kind: "swap" },
          { index: 4, kind: "found" },
          { index: 3, kind: "mix", leftBehind: true },
        ],
        chainSending: true,
      },
      { network: "preprod", sessions: [], chainSending: false, unreadable: true },
    ]);
    expect(lines).toEqual([
      "Mainnet: a payment may still go through. Until the same phrase is restored here, nothing watches it, so paying again here or elsewhere could pay twice. Another wallet made or restored here first deletes its record.",
      "Mainnet: 3 private sessions still open: private session 1 (app.example), private session 3 (a swap), private session 5 (found after a restore). Bring them back first, with Bring everything back on the dApps page or a swap's Stop.",
      "Mainnet: something no return takes is left in private session 4 (a mix).",
      "Mainnet: a Lovejoin chain is still sending. Removing the wallet stops it partway, its boxes less mixed.",
      "Preprod: couldn't read what's still open.",
    ]);
  });

  it("says withdrawals still taking Seedelfs off Messages' list, which removing the wallet leaves listed (the 55h gate's W2)", async () => {
    const { atStakeLines } = await import("../src/ui/screens/Settings");
    const waiting = (n: number): AtStake => ({ network: "preprod", sessions: [], chainSending: false, withdrawalsWaiting: n });
    expect(atStakeLines([waiting(1)])).toEqual(["Preprod: a Seedelf of yours is still being taken off Messages' list. Removing the wallet leaves it listed."]);
    expect(atStakeLines([waiting(3)])).toEqual(["Preprod: 3 of your Seedelfs are still being taken off Messages' list. Removing the wallet leaves them listed."]);
    // None queued, their mark standing (the merged review's G4).
    expect(atStakeLines([{ network: "preprod", sessions: [], chainSending: false, withdrawalsChecking: true }])).toEqual([
      "Preprod: still making sure your Seedelfs are off Messages' list. Removing the wallet now may leave some listed.",
    ]);
  });

  it("says a payment still being sent in parts, which removing the wallet stops partway (1.6.0's release review, gap-1#1)", async () => {
    const { atStakeLines } = await import("../src/ui/screens/Settings");
    const waiting = (n: number): AtStake => ({
      network: "preprod",
      sessions: [],
      chainSending: false,
      partsWaiting: Array.from({ length: n }, () => ({ sent: 1, total: 3 })),
    });
    expect(atStakeLines([waiting(1)])).toEqual([
      "Preprod: a payment is still being sent in parts. Removing the wallet stops it partway: what's still to go stays in your private balance.",
    ]);
    expect(atStakeLines([waiting(2)])).toEqual([
      "Preprod: 2 payments are still being sent in parts. Removing the wallet stops them partway: what's still to go stays in your private balance.",
    ]);
  });

  it("Forgot password says what the phrase brings back, and what a site's session left at the site it doesn't", async () => {
    const { Reset } = await import("../src/ui/screens/Unlock");
    const html = renderToStaticMarkup(createElement(Reset, { onCancel: () => undefined, onReset: () => undefined }))
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " ");
    // As Remove wallet's note, less "close it there first": with the password forgotten, nothing can sign at the site
    // (1.5.0's release review, C17).
    expect(html).toContain(
      "Your phrase brings back your private balance, Lovejoin boxes, accounts up to the first unused one and what private sessions' accounts hold, not what a site's session left open at the site, like a listing or an order the wallet can't cancel.",
    );
    expect(html).not.toContain("close it there first");
    // It runs locked, and keeps a payment that may still go through: it says so, and what brings it back.
    expect(html).toContain(
      "Restoring the same phrase here keeps watching a payment that may still go through, unless another wallet is made or restored here first.",
    );
  });
});
