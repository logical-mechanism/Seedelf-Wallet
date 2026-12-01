# Chunk 58: private spends without giveme.my

Status: ⬜ not started. Branch: `web-wallet/compliance` so far (the CLI half landed there); the wallet half can stay on it or take its own branch.

## Why

The owner, 2026-12-01, after the regulatory readiness audit: make sure "everything works as expected whether or not my company exists". Today every private spend in the wallet asks giveme.my for its collateral witness, with no other way:

- **If giveme.my stops, or refuses** (an outage, a ban, or its own 451 once it refuses sanctioned places), no private payment, Make public, mint, remove, session funding or Lovejoin box withdrawal can go, from any installed copy.
- **The deployed contract doesn't need it** (`5b82530:validators/wallet.ak`: a proof and the one-time key's signature, nothing else). The dependency is the wallet's choice, and core already has the other way: `ScriptSpend::with_account` (the session return's merge uses it).
- **The CLI has it now:** `--own-collateral` (commit d7f38987) puts up the External Wallet's UTxO instead.

No service the wallet uses should be one a user's funds can't move without: the data layer already has Koios behind it, and this gives giveme.my the same kind of way around.

## What it does

A Settings choice for private spends' collateral, beside Settings → Collateral (the public account's set-aside 5 ₳):

- **giveme.my's (default):** as now. It's the private choice: no UTxO of yours goes into a private spend.
- **Your account's:** the public account's set-aside collateral goes up instead, and its payment key signs for it. giveme.my isn't asked. Anyone can then tie each private spend to that account, which the choice and every review say.

Where giveme.my can't help (no answer, a refusal, a 451), the error says this choice exists. The wallet never switches by itself: a spend that links the account is the user's to choose (private by default).

## Decisions for the owner (❓)

1. ✅ **A Settings choice** (the owner, 2026-12-01: "having it be a setting for an option is a good one"), which automated steps (parts, Lovejoin returns) follow too, rather than a per-spend button at a giveme.my failure.
2. ❓ **The session's collateral mix** (`buildCollateralMix`, `lovejoin::mix_giveme`): it exists to put a session's 5 ₳ into a box without naming anyone. With the account's collateral it would name the account. Recommended: with "your account's", skip that mix and bring the 5 ₳ back directly into the private balance, said on the review.
3. ❓ **Which account:** the account Settings → Collateral set aside on (today one public account at a time). Recommended: the account shown, as Settings → Collateral does.

## Steps

### 58a. WebAssembly ⬜

- Each builder of a Seedelf script spend takes an optional `ownCollateral` in its request (the account index and the set-aside UTxO): `buildTransfer`, `buildTransferParts`, `buildWithdraw`, `buildWithdrawParts`, `buildMint`, `buildRemove`, `buildLovejoinLaunch`, `buildLovejoinWithdraw`, `buildLovejoinWithdrawPrivate`, and the session funding's build. Each applies `with_account(account key hash, &[], utxo)` before `prove_with`, so the redeemer indexes and the fee count it.
- `signScriptSpendOwn(keys, {txCbor, seed, account})`: the one-time key and the account's payment key sign; refused unless the transaction's collateral input is that account's set-aside UTxO and the one-time key is a required signer. No giveme.my witness is read.
- Native tests per builder: the collateral input and return are the account's, giveme.my's key is no required signer, the budgets measured locally pass (the `with_account` merge's tests are the model, `wasm/tests/session_test.rs`).

### 58b. The worker ⬜

- Preference `privateCollateral: "giveme" | "account"`, default `"giveme"`, kept like the others (`shared/preferences.ts`).
- `script-spend.ts`: with `"account"`, the build carries the set-aside UTxO, and Send skips `deps.collateral(network).witness` and calls `signScriptSpendOwn`. With no set-aside UTxO, the review refuses in words that point at Settings → Collateral.
- `lovejoin.ts`'s three giveme.my sites (a box's withdraw, the private-paid escape hatch, the collateral tail's witness) follow the choice; the tail per decision 2.
- giveme.my's refusals, outages and 451 say in their message that Settings can put up the account's collateral instead.
- **A 451 from giveme.my** (not offered in this place, `{"detail": "not available in your region"}`) is neither an outage nor a refusal of the user's money: `script-spend.ts` mustn't `forgetContractView` on it (today any non-busy `CollateralRefusedError` makes the next read a full contract scan), and its words point at the Settings choice.
- No new requests: the set-aside UTxO is already read for Settings → Collateral and the account's balance.

### 58c. The screens ⬜

- Settings → Collateral: the choice, one line each, short (the owner's rule on UI text).
- Every review that shows `GivemeNote` shows the account's instead when it's chosen: a `.privacy.` key ("Your account's collateral goes up: anyone can tie this spend to your public account"), back-translated blind.

### 58d. Docs ⬜

- `privacy.md` (*Network*, giveme.my's bullet; *Known links*), the privacy policy's giveme.my entry and a dated Changes entry, `flows.md`, `keys-and-accounts.md` (the account key signs a private spend's collateral).
- **A page for when the services stop**, `docs/if-the-services-stop.md`, linked from the README and the terms: install from the store or build from source and load it unpacked (`extension/README.md`); restore from the phrase; Settings → Network → Koios only; Settings → Collateral → your account's; the public account restores in any CIP-1852 wallet; what doesn't come back (Messages, which has no other relay).

### 58e. Tests ⬜

- Worker unit tests for both choices on `script-spend.ts` and the Lovejoin sites; an e2e run with giveme.my's fake answering 503, the choice switched, and a private payment sent.
- **Live on preprod with the dev test wallet before the PR** (the owner's rule for private spends): a private payment, a Make public, a mint, and a Lovejoin box brought back, each with the account's collateral, and one with giveme.my's, recorded here.
- The batch of multicore runs (full Vitest, e2e, the wasm build) at the end, in one script the owner starts.

## Outside this repo

giveme.my (`logical-mechanism/Collateral-Provider`, which deploys on every push to `main`) needs, on a branch the owner merges:

- the same 451 for sanctioned places as the data layer (offline list; its view, before the throttle);
- gunicorn's access log off, or a format with no client or path;
- its deploys behind an approval, as the data layer's are.
