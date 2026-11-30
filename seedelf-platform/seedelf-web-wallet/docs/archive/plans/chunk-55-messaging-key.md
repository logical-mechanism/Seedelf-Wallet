# Chunk 55 · The messaging key

**Status: ✅ done (2026-11-29).** **✅ 55a merged** (#419): protocol.md §21 specifies the key, the hashed base and the certificate, and joint-security.md argues the two keys, reviewed and attacked (2026-11-26). **✅ 55b to 55e merged** (#420, 2026-11-28): the crate, the relay, the bindings and the worker, through four rounds of review. **✅ 55f merged** (#421, 2026-11-28): the screens. **✅ 55g merged** (#422, 2026-11-28): the models on two keys, with the whole run done (2026-11-29). **✅ 55h, the gate** (#424, 2026-11-29, `web-wallet/messaging-key-gate`): five independent reviews, two fix rounds and a review of the merged fixes, the certificate's four checks, every suite, e2e on both builds, and the live two-wallet run with the relay's off-switch drill; it closes chunk 54's 54g for the preprod-only 1.10.0. **1.10.0's release steps followed** (#425, and the record, #426), and [chunk 56](../../plans/chunk-56-messaging-mainnet.md) takes Messages to mainnet, with this plan's *Left for 1.10.x* list. The plan was written 2026-11-26 on `web-wallet/messaging-key` from `main` (828cf7db) and merged as #418. **1.10.0 waited on it:** chunk 54's gate (54g) resumed for the release once this chunk's own gate (55h) was done. Each step gets its own branch, `web-wallet/messaging-key-<step>`, and its own PR from `main`, as chunk 54's steps do.

**The idea** came from a suggestion the owner pasted from ChatGPT (2026-11-26): "Maintain a single Seedelf identity while deriving independent spending and messaging secrets from the same recovery phrase using domain-separated HKDF. The spending secret authorizes the messaging public register through a domain-separated Schnorr proof that binds the messaging register to the Seedelf identity, network, and protocol version." It's chunk 54's call 21, the messaging-only key, with the binding made by a signature instead of a second Seedelf, so the handle stays one name.

**What the owner said (2026-11-26):**
- Why: "an honest reality is we have no money for human audits. If fable 5.2 cant find it then what can we really do about it"
- On 1.10.0 waiting: "I rather have that 1.10.0 be as safe as possible. This is the big feature we are building and waiting on it is ok. No one has found any bugs with the existing code base."
- "Then users who use preprod on the mainnet cant get into trouble and it would be in my opinion even safer to use on mainnet."
- "this seems like it perserves the ux ui I want but removes the issue with key sharing, besides the memory level bugs that we just have to hunt for when doing reviews after this work."
- On the public list and spam: "Right now that spam attack exists and having a list of seedelfs that message is just the same thing but focused."
- On when a certificate is made: "for max safety, a seedelf user that wants messaging needs to create that cert. It could happen when a user turns messaging on, since its off my default. Then if it exists just use it else create teh cert then start messaging."

**The specification stays [protocol.md](../../../../seedelf-messaging/docs/protocol.md),** with [construction.md](../../../../seedelf-messaging/docs/construction.md), [security.md](../../../../seedelf-messaging/docs/security.md) and [joint-security.md](../../../../seedelf-messaging/docs/joint-security.md). This plan says what changes, in what order, and what's the owner's to decide. joint-security.md is rewritten first (55a), as the root [CLAUDE.md](../../../../../CLAUDE.md) asks of any change to the Seedelf key's uses.

**The marks:**
- **[code]:** read in this repository.
- **[choice]:** a call this plan makes, which the owner can overturn.
- **[measure]:** a figure only a prototype gives.
- **[assumed]:** nothing here proves it.

## The goal

- **One handle, two keys.** A Seedelf stays the one name to pay and to message. Messages reads and writes with a key of its own, x_m, derived from the phrase beside the Seedelf key x. For Messages, x signs one thing: a certificate naming x_m's register for a Seedelf.
- **A flaw in Messages' cryptography then can't spend funds.** Every use of a key on a stranger's input moves to x_m: the scan, the handshake's Diffie–Hellman, the keys proof and the reveal. So the static-DH oracle that joint-security.md §7.3 argued about is no longer on the key that spends; with the hashed base it's gone from x_m too (joint-security.md §7.4). What an x_m thief still gets is messages, and the power to pose to its owner as anyone, a "Verified" Seedelf included, which could mislead a payment (protocol.md §21.1; Fable's attack, 2026-11-26).
- **With x_m per network,** a flaw found on preprod can't read mainnet's messages either. Call 18's case, a tester using their mainnet phrase, no longer reaches mainnet funds through Messages' math.
- **What it doesn't change:** both keys live in the same WebAssembly module, so a memory-level bug, like the one 1.10.0's second review found at a lock, still reaches both. Those are hunted in review, as the owner said.

## What's already there

- **The key** [code]. x is `seedelf_key_v1_from_entropy(entropy, account)`: HKDF-SHA-256 of the BIP39 seed, salt `seedelf-wallet-v1`, info `seedelf-key` ‖ u32_be(account), 64 bytes reduced mod q. It takes no network, and it's frozen ([derivation.rs](../../../../seedelf-crypto/src/derivation.rs), `seedelf_key_v1.json`). The Cardano account is a sibling derivation from the same seed ([keys-and-accounts.md](../../keys-and-accounts.md)).
- **The worker hands Messages `keys.seedelf`** [code] (`messaging.ts`, `laneKey`), and every `messaging*` export reaches it through `SecretKey::from_scalar` (joint-security.md §4).
- **x's ten uses** (joint-security.md §4). Messaging's are use 4 (the reveal), 5 (reading), 6 and 6′ (the handshake, continuations), 7's scan tag, and 10 (the keys proof).
- **Handles are (name, register) pairs** this browser made or the user turned on (W8, W12; [architecture.md](../../architecture.md), *Seedelf Messaging*). A first message names one in `to` and proves its base re-randomizes it (protocol.md §2, §3).
- **The relay** [code]: seedelf-data's `api/src/messaging/`, a pool per network, kept in memory with a snapshot, stamps priced by traffic, the off switch. It reads no chain (§17).
- **Nothing of Messages has shipped.** v1 can change in place, as call 16 changed it, and a development build's records are refused by their version (protocol.md §0, §20; chunk 54's call 19).

## The design

Each [choice] can be overturned; the owner's calls below list the ones that matter most.

- **x_m, the messaging key.** HKDF-SHA-256 of the BIP39 seed, with its own salt (`seedelf-messaging-v1` [choice]) and info (`seedelf-messaging-key` ‖ u32_be(account) ‖ the network's byte ‖ a generation byte [choice]; protocol.md §21.2), 64 bytes reduced mod q, refused if zero, as v1 is. From the seed, not from x, so it isn't a use of x [choice]. A sibling of the frozen v1, never a change to it, and frozen in its turn when Messages opens on mainnet (chunk 54's call 19).
- **A Seedelf's messaging register.** For a Seedelf S whose datum register is (g_S, u_S), with u_S = [x]g_S: M_S = (h_S, m_S), with m_S = [x_m]h_S, on a hashed base h_S = hash_to_G1(network ‖ N ‖ g_S ‖ u_S) (protocol.md §21.3; 55a's change to call 5). A restore rebuilds it from the chain and the phrase alone.
  - On g_S itself, a Seedelf someone else minted under the key has a generator they built, so turning it on would hand them [x_m]g_S: a static-DH answer on x_m. Nobody chooses a hashed base, so no certificate answers one.
- **S's certificate:** the version, the network, S's name, (g_S, u_S), m_S, a generation (0 [choice], the room rotation needs later), and one proof, under a label of its own, of both keys: x for u_S on g_S, and x_m for m_S on h_S (protocol.md §21.4).
  - x_m's half is the back-signature, so no one can bind someone else's messaging register to their own Seedelf.
  - One challenge over everything. Each nonce is derived from its key and everything the challenge covers (joint-security.md, rule 2), and no spending proof's hash function or input is shared (rule 3).
  - A test that the spending verifiers refuse its transcripts, as the reveal has.
  - It's a new use of x, and the only one Messages keeps.
- **A certificate is good only for the register it names,** read from the chain as a first message already reads the handle.
  - A Seedelf moved or removed leaves its certificates naming a register it no longer has, so they stop verifying. That's revocation, from the chain.
  - Replaying an old one needs a data source that lies about the register: the limit already accepted for paying by name (protocol.md §2).
- **Rotation, later:** a new generation of x_m and a move of the Seedelf together, so the old certificate dies with the old register. Not in this chunk.
- **Everything Messages did with x now uses x_m:** uses 4, 5, 6, 6′, 7's scan tag and 10.
  - `to` still names S, and the base proof shows p₀ re-randomizes M_S.
  - R_A = (p₀, [x_m]p₀).
  - The reveal's statement takes m_S where it took u_S (§19.2), and its check reads the certificate with the register at the press.
- **x_m spends nothing.** It never makes a spending or Lovejoin proof, and the funds scan never tests a register against it.
  - So a payment to a writer's R_A, which call 16 kept outside ("one key and one scan, so it can't be closed"), is never found or spent by the writer's wallet, and tells no one anything. That link closes.
- **The certificates live on the relay** (the owner, 2026-11-26; call 1): a list per network, which each wallet reads whole, never one Seedelf's, as the Seedelf names' list is read. So no read tells the server whom a wallet is about to write to.
  - The relay can withhold a certificate, as it can withhold envelopes, but it can't forge one.
- **A certificate is made when Messages is turned on** (the owner, 2026-11-26), which is off by default.
  - One already on the list that's good for the Seedelf's register and this wallet's m_S is used as it is. Otherwise the wallet makes one and posts it.
  - So a restore, or a second browser with the same phrase, finds its certificates there and posts nothing, since M_S is rebuilt from the chain and the phrase (call 5's hashed base).
  - Writing never waits on the writer's own certificate. A writer needs the reader's; its own is for being written to and for showing its Seedelf.

## What it costs in privacy

Today Messages names no Seedelf to any server, and nothing public says which Seedelfs read messages. The certificate list changes both. The owner accepted the list (call 2, 2026-11-26), and each change still needs a dated entry under the privacy policy's *Changes*:

- **The list is public:** anyone can read which Seedelfs have Messages turned on, and roughly when each first appeared. m_S links to nothing.
- **The relay sees the address that posts a Seedelf's certificate:** the first time Messages ties an IP address to a Seedelf.
- **Certificates that appear together** link their Seedelfs to one wallet, for anyone watching the list. So when Messages is turned on with several Seedelfs taking first messages, their certificates are posted apart, not as a batch (how far apart is 55e's [choice]), and the list keeps no times. Its pages follow the relay's own sequence, which a cursor needs (protocol.md §21.7), and the relay sees each post's address all the same.
- **A certificate for a Seedelf someone else minted** at a register built from the wallet's own, such as a sum of two, is a public, lasting proof that those registers share a key. The switch says so before such a Seedelf is turned on (protocol.md §21.8).
- **Spam is no easier than today, only aimed.** Anyone can already write a first message to every Seedelf on chain, at a stamp each; the list tells a troll which Seedelfs read. The answer to floods comes later (*Not in this chunk*).
- **A writer learns, before writing, whether a Seedelf takes messages.** It's the same fact the list shows, and it's better for the writer: today a message to a Seedelf with Messages off waits unread in the pool, and the writer can't tell.

## Constraints the plan follows

- **The argument before the code:** joint-security.md and protocol.md first, reviewed, then the crate (root CLAUDE.md, *One key, many uses*).
- **The frozen v1 derivation never changes,** and `seedelf_key_v1.json` is never edited.
- **One format change, in place,** as call 16's was: every vector file re-recorded once, deliberately, then reproduced by a clean-room implementation from the spec alone.
- **Chunk 54's rules hold:**
  - every state change goes through the worker's one queue;
  - nothing new reaches a server before the user turns Messages on;
  - no keep-alive (call 20);
  - en, es and ja;
  - every privacy note stays.
- **Preprod only, still** (call 17). Mainnet opens in a later release, as chunk 54 says.
- **Heavy jobs** (the models, a long fuzz) state their memory, cores and hours before they start, and run under check.sh's caps.
- **The relay deploys through `data-layer-deploy.yml` alone.**
- **Independent AI review is the bar** (no budget for human audits). Each review gets the code and the spec, never this plan's conclusions.

## Steps

### 55a ✅ The argument and the spec (#419)

- **joint-security.md, for two keys.**
  - x's inventory: uses 1, 2 and 3, 7's funds part, 8 and 9, and the certificate. x_m's: what Messages does.
  - Part B (the funds) no longer needs the static-DH oracle, since x meets no point a stranger chose: say what replaces §7.3.
  - What's left to argue jointly is the certificate beside the spending and Lovejoin proofs: rules 2 and 3 for it, and the transcript test.
- **protocol.md:**
  - a new section for the certificate: its bytes, its proof, the reader's checks in order, and what it proves and doesn't. Written: §21, with a pointer in the opening and in §0;
  - §1.1's table: x_m stolen reveals messages and the power to pose to that side as anyone, a "Verified" label included, but spends nothing; x stolen gives the funds, and later first messages once its thief's certificate is the one good one (§21.9);
  - §2, §3, §16, §17 (the list's routes), §19 and §20: §21.9 lists what each becomes. They change in place in 55b, with the vectors, so until then they keep matching the code and its vector files (a 55a call, 2026-11-26).
  - construction.md only where it names the reader's key.
- **keys-and-accounts.md:** the new derivation, beside v1. Written: *Messages' key (chunk 55)*.
- **Weigh:**
  - M_S on a generator a stranger chose. Weighed: a hashed base instead (protocol.md §21.3), call 5;
  - one x_m per account and network, against one per Seedelf. Weighed: one per account and network, since the scan's cost grows with every key it tests, and a scan is the scaling limit (about 1 ms an envelope);
  - what a writer's wallet does when a Seedelf's certificate is missing or doesn't verify. Weighed: it writes nothing, does no work and says the Seedelf doesn't take messages; two good certificates for one register with different m_S count as none (protocol.md §21.5, §21.8).
- **Reviewed before 55b:** two models attacking the argument, as 1.10.0's written arguments were, and a fresh read of the spec. Done 2026-11-26: a fresh read of §21 (Sonnet) and two attacks on §21 and joint-security.md (Fable and Opus). None found a way to x or x_m, or to forge a spend, a certificate, a reveal or a first message, and both attacks found the claim that x_m needs no static DH sound. Their findings are folded in: the headline scoped (an x_m thief can forge a "Verified" label to its owner), the policy in the certificate, m_S in the reveal, re-certifying after a move left to the user, the key type and the base computed in the crate (55b, 55d), and call 9.

### 55b ✅ The crate and seedelf-crypto (#420)

**55b, 55d and 55e land together** (a 55b call, 2026-11-26): one branch, `web-wallet/messaging-key-crate`, a commit for each step, one PR. A writer can't start without the reader's certificate, so the crate's new start, receive and reveal move the bindings and the worker in the same mergeable state, or main's Messages tests fail. A one-key shim in between would have meant a second reveal format and its own vectors for one step. The relay (55c) is seedelf-data's and its own PR, its copy of the certificate checks with it.

**Built so far (2026-11-26):**
- **x_m's derivation** in seedelf-crypto (`messaging_key_v1`, `messaging_key_v1_from_entropy`, `messaging_okm_v1`): v1 untouched, 22 vectors in `seedelf_messaging_key_v1.json` (every v1 phrase, both networks, generation 1, account 1), 83 crate tests, and an independent standard-library Python check, 88 of 88 values, a pure-Python BLS12-381 for the public values.
- **The crate:** `session/seedelf.rs` (`Chain`, `Seedelf`, h_S by blstrs's `hash_to_curve`, `Handle` with no public constructor) and `session/certificate.rs` (`make`, `from_bytes` that checks, `is_for`); the public `start` takes a `Handle`, the register-taking forms are test-only `start_on`; the reveal carries m_S; four new error codes.
- **The bindings:** `MessagingKey` (no funds methods; every `messaging*` export takes it), `messagingCertificate` and `messagingCheckCertificate`, and a `network` on the requests, the chain's policy taken from seedelf-core.
- **The crate's tests** (196 → 215, none removed or weakened): the certificate's every refusal in order, its nonces recomputed with HMAC directly, the spending and Lovejoin verifiers refusing its transcripts (mauled too), h_S held to RFC 9380's J.9.1 answer, and the two keys kept apart end to end. Session and reveal vectors re-recorded; a new `messaging_certificate_v1.json` (4 good, 60 refusals); `messaging_v1.json` and `messaging_relay_v1.json` unchanged.
- **Found by 55b's mutation pass:** the reveal's statement carried neither the chain nor h_S, so the reader's own reveal with c₁ = z₁ = 0 verified under every chain. h_S is now in the statement (protocol.md §21.9), the reveal vectors re-recorded, and the full mutant gate passes: 780,597 mutants, none verifies (740,232 fail the equation, 40,365 don't parse).
- **The bindings, after their tests' findings:** a `MessagingKey` holds its network, from a strict string, and every request naming another throws; `messagingValue` gives the wallet's own m_S from x_m alone; `messagingReveal` takes the certificate and refuses one that doesn't name the Seedelf or this key's m_S; `messagingListingDigest`. 408 native and 92 JS tests, the README test included; `MessagingKey.free()` meets `SeedelfKey`'s memory check.
- **The clean-room check (2026-11-26):** an implementation from protocol.md, construction.md and the vector files alone, no Rust read, reproduced 1,042 of 1,042 values (certificate 145, reveal 115, session 782). Its gaps are fixed: protocol.md §2 to §20 now describe the two keys in place, §19's formulas are on h_S, §16.6 and §19.6 match the files, §21.4 names each refusal's code in order; and the certificate file pins nine more refusals (a scalar plus q, the generation's and policy's place, x = 0) and each certificate's listing digest (69 refusals, sha256 `5514bbf2…`).
- **The relay (55c), built:** the list and both routes; check 8 on both pools (mainnet the data layer's names index, read once a tip, and a sweep every 2 minutes dropping moved Seedelfs' certificates and withdrawn digests; preprod Koios's `asset_utxos` per post, 5 s, 4 in flight, cached 60 s); the withdrawal's route; check 3′, withdrawn digests kept and refused (409 `withdrawn`). 324 tests (from 265), held to the certificate file's 4 certificates, 69 refusals, 4 withdrawals and 29 withdrawal refusals.
  - **The owner's calls (2026-11-26):** preprod's chain read stays one Seedelf per post, over paging the whole contract (Koios learns which Seedelf the relay asked about, from the relay's address); and the API ships a TLS client (rustls with ring and bundled webpki roots) to reach Koios.
- **The withdrawal (call 9, in 1.10.0):** protocol.md §21.7 specifies it; joint-security.md's new use of x_m is being written; the crate's `Withdrawal` (make, parse, check against the certificate it names) and the bindings' `messagingWithdrawal` build, their tests and vectors under way; the worker posts one at turn-off.
- **The worker (55e), built:** `Keys.messaging`, a `MessagingKey` per open network; the list's copy (`messagingList.<network>`, a 256 KiB cap); certificates at the switch, spaced 2 to 10 minutes through a persisted queue; start only on exactly one good certificate; Show my Seedelf on the wallet's own; the press; withdrawals at turn-off, waiting through a lock; both test relays with the list's routes; 26 new tests and about 30 adapted, 4,713 in all. Checked: no wallet flow moves a Seedelf's token (only Remove burns one).
- **The review (2026-11-26), four independent reviewers:** crypto and bindings (Fable), the relay and its deploy (Opus), the worker (Opus), and the cross-area contracts and docs (Fable). Every finding was checked against the code before a fix.
  - **Crypto:** no high or medium, and no path to x or x_m. `Reveal::seedelf()` handed out a `Handle` that could start a conversation without a certificate; it now returns the `Seedelf`, and a `compile_fail` check holds that.
  - **Relay:** two highs. Posting and withdrawing in a loop could fill the list for good; fixed by compacting removals past a horizon, capping withdrawn digests at 32 for each register, and a daily preprod re-check. A percent-encoded pool name walked past the per-network off switch; fixed by refusing `%` under `/messaging/`. Then a rollback across a pool-list drop-in, saving at once after a withdrawal, unreadable files moved aside, and the deploy script's edge cases.
  - **Worker:** a mint's certificate refused before the chain had it, and never retried; withdrawals lost to a queued certify or a lock; and the copy's cap leading to withdrawing the wrong bytes, a half-seen conflict, and decisions on a partial read. Fixed by retrying with backoff, recording the withdrawal intent with the switch, group eviction that never drops the wallet's own, the relay's `already` naming the held digest, and reading to the end.
  - **Docs:** one-key sentences left in security.md, protocol.md §7, privacy.md and the policy, and the relay's timing visible at a first message, now stated.
- **The review of the merged fixes (round 2, 2026-11-26), two reviewers:** the relay's list looped readers on its first page once it passed a page (fixed by renumbering every entry above `forgotten` at compaction and at an unclean restore), with a daily Koios budget, the deploy action's check and eight lows; the worker's turn-on raced its own withdrawal, with six lows; a withdrawal answered 503 is retried.
- **Round 3 (2026-11-27), three read-only reviewers** (the seams between relay, client, test relays and spec: Fable; the relay's round-2 fixes: Opus; the worker's: Fable): no high, no path to either key, and the renumbering held at every edge tried.
  - **Mediums:**
    - A switch-off on a list copy that a gap left partial withdrew nothing.
    - A copy that started empty could evict the wallet's own certificate and keep it out (found by two lenses apart).
    - One address could spend preprod's day of Koios asks with certificates for Seedelfs that don't exist.
    - Withdrawn digests held 4 KiB a Seedelf, so 16,384 mainnet Seedelfs could fill the list for good.
  - **Lows:** lock races in `clear()`, a turn-off's mark and a Remove; a withdrawal timed behind a certificate's wait; the relay's 404 for a withdrawal no save held yet; a list made fresh from an unreadable file; the Koios day not persisted; no directory fsync; the runbook's stop block; the test relays.
  - **The owner's call (2026-11-27):** fix all of these, and defer three narrow relay lows (below).
- **Fix round 3 (2026-11-27 to 28), one fixer an area:** the first pair stopped at the month's spend limit part way, and a second pair on Opus finished from their diff, each fix with a test that fails on the code as committed.
  - **The relay:**
    - One address gets at most 100 of preprod's day of Koios asks, and a post that asks is charged to its window as the ask is made.
    - A withdrawn digest is held as its first 8 bytes per (N, register).
    - A withdrawal no save holds yet is answered as its save says, never 404.
    - A list whose file won't read is numbered above the file's `next` and at least 2^42 µs above the clock.
    - The Koios day is saved with the list, and the folder is synced after the rename.
    - The runbook's stop block writes beside the drop-in and moves it in.
    - The fixer also found a lock cycle in the first pair's work (the list, Koios's day and the window, taken in three orders) and broke it by reading Koios's day before the list's lock.
    - 357 tests.
  - **The worker:**
    - A pass or a press never decides on a copy that's part of the list. With a withdrawal's mark standing, the list is read on to its end, Messages off too.
    - The wallet's own Seedelfs are never evicted from its copy.
    - A withdrawal's waits are its own: a 503 about listing holds certificates alone.
    - `clear()` makes its kept withdrawals and their mark durable first.
    - A turn-off's and a Remove's mark is written first in its own step. It names no pair, since the mark is unsealed and naming one would say which Seedelf is the wallet's.
    - A Remove's withdrawal is `firm`.
    - The test relays count as `list.rs` does.
    - 4,774 tests.
  - **protocol.md:** §21.7 and §21.8 say all of this. **The privacy policy's** unshipped 26 November entry, and its *Turning off withdraws*, say that the list may be read with Messages off to find a listing to withdraw.
  - **For the owner:** a Seedelf made in this browser that the user turned off is on again after Start Messages again, and listed again, since its choice lived in the inbox. Unchanged; a test measures it.
- **Review 4 (2026-11-28), one Opus reviewer on round 3's fixes alone, across areas:** no high, no lock cycle, no path to either key, and the relay, the worker, the test relays and §21.7 agree on every word and wait the fixes touch. Five lows and a test gap:
  - **Fixed, each with a test that fails without it:**
    - A copy never read here (a second browser of the phrase, the relay out of reach at the turn-on) counted as the whole list, so the switch off withdrew nothing, for good. A missing record now counts as part of the list while the switch is on or a switch off's mark stands. A wallet that never turned Messages on still asks the relay nothing.
    - Start Messages again went on past a failed read of the list record and deleted the inbox, whose choices named the pairs to withdraw. It now stops before anything goes, and pressed again starts again.
    - The edge's traffic allowances' 503s held only certificates' posts. They hold a withdrawal's too now (§21.8 says so).
    - **The owner's call (2026-11-28): "The privacy leak you found needs to be fixed now."** The read from the list's start that `ownNoted` made, once the wallet's own Seedelf proved to be among those its copy let go, told the relay operator that this address held one of the oldest Seedelfs (past the copy's 256 KiB room; with the list just past it, one or two). The same forgetting made a turn-on or Show my Seedelf post a listing a wallet that remembered wouldn't. Fixed so that no read of the list depends on which Seedelfs are the wallet's, as the pool's don't:
      - a copy reads nothing until the wallet's own Seedelfs on that network are known from its view of the contract, once for the copy (`viewed`), so the room never lets one go unknown;
      - the read from the start is gone: one learned after the copy let it go marks the copy `missing`, no withdrawals' pass on it is full, and the next read every wallet makes from the start (a gap, a switch off, a new copy) finds it;
      - every switch off reads the whole list once from its start (`fromStart`), whatever the copy holds;
      - the mark's removal stops the alarm where nothing else needs it.

      A test runs a wallet holding the list's oldest Seedelf and one holding none through the same restore, unlock and syncs, and their reads of the list are the same, from the start and on.
  - **Left, in the 1.10.x list:**
    - A Remove on a copy that's part of the list, below. The chain check heals it.
    - A test gap: no test reaches the preprod 429 at the moment of the ask (`Unchecked::Window`, the window filling between the price check and the ask); the path reads right.
    - A view of the contract that doesn't show one of the wallet's old Seedelfs yet, at a copy's first read past the room, still lets its certificate go until the next read from the start; meanwhile a turn-on of it posts a listing (answered `already`). Narrow: it needs the data source to miss a Seedelf it already holds.
- **Left for 1.10.x:**
  - from round 3, the relay:
    - two unclean restores from one snapshot, with every save failing between them and both within about 72 minutes, give out the same numbers, so a reader can miss an entry until the next gap;
    - mainnet drops a listed certificate on its first absent view, and db-sync and Kupo can trade places, so one posted within a minute of its mint through Kupo's view can go (the wallet posts it again);
    - a withdrawal rebuilds the entries and rewrites the whole list file before answering, bounded by the window and the price;
  - the known lock between a turn-on's choice write and its drop write, measured in round 3:
    - after a lock, the withdrawal is posted, and the next pass lists a new certificate a spacing later (2 to 10 minutes);
    - after a worker stop in the same unlock, the Seedelf shows on but isn't listed until the next unlock;
  - keeping a moved Seedelf's retired M_S as a handle for 48 hours (§21.8: not built, since the wallet never moves one);
  - a binding that checks a withdrawal, so the test relays can check its proof (the relay's Rust does);
  - a withdrawal made from the wallet's own messaging register and a listing digest, without the certificate's bytes. Today an `already` naming other bytes has the wallet read the list on for them; since round 3 it does so with Messages off too, so a switch off before that read ends no longer leaves the certificate listed;
  - a lock between a Remove's mark and its queuing loses that Seedelf's withdrawal (the relay's chain check takes it down, within a day on preprod);
  - a Remove made while the copy is part of the list, with its certificate not yet on the copy, loses its withdrawal: the pair is forgotten before a pass on the whole copy can find it (round 3's worker fixer; the chain check takes it down, as above);
  - the copy's cap and preprod's per-Seedelf lookup, to look at again before mainnet, with a test of the preprod 429 at the ask.

- **x_m's derivation** in seedelf-crypto, beside v1, with its own vectors file, frozen when mainnet opens.
- **The certificate** in seedelf-messaging: making, checking, its bytes. Its vectors are `messaging_certificate_v1.json`, recorded by `RECORD_MESSAGING_CERTIFICATE_VECTORS=1` [choice].
- **No API carries a base** (rule 1m): `start`, `reveal` and `receive` take (network, policy, N, g_S, u_S), with m_S where it's needed, and the crate computes h_S itself. A messaging register is built only through hash_to_G1, so a writer can't be handed one on another base (both attacks, 2026-11-26).
- **One maker call:** a certificate is made in one call that takes no commitment from outside, so k_m always meets one T_x (protocol.md §21.4).
- **The session layer and the reveal on x_m and M_S;** the four vector files re-recorded once.
- **Checks:**
  - a clean-room reproduction from the spec and the vector files alone;
  - a mutation pass;
  - the spending verifiers refusing a certificate's transcripts;
  - a soak, as 1.10.0's.
- **The relay's copy of the checks** (seedelf-data can't depend on the workspace), held to the certificate vectors: built in 55c, with the list's routes.
- **The two CLAUDE.md files change with it:** the root's *One key, many uses* invariant and seedelf-platform's line that the crate's key is the Seedelf key, once the code has two keys.

### 55c ✅ The relay (#420, the same PR's seedelf-data part, deployed after the merge)

- **The list's routes, per network:** post one certificate; read the list in pages behind a cursor, as the pool is read.
- **Checks, as for an envelope:** points, sizes and both proofs. Priced with a stamp, with a cap per name and per pool.
- **On mainnet [choice; call 6],** each kept certificate is checked against the data layer's own view of the contract, and dropped once its register isn't the Seedelf's. So a flood of certificates under made-up registers can't push the real one out. Preprod has no chain on the data layer, so there it's the proofs and the caps alone.
- **Kept in memory with a snapshot,** as the pool is; the off switch covers it. Deployed before the wallet's upload.

### 55d ✅ WebAssembly (#420)

- **x_m derived at unlock beside x, and held as x is:**
  - in an allocation of its own, wiped in place at `free()`;
  - gone with the instance `renewWasm` replaces at a lock;
  - never in JavaScript.
- **A key type of its own** (rule 8; both attacks, 2026-11-26): a `MessagingKey` class with none of the funds methods (no `isOwned`, `createProof`, `baseRegister` or one-time key). Every `messaging*` export takes only it, so passing x where x_m belongs fails at the call instead of quietly running on the spending key. The certificate's maker alone takes both keys, and refuses when [x_m]G = [x]G.
- **There are exports to make and check a certificate.** Making a certificate is the only Messages call that takes x.

### 55e ✅ The worker (#420)

The design, for the session that builds it (2026-11-26; protocol.md §21.7 and §21.8 are what it implements):

- **Keys** (`wallet.ts` `Keys`): `messaging`, a `MessagingKey` for each network in `MESSAGING_NETWORKS` (preprod alone now), derived at unlock from the vault's entropy beside `seedelf` (`MessagingKey.fromEntropy(entropy, 0, network)`), freed at a lock with the rest, before `renewWasm`. A closed network gets none, so no unused key sits in memory.
  - Messages' `withKey` and `laneKey` take a network and hand the task that network's messaging key, never `keys.seedelf`.
  - The one task that takes both is the certificate's.
- **The list's client** (`relay.ts`): `postCertificate` and `readCertificates`, §21.7's bytes, with the envelope client's rate-limit and refusal handling (`mayAsk` after the rate limit, `Retry-After`, the 410 off switch). The stamp is solved at the page's `price` with `messagingFindStamp` over the listing digest.
- **The list's copy:** a sealed record per network, its cursor and its entries by listing digest. Removals are applied; on a gap it's dropped and read again from the start. Kept apart from the 5 MB history budget, within a cap of its own [choice].
- **When the list is read:**
  - at a network's switch on, and a Seedelf's turn-on;
  - before a first message;
  - at a reveal's check press;
  - at the first sync of an unlock while the switch is on, which also finds a missing certificate of the wallet's own.

  Never by name; what's new after the cursor.
- **Certificates at the switch** (the owner, 2026-11-26): turning Messages on, and turning a Seedelf on, reads the list first. For each Seedelf that takes first messages (W8, W12), with its own m_S from `messagingValue`:
  - a good certificate with that m_S is used as it is;
  - a good one naming another m_S means another key holds it, so nothing is posted and the overview says so;
  - with none, the wallet makes one (`messagingCertificate`, both keys) and posts it, several apart from each other [choice: a random wait between posts].

  A Seedelf made here while Messages is on gets one at its mint's pair. A moved Seedelf's handle goes, as now (`gone`), and only the user's turning it on again posts.
- **A first message** (`start`): the contract read it makes now, then the list's new entries. Exactly one m_S among the good certificates for (name, register) gives the certificate it passes to `messagingStart`. None, or two, refuses before any work or post, with a code the screens show as "doesn't take messages" (55f).
- **Show my Seedelf** (`reveal`): the wallet's own good certificate for the pair, from the copy (made and posted first if it's missing), passed to `messagingReveal`, which refuses any other.
- **A reveal's check:** `messagingCheckReveal` with the network as it arrives. At the press, the contract read it makes now and the list's new entries: verified only when the name's register is the reveal's and exactly one good certificate names the reveal's `messaging`.
- **Receiving:** `messagingReceive` with the network. The handles stay the (name, register) pairs W8 and W12 give, each a retired one too for 48 hours after a move.
- **The test relays:** `tests/fake-relay.ts` and `e2e/relay.ts` gain §21.7's routes, so the harness's two wallets post at the switch and read before writing. Every Messages test file runs through them.
- **The funds scan never tests a register against x_m:** `isOwned` is `SeedelfKey`'s alone, and `MessagingKey` has no such method, so the types hold it.

### 55f ✅ The screens (#421)

- **New message:** a Seedelf with no good certificate "doesn't take messages", before any work is done.
- **The switch:** one short line saying that turning a Seedelf on lists it publicly (call 2), in en, es and ja.
- **Call 18's warning,** kept word for word until mainnet opens (call 7, with chunk 54's call 22).
- **Built with the worker in 55e:** "That Seedelf doesn't take messages." at New message, before any work, and both lines that turning Messages, or a Seedelf, on lists it publicly; flows.md says each. 55f adds the e2e tests that hold them (and waits in two for the switch off's read of the whole list, which under two CPUs landed after their count), and the refusal's own words for a press made before the wallet has learned its Seedelfs (review 4's #5): "Still finding your Seedelfs. Try again shortly.", in en, es and ja, where it said it couldn't reach the server.
- **flows.md and the e2e tests** in the same commit.

### 55g ✅ The models (#422; the whole run 2026-11-29)

- session.spthy and envelope.spthy with the handle's key x_m and the certificate binding M_S to S.
- A lemma that the spending key stays secret whatever Messages gives away, x_m included.
- Bounded runs under check.sh's caps, with their memory, cores and hours stated first.

**Built (2026-11-28):**
- **session.spthy:**
  - **`-D=REVEAL`** has the Seedelf key x beside x_m, Seedelfs minted under x, h_S as a hash no one knows the log of, the certificate, and a reveal proved with x_m and checked against a good certificate at the press. Its owner lemma's excuses name each theft: the owner's x_m, the reader's x_m, and the owner's x. Each is shown needed by a trace.
  - **`-D=CERTIFICATE`, new,** writes first contact to a Seedelf through a certificate from the list. It has B′'s twin, that a writer writes to a Seedelf only at its owner's x_m once the owner certified it, unless its x was stolen first. It also has a first message's secrecy to a Seedelf, `spend_key_secret`, and traces for each excuse.
  - **The other five configurations' rules didn't change:** their one key is read as x_m.
- **envelope.spthy:** comments only. Its second handle already stands for another Seedelf's messaging register on its hashed base.
- **unlinkability.spthy:** a new cheap pair, that the list doesn't link one wallet's Seedelfs by their keys, and its control.
- **The model's README:** a *Two keys* section, assumption 15 (how h_S, the certificate, the reveals and the list are modelled), and every earlier run marked as the one-key model's.

**Run (8 GB, one core, each alone):**
- **Every configuration's wellformedness checks pass.** Tamarin prints the unchanged configurations' theories as it did for the one-key file.
- **Every new and changed lemma reads as it must,** in about 20 minutes of one core in all. The model's README has each one's steps and time.

**Argued, not checked:**
- **The other configurations' lemmas with x's theft.** A thief of the reader's x redirects first messages, so they hold of a first message written to a Seedelf only with that theft excused too: assumption 3, from `-D=CERTIFICATE`'s binding.
- **The list's rule on two m_S isn't modelled.** The attacker is the list.
- **`spend_key_secret` shows only that no rule gives x away.** Rule 8 is read from the rules, and Part B's algebra is beyond a symbolic model.

**Reviewed (2026-11-28):** one Opus reviewer, given the code, the spec and the diff, not the README's reading. It found no attack lost. Its findings were folded in: `spend_key_secret`'s claim was narrowed, a one-key argument in assumption 14 rewritten, the two missing excuse traces added, and the pair's limit stated.

**The whole run** (2026-11-29, main at deae035d, the defaults, 3 hours and 2 minutes): every lemma and pair read as it must, nothing warning, but for the eight that had no result on 2026-11-24, again with none. The model's README names them.

### 55h ✅ The gate (#424, 2026-11-29, `web-wallet/messaging-key-gate`)

- **This chunk's review** across the crate, the relay, the worker and the screens, then a review of the merged fixes, cross-area.
- **The live run** between two preprod wallets, and the relay's off-switch drill.
- **Then chunk 54's 54g resumes** for 1.10.0's release steps. The owner, 2026-11-29: closing 55 closes 54's gate for the preprod-only release too; 1.10.0 ships once 55 is done, and [chunk 56](../../plans/chunk-56-messaging-mainnet.md) takes Messages to mainnet.

**The review (2026-11-29):** five independent Opus reviewers, each with the code and the spec and none of the earlier rounds' findings, by lens: the keys, the worker and the screens, the relay, the privacy claims, and the seams between layers with the regressions outside Messages. Their briefs and reports are in the reviews folder, `1.10.0/gate55h/`, for later passes.
- **No path to x or x_m,** no static Diffie–Hellman oracle on either, no nonce under two challenges, and no transcript one verifier takes that another does. The byte and HTTP contracts between the spec, the crate, the bindings, the worker, both test relays and the relay agree word for word.
- **Highs:**
  - one party could keep a pool's list full of removals (each list-then-withdraw cycle left 32 bytes for a week, against the cap, and a move restarted the 128): about 90 addresses on preprod, free;
  - the list keeps arrival order, so on a quiet list one wallet's certificates sat side by side whatever their spacing, where the docs said spacing hid them.
- **Mediums:**
  - an earlier certificate the list dropped another way could be posted again by anyone after its owner turned off;
  - in a worker that lived through a lock, the wallet never posted its own dropped certificate again, and Show my Seedelf went out unlisted;
  - Messages off withdrew only this browser's Seedelfs, so a restored or second browser left the old listings up while it dropped their messages unread;
  - Remove wallet straight after Messages off left every withdrawal still waiting listed for good (found by two lenses apart);
  - the docs understated what a thief of x_m gets.
- **Lows:** a 409 `withdrawn` remade with no bound; a clock set back held the queue; preprod's re-check could be starved by posts; one-key sentences left in the docs; joint-security.md's pointers into the worker stale; `SameKey` compared the keys with a short-circuit `==`; a few screen and words points.

**The owner's calls (2026-11-29):**
- **Listing is by the user's press only,** one Seedelf at a time: "seems like it should just be a button, create cert then the user chooses when to do it so there is no sending of all the certs at once." Nothing is listed at Messages' turn-on or at a mint, no Seedelf takes first messages by default (chunk 54's made-here default goes), and a Seedelf's switch posts its certificate, or its withdrawal, at once.
- **Messages off withdraws every listing of yours,** whichever browser posted it.
- **The fill bound left to the lead** ("I am just going to let you decide what is best"): 16 entries per Seedelf name, whatever its register.
- **The release:** "the preprod only 1.10.0 release is OK and we just try our best to fix everything we can in the patch releases that follow it so we can get to mainnet the safest way possible." Expiring, self-renewing certificates (the owner's idea, like a stake pool's KES keys) are chunk 56's call 3.

**The fixes,** each with a test that fails on the code as committed, by one fixer an area (Opus), then a fresh reviewer on the merged fixes, then a second round for what it found:
- **The relay:** a name's certificates, removals still listed and withdrawn registers bounded at 16 (`MOST_FOR_A_NAME`), so a fill needs about 3,800 real Seedelfs on preprod and 40,000 on mainnet, however long it runs; a certificate the chain check drops has its digest retired like a withdrawn one; preprod's Koios day keeps 1,000 asks for the re-check; the list's file at version 2, version 1 still read and never set aside. 364 tests.
- **The worker:** listing at the press (W8); Messages off withdraws every own certificate on the copy, and with no kept view of the contract yet the pass isn't done until one lands (W3, G1); `confirmed` forgotten on a removal, a whole read without it, and a new unlock (W1); waiting withdrawals at stake in Remove wallet, and said on the Messages page (W2, G4); remakes after a `withdrawn` bounded (W4); a clock set back holds nothing (W5, G2); a too-often Seedelf tried again after 8 days (W9, G3); the test relays count as the relay does. 4,815 tests.
- **The crate:** `SameKey` in constant time; the maker checks each certificate before it returns it.
- **The docs:** every sentence the fixes changed, the thief's full reach, the certificate named as where Messages still meets x, the list's order said plainly, and a dated policy entry.

**The certificate can't cost funds** (the owner asked what more would show it, 2026-11-29, and took all four):
- the maker refuses a certificate that doesn't check (`a_faulty_certificate_never_leaves_the_maker`);
- on the deployed contract itself, a certificate's transcript, as it is and mauled to the chain's challenge under four signers, fails all 80 spends, while x's own proof passes in the same transaction (wasm's `certificate_never_spends.rs`, tied to seedelf-verification's `Seedelf.Every.wallet_accepts_iff`);
- broken random sources (stuck, cycling, hostile) over 2,688 certificates put no nonce under two statements or beside x's other proofs, and the nonces show no bias (`certificate_nonces.rs`);
- a dudect timing run on the module that ships (sha256 `e590420e…`): no dependence on x (with the public register random in both classes, 300,000 samples) or on x_m, down to shifts of about 0.4 µs in a 4.5 ms call; an earlier near-miss came from the public register, which is on the chain.

**The suites:** Vitest 4,815 (4,801 with mainnet off), the Rust workspace 1,422, the relay 364, the bindings' JavaScript 94, fmt and clippy clean in both workspaces; e2e 112 on the dev build and on the store build, and the Messages spec on two cores on each.

**The live run (2026-11-29, 21:21 to 22:28 UTC)** between two preprod wallets on the gate's dev build (module `e590420e…`), against the relay as deployed, from fresh profiles restored from their phrases:
- **Messages on listed nothing:** no certificate posted by either in the 70 s after, every Seedelf off (15 and 2), and the line that a Seedelf takes messages once turned on.
- **A press posted at once:** each wallet's own Seedelf turned on, its certificate posted 0.2 s after the press, 200.
- **First contact, the reply and the reveal:** A's first message read the list, solved its stamp in about 30 s and went; B's request named its Seedelf; B's reply reached A in 10 s; Show my Seedelf offered only A's Seedelf taking messages, and B's check read the contract and the list and showed it verified.
- **A turn-off went at once,** B's withdrawal 0.5 s after the press, and A's first message to that Seedelf was then refused before any work ("That Seedelf doesn't take messages."), the only request a contract read. Turned on again, a new certificate went at once, and A wrote first to it again.
- **The off-switch drill,** through the deploy workflow on the owner's approval: preprod's pool stopped (its page 410, mainnet's 200, `/health` `"partly"`); both wallets showed Messages paused with the hour they'd ask again, asked the relay nothing for four minutes, and kept A's message waiting; started again (`"on"`), each wallet's unlock read again, and A's waiting message went and reached B.
- **Messages off withdrew each wallet's listing,** A's 9 s after the switch, B's a spacing after its last post (9 minutes), and A's first message to B's Seedelf was refused after. A's page said "Still making sure your Seedelfs are off the list." until Home's reading of the contract landed, since a lock clears the kept view, then cleared within a minute (G1 as built; its slowness on a page left on Messages is chunk 56's).

**Also written:** an independent opinion of the feature (in the reviews folder), and [chunk 56](../../plans/chunk-56-messaging-mainnet.md)'s plan, which gathers everything left before mainnet.

## Not in this chunk

- **Rotation.** The generation in the format is there for it.
- **A key per Seedelf.**
- **A rate limit on first messages that costs a troll Seedelfs,** now a line in the [backlog](../../backlog.md#messages). A first message would carry a zero-knowledge proof that its writer holds one of the list's messaging registers, without saying which, and a tag that's the same for one writer to one reader in one period. The reader then takes a few per tag per period, so a flood needs many Seedelfs, each a mint in ADA. It uses x_m alone, and the list is the set it proves membership of. Its cost is to measure: making and checking such a proof takes time that grows with the list, which a troll could turn on the reader. Block, on chunk 54's 1.10.x list, comes first.
- **Mainnet** (call 17).
- **The CLI:** its x is random, with no phrase, so it has no x_m. Its Seedelfs get no certificate and take no messages. Today they take them, but nothing reads them.

## What doesn't change

- **The screens' shapes, the flows, the handle and the reveal's button.**
- **The envelope, the ratchet, the stamp and the pool,** and their rules, but for the key.
- **Spending, Lovejoin and the one-time keys:** x, as now.

## The owner's calls

Each has a recommendation, which the owner can overturn.

1. ✅ **Where certificates live: the relay** (the owner, 2026-11-26: "The relay will hold the certs. The relay does a lot here but its worth it for what is going on here.").
   - A list per network, read whole. It costs no ADA, a certificate posts in a second, and the trust is the relay's today: it can withhold, not forge. It fits the owner's rule that a certificate is made when Messages is turned on (call 2).
   - Set aside, on-chain metadata: permanent and readable by any indexer, but turning Messages on would then be a transaction, with a fee and a block's wait, that ties the certificate to the account that paid it, and the data layer and Koios would have to index it.
2. ✅ **What the list makes public, and when a certificate is made** (the owner, 2026-11-26): the list is accepted ("Right now that spam attack exists and having a list of seedelfs that message is just the same thing but focused"), and a certificate is made when Messages is turned on, or reused if one exists ("Then if it exists just use it else create teh cert then start messaging").
   - So anyone can read which Seedelfs take messages, and the relay sees which address posted each certificate. Both are said plainly in privacy.md, in the policy's dated entry and in one line at the switch.
   - Certificates are posted apart from each other, and the list keeps no times.
   - A certificate for every Seedelf at its mint, so the list wouldn't single out the ones that read, was weighed and set aside the same day.
3. ✅ **x_m per network** (the owner, 2026-11-28: "yes to calls 3, 4, 7 and 8"), as built in 55b. It's what keeps a preprod flaw away from mainnet's messages.
4. ✅ **x_m from the seed** (the owner, 2026-11-28), as built in 55b.
   - **From the BIP39 seed,** a sibling of v1, so it isn't a use of x.
   - The alternative is HKDF of x, as the one-time keys are (use 8), which a CLI's random x could use too.
5. ✅ **M_S's base: a hashed one** (changed in 55a; the owner, 2026-11-26: "yes to the call 5 and call 9. I think they would work well.").
   - **Recommended: h_S = hash_to_G1(network ‖ N ‖ g_S ‖ u_S)** (protocol.md §21.3). A restore still rebuilds it from the chain and the phrase, nobody chooses the point, so no certificate is a static-DH answer on x_m, and a Seedelf's messaging register is never on another register's base.
   - The plan first recommended the Seedelf's own generator g_S. A Seedelf someone else minted under the key has a g_S they built from the wallet's public registers, and turning it on would then publish x_m times their point.
   - The cost is one hash to the curve each time a writer or the relay checks a certificate.
6. ✅ **The relay checks every certificate against the chain, on both networks** (the owner, 2026-11-26, as recommended, once 55c found the list could otherwise be filled for good: a certificate needs only a key pair, so about 30 addresses could fill preprod's list in 36 hours).
   - Mainnet from the data layer's own view, with removals as Seedelfs move; preprod from Koios at post time, with no re-check yet (protocol.md §21.7, check 8).
   - The relay has read no chain until now: a change to 54c's design.
   - **No per-address cap on certificates held** (the owner, 2026-11-26): it would keep a record of which address posted how many for as long as certificates live, and the chain check already holds the list to two certificates for each real Seedelf.
7. ✅ **Call 18's warning after the split** (with chunk 54's call 22; the owner, 2026-11-28). Funds no longer depend on Messages' math, but a memory-level bug still reaches both keys.
   - **Kept word for word until mainnet opens:** "Messages are a test for now: use a wallet that isn't your mainnet wallet.", which stays true with two keys.
8. ✅ **Rotation later,** with the generation in the format now (the owner, 2026-11-28).
9. ✅ **Withdrawing a certificate: a withdrawal signed by x_m** (Opus's attack; the owner, 2026-11-26, as recommended), **built in 1.10.0** (the owner the same day: "In 1.10.0"): protocol.md §21.7's withdrawal, joint-security.md's new use of x_m first, then the crate, the bindings, the relay's route and the worker's post at turn-off, in this PR. Turning Messages off leaves the Seedelf's certificate good on the public list, so it still reads as taking messages, and writers still pay a first message's stamp for nothing.
   - **Recommended: a withdrawal, signed by x_m, never x,** posted when the user turns Messages or that Seedelf off. It proves x_m on h_S over a hash of the one certificate it withdraws, so a later posting, made with a fresh aux, is other bytes that an old withdrawal can't take down. It's a new use of x_m, so joint-security.md and protocol.md §21 come first, in 55c.
   - The alternative is to say at the switch that turning off doesn't take the Seedelf off the list, and that moving it does.
10. ✅ **An off switch for each network, from GitHub Actions** (the owner, 2026-11-26: "since preprod is free basically the monetary limits that mainnet apply do not work. So we should have an github action to turn off preprod and github action to turn off mainnet. This way mainnet could work as expected but still limit a preprod side attack that could overload the server. Easy fix for something that potentially could happen.").
   - `DATA_MESSAGING_OFF` takes a list of pools as well as `true`, a stopped pool's routes answer 410 alone, and the wallet already pauses only that network.
   - The deploy script gains `messaging off|on <pool>`, keeping the runbook's drop-in.
   - The workflow gains four choices, each approved by the owner as every run is.
   - The new script needs one by-hand install on the VPS before the Actions work (the runbook's block).

## Unknowns

- **The list's size, and how often a wallet reads it** [measure]. About 280 bytes a certificate [assumed], so about 2.8 MB for 10,000 Seedelfs.
- **Whether any of the wallet's own flows moves a Seedelf's token to a new register,** such as a Max or a sweep [assumed not; checked in 55e]. One that did would end its certificate unseen.
- **Which certificate a writer takes when two verify** for the same register: two generations, which only rotation makes.
