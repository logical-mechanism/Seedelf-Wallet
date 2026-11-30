# Chunk 56 · Messages on mainnet

**Status: 🚧 56a open** (from 1.10.0 on, beside the other steps). **🚧 56b, the isolation argued** (`web-wallet/messaging-mainnet-isolation-argument`, from `main` at 3638de9f, 2026-11-29). Written 2026-11-29, during chunk 55's gate (55h), on `web-wallet/messaging-key-gate`, and committed with it. It started once 1.10.0 was out with Messages on preprod. Each step gets its own branch, `web-wallet/messaging-mainnet-<step>`, and its own PR from `main`, as chunks 54's and 55's steps do.

**Chunks 54 and 55 are closed,** and their plans are in the archive: [chunk-54-messaging.md](../archive/plans/chunk-54-messaging.md) and [chunk-55-messaging-key.md](../archive/plans/chunk-55-messaging-key.md). The lists this plan takes from them are there: chunk 54's *Before Messages opens on mainnet* and *For 1.10.x*, and chunk 55's *Left for 1.10.x* (in 55b's section).

**What the owner asked (2026-11-29):** "Get an agent to write a chunk 56 that focuses on the mainnet release of the messaging feature. Because closing 55 should close 54 for the preprod only testing. Then 1.10.0 will be released when we are done with 55. Then 56 can be the ok fix the things related to user feedback if it exists and do any remaining parts to get this mainnet ready. We can include that chunk on this branch."

**The frame:**
- **Chunk 55's gate closes chunk 54's too.** 55h is 54g's gate for the release, so 1.10.0 ships Messages on preprod only, as a test (chunk 54's call 17).
- **Chunk 56 comes after 1.10.0, in this order:**
  - preprod's feedback first (56a), from the release on, and only if there is some;
  - then what mainnet needs (56b to 56h);
  - then the opening itself (56i), in a release of its own.
- **Mainnet's gate, the owner's (2026-11-28):** "They make sense. Separate them, spending wasm and the messaging wasm. Good gate for mainnet." Two WebAssembly instances, one holding x and one holding x_m, and Messages' JavaScript out of the service worker's heap.
- **The specification stays [protocol.md](../../../seedelf-messaging/docs/protocol.md),** with [construction.md](../../../seedelf-messaging/docs/construction.md), [security.md](../../../seedelf-messaging/docs/security.md) and [joint-security.md](../../../seedelf-messaging/docs/joint-security.md). This plan says what changes, in what order, and what's the owner's to decide. Any change to where a key lives or what it does updates joint-security.md first, as the root [CLAUDE.md](../../../../CLAUDE.md) asks.

**The marks:**
- **[code]:** read in this repository (at 55h's worktree, ed59f392 with the gate's fixes under way, so the line numbers in messaging.ts move: symbols are named instead).
- **[choice]:** a call this plan makes, which the owner can overturn.
- **[measure]:** a figure only a prototype or real use gives.
- **[assumed]:** nothing here proves it.

## The goal

- **Messages opens on mainnet,** as on preprod: a switch for each network, off by default, and a Seedelf listed only when its user turns it on (55h, the owner 2026-11-29).
- **A flaw in Messages can't reach funds, memory included.** x and x_m live in separate WebAssembly instances, and Messages' JavaScript runs in a context of its own. x never leaves the spending side. What's left:
  - the certificate, which the spending side makes for a Seedelf the request names, and nothing more;
  - the browser's own process: malware, a compromised browser, and Spectre-style reads inside the extension's process, which the split doesn't reach (said when the owner took it, 2026-11-28).
- **Every item chunks 54 and 55 left for mainnet** is done, or stated as a limit in the docs.
- **The freeze takes effect** (chunk 54's call 19): protocol.md §20's formats, the relay's v1 routes, and x_m's derivation.
- **Nothing is built because it might be wanted.** Features come from what users ask for (the owner, 2026-10-29: "let the features come naturally"; [plans README](README.md): "Demand decides").

## What's already there

- **The switch per network** [code]. `MESSAGING_NETWORKS` is `["preprod"]` ([networks.ts](../../extension/src/networks.ts)), and `messagingOpen` is the one gate for the worker, the preferences and the page.
  - On a network not in it, a switch can't be turned on, one kept on reads as off (`messagingSwitches`, shared/preferences.ts), the worker refuses in words (messaging.ts), and the page shows `messages.warn.openOn` in the switch's place.
  - On preprod, `messages.warn.testWallet` stands under the switch: "Messages are a test for now: use a wallet that isn't your mainnet wallet." (Messages.tsx, testId `messages-test-wallet`).
- **Mainnet's x_m can already be derived** [code]. `MessagingKey.fromEntropy(entropy, 0, "mainnet")` takes network byte 0x01 (wasm/src/lib.rs `messaging_network`; seedelf-crypto derivation.rs `MESSAGING_MAINNET`). Its vectors cover both networks (seedelf-crypto's `seedelf_messaging_key_v1.json`). wallet.ts's `derive` makes one for each network in `MESSAGING_NETWORKS` at every unlock.
- **One module, one instance, one heap** [code]:
  - wasm.ts loads the module once per worker (`loadWasm`). It replaces the instance at a lock and zeroes the old memory (`renewWasm`), and does the same after a trap (`freshWasm`).
  - wallet.ts's `Keys` holds `seedelf`, `cardano`, `oneTime` and `messaging` (one `MessagingKey` per open network) in that instance.
  - The vault's entropy sits in `chrome.storage.session` while unlocked (`SESSION_ENTROPY`), and the private store's key is HKDF-SHA-256 of it, computed in JavaScript (`STORE_SALT`, wallet.ts). Whatever reads session storage reads the phrase.
  - Messages' code is in the worker: background/messaging.ts (9,184 lines) and relay.ts (794). sw.ts hands `MessagingService` its dependencies: `wasm`, `wallet`, `store`, `local`, `session`, `preferences`, `relay`, `ownSeedelfs`, `seedelfRegister`, `revealedRegisters`, `alarm`, `keepAlive` and a few counters. That list is the seam a channel would replace.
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
- **No dependency audit runs in CI** [code] (.github/workflows/).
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
- **Any fix that needs a permission Chrome shows the user at an update** stops and goes to the owner first: an `offscreen` permission, or `unlimitedStorage`, if either turns out to need one [assumed: neither does].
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
- **Two instances, and Messages' own context** (the owner, 2026-11-28; *Steps*): **56b, 56c**.
- **joint-security.md §10's missing test:** a payment to a register of x_m that the funds scan doesn't find: **56c**.
- **x_m's timing,** which joint-security.md §8 says is "to be measured again with x_m", and chunk 54's fuller check (Chrome's worker, the engine's compiled code, the Rust side's SHA-2, HMAC, HKDF and AES-GCM): **56h**.
- **Messages' decrypted lists cleared at a lock** (chunk 54): this goes by construction once Messages' context closes at a lock, with a test: **56c**.

### The protocol and the freeze
- **Derive, don't draw:** the three proofs' simulated c₂ and z₂ (joint-security.md §9, *Open*; security.md, *Before production*), and a send's salt (§9, *Guarded: a repeated start*): **56d**.
- **The vectors' loose ends:** chunk 54's list of what the clean room found unpinned (protocol.md §16.6, §17.7, §19.6), and `0x02` sends at each size's edge in the session file: **56d**.
- **A repeated start across networks** (chunk 54): likely settled by chunk 55 already. x_m is per network and h_S names the network, so every key and nonce a start derives differs between networks. A test shows it, and the item goes: **56d**.
- **The freeze** (call 19; protocol.md §20 and §21.2): **56i**.
- **The model's eight lemmas with no result** (the model README, *The whole run with two keys*: four out of time, four out of memory): **56h**.
- **The written arguments still open:**
  - IND-CCA2 and unlinkability with the per-envelope base (security.md);
  - joint-security.md's Part A, the game with many wallets and its oracle model;
  - the withdrawal, use 12, whose argument "hasn't been attacked yet" (joint-security.md, Status).

  All three: **56h**.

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
- **The list's copy:** 256 KiB, so on mainnet most listed Seedelfs would read as taking no messages: **56e**.
- **Chunk 54's worker items** (*Before Messages opens on mainnet*), each checked again after 56c, since the context changes their shape:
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
- **`messages.warn.testWallet` retired** with the opening (chunk 55's call 7: "kept word for word until mainnet opens"). Chunk 54's call 22, its words, ends with it: **56i**.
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

### 56b ⬜ The isolation, argued

The docs first, reviewed, then 56c builds it. Branch `web-wallet/messaging-mainnet-isolation-argument`.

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
- **Moved to 56c,** since they describe what's built:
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

### 56c ⬜ The isolation, built

Branch `web-wallet/messaging-mainnet-isolation`.

- **The bindings:** x_m's bytes out on the spending side, `MessagingKey` in on Messages' side, with native and Node tests and the README's table.
- **Messages' context:** its page or worker, its own `loadWasm`, and `MessagingService` with relay.ts, its dependencies served over the channel.
- **The worker's side:** the channel's handler, a certificate by name, storage by family, the ticks, and the screens' Messages requests forwarded.
- **The manifest:** `offscreen`, if 56b found it the way, held by manifest.test.ts, and its line in store/README.md's permissions table.
- **Tests,** each failing without its rule:
  - **The wipe tests, for both instances:**
    - `free_wipes_key` on each;
    - `scrubStack` after x_m's import;
    - `renewWasm` at a lock on the spending side (lock-renews-wasm);
    - the context closed at a lock, holding nothing after it.
  - **Rule 8, by instance:** no run of x's bytes, or of its Montgomery form, in Messages' instance's memory at any point of a test run (free_wipes_key's search, pointed there). The spending instance runs no `messaging*` export but `messagingCertificate`.
  - **The channel's refusals:** a certificate for a name the wallet doesn't hold, a register in the request, and a record name outside Messages' families. A mutation pass over them.
  - **joint-security.md §10's missing test:** a payment to a register of x_m that the funds scan doesn't find.
  - **Messages' existing tests** run against `MessagingService` as they do now, its dependencies faked. New ones cover the channel.
  - **e2e through the real context.** `byWorker` (e2e/support.ts) lets Messages' context reach the relay, and nothing else reach any service.
  - **Stress:** the new e2e tests repeated under a 2-CPU taskset, dev and store builds.
- **[measure]:** the context's start at an unlock, a second instance of the module (3.8 MB raw at 54d); and the scan's figure there, against protocol.md §8.

**The build order** (2026-11-29, from reading the seams; the design is joint-security.md §4.4 and architecture.md's *Messages' own context*, as 56b's review left them):
1. **The bindings** (wasm/src): `messagingKeyBytes(key)`, a function of a `MessagingKey`, and `MessagingKey.fromBytes(bytes, network)`, with native and Node tests (`.call` on a `SeedelfKey` included) and the README's table. A module rebuild.
2. **The spending side's gates:** the switches (already the worker's preferences), a record of the Seedelfs turned on (W8), and each network's owed withdrawals. They're written by the screens' presses before anything is forwarded, and read to decide what crosses and what's certified.
3. **The channel's server, in the service worker:**
   - each request's shape checked;
   - the life's token checked in the queue turn the request runs in;
   - a certificate by name, from the kept view and the turn-ons;
   - storage limited to Messages' families, sealed and opened as bytes never parsed, under Messages' budget and the reserve;
   - the minted-by reads (by name, never who paid) and its two narrow writes;
   - the chain reads, the alarm, the ticks, and a note to the screens.
4. **The worker's side:** a `MessagingService` built in the dedicated worker. Its dependencies are channel clients with today's shapes:
   - a `wallet` adapter (`state`, `unlockedAt`, `withKeys` with x_m alone and the life's pin, `opened` constant for the life, `trapped`);
   - a `PrivateStore`-shaped store;
   - `local`, `session`, `preferences` (no `set` of a switch), `ownSeedelfs`, `seedelfRegister`, `revealedRegisters`, `bytesInUse`, `bytesOf`, `ticks`, `changed`, `alarm`;
   - no `keepAlive`;
   - a new `certify(network, name)` in place of `made`. Its three calls leave the `withKeys` tasks they sit in, since a task never awaits.

   So messaging.ts changes at those calls and at the minted-by ones, and its tests keep their fakes.
5. **The document and the life:**
   - offscreen.html and its relay, and one dedicated worker per network;
   - a proxy in the service worker with `MessagingService`'s public methods (what handlers.ts, sw.ts and withdraw.ts call), forwarding each, with the gates recorded first by `switch` and `answerAt`;
   - made, found, closed, and the bounded lock;
   - a trap ending one worker.
6. **The manifest:** `offscreen`, held by manifest.test.ts, and its line in store/README.md's permissions table. Vite's inputs gain the document and the worker.
7. **Tests:** joint-security.md §10's list for §4.4, then e2e through the real document (`byWorker`), and the stress runs. Lifetime checks run in Chromium with no debugger attached.
8. **The docs moved here from 56b:** keys-and-accounts.md (*Messages' key*, *Lock and wipe*), both CLAUDE.md lines, and privacy.md's "Any web page can time the wallet", reworded once it's measured.

**Step 1 done (2026-11-29):**
- `MessagingKey.fromBytes` and `messagingKeyBytes` are in wasm/src/lib.rs, with the parse in `api::messaging_scalar_from_bytes`.
  - `fromBytes` takes a `&mut [u8]`, which wasm-bindgen writes back, so the caller's array is left zeroed.
  - The export copies from a zeroized stack copy into a new JavaScript array, and its glue checks the class (`_assertClass`).
- **Native tests:** the round trip on every vector (messaging_test.rs), and the refusals at the group's order and around it.
- **Node tests** (messaging-key.test.mjs):
  - the round trip, the bytes zeroed, each refusal zeroing its input;
  - the class check, by argument and by `.call`;
  - no zero-argument `SeedelfKey` method returning its key;
  - the pinned lists of statics and keyed exports, grown by the two.
- The README's two rows. The bindings' JavaScript suite is 98 of 98.

**Steps 2 to 5, the code's design** [choice, each]:
- **The gates' records, the spending side's alone,** named outside Messages' families, so the channel can't reach them:
  - the switches stay the preferences';
  - the turn-ons are a sealed private record a network, `gateTurnedOn.<network>`, holding (name, register) pairs, as `answerAt` keys them;
  - each network's owed withdrawals are an unsealed local mark, `seedelf.gate.owed.<network>`, so a lock never loses one, as Messages' own mark works now.
- **A migration, once:** at the first unlock after the update, before any document starts, the spending side adopts the gates from Messages' own records as 1.10.x left them: the inbox's turned-on pairs, and its withdrawal mark. A local marker says it's done. Those records predate the split, so they're the wallet's own, and nothing a worker writes after the marker is ever read. Preprod testers then keep their Seedelfs' turn-ons through the update.
- **The proxy's presses:**
  - `switch` writes the switch, after the owed mark for a turn-off, or after clearing the network's turn-ons for a turn-on from off (every Seedelf starts off);
  - `answerAt` writes the pair's turn-on, or its turn-off with the owed mark;
  - `seedelfRemoved` writes the owed mark and clears the pair.

  Each then forwards. The worker's `MessagingService` keeps its code: its `preferences.set` of a switch is accepted only where it says what the spending side already wrote.
- **x_m crosses** at a worker's start for its network, only if its switch is on or withdrawals are owed. The owed mark clears when that network's worker says its queue is empty.
- **A certificate** comes from `certify(network, name)`: the pair the spending side's kept view shows for the name, certified only where `gateTurnedOn` holds that pair. Otherwise it's refused as `not_held`, `not_on` or `no_view`.
- **The channel's requests,** each checked by shape, each run inside `Wallet.withStoreKey` or `withKeys` with an admit that compares the request's token with the session's:
  - storage by name in Messages' families, with raw `PrivateStore` reads and writes, so the spending side seals bytes it never parses, under Messages' budget and the reserve;
  - local keys of Messages' own marks and conversation prefix, and session keys under `seedelf.messaging.`, each with a size bound;
  - `mintedAt` by name, and `mintedBy`'s names without who paid, with its two narrow writes;
  - the chain reads, the alarm, the ticks, `changed`, `bytesInUse`, and `bytesOf` for Messages' keys alone;
  - `owedDone`, and `trapped`.
- **In the worker:** its `admit` checks run locally before each request is sent. The round-5 gate kept Messages' calls off the spending side's ticks inside one thread, and that thread is no longer Messages'. The token, checked in the queue turn, covers locks.

### 56d ⬜ The protocol's last changes before the freeze

Branch `web-wallet/messaging-mainnet-protocol`.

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

### 56e ⬜ The worker for mainnet

Branch `web-wallet/messaging-mainnet-worker`, after 56c.

- **A switch off with no kept view yet** (the 55h live run): after an unlock with the page left on Messages, "Still making sure your Seedelfs are off the list." stays until Home's reading of the contract lands, which may be long. Safe and true, but slow: let the pass ask for the kept view's reading itself, the same read whichever Seedelfs are the wallet's [choice].
- **The list's copy holds the whole list** [choice]. Every entry is public, and reads stay whole and by cursor, never by name, so a writer reaches every listed Seedelf.
  - Messages' workers keep it in IndexedDB [choice; assumed: its quota isn't `chrome.storage.local`'s 10 MB], which the spending side never reads but to delete it at Remove wallet (56b's same-origin rule). It's sealed as the copy is now: with the store key on the spending side alone, how is 56e's to settle. It's counted apart from Messages' 5 MB history budget (`MESSAGES_BUDGET_BYTES`). Remove wallet deletes it (the storage-privacy tests).
  - What's the wallet's own, its pairs and marks, stays in its small sealed record.
  - If it needs `unlimitedStorage`, it goes to the owner first.
  - [measure]: the list's size at preprod's real use, and the size that leaves the copy too slow to read at a press.
- **Chunk 54's worker items** (the gate's list, above), each fixed with a test that fails without it, or shown moot after 56c.
- **Chunk 55's leftovers:** each checked again after 55h's W8. Fixed where a mainnet user would meet it, else a backlog line.
- **Done means:** the whole suite, the e2e tests under a 2-CPU taskset, and a review of the step's diff.

### 56f ⬜ The relay and the data layer on mainnet

Branch `web-wallet/messaging-mainnet-relay`, seedelf-data's own PR, deployed through the workflow before the wallet's upload.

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

Branch `web-wallet/messaging-mainnet-review` for the fixes; the review's own record is kept beside the repository, in `Seedelf-Wallet-reviews/`.

- **The review kit refreshed** for two keys and two instances. Its COMMON.md still describes one key, and only certificate-funds.md knows two. It gains the isolation lens from 56b.
- **Fresh-context lenses,** each on Opus or lower with its model passed. Each gets the code and the spec, never this plan or another lens's findings. A finding counts only with a reproduction. The lenses:
  - **keys:** x, x_m and the channel;
  - **the isolation:** can Messages' context reach x;
  - **the certificate and funds;**
  - **the worker;**
  - **the relay,** with mainnet's index and sweep;
  - **privacy claims;**
  - **wallet regressions;**
  - **seams.**
- **A clean room from the spec alone.** It reproduces, byte for byte, the crate's five vector files and seedelf-crypto's `seedelf_messaging_key_v1.json`, from protocol.md, construction.md and the files.
- **Mutation passes** over 56c's channel, 56d's derivations, and 56e's and 56f's new rules.
- **The written arguments,** each drafted by one agent and attacked by another:
  - IND-CCA2 and unlinkability with the per-envelope base;
  - joint-security.md's Part A, the many-wallet game and its oracle model;
  - the withdrawal;
  - 56b's isolation claims.
- **Timing, dudect's way, in the built module** (the kit's timing.md; 55h measured the certificate):
  - x_m's uses: the scan, the open, a start, a receive, the reveal and the withdrawal;
  - in Node, in Chrome's worker, and in Messages' context.
- **A dependency audit in CI** [choice]: `cargo-deny`'s advisories for the workspace and for seedelf-data. It's a short job, run where Rust changed, so a docs PR never waits on it.
- **The model's eight lemmas:** one more run each, alone, with a larger cap. Its GB, cores and hours are stated before it starts. Those still with no result stay argued, as the model README says now.
- **The owner's own Fable passes,** from the kit, whenever the owner chooses: theirs alone.
- **A review of the merged fixes,** across areas, since fix rounds break where areas meet.
- **The live runs:**
  - the release build's run between two preprod wallets (development.md's checklist), after the relay's deploy;
  - the free mainnet checks from a development build: reading mainnet's pool and list, a made-up certificate refused by its chain check, and 56f's drill;
  - and call 1.
- **What stays a limit:** no person has reviewed any of it. The docs say "unaudited" where they do now, and SECURITY.md's scope stays as it is [choice]: its rule is a loss of funds, and its Messages line stays true.

### 56i ⬜ The opening

Branch `web-wallet/messaging-mainnet-open`, the last PR before the opening release (a 1.x.0).

- **`MESSAGING_NETWORKS` gains mainnet** (networks.ts). Mainnet's x_m is derived on the spending side and handed to Messages' context while mainnet's switch is on (56b). The closed page's path stays for a network not in the list [choice], with its tests.
- **The tests that hold mainnet closed change:** messaging-open.test.ts, messages-open-screen.test.ts, the worker's own, and the e2e tests on the fakes for both networks.
- **The warning goes** on both networks: `messages.warn.testWallet`, its callout, and its rows in docs/i18n's critical-keys.json, the provenance files and the verified-critical files. Chunk 54's call 22 ends with it. The switch then stands alone with its privacy line, as 54f′'s item 5 asked [choice].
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
- **Attachments and media:** a chunk of their own (54f′'s item 7).
- **Delivery receipts.**
- **A plain proof of a handle,** until users ask for one.
- **The rate limit that costs a troll Seedelfs:** a zero-knowledge proof of a listed register with a tag per period (chunk 55, *Not in this chunk*).
- **Block:** a writer is unlinkable across conversations by design, so a block could hold only a verified Seedelf. Only if users ask.
- **Post-quantum.**
- **Messages in the CLI:** its x is random, with no phrase, so it has no x_m.
- **x wrapped under a non-extractable WebCrypto key between uses,** and **native AddressSanitizer fuzzing of the stranger-facing parsers:** offered with the isolation (2026-11-28), not chosen yet.
- **Hiding request timing** from the relay and the data layer: an assumption (the owner, 2026-11-24).
- **Tor:** parked (backlog).

## What doesn't change

- **The formats, the relay's v1 routes and what they answer,** but for 56d's draws, which no reader can tell from drawn ones.
- **The screens' shapes and flows,** the switch off by default, and listing at a Seedelf's own switch.
- **Spending, Lovejoin and the one-time keys:** x, on the spending side, as now.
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

3. ❓ **Certificates that expire and renew, like a stake pool's KES keys** (the owner, 2026-11-29: "I was thinking about the cert having to be auto renewed kind of like kes keys for nodes. They only last so long before the user has to renew it. But I also do not know how many people will actually be removing their seedelf either. From the few users I know that tested it they basically keep one forever."). Today a turned-off Seedelf leaves the list only by a withdrawal, and the relay must remember every withdrawn certificate for as long as its Seedelf stays put, or anyone who kept its bytes could list it again; most of the bugs 55h's review found were in that remembering.
   - **(a) As now:** a certificate lasts while its Seedelf stays put; withdrawals, retired digests and the per-name bound stay.
   - **(b) A certificate names a period** (a week or a month [choice]) and the relay drops it when the period ends. While Messages is on, the wallet posts a fresh one before the old one runs out, which tells the relay nothing it doesn't see already (the wallet reads every minute). Turning a Seedelf off just stops the renewing: it leaves within a period, or at once with a withdrawal, which becomes a shortcut rather than the only way. An old certificate can't come back, since it has expired, and dead entries leave the list by themselves, so most of the withdrawn-digest bookkeeping goes. The costs: a format change (it must land in **56d**, before the freeze, with joint-security.md first, as it changes what x signs); a Seedelf whose owner doesn't unlock within a period stops taking messages until they do, as the relay's 36 hours already work for messages; one post per Seedelf per period; and each renewal is another certificate made with the Seedelf key x, so x makes a proof every period where today it makes one per turn-on (each is as safe as today's: its nonce derived, its output checked before it leaves, 55h).
   - **Recommended: (b),** decided at 56d's start. Since people keep one Seedelf for good, renewing is the everyday case and moving one the rare one, which is the case expiry handles best; the independent opinion of 2026-11-29 (gate55h's `opinion-report.md`) proposed the same simplification.

## Unknowns

- **Chrome's rules for an offscreen document:** checked in 56b (its reason, its lifetime, its APIs, its worker, the permission's warning), in architecture.md's *Messages' own context*. Still [measure]: its lifetime over hours of a real unlock, which the probe's minutes don't show.
- **The cost of a second instance** at each unlock where a switch is on: start time and memory [measure].
- **x_m's copies in JavaScript** while it crosses, which a wipe reaches only in part [assumed]: best effort, as JavaScript's strings are now.
- **The list on mainnet** [measure]:
  - how big it gets;
  - how long a whole read takes at a press;
  - what IndexedDB's quota gives an extension [assumed].
- **The relay at mainnet's caps** on the droplet: memory, a withdrawal's rewrite, certificate posts [measure].
- **How often mainnet's view passes a Seedelf by,** db-sync against Kupo, which 56f's two views answer [measure].
- **What 1.10.0's users report, and how many there are** [assumed: few at first].
- **The eight lemmas with larger caps** [measure].
- **Timing in Chrome's worker and in Messages' context** [measure].
- **IPv6 on the VPS, and `DATA_MESSAGING_GB_MONTH` as set now** [assumed: set at 54c's deploy; `/health` says].
- **The memory cap the VPS runs under:** the repository's unit file says `MemoryMax=3G`, and a deploy doesn't install it, so the droplet's own may differ [assumed].
