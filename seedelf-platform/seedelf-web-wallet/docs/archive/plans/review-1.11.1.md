# 1.11.1's release review, its fixes and the gate (2026-12-05)

**Status: ✅ the review, its fixes, the last look and its fixes are done.** It's on branch `web-wallet/release-1.11.1`, and it's the gate for the wallet's 1.11.1, a patch. Messages stay on preprod only. The reviewers' reports hold local paths, so they stayed out of git; every finding is below, and what's left open is a line in [backlog.md](../../backlog.md).

## The review

**What it covered:** everything merged since `web-wallet/1.11.0` (`f1f4e451`), as one tree at `main`'s `05e75dd3`. Nine PRs, four of them code:
- **#443:** a test seam. `PrivateIndex`'s rate limit has no default, so a test's `limits: {}` is unthrottled; the worker still passes `DATA_LIMIT`.
- **#447 and #448, Messages' screens:** a Seedelf's tag over its last sixteen, *Your Seedelfs* on a page of its own, a fixed set of system emoji, the test-wallet line off the page (the owner, 2026-12-03); then a picture per Seedelf drawn from its name, the list's warnings in one box, and a shorter header.
- **#449, Messages' one switch** (the owner, 2026-12-04): no *Use Messages* switch. A Seedelf's own switch turns Messages on, the first one on, and off, the last one off, and a switch left on with no Seedelf on goes off by itself.
- **#450, one wallet on two networks:** a Tamarin model, a crate test and docs. Nothing shipped.
- **Docs only:** #442 (1.11.0's record) and #444 to #446 (the post-quantum notes), read in one light pass.

No Rust that ships changed, no contract, and nothing under `seedelf-data/`.

**What it looked for,** in the owner's order of harm: a key or money touched (these PRs should reach neither); a privacy promise broken without a word (a Seedelf listed while a screen says it's off, the relay asked while the screens say Messages are off, a label that says more than was verified); Messages that stop with nothing said, or a dead end; harm to a user who updates from 1.11.0 and changes nothing; and words the code doesn't keep.

**How:** four reviewers in one round, each a fresh context with one lens, read-only, with no builds or tests run by them. Each finding came with a test meant to fail on `05e75dd3`, and the lead saw every one fail before fixing: 10 failed as reported, and 3 written as pins passed.
- **worker:** the one switch in `background/messaging.ts`: its states, what turns Messages off with no press, the presses' queue, the update from 1.11.0, what's asked of the relay and when.
- **screens:** every state of the Messages page and which button still works in it, a request's box, who the other side is said to be, the emoji box, the numbered reads, the strings.
- **claims:** every sentence the PRs wrote in the docs and the privacy policy, against the code; and what the code does that nothing says.
- **regress:** what changed outside the change's subject: the shared stylesheet, the shared pieces, and every hunk in a test that existed at 1.11.0, for a guard loosened to let the change through.

**20 reports, 18 findings once the same one from several lenses is counted once: 1 high, 2 medium, 6 low and 9 nits.** Three lenses found the high one independently.

## The findings

**High**
- **A reading that misses the last Seedelf on left it listed, with Messages off and nothing said** (claims#1, worker#1, regress#1; new in #449). A run turned Messages off as soon as one reading of the contract no longer showed the last Seedelf that was on (`offWhenIdle`). A reading can miss a Seedelf that never left: Koios can lag after a mint, which chunk 56 already knew (56e lifts the pair when a reading holds it again). The switch-off's pass withdrew only the pairs the view or `handlesNow` still named, so that Seedelf's certificate stayed on the relay's list. The page showed Messages off, the Seedelf off and no *Listed* line, and nothing turned Messages on again. Writers could keep writing to it, and nothing read what they sent. 1.11.0 healed at the next reading.

**Medium**
- **An unlock that lands on Messages never learned the wallet's Seedelfs** (screens#1; new in #449). App keeps its page through an auto-lock, a lock wipes the kept contract view, and among the screens it's Home's reading that keeps one. So the page's 3 s reads found the same overview for as long as the user stayed: off, it said "Turn on one of your Seedelfs to use Messages." with no button; on, it offered no way to turn a Seedelf, or Messages, off. The old switch had always been there.
- **The docs and the policy didn't say what the automatic turn-off withdraws, or when** (claims#2). They said "soon after an unlock" where it runs after every run, the alarm's minute included, and that removing a Seedelf "withdraws its own" where removing the last one on turns Messages off and withdraws every listing of the wallet's, other browsers' too. Start Messages again does the same sweep since #449, and its question said less.

**Low**
- **The relay's reads change when the chain stops showing the last Seedelf on** (worker#2, claims#3): the automatic turn-off reads the whole list and stops reading the pool, which breaks protocol.md §21.8's "No read of the list depends on which Seedelfs are the wallet's". The relay mostly knows the address from that Seedelf's certificate post already; a Seedelf another browser listed is what's new.
- **The line that a Seedelf turned on is listed publicly is only inside a closed fold** (screens#2, claims#4), and the list's line that leads there doesn't say it. The owner's call of 2026-12-04; left as it is, a line in the backlog.
- **A press's overview could settle the page on an older overview than the worker's** (screens#3): the numbered reads dropped a read asked while the press ran, which can be the newer of the two.
- **A notice skipped during Accept was never made up when the worker refused the Accept** (screens#4).
- **Five lines the one switch made false** (claims#5): the extension's README ("Turn on Messages"), flows.md's quote of Remove wallet's warning and its "Off, the relay is asked nothing", keys-and-accounts.md, architecture.md's table.
- **Three e2e presses waited the default 5 s** where the same press elsewhere has 60 s (regress#2): the first turn-on and the last turn-off do more in one press now.

**Nits:** `takingAny` took a failed read of the area for "no Seedelf on" (worker, regress#3); `messaging-switch` still accepts `on: true`, which no screen asks (worker; a backlog line); the wiring test's stray-request check passed any `credential_utxos` request (regress#4); two stylesheet rules left for the removed switch (regress#5); flows.md's "beside its tag" (screens#5); and four in #450's docs and the policy (claims#6): joint-security.md's line on the first-message lemma left out the Seedelf key, two test counts were one short, a sentence said more than `two_networks.rs` checks, and the policy's date was a day before #449's merge.

**What held:** nothing in the four code PRs reaches a key or a spend. #443's shipped path still passes `DATA_LIMIT`. No press waits on itself, and a rejected press, a trap or a lock leaves the presses' queue right. The update from 1.11.0 keeps a wallet with a Seedelf on as it was, since an unlock's run with no view yet counts the choices. A picture always has words beside it, "Verified" is said only of what was verified, and no tag can be styled as an id (`IdText` marks only text with U+2026, which no tag can hold). Nothing new is stored on the device. The test-wallet advice is still in privacy.md and the policy. No guard's list was shortened beyond the three deleted keys, and every changed test hunk was the named design change. `MESSAGING_NETWORKS` is preprod alone, and its pin is intact. #450's model, test and docs agree, bar the nits.

## The fixes

**The hole.** In `background/messaging.ts`:
- **A drop by a reading is held, never acted on at once.** `standing` answers one of three: a Seedelf is taking messages; the wallet's own records say none is on; or one the user has on is only missing from a reading (its name in no row of the kept view). The first two are as before. For the third, a run notes when it first found it so (the inbox's `goneSince`) and leaves Messages on. Once that has stood `GONE_HOLD_MS`, 35 minutes, the run reads the contract again and turns Messages off only if that reading doesn't show the Seedelf either. Only a reading in full drops a Seedelf, and Koios's are read in full every 30 minutes, so two readings in full have missed it by then. A reading that holds it again lifts the pair, as 56e built, so one reading that lags turns nothing off and withdraws nothing.
- **Any turn-off of Messages withdraws everything this browser listed.** The switch-off's pass also takes every pair the wallet's own records name: each one the user turned on and each this browser put a Seedelf under, whatever a view says of it. Off, nothing of this browser's stays listed.
- **The user's own turn-off of the last Seedelf that shows** turns Messages off at once, as before; a Seedelf's own switch starts the hold afresh.

**The dead end.** The page asks the worker for the reading itself: after 6 s with still no Seedelfs, `messaging` with `seedelfs`, which runs `readSeedelfs`, the contract's reading as Home makes it and nothing of the relay's, one at a time and no sooner than five minutes after one that kept no view. Meanwhile *Your Seedelfs* shows with a spinner, where there was no button.

**The rest:** a press's overview is followed by one more read; a request's pane makes up a read it skipped when the worker refuses the Accept, the refusal staying said; Start Messages again's question says what it takes down, in three languages; the three e2e waits have 60 s; the wiring test allows one `credential_utxos` request to preprod's Koios and no other; the two dead style rules are gone; and the docs and the policy say what the code does (architecture.md, flows.md, privacy.md, the policy, development.md's checklist, keys-and-accounts.md, the extension's README, protocol.md §21.8, joint-security.md).

## The last look

One more reviewer, fresh, on the uncommitted fix round alone. **8 findings: 1 medium, 4 low, 3 nits.** It found again that a fix broke where it met what was there:

- **F1, medium: for the 35 minutes of the hold the page said Messages were off while they were on.** The overview had no Seedelf on (the dropped one isn't in the view), so the page drew "Turn on one of your Seedelfs to use Messages.", or "You need a Seedelf of your own", with the relay read all the while and no switch to stop it. On `05e75dd3` that state lasted a minute; the hold made it 35. **Fixed:** while Messages are held on for a Seedelf, the overview gives it as on (`heldOn`, `seedelfsOf`), as the user turned it and as the list has it, so its switch shows and turns it, and Messages, off. And a Seedelf the reading shows at another register moved: nothing is in doubt, so it's held for nothing and counts as none on.
- **F2, low: Start Messages again, with Messages already off, withdraws nothing**, and its new question said it did. **Fixed in the words:** the question leaves that sentence out where Messages are known off.
- **F3, low: a hold's note that can't be written (the area at its reserve) kept Messages on for good.** **Fixed:** with no note there's no hold, so the contract is read at once and that reading decides.
- **F4, low: the made-up read after a refused Accept could mark a request read with nobody looking.** **Fixed:** only while the pane is there and the page seen.
- **F5, low: the hold's reading ran inside the presses' queue**, so a press could wait on Koios. **Fixed:** the reading is made before the turn is taken, and the press looks again for itself.
- **F6 and F7, nits, fixed:** a comment and a doc sentence said more than the code does of that reading; `ownSeedelfs`' doc listed two readers of four.
- **F8, a nit, left:** where the reading keeps failing, *Your Seedelfs* stays a spinner with no words. Home says why. A line in the backlog.

## Left open

In [backlog.md](../../backlog.md):
- ❓ **The listing line on screen before the press** (screens#2, claims#4): the owner's fold of 2026-12-04 stands until the owner says.
- ❓ **The automatic turn-off for a dropped Seedelf, once mainnet opens** (worker#2, claims#3): there the readings and the relay are one server. For chunk 56's 56i.
- ⬜ **`messaging-switch` still turns Messages on**, and **the spinner with no words** (F8).

## The release prep

Part 1 rides on this branch: the version, 1.11.1, and the lists.
- **Tokens:** unchanged (2 preprod, 32 mainnet). **The data layer's token decimals:** the same bytes (1,179), so with nothing under `seedelf-data/` changed either, **this release needs no deploy**.
- **DReps:** mainnet names 445 of 1,046 registered (2 new, 12 kept as committed, 19 left out for `doNotList`); preprod 64 of 302 (3 left out).
- **The Lovejoin pools' head start:** both heights moved and no pool is new (2 mainnet, 6 preprod), so no Cardanoscan names.
- **The store images:** none made again. None shows the Messages page.
- **The translations:** one critical value changed, `messages.warn.clearSeedelfs`, in three languages. Spanish and Japanese were read back to English blind by a reviewer that saw neither the English nor the repository, and again by the last look: both say what the English says. #447 to #449's own strings were checked in their PRs.
- **The privacy policy:** one entry, dated 5 December 2026, for the one switch as it now stands (#449's entry, redated from the 4th, with this gate's changes written into it), and effective that day. If the merge lands on a later day, both dates move to it.

## The checks

- **Typecheck:** clean.
- **Vitest, the files the round touches and their neighbours, on two cores:** every Messages, translation, wording, settings, handlers and Home file, 109 files, 1,263 tests passed and 2 failing as expected by design, on the finished tree. The whole suite on both builds, the e2e on the dev and store builds, and the Rust suites (no Rust changed) are CI's on this branch's PR.
- **New tests, each seen failing first or written from a reviewer's failing test:** `messaging-one-switch.test.ts` (31, 21 of them new: the hold in every state, the wider withdrawal, the page's reading), `messages-no-view.test.ts` (4), `messages-accept-refused-reread.test.ts` (1), `messages-accept-refused-unseen.test.ts` (2), `messages-overview-press-race.test.ts` (1), one more in `messages-screen.test.ts`, and `messages-open-screen.test.ts`'s waiting buttons.

## The live runs

On preprod against the real relay, between the test wallet A and a wallet B made for the gate, each a Chromium profile kept between stages (the scripts are in the reviews folder). Two transactions set B up: A paid B 15 ₳ (`39ca838b…`), and B created its Seedelf (`cc8c4b40…`). Whether a certificate was on the relay's list was read from the public list itself.

- **The update from 1.11.0.** On a 1.11.0 build: A with *Use Messages* on and a Seedelf on (listed), B with *Use Messages* on and none. The same profiles opened on this build:
  - **A stayed as it was:** on, its Seedelf on and still listed, no withdrawal posted.
  - **B went off by itself** at its first run: the list said "Turn on one of your Seedelfs to use Messages." with *Your Seedelfs*, the pen couldn't be pressed, and nothing was asked of the relay in the 100 s after.
- **The one switch.** B's first Seedelf on answered in half a second, read the list, and posted its certificate (on the public list). B wrote to A's Seedelf; A's request row read "Unknown sender … Wrote to your Seedelf live1-1qhb"; A's reply accepted it, with no error drawn; B read the reply. B showed its Seedelf and A checked it: A's header read "gate-8xqv | …853df51b553d0973 #1 | Verified on the chain". B's last Seedelf off posted its withdrawal (off the public list), read the list once, and then asked nothing for 100 s; A's new message to it was refused with "That Seedelf doesn't take messages.". A's lock and unlock left it on, nothing withdrawn.
- **The unlock that lands on Messages.** A, on Messages, locked from outside the page and unlocked, Home never drawn: *Your Seedelfs* was a spinner, the worker read the contract once at 8.4 s (one `credential_utxos`), and the button could be pressed at 10.3 s, A's Seedelf still on.
- **Not run live:** a reading that lags. It can't be had on demand; the worker's tests hold it.

## For the owner

- **The update turns Messages off for a tester who had them on with no Seedelf on.** By the one switch's rule. Their conversations stay, and what they write waits; nothing arrives until they turn a Seedelf on, which lists it.
- **Two calls are yours,** both in the backlog: whether the public-listing line shows before the press, and what the automatic turn-off does on mainnet.
- **No deploy.** The package is built from the merge commit as always.

## After the gate: a bounty report against 1.11.0

Reported by email after #451 merged, before the package was built. Both issues were reproduced from the code, with tests of our own, and both are in 1.11.1 on branch `web-wallet/cross-role-keys`.

- **The account's own key where a stake key goes (in scope, low).** #358 made an input the account's under any of its keys. Withdrawals, stake and DRep certificates and DRep votes still checked one key each. Rewards under a payment key, or a DRep registered elsewhere under the stake key, read as a stranger's: the window said "a reward account that isn't yours" or "A DRep's certificate.", the total showed only the fee, and the key's witness, given for a spend of one of the account's UTxOs, released the money to whoever the site paid. Where money comes back (a withdrawal, a deregistration, a DRep's retirement), each is now the account's under any of its keys, counted in what it puts in, and signed for. An old deregistration under any of them but the stake key is refused, since its deposit isn't said. The fix's own review caught a first version that matched every certificate and vote that way: a site without governance could then have the stake key register a DRep or vote as one, and a payment key delegate staking the wallet can't undo. Registrations, delegations and votes stay as they were. A session's DRep retirement under its own keys isn't refused as a registration is: it brings the deposit back. The symptom was already in the backlog, from 1.7.2's review of its fixes (r2-worker#0), as a wording gap: the money it left out wasn't seen.
- **A script's staking money (out of scope, hardened).** The contract warning and its switch (#373) counted only contract UTxOs spent. A script's rewards withdrawn, or a script credential's or a script DRep's deposit back, released with the account's key as required signer, or by a native script's witness, showed nothing. Such transactions also read as complete, so they signed without `partialSign`. Both now count as a contract's money released. A script's old deregistration still doesn't: its deposit isn't said.
- **No new words, no policy change, no deploy.** The window's own lines and the warning already say both.

## Lessons

- **A wording gap that leaves money out of the total is a money gap.** 1.7.2 recorded "a reward account that isn't yours" for the account's own key as words that needed strings of their own. The total beside it was wrong too, and a report found it.
- **A fix that makes a state last longer needs every screen read again in that state.** The hold turned a one-minute state into 35, and the page's words for it were written for a minute. The last look caught it; the lead's own read didn't.
- **Anything a wallet does by itself on what a reading says needs a second reading.** One reading can lag, and a lag looked exactly like the Seedelf leaving.
- **Playwright reports a worker's POST as `net::ERR_ABORTED`** where the worker drops the answer's body once it has the status. The relay's public list is the evidence that a certificate or a withdrawal landed.
- **Three lenses that find the same thing with different briefs** are worth more than one lens three times: none was told what to look for, and the docs lens found the worker's bug first.

## The IDs

`claims#n`, `worker#n`, `regress#n`, `screens#n` are the four reviewers' findings at `05e75dd3`; `F1` to `F8` the last look's on the fix round.
