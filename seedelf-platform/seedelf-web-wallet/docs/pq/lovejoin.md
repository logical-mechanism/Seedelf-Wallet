# Lovejoin without curves

This is the research spike [post-quantum.md](../post-quantum.md) lists as B4: can Lovejoin work once 256-bit elliptic curves can't be trusted, inside what a Cardano transaction allows? It's research only (the owner, 2026-12-03). Nothing here is built, and no size or cost below was measured on chain. Every figure says where it comes from. Where the reasoning is ours and not a paper's, it says so, and it needs checking before anything rests on it.

## The answer

- **Today's protocol can't be carried over.** Lovejoin is Sigmajoin: anyone re-randomizes other people's boxes and proves it was done right. A lattice key can be re-randomized too, but the lattice proofs short enough for a transaction don't prove it was done *exactly* right. A mixer could then leave a stranger's box that its owner can't open. The proofs that are exact are about 13 KB each, and a mix needs N² of them. See [Why Sigmajoin can't be carried over](#why-sigmajoin-cant-be-carried-over).
- **A ring-signature pool fits.** Deposits join a batch, each with a one-time lattice key. A withdrawal proves with a linkable ring signature that it holds one of the batch's keys, without showing which, and a tag stops a key withdrawing twice. Nobody but its owner ever touches a key, so the weakness above has nothing to act on. See [What fits](#what-fits-a-ring-signature-pool).
- **It fits one transaction, and how big a ring is the open question.** With a signature whose safety can be argued by hand, a ring is 3 or 4: about what a mix gives today. A shorter signature would allow 32 to 64, but adding a tag to it the plain way is broken (whoever holds two keys can withdraw under any tag), and our repair has no proof yet. See [The signature](#the-signature).
- **What it hides:** a withdrawal is one of its batch's members, 1 in M, and rounds multiply as mixes do today. It rests on Module-LWE where today's rests on the curve, and it fails the same way if that falls: past batches could be matched.
- **It's a new protocol, with new contracts and new pools,** beside today's sets and never an edit to them.
- **Next:** [pool-by-hand.md](pool-by-hand.md) works the pool through step by step, to be checked on paper. After that: a proof or an attack for the shorter signature, parameters from a lattice estimator, and the arithmetic prototyped on preprod. [Still open](#still-open) has the list.

## What Lovejoin does today, and what has to survive

A box holds a fixed amount and a pair (a, b = [x]·a) on BLS12-381 G1. Its owner knows x.

- **A mix** takes N boxes and makes N new ones. Each new pair is an old one raised to a fresh scalar, (a^r, b^r), in a shuffled order. For each input the mixer proves that one of the outputs is that input re-randomized, without saying which (`sigma_or.ak`). Anyone can be the mixer: it needs no secret of any box.
- **The owner** finds its box again by checking b = [x]·a, and withdraws with a Schnorr proof.
- **Privacy** is 1 in N a mix. The mixer knows its own mix's order, so privacy comes from the mixes that follow.

What a replacement has to keep:

1. Fixed amounts, and no link from a deposit to its withdrawal.
2. Nobody online but the one acting. No operator, no coordinator.
3. Nobody can take another's box, and **nobody can spoil one**.
4. One transaction a step, inside the limits below.

The third is where a lattice version of Sigmajoin fails.

### The limits

From the wallet's mainnet fixture (`seedelf-core/tests/fixtures/epoch_params_mainnet.json`: epoch 658, protocol 11).

| Limit | Value |
|---|---|
| A transaction's size | 16,384 bytes |
| A transaction's computation | 10 billion steps, 16.5 million memory units |
| ADA an output must hold | 4,310 lovelace a byte: a 1 KB datum locks about 5 ₳ |
| Fee | 44 lovelace a byte + 155,381, and 0.0000721 lovelace a step |
| What a script can call | hashes, big integers, bitwise operations on bytestrings, BLS12-381, `expModInteger` |

**No builtin verifies a lattice signature.** The proposal that would add ML-DSA and SLH-DSA verification ([CIPs PR #1300](https://github.com/cardano-foundation/CIPs/pull/1300), open, at the editors' last check on 2026-11-24) needs a hard fork, and it verifies a plain signature only. A ring signature or a mix proof would still be computed by the script. [lattice-arithmetic.md](lattice-arithmetic.md) has how a script can do that with the builtins it has.

For scale, today's three-box mix uses 5.8 billion steps and 2.9 KB ([lovejoin-mix-width.md](../lovejoin-mix-width.md)).

## Why Sigmajoin can't be carried over

### It needs a key anyone can re-randomize

The mixer makes a new key from an old one, the owner's same secret still opens it, and nobody else can link the two.

**Hashes alone can't give that** (our reasoning). A key that anyone can re-randomize, so that only its owner recognizes the result, gives public-key encryption: publish two keys, and a sender sends a bit by choosing which one to re-randomize. Public-key encryption isn't known to follow from hash functions alone. So any version of Sigmajoin needs a post-quantum public-key assumption: lattices, codes or isogenies.

### A lattice key can be re-randomized, two ways

Write R for the polynomials mod X^n + 1, and R_q for R mod q. A key is t = A·s + e, with s and e short.

| | Multiplied | Added |
|---|---|---|
| A box's key | (a, b = a·s + e), its own a | t = A·s + e, one A for everyone |
| A mix makes | (ρ·a + e₁, ρ·b + e₂), ρ short | t + A·ρ + e′, ρ short |
| The owner | checks b′ − a′·s is small. Its secret never changes | has the new secret s + ρ, so ρ must reach it: the mixer encrypts ρ under the old key, in the same step |
| Noise | multiplies, about 5 bits a mix | adds: thousands of mixes |
| Size (our estimates) | a key that survives 1 or 2 mixes is about 1.7 KB at about 100-bit security (n = 512, q ≈ 2^13). One that survives 5 is about 6.9 KB (n = 1024, q ≈ 2^27) | a key about 1.3 KB, the encrypted ρ about 1 KB, a proof about 3 KB an input |
| Known as | the lattice form of (a, b) → (a^r, b^r) | lattice updatable encryption ([Abou Haidar, Passelègue, Stehlé 2023](https://eprint.iacr.org/2023/1400)) |

- **Multiplied doesn't fit.** Every mix spends some of a box's noise budget, the mixes a wallet makes spend strangers' budgets too, and a pool that keeps itself going needs a dozen mixes or more a box. That is a modulus near 2^60 and keys of tens of KB.
- **Added fits by size,** three boxes a mix. It fails on the next point, and so does multiplied.

### The proof isn't exact

The lattice proofs short enough to use are the kind ML-DSA signs with (Fiat–Shamir with aborts). They don't prove "d = A·ρ + e with ρ and e short". They prove the relaxed statement "c̄·d = A·ρ̄ + ē for some small c̄ and short ρ̄, ē". For a signature that's enough. For re-keying someone else's box it isn't (our reasoning, checked on a toy instance).

**How a mixer cheats.** The honest proof commits w = A·y₁ + y₂, takes the challenge c = H(w, …), and answers z₁ = y₁ + c·ρ, z₂ = y₂ + c·e. The contract checks A·z₁ + z₂ − c·d = w and that z is short.

1. The mixer picks short ρ̃ and ẽ, and publishes d = (A·ρ̃ + ẽ)/(1 + X), dividing mod q.
2. It commits w = A·y₁ + y₂ − c₀·d, where c₀ is 1 if a challenge has an odd number of ±1s and 0 if even.
3. For every challenge c, c − c₀ is a multiple of 1 + X in R, since a polynomial is one exactly when its coefficients sum to an even number. So g = (c − c₀)/(1 + X) is a polynomial with small whole coefficients.
4. It answers z₁ = y₁ + g·ρ̃ and z₂ = y₂ + g·ẽ. Then A·z₁ + z₂ − c·d = A·y₁ + y₂ + (c − c₀)·d − c·d = w, and z is as short as an honest answer.

On a toy instance (n = 256, q = 8380417, 39 ±1s a challenge, ML-DSA-44's response bound), 12 of 12 such proofs verified, with ordinary rejection sampling.

**What it does to the box.** The box's key is now s + ρ̃/(1 + X) mod q, which isn't short. The owner can spend only by the same trick, with its own proofs landing in the mixer's class of challenges.

- **Other divisors work in place of 1 + X.** Any ideal of small norm does. With n = 256 the first primes that split are 7,681, 10,753 and 11,777, each with 256 ideals above it, and a proof lands in the mixer's class once in about that many tries.
- **The costs are lopsided.** One mark of norm p costs the mixer about p tries, once. It costs the owner about p tries for every spend. Marks from separate mixes multiply for the owner and only add for the mixer.
- **So a box can be burned.** Three or four marked mixes, a few thousand hash tries and one fee each, put a stranger's box beyond its owner's reach. A mix takes N − 1 strangers' boxes at a time.
- **Rescuing it makes a tag.** If the contract let an owner name the divisor so it could be cleared, the mixer would recognize its own mark at the withdrawal, and could follow a box through every honest mix made in between.
- **It isn't theft.** Taking a box still needs a short key for it, which is Module-SIS (our reasoning).

Today's proofs don't have this gap: on the curve, z = r + c·x gives back x itself.

**What exactness costs.**

- **Exact lattice proofs** are about 13 KB for one basic statement ([Lyubashevsky, Nguyen, Plançon 2022](https://eprint.iacr.org/2022/284), and Nguyen's thesis: "13KB for basic statements"). Earlier ones were several times that. A mix proves N² statements.
- **Challenges whose differences always divide 2** (single monomials) keep the short form but need 12 to 15 repetitions, about 1 to 2 KB each.

Neither fits 16 KB. The updatable-encryption paper above meets the same problem and answers it the same way: against malicious updates it adds a zero-knowledge argument to every update.

### Isogenies

CSIDH's group action is the exact analogue: ([r]·A, [r]·B) re-randomizes a pair, and its proofs are exact. But one check is hundreds of class-group actions, each thousands of multiplications of 512-bit or larger numbers, far past 10 billion steps. Its quantum security at small sizes is disputed, and it's elliptic-curve mathematics again. Not a candidate.

### So

Every form of "a stranger re-randomizes your box" needs an exact proof, and none fits. A replacement has to be one where nobody handles a key but its owner.

## What fits: a ring-signature pool

The idea is older than Sigmajoin: [Möbius](https://petsymposium.org/popets/2018/popets-2018-0015.php) did it on Ethereum with curve keys, and [Obscura-PQ](https://arxiv.org/abs/2608.22645) did it on Algorand with lattice keys in August 2026 ([below](#obscura-pq-the-nearest-work)). It works like a CoinJoin whose members never have to be online together.

### How it works

A sketch, to be turned into a specification. [pool-by-hand.md](pool-by-hand.md) has the mathematics and the transactions in full.

- **A batch** is one UTxO, its *vault*, marked by an NFT. Its datum holds the amount a member puts in, the hash of each member's key in order, and each tag used. Its value is one amount for each member that hasn't withdrawn.
- **A deposit** spends the vault, adds one amount and appends the hash of a fresh one-time key. The key itself goes into a UTxO of its own, or rides in the redeemer, and the contract hashes it. That puts every key on chain: a member who kept its key to itself could withdraw while the others couldn't.
- **A batch seals** when it has M members. A batch that never fills seals after a set time with the members it has, so nothing is stuck. Nobody withdraws before the seal and nobody deposits after it: with the tag below, that's a safety rule and not only tidiness.
- **A withdrawal** spends a sealed vault. It brings the batch's keys, a linkable ring signature over them, and a tag. The contract checks the keys against the hashes, checks the signature, checks that the tag is new, records it, and lets one amount leave. The signature covers the transaction's outputs, so nobody can redirect it.
- **The tag** is 32 random bytes I chosen with the key, and the key posted is P = A·s + T(I), with T a hash. A withdrawal shows I, and the ring it signs over is every key less T(I). One key gives one tag, and a tag doesn't show which key it came from. The other way is I = B·s, a second equation on the same secret: that works too, at 700 bytes more and with more to get wrong.
- **One at a time.** Every deposit and withdrawal of a batch spends its vault, so they queue. Several batches can be open at once.

There are no mix transactions. Today's width becomes the batch's size, and today's depth becomes rounds: a withdrawal can pay straight into another batch. The wait before withdrawing still matters, as it does now.

### Why the relaxed proof is enough here

The only key a signer's proof speaks for is the signer's own. A malformed proof can't leave anyone else with something they can't open. What the contract needs is what a linkable ring signature is defined to give:

1. No signature without the secret of a key in the ring.
2. One key, one tag.
3. Nobody can produce another member's tag.
4. Which key signed stays hidden.

The proofs give these under the relaxed statement, on four conditions (ours, argued in [pool-by-hand.md](pool-by-hand.md#6-why-the-relaxed-proof-is-enough-here)):

- **Every short element must be invertible mod q.** A prime q ≡ 5 (mod 8) gives that for the sizes used ([Lyubashevsky, Seiler 2018](https://eprint.iacr.org/2017/523), Corollary 1.2). Without it one key could have two tags, and withdraw twice. A power-of-two q fails this, and so does a ring that splits fully.
- **Nothing the tag rests on may be rounded.** With the tag as 32 bytes under a hash there's nothing to round. With I = B·s, that equation must be checked exactly: a tag with slack has neighbours that also verify.
- **The proof must speak for one key of the ring, not a mix of them.** This is the one the short signatures miss, below.
- **It must hold when other members' keys are chosen by an attacker.** Anyone can deposit. Obscura-PQ's author proves unforgeability only for rings of honestly made keys, and so does DualRing.

### The signature

Not chosen. The papers are read now, and there are two shapes.

**An answer for each member.** The OR-proof `sigma_or.ak` uses, with lattice Schnorr in each branch.

- Its safety is argued by hand in [pool-by-hand.md](pool-by-hand.md), sections 6 and 7: two signatures on the same commitments pin one member's key.
- An answer is 2.3 to 2.9 KB, so a ring is 3 or 4. Raptor (about 1.3 KB a member) and Obscura-PQ (3,104 bytes) are this shape too.

**One answer for the whole ring.** [DualRing](https://eprint.iacr.org/2021/1213) merges the answers: one response, and a challenge of 24 to 32 bytes for each member.

- Its lattice form is 4,536 bytes + 26 a member with 2,912-byte keys, or 3,829 + 24 a member optimized. A [2026 version](https://link.springer.com/article/10.1007/s10207-026-01273-7) on ML-DSA's parameters is 2,388 + 32 a member with 1,280-byte keys. A ring of 32 to 64 fits.
- **It's a plain ring signature, with no tag, and it proves less:** two signatures give a statement about a mix of the ring's keys, not about one. That's enough for what DualRing claims.
- **With a tag added the plain way it's broken** (ours, checked on toy instances). Whoever holds two keys in the ring picks the members' challenges after the hash so that the key's equation and the tag's agree, and signs under a tag neither key owns. On the curve that's three linear equations in three unknowns. On the lattice, with DualRing-LB's challenges that sum mod 3, two keys s_1 and s_2 sign under the tag of (s_1 + s_2)/2. In a pool that is three withdrawals for two deposits, and more with more keys. A [2024 paper](https://www.mdpi.com/2410-387X/8/4/48) adds its tag this way, by our reading of it.
- **Our repair:** make each member's challenge the hash of a 32-byte string, with the strings combining to the transcript hash, so nobody picks a challenge. The toy signs and verifies. **It has no proof,** and until it has one the first shape is the one to build on.

Either way: **module lattices at n = 256 or less.** The quantum result of November 2026 against module lattices gains as the ring's degree grows, and the standards keep n = 256 and raise the rank ([CIRG](https://cirg.org/statements/1/), footnote 3). That speaks against the single big rings (n = 512 or 1024) that NTRU-style schemes use.

### Sizes and cost

Estimates. Byte counts are the papers'; steps are from mainnet's cost model, counting builtin calls ([lattice-arithmetic.md](lattice-arithmetic.md)). Not a parameter set: none of the published sizes leaves the room in q that one-key-one-tag needs.

| | An answer for each member | One answer for the ring |
|---|---|---|
| Safety | argued by hand | not proven |
| Signature | 2.3 to 2.9 KB a member | 2.4 to 3.8 KB, plus 24 to 32 bytes a member |
| Steps | 1.5 to 1.8 billion a member | about 2 billion, plus 0.02 to 0.06 billion a member |
| Ring in one transaction | 3 or 4 | 32 to 64 |
| A withdrawal | about 10 KB, 6 to 7 billion steps, about 1.4 ₳ | about 5 KB, 3 to 5 billion steps, about 1 ₳ |

- **Keys are read by reference.** Each sits in a UTxO of its own, stored ready to multiply, which holds 6 to 12 ₳ until the batch closes. Carried in the transaction they'd take the room the signature needs.
- **A deposit** is a small transaction, about 0.4 ₳.
- **Against today:** a three-wide mix is 5.8 billion steps and 0.84 ₳. A ring of 3 or 4 gives about what a mix gives a step, at a higher fee. A ring of 32 would be 1 in 32 for about 1.4 ₳ a round, against today's default of at most 1 in 9 for 3.35 ₳.
- **Where the amount is paid counts.** A withdrawal pays a Seedelf register, and a post-quantum register's datum (B2) will be far bigger than today's 96 bytes. That comes out of the room for the signature.

### What it hides, against today

| | Today | A ring-signature pool |
|---|---|---|
| A withdrawal is | one of up to N^depth leaves, usually fewer | one of its batch's M members, each round |
| Who else knows a link | each mixer knows its own mix's order | nobody. There's no mixer |
| Others handle your box | yes, harmlessly: the proof is exact | never |
| Rests on | DDH in G1 for privacy, discrete log for funds | Module-LWE for privacy, Module-SIS for funds |
| If that falls later | past mixes can be followed | past batches can be matched |
| Timing | visible | visible |
| A flood | an attacker's boxes thin the pool | an attacker's keys thin a batch |
| Needs others | boxes already in the pool | a batch to fill |

The last row is the real cost. Today a wallet mixes at once against boxes already there. Here a deposit waits for its batch, so the seeded boxes that keep today's pool stocked would be keys seeding batches.

### What it changes in the wallet

- **A new key.** One lattice secret a deposit, derived from the phrase beside v1 with its own label and frozen vectors. By CLAUDE.md's rule, [joint-security.md](../../../seedelf-messaging/docs/joint-security.md)'s inventory comes first.
- **Signing needs care that Schnorr didn't.** Masks derived from the key and the message, as every proof's nonce is now. Rejection sampling that doesn't leak through timing.
- **Restore and scan** come from the phrase: derive the keys, and look for their hashes in the vaults.
- **A new set.** New contracts and new pools beside the pinned sets, with the data layer's copy of the pool rules, as for any Lovejoin version.

## Everything looked at

| Candidate | Size or cost | Verdict |
|---|---|---|
| Sigmajoin on lattice keys, multiplied | 1.7 KB keys for 1 or 2 mixes, 6.9 KB for 5 (our estimate) | No: too few mixes, and the proof isn't exact |
| Sigmajoin on lattice keys, added | 1.3 KB keys, about 3 KB of proof a box | No: the proof isn't exact, so boxes can be burned |
| Exact lattice proofs to repair either | about 13 KB a statement, N² statements | No |
| Isogeny group action (CSIDH) | hundreds of group actions a check | No |
| **A pool with an answer for each member** (the OR-proof Lovejoin has, on lattice keys) | **2.3 to 2.9 KB a member** | **Yes: rings of 3 or 4** |
| **A pool with one answer for the ring** (DualRing's shape) and a tag | **2.4 to 3.8 KB plus 24 to 32 bytes a member** | **Broken with a plain tag. Our repair is unproven. Rings of 32 to 64 if it holds** |
| Published rings with a response a member: [Raptor](https://eprint.iacr.org/2018/857), Obscura-PQ's chain | 1.3 KB and 3.1 KB a member | The first shape again. Raptor's size would allow rings near 8, on n = 512 |
| [Gandalf](https://eprint.iacr.org/2024/890) (NTRU) | 606 bytes a member + 24, keys of 896 bytes | Small for rings to 8, but no linking tag as published, and n = 512 |
| Logarithmic-size lattice ring signatures: [SMILE](https://eprint.iacr.org/2021/564), [Falafl](https://eprint.iacr.org/2020/646), the MatRiCT family | 16 KB at 32 members; about 29 KB and up | No: at or over a whole transaction |
| Hash-based ring signatures: [DualRing-PRF](https://eprint.iacr.org/2024/985), [PegaRing](https://eprint.iacr.org/2025/1841), STARKs | 34 to 74 KB; 28 KB | No |
| An interactive CoinJoin with a post-quantum shuffle | nothing on chain to break later | Everyone online at once: a different product |
| The same proofs in a 3072-bit Z_p^* (B3) | see below | A classical stopgap, with its own spike |

## Obscura-PQ, the nearest work

[Obscura-PQ](https://arxiv.org/abs/2608.22645) (Azimi, August 2026) is a fixed-amount pool on Algorand, with a lattice linkable ring signature checked inside the contract. An agent read the paper in full for this page.

- **What it shows:** the design works end to end on a real chain. A deposit stores a 1,024-byte commitment. A withdrawal reveals a serial number, and a box named by its hash is the used-tag set.
- **What it costs there:** rings of at most 10. 3,104 bytes a member, so over 30 KB at 10. Nine transaction groups a member to check it, 58 to 468 seconds, and 1.92 to 18.66 ALGO in fees from a 20.1 ALGO deposit.
- **What it leaves open, in its author's words:** no security level claimed and no estimator run. Unforgeability only for rings of honest keys. A simplified sampler. Anyone can stall a withdrawal in progress.
- **Why Cardano could do better:** its contract needs a ring that splits fully (the Falcon ring, n = 512, q = 12289) so the transform is cheap, and that ring is the one where short elements aren't invertible. A Plutus script multiplies whole polynomials as big integers, so it needs no transform. It can use a modulus where short elements are invertible, and check a whole signature in one transaction.
- **A caution of ours, unchecked with the author:** in a ring that splits fully, a tag changed in one slot still verifies whenever the challenge is zero in that slot, about once in q tries. That is the same hazard as the power-of-two modulus above.

## What this turned up for the other spikes

- **B3, the 3072-bit group.** `expModInteger` is priced in mainnet's cost model: a constant plus two terms in the exponent's and modulus's sizes. A 3072-bit exponentiation with a 256-bit exponent comes to about 535 million steps, seven times a G1 scalar multiplication. A Lovejoin branch is four of them. So by the formula, a mix of two is 8.6 billion steps and a mix of three is 19.3 billion. With 128-bit challenges it's 6.4 and 14.5. **B3 would give Lovejoin two-wide mixes at best.** A Schnorr spend, about 1.1 billion, is comfortable. Estimates: B3's own spike should measure them.
- **B2, Seedelf's privacy.** The added re-keying that fails for Lovejoin works for payments. A payer who makes a malformed key spoils only its own payment, as with a wrong address, so no proof is needed at payment and the relaxed proof never comes into it. Its cost is the datum: a key and the encrypted ρ are about 2 KB, which locks about 10 ₳ an output.
- **B1 and B2, on chain.** [lattice-arithmetic.md](lattice-arithmetic.md) applies to any lattice check a script makes, a plain signature included.

## Still open

1. **Check [pool-by-hand.md](pool-by-hand.md).** Its arguments are ours. They need the owner's working-through and then an independent review.
2. **A proof or an attack for one answer a ring.** It decides whether a ring is 4 or 64.
3. **Parameters.** n, the ranks and q from a lattice estimator, with a stated security level, with the room in q that one-key-one-tag needs, and with room for attacks to improve: CIRG expects the November result to.
4. **The cost, measured.** One branch's arithmetic in Aiken on preprod, then a ring of 4 with an answer each and a ring of 32 with one.
5. **The batch's rules.** Its size, when it seals early, who opens one, how deposits queue for one vault, and whether rings by reference are worth the locked ADA.
6. **The wallet's side.** The derivation, a sampler that doesn't leak, and what the signing adds to the WebAssembly module.
7. **Where the money lands.** The payout's register is B2's question. The fee and the collateral are still Ed25519 (C1).
8. **Review.** It's a new protocol, so it gets the bar Messages got: a specification, a model where one applies, and independent review before mainnet.

## Sources

**Read in full:**
- Lovejoin's contracts and Sigmajoin's paper, in `_reference/Lovejoin`
- [Obscura-PQ](https://arxiv.org/abs/2608.22645)
- [CIRG's statement](https://cirg.org/statements/1/), [Cloudflare](https://blog.cloudflare.com/pq-is-still-safe/) and [Valsorda](https://words.filippo.io/nsa-advisory/) on the November 2026 lattice result
- [CIPs PR #1300](https://github.com/cardano-foundation/CIPs/pull/1300)
- mainnet's cost model, from the wallet's fixture
- from `seedelf-platform/_reference/papers/`, the parts [pool-by-hand.md](pool-by-hand.md#sources) lists: [DualRing](https://eprint.iacr.org/2021/1213), the [2026 DualRing](https://link.springer.com/article/10.1007/s10207-026-01273-7), the [2024 linkable dual-ring paper](https://www.mdpi.com/2410-387X/8/4/48), and [Short, invertible elements in partially splitting cyclotomic rings](https://eprint.iacr.org/2017/523)

**In the papers folder, not read yet:**
- [Efficient Updatable Public-Key Encryption from Lattices](https://eprint.iacr.org/2023/1400), ASIACRYPT 2023: what this page says of it is from its abstract

**Abstracts and search results only** (the publishers refused automated reads, so check these against the papers):
- [Lattice-Based Zero-Knowledge Proofs and Applications](https://eprint.iacr.org/2022/284), CRYPTO 2022
- [Möbius](https://petsymposium.org/popets/2018/popets-2018-0015.php), PoPETs 2018
- [Gandalf](https://eprint.iacr.org/2024/890), [Raptor](https://eprint.iacr.org/2018/857), [SMILE](https://eprint.iacr.org/2021/564), [Calamari and Falafl](https://eprint.iacr.org/2020/646), [DualRing-PRF](https://eprint.iacr.org/2024/985), [PegaRing](https://eprint.iacr.org/2025/1841)

**Ours, to check:**
- that a re-randomizable key needs a public-key assumption
- the estimates of key sizes for both ways of re-randomizing
- the cheating proof, its other divisors, and what it costs each side
- the four conditions on a pool's signature, and the arguments for them
- that a tag added the plain way to one answer a ring is broken, and the repair
- every step count
