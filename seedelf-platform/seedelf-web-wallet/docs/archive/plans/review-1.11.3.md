# 1.11.3's release review, its fixes and the gate (2026-12-09)

**Status: ✅ the review, its fixes, the last look and its fixes are done.** It's on branch `web-wallet/release-1.11.3`, and it's the gate for the wallet's 1.11.3, a patch by the owner's choice. The reviewers' reports hold local paths, so they stayed out of git; every finding is below, and what's left open is a line in [backlog.md](../../backlog.md).

**Nothing serious found.** Nothing in the five PRs reaches a key, and no ordinary use loses money. The one finding about money needs the one-time account's listing to be behind the chain at the moment a funding's last part confirms; the rest are a dead end and wrong or missing words in New message's search, and docs.

## The review

**What it covered:** everything merged since `web-wallet/1.11.2` (`b31710dc`), as one tree at `main`'s `ddbf0d10`. Five PRs, two of them code:
- **#458, a private Bootstrap funded in parts:** core's `bootstrap_most_from`, WebAssembly's `inputs`, the worker's second look at the cap once the parts are built (`mixFunding`, `privateBootstrapMost`), two strings and the docs. It overturns 1.6.0's call 2, which held a Bootstrap's funding to one transaction.
- **#461, New message's search** (the owner, 2026-12-09): the worker's `messaging-listed`, the search on the screen (`ui/seedelf-search.ts`, `SeedelfSearch.tsx`, `SeedelfNameInput`), eight strings and the docs.
- **Docs only,** read in one light pass: #457 (1.11.2's record), #459 (chunk 59's plan) and #460 (the Messages thread's images and draft posts, in `media/`).

Nothing under `seedelf-data/` changed, no contract, no workflow, and nothing in `seedelf-messaging` or `seedelf-crypto`.

**What it looked for,** in the owner's order: can money be lost or stolen; can a key be exposed or used for something new; can Messages and spending be made to interact so that either is lost; and what would make these screens better for a new user. Then words the code doesn't keep, and harm to a user who updates from 1.11.2 and changes nothing. Each finding was rated by what an ordinary user meets with no attacker, with the worst case said apart.

**How:** three reviewers in one round, each a fresh context with one lens, read-only, with no builds or tests run by them. Each finding came with a test meant to fail on `ddbf0d10`, and the lead ran them on two cores before fixing: 11 failed as reported (messages#1 to #6 and money#1), and 5 written as pins passed, one after its borrow error was fixed. The words lens's tests for the two findings it shared were folded in as cases; its test for words#5, which isn't fixed, wasn't run.
- **money:** #458 from core to the screen: whether the cap's model is the deposit the wallet builds, what a part costs, the refusal, and the session's life after Send for each way a funding in parts can go wrong.
- **messages:** #461's worker and screen: what leaves the page, what the worker gives out and to whom, every state of the field, whom the user ends up writing to, Send's field, the keyboard and a screen reader.
- **words:** the ten strings in three languages (read back to English), every sentence the PRs wrote in the docs against the code, whether the policy owed an entry, and the three docs PRs.

**21 reports, 19 findings once the same one from two lenses is counted once: none high, 1 medium, 8 low and 10 nits.**

## The findings

**Medium**
- **A name pasted not quite whole was told "A whole name pasted is still looked up", and nothing was looked up** (messages#1, words#1; new in #461). In New message, anything short of a whole name became a search. A name copied with a full stop or quotes, a character over or under, 64 characters that don't start `5eed0e1f`, or the short form the screens show (`5eed0e1f…66d2… #0`) found no row, and the line under it promised a lookup that never came, with Send off and no reason given. 1.11.2 said the name's rule for each of these.

**Low**
- **A mix's chain was built on whatever of its funding the account's listing showed** (money#1; older, and #458 opens it to a Bootstrap). The runner took a funding in parts as landed once `tx_status` confirmed every part, then built the chain on the account's listing, which another backend answers. A listing a block behind showed only some parts: the deposit put in fewer boxes than the review said, or none ("its ADA doesn't pay for a box and its mixes anymore", which was false), and the part listed late came back alone, a second fee, or, where it paid only an output's least, stayed at the one-time account. A stopped swap's return already waited for the listing (`partsUnlisted`); a mix's first step didn't.
- **The row's line that its tag reads like another's was cut to one line** (messages#2): at the side panel's width it ended "…or one like i…". Its own rule set `white-space: normal`, and `.token-row__sub`'s `nowrap`, later in the stylesheet at the same specificity, won.
- **A screen reader never heard that line** (messages#3): the row's `aria-label` replaces its content as its name.
- **An open New message kept searching the copy it was handed** (messages#4): a read of the list that changed the worker's copy told no page, so a pane opened in an unlock's first seconds searched the copy stored at the unlock before, for as long as it stayed open.
- **The row's flag weighed fewer names than a thread's header does** (messages#5, words#2): the listed tags and the contacts, never the user's other conversations. So a row read clean in the search and was flagged in the thread it started, after the first message had gone.
- **"None found in the list as last read" was said before the list was read** (messages#6): the page held an empty list until the worker's first answer, and where it refused.
- **A new user's first try, their own tag, found nothing** (words#3): the worker leaves the wallet's own Seedelfs out, so the same line read as "your Seedelf isn't listed".
- **flows.md still said a Bootstrap's funding stays one transaction** (words#4), quoting a string #458 reworded.

**Nits:** a short Bootstrap was told "None of this mix goes into Lovejoin" (money#3: a Bootstrap couldn't be short before #458); "Never circular: fewer boxes take no more UTxOs" isn't guaranteed, since funding's pick by history can make a smaller funding take more parts (money#2: each review is still refused before anything is sent); the 107 and 101 architecture.md quotes were printed by the test, never asserted (money#2, words#9); no test failed with `inputs` dropped between WebAssembly and core, and none ran the worker after Send for a Bootstrap in parts (money#4); `sess.bootstrapParts` reads "1 to 0 boxes" where the parts leave room for none, only at parameters far dearer than today's (words#5); the Spanish `messages.searchNone` read as a lookup under way (words#11); chunk 56's plan still said the opening was ahead and that its vectors are re-recorded before the freeze (words#6); 1.11.2's record said the policy gained one entry where it gained two (words#7); the extension's README, the backlog and architecture.md didn't say what #461 added (words#9); the thread's first image says "A key of its own, never the key to your funds", stronger than privacy.md, which says a Seedelf's certificate still uses the Seedelf key (words#8: the owner's posts, left as they are); and chunk 59's plan suggests a worktree where the owner's rule is the main folder (words#10, left to the owner).

**What held:**
- **Keys:** neither PR touches x or x_m, or anything derived from either. `listed` unseals the list's record as `withdrawalsAtStake` already does, and the cap's model uses a made-up register.
- **#458's cap is the deposit the wallet builds:** one output a part at the account, the same address, one signer, and the sweep's one input, in the model and in the chain. The account receives exactly the boxes' ADA and both reserves, the review's total is what leaves the private balance, and the refusal comes before anything is kept or sent. After Send, every way a funding in parts goes wrong ends in a pause and a return that needs no collateral, as a new mix's did in 1.11.2. A new mix, Mix my boxes again, a Bootstrap from the public account and the form's bound are unchanged.
- **#461 sends nothing:** nothing typed reaches the worker or a server before a whole name is in the field; `messaging-listed` makes no request, takes no turn at the gate, answers only the wallet's own pages, and gives public names alone. Send's field is byte for byte 1.11.2's.
- **The policy owed no entry:** neither PR asks for, sends or keeps anything new. The ten strings' Spanish and Japanese say what the English says; `messages.warn.searchShared`, the one critical string, was read back blind in #461.
- **The docs PRs:** 1.11.2's row and record agree with the tag and with each other; chunk 59's 22 line counts match the tree; the thread's seven posts fit 280 characters, its claims are the docs', it has no "first" and no audit claim, and `seedelf-mark.js` draws what `SeedelfMark.tsx` draws.

## The fixes

**A mix waits for its whole funding to be listed.** In `background/sessions.ts`, a mix's step, stopped or not, waits while a part on chain isn't in the account's listing (`partsUnlisted`), as a stopped swap's return did: for up to 15 minutes after a part was sent (`LOST_AFTER_MS`), since a part a fork dropped never shows. `tests/bootstrap-parts-after-send.test.ts`, new, runs the worker past Send for a Bootstrap in parts: the deposit spends every part's UTxO; short of a part it pauses, and Stop sweeps back what came with no collateral; nothing is built or returned on part of the funding; and once the rest is listed, every part goes in.

**New message's search:**
- **The name's rule for a name pasted short of whole.** What finds no row and reads as a name (it holds `5eed0e1f`, or is 64 characters or more, spaces and characters a page doesn't draw aside: `readsAsName`) gets the rule Send's field says, with the field marked invalid, never the search's line. A name a character short that is on the list still finds its row, and the search's hex path drops zero-width and soft-hyphen characters.
- **Nothing is said of a list that wasn't read:** the page holds no list until the worker answers (`useListed`).
- **The flag weighs the user's conversations too** (`searchSeedelfs`' and `nameLooksShared`'s `others`, the screen's `titles`), as `tagShared` does for a thread; the user's own conversation with that very Seedelf is no other.
- **The line stays once the rows go:** a whole name found, picked or pasted, whose tag reads like another's says so under it.
- **The line is whole and heard:** the `wrap` class every other warning row has, the duplicate style rule gone, and the line in the row's label, which a screen reader says in place of what the row holds.
- **A read of the list that changes the copy tells open pages** (`listNow`'s `notify`, held to the gate as any notice), and the pane asks for the names again.
- **Words:** "No one else's Seedelf found in the list as last read. A whole name pasted is still looked up.", in three languages, the Spanish no longer a lookup under way.

**The rest:** a short funding's line says "None of it goes into Lovejoin." in three languages; core's test asserts the 107 and 101, and a WebAssembly test holds the binding's `inputs` to the chain the wallet builds from 25 parts, at the cap and one box past it; and the docs say what the code does (flows.md, architecture.md, the extension's README, the backlog, chunk 56's plan, and a correction on 1.11.2's record). development.md's preprod checklist gains a private Bootstrap from more UTxOs than one transaction spends, and New message's search.

## The last look

One more reviewer, fresh, on the uncommitted fix round alone. **Nothing serious found: 3 nits.** For once the round didn't break where it met what was there.

- **F1, fixed:** flows.md said nothing goes into Lovejoin until every part shows, where the wait is 15 minutes a part. It says the bound now, as architecture.md did.
- **F2, fixed:** no test held that bound, so a later change that dropped it would hold a mix for good on a part the listing never shows, Stop included. A test now runs the clock past it and sees the step taken.
- **F3, fixed:** the name field's long comment had come to sit over the new interface.

**What the lead's own run found in the round:** the batch's one failure. The row's line had been given an id made from the row's name, so the row could point at it, and the critical-set guard (`tests/i18n-critical-helpers.test.ts`) follows whatever a warning's element reads: through the name it reached the conversations' names the round had just handed the search, and "Seedelf" and "Unknown sender" with them. Nothing was wrong on screen. The line holds only its own words again, and the row's label carries them instead.

**What held, by the last look's trace:** the wait never holds a session that has no parts (one transaction's funding, Mix my boxes again), never waits for a carry's output (a part's `outs` are its outputs at the account's key alone), and changes neither a short funding's pause nor what's built once it lets go. The rule and the rows never show together, and Send's field is as it was in every state. The flag under a found name never shows for the wallet's own Seedelf, a contact's, or the user's own conversation with that Seedelf. The notice from a list read asks no server through any listener, can't loop, and moves no relay request.

## Left open

In [backlog.md](../../backlog.md):
- ❓ **Read the list again when New message opens** (#461's own call): a Seedelf listed since the unlock isn't found until the next one. Reading on open finds it sooner, and tells the relay each time New message is opened.
- ❓ **Saying, where a Seedelf is turned on, that anyone can find it by its tag:** privacy.md says so; the Seedelfs page's line (a critical string), the policy's row for the list's copy and the listing don't.
- ❓ **The thread's first image** ("A key of its own, never the key to your funds", words#8): the owner's posts, and nothing in `media/` was changed.
- ⬜ **New message's search, smaller points:** what narrows rows that share a tag, where focus goes after a pick, an untagged row beside one tagged "Seedelf", Enter in the field, rows moving when a read lands, and a short form typed as shown.
- ⬜ **"Room for 1 to 0 boxes"** (words#5), and **a mix's part that pays only an output's least, landed alone** (money#1's rest), which stays at the one-time account: both far from ordinary use.

Left as they are, with no line: chunk 59's plan suggests a worktree where the owner's rule is the main folder (words#10); and chunk 56's plan still waits for its move to the archive, with its status and its 56d now said as they are.

## The release prep

Part 1 rides on this branch: the version, 1.11.3, and the lists.
- **Tokens:** unchanged (2 preprod, 32 mainnet). **The data layer's token decimals:** the same bytes (1,179), so with nothing under `seedelf-data/` changed either, **this release needs no deploy**.
- **DReps:** mainnet names 446 of 1,046 registered (1 new, 16 kept as committed, 1 no longer registered, 19 left out for `doNotList`); preprod 64 of 302 (4 left out), its date alone.
- **The Lovejoin pools' head start:** preprod's height moved and no pool is new (2 mainnet, 6 preprod), so no Cardanoscan names.
- **The store images:** none made again. None shows New message or a Bootstrap's review.
- **The translations:** two values changed in three languages, neither critical: `messages.searchNone` and `lovejoin.detail.short`. The last look read the Spanish and Japanese back to English: all three say the same. The round shows `messages.warn.searchShared`, the one critical string, in two more places with its value unchanged. #458's and #461's own strings were read back by the words lens.
- **The privacy policy:** no entry. Neither PR, nor the round, asks for, sends or keeps anything new: a mix's wait reads the listing the step already read, and the notice from a list read goes to the wallet's own pages.

## The checks

- **Typecheck:** clean.
- **Vitest, on two cores:** the 237 files the round could touch (Messages, the search, sessions, fundings in parts, Lovejoin, translations, wording, settings, handlers, Home), 2,738 tests passed, 2 failing as expected by design, and 1 failed: the guard above, fixed. After the last look's fixes and the lists, three more runs, all passing: the files that read the docs, the lists and the version (49), every translation and wording guard with every file the round touched (29), and the files that draw the name field (13).
- **Rust, on two cores:** the two changed tests and their neighbours passed (`lovejoin_pools_test`'s Bootstrap in parts, `lovejoin_test`'s three Bootstrap tests); `cargo fmt --check` and clippy on `seedelf-wasm`'s targets, clean.
- **By eye, at 360 px, in three languages:** the real name field rendered in a scratch harness with the worker stubbed: rows with the line whole on two lines, the name's rule for a name pasted with a full stop, the line under a found name, the new "none found" line, and nothing before the list is answered.
- **Not run locally:** the whole Vitest suite on both builds, the e2e on the dev and store builds, and the Rust workspace's whole suite. They're CI's on this branch's PR.
- **Not run live:** a preprod Bootstrap funded in parts, which #458 didn't run either. It needs a pool with nothing to mix yet and a private balance spread over more UTxOs than one transaction spends. What stands in for it: the new tests run the worker from Send to the deposit and its way back on transactions the real WebAssembly builds, with Koios and giveme.my faked, and a deposit that spends several funding UTxOs is what every mix funded in parts has sent since fundings went in parts. A lagging listing can't be had on demand: the worker's tests hold it.
