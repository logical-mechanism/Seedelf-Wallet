# Chunk 56 · Messages on mainnet

**Status: ✅ opened on mainnet in 1.11.2** (item 3 below); this plan waits only for its move to the archive. As it stood on 2026-12-07, before the opening: ✅ 56e (#431, #433). ✅ 56f (#429, deployed; its live test and off-switch drill passed). ✅ 56h's light part: the dependency advisories in CI (#435) and the review of what changed, with its fixes and the overnight batch (#437). 56b's design was dropped and 56c stopped (2026-11-29, below). 1.11.0 and 1.11.1 shipped all of it on preprod, with the one switch (#449), and 1.11.1's gate ran the two-wallet run on preprod. The relay that's running is `main`'s: seedelf-data hasn't changed there since its last deploy (2026-12-04). The AI pass's branch changes it, so a deploy was owed once that merged: it was made from `b31710dc`.

**Left, in order** (the owner, 2026-12-07: "a docs pass then a high skilled AI pass again"):
1. ✅ **The docs pass** (#454): every Messages doc checked against the code by fresh-context reviewers and corrected; the owner's calls of 2026-12-07 written in; security.md's *Before production* list rewritten as *What's still open*, since no person will review it for now; the CLAUDE.md files checked.
2. ✅ **The AI pass** (#455; 56h, *The AI pass before the opening*, in 56h's section): the clean room, the review with its fixes, and the fuzzing. No critical or high finding, and no path to x or x_m from an attacker's bytes. **Left of it:** a relay deploy, since seedelf-data changed. It was, with the two checks that hunt what the freeze makes permanent:
   - **The clean room, once more:** one fresh agent, given protocol.md and construction.md and never the code, reproduces the crate's five vector files and `seedelf_messaging_key_v1.json` byte for byte. Earlier ones covered every file but the key file: messaging_v1 and the relay's on 2026-11-24, and the session, reveal and certificate files after chunk 55 (55b, 2026-11-26: 1,042 of 1,042 values). No vector file has changed since. What's new is the key file, which freezes too, and the spec's text, which 56h and the two-network pass changed since. What it can't reproduce from the text is an ambiguity, pinned in the text or by a fixture before the freeze (56d's loose ends). The kit's `clean-room.md` is still one-key, so it's refreshed first.
   - **The fuzzing,** once, under a memory checker: Messages' byte readers and the funds scan's, blst included. It's the one step that hunts a memory-level bug directly, and the funds scan guards funds today, Messages on or off. Its GB, cores and hours were stated before it started, and it ran on the owner's word: two cores for 100 minutes, each run under 4 GB.
   - **A high-effort review** of Messages as it stands, not only what changed: the kit's lenses, each a fresh-context agent on Opus or lower, given the code and the spec and never another lens's findings. The owner's own Fable passes are theirs alone.
3. ✅ **56i, the opening,** in 1.11.2 (#456, merged as `b31710dc`; below, *56i*): mainnet opened in the code, §20's freeze started, the docs, the policy and the listing brought up to date, with the release's part 1. The relay was deployed from `b31710dc`, and the package built there; its record is [release-records.md](release-records.md)'s 1.11.2. Call 1, the mainnet run before the opening, wasn't taken. **Left:** this plan's move to the archive, with what's still open made backlog lines (*When it lands*, below).

**Handoff for 56i** (the AI pass's lead, 2026-12-07):
- **Where the work is.** Pull request #455, branch `web-wallet/messaging-mainnet-ai-pass` from `main` at 87dccd5e. The record is `Seedelf-Wallet-reviews/1.11.2/ai-pass/`: `FIXES.md` (what was found and done), each lens's brief and report, `repros/`, the clean room's harness, and the fuzz run's summary (`fuzz-run-summary.txt`).
- **The fuzz run** (2026-12-07, on the owner's word): ten minutes a run, two at once on two cores, each under 4 GB. Twenty runs, 61.6 million inputs, nothing found, and none of the 1,154 inputs replayed through the wallet's module trapped it. `fuzz/README.md` has its table, and says what's thin: `first` and `session` on the wallet's build of blst, some 35,000 and 21,000 inputs. `FUZZ_OUT=~/.cache/seedelf-ai-pass/fuzz-out fuzz/run.sh run` runs it again from what this run kept, while that folder is there, and longer by `FUZZ_SECONDS`. **No overnight batch this time** (the record's `overnight.sh` wasn't run): its other steps are what CI runs on the pull request.
- **A relay deploy is owed** once the pull request merges (the prices' table, a log line): Actions → *Data layer deploy*, the owner's approval, as development.md has it. Before the opening's release, not with it.
- **What 56i takes from this pass:** the privacy lens's lines for the opening (56i's list, *What the privacy lens listed*); the store listing's line on the public list; and §20's wording, which already says what stays open in the vector files, so nothing there waits on a fixture.
- **Nothing new is the owner's from this pass.** The kit's `arguments.md` is refreshed for two keys and wasn't run: 56h lists the written arguments as not holding the opening. The reveal dialog's missing line is 56g's, and the pushed-out requests' notice a backlog line. The funds' own provers stay as they are: a hardware fault's reach is a stated limit (joint-security.md §8), not a gate, and a backlog line. **Still the owner's, from before:** call 1 (the mainnet run), and 56d's derived draws, which this pass leaves for the backlog as the plan recommended, since every loose end was pinned without re-recording a vector file.
- **Gotchas this pass met:**
  - **CI checks `cargo fmt`** in both workspaces: run `cargo fmt --all` after any Rust edit (there's no formatter for the TypeScript).
  - **A mutation script must touch the file it restores,** or cargo reuses the mutant's build: one whole-crate run tested a mutant before that was seen.
  - **joint-security.md cites line numbers** in certificate.rs and reveal.rs: a change to either moves them. `~/.cache/seedelf-ai-pass/lead/js-edits.py` wrote this pass's from the code; after the merge they're edited by hand again.
  - **A reviewer agent can't write its report file:** the harness refuses it, so each hands its report back as text, and the lead saves it.
  - **The Bash guard refuses a command that names a secret file's pattern,** even in a glob that lists a folder: name the files wanted.

**Maybe** (the owner, 2026-12-07: "3 maybe", since Messages has been tested a lot on preprod and on mainnet already): a long scripted run between two preprod wallets, on 1.11.1's harness (`~/.cache/seedelf-gate-1.11.1/lead/live/`), for hours: chats both ways, locks, the worker stopping, Remove wallet and a restore. And the free mainnet read (56h's *The live runs*), which hasn't run since 56e changed the worker.

**The owner's calls** (*The owner's calls*, below): call 3 decided (a), certificates don't expire, and call 2 decided (a), both 2026-12-07. The automatic turn-off and the two pools' syncs are said as they are at the opening (calls 4 and 5). Open: call 1, the mainnet run, and 56d's derived draws (recommended for the backlog).

**Chunks 54 and 55 are closed,** and their plans are in the archive: [chunk-54-messaging.md](../archive/plans/chunk-54-messaging.md) and [chunk-55-messaging-key.md](../archive/plans/chunk-55-messaging-key.md). The lists this plan takes from them are there: chunk 54's *Before Messages opens on mainnet* and *For 1.10.x*, and chunk 55's *Left for 1.10.x* (in 55b's section).

**The isolation is stopped (2026-11-29).** 56b designed, and 56c began to build, Messages in a WebAssembly instance and a context of its own, so that a memory-level bug in Messages couldn't reach the funds key x. A side session of the owner's (Fable 5.2) found it guards almost nothing, and the lead checked its key claim against the code: the funds scan already decodes every register at the wallet contract, 96 bytes a stranger chose, with blst, and multiplies it by x (`Register::is_owned`, seedelf-crypto/src/register.rs, called for every contract UTxO from balances.ts and contract-scan.ts), Messages on or off. seedelf-messaging forbids `unsafe`, blst is the module's only C, and a trap is contained already (W9), while the split's own handling of the keys would have added risk of its own, with no audit to catch it. The owner: "only real risk counts". 56c's work is parked on `web-wallet/messaging-mainnet-isolation`, never to land. joint-security.md §4.4 and architecture.md's *Where Messages runs* say why, and the limit that stays.

**How the remaining steps work:**
- **Chunk 54's rules hold:**
  - every state change goes through Messages' one queue;
  - nothing new reaches a server before the user turns Messages on;
  - en, es and ja;
  - every privacy note stays;
  - no keep-alive.
- **Light by default:** at most two cores, one command at a time. Targeted tests: `taskset -c 10,11 npx vitest run tests/<file> -t '<name>' --maxWorkers=2`.
- **A heavy run needs the owner's OK first,** with its cores, memory and time: the whole suite, the e2e tests, a whole-workspace `cargo test` or clippy, a fuzzer, a model run. They go last, in one overnight script the owner starts, each step under a memory cap, as 56h's batch did (`Seedelf-Wallet-reviews/1.11.0/gate56h/overnight.sh`). CI runs the suite on a PR without the owner's cores.
- **Reviewers run read-only:** no build and no test, each reproduction written as an untracked file with the command that runs it, which the lead runs alone at two cores before a finding counts.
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

**What the owner asked (2026-11-29):** "Get an agent to write a chunk 56 that focuses on the mainnet release of the messaging feature. Because closing 55 should close 54 for the preprod only testing. Then 1.10.0 will be released when we are done with 55. Then 56 can be the ok fix the things related to user feedback if it exists and do any remaining parts to get this mainnet ready. We can include that chunk on this branch."

**The frame:**
- **Chunk 55's gate closes chunk 54's too.** 55h is 54g's gate for the release, so 1.10.0 ships Messages on preprod only, as a test (chunk 54's call 17).
- **Chunk 56 comes after 1.10.0, in this order:**
  - preprod's feedback first (56a), from the release on, and only if there is some;
  - then what mainnet needs (56b to 56h);
  - then the opening itself (56i), in a release of its own: a 1.11.x patch after 1.11.0 (the owner, 2026-12-01).
- **Mainnet's gate, the owner's (2026-11-28):** two WebAssembly instances, one holding x and one holding x_m. **Dropped on 2026-11-29** (above).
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
- **Mainnet's x_m can already be derived** [code]. `MessagingKey.fromEntropy(entropy, 0, "mainnet")` takes network byte 0x01 (wasm/src/bindings.rs `messaging_network`; seedelf-crypto derivation.rs `MESSAGING_MAINNET`). Its vectors cover both networks (seedelf-crypto's `seedelf_messaging_key_v1.json`). wallet.ts's `derive` makes one for each network in `MESSAGING_NETWORKS` at every unlock.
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
- **AI review is the bar:** no human audit or outside review is in view (the owner, 2026-11-23). So the reviews are made independent instead. Every agent runs on Opus or lower, with its model passed explicitly. Fable runs are the owner's own, from the review kit, and no agent starts one (the owner, 2026-11-28: "Any fable runs by myself and only myself will be special focused runs for review later on.").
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
- **Derive, don't draw:** the three proofs' simulated c₂ and z₂ (joint-security.md §9, *Open*; security.md, *What's still open*), and a send's salt (§9, *Guarded: a repeated start*): **56d**.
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
- **The list's copy:** 256 KiB, about 600 certificates, past which the oldest listed Seedelfs read as taking no messages. Since 56h's gate a press whose copy let certificates go reads the relay's whole list instead (`wholeList`), so the bigger copy waits as a backlog line (*A copy of the certificate list that holds all of it*), worth doing once a network's list nears a few thousand certificates.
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
- **security.md's headline paragraph** ("A test on preprod, for now"): **56i**. Its *Before production* list is *What's still open* since the docs pass (2026-12-07): each item open, an AI work product, or a stated limit, and no person's review.
- **protocol.md §20's title and opening paragraph, and §21.2's freeze:** **56i**.
- **Every doc that says "preprod only" or "a test":**
  - privacy.md and the privacy policy, with a dated *Changes* entry;
  - flows.md, architecture.md, keys-and-accounts.md;
  - development.md's checklist;
  - store/README.md's listing in three languages;
  - the backlog's line.

  All in **56i**.
- **What the relay links once both pools are open** (the two-network pass, 2026-12-05; joint-security.md §7.6): with Messages on for both networks, one alarm syncs both pools from one IP address at the same ticks (messaging.ts `syncAll`), and both pools are one server's. So the relay can tie a wallet's preprod Seedelfs to its mainnet ones. **Said as it is** in privacy.md and the policy at the opening, the syncs not set apart (the owner, 2026-12-07; call 5): **56i**.
- **The automatic turn-off on mainnet** (1.11.1's gate, worker#2 and claims#3): Messages left on after the last Seedelf on drops out of the chain's reading go off by themselves, after 35 minutes and a second reading. On mainnet the data layer gives those readings and the relay is the same server, so a server that left a Seedelf out of an address's readings that long would see that address read the list once and stop, and learn it holds that Seedelf's phrase, where another browser listed it. **Said as it is** in privacy.md and the policy at the opening, the behaviour unchanged (the owner, 2026-12-07; call 4): **56i**.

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

### 56d ⛔ The protocol's last changes before the freeze

**Not taken: the freeze came first, in 1.11.2** (1.11.3's gate, words#6). Nothing below was done before it, so none of it is ever done in place: the vector files are frozen (protocol.md §20), never re-recorded, and the derived draws are [the backlog's](../backlog.md) line, with vector files of their own beside the frozen ones if they're built. What follows is the step as it was planned.

Branch `web-wallet/messaging-mainnet-protocol`. **❓ The owner's call:** the derived draws are recommended for the backlog, since no reader can tell them from drawn ones. But the session and reveal vectors record a writer's bytes, and the freeze pins those files by their hash: after the freeze the derived draws would come with vector files of their own beside the frozen ones, and the crate would keep the drawn path its frozen vectors test. Before the freeze, the files are re-recorded once, in place. Call 3 was decided (a) on 2026-12-07, so nothing here changes a format. The loose ends are what the clean room (56h) finds it can't reproduce from the text, pinned before the freeze.

- **joint-security.md first:**
  - **Derived c₂ and z₂:** an HMAC under the prover's key, x_m, over the statement and the 32 drawn bytes, as the nonces are. It publishes values derived from x_m, so it's a new use of x_m: §4, rule 2m and §7 take it in, and §9's *Open* section closes.
  - **A send's salt from the message key, the drawn bytes and the plaintext.** It's a use of no long-term key, and it closes §9's *Guarded: a repeated start* for a source that repeats.
- **The crate,** then the session and reveal vectors re-recorded once, on purpose. Readers and formats stay as they are (security.md, *What's still open*: "It changes only what a writer does"), so preprod needs no reset.
- **The loose ends,** each settled in the text or pinned by a fixture:
  - **the recipes and draws** of the negative cases (§16.6, §19.6, §17.7);
  - **the handle's register** for the reveal file's two conversations;
  - **which refusal wins** for a bad length with a bad version, and for a first contact too large and past its share;
  - **§16.4's `max_text_len`;**
  - **§16.5's role bytes** and the byte order of its integers;
  - **§16.1's "never less than its own inner message";**
  - **`0x02` sends** at each size's edge.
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
- **The list's copy holds the whole list** [choice]. **Waits** (a backlog line since 56h's gate): 256 KiB holds about 600 certificates, so it matters only near that many listed Seedelfs. It's taken up once 56a's figures near it, else a backlog line at the chunk's end. Every entry is public, and reads stay whole and by cursor, never by name, so a writer reaches every listed Seedelf.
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
- **Show your Seedelf's question says a reveal can't be taken back** (the AI pass's worker lens): it says who can check it, and not that it stays shown. One line more.
- **Strings in en, es and ja,** each new critical one back-translated blind. flows.md and the e2e tests change in the same commit as a control. Each screen is checked by eye, in the screen harness where the fakes can't reach a state.

### 56h 🚧 The review bar

Branch `web-wallet/messaging-mainnet-review` for the fixes; the review's own record is kept beside the repository, in `Seedelf-Wallet-reviews/`. **The light part is done:** the review of what changed, `cargo-deny`'s advisories in CI (#435, #437), and the preprod live run (1.11.1's gate). **Before the opening** (the owner, 2026-12-07; this plan's head): the clean room, the fuzzing and a high-effort review of Messages as it stands, **all three done** (*The AI pass before the opening*, below). The model runs, the written arguments, the mutation passes and timing in Chrome's worker go on after it.

- **The review kit refreshed** for two keys in one instance. Its COMMON.md still describes one key, and only certificate-funds.md knows two. Its isolation lens (`kit/isolation.md`, from 56b) is retired with the design.
- **Fresh-context lenses,** each on Opus or lower with its model passed. Each gets the code and the spec, never this plan or another lens's findings. A finding counts only with a reproduction. They run in the handoff's four phases (step 3): the lenses read-only, the lead's checks and fixes at two cores, a review of the fixes, then the multicore runs in one overnight batch at the very end. The lenses:
  - **keys:** x and x_m, in one instance;
  - **the certificate and funds;**
  - **the worker;**
  - **the relay,** with mainnet's index and sweep;
  - **privacy claims;**
  - **wallet regressions;**
  - **seams.**
- **A clean room from the spec alone.** ✅ Done 2026-12-07 (below). It reproduces, byte for byte, the crate's five vector files and seedelf-crypto's `seedelf_messaging_key_v1.json`, from protocol.md, construction.md and the files.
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
- **The byte readers fuzzed once under a memory checker.** ✅ Done 2026-12-07, before the opening (below). That's Messages' readers and the funds scan's, blst included: the one step that hunts a memory-level bug directly, and the funds scan guards funds today.
- **The owner's own Fable passes,** from the kit, whenever the owner chooses: theirs alone.
- **A review of the merged fixes,** across areas, since fix rounds break where areas meet.
- **The live runs:**
  - the run between two preprod wallets (development.md's checklist): **✅ done in 1.11.1's gate** (2026-12-05, [review-1.11.1.md](../archive/plans/review-1.11.1.md), *The live runs*), on the one switch, with the relay as deployed;
  - the free mainnet checks from a development build: reading mainnet's pool and list, a made-up certificate refused by its chain check, and 56f's drill. The last two passed in 56f; the read hasn't run since 56e changed the worker, and is a maybe (the owner, 2026-12-07);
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
- **The AI pass before the opening** (2026-12-07, at 87dccd5e; the record is `Seedelf-Wallet-reviews/1.11.2/ai-pass/`, and `FIXES.md` there has every finding with what was done):
  - **The kit** refreshed for two keys in one instance: COMMON.md, the clean room's brief, arguments.md, timing.md and the wallet-regressions lens. arguments.md and timing.md weren't run.
  - **The clean room:** one fresh agent, given protocol.md, construction.md, RFC 9380's text and the six vector files, never the code. 1,671 of 1,671 comparisons, 1,418 of them reproductions, the key file's 88 among them; the lead's own re-run agrees. It couldn't settle eleven things from the text, and found ten rules the files' bytes don't pin. **56d's loose ends, each settled:** in protocol.md's text (§16.1, §16.4 to §16.6, §17.2, §17.7, §19.6, §21.2, §21.4, §21.7) or by a test, twelve rule mutants killed. No vector file was re-recorded [choice, the lead's: the one re-record is 56d's, and cases can go in a file of their own beside the frozen ones at any time].
  - **The review:** seven fresh-context lenses (Opus), read-only, each given COMMON.md and its own brief, never this plan or another's findings; five sent back for what their first pass left unread. The lead ran the eleven reproduction files alone at two cores: each failed as its report said.
  - **No critical or high finding, and no path to x or x_m from an attacker's bytes.** What was found, and done:
    - **medium, the relay:** a new address was refused every post while the prices' table was held full, which posts that are never kept could do at one base stamp each. **Fixed:** the table refuses no one, and lets the address counted least recently go.
    - **medium, a claim:** the docs said a watcher of the connection sees message-sized posts. A turn-on's post and a turn-off's are far smaller, so a watcher tells them apart, and from the public list which Seedelf. **The docs now say it** (privacy.md, the policy with a *Changes* entry, protocol.md §11).
    - **low, the makers:** a certificate, a reveal or a withdrawal made whole on a nonce that a fault changed passed its maker's read-back; beside a good one from a random source that repeated, the pair gives x_m, and for a certificate x where the fault can be guessed. **Each maker now derives its nonces again and holds what it made to them.** The lenses found the first two, the lead the withdrawal's. The funds' own provers have no such check: stated in joint-security.md §8, and the owner's call.
    - **low, the worker:** a switch off's withdraw-all dropped by a turn-on before its read ended; a certificate withdrawn over a week before kept by a read from the list's start; Show my Seedelf offered, and reading the chain, with Messages off; a pushed-out request leaving with no word; the list's copy growing into payments' reserve while off; a silent relay asked every minute while off. **Each fixed,** with a test that fails without it.
    - **low, the seams:** no test held the words the wallet branches on to the relay's (now one does, and §20 lists all eleven); the Playwright relay took any withdrawal (it checks them now); data-layer.yml's path filter left out three files its Rust reads.
    - **Left as stated limits, or the backlog's:** the relay's shared processor; its sweep with no cap; preprod's Koios day; four relay rules no test holds; a UTxO with two Seedelf tokens; three wordings.
  - **The merged fixes** read across areas by one fresh reviewer, then a last look by the same one. It found the fixes' own slip, where two of them met: a certificate's post answered `already` with other bytes sends the list's copy back to the list's start, and a read already on its way then ended as usual, undid that, and dropped every certificate the copy held as not met again, each still listed. **Fixed:** a restart made under a read stands when that read ends. And three smaller ones, fixed: a switch off's withdrawals owed with the switch on again weren't looked for again in the same unlock where the contract's reading failed; the words test matched two of its words in the wrong places; one of the quiet wait's tests didn't hold what it said.
  - **The fuzzing** (`fuzz/`, new): twelve targets over Messages' byte readers and the funds scan's register decode, under libFuzzer and the address sanitizer, with blst built as the wallet's module runs it (32-bit limbs, no assembly) and as the CLI and the server do; what five of the wallet's targets keep, those whose bytes a binding takes as they are, is replayed through the built module. It's built outside both workspaces by a nightly toolchain named on the command line, downloads nothing, and every target has a time limit and a memory ceiling. **The run** (on the owner's word; two cores, 100 minutes, each run under 4 GB): twenty runs of ten minutes, 61.6 million inputs, 2.8 million of them on the wallet's build of blst, the slowest. **Nothing found:** no crash, leak, timeout or out-of-memory, and none of the 1,154 replayed inputs trapped the module. That says the readers held for those inputs, not that no input breaks them.
  - **Checked at two cores:** the crate's suite (274) and clippy, the data layer's offline suite (386) and clippy, `cargo fmt` in both workspaces, the bindings' Node tests on the rebuilt module (95), typecheck, and every Messages test file (981 tests). No overnight batch this time: the whole suite on both builds, the workspaces' whole tests and clippy, and the e2e tests are CI's, on the pull request.
- **What stays a limit:** no person has reviewed any of it. The docs say "unaudited" where they do now, and SECURITY.md's scope stays as it is [choice]: its rule is a loss of funds, and its Messages line stays true.

### 56i ✅ The opening

Branch `web-wallet/messaging-mainnet-open`, the last PR before the opening release: a 1.11.x patch after 1.11.0, the owner's choice (2026-12-01), though a feature usually takes a 1.x.0 (plans README). The release is **1.11.2**.

**Done on the branch (2026-12-07, the owner: "lets turn on mainnet for the messager"):**
- `MESSAGING_NETWORKS` is `["preprod", "mainnet"]`, so every wallet derives mainnet's x_m at each unlock. The closed path stays, for a network a later release adds closed: its tests pass a list that leaves mainnet out (`testBalances({ messagingNetworks })`, `PreferencesService(local, list)`), or mock it on the page (messages-open-screen.test.ts, messages-no-view.test.ts), and pin that both are open with no list passed. The e2e test of mainnet's page checks it's preprod's.
- The freeze: the key file's `frozen` field names the opening (it said "Not yet"; no value changed), then `the_vector_files_are_frozen` (seedelf-messaging's `tests/vectors.rs`) and `the_vector_file_is_frozen` (seedelf-crypto's `messaging_key_test.rs`, beside `spec_constants`, which pins x_m's salt and info) hold each file to its SHA-256; seedelf-platform's CLAUDE.md says they're never re-recorded.
- The docs, the policy (a *Changes* entry) and the store listing, by three editing agents, one file set each.
- Part 1: 1.11.2, `npm run tokens` (no change), `npm run dreps` (one mainnet DRep named), `npm run lovejoin-pools` (preprod's read height alone, no new pool), and the data layer's decimals (no change).

- **`MESSAGING_NETWORKS` gains mainnet** (networks.ts). Mainnet's x_m is then derived at every unlock, as preprod's is (wallet.ts `derive`). The closed page's path stays for a network not in the list [choice], with its tests.
- **The tests that hold mainnet closed change:** messaging-open.test.ts, messages-open-screen.test.ts, the worker's own, and the e2e tests on the fakes for both networks.
- **The warning goes** on both networks: ✅ done early (the owner, 2026-12-03, `web-wallet/messaging-fe`): `messages.warn.testWallet`, its callout, and its rows in docs/i18n's critical-keys.json, the provenance files and the verified-critical files. Chunk 54's call 22 ends with it. The switch then stands alone with its privacy line, as 54f′'s item 5 asked [choice].
- **The freeze:**
  - protocol.md §20 names the opening release and starts at it, and §21.2's "frozen in its turn" becomes "frozen";
  - seedelf-platform's CLAUDE.md: `seedelf_messaging_key_v1.json` is never edited, as v1's file isn't;
  - a test pins each frozen vector file by its SHA-256, and x_m's salt and info, as `spec_constants_are_frozen` does v1's [choice];
  - from then on, a later format is a new version, never an edit (§20).
- **The docs:**
  - security.md's headline paragraph ("A test on preprod, for now"); its *What's still open* stays as the docs pass left it, updated for what the AI pass did;
  - privacy.md: mainnet's Messages, and the one server that now sees a mainnet wallet's chain reads and its posts together, with calls 4 and 5 said as they are: the automatic turn-off that one server could provoke and see, and the two networks' pools synced together from one IP address, which ties a wallet's preprod Seedelfs to its mainnet ones;
  - the advice to test with a wallet that isn't your mainnet wallet, in privacy.md, the policy, security.md and the seedelf-messaging README: it goes, since mainnet is then the place itself;
  - architecture.md, flows.md, keys-and-accounts.md;
  - development.md's checklist lines for Messages on mainnet;
  - the seedelf-messaging README's "A test on preprod, for now".
- **The privacy policy:** a dated *Changes* entry, since mainnet's Messages now reach the relay (plans README).
- **Every line that changes at the opening,** as the docs pass's reviewers listed them (2026-12-07), by file and section; each says "preprod only for now", "a test", or names 1.10.0 as the oldest version to respect:
  - **seedelf-messaging:**
    - protocol.md: "(draft)" in the title; the freeze's lines at the top, in §17 ("reaches preprod's pool alone") and in §21.2 (x_m's derivation "frozen in its turn"); §20's heading and every "1.10.0" as the oldest reader or writer, which becomes the opening release; the items that were "to settle before §20's freeze starts" (`0x02` sends at each size's edge, the `checks` list, the page vectors) are reworded as left open, by the AI pass (§16.6, *What stays open in the files themselves*): nothing to do there; the derived draws, open after the freeze (security.md's *What's still open*);
    - security.md's headline paragraph; README.md's "A test on preprod, for now", its line on what §20 freezes, and its pointer to this plan (which moves to the archive);
    - joint-security.md §7.6: the lines on Messages open on preprod alone, the test-wallet advice, and the one address that reads mainnet's account and preprod's messages.
  - **seedelf-platform/CLAUDE.md:** `seedelf_messaging_key_v1.json` freezes, never re-recorded, as v1's file isn't.
  - **The web wallet's docs:**
    - privacy.md's *Seedelf Messaging*: on preprod only for now, the mainnet page's line, the test-wallet bullet, preprod's server alone; and calls 4 and 5, said as they are;
    - the privacy policy: its summary, its opening paragraph, the services list's Messages lines, the test-wallet advice, call 4's sentence, and a new dated *Changes* entry;
    - architecture.md: `MESSAGING_NETWORKS`, the closed-network gate's section, "preprod alone for now" in the Messages overview, and the closed-network tests named in its test list;
    - flows.md: the Messages page's mainnet line and the closed network's words;
    - keys-and-accounts.md: "Frozen when Messages opens on mainnet";
    - development.md: the checklist's Messages lines (preprod alone, the `/messaging/v1/preprod/` paths, the mainnet page's line), with mainnet's own;
    - store/README.md: the notes' Messages line, the listing's "a test, on preprod only" and "(preprod only for now)" in en, es and ja, and the facts for the *Personal communications* box;
    - backlog.md's line on opening Messages on mainnet.
  - **The root README.md:** "Seedelf Messaging: on preprod only for now", and its two other Messages lines.
- **What the privacy lens listed for the opening** (the AI pass, 2026-12-07; its report's *What the docs must say once mainnet opens*), beyond the lines above:
  - **One server for the chain and for Messages on mainnet.** The policy's "A listing says nothing of … your account" and privacy.md's "ties it to nothing else" stop being true as a mainnet user reads them: the list's server also answers that account's reads, so it ties each Seedelf turned on to the account. The same server gets the unlock's relay read and Home's account reading seconds apart, and every press's reads (writing first, Show my Seedelf, a reveal's check), where privacy.md still says "(on preprod it goes to Koios)" and "neither server". With *Read Cardano through Koios only* on, the relay is then all that server sees of the device: say that for mainnet too.
  - **Both networks on for one phrase** is call 5's, said as it is; privacy.md's and the policy's "the exception" for the per-network key reads as if nothing links the networks.
  - **Across networks, both ways:** privacy.md and the policy name only preprod's pool read from a wallet showing mainnet. With mainnet open, mainnet's pool is read while the wallet shows preprod, and turning mainnet's Messages off from there reads mainnet's whole contract.
  - **A stolen messaging key on mainnet:** "only a new recovery phrase leaves a stolen one behind" then means moving the funds too. And "gets your messages" says more than protocol.md §1.1 does.
  - **Mainnet's chain check** is the data layer's, every 2 minutes: a removal follows a move within minutes, so whoever reads the list can tie a removal to the move's transaction.
  - **Every mainnet wallet derives mainnet's messaging key at every unlock,** Messages used or not.
  - **The store listing's "What it doesn't hide"** gains the public list: turning a Seedelf on lists it for anyone to read.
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
2. ✅ **Turning Messages off, while few others use it. Decided (a)** (the owner, 2026-12-07): as now, minutes apart, and the docs say what a quiet list shows. Turning Messages off takes every Seedelf of yours off the public list, a few minutes apart. While few others post, anyone reading the list can see they went together and guess they're one person's.
   - **(a) As now:** minutes apart, and privacy.md and the policy say plainly what a quiet list shows.
   - **(b) Hours apart, as Lovejoin spreads its returns.** Your Seedelfs then still read as taking messages for up to that long after you turn Messages off, first messages written to them meanwhile go unread, and Remove wallet waits for them or leaves them listed.
   - **Recommended: (a).** On a list that quiet, hours apart still shows them going together, so (b) costs you without hiding it. On a busy list, minutes apart already mix with everyone else's. Seedelfs you turn on one after another are listed by your own presses, so the same sentence in the docs covers them.
   - **What the 56h gate found (2026-11-30):** the docs said only turn-ons close together link Seedelfs, and joint-security.md that the wallet never posts several by its own choice. A switch-off's withdrawals do: three Seedelfs turned on an hour apart, strangers' listings between them, had their removals side by side (the privacy lens's reproduction). The docs now say so, as (a) asks, and give the way to keep them apart today: turn each Seedelf off by its own switch, at times of your choosing, before turning Messages off. (b) is still yours to take.

3. ✅ **Certificates that expire and renew, like a stake pool's KES keys. Decided (a)** (the owner, 2026-12-07: "call 3 is keep as is"): a certificate lasts while its Seedelf stays put. With no human review and no testers, a format change, a renewal timer in the wallet and an expiry sweep on the relay right before the freeze cost more than the bookkeeping they'd replace, which is built, reviewed twice and deployed; and renewing would have the funds key make a proof every period. Expiry can still come later, as a new certificate version. How it was asked (the owner, 2026-11-29: "I was thinking about the cert having to be auto renewed kind of like kes keys for nodes. They only last so long before the user has to renew it. But I also do not know how many people will actually be removing their seedelf either. From the few users I know that tested it they basically keep one forever."). Today a turned-off Seedelf leaves the list only by a withdrawal, and the relay must remember every withdrawn certificate for as long as its Seedelf stays put, or anyone who kept its bytes could list it again; most of the bugs 55h's review found were in that remembering.
   - **(a) As now:** a certificate lasts while its Seedelf stays put; withdrawals, retired digests and the per-name bound stay.
   - **(b) A certificate names a period** (a week or a month [choice]) and the relay drops it when the period ends. While Messages is on, the wallet posts a fresh one before the old one runs out, which tells the relay nothing it doesn't see already (the wallet reads every minute). Turning a Seedelf off just stops the renewing: it leaves within a period, or at once with a withdrawal, which becomes a shortcut rather than the only way. An old certificate can't come back, since it has expired, and dead entries leave the list by themselves, so most of the withdrawn-digest bookkeeping goes. The costs: a format change (it must land in **56d**, before the freeze, with joint-security.md first, as it changes what x signs); a Seedelf whose owner doesn't unlock within a period stops taking messages until they do, as the relay's 36 hours already work for messages; one post per Seedelf per period; and each renewal is another certificate made with the Seedelf key x, so x makes a proof every period where today it makes one per turn-on (each is as safe as today's: its nonce derived, its output checked before it leaves, 55h).
   - **Recommended then: (b),** to be decided at 56d's start. Since people keep one Seedelf for good, renewing is the everyday case and moving one the rare one, which is the case expiry handles best; the independent opinion of 2026-11-29 (gate55h's `opinion-report.md`) proposed the same simplification.

4. ✅ **The automatic turn-off on mainnet** (1.11.1's gate; *Docs, the policy and the store listing*, above). **Said as it is** (the owner, 2026-12-07): the behaviour stays, and privacy.md and the policy say at the opening what that one server could provoke and see. Not taken: never turning Messages off by themselves on mainnet.
5. ✅ **The two networks' pools synced together** (the two-network pass, 2026-12-05; joint-security.md §7.6). **Said as it is** (the owner, 2026-12-07): the syncs aren't set apart, and privacy.md and the policy say at the opening that the relay can tie a wallet's preprod Seedelfs to its mainnet ones.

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
