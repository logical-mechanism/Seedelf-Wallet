# Chunk 58: private spends without giveme.my

Status: 🟡 58a done. Branch: `web-wallet/own-collateral`, from main after #438 (the CLI half landed there).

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
2. ✅ **The session's collateral mix** (`buildCollateralMix`, `lovejoin::mix_giveme`): it exists to put a session's 5 ₳ into a box without naming anyone. With the account's collateral it would name the account. The owner, 2026-12-01, took the recommendation: with "your account's", skip that mix and bring the 5 ₳ back directly into the private balance, said on the review. No WebAssembly change: a return asked with no `collateralPool` already brings the collateral back with the rest (58b).
3. ✅ **Which account:** the account Settings → Collateral set aside on (today one public account at a time). The owner, 2026-12-01, took the recommendation: the account shown, as Settings → Collateral does.

## Steps

### 58a. WebAssembly ✅

- Each builder of a Seedelf script spend takes an optional `ownCollateral` in its request, the set-aside UTxO with its key's path (`{ utxo, role, index }`, as Settings → Collateral's `PathedUtxo`): `buildTransfer`, `buildTransferParts`, `buildWithdraw`, `buildWithdrawParts` (the session funding's build too), `buildMint`, `buildRemove`, `buildLovejoinLaunch`, `buildLovejoinWithdrawPrivate`. `prove_with` takes it, so no Seedelf spend can leave the choice out, and applies core's new `ScriptSpend::with_collateral` (`with_account(key, &[], utxo)`, the key read from the UTxO's address).
  - It goes in once the UTxOs are picked, which their guessed fee did with giveme.my's: the account's form never costs more (one required signer fewer, 30 bytes, against a return address at most 28 bytes longer), so what pays with giveme.my's pays with it. `own_collateral_test.rs` holds that.
  - 3/2 of the fee and an output's least must come back from it, or the build is refused as `CollateralShort`.
- `signScriptSpendOwn(seedelfKey, cardanoAccount, {network, txCbor, seed, collateral})` at Send: the one-time key and the account's key at the collateral's path sign. Refused unless the one-time key from the seed is a required signer, the transaction's one collateral is that set-aside UTxO, it doesn't spend it, the account's key is no required signer, and the path's key is the UTxO's. No giveme.my witness is read.
- A box's own way back has no one-time key to bind a later signature to, so it's a new export, `buildLovejoinWithdrawOwn(cardanoAccount, seedelfKey, request)`: built and signed by the account's key in one call, ready to submit, as an account-paid transaction is. `buildLovejoinWithdraw` refuses `ownCollateral`. Core's Lovejoin withdraw takes an account's collateral for the box-paid and the private-paid ways back (`withdraw_account_collateral`, `AccountCollateral`).
- [joint-security.md](../../../seedelf-messaging/docs/joint-security.md) §4 and rule 7 name `sign_script_spend_own` beside `sign_with_collateral_key` as a signer of the one-time key (use 8).
- Tests: `wasm/tests/own_collateral_test.rs` (mint, transfer, withdraw, remove and both parts builders: the collateral and its return are the account's, the one-time key the only required signer, both signatures valid, the fee paying for the signed bytes; never more than giveme.my's; refusals), `lovejoin_test.rs` (both withdraws, each signed paying the ledger's minimum), `lovejoin_pools_test.rs` (a launch), `transfer.test.mjs` (the export across JavaScript, run with the wasm build).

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
