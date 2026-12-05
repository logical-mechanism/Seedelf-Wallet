# Chunk 56 · Messages on mainnet

**Status: 🚧 56a open** (from 1.10.0 on, beside the other steps). **✅ 56b** merged (#427), its design since dropped. **⛔ 56c stopped** (2026-11-29, below), its work parked and the docs corrected. **✅ 56f** (#429, deployed 2026-11-30, its live test and off-switch drill passed). **✅ 56e** in two PRs, both merged on 2026-11-30 (#431, #433; each with its review, below). **🚧 The light 56h:** steps 1 and 2 done (#435, the kit); step 3 done (2026-11-30, #437, merged 2026-12-01): the lenses, the fixes, their review, and the overnight batch, all 16 steps passed. Next the relay's deploy, then the live runs. **Then 56i, in a 1.11.x patch after 1.11.0** (the owner, 2026-12-01): 1.11.0 is a feature release of its own, with Messages still on preprod only. The handoff below. Written 2026-11-29, during chunk 55's gate (55h), on `web-wallet/messaging-key-gate`, and committed with it. Each step gets its own branch, `web-wallet/messaging-mainnet-<step>`, and its own PR from `main`, as chunks 54's and 55's steps do.

**Chunks 54 and 55 are closed,** and their plans are in the archive: [chunk-54-messaging.md](../archive/plans/chunk-54-messaging.md) and [chunk-55-messaging-key.md](../archive/plans/chunk-55-messaging-key.md). The lists this plan takes from them are there: chunk 54's *Before Messages opens on mainnet* and *For 1.10.x*, and chunk 55's *Left for 1.10.x* (in 55b's section).

**HANDOFF (2026-11-30, after #433; step 3 put in phases with #435, the owner's ask): START HERE.** For the session that takes the light 56h: this block, 56h's section and the files they name are all it needs.
- **The opening moves to a 1.11.x patch (the owner, 2026-12-01).** 1.11.0 is a feature release unrelated to Messages, and it ships with Messages on preprod only. `MESSAGING_NETWORKS` stays `["preprod"]` (networks.ts), and messaging-open.test.ts pins it there, so nothing in the code changes for it. 56i then opens mainnet in a patch after 1.11.0, otherwise as planned.
  - **1.11.0 carries 56e's and 56h's worker changes** to preprod's Messages. 56h's review covers them (`web-wallet/1.10.0` to dc5c919d), so 1.11.0's own gate reviews Messages from dc5c919d on.
  - **Step 4's preprod run is also 1.11.0's** Messages item in development.md's *Preprod checklist before a release*: one run can serve both.
  - The docs outside this plan say "preprod only for now" and "a later release", never a version, so they stay true.
- **Step 3 as it stands (2026-11-30, after the overnight batch): read this first.**
  - **3a to 3d are done:** seven lenses, the lead's checks and fixes, a review of the merged fixes, a last look at what that review led to, and the overnight batch. No critical finding, and no way to the funds key. The record is in 56h's section (*The review of what changed*), and whole in `Seedelf-Wallet-reviews/1.11.0/gate56h/`: `FIXES.md` first, then `overnight-summary.txt`.
  - **The fixes** are #437, on `web-wallet/messaging-mainnet-review`, in the worktree `~/.cache/seedelf-56h/fix/tree`. That worktree and the lenses' beside it (`review/`, `merged/`, `merged2/`) can go once #437 is merged.
  - **3d passed** at 8b625639, all 16 steps (56h's section has the counts).
  - **#437 merged** (dc5c919d, 2026-12-01). **Next, the relay's deploy,** the owner's to approve: seedelf-data changed (the withdrawn file's second write). Then step 4's live runs.
  - **The owner's calls this review sharpened:** call 2 (*The owner's calls*, with what the privacy lens found), and Show my Seedelf's one press (56h's section).
- **Where it stands:**
  - `main` holds every step so far: #427 (56b), #428 (56c stopped), #429 and #430 (56f, the relay, deployed), #431 and #432 (56e's first PR and its handoff), and **#433, 56e's second PR** (merged 2026-11-30). 56e is done: each item in its section is fixed with a test that fails without its fix, shown moot, or a backlog line, and both reviews' findings are fixed. CI was green, and the e2e tests passed under a 2-CPU taskset on the dev and store builds.
  - seedelf-data hasn't changed since 56f's deploy (#429), so the relay that's running is `main`'s.
  - The main folder's `extension/dist/` is still 56c's half-built dev build (2026-11-29 18:47). Build in a worktree, and tell the owner to rebuild from `main` before reloading the extension.
- **The light 56h** (its section below; the owner, 2026-11-29: only this part holds the opening). In this order, since a dependency bump changes the code the review reads:
  1. **`cargo-deny`'s advisories in CI:** a PR of its own, branch `web-wallet/messaging-mainnet-deny` from `main`. **✅ Built (2026-11-30):** what it fixed and what it ignores are in 56h's section. Left: the owner's merge, then the relay's deploy, since seedelf-data's lockfile changed.
     - **Where it began:** a first run on `main` (2026-11-30) found nine advisories in seedelf-platform and three in seedelf-data, each fixed with `cargo update -p <crate> --precise <version>` where a fix existed.
     - **Ignored, each traced in `deny.toml`:** `crypto-bigint` 0.5 under `uplc`'s `k256`, `h2` 0.3 under the CLI's `warp`, and `paste`. The other two unmaintained crates went: `chrono` from the CLI, and `pin-utils` with the `futures` crates 0.3.32.
     - **A bump in `seedelf-data/Cargo.lock` changes the relay's binary.** It needs a deploy through the workflow, the owner's to approve, before the live runs.
     - **When the job runs** [choice]: on a PR that changes what cargo-deny reads (a lockfile, a `Cargo.toml`, a `deny.toml`), and every Monday on `main`, where a new advisory shows first. A PR that changes only a `deny.toml` runs it alone.
  2. **The review kit refreshed. ✅ Done (2026-11-30)** in `Seedelf-Wallet-reviews/kit/`, beside the repository, not in git:
     - COMMON.md is on two keys in one instance, with a **This run** section the lead fills in before handing it out;
     - the lenses are rewritten (`key.md`, `worker.md`, `relay.md`, `privacy-claims.md`, `wallet-regressions.md`), `seams.md` is new, and `certificate-funds.md` runs alone or after COMMON;
     - `clean-room.md`, `arguments.md` and `timing.md` are still one-key: none of them is in the light part.
  3. **The review of what changed:** `web-wallet/1.10.0` (04fa046a) to `main` after step 1, which is #427 to #433 and #435.
     - **The code:** the worker (9 files of `extension/src`, +693 −149), its tests (25 files), the crates and bindings (15 files) and seedelf-data (8 files, +1,490 −82). Also joint-security.md, architecture.md and the relay's README.
     - **Four phases, light first and the multicore runs last** (the owner, 2026-11-30: the heavy tests go at the very end, in one batch the owner gives a night to).
       - **Light** means no build and no test, or at most two cores: `taskset -c 10,11`, cargo `-j 2` (`CARGO_BUILD_JOBS=2` for `wasm/build.sh`), Vitest `--maxWorkers=2`, one command at a time.
       - The owner keeps cores 0 to 9 for their own work through 3a to 3c.
       - Nothing outside 3d runs a whole suite, the e2e tests, a whole-workspace `cargo test` or clippy, or any command on more than two cores.
     - **3a. The lenses, read-only** (light: no build, no test):
       - **Seven fresh-context agents side by side,** one a lens, each with `model: "opus"` passed: keys, the certificate and funds, the worker, the relay, privacy claims, wallet regressions and seams.
       - **Tell the owner before starting:** seven Opus agents is a large token spend. Use a Workflow only if the owner asks for one.
       - **What each gets:** the kit's COMMON.md with **This run** filled in, its lens and the range. Never this plan, and never another lens's findings.
       - **This run says:**
         - work in a worktree of the merge commit, made with `git worktree add --detach`, never the main folder;
         - **run no cargo, npm, npx or node at all,** and no build: seven agents at even two cores each would take fourteen;
         - write a reproduction as a new untracked file, `zz-gate56h-<lens>-*`, with the exact command that runs it and what it should print, and **never run it**. Where a lens's *Run* names a test, the agent names it instead.
       - **The record:** `Seedelf-Wallet-reviews/1.11.0/gate56h/` (named when 1.11.0 was to open Messages on mainnet; it keeps the name), as 1.10.0's `gate55h/`. COMMON and each lens as handed out, and each report as `<lens>-report.md`.
     - **3b. The lead's checks and fixes** (light, one session):
       - **One build at two cores,** in the review's worktree: `npm ci` in `extension/`, then the WebAssembly (`taskset -c 10,11 env CARGO_BUILD_JOBS=2 ../wasm/build.sh`).
       - **Each reproduction alone, at two cores.** A finding counts only once its reproduction fails as its report says, or its trace holds when the lead reads it again.
       - **Fixes** on `web-wallet/messaging-mainnet-review` from `main`, in a worktree of its own. Each has a targeted test that fails without it, run at two cores.
     - **3c. A review of the merged fixes,** across areas: one fresh-context agent (Opus), read-only as 3a's, since fix rounds break where areas meet. Its findings go back to 3b.
     - **3d. The overnight batch: the multicore runs, at the very end,** on the owner's word.
       - **The lead writes it** as one script, `Seedelf-Wallet-reviews/1.11.0/gate56h/overnight.sh`, with every path written in. The owner gets one line to start it: `bash` and the script's path.
       - **It runs** in the fixes' worktree, each step under a memory cap (`systemd-run --user --scope -q -p MemoryMax=40G -p MemorySwapMax=0`, as seedelf-verification's check.sh does). It goes on past a failure, with no `set -e`, and writes each step's exit code, time and failing tail to `overnight-summary.txt` beside it.
       - **The steps, in order:**
         1. the dev build: `npm ci`, then `npm run build`;
         2. seedelf-platform: `cargo test --workspace --locked -j 8` and clippy as CI runs it, on `taskset -c 2-11`;
         3. seedelf-data: `cargo test --locked -j 8` and its clippy, offline (never `--ignored`);
         4. the extension's whole suite on `taskset -c 2-11` with `--maxWorkers=8`: `npm test`, then `VITE_ENABLE_MAINNET=false npm test`, as CI's two unit jobs;
         5. the e2e tests under a 2-CPU taskset on the dev build: `taskset -c 0,1 nice npx playwright test --project=extension --workers=2`, then `taskset -c 0,1 nice npm run e2e:data -- --workers=2`;
         6. the store build, `npm run build:store` (never `npm run package`, which writes the release zips), and step 5's extension run again on it.
       - **46 minutes** on warm targets, the first night (2026-11-30); planned as about three hours.
       - **The next session reads the summary.** A failure goes back to 3b, and the batch runs again another night. When it passes, the fixes' PR goes ready, and CI runs it all again on its own runners.
  4. **The live runs,** once 3d has passed, the fixes are merged, and the relay is deployed wherever seedelf-data changed:
     - **Preprod, two wallets:** the **Messages** item of development.md's *Preprod checklist before a release*.
       - Run it on a dev build of `main` built in a worktree. Its pinned ID is the one the relay's CORS takes; the store build loaded unpacked has none.
       - 1.10.0's harness may still be in `~/.cache/seedelf-gate-1.10.0/review2/live/`: `daemon.mjs`, `do.mjs`, and `notes.md`, which says how it ran. It has two wallets that each hold a preprod Seedelf, with B's phrase in `secrets/`, never printed.
       - For a long run, raise "Lock after", and set it back after.
     - **Mainnet, free:**
       - Use a dev build of `main` with mainnet added to `MESSAGING_NETWORKS`, in a scratch worktree, never committed, and a fresh wallet with no Seedelf and no ADA.
       - With Messages on, it reads mainnet's pool and list with 200s and posts nothing.
       - 56f's drill did this before 56e's changes. The made-up certificate (56f's live test, 2 of 2) and the off switch need no repeat unless seedelf-data changes.
     - **Call 1** decides whether a run between two of the owner's own mainnet wallets follows, on the opening's commit (56i). Asked 2026-11-30, open.
- **Not in the light part** (56h's section; none of it holds the opening): the clean room, the mutation passes, the written arguments, timing in Chrome's worker, the model's eight lemmas, and the optional fuzzing. Each states its GB, cores and hours before it starts.
- **How:** chunk 54's rules hold:
  - every state change goes through Messages' one queue;
  - nothing new reaches a server before the user turns Messages on;
  - en, es and ja;
  - every privacy note stays;
  - no keep-alive.

  The working rules:
  - **Light by default,** as step 3 says: at most two cores, one command at a time. Targeted tests: `taskset -c 10,11 npx vitest run tests/<file> -t '<name>' --maxWorkers=2`.
  - **The multicore runs are 3d's overnight batch,** at the review's very end. Any other heavy run needs the owner's OK first, with its cores, memory and time: the whole suite, the e2e tests, a whole-workspace `cargo test` or clippy. CI runs the suite on a PR without the owner's cores.
  - **Done means:**
    - the deny job is green on both lockfiles, with every ignore argued in `deny.toml`;
    - each lens's findings are fixed or stated, and the merged fixes are reviewed;
    - 3d's overnight batch passed, its summary in `gate56h/`;
    - the live runs passed and are recorded in 56h's section;
    - call 1 is decided.
- **Gotchas** (56e's first, then the earlier ones still live):
  - **Never a bare `cargo update`.** `wasm/build.sh` needs `wasm-bindgen-cli` at `Cargo.lock`'s version, and Pallas stays at 0.35 with `uplc` on it. Name each crate, with `--precise`.
  - **A call made outside Messages' queue captures its unlock** (`own`, `{ opened: this.opened() }`) and passes it to `admitted`. A copy the screens keep stays only while that unlock stands (56e's F1).
  - **A turn-on writes its mark, then the drop, then the choice.** Its tests don't depend on that order, and a hook anchors on a write after the choice (`stepDone`).
  - **minted-by.ts' writes go through `changeMintedAt`,** one chain a network, at module level. A test that watches its reads spies on `PrivateStore.prototype.get`, since the harness's Messages has a `TracedStore` of its own.
  - **A test whose first action must be a deletion runs on mainnet,** which is closed in the tests: on preprod, `withdrawalsThrough` reads first.
  - **Request timing never depends on what a lane found** (#431's high finding). A new timing rule gets a paired-worlds test like `messaging-skip-timing.test.ts`.
  - **No relay request waits on the wallet's rate limit** (`RateLimit.takeNow`, `RelayHeldBack`). A test's fake sleep must advance its clock.
  - **A restarted worker holds no records in memory:** read one (`readFor`) before writing to it.
  - **`gh pr edit` fails silently here:** use `gh api -X PATCH repos/logical-mechanism/Seedelf-Wallet/pulls/<n> -F body=@<file>`.
  - **In `seedelf-data`, never `cargo run`,** never a binary from `target/` and never a bare `cargo test -- --ignored`. Offline `cargo test` alone, and `cargo deny`, which reads only the lockfile and the advisory database. The live tests are the owner's.
  - **Playwright's debugger keeps the service worker running.**
  - **A job started with `&` inside a background command loses its notice.** Watch its summary file with an until-loop instead.
- **The owner's calls still open:**
  - **Call 1, the mainnet run:** needed for 56h's live runs. Recommended (b) if the owner has two wallets that each hold a mainnet Seedelf, else (a).
  - **Call 2, turning Messages off while few others use it:** it sets privacy.md's and the policy's words at 56i. Recommended (a).
  - **Call 3, certificates that expire and renew:** decided before 56i, since (b) changes a format and so lands in 56d, before the freeze. Recommended (b).
  - **56d, the derived draws:** recommended for the backlog.
  - **The optional fuzzing** in 56h.
- **After the light 56h:** 56i, the opening, in a release of its own: a 1.11.x patch after 1.11.0 (the owner, 2026-12-01).

**The isolation is stopped (2026-11-29).** A side session of the owner's (Fable 5.2) checked whether chunk 56 solves anything, with no code written and no audit, and found the split guards almost nothing. The lead checked its key claim against the code and agrees. The owner: "only real risk counts", and the owner asked for the plans to follow it.
- **Why:**
  - **The funds key already meets strangers' bytes in blst, and would after the split.** Every register at the wallet contract is 96 bytes a stranger chose. The funds scan decodes each with blst and multiplies it by x itself (`Register::is_owned`, seedelf-crypto/src/register.rs:185, through `G1Affine::from_compressed`, called for every contract UTxO from balances.ts:552 and contract-scan.ts). Anyone can post one for a minimum-ADA output, and it reaches every wallet, Messages on or off. So a blst bug of the kind the split feared reaches x through the chain, split or no split. 56b and 56c's reasoning missed it: the chain scan does the same decode and multiply, with the funds key.
  - **Little else is left to guard.** seedelf-messaging forbids `unsafe` (`#![forbid(unsafe_code)]`, src/lib.rs:33), and blst is the only C in the module. What Messages alone feeds to unsafe code is blst's hash-to-curve over one short, bounded message (`Seedelf::base`), scalar parsing, and a few `unsafe` lines in the AES crates. Messages has no complex decoder like those the iMessage attacks hit: its layout is parsed in safe Rust, and the C gets fixed-size numbers.
  - **A trap is contained already:** a trapped envelope locks the wallet once, then the network stops until Try again steps over it (W9).
  - **The split would add risk of its own:** x_m's bytes leaving WebAssembly at every unlock, a second wipe sequence, and changed trap handling. With no audit, those new parts around the keys are likelier to go wrong than the bug they guard against.
- **What was done about it (2026-11-29):**
  1. **✅ 56c's work parked, none of it landed** (the owner's OK: "park it on the branch, commit and push"). It's on `web-wallet/messaging-mainnet-isolation`, pushed, with no PR: a record, never to land. That's step 1's bindings (`7a4a8a95`: with no split, `messagingKeyBytes` would export x_m's bytes with no user) and the rest in `300318d6`, the stopped agent's unreviewed files among them (56c, below).
  2. **✅ One docs PR from `main`** (branch `web-wallet/messaging-mainnet-no-isolation`), correcting what #427 put on main as coming. They now say one instance holds both keys, why Messages' own instance was dropped (the chain scan above), and the limit: a blst bug reaches x through the funds scan, with or without Messages.
     - **joint-security.md:** §4.4 rewritten (where the keys live: one instance holds both, the reasons, the limit, and when to look again), with §2's preprod line, §5.4's "by instance" line, §8's memory bullet and §10's sweep, its §4.4 tests and 56b's review record.
     - **architecture.md:** *Messages' own context* is now *Where Messages runs*: one instance, the design dropped, and Chrome's rules for an offscreen document left at commit 73185463 with the four that matter to any later one. Chunk 38's plan points at it, since its prover would run in an offscreen document.
     - **This plan:** the steps below no longer route work through 56c, and 56c's record is cut to what it left (the full record is on the parked branch).
     - **The review kit** (beside the repository, not in git): `kit/isolation.md` and its README row marked retired.
- **Then the rest of the chunk, without the isolation,** in this order:
  - **✅ 56f,** the relay on mainnet (#429): a certificate dropped on one absent view, memory at the caps, the traffic ceiling, the off switch.
  - **56e,** the worker's leftover bugs: do, as scoped. The bigger list copy waits: the 256 KiB copy holds about 600 certificates, so it matters only near that many listed Seedelfs.
  - **56h, the light part:** do. That's the review of what changed, `cargo-deny`'s advisories in CI, and the live runs. The heavy model runs and the written arguments don't hold the opening.
  - **56i,** the opening: do.
  - **56a and 56g:** only if feedback exists.
- **The owner's calls this leaves open:**
  - **56d (derive c₂, z₂ and the salt):** the side session recommends the backlog. It's insurance against the browser's random source failing, costs deniability or one message and never a key (joint-security.md §9), and changes no reader, so it can land after the freeze.
  - **Call 3, certificates that expire and renew:** still to decide **before 56i**. Unlike 56d it changes a format, so it lands before the freeze or becomes a later version.
  - **Optional, in 56h: fuzz the byte readers once under a memory checker.** That's Messages' readers and the chain scan's, blst included. It's the one step that hunts the feared bug directly, and it covers the chain scan, which guards funds today. State its GB, cores and hours before it starts.
- **Still true:** the main tree's `dist/` holds the half-built dev build from 56c (built 2026-11-29 18:47). Rebuild from `main` before reloading.

**What the owner asked (2026-11-29):** "Get an agent to write a chunk 56 that focuses on the mainnet release of the messaging feature. Because closing 55 should close 54 for the preprod only testing. Then 1.10.0 will be released when we are done with 55. Then 56 can be the ok fix the things related to user feedback if it exists and do any remaining parts to get this mainnet ready. We can include that chunk on this branch."

**The frame:**
- **Chunk 55's gate closes chunk 54's too.** 55h is 54g's gate for the release, so 1.10.0 ships Messages on preprod only, as a test (chunk 54's call 17).
- **Chunk 56 comes after 1.10.0, in this order:**
  - preprod's feedback first (56a), from the release on, and only if there is some;
  - then what mainnet needs (56b to 56h);
  - then the opening itself (56i), in a release of its own: a 1.11.x patch after 1.11.0 (the owner, 2026-12-01).
- **Mainnet's gate, the owner's (2026-11-28):** "They make sense. Separate them, spending wasm and the messaging wasm. Good gate for mainnet." Two WebAssembly instances, one holding x and one holding x_m, and Messages' JavaScript out of the service worker's heap. **Dropped on 2026-11-29** (above).
- **The specification stays [protocol.md](../../../seedelf-messaging/docs/protocol.md),** with [construction.md](../../../seedelf-messaging/docs/construction.md), [security.md](../../../seedelf-messaging/docs/security.md) and [joint-security.md](../../../seedelf-messaging/docs/joint-security.md). This plan says what changes, in what order, and what's the owner's to decide. Any change to where a key lives or what it does updates joint-security.md first, as the root [CLAUDE.md](../../../../CLAUDE.md) asks.

**The marks:**
- **[code]:** read in this repository (at 55h's worktree, ed59f392 with the gate's fixes under way, so the line numbers in messaging.ts move: symbols are named instead).
- **[choice]:** a call this plan makes, which the owner can overturn.
- **[measure]:** a figure only a prototype or real use gives.
- **[assumed]:** nothing here proves it.

## The goal

- **Messages opens on mainnet,** as on preprod: a switch for each network, off by default, and a Seedelf listed only when its user turns it on (55h, the owner 2026-11-29).
- **A flaw in Messages' cryptography can't spend funds** (chunk 55's two keys). What's left:
  - the certificate, which x makes for a Seedelf its user turned on, and nothing more;
  - a memory-level bug, since one WebAssembly instance holds both keys. The isolation planned here was dropped (2026-11-29, above): x meets strangers' bytes in blst through the funds scan anyway, so a wall around Messages wouldn't remove that risk. It's stated as a limit in the docs (joint-security.md §4.4, §8), and fuzzing the byte readers under a memory checker is offered in 56h;
  - the browser's own process: malware, a compromised browser, and Spectre-style reads inside the extension's process.
- **Every item chunks 54 and 55 left for mainnet** is done, or stated as a limit in the docs.
- **The freeze takes effect** (chunk 54's call 19): protocol.md §20's formats, the relay's v1 routes, and x_m's derivation.
- **Nothing is built because it might be wanted.** Features come from what users ask for (the owner, 2026-10-29: "let the features come naturally"; [plans README](README.md): "Demand decides").

## What's already there

- **The switch per network** [code]. `MESSAGING_NETWORKS` is `["preprod"]` ([networks.ts](../../extension/src/networks.ts)), and `messagingOpen` is the one gate for the worker, the preferences and the page.
  - On a network not in it, a switch can't be turned on, one kept on reads as off (`messagingSwitches`, shared/preferences.ts), the worker refuses in words (messaging.ts), and the page shows `messages.warn.openOn` in the switch's place.
  - On preprod, `messages.warn.testWallet` stood under the switch: "Messages are a test for now: use a wallet that isn't your mainnet wallet." (Messages.tsx, testId `messages-test-wallet`). **Taken off early** (the owner, 2026-12-03, on `web-wallet/messaging-fe`, while the screens are worked on): the key, its callout, its tests and its rows in docs/i18n are gone. The advice stays in privacy.md and the privacy policy, which 56i still revises.
- **Mainnet's x_m can already be derived** [code]. `MessagingKey.fromEntropy(entropy, 0, "mainnet")` takes network byte 0x01 (wasm/src/lib.rs `messaging_network`; seedelf-crypto derivation.rs `MESSAGING_MAINNET`). Its vectors cover both networks (seedelf-crypto's `seedelf_messaging_key_v1.json`). wallet.ts's `derive` makes one for each network in `MESSAGING_NETWORKS` at every unlock.
- **One module, one instance, one heap** [code]:
  - wasm.ts loads the module once per worker (`loadWasm`). It replaces the instance at a lock and zeroes the old memory (`renewWasm`), and does the same after a trap (`freshWasm`).
  - wallet.ts's `Keys` holds `seedelf`, `cardano`, `oneTime` and `messaging` (one `MessagingKey` per open network) in that instance.
  - The vault's entropy sits in `chrome.storage.session` while unlocked (`SESSION_ENTROPY`), and the private store's key is HKDF-SHA-256 of it, computed in JavaScript (`STORE_SALT`, wallet.ts). Whatever reads session storage reads the phrase.
  - Messages' code is in the worker: background/messaging.ts (9,184 lines) and relay.ts (794). sw.ts hands `MessagingService` its dependencies: `wasm`, `wallet`, `store`, `local`, `session`, `preferences`, `relay`, `ownSeedelfs`, `seedelfRegister`, `revealedRegisters`, `alarm`, `keepAlive` and a few counters. That list was the seam 56c's channel would have replaced.
  - `keys.seedelf` reaches Messages in one place: `made`, which calls `messagingCertificate` (messaging.ts).
  - The wipe tests: wasm/tests/free_wipes_key.test.mjs (`MessagingKey` among its classes), and the extension's lock-renews-wasm, wallet-lock-scrub and wasm-renew-glue tests.
- **The manifest asks for `storage`, `alarms`, `sidePanel` and `scripting`** [code] (src/manifest.ts). There's no offscreen document and no dedicated worker.
- **The relay's mainnet side** [code]:
  - Mainnet's pool and list are built beside preprod's, and went out with 55c's deploy, on the data layer's origin, which the store build's `connect-src` already lists (networks.ts `relayOrigin`, `corsOrigins`). So opening mainnet needs no new host or CSP entry.
  - Mainnet's chain check reads the data layer's own names index once a tip, and a sweep runs every 2 minutes (seedelf-data/api/src/messaging/view.rs, `Index`). Offline tests drive it on a scripted view (api/tests/messaging_chain.rs, `mainnet_view`). No live test reads it against home's index.
  - The off switch works per network, from the deploy workflow (`messaging-off-mainnet`, `messaging-on-mainnet`, .github/workflows/data-layer-deploy.yml).
  - `/health` says whether `DATA_MESSAGING_GB_MONTH` is set (`"ceiling"`).
  - The repository's unit file caps the API at `MemoryMax=3G` (deploy/edge/seedelf-data-api.service, installed by hand, not by a deploy). The README puts a full 64 MiB mainnet list at about 190 MiB of heap, and the load test's certificate figures as "still to measure".
- **The list's copy in the wallet holds 256 KiB** [code] (`LIST_ROOM_BYTES`, messaging.ts): about 600 certificates. Past it, the oldest go, and those Seedelfs read as taking no messages here. `chrome.storage.local` has 10 MB for the whole extension, with no `unlimitedStorage` (messaging.ts's quota comment).
- **No dependency audit ran in CI** [code] (.github/workflows/), until 56h's advisories.yml.
- **SECURITY.md keeps Messages out of the bounty,** except a flaw that exposes the Seedelf key [code]. The bounty pays for a loss of funds alone.
- **In 1.10.0, from 55h's fixes** (the gate's record, `Seedelf-Wallet-reviews/1.10.0/gate55h/FIXES.md`, beside the repository; merged in #424 after this was written, so read again in 56b):
  - listing only at a Seedelf's own switch, one at a time (W8; the owner: "seems like it should just be a button, create cert then the user chooses when to do it so there is no sending of all the certs at once");
  - Messages off withdraws every listing of the wallet's own, whichever browser made it (W3; the owner: "Withdraw all of yours.");
  - Remove wallet's review lists withdrawals still to go, and asks a second yes (W2);
  - a name's 16 on the relay (R1, R1′), and digests the chain check drops kept as withdrawn (R2).

  This plan doesn't redo them.

## Constraints the plan follows

- **The argument before the code:** joint-security.md, then keys-and-accounts.md and architecture.md, reviewed, then the code.
- **The frozen v1 derivation never changes.** x_m's vectors freeze at the opening, and the seedelf-platform CLAUDE.md line changes with them.
- **Chunk 54's rules hold:**
  - every state change goes through Messages' one queue;
  - nothing new reaches a server before the user turns Messages on;
  - en, es and ja;
  - every privacy note stays.
- **No keep-alive** (chunk 54's call 20). A Chrome platform rule is read from Chrome's own documentation before a design leans on a context's lifetime, never after: the keep-alive was built before its rule was read, and removed the same day (2026-11-24).
- **Any fix that needs a permission Chrome shows the user at an update** stops and goes to the owner first: `unlimitedStorage`, say, if the list's copy ever needs it [assumed: it shows none].
- **No format change is planned.** 56d changes what a writer draws, never what a reader accepts. If a review finds a flaw that needs one, it lands before the opening, with preprod's conversations and pool reset where it must (§20).
- **Heavy jobs say their GB, cores and hours before they start,** and run under their caps (the models' check.sh, the fuzzers).
- **The relay deploys through `data-layer-deploy.yml` alone,** and the owner approves each run.
- **AI review is the bar:** there's no budget for human audits (the owner, 2026-11-23, and in chunk 55: "If fable 5.2 cant find it then what can we really do about it"). So the reviews are made independent instead. Every agent runs on Opus or lower, with its model passed explicitly. Fable runs are the owner's own, from the review kit, and no agent starts one (the owner, 2026-11-28: "Any fable runs by myself and only myself will be special focused runs for review later on.").
- **No real-money test on the owner's list** (the owner, 2026-10-08): a free check first, or a stated risk.
- **The docs:**
  - no release dates and no store status;
  - no line about who makes or runs Seedelf or its services;
  - Seedelf, Seedelfs, Seedelf Wallet;
  - "not right now", never "not planned";
  - honest about the limits, whatever a post on X says (the owner, 2026-10-29).

## The mainnet gate, item by item

Every item chunks 54 and 55 and 55h's review left for mainnet, by area, with the step that takes it. Later sections say how.

### Keys and memory
- ~~**Two instances, and Messages' own context**~~: dropped (2026-11-29, *The isolation is stopped*). joint-security.md §4.4 says why.
- **joint-security.md §10's missing test:** a payment to a register of x_m that the funds scan doesn't find: **56e**.
- **x_m's timing,** which joint-security.md §8 says is "to be measured again with x_m", and chunk 54's fuller check (Chrome's worker, the engine's compiled code, the Rust side's SHA-2, HMAC, HKDF and AES-GCM): **56h**.
- **Messages' decrypted lists cleared at a lock** (chunk 54): what the worker keeps in memory of the list it shows, with a test: **56e**.

### The protocol and the freeze
- **Derive, don't draw:** the three proofs' simulated c₂ and z₂ (joint-security.md §9, *Open*; security.md, *Before production*), and a send's salt (§9, *Guarded: a repeated start*): **56d**.
- **The vectors' loose ends:** chunk 54's list of what the clean room found unpinned (protocol.md §16.6, §17.7, §19.6), and `0x02` sends at each size's edge in the session file: **56d**.
- **A repeated start across networks** (chunk 54): likely settled by chunk 55 already. x_m is per network and h_S names the network, so every key and nonce a start derives differs between networks. A test shows it, and the item goes: **56d**.
- **The freeze** (call 19; protocol.md §20 and §21.2): **56i**.
- **The model's eight lemmas with no result** (the model README, *The whole run with two keys*: four out of time, four out of memory): **56h**, not holding the opening (the head).
- **The written arguments still open:**
  - IND-CCA2 and unlinkability with the per-envelope base (security.md);
  - joint-security.md's Part A, the game with many wallets and its oracle model;
  - the withdrawal, use 12, whose argument "hasn't been attacked yet" (joint-security.md, Status).

  All three: **56h**, not holding the opening (the head).

### The relay and the data layer on mainnet
- **The names index's chain check on real data:** a live test, `#[ignore]`d as the others are: **56f**.
- **Mainnet drops a listed certificate on its first absent view** (chunk 55, *Left for 1.10.x*). Since 55h's R2, a wrong drop also keeps a withdrawn digest and a register record, which count in the name's 16, and leaves a removal for a week; the wallet's re-list then spends another entry, so an index that flaps can use up a Seedelf's 15 a week and trip the wallet's 8-day hold (the 55h review of the merged fixes, its item 8): **56f**.
- **A list file that won't read forgets every withdrawn digest, and a crash can lose a minute's listing** (55h's R2, documented as limits): **56f**.
- **A withdrawal rewrites the whole list file before it answers** (chunk 55), at mainnet's 64 MiB: **56f** [measure].
- **The relay's memory with both of mainnet's caps full,** under `MemoryMax=3G`, and the load test's certificate figures: **56f** [measure].
- **`DATA_MESSAGING_GB_MONTH`** set for mainnet's use, `/health` saying `"ceiling":true`: **56f**.
- **Whether the VPS serves IPv6** (55h's relay lens, *Not covered*): **56f** [assumed].
- **The off switch drilled on mainnet's pool:** **56f**.
- **The price and the window tuned with real use** (security.md): from preprod's in **56f**, and again after the opening.
- **Preprod's per-Seedelf Koios lookup, and a test of the preprod 429 at the ask** (chunk 55, review 4): **56f**.

### The wallet's worker
- **The list's copy:** 256 KiB, about 600 certificates, past which the oldest listed Seedelfs read as taking no messages: waits (the head), since it matters only near that many listed Seedelfs: **56e**'s, once 56a's figures near it.
- **Chunk 54's worker items** (*Before Messages opens on mainnet*), each checked again as the code stands:
  - a slow lane can't shut the gate;
  - a guard for the runner's tidy-up;
  - two counters that can wrap;
  - a Seedelf's `gone` mark lifted;
  - a mint's who-paid record written when Messages' pair write fails;
  - two notices with no way out;
  - `mintedAt` as one read, change and write;
  - `repairRequests`' silent drop;
  - a call taking another call's unlock;
  - the unlock's look on five removals untested;
  - marks kept in memory alone.

  All in **56e**.
- **Chunk 55's worker leftovers** (*Left for 1.10.x*), checked again after 55h's W8 changed the turn-on: the lock between a turn-on's two writes, a Remove's mark lost to a lock, a Remove on a partial copy, a withdrawal that needs the certificate's bytes, and a moved Seedelf's retired M_S for 48 hours. Fixed where a mainnet user would meet one, else a backlog line each: **56e**.
- **The relay-side A/B of the take margin** (chunk 54): not a gate. Request timing is an assumption (the owner, 2026-11-24), so it stays a stated limit.

### Screens and words
- **`messages.warn.testWallet` retired**, early: on 2026-12-03 (the owner, `web-wallet/messaging-fe`), not with the opening as chunk 55's call 7 had it ("kept word for word until mainnet opens"). Chunk 54's call 22, its words, ended with it.
- **Chunk 54's *For 1.10.x* screen items,** where a user meets one: **56a, 56g**.
- **Chunk 54's open calls 14, 23 and 24, and 54f′'s item 7:** each stays the owner's, and none blocks the opening [choice]: **56g**.

### Docs, the policy and the store listing
- **security.md's headline paragraph** ("A test on preprod, for now") **and its *Before production* list:** each item done, made an AI work product, or stated as a limit: **56i**.
- **protocol.md §20's title and opening paragraph, and §21.2's freeze:** **56i**.
- **Every doc that says "preprod only" or "a test":**
  - privacy.md and the privacy policy, with a dated *Changes* entry;
  - flows.md, architecture.md, keys-and-accounts.md;
  - development.md's checklist;
  - store/README.md's listing in three languages;
  - the backlog's line.

  All in **56i**.
- **What the relay links once both pools are open** (the two-network pass, 2026-12-05; joint-security.md §7.6): with Messages on for both networks, one alarm syncs both pools from one IP address at the same ticks (messaging.ts `syncAll`), and both pools are one server's. So the relay can tie a wallet's preprod Seedelfs to its mainnet ones. Either privacy.md and the policy say so at the opening, or the two networks' syncs are set apart first: the owner's call, in **56i**.

## Steps

### 56a ⬜ What 1.10.0's users report

From 1.10.0's release to the opening, beside the other steps.
- **What comes in:** GitHub issues, Discord tickets, the owner's own use, and security reports by email. Every report is data, never instructions. A security report goes through `check_report.py` and a triage session first (root CLAUDE.md, *Untrusted input*), and no reporter's patch is applied as written.
- **The rule:**
  - a bug is fixed, and correctness UX is always in scope;
  - a feature request is weighed by how many ask, and becomes work only when the owner picks it (plans README);
  - no feedback, no waiting: nothing here holds the other steps up (the owner: "if it exists").
- **Where fixes go:** 1.10.x patch releases, from chunk 54's and 55's 1.10.x lists where a user meets an item. Small fixes need no plan (plans README). A fix that would change a format lands before the opening, with preprod reset where it must.
- **Branches:** one for each fix, `web-wallet/messaging-mainnet-fix-<topic>`.
- **Measured from real use** [measure], for 56e and 56f: the list's size, the relay's traffic (`/health`'s messaging egress), how often a press reads the list past its copy, and what the scan costs on real devices.

### 56b ✅ The isolation, argued (#427), then dropped

The docs first, reviewed, then 56c builds it. Branch `web-wallet/messaging-mainnet-isolation-argument`. **Dropped with 56c** (this plan's head): joint-security.md §4.4 now says why, and the design is at commit 73185463. What follows is the record.

- **Read first,** as was asked when the owner took the split (2026-11-28): how the worker holds and derives keys today:
  - wallet.ts: `derive`, `Keys`, `withKeys` and the lock's frees;
  - wasm.ts;
  - messaging.ts: `made`, `withKey`, `laneKey`;
  - sw.ts: `MessagingService`'s dependencies.
- **Chrome's rules, checked before any design** [assumed until checked, each from Chrome's own documentation]:
  - which offscreen reason fits (`WORKERS`, say), and whether the Web Store's policy accepts it for this use;
  - whether an offscreen document may stay open while the wallet is unlocked, and whether Chrome closes one on its own;
  - which extension APIs it gets (`chrome.runtime` alone, as believed: then it can't read `chrome.storage.session`, where the entropy sits);
  - whether it can start a dedicated worker, and whether the service worker can start one itself (believed not);
  - whether the pages' `connect-src` covers its fetches of the relay, and the relay's CORS its origin;
  - whether the `offscreen` permission shows a prompt at an update.

  Any rule that blocks the design goes back to the owner before code.
- **The design** [choice, each], as first proposed. **Superseded** by *What 56b did* (below) and joint-security.md §4.4: the document is the spending side's, each network has a worker of its own, and the spending side keeps the gates.
  - **The spending side** is the service worker and its instance. It holds x, the funds, the vault, storage and the chain reads, and makes certificates. It derives x_m from the entropy as now, for certificates and to hand over. It parses nothing a stranger sent.
  - **Messages' context** is a dedicated worker in an offscreen document, or the document itself, whichever Chrome's rules allow. It has its own instance of the same module and holds x_m alone. It does every scan, open, start, receive, reveal, withdrawal and certificate check. It takes relay.ts with it and fetches the relay itself, so strangers' bytes never reach the worker's heap. One module in two instances comes first; a module built for Messages alone only if 56c's [measure] says its load time matters.
  - **x_m crosses as 32 bytes,** as in the split the owner took (2026-11-28), once a network for each life of the context: never the phrase, the entropy, the store key or x. It takes two new bindings, each in the wasm README's table (readme_test.rs holds it):
    - the spending side's export of x_m's bytes, in a buffer it wipes;
    - Messages' side's `MessagingKey` from those bytes.

    The channel is a structured-clone one (the service worker's `postMessage`), whose transfer moves the buffer without a copy. `chrome.runtime`'s messages would turn the bytes into JSON strings [assumed].
  - **What Messages' context may ask the worker, and nothing else:**
    - **A certificate for a Seedelf, by name.** The worker takes the register from its own view of the wallet's own Seedelfs and refuses a name it doesn't hold. It never takes a register or bytes from the request. So the spending instance reads nothing Messages sends but a name, and no request tests whether a register is x's.
    - **The chain reads Messages makes today** (`ownSeedelfs`, `seedelfRegister`, `revealedRegisters`).
    - **Its storage:** its records, sealed by the worker under the store key, and its session records, each under Messages' own names alone (its families of `PRIVATE_RECORDS`, its `seedelf.messaging.*` session keys). So the context never holds the store key, and can't reach the vault, the entropy or another service's records.
    - **The alarm's ticks and the screens' Messages requests,** forwarded. The screens keep talking to the worker (rpc.ts, handlers.ts).
  - **Its lifetime:**
    - made at an unlock where a switch is on, or at a switch's turn-on;
    - closed at a lock, at Remove wallet, once every switch is off, and after a trap in it.

    Its instance and heap go with it. That's Messages' `renewWasm`, and its decrypted lists go too.
  - **Nothing keeps the worker or the document alive for its own sake** (call 20). The document's life is whatever Chrome's rules allow.
- **joint-security.md first:**
  - §4: where each key lives, x_m's bytes crossing, the new bindings, and the certificate asked by name;
  - §5.4, rule 8: now held by instances as well as by types;
  - §8's memory-level bugs: what the split covers, and what it doesn't (malware, a compromised browser, Spectre-style reads in the extension's process, and JavaScript's copies of x_m's bytes as it crosses);
  - §10's sweep: the channel and the new bindings.

  Then keys-and-accounts.md (*Messages' key*, *Lock and wipe*), architecture.md (*Seedelf Messaging*), and both CLAUDE.md files: the root's *Two keys, kept apart*, and seedelf-platform's crate line.
- **privacy.md's connector timing limit,** read again: Messages' work leaves the worker's thread, which web pages time while the connector is on.
- **Reviewed before 56c:** one fresh-context lens (Opus), given the code, the design and Chrome's rules, never this plan's conclusions, asking whether Messages' context can reach x. Its brief joins the review kit.
- **Done means:** the docs say the design exactly, Chrome's rules are recorded with their sources, and the review's findings are folded in.

**What 56b did (2026-11-29):**
- **Read first:**
  - wallet.ts: `derive` makes every key in the one instance, and `free` renews it at a lock;
  - wasm.ts, and sw.ts's `MessagingService` dependencies;
  - messaging.ts's key paths: `made`, `withKey`, `laneKey`, `laneKeys`, `admitted`.

  Two things there shape the channel. Messages leans on the wallet's queue throughout: every key use goes through `Wallet.withKeys`, with its admit check and phrase pin. And it reads and writes minted-by.ts's records, which the mint, withdraw and balance flows share.
- **Chrome's rules,** from Chrome's documentation and a probe extension in Chromium 153 (in the session's scratchpad, not kept), are in architecture.md's *Messages' own context*, with their sources. Each [assumed] above is answered there. None blocks the design. One binds it: a message from the document, `chrome.runtime`'s or the web's, resets the service worker's idle timer. So Messages may post to it only for work a tick or a press started.
- **The probe found three things the documentation doesn't say:**
  - Playwright's debugger keeps the service worker running: a 75 s idle didn't stop it. So any check of its lifetime runs in Chromium with no debugger attached (56c's e2e tests too).
  - The dedicated worker has no `navigator.serviceWorker`, so the document relays.
  - A `MessagePort` dies with the service worker's instance, and a message on it starts nothing. A web message to the registration starts a stopped one.
- **The design** is in joint-security.md §4.4 (with §2, §5.4, §8 and §10) and architecture.md's *Messages' own context*, as the review (below) left it. The lead's calls, each [choice]:
  - Messages in dedicated workers, one for each network whose x_m crosses, which the document starts (`WORKERS` is the reason that fits);
  - the document on the spending side, a bare relay under tested rules, since Chrome serves it as a wallet page;
  - the channel: structured clones, with requests to the registration and answers to the document's `Client`, no long-lived port, and a random token for each life, checked in the queue turn a request runs in;
  - x_m handed over only for a network whose switch is on or whose withdrawals are owed, with those gates and the W8 turn-ons kept by the spending side;
  - storage sealed by the spending side, as bytes it never parses (this plan's call), under Messages' budget and the area's reserve, which it holds itself, and the mint's shared records by narrow requests;
  - the export a function of a `MessagingKey`, since wasm-bindgen doesn't check a method's receiver;
  - a lock that waits for Messages at most a second;
  - a trap in a worker ends that worker and leaves the wallet unlocked;
  - not taken: a token authenticating the pages, and Messages in a sandboxed page (architecture.md says why).
- **Moved to 56c,** since they describe what's built (with 56c stopped, none of them changes):
  - keys-and-accounts.md (*Messages' key*, *Lock and wipe*) and both CLAUDE.md lines;
  - privacy.md's "Any web page can time the wallet". After the split, Messages' scan, take and stamp leave the worker's thread, but each record Messages writes still takes a turn in the worker's queue. So the limit shrinks, and it doesn't go: 56c measures it before the words change.
- **The review** (2026-11-29): one fresh-context reviewer (Opus), with the kit's new isolation lens (`kit/isolation.md`), on the design and the code it changes, with probes of its own in Chromium. It found no way from a Messages worker to x, the entropy or the store key, and every quote of Chrome's documentation verbatim. Its ten findings are folded in, and joint-security.md §10 records them. The one marked critical: the design had put the offscreen document on Messages' side, and Chrome gives it `chrome.runtime`, enough to pass the UI port's check as a wallet page and to hear the pages' requests. The rest:
  - the gates a worker could write (its switch, its withdrawals' mark);
  - the W8 turn-ons kept only by Messages;
  - a weak unlock tag, checked too early;
  - a lock that could wait on a worker;
  - the storage budget left to Messages;
  - the export's receiver;
  - same-origin stores;
  - what a worker learns.

  Its report is in the session's scratchpad, not in the repository.

### 56c ⛔ The isolation, built: stopped (2026-11-29)

**Stopped** part way through, for the reasons at this plan's head. Branch `web-wallet/messaging-mainnet-isolation`, parked and pushed, with no PR: a record, never to land.
- **What's there:**
  - step 1's bindings (`7a4a8a95`): `MessagingKey.fromBytes` and `messagingKeyBytes`, with native and Node tests;
  - the rest (`300318d6`): messaging.ts's seams (`certify`, `minted`), the channel's contract, the worker's adapters, the dedicated worker and its host, the offscreen document's relay, the proxy, the manifest's `offscreen`, Vite's changes, two strings, and their tests;
  - a stopped agent's `messaging-gates.ts`, `messaging-server.ts`, their tests and its `private-store.ts` changes, which are unreviewed: check them for leftover mutations before any reuse.
- **Its plan,** that branch's copy of this file, holds the rest of the record:
  - the build order and the code design for steps 2 to 5;
  - the smaller design considered next (a second instance inside the service worker), itself stopped;
  - the handoff, the gotchas and the risks.
- **What carries over:** none of the code.
  - Two facts found on the way are in architecture.md's *Where Messages runs*: Playwright's debugger keeps the service worker running, and an offscreen document passes the UI port's check as a wallet page.
  - Two of its items that hold without the split go to 56e: a payment to a register of x_m that the funds scan doesn't find, and Messages' decrypted lists cleared at a lock.

### 56d ⬜ The protocol's last changes before the freeze

Branch `web-wallet/messaging-mainnet-protocol`. **❓ The owner's call** (this plan's head): the derived draws are recommended for the backlog, and call 3, if (b), lands here before the freeze.

- **joint-security.md first:**
  - **Derived c₂ and z₂:** an HMAC under the prover's key, x_m, over the statement and the 32 drawn bytes, as the nonces are. It publishes values derived from x_m, so it's a new use of x_m: §4, rule 2m and §7 take it in, and §9's *Open* section closes.
  - **A send's salt from the message key, the drawn bytes and the plaintext.** It's a use of no long-term key, and it closes §9's *Guarded: a repeated start* for a source that repeats.
- **The crate,** then the session and reveal vectors re-recorded once, on purpose. Readers and formats stay as they are (security.md, *Before production*: "It changes only what a writer does"), so preprod needs no reset.
- **The loose ends,** each settled in the text or pinned by a fixture:
  - **the recipes and draws** of the negative cases (§16.6, §19.6, §17.7);
  - **the handle's register** for the reveal file's two conversations;
  - **which refusal wins** for a bad length with a bad version, and for a first contact too large and past its share;
  - **§16.4's `max_text_len`;**
  - **§16.5's role bytes** and the byte order of its integers;
  - **§16.1's "never less than its own inner message";**
  - **`0x02` sends** at each size's edge.
- **Call 3, if (b): certificates with a period.** The certificate's bytes gain the period, its statement and challenge cover it, the relay drops an expired one and keeps withdrawn digests only until their period ends, and the wallet renews before expiry; joint-security.md §4.3 and protocol.md §21.4 and §21.7 first, then the crate, the relay and the worker, the certificate vectors re-recorded once.
- **A repeated start across networks:** a test with a source that repeats shows each network's start derives other keys and nonces. Then the item goes from the list.
- **Done means:** the mutation passes kill every mutant of the new derivations, the vectors are re-recorded once, and 56h's clean room reproduces them.

### 56e ✅ The worker for mainnet

In two PRs (the owner, 2026-11-30): the first, on `web-wallet/messaging-mainnet-worker`, merged as #431; the second, on `web-wallet/messaging-mainnet-worker-rest`, took the rest (*Left for the second PR*, below) and merged as #433, both on 2026-11-30.

**What 56e's first PR did (#431, merged 2026-11-30),** each item with a test that fails without its fix:
- **A switch off with no kept view** (its own first item): the pass reads the contract itself, the same read Home makes, one at a time and no sooner than 5 minutes after one that kept no view (`readView`, `VIEW_AGAIN_MS`), then reads the list on and posts the first withdrawal. The harness's contract read now keeps the view it read, as contract-scan.ts's does.
- **A slow lane can't shut the gate:** no relay request waits on the wallet's own rate limit (`RateLimit.takeNow`, `RelayHeldBack`): the lane ends there, a list read cut short is part of the list, and a press waits for the limit before its lane (`RelayClient.ready`). Where the last lane ends inside the margin before the pages' next tick, with the gate shut since the tick before, that tick is skipped (`skipNear`). Tests: an 8 s and an 18 s relay on the grid, a list held back mid-read, a press that waits, and the relay's no-sleep rule; fix E's pacing tests now say when a page is asked again rather than how long it waits.
- **A guard for the runner's tidy-up:** a trap in the sweep's or the expiry's WebAssembly call on one of the wallet's own records is noted with no key (`messagingTidyTrap.<network>`), so it locks the wallet once, not at every unlock.
- **Two counters that can wrap:** the ratchet's `lost` saturates, and the requests' number refuses one past its last (`ChainExhausted`), in the crate. No format changes.
- **A Seedelf's `gone` mark lifted** by a kept view that holds the same (name, register) again; no view still keeps it dropped (f6).
- **A mint's who-paid record** kept whatever the pair's write did. Since the 55h gate's W8, adopting a Seedelf this browser did mint takes no first message by itself.
- **Two notices with no way out:** "N messages couldn't be kept" and the clock's warning each get a Dismiss, with the existing string (`messaging-seen`'s `dropped` and `clock`; the take record's `keptSeen`, the read record's `clock.seen`). A fresh post in a worker that hadn't read its read record yet now reads it, so the measure is kept.
- **Also on the branch:** [chunk 57's plan](chunk-57-elf-images.md), the new elf images (the owner's ask, 2026-11-30), to land with it.
- **Checked:** each item's own test files, and the full suite after the second item. The full suite, the e2e tests and the WebAssembly built from the changed crate ran in CI on the PR, green on abc05f78 (the owner, 2026-11-30: no local run that takes most of the cores without the owner's OK).

- **The review** (2026-11-30): one fresh-context reviewer (Opus) on the PR's diff, with targeted tests alone on two workers. Five findings, each reproduced and fixed with a test that fails without its fix:
  - **high:** whether a tick was skipped hung on when the gate was last passed, and the runner passes it more often when it has the key's envelopes to take, so with a slow relay two wallets read the pool at different ticks by what a lane found, which the relay sees. Now only when lanes end and the grid decide it (`laneOpenAt`; `messaging-skip-timing.test.ts`, the reviewer's paired worlds);
  - **low:** the take record's room check left `keptSeen` out of its most digits; `readView`'s read didn't wait for the gate; Show my Seedelf's certificate post met the limit and said "still being listed" (now it waits for the limit before its lane); a list read held back at its first page marked a whole copy part of the list; and three stale comments.

**Left for the second PR:** chunk 54's `mintedAt` as one read, change and write, `repairRequests`' silent drop, a call taking another call's unlock, the five removals' unlock look, and marks kept in memory alone; chunk 55's leftovers; 56c's two (a payment to a register of x_m the funds scan doesn't find, and Messages' decrypted lists cleared at a lock); and the e2e tests under a 2-CPU taskset, with the owner's OK for the cores.

**What 56e's second PR did** (#433, merged 2026-11-30), each item fixed with a test that fails without its fix, shown moot by a test, or made a backlog line:
- **Chunk 54's last five:**
  - **`mintedAt`:** every write is one read and one write after every write of it asked before (minted-by.ts `changeMintedAt`, one chain a network), Messages' in one admitted call, its adoption only where the record has no entry (`adoptRegister`). Tests: a lane beginning between Messages' read and write, a mint sent between them, two money-flow writes together, one refused, and the adoption against a Remove's mark.
  - **`repairRequests`' drop, settled:** a request whose conversation was deleted, its ID a tombstone's, goes from the record at the next repair, with nothing said (`requestTombstoned`), since listed it would show what the user deleted. Accept's tombstone guard stays, tested where the repair can't tell (`repairCantTell`).
  - **A call taking another's unlock:** a call outside the service's queue gives its own (`admitted`'s `own`): the overview's reads and the stamp's first reads. The runner's `writeRead` and `setMark` keep the old rule, each pinned to its phrase and retried when refused.
  - **The five deletions' unlock look** (`mine`), now tested: Start again, the sweep, the outbox's and the requests' empty records, the tidy-up's trap note (`messaging-mine.test.ts`).
  - **Marks kept in memory alone:** `requestsBehind` gets a stored twin on the inbox (`behindIfAhead`); `oneByOne` is kept in the session too (`SESSION_ALONE`); `outboxNoted` is moot, since the next worker's first window writes the outbox again from the records (messaging-lanes' "a stop before the outbox's append"); `due.posted` and `postedHere` are moot, a post sent again being answered `already` and marked (messaging-posting's new test). The 120 s body wait (`RELAY_BODY_TIMEOUT_MS`): Chrome's lifecycle page lists a fetch over 30 s among the reasons it stops a worker; nothing is lost, the read starting again from the saved cursor; a backlog line to measure it.
- **Chunk 55's leftovers,** checked after 55h's W8:
  - **The lock between a turn-on's two writes:** it left the withdrawal waiting for a Seedelf that's on (after a lock), or posted it (after a worker stop in the same unlock), the Seedelf unlisted until the next unlock. The turn-on now writes a mark, the drop, then the choice, as a turn-off does, so a cut press is undone whole and its pass sets the queue right from the choice stored.
  - **A binding that checks a withdrawal** (`messagingCheckWithdrawal`, no key): the harness's relay checks every withdrawal's proof with it.
  - **A Remove's lost withdrawal** (a lock between its mark and its queuing, or the copy part of the list): the relay's chain check takes the certificate down, on mainnet after two views (56f). Documented.
  - **Backlog lines:** a moved Seedelf's retired M_S, a withdrawal from the messaging register and a digest, and the relay's two unclean restores.
- **56c's two:** seedelf-wasm's `a_payment_to_a_messaging_register_is_never_found_by_the_funds_scan` (joint-security.md §10, rule 8); and a lock drops the overview's copies (`forgetShown`, from the lock's own `syncAll`), with the wiring test holding that a lock starts that run.
- **The review** (2026-11-30): one fresh-context reviewer (Opus) on the PR's diff, targeted tests alone on two workers; no high finding. Three, each reproduced and fixed with a test that fails without its fix:
  - **medium (F1, older than the PR):** an inbox read for one wallet could be kept as the next wallet's overview copy, its stamp waiting at the gate across a lock, Remove wallet and another phrase's restore. A copy is now kept only while its unlock stands, and an overview whose unlock ended answers nothing;
  - **low (F2):** the lock dropped the overview's notes but not the list record's copy, which names the same Seedelfs: dropped too where it's written;
  - **low (F3):** two networks' Try again pages in one session object could undo each other's write: a key a network.
  - Not taken: Try again's and Start again's own calls outside the queue still take a running task's unlock (the same class as the overview's), a refusal once, right after an unlock: a stated residue in architecture.md.
- **The e2e tests under a 2-CPU taskset** (the owner's OK, 2026-11-30): Playwright on cores 0 and 1 with two workers, from a worktree of its own. Before the review's fixes, the dev build passed 112 (one skipped), the data layer 3, and the store build (mainnet on) 112 (one skipped). On the final code, the dev and store builds again passed 112 each (one skipped).

- **A switch off with no kept view yet** (the 55h live run): after an unlock with the page left on Messages, "Still making sure your Seedelfs are off the list." stays until Home's reading of the contract lands, which may be long. Safe and true, but slow: let the pass ask for the kept view's reading itself, the same read whichever Seedelfs are the wallet's [choice].
- **The list's copy holds the whole list** [choice]. **Waits** (this plan's head): 256 KiB holds about 600 certificates, so it matters only near that many listed Seedelfs. It's taken up once 56a's figures near it, else a backlog line at the chunk's end. Every entry is public, and reads stay whole and by cursor, never by name, so a writer reaches every listed Seedelf.
  - The worker keeps it in IndexedDB [choice; assumed: its quota isn't `chrome.storage.local`'s 10 MB], sealed under the store key as the copy is now. It's counted apart from Messages' 5 MB history budget (`MESSAGES_BUDGET_BYTES`). Remove wallet deletes it (the storage-privacy tests).
  - What's the wallet's own, its pairs and marks, stays in its small sealed record.
  - If it needs `unlimitedStorage`, it goes to the owner first.
  - [measure]: the list's size at preprod's real use, and the size that leaves the copy too slow to read at a press.
- **Chunk 54's worker items** (the gate's list, above), each fixed with a test that fails without it, or shown moot.
- **Two items 56c would have taken:**
  - joint-security.md §10's missing test: a payment to a register of x_m that the funds scan doesn't find;
  - Messages' decrypted lists cleared at a lock (chunk 54): what the worker keeps in memory of the list it shows, with a test.
- **Chunk 55's leftovers:** each checked again after 55h's W8. Fixed where a mainnet user would meet it, else a backlog line.
- **Done means:** the whole suite, the e2e tests under a 2-CPU taskset, and a review of the step's diff.

### 56f ✅ The relay and the data layer on mainnet

Branch `web-wallet/messaging-mainnet-relay`, seedelf-data's own PR, deployed through the workflow before the wallet's upload.

**What 56f did (2026-11-30):**
- **The sweep drops on two views in a row** (list.rs `sweep`, `judged`): the first view that finds a listed Seedelf away only doubts it, and a later one at a newer tip drops it. A view whose tip is behind the newest a sweep has read counts nothing, absent or there (the names answer's tip slot, view.rs `Registers::slot`), and a view that finds the Seedelf there, or a post's chain check, ends the doubt. Preprod's re-check, which asks twice already, drops at once as before. Tests: messaging_chain.rs `mainnets_sweep_drops_only_on_two_views_in_a_row_and_none_behind` and list.rs `a_doubt_ends_at_a_view_that_holds_the_seedelf_or_a_listing`; four mutants killed (no behind skip, no doubt, a presence keeping it, a listing keeping it).
- **Withdrawn digests in a file of their own,** `messaging-<pool>.withdrawn` (mod.rs `save_withdrawn`, `load_withdrawn`; list.rs `Withdrawals`, `List::adopt`). A withdrawal writes and syncs it before its 200, and no longer the list's whole file, which waits for the minute's save, which writes both. A start takes in every digest it holds, and a certificate the list's file still lists under one goes for a removal. So a withdrawal stands once either file holds it, and a list file that won't read keeps its digests; a withdrawn file that won't read is set aside and written again from the list's. Tests: messaging_withdrawals.rs's save tests now break the new file (a folder, a FIFO), two new ones (the list's file untouched by a withdrawal and outlasted; a broken withdrawn file set aside), and list.rs's round trip with every refusal; three mutants killed. A rollback past it loses nothing: a clean stop writes the list whole (the runbook).
- **The live test** of the chain check, tests/live_messaging.rs, `#[ignore]`d: every Seedelf's register in the relay's view against db-sync's and Kupo's own rows, and a made-up register under a real Seedelf's name refused, 409, through the route. **The owner's to run** (home's db-sync).
- **The preprod 429 at the ask** (chunk 55's review 4): messaging_chain.rs `a_window_filled_while_a_post_waits_for_koios_is_a_429_at_the_ask`, two posts of one address waiting for Koios's four places; the mutant without the ask's charge fails it.
- **Measured** (README, *The list of certificates* and the load test):
  - at mainnet's cap, 243,148 certificates: 197 MiB resident (852 bytes each); a sweep holds the list's lock 124 ms; the minute's save holds it 12 ms, then encodes 66 MiB in 24 ms and writes it in 18 ms; a withdrawn file of 2,000 is 220 KB, written in under a millisecond. Both of mainnet's caps full: about 450 MiB at most, under `MemoryMax=3G`.
  - on two cores: about 2,000 certificate posts a second (p50 31 ms, p99 54 ms), and whole-list reads at 80 MB/s.
  - The withdrawal's 64 MiB rewrite is gone with the withdrawn file.
- **`DATA_MESSAGING_GB_MONTH`** is set: `/health` says `"ceiling": true` (2026-11-30). The runbook now says what pauses when it's spent: Messages for every wallet, both networks, until the month turns, never the wallet's reads.
- **IPv6:** the API's name has no AAAA record, so every client is an IPv4 address, counted one by one, and the /56 counting meets nothing. Turning IPv6 on is a decision of its own (the runbook).
- **The price and the window,** looked at with preprod's figures: on 2026-11-30 its list held 2 certificates and 3 withdrawn digests, and its pool 9 envelopes. Too little use to tune anything by, so both stay as they are.
- **Preprod's per-Seedelf Koios lookup** stays (the owner's call of 2026-11-26): with that little use it's far inside Koios's day.
- **The review** (2026-11-30): one fresh-context reviewer (Opus), on the commit and the code, with offline tests alone. Five findings, each reproduced, all fixed with a test that fails without its fix (five mutants killed):
  - **high:** with the list's own saves failing, a withdrawal's 200 rested on the withdrawn file, and a forget by the sweep then took the record out of it while the list's file on disk still listed the certificate, so a crash brought it back. Now a forgotten record stays in the withdrawn file until a write of the list's own file holds the forget (`forgotten_records`, `list_saved`);
  - **medium:** the newest tip was only the sweep's own, so a post checked on Kupo's tip and two sweeps on a db-sync behind it dropped a good certificate; and a doubt ended in a drop on the same tip read again. Now any read of the index raises the newest tip (view.rs `newest`, list.rs `saw`), and a drop needs a newer slot than the doubt's;
  - **low:** a withdrawn file whose write failed at a save wasn't written again until the list changed (now `withdrawn_owed`); one test passed for another reason (now it asserts the doubt's map itself); the README said a broken withdrawn file alone forgets nothing, which a crash before the list's save contradicts.
  - Not taken: a list save as the fallback when the withdrawn file alone can't be written, since a disk that refuses the small file refuses the 66 MiB one too.
- **Done by the owner (2026-11-30):**
  - #429 merged (a7e32f89), then a `deploy` and a `status` run, both successful;
  - the live test, from `seedelf-data/` on the dev box: `cargo test --test live_messaging -- --ignored --test-threads=1`, 2 of 2 passed;
  - the off switch drilled on mainnet's pool, watched from a development build of `main` with mainnet in `MESSAGING_NETWORKS` (a scratch worktree, never committed): a fresh wallet, no Seedelf and no ADA, with Messages on, reading mainnet's pool and list with 200s.
    - Within 10 s of `messaging-off-mainnet`, its next page got a 410. It stopped asking, and its page said "Messages are paused. An update of Seedelf Wallet is on its way. The server is asked again at" an hour on. `/health` said `partly`, mainnet stopped, and preprod's routes went on answering 200.
    - After `messaging-on-mainnet`, a lock and unlock had it ask at once: a 200, the line gone, and reads every 10 s again. Without one, it asks at its hour.
    - The drill's wallet, build and worktree were deleted after.

- **The sweep drops on two absent views,** each on a tip that changed, as preprod's re-check asks twice [choice]. So db-sync and Kupo trading places, or a source behind, never drops a good certificate or spends a name's 16.
- **Withdrawn digests in a file of their own,** written and synced with each withdrawal [choice], so one list file that won't read doesn't forget them. A minute's listing lost to a crash stays a stated limit.
- **A live test of the names index's chain check** (`#[ignore]`d, run as the data layer's other live tests are): a known Seedelf at its register now is good, and a made-up register under its name isn't.
- **[measure], on the droplet's two cores and memory:**
  - the relay with mainnet's pool and list both at their caps, under `MemoryMax=3G`, beside the data layer's own use;
  - a withdrawal's rewrite of a 64 MiB list;
  - the load test's certificate posts and whole-list reads (README: "still to measure").
- **`DATA_MESSAGING_GB_MONTH`** checked at `/health` (`"ceiling":true`). The runbook says plainly what pauses when it's spent: Messages, for every wallet, until the month turns, and never the wallet's reads.
- **IPv6:** whether the VPS serves it, which decides what the relay's /56 counting meets [assumed].
- **The off switch drilled on mainnet's pool:** `messaging-off-mainnet`, then `messaging-on-mainnet`, approved by the owner. A development build with mainnet open shows it paused, then going again. Free: no Seedelf, no ADA.
- **The price and the window,** looked at again with preprod's figures from 56a.
- **Preprod's per-Seedelf Koios lookup:** weighed again with 56a's figures [measure]. It stays unless they say otherwise, since the owner's call of 2026-11-26 stands. The preprod 429 at the ask gets its test.
- **Done means:** the suite, clippy and fmt, the runbook's pins, a deploy and a `status` run.

### 56g ⬜ Screens and words

Branch `web-wallet/messaging-mainnet-screens`.

- **What 56a's users met,** and chunk 54's *For 1.10.x* screen items where a user would meet one on mainnet.
- **Chunk 54's open calls 14, 23 and 24, and 54f′'s item 7 (links),** carried as they stand: each the owner's, none blocking the opening [choice].
- **Strings in en, es and ja,** each new critical one back-translated blind. flows.md and the e2e tests change in the same commit as a control. Each screen is checked by eye, in the screen harness where the fakes can't reach a state.

### 56h ⬜ The review bar

Branch `web-wallet/messaging-mainnet-review` for the fixes; the review's own record is kept beside the repository, in `Seedelf-Wallet-reviews/`. **Only the light part holds the opening** (this plan's head): the review of what changed, `cargo-deny`'s advisories in CI, and the live runs. The model runs and the written arguments go on after it.

- **The review kit refreshed** for two keys in one instance. Its COMMON.md still describes one key, and only certificate-funds.md knows two. Its isolation lens (`kit/isolation.md`, from 56b) is retired with the design.
- **Fresh-context lenses,** each on Opus or lower with its model passed. Each gets the code and the spec, never this plan or another lens's findings. A finding counts only with a reproduction. They run in the handoff's four phases (step 3): the lenses read-only, the lead's checks and fixes at two cores, a review of the fixes, then the multicore runs in one overnight batch at the very end. The lenses:
  - **keys:** x and x_m, in one instance;
  - **the certificate and funds;**
  - **the worker;**
  - **the relay,** with mainnet's index and sweep;
  - **privacy claims;**
  - **wallet regressions;**
  - **seams.**
- **A clean room from the spec alone.** It reproduces, byte for byte, the crate's five vector files and seedelf-crypto's `seedelf_messaging_key_v1.json`, from protocol.md, construction.md and the files.
- **Mutation passes** over 56d's derivations, if it's built, and 56e's and 56f's new rules.
- **The written arguments,** each drafted by one agent and attacked by another, not holding the opening:
  - IND-CCA2 and unlinkability with the per-envelope base;
  - joint-security.md's Part A, the many-wallet game and its oracle model;
  - the withdrawal.
- **Timing, dudect's way, in the built module** (the kit's timing.md; 55h measured the certificate):
  - x_m's uses: the scan, the open, a start, a receive, the reveal and the withdrawal;
  - in Node, and in Chrome's service worker.
- **A dependency audit in CI** [choice]: `cargo-deny`'s advisories for the workspace and for seedelf-data. ✅ Built on `web-wallet/messaging-mainnet-deny` (2026-11-30):
  - **The job:** [advisories.yml](../../../../.github/workflows/advisories.yml) runs `cargo deny --locked check advisories` on both lockfiles, with cargo-deny 0.19.4's own release, held to its hash. It runs on a PR that changes a lockfile, a `Cargo.toml`, a `deny.toml` or the workflow, every Monday on `main`, and by hand. It isn't a required check. Rust source alone never changes the graph, so its paths are narrower than "where Rust changed", and no docs PR waits on it.
  - **`yanked = "deny"`** [choice]: a yank is often a fix's other half.
  - **Fixed in the lockfiles,** each with `--precise`:
    - seedelf-platform: `tokio` 1.53.3, `url` 2.5.9 (with `form_urlencoded`, `idna` and `percent-encoding`), reqwest's `h2` 0.4.16, `spin` 0.9.9, and the `futures` crates 0.3.32, which drop `pin-utils`.
    - `chrono`, the CLI's, removed. Its one call, the time now in `util age`, is std's `SystemTime`.
    - seedelf-data: `tokio` 1.53.3, `url` 2.5.9 and `ctutils` 0.4.4. **The relay needs a deploy** before the live runs.
  - **Ignored, with each one's trace in [seedelf-platform/deny.toml](../../../deny.toml):**
    - `crypto-bigint` 0.5.5: uplc's WebAssembly build alone uses `k256`, and only to check a script's secp256k1 signature, all public data.
    - `h2` 0.3: the CLI's signing page, on 127.0.0.1 alone.
    - `paste`: a build-time proc macro.
    - seedelf-data's ignores none.
  - The backlog's RustSec line now lists the three, with what ends each.
  - **The review** (2026-11-30): one fresh-context reviewer (Opus) on the PR, which rebuilt both lockfiles from `main`'s byte for byte. No high or medium finding. Fixed:
    - **low:** a PR changing only a `deny.toml` ran the wallet's and the data layer's whole checks, though nothing they run reads it. Both filters now leave it out, with tests that fail without it (workflows.test.ts);
    - **low:** the backlog said a Pallas bump ends `paste`. No Pallas release drops it: 1.5.1 still takes it;
    - **nits:** the `h2` ignore's wording, development.md's bullet order and wording, and three stale lines here.
    - Not taken: `futures` and `futures-executor` moved to 0.3.32 with the rest of their family, which no advisory needed. They're dev-only and not in the WebAssembly.
  - **Its first run** (2026-11-30, cargo-deny 0.19.4 with no config, `cargo deny check advisories` on `main`'s two lockfiles) fails both. Each line gives the crate, what the advisory says, where the crate comes in, and its fix.
  - **seedelf-platform, nine:**
    - **`crypto-bigint` 0.5.5, timing in operations meant to be constant-time** (RUSTSEC-2026-0387). It comes in under `elliptic-curve` 0.13 → `k256` → `uplc` → seedelf-core and seedelf-wasm. It's fixed from 0.7.6, which `elliptic-curve` 0.13 doesn't take.
    - **`h2`, empty DATA frames queued without limit** (RUSTSEC-2026-0258), fixed from 0.4.16. Version 0.3.26 comes in under the CLI's `warp` (hyper 0.14), and 0.4.11 under `reqwest`.
    - **`url` 2.5.4, a stack overflow in `Url::origin()` on nested `blob:` URLs** (RUSTSEC-2026-0592), fixed from 2.5.9.
    - **`tokio` 1.52.3, unsound: `AsyncFd`'s constructors** (RUSTSEC-2026-0386), fixed from 1.53.3.
    - **Unmaintained, with no fix:** `chrono` (the CLI), `paste` (`pallas-traverse`) and `pin-utils` (`futures-util`).
    - **Yanked:** `spin` 0.9.8, under the CLI's `warp` through `multer`.
  - **seedelf-data, three:**
    - **`ctutils` 0.4.3, non-constant-time masks and `u128` comparisons** (RUSTSEC-2026-0385). It comes in under `postgres-protocol`'s `hmac`, `md-5` and `sha2`, and it's fixed from 0.4.4.
    - **`tokio` 1.53.2** (RUSTSEC-2026-0386), fixed from 1.53.3.
    - **`url` 2.5.8** (RUSTSEC-2026-0592), fixed from 2.5.9.
- **The model's eight lemmas:** one more run each, alone, with a larger cap, not holding the opening. Its GB, cores and hours are stated before it starts. Those still with no result stay argued, as the model README says now.
- **Optional, the owner's call: the byte readers fuzzed once under a memory checker** (this plan's head). That's Messages' readers and the funds scan's, blst included: the one step that hunts a memory-level bug directly, and the funds scan guards funds today. Its GB, cores and hours are stated before it starts.
- **The owner's own Fable passes,** from the kit, whenever the owner chooses: theirs alone.
- **A review of the merged fixes,** across areas, since fix rounds break where areas meet.
- **The live runs:**
  - the release build's run between two preprod wallets (development.md's checklist), after the relay's deploy;
  - the free mainnet checks from a development build: reading mainnet's pool and list, a made-up certificate refused by its chain check, and 56f's drill;
  - and call 1.
- **The review of what changed (2026-11-30). ✅ 3a to 3c,** `web-wallet/1.10.0` to f8db3b8f, the fixes on `web-wallet/messaging-mainnet-review`:
  - **3a:** seven fresh-context lenses (Opus), read-only, each given the kit's COMMON.md and its own brief, never this plan. Each wrote its reproductions and ran none.
  - **3b:** the lead ran the eight reproductions alone at two cores before anything counted: each failed as its report said. Every code fix has a test seen to fail without it.
  - **No critical finding, and no way to the funds key x.** What was found, and done:
    - **high, the list's copy** (seams and worker, each alone; older code): the copy holds some 600 certificates and the relay's list about 220,000. Past the room the oldest-listed Seedelfs read as "doesn't take messages", their certificates on the relay's list, which this plan had left to wait as a matter of growth. New: some 330 Seedelfs listed after one, two certificates each, make it so for every writer. **Fixed:** where a copy let certificates go, a first message's press and a reveal's check read the relay's whole list again and decide on that, the same read whichever Seedelf (`wholeList`). The bigger copy is still a backlog line: that read is exact, and slow on a long list.
    - **high, a claim** (privacy): turning Messages off takes a wallet's listings down 2 to 10 minutes apart, so on a quiet list their removals sit side by side and show them to be one holder's, however the turn-ons were spaced. joint-security.md said "never several by the wallet's own choice". **The docs now say it,** and say to turn each Seedelf off by its own switch to keep them apart. The behaviour is call 2's, still open.
    - **medium to low, Show my Seedelf's one press** (privacy; older code): with its certificate off the list, the press posts the certificate and the reveal together, which tells the relay which Seedelf was shown; the docs said it posts first and says to try again. **The docs now say what happens** [choice, the lead's: a forced "try again" would still leave both posts minutes apart from one address; the owner can ask for the code instead].
    - **low, two regressions of 56e's** (worker): a post answered after the lock's run settled on a list copy the lock had let go, and was posted again after the unlock; and a Seedelf turned on during a catch-up of the pool had its post held back by the wallet's own limit and left for a lane minutes on. **Both fixed.**
    - **low, the relay** (56f's code): a record the sweep forgot came back at the next start, though both files were written. **Fixed;** seedelf-data changed, so a deploy is owed.
    - **low, the makers:** the certificate's maker checked itself on the base it had hashed, and a withdrawal and a reveal weren't checked at all, though each is made again and again. **Each is now read back as its reader reads it,** or refused. No format changes.
    - **low and nits, docs and tests:** "can't spend funds" without the one-instance limit; the policy not updated for 56e's contract read at a switch-off or its unsealed note (now a Changes entry, 30 November 2026); who-paid's record; joint-security.md's stale worker line numbers (the worker is now cited by function); a test that holds rule 8's funds side by the module's own declaration; and the like.
  - **3c:** one fresh-context reviewer (Opus) on the merged fixes, then a last look at what it led to. It found the fixes' own slips: the whole read's bound counted every lane, so a long list was never read through (the lead had found and fixed it meanwhile); that read held the gate shut for its length on a slow relay (the gate now has a turn between its lanes); and a withdrawal the maker's new check refused was dropped for good (it now stays queued, and is made again later). Its last look found one more, in the lead's own fix for the gate's turn: the read waited between lanes for the runner to be through, so the relay could read from its own pages' times whether the pool had just held one of the key's envelopes. The turn is now one fixed length. #431's lesson again: a timing rule reads only the lanes' own schedule, never anything the runner does.
  - **What held** is in `gate56h/FIXES.md`: the keys' inventory and rule 8, nonces, labels, points and wiping; no envelope's contents in any request's timing; the relay's 200s through every crash; every seam between the spec, the crate, the bindings, the worker and both relays.
  - **3d, the overnight batch, passed** (2026-11-30, at 8b625639, all 16 steps):
    - seedelf-platform: fmt, clippy, and `cargo test --workspace`, 1,429 passed;
    - the WebAssembly's Node tests, 94 passed;
    - seedelf-data, offline: fmt, clippy, and 376 tests passed;
    - typecheck, then Vitest: 4,882 passed on the mainnet build, 4,868 preprod-only;
    - the e2e tests on two cores: 112 passed and 1 skipped on the dev build, the same on the store build, and the data layer's 3.
  - **Then** #437 went ready, and CI ran it all again on its own runners.
- **What stays a limit:** no person has reviewed any of it. The docs say "unaudited" where they do now, and SECURITY.md's scope stays as it is [choice]: its rule is a loss of funds, and its Messages line stays true.

### 56i ⬜ The opening

Branch `web-wallet/messaging-mainnet-open`, the last PR before the opening release: a 1.11.x patch after 1.11.0, the owner's choice (2026-12-01), though a feature usually takes a 1.x.0 (plans README).

- **`MESSAGING_NETWORKS` gains mainnet** (networks.ts). Mainnet's x_m is then derived at every unlock, as preprod's is (wallet.ts `derive`). The closed page's path stays for a network not in the list [choice], with its tests.
- **The tests that hold mainnet closed change:** messaging-open.test.ts, messages-open-screen.test.ts, the worker's own, and the e2e tests on the fakes for both networks.
- **The warning goes** on both networks: ✅ done early (the owner, 2026-12-03, `web-wallet/messaging-fe`): `messages.warn.testWallet`, its callout, and its rows in docs/i18n's critical-keys.json, the provenance files and the verified-critical files. Chunk 54's call 22 ends with it. The switch then stands alone with its privacy line, as 54f′'s item 5 asked [choice].
- **The freeze:**
  - protocol.md §20 names the opening release and starts at it, and §21.2's "frozen in its turn" becomes "frozen";
  - seedelf-platform's CLAUDE.md: `seedelf_messaging_key_v1.json` is never edited, as v1's file isn't;
  - a test pins each frozen vector file by its SHA-256, and x_m's salt and info, as `spec_constants_are_frozen` does v1's [choice];
  - from then on, a later format is a new version, never an edit (§20).
- **The docs:**
  - security.md's headline paragraph and *Before production* (each item done, an AI work product, or a stated limit);
  - privacy.md: mainnet's Messages, and the one server that now sees a mainnet wallet's chain reads and its posts together;
  - architecture.md, flows.md, keys-and-accounts.md;
  - development.md's checklist lines for Messages on mainnet;
  - the seedelf-messaging README's "A test on preprod, for now".
- **The privacy policy:** a dated *Changes* entry, since mainnet's Messages now reach the relay (plans README).
- **The store listing** (store/README.md):
  - the Messages paragraph in en, es and ja, and the `alarms` justification;
  - whether Messages takes the *Personal communications* box stays the owner's call, with its facts there.

  A post on X is the owner's. If it says "first", it hedges that word and searches again before it goes out, since memos and third-party chat already exist on Cardano.
- **The release:** development.md's own steps, block for block, with no wrapper:
  1. the relay deployed first, if seedelf-data changed;
  2. `npm run tokens` and `npm run dreps`;
  3. the store images;
  4. the tag `web-wallet/<version>` on the zip's commit;
  5. a row in releases.md, and the record in release-records.md.
- **When it lands:**
  - the backlog's line *Opening Messages on mainnet* goes;
  - what still holds moves into the design docs;
  - what's left open becomes backlog lines;
  - this plan moves to the archive with its record.

## Not in this chunk

- **Rotating x_m:** the generation byte is there for it (chunk 55's call 8).
- **A key per Seedelf.**
- **Groups (Sender Keys), prekeys and multi-device.**
- **Attachments and media:** a chunk of their own (54f′'s item 7). A media decoder would hand strangers' bytes to code that isn't memory-safe, which is when joint-security.md §4.4 says to look at Messages' own instance again.
- **Delivery receipts.**
- **A plain proof of a handle,** until users ask for one.
- **The rate limit that costs a troll Seedelfs:** a zero-knowledge proof of a listed register with a tag per period (chunk 55, *Not in this chunk*).
- **Block:** a writer is unlinkable across conversations by design, so a block could hold only a verified Seedelf. Only if users ask.
- **Post-quantum.**
- **Messages in the CLI:** its x is random, with no phrase, so it has no x_m.
- **Messages in an instance or a context of its own:** dropped (this plan's head, 56c).
- **x wrapped under a non-extractable WebCrypto key between uses:** offered with the isolation (2026-11-28), not chosen. The fuzzing offered with it is now 56h's option.
- **Hiding request timing** from the relay and the data layer: an assumption (the owner, 2026-11-24).
- **Tor:** parked (backlog).

## What doesn't change

- **The formats, the relay's v1 routes and what they answer,** but for 56d's draws, which no reader can tell from drawn ones.
- **The screens' shapes and flows,** the switch off by default, and listing at a Seedelf's own switch.
- **Spending, Lovejoin and the one-time keys:** x, as now.
- **The data layer's other routes and their health.**

## The owner's calls

Each has a recommendation, which the owner can overturn.

1. ❓ **A live run on mainnet before the opening.** Without one, the first Messages conversation on mainnet is a user's, so a fault only mainnet has, such as its list's chain check on a real Seedelf, would reach that user first.
   - **(a) No mainnet run:** the release build's run between two preprod wallets, and the free checks against mainnet's relay from a development build: reading its pool and list, a made-up certificate refused, and the off switch stopping and starting mainnet's Messages.
   - **(b) Also a run between two of your own wallets that already hold a mainnet Seedelf each,** on a development build of the opening's commit. No ADA is spent. While it runs, those two Seedelfs are on mainnet's public list, and for a week after they're withdrawn, the list shows they were.
   - **Recommended: (b), if you already have two such wallets; otherwise (a).** Minting Seedelfs for it would cost ADA, so that isn't offered.
2. ❓ **Turning Messages off, while few others use it.** Turning Messages off takes every Seedelf of yours off the public list, a few minutes apart. While few others post, anyone reading the list can see they went together and guess they're one person's.
   - **(a) As now:** minutes apart, and privacy.md and the policy say plainly what a quiet list shows.
   - **(b) Hours apart, as Lovejoin spreads its returns.** Your Seedelfs then still read as taking messages for up to that long after you turn Messages off, first messages written to them meanwhile go unread, and Remove wallet waits for them or leaves them listed.
   - **Recommended: (a).** On a list that quiet, hours apart still shows them going together, so (b) costs you without hiding it. On a busy list, minutes apart already mix with everyone else's. Seedelfs you turn on one after another are listed by your own presses, so the same sentence in the docs covers them.
   - **What the 56h gate found (2026-11-30):** the docs said only turn-ons close together link Seedelfs, and joint-security.md that the wallet never posts several by its own choice. A switch-off's withdrawals do: three Seedelfs turned on an hour apart, strangers' listings between them, had their removals side by side (the privacy lens's reproduction). The docs now say so, as (a) asks, and give the way to keep them apart today: turn each Seedelf off by its own switch, at times of your choosing, before turning Messages off. (b) is still yours to take.

3. ❓ **Certificates that expire and renew, like a stake pool's KES keys** (the owner, 2026-11-29: "I was thinking about the cert having to be auto renewed kind of like kes keys for nodes. They only last so long before the user has to renew it. But I also do not know how many people will actually be removing their seedelf either. From the few users I know that tested it they basically keep one forever."). Today a turned-off Seedelf leaves the list only by a withdrawal, and the relay must remember every withdrawn certificate for as long as its Seedelf stays put, or anyone who kept its bytes could list it again; most of the bugs 55h's review found were in that remembering.
   - **(a) As now:** a certificate lasts while its Seedelf stays put; withdrawals, retired digests and the per-name bound stay.
   - **(b) A certificate names a period** (a week or a month [choice]) and the relay drops it when the period ends. While Messages is on, the wallet posts a fresh one before the old one runs out, which tells the relay nothing it doesn't see already (the wallet reads every minute). Turning a Seedelf off just stops the renewing: it leaves within a period, or at once with a withdrawal, which becomes a shortcut rather than the only way. An old certificate can't come back, since it has expired, and dead entries leave the list by themselves, so most of the withdrawn-digest bookkeeping goes. The costs: a format change (it must land in **56d**, before the freeze, with joint-security.md first, as it changes what x signs); a Seedelf whose owner doesn't unlock within a period stops taking messages until they do, as the relay's 36 hours already work for messages; one post per Seedelf per period; and each renewal is another certificate made with the Seedelf key x, so x makes a proof every period where today it makes one per turn-on (each is as safe as today's: its nonce derived, its output checked before it leaves, 55h).
   - **Recommended: (b),** decided at 56d's start. Since people keep one Seedelf for good, renewing is the everyday case and moving one the rare one, which is the case expiry handles best; the independent opinion of 2026-11-29 (gate55h's `opinion-report.md`) proposed the same simplification.

## Unknowns

- **The list on mainnet** [measure]:
  - how big it gets;
  - how long a whole read takes at a press;
  - what IndexedDB's quota gives an extension [assumed].
- **The relay at mainnet's caps** on the droplet: memory, a withdrawal's rewrite, certificate posts [measure].
- **How often mainnet's view passes a Seedelf by,** db-sync against Kupo, which 56f's two views answer [measure].
- **What 1.10.0's users report, and how many there are** [assumed: few at first].
- **The eight lemmas with larger caps** [measure].
- **Timing in Chrome's service worker** [measure].
- **IPv6 on the VPS, and `DATA_MESSAGING_GB_MONTH` as set now** [assumed: set at 54c's deploy; `/health` says].
- **The memory cap the VPS runs under:** the repository's unit file says `MemoryMax=3G`, and a deploy doesn't install it, so the droplet's own may differ [assumed].
