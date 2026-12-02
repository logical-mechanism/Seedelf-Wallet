# 1.11.0's release review, its fixes and the gate (2026-12-02)

**Status: ✅ the review, its fixes and the last look are done.** It's on branch `web-wallet/release-1.11.0`, and it's the gate for the wallet's 1.11.0 and the CLI's 0.9.0. The reviewers' reports hold local paths, so they stayed out of git; every finding is below, and what's left open is a line in [backlog.md](../../backlog.md).

## The review

**What it covered:** two PRs, as one tree at `main`'s `f62d80e5`.
- **#438, compliance:** the data layer and the relay answer 451 to the places US sanctions cover as a whole, and the wallet reads through Koios from there; the CLI's External Wallet address lost its shared stake key; the CLI's `--own-collateral`; the terms of use.
- **#440, [chunk 58](chunk-58-own-collateral.md):** private spends can put up the public account's set-aside collateral instead of giveme.my's, a Settings switch, off by default.
- **Not covered, on the owner's word:** Messages. #427 to #437 (chunk 56's steps) are in this build with Messages still closed on mainnet (`MESSAGING_NETWORKS` is preprod alone, checked), and #439 changed one plan file. Messages' opening on mainnet is a later patch with a gate of its own.

**The question it asked** is the owner's, 2026-12-02: these PRs were "to ensure that the wallet could technically exist and function even if the data layer and giveme.my stopped existing … Functionality with or without my company." So the review looked for money that can't move once the services are gone, a collateral choice broken without a word, harm to a user who changes no setting, and a compliance claim the code doesn't keep.

**How:** five reviewers in one round, each a fresh context with one lens, read-only, with no builds or tests run by them. Each finding came with a test meant to fail on the release's code, and the lead or the fixer saw it fail before fixing.
- **rust:** the account's collateral in core and the WebAssembly: what's built, what's signed, with which key.
- **worker:** the extension's worker and screens: which collateral each private spend really uses, what changes between a build and its Send, which button still works in each failure.
- **resilience:** the wallet with both services gone, by every host, every way a dead host answers, every route and every money flow; and [if-the-services-stop.md](../../if-the-services-stop.md) sentence by sentence.
- **cli:** the External Wallet's address and `--own-collateral`.
- **geo:** the 451 on the server and in the wallet.

Before any fix, the lead ran the question live on preprod (below): the wallet, with both of the services' names made unresolvable in the browser, sent nine transactions.

**41 reports, 35 findings once the same one from several lenses is counted once: 1 high, 5 medium, 17 low and 12 nits.** Three lenses found the high one independently.

## The findings

| ID | | What | Fix |
|---|---|---|---|
| res#1, cli#3, rust#2 | high | No transaction stated its total collateral (Pallas's builder writes none). The ledger then takes whatever the collateral UTxO really holds less the return, and the return is worked out from what a data source said it holds. A source that calls a large UTxO 5 ₳ (the wallet takes the oldest that looks like 5 ₳ when none is chosen), gives a Seedelf UTxO a datum that isn't the chain's so the scripts fail there, and passes the signed transaction on marked invalid, burns the difference. Older for the account-paid mint and Lovejoin's public mixes; #440 put it under every private spend once the switch is on, and #438 under the CLI's `--own-collateral`. | `seedelf-core/src/total_collateral.rs`: every transaction putting up a key's own collateral states it (key 17), so the ledger refuses a UTxO holding anything but what the wallet was told, before a script runs. The most a failed script can take is the figure signed, 3/2 of the fee. |
| worker#1, res#3 | medium | A wallet whose money is all private, with giveme.my gone, was sent in a circle: the error names the switch, the switch needs 5 ₳ set aside, an empty account says "fund it first", and Make public needs collateral itself. | The words: the Collateral page's note and the page say the ADA has to come from outside, and that exactly 5 ₳ in one payment is taken as the collateral with no transaction. A smaller collateral is a backlog ❓. |
| worker#2 | medium | With the account's collateral chosen, a session's cut collateral mix was built again and giveme.my asked: its IP, the mix, a return held up to a day. | With the switch on a cut mix is over (`tailOf`, `tailHeld`, `tailBoxes`): the rest comes back at once and its box as any box does. |
| res#2 | medium | The page never said to turn Koios only on once the services stop for good, and a new install's first restore asks the server's name before Settings can be opened. | The page says both, and the way round (a throwaway wallet, the switch, Remove wallet, which keeps it). A switch before the restore is a backlog ❓. |
| res#4 | medium | A submit the data layer's name answered 2xx with something that isn't a transaction id (a parked page) was maybe sent without the submit part going down, so every resend went back to it. Older, 1.4.0. | The part goes down and the resend goes through Koios. |
| cli#1 | medium | `--own-collateral` read only the External Wallet's new address. A 0.8.0 user's ADA is at the earlier one, and `external sweep`, which `external balance` points at, empties both. | It reads both, and the collateral comes back to the address with no stake part (`ScriptSpend::collateral_back_to`). |
| rust#1 | low | `signScriptSpendOwn`'s four refusals didn't hold the account's signature to its collateral: a transaction spending another UTxO under that key passed them. No caller hands it one. | It also refuses any transaction that spends something not a contract's (`build::spends_scripts_alone`: each input carries its spend redeemer). |
| worker#3 | low | giveme.my's 5xx and 4xx alerts said to wait; the account's choice was only under Details. | The alert itself says it (`worker.collateral.orAccount`, now a critical key, read back blind). |
| worker#4 | low | A tied session's return lost what paid for its funding once that entry aged out of the history. | The tie is merged into the return's history, not put in its place. |
| worker#5 | low | The Transaction detail's collateral hint said giveme.my's 5 ₳ under the account's collateral. | The account's hint there. |
| worker#6 | low | A top-up's tie to the account was kept when the network refused the top-up. | Taken back when it was refused. |
| worker#8, res#6 | low | A giveme.my answer that stalled after its headers went up as a raw timeout, and a 200 without a signature reached WebAssembly's English, with no way round named. Older. | Both are giveme.my's refusal, ending in the account's choice. |
| worker#11 | low | A set-aside spent or reclaimed after the review was refused by the network as "a UTxO it spends", at the cost of a full read of the contract. | Refused at Send as a review to build again. |
| res#5 | low | A data layer that hangs costs each submit after a hold 35 s and a "maybe sent". Older, deliberate, tested. | Left: backlog ❓. The page says to turn Koios only on. |
| res#7 | low | "Build the one you had": a build before 1.11.0 can't make a private payment without giveme.my. | "Build 1.11.0 or later." |
| res#8 | low | The page listed what a restore brings back, not what it doesn't. | A bullet: the settings, the history and its ties, contacts, locked UTxOs, a payment still waited on. |
| cli#2 | low | giveme.my's 451, or its silence, named neither the reason nor `--own-collateral`, and `util mint` printed three words. | The refusal names the flag; `util` and `external` print the whole error. |
| cli#4 | low | The README said `sweep` moves contract UTxOs off the shared stake key; `sweep` pays an address. | `transfer` to one of your own Seedelfs. |
| cli#5 | low | The smallest UTxO of 5 ADA or more is put up before the fee is known. | Not reproduced: the selection refused the spend first, in two shapes. The refusal names the address to send a larger one to. Backlog. |
| cli#7 | low | The flag's test passed for a return of nothing, and never checked the proofs' binding. | `tests/cli/own_collateral.rs`: the exact return, the total collateral, the earlier address, the refusal's words. |
| geo#1, res n1 | low | A 451 on a fee measurement held the submit part 5 minutes, not the hour it asks. | Held as said. |
| geo#2 | low | Settings' line says the server "didn't answer" for a 451. | Left: backlog. |
| geo#3 | low | An empty list of places, or one a refresh dropped a place from, parsed and would have served; the runbook said a bad list never builds into a deploy. | The API doesn't start on one (`Places::whole`), so the deploy script puts the last build back; the script refuses a list that halves a place. |
| worker#7 | nit | With several accounts, the review doesn't say which account's collateral. | Left: backlog. |
| worker#9 | nit | `worker.collateral.orAccount` states a privacy fact and wasn't a critical key. | It is now (worker#3). |
| worker#10, rust#3 | nit | Wrong or stale words: privacy.md's rule 2, the WebAssembly README (a box's own way back is signed by the account alone), keys-and-accounts.md (a collateral's mix never puts up the account's), joint-security.md's line numbers. | Corrected. |
| rust#4 | nit | Three of the signer's refusals had no test. | `own_collateral_signer_test.rs`. |
| cli#6 | nit | The flag missing from the commands' table and two README sections; RELEASE.md naming 0.8.0. | Added; reworded. |
| geo#4, res n2 | nit | "5 minutes" where a 451 holds an hour; "the services the Seedelf Wallet uses" for Seedelf's own; the runbook's list of where the places are named. | Corrected. |
| res n3 | nit | The terms' "They're optional": the relay isn't, for Messages. | "Your funds don't need them", and that Messages need the relay. |
| res n4 | nit | An unreachable giveme.my isn't a review to build again. | Left: backlog. |
| geo#5, geo#6, geo#7 | nit | A restart starts the day's refusal count again; the script's own example could empty the list; no link to the list's licence. | Said; the example points at the runbook's block; the link and what was done to the data are in the list's header and the README. |

## The lead's calls

- **giveme.my's form states no total collateral.** giveme.my checks a transaction against the chain itself before it signs, and the collateral is its own. Changing that form would have changed every default user's private spend at a gate.
- **The account's form is 4 bytes dearer than giveme.my's at most,** about 180 lovelace: one required signer fewer, a longer return address, and the 6 bytes of the total. Chunk 58's "never costs more" was the test's claim, not what the selection needs: the selection's guessed fee leaves far more than that over. The test says the bound it is.
- **The account's signature is bounded in code, not in words** (rust#1): one check, that every input is a contract's, since that is what moves money.
- **An all-private wallet needs about 5 ₳ from outside once giveme.my is gone** (worker#1). No collateral can come from the private balance: collateral must sit under a key, and a private UTxO sits under the contract. The fix is saying so. Putting up less than 5 ₳ would lower the sum, not remove it, and is the owner's call.
- **`--own-collateral` keeps one pick** (cli#5): the scenario couldn't be built, so no retry was added for it.
- **The status line asks giveme.my only with giveme.my's collateral chosen,** and sits on Settings → Collateral (below).

## The owner's addition

Asked mid-review, 2026-12-02: "we have a status light for the data layer in settings but we do not have a status light for giveme.my even though it has a health endpoint for us to hit."

- **Built:** a line with the data layer's light on Settings → Collateral, under the switch it informs (`giveme-status.ts`, the `giveme-status` request): green when giveme.my's `/healthz` answers, red when it doesn't, grey with the account's collateral chosen.
- **The lead's calls:**
  - On the Collateral page, not Settings' front page: it's where the choice is, and giveme.my is asked only when that page opens (one GET, kept a minute).
  - Never asked with the account's collateral chosen: that choice says giveme.my is asked nothing.
  - `/healthz` answers everywhere, even where giveme.my refuses collateral requests with a 451, so the wallet remembers a 451 from a collateral request for an hour and shows red for it.
- **It's a new request,** so the privacy policy's 2 December entry and giveme.my's entry say it: with giveme.my's collateral chosen, opening the page tells giveme.my the IP address and nothing about the wallet.

## The fixes

Each fix's test fails without it and passes with it.

| Area | What | Findings |
|---|---|---|
| core | `total_collateral.rs`, stated through `Patches::own_collateral` (a Seedelf spend under an account, the account-paid mint, a pool's start, an order's cancel) and after a raw build (Lovejoin's mix and way back); `spends_scripts_alone`; `collateral_back_to` | res#1, cli#3, rust#2, rust#1, cli#1 |
| WebAssembly | `sign_script_spend_own`'s input check; `own_collateral_test.rs` (the total in every builder's body, none in giveme.my's, the 4-byte bound), `own_collateral_signer_test.rs`; two pins moved by the 6 bytes (`validity_test.rs`'s mint hashes, `lovejoin_width_test.rs`'s own builder) | rust#1, rust#4 |
| CLI | `spend.rs` (both addresses, the return's address, the refusal's words), `util/mod.rs` and `external/mod.rs` (the whole error); `tests/cli/own_collateral.rs` | cli#1, cli#2, cli#7 |
| the worker and screens | `lovejoin.ts`, `sessions.ts`, `activity.ts`, `script-spend.ts`, `collateral.ts`, `data-layer.ts`, `StaleReview.tsx`, `SessionRefused.tsx`, `TxDetail.tsx`; one new string (`worker.collateral.unexpected`) and one changed (`collateral.fundFirst`), in three languages | worker#2 to #6, #8, #11, res#4, res#6, geo#1, worker#1 |
| the data layer | `geo.rs` (`PLACES`, `Places::whole`), `geo-blocked.py` (a floor against the committed list, each place's counts, the licence), the list's header, its README and runbook | geo#3, geo#5, geo#6, geo#7 |
| the words | if-the-services-stop.md, privacy.md, flows.md, architecture.md, keys-and-accounts.md, the policy, the terms, the READMEs, RELEASE.md, joint-security.md, the WebAssembly README, the workspace's CLAUDE.md | worker#1, #10, res#2, #3, #7, #8, n2, n3, rust#3, cli#4, cli#6, geo#4 |
| the status line | `giveme-status.ts`, `Collateral.tsx`, `collateral.ts`'s `heard`, four strings in three languages, the e2e fake's `/healthz` | the owner's addition |

## The last look

One reviewer read the whole fix round where its fixes meet each other, the status line and the older code. It found 5 and a nit, each traced, and each fixed and pinned by a test seen failing first.

- **F1 (medium, worker#11's fix × the collateral's own rule):** Send's new check compared the UTxO a review put up with the user's raw choice, while a build takes the oldest 5 ₳ that fits when the chosen one is gone. With the chosen one spent elsewhere and another put up, every Send was refused as a review to build again, and every new review built the same transaction: no private payment could go under the account's collateral. The check now asks the build's own rule (`own-collateral-chosen-gone.test.ts`).
- **F2 (medium, the page's figure):** "5.2 ₳ covers it" was the lead's, and Set collateral refuses it: paying 5 ₳ from 5.2 leaves change under the least an output may hold. It takes 6.2 ₳, or exactly 5 ₳ with no transaction. `services-stop-figure.test.ts` holds the page's figure to the builder.
- **F3 (low, worker#2's fix × Settings → Lovejoin's switch):** the fix read the rule for *new* collateral mixes, so turning Lovejoin's own switch off, with giveme.my's collateral still chosen, ended a mix already under way. Only the account's collateral ends one now (`ownsCollateral`).
- **F4 (low, the status line's words × chunk 58's decision 2):** "giveme.my isn't asked while this is on" wasn't kept by a chain already being sent, whose collateral mix still asked giveme.my for up to a day. That mix stops there under the account's collateral, with words of its own (`lj.tail.ownCollateral`), and the rest comes back.
- **F5 (low, older, the CLI):** an answer at giveme.my's name that isn't its signature was printed as it came, and named no way round: a stranger's words on the user's terminal once the name lapses. Core no longer shows the answer, and the CLI names `--own-collateral` there too.
- **N1 (nit):** the CLI's `create` and `util extract`, built inline and signed by a browser wallet, state no total collateral. Older, and a backlog line.

## Left open

Lines in [backlog.md](../../backlog.md):
- ❓ **A smaller collateral than 5 ₳ for private payments** (worker#1).
- ❓ **Koios only before the first restore** (res#2).
- ❓ **A data layer that never answers** (res#5).
- **Settings' line says "didn't answer" for a 451** (geo#2).
- **Which account's collateral a review names** (worker#7), and **an unreachable giveme.my isn't a review to build again** (res n4).
- **The CLI:** `--own-collateral`'s one pick (cli#5) and its untested commands (cli#7); `create` and `util extract` (N1).

## The release prep

On this branch, with the fixes:
- **The wallet is 1.11.0.**
  - **Tokens:** unchanged, 32 on mainnet and 2 on preprod.
  - **The DRep lists,** recorded 2026-12-02: mainnet names 443 of 1,046 (one committed DRep is no longer registered, 7 keep their committed names, 19 ask not to be listed); preprod 64 of 301 (one committed DRep now asks not to be listed).
  - **The pools' head start:** preprod gains one pool, v2 with 100 ₳ boxes (`b62e6dc5`), 5 to 6; mainnet keeps its 2. Both heights move. No mainnet pool is new, so there's nothing for the registry.
    - It's the first v2 ADA pool bundled that isn't the 5 ₳ one. A return's spare ADA and its session's collateral still go into the 5 ₳ pool alone (`adaPoolOf` takes a box of exactly 5 ₳), and come back directly where the 100 ₳ pool is the only one: `lovejoin-retired.test.ts` holds both, and fails with that rule loosened.
    - On preprod, ADA's tile lists it beside the 5 ₳ pool from a wallet's first look, as it would once discovery found it.
  - **The data layer's decimals:** unchanged, 1,179 tokens.
  - **The store images:** not made again. The five show none of the changed screens.
- **The CLI and the contracts are 0.9.0** (the toml files, `Cargo.lock`, RELEASE.md's lines, the root CLAUDE.md's "today"). What changed in the published crates' API since 0.8.0:
  - seedelf-core: `address::stake_key` is `legacy_stake_key`, and `dapp_address` has no stake part (#438); `total_collateral`, `build::spends_scripts_alone`, `build::collateral_and_inputs`, `ScriptSpend::with_collateral` and `collateral_back_to`, and Lovejoin's `withdraw_account_collateral` are new; `build::collateral_signature`'s refusal no longer carries the answer.
  - seedelf-koios: `addresses_utxos` is new.
- **Strings:** six new (`collateral.giveme.up`, `.down`, `.notHere`, `.unused`, `worker.collateral.unexpected`, `lj.tail.ownCollateral`), none critical, each in three languages with its provenance. `collateral.fundFirst` gained a sentence. `worker.collateral.orAccount` is critical now that an alert shows it, and was read back blind in both languages with no correction.
- **The listing:** the fuller justification for giveme.my's host says the health check; the merged box is as it was.

## The checks

On the finished tree, before its commit, each on two cores:
- **Rust:**
  - `cargo test -p seedelf-core -p seedelf-wasm -p seedelf-cli --locked`: 1,077 passed, 14 ignored, none failed.
  - seedelf-data's geo tests (4) and edge tests (10).
  - `cargo fmt --check` and CI's clippy, in both workspaces.
- **The extension:**
  - typecheck;
  - Vitest's whole suite, once, mid-round: 4,955 passed and 3 failed, each accounted for and passing since (two older tests count what the Collateral page asks the worker, and now count the status line's request; one ran during a deliberate fail-first check);
  - then, on the finished tree, every changed or new test file (14 files, 299 tests) and the guards and their neighbours, the translations', the words', the wiring's and the lists' among them (56 files, 748 tests).
- **Not run by the lead: the multicore batch.** Both builds' whole Vitest suites, the e2e tests on the dev and store builds, and the release's two long tests are in one script outside git, `release-1.11.0-overnight.sh` in the reviews folder, the owner's to start. It tests the branch's tip. Until it or the PR's CI has run, the e2e tests haven't seen this tree: their fakes gained giveme.my's `/healthz`.

## What the PR's CI found

#441's first runs, on the checks the lead hadn't run:
- **Three of the WebAssembly's Node tests** (`wasm/tests/mint`, `transfer` and `withdraw.test.mjs`) still expected giveme.my's answer inside a refused collateral signature, which F5 took out. The Rust test of the same call had moved with the fix; these run on the built module. They hold the new words now, and that the answer isn't in them.
- **The advisories check** refused both lockfiles: every pin-project-lite before 0.2.19 was yanked on 2 December 2026, the day 0.2.19 came out. Not this PR's doing; it ran here because the PR changes a lockfile. Both lockfiles moved to 0.2.19 and nothing else, after a look at what it brings: no build script, no dependency, the macro's arms and its tests.
- **The head start's new preprod pool** failed one unit test and one e2e test on both builds. The unit test is a guard, and it did its work: it refuses a bundled v2 pool of other values until a test says what a return does with it. That test is written (*The release prep*), the guard names the pool, and the e2e test counts ADA's pools from the head start instead of expecting two.

## The live runs

All on preprod with test wallet A, restored into a fresh profile each run, Chromium started with `--host-resolver-rules` so that `giveme.my`, `www.giveme.my` and `mainnet.seedelf.logicalmechanism.io` don't resolve at all, as after a lapsed name. Koios was real. Every transaction below confirmed.

**Before any fix, on `f62d80e5`'s dev build:**
- **A Seedelf minted from the public account,** `5366c0d2`.
- **A private payment with giveme.my's collateral chosen** was refused one second after Send: "Couldn't reach giveme.my, which lends the collateral (Failed to fetch). Check your internet connection, VPN or ad blocker. Settings, Collateral can put up your public account's 5 ₳ instead, which ties the transaction to that account." With the name resolving to an address nothing answers at, the same words came after 20 seconds, the request's own limit.
- **The fresh restore found the 5 ₳ already set aside,** and the switch went on.
- **Under the account's collateral:** a private payment `36a2a18d`, a Make public `bca4695c`, a stealth mint `305141e0`, a removal into the private balance `03cbb4de`, and one into the public account `e154341d`.
- **Lovejoin,** preprod's 5 ₳ pool: two boxes in from the public account `11ca3bf0`, then one back paying its own way `90a81481`, and one with the private balance paying `dc6ed4a8`.
- **Hosts contacted in the whole run:** preprod.koios.rest, and www.giveme.my once, the refused request.

**Mainnet, read only, nothing sent** (the test wallet's phrase holds nothing there):
- **The server answering:** Home read 2.3 s after Restore, "Using Seedelf's data layer."
- **Its name not resolving:** Home read in 1.8 s through Koios; Settings said "Using Koios for your public account and your private balance until 09:20: Seedelf Wallet's own server didn't answer. The rest uses the server."
- **Its name resolving to an address nothing answers at:** each first read gave up at 10 s, then Koios; Home read in 11.9 s.

**After the fixes, on a dev build of the fixed tree,** the same run again:
- **giveme.my's line** on Settings → Collateral said "giveme.my isn't answering. Private payments need it, or the switch above.", then, with the switch on, "giveme.my isn't asked while this is on." One request went to `/healthz`, and failed.
- **Every transaction states its total collateral on chain,** read back from Koios's `tx_cbor`:
  - a private payment `73c5712d`: 921 bytes where the unfixed build's was 915, key 17 = 350,679, 3/2 of its 233,786 fee;
  - a stealth mint `85a65127`: 383,979;
  - a box back paying its own way `398f1058`: 442,467;
  - a box back with the private balance paying `0a14c304`: 526,539;
  - a mix from the public account, 1 box, 5 transactions, its last mix `3ead5541`: 1,242,041, 3/2 of its fee and a lovelace.
- **And the rest:** a Make public `8110950a`, the two removals `67b2c7dc` and `2da33f9d`, the two boxes in `7856b0ba`.

**And once more on a build of the finished tree,** after the last look's fixes, since one of them is on every Send under the account's collateral: the same nine transactions, all confirmed, the refusal and the line's two readings as before. A private payment `9b0bc300`, a Make public `29a7936b`, a stealth mint `2efba3e7`, the removals `6a51f112` and `101ccf30`, two boxes in `1cb74f17`, and back, `414ce2e7` and `4e44082d`.

**Not run live:** a private session's funding and return under the account's collateral, an order's cancel and a pool's start (their builders state the total too, and the unit tests hold them); a submit on mainnet with the server gone (no real money is spent in a test).

## For the owner

- **The dates:** the policy's and the terms' entries say 2 December 2026. If this merges on a later day, move both pages' entry and Effective line to the merge day in its last commit (one entry, never two).
- **The data layer changed** (`geo.rs`, the list's header), so after the merge: Actions → *Data layer deploy*, `deploy`, approved, then `status` and `/health`, before the package (development.md, step 7). An API whose list isn't whole no longer starts, and the deploy script puts the last build back by itself.
- **The CLI's 0.9.0 is on this branch** (the toml files, `Cargo.lock`, RELEASE.md's lines), so RELEASE.md's first block is skipped: after the merge, its second block tags `main`'s tip.
- **giveme.my:** nothing here needs a change there. Its `/healthz` is what the new line asks.
- **The batch:** the multicore batch hasn't run (*The checks*), and it's yours to start. The PR's CI is the first run of the e2e tests on this tree.
- **The listing:** the description gained the terms' line in #438, and the regions changed; no permission changed. The five store images show none of the changed screens, so none were made again.
- **The calls left with you** are the three ❓ lines this review added to the backlog: a smaller collateral than 5 ₳, Koios only before the first restore, and a data layer that never answers.
- **If the company ever does stop:** the server's name is what every installed wallet asks first. Keeping the name, or shipping a last version with the server left out, is what keeps a stranger from answering in its place. The page tells users to turn Koios only on.

## Lessons

- **Ask the owner's question of the running wallet, first.** Blocking the services' names in the browser and sending real transactions took ten minutes, and it showed both that the goal held and how each failure reads on screen, before any reviewer reported.
- **The same finding from three lenses is the one to fix at the root.** The total collateral was a low to the reviewer who read the builder, a medium to the one who read the CLI, and a high to the one who asked what a stranger at a lapsed name could do. Each was right about what it saw.
- **A new field in a transaction moves fewer pins than feared, and a real network says more than any of them.** Two pinned tests moved in 950; the ledger taking the field on preprod is what showed it right.
- **A reviewer resumed as the fixer of its own findings keeps what it learnt,** and each test is still seen failing first: the reproduction for cli#5 never reached its case, and that fix was dropped for want of one.
- **A list's refresh is a change like any other.** The pools' head start was refreshed after the whole unit suite's one run, and only the guards the lead thought of ran after it: the one that mattered wasn't among them. After a refresh, run every test that reads the refreshed file, found by searching for its name.
- **The fixes still broke where two met, and so did the lead's own words.** The last look's two mediums were a fix that didn't share the rule of the code it guarded (F1), and a figure the lead wrote into the users' page without building it (F2). A number in a page users act on gets a test.

## The IDs

`rust#`, `worker#`, `res#` (and its nits `n1` to `n4`), `cli#`, `geo#`: round one's five reviewers. `F#`: the last look.
