# Chunk 58: private spends without giveme.my

Status: ✅ done. Merged as #440 (`f62d80e5`), from `web-wallet/own-collateral`, cut from main after #438 (the CLI half landed there). [The record](#the-record) at the end says what its review changed.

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
- [joint-security.md](../../../../seedelf-messaging/docs/joint-security.md) §4 and rule 7 name `sign_script_spend_own` beside `sign_with_collateral_key` as a signer of the one-time key (use 8).
- Tests: `wasm/tests/own_collateral_test.rs` (mint, transfer, withdraw, remove and both parts builders: the collateral and its return are the account's, the one-time key the only required signer, both signatures valid, the fee paying for the signed bytes; never more than giveme.my's; refusals), `lovejoin_test.rs` (both withdraws, each signed paying the ledger's minimum), `lovejoin_pools_test.rs` (a launch), `transfer.test.mjs` (the export across JavaScript, run with the wasm build).

### 58b. The worker ✅

- Preference `privateCollateral: "giveme" | "account"`, default `"giveme"`, kept like the others (`shared/preferences.ts`, `background/preferences.ts`).
- `script-spend.ts` `privateCollateral(deps, network)`: with `"account"`, the set-aside UTxO of the account active now, with its path, from the last reading (Settings → Collateral's own rule, `coins.account(…, own)`), or `NoOwnCollateral` in words pointing at Settings → Collateral when that account has none. Every private spend's build reads it first and carries `ownCollateral` (mint, transfer and Make public in parts, remove, a pool's start from the private balance, a session's funding and top-ups): the kept spend holds it (`Kept.own`), its review says whose (`collateralAccount`), and its change's history takes that account (`ownTies`, `public:<n>`), as a Make public to it does, since the account is beside it on chain.
- Send (`send`): a kept spend with `own` goes through `signOwn` (`signScriptSpendOwn` under the account it was built on, `wallet.withAccount`), giveme.my asked nothing; any other through `signGiveme`, as before.
- `lovejoin.ts` `withdrawOne`: a box paying its own way back builds and signs with `buildLovejoinWithdrawOwn`; one the private balance pays carries `ownCollateral` and signs with `signScriptSpendOwn`. Either way the account is the way back's payer, so its `ties` and history name it. Bring every box back now takes `NoOwnCollateral` as one that refuses every box.
- Decision 2: `mixesCollateral(prefs)` (`shared/preferences.ts`) is `lovejoinCollateral` and not the account's: sessions' `collateralIntoPool` and Lovejoin's two readers of the switch take it, so no new collateral's mix is built; one already built still goes under giveme.my's.
- giveme.my's errors each end with `worker.collateral.orAccount` (Settings, Collateral can put up the account's 5 ₳ instead, which ties the transaction to it).
- **A 451** is `CollateralRefusedError.notHere`: no `forgetContractView` (`signGiveme`), `refusedBy` → `givemeNotHere` and `UnsentWhy` `givemeNotHere`, with words of its own on the stale review and the session refusal (`review.stale.warn.givemeNotHere`, `review.session.warn.givemeNotHere`, `review.session.why.givemeNotHere`); a collateral's mix stops at once rather than waiting `GIVEME_BEHIND_MS`, as do a payment's parts; Bring every box back now takes it as refusing every box.
- No new requests.
- Tests: `tests/own-collateral.test.ts` (both choices on Make public with the real WebAssembly, signed and submitted; the refusal with none set aside, and with Reclaim; the 451's words and the kept view; Settings' rules; a box's way back both ways, built and signed for real); `tests/collateral.test.ts` (the words).
- **A session's tie** (done after the review's first look, 2026-12-02): a session funded or topped up under the account's collateral records that account (`SessionRecord.ties`, from the kept funding's `own`), and what comes back from it carries it: its return's history (`tiedBack`, at each of the three places a return is written, `sessionTied`), and a box it deposited, no mix since (lovejoin.ts, the new `sessionTies` dep, wired in sw.ts). Tests: `own-collateral.test.ts` (a site's session records it), `return-history.test.ts` (a direct return is `public:0+session:0`), `r3-way-back-classes.test.ts` (a private Bootstrap's box). A session from before, or found by a restore, records none.
- **A payment's parts still wait for each parent's block, on purpose.** giveme.my's ledger-only view isn't the only reason: Koios answers from several nodes, and a part sent while the part before is only in another node's mempool is refused, which stops the rest (parts.ts `step`). Said in parts.ts and privacy.md.

### 58c. The screens ✅

- Settings → Collateral: **Put it up for private payments too**, a switch, off by default, with the privacy note beside it saying what each way ties (`collateral.privacy.giveme`, `collateral.privacy.ownOn`). On with none set aside, a warning that private payments wait for it (`collateral.warn.ownNone`); Reclaim's warning adds that they won't go without it (`collateral.warn.reclaimingOwn`). A switch rather than two choices: one short line, as Settings' other switches.
- Every review that shows `GivemeNote` passes the summary's `collateralAccount`: with it, the note is the account's, as a privacy callout (`review.privacy.ownCollateral`, `…Funding`, and its ⓘ, `review.privacy.ownCollateralHint`, since giveme.my's ⓘ says none of yours is used).
- Settings → Lovejoin's switch for a session's collateral is off and disabled while the account's is chosen, saying why (`settings.lovejoin.privacy.collateralOwn`); the switch's own value is kept.
- The 451's words on the stale review and a session's refusal (58b).
- Every critical key back-translated blind, recorded in `verified-critical-{es,ja}.json` (no correction); provenance recorded for every new key.
- Tests: `tests/own-collateral-screens.test.ts` (the switch both ways, the note both ways), `tests/settings.test.ts` (Lovejoin's switch), `tests/preferences.test.ts`.

### 58d. Docs ✅

- `privacy.md`: *In short* (the services, and a link to avoid), the words, rule 2 (the choice, never the wallet's, and what the account's key signs), rule 7, *The public account's collateral* (what it ties, the session's return not carrying it yet), *Network*, a private swap's funding, Lovejoin's way back.
- The privacy policy: *In short*, the table, giveme.my's entry, and a Changes entry dated 2 December 2026; the terms of use: *Our services* links the new page, with a Changes entry.
- `flows.md` (the Collateral page), `keys-and-accounts.md` (the account's key signs a private spend's collateral), `architecture.md`.
- **`docs/if-the-services-stop.md`**, linked from the README and the terms: keep the wallet (store, or build from source and load it unpacked), restore from the phrase, Koios only, the account's collateral, the public account in other wallets, and Messages, which doesn't come back.

### 58e. Tests ✅

- ✅ Worker unit tests for both choices on `script-spend.ts` and the Lovejoin sites (58b, 58c); an e2e run with giveme.my's fake answering 503, the choice switched, and a private payment sent.
- ✅ An e2e run with giveme.my's fake answering 503, the choice switched, and a private payment sent (`e2e/extension.spec.ts`, "private payments with the account's collateral"): 5 of 5 on a dev build and 5 of 5 on a store build, one worker on two cores, in a worktree (the main tree's `dist/` untouched).
- **Live on preprod with the dev test wallet before the PR** (the owner's rule for private spends): a private payment, a Make public, a mint, and a Lovejoin box brought back, each with the account's collateral, and one with giveme.my's, recorded here.
  - ✅ 2026-12-02, wallet A, a dev build of b290261c through the UI (`e2e/live` flows), each confirmed. Koios's `tx_info` shows the collateral each put up: A's set-aside `0a4cc17f94…#0` (5 ₳ at A's own base address, back to it less 3/2 of the fee) for the account's, giveme.my's `ef18e00c41…#0` for giveme.my's.
    - stealth mint, account's: `55438ae27914785a1d61d22738f698f8a0aeb7b2018e8952a92a3e3f2504736d` (fee 0.255722 ₳)
    - private payment, account's: `d965effe4843db9f67b967e99acd73bb7fad425cd05f7c6ac3e1535b4033035d` (0.233522 ₳)
    - Make public, account's: `974f6bb5e37a3f617060023f6357baa76e34ce934bd5581780cb15d85c15c582` (0.22987 ₳)
    - private payment, giveme.my's: `29fbcf4bb5856c4d9c42397644bfaaabbc9973ad17b5b6ef2d94e9f301d0bc1f` (0.233912 ₳)
    - removal into the private balance, account's: `e402c4cce4982d20c1a10871cc1d4c11a0348fe3e55980ee119da7934b6936ab` (0.245658 ₳)
  - ✅ Lovejoin, the same day, through the worker's requests: two new boxes put into preprod's 5 ₳ pool (`47bece42…`) by a public Bootstrap, `0e09686aaccbd32dd8a6748d3a0952944dac4bd1dd4c13e7137ec26213d2b29d`, then those two alone brought back with the account's collateral, both in block 5480307 with A's `0a4cc17f94…#0` as the collateral. A's other boxes there weren't named.
    - the box paying its own way (`buildLovejoinWithdrawOwn`): `a42c2bb9118d338537f96132ed97eb020b4287fe3c76f17c65014c3e4bfa2452` (fee 0.294714 ₳)
    - the private balance paying (`signScriptSpendOwn`), spending the box and `29fbcf4bb5…#1`: `ce166500559844f28abe078983916b20ee61ae46f385a4bd284b725e75d41e47` (0.350348 ₳)
- ✅ The batch of multicore runs, in one script: `../Seedelf-Wallet-reviews/docs/own-collateral-overnight.sh` (outside git), the compliance branch's with seedelf-data's steps left out.
  - Its first run, on ecfa8bee, failed 4 of 13 steps on three causes, fixed in 63b44cad:
    - the WebAssembly README's export table didn't name the two new exports;
    - `staking.test.ts`'s full preferences lacked `privateCollateral`;
    - `free_wipes_key.test.mjs`'s transfer-after-unlock control asked that an unscrubbed transfer copy key bytes into the heap, which 58a's layout no longer does in any of the 24 orders of the derivations. The control is now what a copy needs: the unlock leaves the keys' bytes on the stack, and its scrub leaves none. The lock test's "some use" gained a transfer under the account's collateral, signed: nothing left.
  - Its second run, on 63b44cad, passed all 13 steps (2026-12-02): the workspace's fmt, clippy and tests, the WebAssembly node tests (95), both Vitest runs (4,903 each), and the e2e tests on the dev and store builds.

## Outside this repo

giveme.my (`logical-mechanism/Collateral-Provider`, which deploys on every push to `main`) needs, on a branch the owner merges:

- ✅ the same 451 for sanctioned places as the data layer (offline list; its view, before the throttle): Collateral-Provider PR #49, measured 2026-12-02. On DigitalOcean App Platform the client's address is `do-connecting-ip` alone (the TCP peer is DigitalOcean's router, in 100.64.0.0/10, and `X-Forwarded-For` keeps whatever the caller sent in front), and every answer is `private` or `no-store`, since App Platform's edge serves cached public answers without asking the app. The data layer is a droplet behind Caddy, whose peer is the client: none of that applies to it;
- gunicorn's access log off, or a format with no client or path;
- its deploys behind an approval, as the data layer's are.

## The record

Merged as #440 (`f62d80e5`, 2026-12-02): 58a to 58e, as above. Its review was 1.11.0's gate ([review-1.11.0.md](review-1.11.0.md)), which changed what four sentences here say:

- **58a's "the account's form never costs more"** no longer holds to the byte. Every transaction putting up a key's own collateral now states its total collateral (the body's key 17, 6 bytes), so the account's form is 4 bytes dearer than giveme.my's at most, about 180 lovelace, far inside what the selection's guessed fee leaves over.
- **58a's list of what `signScriptSpendOwn` refuses** gained one: a transaction that spends anything but a contract's UTxOs. The account's signature can then move nothing of the account's but its collateral, and the most that collateral can lose is the figure the transaction states.
- **Decision 2's "one already built still goes under giveme.my's"** no longer holds. With the account's collateral chosen, giveme.my is asked nothing: a collateral's mix that was cut short (giveme.my refusing, a lock) isn't built again, and one a chain was about to send stops there. The rest comes back at once, and its box is brought back as any box is.
- **58b's "giveme.my's errors each end with" the choice** is now in the alert itself for every refusal, not the 451's alone, and Settings → Collateral shows whether giveme.my is answering.

What it left open is in [backlog.md](../../backlog.md), under 1.11.0's release review: a smaller collateral than 5 ₳, which account's collateral a review names, and an unreachable giveme.my not being a review to build again.
