# Chunk 59 · Refactoring for upkeep

**Status: ⬜ not started.** Nothing is built. Written 2026-12-08 at the owner's ask, during the feature freeze. This plan lands on its own branch, `web-wallet/refactor-plan` from `main`. Each step gets its own branch, `web-wallet/refactor-<step>`, and its own PRs.

**What the owner asked (2026-12-08):**
- The goal: "The ideal outcome is that Seedelf becomes boring to maintain. It works, it is reliable, it is well tested, and you can spend your working hours getting people to use it rather than continually modifying it and not you reading huge files all over the place."
- The freeze, in their words: "make the ux amazing for new users and do some refactoring so future work is easier".
- This chunk is the second half only: "just focus on the refactor part of it. Since that will help on the dev side. The other agents are working on the ux side right now".

**The frame:**
- **Small files are the goal.** The biggest files are also the ones that change most, so nearly every change starts by reading one of them whole. After this chunk, a change reads the module it touches.
- **A split moves code and changes nothing else** [choice]. No behaviour change, no rename, no fix in the same PR. A bug found along the way goes into [backlog.md](../backlog.md) or a PR of its own.
- **Every import path stays** [choice]. The original file stays where it is and re-exports what moved. In TypeScript that's named `export { … } from` lines. In Rust it's private `mod x;` children and `pub use` / `pub(crate) use`. Callers, tests, fuzz targets and the published `seedelf-core` API don't change.
- **A script checks each split** (59a). Every line a split removes must reappear somewhere, apart from imports, re-exports and visibility. What's left over is listed in the PR, line by line, so a review of a 2,000-line move takes minutes.
- **The screens wait for the UX work** [choice]. Other sessions are changing them now, and a split under them would cause conflicts on both sides. They're listed in 59g and mapped once that work lands.
- **Splits come in two kinds.** A move-only split (59b to 59e) can't shrink the four big worker classes, because TypeScript can't spread one class over several files without changing code. Breaking those classes up is a different kind of work, and the owner's call (59f).

**The marks:**
- **[code]:** read in this repository at `5131bb1a`.
- **[assumed]:** nothing here proves it.
- **[choice]:** a call this plan makes, which the owner can overturn.

## What was measured

From `main` at `5131bb1a`, 2026-12-08 [code]. "Changes" counts commits that touched the file in the 30 days before.

| File | Lines | Changes | Shape |
|---|---|---|---|
| `extension/src/background/messaging.ts` | 10,404 | 39 | `MessagingService`, 8,157 lines (78%); 2,250 lines of module-level types, records, errors and helpers |
| `extension/src/background/lovejoin.ts` | 8,753 | 17 | `LovejoinService`, 5,708 lines (65%); 3,045 lines of pure module-level code |
| `wasm/src/lib.rs` | 8,718 | 29 | an inline `pub mod api`, lines 35–6971, with no `#[wasm_bindgen]` inside; the exports after it. Since chunk 60's 60a the exports are `wasm/src/bindings.rs` (1,767 lines, behind the default `bindings` feature), and `lib.rs` is 6,971 lines with `api` where it was |
| `extension/src/background/sessions.ts` | 7,374 | 16 | `SessionService`, 5,141 lines (69%) |
| `seedelf-core/src/build.rs` | 7,150 | 19 | the network-free builders; 582 lines of inline tests |
| `extension/src/ui/screens/Lovejoin.tsx` | 4,327 | 5 | a screen (59g) |
| `extension/src/shared/rpc.ts` | 3,942 | 27 | the UI↔worker protocol: types by area, then `interface Requests` and `REQUEST_LIST` |
| `extension/src/ui/screens/Swaps.tsx` | 3,583 | 7 | a screen (59g) |
| `extension/src/background/dapp.ts` | 3,385 | 11 | `DappService`, 2,517 lines (74%) |
| `wasm/src/lovejoin.rs` | 3,246 | 7 | the wasm side's Lovejoin flows |
| `seedelf-data/api/src/messaging/list.rs` | 3,231 | 6 | the relay's certificate list; 44% inline tests |
| `seedelf-core/src/lovejoin/mod.rs` | 2,998 | 10 | core's Lovejoin builders, beside five existing children |
| `seedelf-data/api/src/messaging/mod.rs` | 2,927 | 12 | the relay's pools, files and routes; 30% tests |
| `wasm/src/cip30.rs` | 2,715 | 9 | the connector's encoding, inspection and signing |
| `extension/src/ui/screens/Messages.tsx` | 2,498 | 20 | a screen (59g) |
| `seedelf-data/api/src/edge.rs` | 2,176 | 6 | the edge in front of every route; 30% tests |

Paths are from `seedelf-platform/seedelf-web-wallet/` for `extension/` and `wasm/`, and from `seedelf-platform/` for `seedelf-core/`.

**Tests and CI, the same day** [code]:
- **The merge of #458 took 33 minutes.** By job: unit (preprod-only) 31, unit (default) 20, rust 12, e2e 12, store 11.
- **The unit suite is the long pole.** In the preprod-only job, 455 Vitest files took 3,509 s of test time, 1,227 s wall. The 22 files over 30 s took 1,519 s of it (43%). The slowest was `lovejoin-planner.test.ts`, at 238 s.
- **The e2e project runs two files**, `extension.spec.ts` (6,608 lines, 114 tests) and `messaging.spec.ts`. Playwright spreads files over its workers and runs one file's tests in order, so nearly all of e2e runs in one worker.
- **The biggest test files:** core's `mint_test.rs` 7,134 lines, `e2e/extension.spec.ts` 6,608, wasm's `api_test.rs` 5,592.

## The rules for every split

### Before it starts
- **Check for open work on the file.** Run `gh pr list`, and `git log origin/<branch> -- <file>` for each open branch. A file another session has open waits, or the owner says go.
- **Find every test that reads the file's text.** Grep the tests for its name, literal and built (`new URL(…)`, `join(…)`, `include_str!`, `read_dir`). Each guard found must still guard after the split. The ones known today are listed below.

### The move
- **TypeScript:**
  - The original file stays as the barrel, with named `export { … } from` and `export type { … } from`. `tests/i18n-worker-reasons.test.ts` follows named re-exports, not `export *` [code].
  - Moved modules import each other from the file that defines a name, never through the barrel, so no new import cycle appears.
  - Nothing moved may read another module at load time that it didn't read before. Known load-time reads: `MAX_CHAIN_MIXES` calls `mixesPerBox`, `RECORD_KEEP_MS` reads `SPENT_KEEP_MS`, messaging's `NAME_CHARS` reads rpc.ts, sessions' `LISTED` reads `tokens/list.json`. An ES cycle with a load-time read throws at import.
  - `lovejoin.ts` and `coin-control.ts` already import each other, safely, because each uses the other only inside functions. Keep it that way.
  - `t()` stays lazy in moved code: a module-level `t("key")` binds English at import, and `i18n-assembly.test.ts` refuses one.
- **Rust:**
  - The original file stays as the parent, beside a folder of its children (`src/build.rs` beside `src/build/`). Children are private `mod x;`, re-exported with explicit `pub use` and `pub(crate) use` lists, never `pub mod`, which would add public paths.
  - An item that several seams use stays in the parent: a child sees its parent's private items, but not its siblings'. Where the parent or a sibling needs a child's item, it becomes `pub(super)`. Visibility never widens past the crate.
  - `include_str!` paths are relative to their file. A move into a child of `build.rs`, `list.rs` or `edge.rs` goes one folder deeper and needs one more `../`. A move into a child of `lib.rs` or `mod.rs` doesn't.
  - Clippy runs with `-D warnings` on `seedelf-wasm` and `seedelf-data`, so an import left unused in a parent fails CI. `seedelf-core` isn't clippy-gated.
  - `src/build.rs` in `seedelf-core` is a module, not a Cargo build script. The crate has none, so `src/build/` is safe.

### The checks, in the PR
- **The move check's output** (59a): what's left over after every removed line is matched to an added one. Only imports, re-exports, visibility and `include_str!` depth may be left, each listed.
- **Light runs only on the machine** (the owner's rule: nothing that takes most of the cores without their word): typecheck or `cargo check -j 2`, clippy for the crate, and the tests of the moved area with `--maxWorkers=2`. CI runs the full suites on the PR.
- **TypeScript:** the build's file list in `dist/` is the same as before, and the worker is still the one chunk `sw.js`. The `seedelf-worker-alone` check in `vite.config.ts` already stops a page from importing it.
- **wasm:** the sorted `pkg/seedelf_wasm.d.ts` is the same before and after. JS names come from `js_name` or the Rust name, never the module path [assumed], and this proves it each time. The `.wasm` bytes do change, because panic messages carry a file and line.
- **seedelf-core:** the public API is unchanged. Use `cargo semver-checks` against the published 0.9.0 if it's installed [choice]. If it isn't, the PR lists every `pub use` and notes that the CLI, the wasm and core's tests all build.
- **The sizes:** the PR says each file's lines before and after, and this plan's table is updated.

### Docs
- **The parent files stay, so links to them stay valid.** Root `CLAUDE.md`, `seedelf-platform/CLAUDE.md`, `README.md`, `architecture.md` and `keys-and-accounts.md` name these files by path. A sentence that names a moved item's file ("`Sent` in `edge.rs`") is updated in the same PR.
- **[joint-security.md](../../../seedelf-messaging/docs/joint-security.md) cites lines** in `lib.rs`, wasm's `lovejoin.rs`, core's `lovejoin/mod.rs` and `build.rs`. The root CLAUDE.md says that inventory stays current. 59a changes those cites to file and function name, so later splits don't churn the key inventory.
- **The archive isn't touched.** Archived plans and reviews cite old lines on purpose: they're records of their commit.

## Guards that read source, known today

Each of these quietly stops guarding, or fails, if the code it reads moves [code]:

| Test | What it reads | What a split must do |
|---|---|---|
| `extension/tests/worker-messaging-wiring.test.ts:242–289` | the top level of `src/background/` only; `keepAlive` in exactly `messaging.ts` and `sw.ts`; `private async solve(` in `messaging.ts`; a list of files that may call `setTimeout` | 59a makes the listing recurse. `solve` stays in `messaging.ts`. If `MessagingDeps` (which declares `keepAlive`) moves, the expected list is updated in that PR |
| `extension/tests/tx-view.test.ts:43–47` | the top level of `src/background/`, for built `seedelf.*` keys | 59a makes it recurse |
| `extension/tests/messaging-open.test.ts:92–115` | the top level of `src/background/`, for `new PreferencesService(` | 59a makes it recurse |
| `extension/tests/i18n-worker-reasons.test.ts:573–592` | the file each critical worker reason is given in, `background/sessions.ts` or `background/lovejoin.ts`; it follows `this.method()` only inside one file | Leave in place the code its table names: sessions' `new Refused` sites, `skipped` assignments and `poolShort`; lovejoin's `new LovejoinSkipped` sites and `unusableReason`. Phase 2 (59f) extends its lookup across files |
| `extension/tests/messaging-callers.test.ts:29` | `shared/rpc.ts`, from `export interface Requests {` | `Requests` stays in rpc.ts |
| `wasm/tests/readme_test.rs:60` | the top level of `wasm/src/` only, for more than 80 exports | Export files go directly in `src/`, or 59a makes it recurse |
| `seedelf-data/api/tests/messaging_words.rs:18–19` | `src/messaging/mod.rs` and `src/edge.rs`, up to the first `#[cfg(test)]` | The routes stay in `mod.rs` and the refusals in `edge.rs`. A test module moved out is declared last in its file |
| `extension/tests/messaging-refusals.test.ts:42` | `wasm/src/messaging.rs` | Not split here. Move nothing into or out of it |

Other source readers (`i18n-assembly`, `shown-text`, `words`, `date-locale`, `phrase-translate`, `scripts/i18n-critical.mjs`) walk subfolders, and `import-boundaries` follows `index.ts`. They pick up new files by themselves.

## Steps

### 59a ⬜ The tools (one PR, light)

- **The move check:** `extension/scripts/move-check.mjs` [choice], run as `node scripts/move-check.mjs <base> [<head>]` on any paths, TypeScript or Rust. It compares the multiset of trimmed, non-blank lines removed in the diff with those added. It sets aside import, `use`, `mod`, re-export and visibility-only differences (`export `, `pub(super) `, `pub(crate) `) and `include_str!` depth, and lists them. It prints every other line that doesn't match, and exits non-zero if there is one. Its own test: a planted one-character change inside a moved function is caught.
- **The listings recurse:** the three `src/background/` listings above, and `readme_test.rs`'s. This is a test-only change, and it can only add coverage. Each test still passes on today's tree, and each still fails when the code it guards is removed (shown once, by hand, in the PR).
- **joint-security.md cites names, not lines:** every `file:line` in it becomes the file and the function or item. The meaning doesn't change, and the PR says so.

**Done means:** the script is merged with its test, the four listings recurse, and the key inventory carries no line numbers.

### 59b ⬜ The free wins in Rust (three PRs)

UX work rarely reaches these files [assumed], so this goes first. The check for open work still runs. Each one is a verbatim move.

1. **wasm `lib.rs`: `pub mod api { … }` into `src/api.rs`** with `pub mod api;`, de-indented by four spaces. About 6,900 lines leave `lib.rs`. It changes no visibility, no `include_str!` and no export.
2. **The data layer's inline tests out** (its own PR: its own workspace and CI). `messaging/list.rs`'s tests into `messaging/list/tests.rs` (about 1,430 lines), still `#[cfg(test)] pub(crate) mod tests;`, because `mod.rs`'s tests call `list::tests::shaped` and `listed`. `messaging/mod.rs`'s tests into `messaging/tests.rs` (about 870). `edge.rs`'s tests into `edge/tests.rs` (about 650). Each `mod tests;` line stays last in its file, for `messaging_words.rs`. No deploy: the binary does the same.
3. **Core's inline tests out:** `build.rs`'s `too_many_by_count` and `exact_costs` into `src/build/` (about 580 lines, five `include_str!` paths one level deeper); `lovejoin/mod.rs`'s tests into `lovejoin/tests.rs` (139 lines, same folder, paths unchanged).

**Done means:** about 10,500 lines are out of the six files, and CI is green with no test changed.

### 59c ⬜ The Rust seams (one PR a file)

Children of each parent, with the parent keeping what several seams share. The maps are the ones read for this plan. Each session checks them against the code as it is then.

- **`seedelf-core/src/build.rs`** keeps fees and limits, `settle` and `Patches`, outputs and errors (about 650 lines). Children: `account`, `budget`, `script_spend`, `histories`, `select`, `exact`, `inputs`, `spends`, `account_mint`, each 330 to 1,035 lines. About 85 public names leave through `pub use`. 13 crate-internal ones (`Patches`, `settle`, `built_with`, `expiring`, `change_outputs`, `minimum_change`, `NotEnough`, `FIRST_DRAFT_FEE`, `collateral_back`, `select_script_inputs`, `account_inputs`, `account_collateral`, `GUESSED_MOST_INPUTS`) leave through `pub(crate) use`. The private items used across seams (`Histories`' field `purpose` and `blind()`, `known_largest_first`, `more_mixed`, `policy_hash`, `check_register`, `check_payable`, `paying`, `pay_address`, `ada`, `lovelace_of`, `holds_tokens`) stay in the parent or become `pub(super)`. Start with `exact` (935 self-contained lines, four `pub(super)`).
- **`seedelf-core/src/lovejoin/mod.rs`** keeps `Protocol`, the box and coin types, the datum and PlutusData helpers and `shuffle` (about 700 lines). New siblings: `deposit`, `mix`, `withdraw`, `funding`, `chain`. `MIX_DRAFT_FEE` sits in funding and is used by mix: it stays in the parent. Start with `withdraw` (650 lines).
- **wasm `src/api.rs`** (after 59b) keeps the shared types, keys and signing, and the spend core (about 700 lines). `chain_of` is used at 19 sites and `prove_with` at 12. Children: `account`, `dex`, `session`, `classes`, `mint`, `transfer`, `withdraw`, `parts` with `parts/worth`, `sign`. Each `include_str!` gains one `../`. `guard_tests` reads across seams: it stays in `api.rs`.
- **wasm exports:** out of `bindings.rs` (where chunk 60's 60a put them, behind the `bindings` feature) into its children (sessions and Lovejoin and DEX; phrases and builders; cip30 and decode; messaging), which the feature then gates with it. The key classes (`SeedelfKey`, `MessagingKey`, `WasmRegister`, `WasmProof`, `Wiped`) stay in `bindings.rs`, whose children can read their private fields. There is still exactly one `#[wasm_bindgen(start)]`.
- **wasm `src/lovejoin.rs`** keeps the shared helpers and the chain types (about 500 lines). Children: `tail`, `pool_view`, `holdings`, `plan`, `chain`, `funding`, `account_chain`, `withdraw`, `box_value`. Start with `withdraw`: its helpers `our_box` and `withdrawing` are used only there.
- **wasm `src/cip30.rs`** keeps the row types, `Amount`, `Keys`, `Signer`, `Spender` and what `decode.rs` imports (about 700 lines). Children: `view`, `summary`, `inspect`, `sign`, `data`. `inspect` is one function of 880 lines and moves whole. Start with `data` (CIP-8 signing, self-contained).
- **The data layer:** `list.rs` gains `withdrawn`, `judge` and `snapshot` children. `messaging/mod.rs` keeps its configs and every route (for `messaging_words.rs`) and gains `relay` and `files` siblings. `files` isn't named `pool`, because `messaging/pool.rs` is already the envelope pool. `edge.rs` keeps `Reserve` (named in the data layer's README) and gains `sent` and `egress`. `fuzz/relay` calls `list::Snapshot::decode`, `list::Withdrawals::decode` and `pool::Snapshot::decode`: those paths stay.

**Done means:** no Rust file in this list is over about 1,500 lines but `cip30/inspect.rs` (one function) and `script_spend.rs` (one impl of 800 lines).

### 59d ⬜ The TypeScript module level (one PR a file)

These files are where the UX sessions also work, so the check for open work comes first, every time. A split is mechanical: when `main` moves under one, redo it from the new `main` rather than merging conflicts [choice].

- **`shared/rpc.ts`, first** [choice]: almost all types, which disappear at run time, so `tsc` proves the split. Out by area into `shared/rpc/`: core, messaging, staking and governance, payments, the dApp summary, the transaction view, dApp approvals, swap, sessions, Lovejoin (100 to 520 lines each). `interface Requests` (557 lines), `REQUEST_LIST`, `isMessage`, `UI_PORT` and the events stay in rpc.ts. The compile-time check that every request is listed needs them together, and `messaging-callers.test.ts` reads `Requests` there. Its 99 importers in `src/` and 152 in the tests are untouched.
- **`background/lovejoin.ts`:** about 3,000 lines of pure module-level code into `background/lovejoin/`: `chain-pump`, `pool-types` (not `pools`, beside the existing `lovejoin-pools.ts`), `records` (with `OutRef` and `ref`), `timing`, `schedule`, `width`. `unusableReason`, and whatever gives `new LovejoinSkipped`, stay, for `i18n-worker-reasons`. Start with `schedule` (850 lines of pure functions, no `t()`).
- **`background/sessions.ts`:** `constants`, `records`, `swap-ask`, `record-state`, `views`, `order-checks`. `Refused`, `poolShort` and the order checks that give `new Refused` stay until 59f, because `i18n-worker-reasons` names `sessions.ts` for them. Start with `record-state` (620 lines of predicates).
- **`background/dapp.ts`:** `limits`, `types`, `helpers`. Start with `helpers`.
- **`background/messaging.ts`:** `constants`, `types`, `records`, `errors`, `codec`. Start with types and records (lines 527–1441, about 915, nearly all types). This file has the most commits, so pick a gap between them.

**Done means:** rpc.ts is about 950 lines. The four worker files hold their class, their imports and little else: messaging about 8,400 lines, lovejoin about 5,900, sessions about 5,700 (with what stays for the guard), dapp about 2,650.

### 59e ⬜ The test files (two PRs, then a look)

- **e2e:** `extension.spec.ts` split by area into several spec files, with the project's `testMatch` made a glob. It has no `describe.serial` and no `beforeAll` [code], so its tests don't share state. Playwright then runs those files in parallel [assumed: the gain is measured in the PR]. Stress the new files under a two-CPU `taskset` in both builds before CI, as for any new e2e test.
- **Rust's big test files:** `mint_test.rs` and wasm's `api_test.rs` become modules of one test binary each (`tests/mint/main.rs` beside its modules), not separate files in `tests/`. Each file there is its own binary and its own link, which would make CI slower.
- **A look at the slow unit tests** (no code): why the 22 files over 30 s take 43% of the suite, file by file, with a timing on two cores. The outcome is a backlog line per fix worth making, not a change here.

**Done means:** the e2e job's time and the reasons for the slow files are recorded in this plan.

### 59f ❓ Phase 2: breaking up the four worker classes

Not started unless the owner says so (call 1). Move-only can't reach these classes, so this step changes code on purpose. It keeps behaviour, but it isn't a move.

- **Order, by how tangled each class is** [code]:
  - `DappService`: 18 fields, mostly one section's each, and dividers already there.
  - `LovejoinService`: 16 fields, none used in more than two groups.
  - `SessionService`: 8 fields; `seen` is used in all three sections.
  - `MessagingService`: about 90 fields shared across ten sections, under one queue.
- **The shape** [choice, to be tried on dapp first]: each section becomes its own class, holding its own fields. The service keeps the queue, builds the sections and hands each one what it needs. The service's methods that the screens and `sw.ts` call keep their names.
- **What it costs:**
  - Tests that cast to private members (messaging's `readList`, `roomsHeld`, `work`, `lists` and others) change.
  - `i18n-worker-reasons` must follow `this.method()` across files first.
  - Each PR gets the full suites and a fresh-context review of the diff alone, as a code change does.
- **One class at a time,** never while a UX branch has that file open.

**Done means:** for each class the owner takes, the service file is under about 1,500 lines.

### 59g ⬜ The screens, after the UX work

`Lovejoin.tsx` (4,327), `Swaps.tsx` (3,583), `Messages.tsx` (2,498), `Home.tsx` (1,835), `Settings.tsx` (1,755), `DappApprovals.tsx` (1,482). Not mapped now: the UX sessions are changing them [choice]. Each screen is mapped and split once its UX work has merged, with the same rules: components that are already separate functions move whole, and one big component is a 59f-style change. Tests reading screens by name (`i18n` screens, `Settings`, `Lovejoin`, `DappApprovals`) are checked first.

## Not in this chunk

- Any behaviour change, rename or fix. They go in the backlog, or a PR of their own.
- New dependencies, frameworks or patterns: no state library, no dependency injection, no class hierarchy for its own sake.
- Removing code nothing calls. Worth doing after the splits, with its own evidence, as a backlog line.
- The second tier, 1,400 to 1,750 lines each: wasm `decode.rs` and `messaging.rs`, core `orders.rs`, `seedelf-koios`'s `koios.rs`, and the worker's `koios.ts`, `pending.ts` and `activity.ts`. They can follow once the rules have been proven.
- `seedelf-crypto`, `seedelf-messaging` and the contracts. They aren't large, and they're where a careless move costs most.

## What doesn't change

- What the wallet, the CLI and the data layer do. No string changes, so no back-translation and no privacy policy entry.
- Every import path, the published `seedelf-core` API, and the wasm's JS names.
- The deployed contracts, the v1 derivation and the proofs. The proofs are about the deployed bytes, not the Rust source.
- Releases. A split rides on the next release and needs no store upload or deploy of its own.

## The owner's calls

Each has a recommendation, which the owner can overturn.

1. ❓ **Phase 2 (59f): break up the four worker classes, with code changes.**
   - **Recommended:** yes, after 59b to 59d, starting with `DappService` as a pilot, then deciding on the rest from how it went.
   - **The alternative:** stop at move-only.
   - **Who loses what:** no user sees a difference either way. A rework of the worker's classes can bring a bug the tests miss, in code that moves money or reads messages. Without it, `MessagingService` stays an 8,000-line class that every change to Messages reads whole.
2. ❓ **When the TypeScript splits run, beside the UX sessions.**
   - **Recommended:** file by file, between the UX sessions' merges. Rust first, because UX work rarely reaches it. Then each TypeScript file once no open branch has it, redone from `main` rather than merged by hand if one opens meanwhile.
   - **The alternative:** wait until the UX round has merged.
   - **Who loses what:** interleaving finishes sooner, but a UX session may find a file moved under its branch and have to rebase. Waiting leaves the worker's files as they are until the UX round ends.

## Start here (for each step)

1. `git fetch origin`, then a branch `web-wallet/refactor-<step>` from `origin/main`. Check the branch and `git status --short` in the same command before every commit. Use a worktree if other sessions are working in the main folder.
2. Read this plan's rules, and the step's map. Check the map against the file as it is now: the line numbers here are from `5131bb1a`.
3. Check for open work on the file. If there is any, ask the owner.
4. List the tests that read the file's text: the table above, plus a fresh grep.
5. Move. Run the move check, the light checks and the moved area's tests on two cores.
6. Open the PR with the move check's output, the guards and the sizes. Update this plan: the step's status and the table's sizes.

When the last step the owner takes has merged, what still holds goes into [development.md](../development.md): the split rules, the move check and the guard table. The plan then moves to the archive, as [the plans README](README.md) says.
