# The pool, by hand

[lovejoin.md](lovejoin.md) says a batch pool is what could replace Lovejoin's mixes. This page is that pool worked through step by step, small enough to check on paper: first on the curve, where every step is familiar, then on a lattice.

**It's a derivation to check, not a specification.** Nothing here is built, no parameter is chosen, and no cost was measured. Each part says whose it is:

- **Textbook:** in a paper read in full for this page ([Sources](#sources)).
- **Ours:** worked out here. It needs an independent check, and the pen-and-paper exercises are the first one.

The toy numbers were computed off chain and can be redone by hand.

## 1. From a mix to a pool

| | A mix, today | A pool |
|---|---|---|
| Your key | a pair (a, b = a^x) that strangers re-randomize | a key nobody touches after you post it |
| One step | N boxes in, N boxes out, shuffled | join a batch, later leave it |
| The proof | "this output is one of those inputs, re-randomized" | "I hold one of this batch's M keys" |
| Never twice | a box is spent once: the ledger sees to it | a *tag* shown at leaving, which a key can make only one of |
| Who is online | the mixer, alone | the one joining or leaving, alone |

So a pool needs three things: **a key**, **a tag**, and **a proof of one-of-M**. The proof has the shape `sigma_or.ak` already has, an OR over members, with a plainer statement in each branch.

## 2. The pool on the curve first

Nothing here is post-quantum. It's the same pool with keys you can already compute, so that the lattice is the only new thing later.

Take G1 with generator g, and a hash T(·) from 32 bytes to a point of G1 whose logarithm nobody knows.

- **Join.** Pick a secret x and 32 random bytes I, the tag. Post the key P = g^x · T(I).
- **Leave.** Show I. Anyone can now compute, for every member i, the *shifted key* Q_i = P_i / T(I). Yours is Q = g^x. For the others, Q_i is a point nobody knows the logarithm of. Prove you know the logarithm of one Q_i, without saying which.
- **The proof** is Schnorr inside an OR, as in a mix.
  - Your branch: pick r, set R = g^r.
  - Every other branch i: pick c_i and z_i, set R_i = g^(z_i) · Q_i^(−c_i).
  - c = H(message, I, R_1 … R_M). Your challenge is c less the others'. Your answer is z = r + c·x.
  - The contract checks g^(z_i) = R_i · Q_i^(c_i) for every member, and that the challenges sum to c.
- **The contract keeps the tags** it has seen, and refuses one twice.

**One key, one tag** (ours; check it). Suppose you could leave on the same key P with two tags I ≠ I′. Then you know x and x′ with P = g^x · T(I) = g^(x′) · T(I′), so T(I′)/T(I) = g^(x − x′). That is a logarithm between two hash points, which nobody can know.

**Why this tag and not Lovejoin's kind.** A box today carries the same secret on two bases, b = a^x, and a tag could be made that way too: I = h^x with a proof that P and I share x. That works on the curve. [Section 9](#9-the-other-tag) says why the shift is the one carried over.

## 3. The lattice in one page

- **R** is the polynomials with whole-number coefficients, where X^n = −1. **R_q** is the same with coefficients mod q.
- **Small** means every coefficient is small, counted from the middle: mod 101, the number 100 is −1.
- **A key.** A public matrix A = [A′ | 1] over R_q, the same for everyone. A secret vector s with small coefficients. The key is t = A·s.

A toy to compute with: n = 2 and q = 101, so X² = −1. One row: A = [a | 1] with a = 37 + 12X. Secret s = (s₁, s₂) = (1 − X, X).

```
t = a·s₁ + s₂ = (37 + 12X)(1 − X) + X
  = 37 − 37X + 12X − 12X² + X
  = 49 − 24X
```

What replaces what:

| The curve | The lattice |
|---|---|
| g^x | A·s |
| x is any number | **s must be small** |
| finding x from g^x is hard | finding a small s from A·s is hard, and A·s looks random (Module-LWE) |
| | finding a small v ≠ 0 with A·v = 0 is hard (Module-SIS) |

"s must be small" is the whole difference. Without it, s is found by solving linear equations. Everything odd below comes from keeping things small.

At real sizes n is 256, q is 2^23 to 2^26 and A has 3 to 7 rows, so a key is 1.3 to 2.9 KB where a G1 point is 48 bytes.

## 4. Schnorr on the lattice

Textbook: it's what ML-DSA signs with, and DualRing-LB's Algorithm 6.

| | The curve | The lattice |
|---|---|---|
| Commit | r, R = g^r | y with coefficients up to γ, w = A·y |
| Challenge | a number c | a small polynomial c |
| Answer | z = r + c·x | z = y + c·s |
| Check | g^z = R · P^c | A·z − c·t = w, **and z is small** |

In the toy, take γ = 20 and y = (14 − 9X, −17 + 6X).

```
w = a·y₁ + y₂ = (37 + 12X)(14 − 9X) + (−17 + 6X) = 3 + 43X       (mod 101)

challenge c = 1 + X
c·s₁ = (1 + X)(1 − X) = 2          c·s₂ = (1 + X)·X = −1 + X
z₁ = y₁ + c·s₁ = 16 − 9X           z₂ = y₂ + c·s₂ = −18 + 7X

check: a·z₁ + z₂ − c·t = 3 + 43X = w
```

### The answer leaks, so some answers are thrown away

On the curve r is uniform over the whole group, so z = r + c·x says nothing about x. Here y can't be uniform over everything, because z has to stay small. So each coefficient of z is uniform over a window that the secret has shifted, and enough answers would show the shift.

The fix: let β be the most a coefficient of c·s can be (2 in the toy). **Publish z only if every coefficient is within γ − β. Otherwise throw it away and start again with a new y.**

Check it with one coefficient. y is uniform on −20 … 20, and the secret shifts it by some v between −2 and 2. For any target between −18 and 18, exactly one y gives it, whatever v is. So a published z is uniform on −18 … 18 and carries nothing of s.

- In the toy, z₂'s −18 is on the edge and is kept. Had y₁ been 19 + 3X, z₁ would be 21 + 3X: thrown away.
- At real sizes γ is chosen so an answer is kept about one time in three (DualRing-LB: 2.72 tries on average).
- **A thrown-away z is never shown, and a y is never used twice.** It's the nonce rule Schnorr has, with one more way to break it.

### What the proof proves

Two answers to the same w, for challenges c ≠ c′, give A·(z − z′) = (c − c′)·t.

On the curve the next step is to divide, and out comes x itself. Here division doesn't keep things small. What's shown is only:

> someone knows a small vector u and a small polynomial d ≠ 0 with **A·u = d·t**.

That's the *relaxed* statement. It's weaker than "knows a small s with A·s = t". In the toy, c′ = X gives z′ = (15 − 8X, −18 + 6X), so u = (1 − X, X) and d = 1: an honest prover's u is its s. A dishonest one's needn't be.

For a mix the gap was fatal: a mixer could re-key a stranger's box with a d of its own choosing ([lovejoin.md](lovejoin.md#the-proof-isnt-exact)). Section 6 is why it isn't here.

## 5. The key and the tag

T(I) is now a hash from 32 bytes to a value shaped like a key: one element of R_q for each row of A.

- **Join.** Pick a small s and 32 random bytes I. Post P = A·s + T(I).
- **Leave.** Show I. The shifted keys are Q_i = P_i − T(I). Yours is A·s. Prove you know a small preimage of one Q_i.

In the toy, say T(I) = 50 + 77X. Then P = 49 − 24X + 50 + 77X = 99 + 53X, and P − T(I) is t again.

**What it hides.** A·s looks random, so after the shift your Q looks like the others' Q_i, which are random. Showing I doesn't point at a key.

## 6. Why the relaxed proof is enough here

Ours, all four. They're the heart of the page, so they're the ones to check hardest.

**(a) Nobody leaves on your key.** Your key is P = A·s + T(I). A·s looks random, so for any tag I′ a forger shows, P − T(I′) looks random too. A proof on it means the forger knows small u and d with A·u = d·(P − T(I′)). Then (u, −d) is a small vector that [A | P − T(I′)] sends to 0: a Module-SIS answer for a random matrix.

**(b) One key, one tag.** Suppose someone leaves twice on the same key P_j, with tags I ≠ I′. The two proofs give

```
A·u  = d ·(P_j − T(I))
A·u′ = d′·(P_j − T(I′))
```

Multiply the first by d′ and the second by d, and subtract. P_j drops out:

```
A·(d′·u − d·u′) = d·d′·(T(I′) − T(I))
```

So (d′·u − d·u′, −d·d′) is a smallish vector that [A | T(I′) − T(I)] sends to 0. T's values are hash outputs, so that is Module-SIS again. P_j was never assumed honest: this holds for a key an attacker made any way it liked.

**(c) What (b) needs.**

- **d·d′ must not be 0.** In R_q two non-zero elements can multiply to 0. They can't if every small element has an inverse, and a prime q ≡ 5 (mod 8) gives that for every element with coefficients below √(q/2) (Lyubashevsky and Seiler, Corollary 1.2). In the toy q = 101 is such a prime: every non-zero a + bX with coefficients from −7 to 7 has an inverse, and the first that doesn't is 1 + 10X, since 1² + 10² = 101.
- **Room in q.** The vector in (b) is a product of two small things, so it's bigger than anything a plain signature's proof meets. q has to leave room for it. That means a larger q than ML-DSA's, or a tighter argument. Open.

**(d) A batch must be sealed before anyone leaves.** A tag is shown when its owner leaves. If the batch still took deposits, an attacker watching the mempool could join with a key built on *that* tag, P′ = A·s′ + T(I), and leave first. The owner's tag would be used, and its money stuck. So: no leaving until the batch is sealed, no joining after. Then every key is fixed before any tag is seen.

What isn't needed: nothing is asked of a key at joining. A malformed key is a deposit nobody can take back out, as with a payment to a wrong address. It can't hurt another member, because nobody's proof depends on any key but their own.

## 7. One of M, with an answer for each member

Textbook as a method (Cramer, Damgård and Schoenmakers; it's `sigma_or.ak`'s). A challenge is 256 bits, read as a polynomial with coefficients 0 and 1. Challenges combine by XOR.

```
Sign, as member π with secret s and tag I, over message m:
  Q_i = P_i − T(I)                          for every member
  for every i ≠ π:  pick c_i at random, and z_i uniform within the bound
                    w_i = A·z_i − c_i·Q_i
  pick y,  w_π = A·y
  c   = H(m, I, P_1 … P_M, w_1 … w_M)
  c_π = c XOR every other c_i
  z_π = y + c_π·s                           outside the bound? start again
  output  I, (c_1, z_1) … (c_M, z_M)

Verify:
  every z_i is within the bound
  w_i = A·z_i − c_i·Q_i                     for every member
  c_1 XOR … XOR c_M = H(m, I, P_1 … P_M, w_1 … w_M)
```

- **It's right:** A·z_π − c_π·Q_π = A·y + c_π·(A·s − Q_π) = A·y.
- **It hides π:** every branch shows a uniform z and a uniform c. The real one does because of the throwing away.
- **It's sound:** two signatures on the same w's with different hashes differ in some member's challenge, c_j ≠ c_j′. That member's two answers give A·(z_j − z_j′) = (c_j − c_j′)·Q_j: the relaxed statement about **one** key. Section 6 takes it from there. Two different challenges differ by a polynomial with coefficients −1, 0, 1, which is small and not 0.

**The cost is M answers,** each 2.3 to 2.9 KB. That's a ring of 3 or 4 in a transaction ([section 11](#11-sizes-and-cost)).

## 8. One answer for the whole ring

Textbook as a ring signature: this is DualRing. The tag and what follows are ours.

Add up section 7's checks: w_1 + … + w_M = A·(z_1 + … + z_M) − Σ c_i·Q_i. If the hash takes only the sum W, the contract needs only one z.

```
Sign:    for every i ≠ π: pick c_i
         pick y,  W = A·y − Σ_(i≠π) c_i·Q_i
         c_π from the hash of W and the other c_i,  z = y + c_π·s
         output  I, c_1 … c_M, z
Verify:  z within the bound,  W = A·z − Σ c_i·Q_i,  the challenges combine to H(…, W)
```

One answer and 24 to 32 bytes a member: a ring of 32 is 3.2 to 4.6 KB, where section 7's would be over 70 KB.

### The catch: it proves less

Two signatures on the same W give A·(z − z′) = Σ (c_i − c_i′)·Q_i. That's a statement about a *mix* of the ring's keys, not about one. For a plain ring signature that's fine, and it's all DualRing claims. With a tag it isn't.

**Exercise, on the curve** (ours). Use the tag of Lovejoin's kind, I = h^x. The checks are R = g^z · P_1^(c_1) · P_2^(c_2) and R′ = h^z · I^(c_1 + c_2), with c_1 + c_2 = c from the hash. Work in the subgroup of order 11 mod 23 with g = 2 and h = 3.

- You hold two keys: x_1 = 3 (P_1 = 8) and x_2 = 7 (P_2 = 13). Their honest tags are 3³ = 4 and 3⁷ = 2.
- Pick any other tag you like: t = 9, I = 3⁹ = 18.
- Commit R = g⁴ = 16 and R′ = h² = 9. Say the hash gives c = 6.
- Solve z + c·t = 2 and z + c_1·x_1 + c_2·x_2 = 4 with c_1 + c_2 = 6, all mod 11: **z = 3, c_1 = 2, c_2 = 4**.
- Check: 2³ · 8² · 13⁴ = 16 and 3³ · 18⁶ = 9. It verifies, under a tag neither key owns.

Three equations, three unknowns: it always solves when x_1 ≠ x_2. **Whoever holds two keys in a ring can leave under any tag, as often as it likes.** On a toy instance 40 of 40 such tags verified.

**The same on the lattice** (ours).

- DualRing-LB as first published takes challenges with coefficients −1, 0, 1 that sum *mod 3* to the hash. Add a tag I = B·s the plain way. Then two keys s_1 and s_2 sign under the tag of (s_1 + s_2)/2: set c_1 = c_2. On a toy ring, 20 of 20 verified.
- Challenges sent as raw bits that XOR to the hash fall as well: three keys with s_3 = 2·s_2 − s_1 sign under the tag of 2·s_1 − s_2. 20 of 20.
- A published linkable form ([the 2024 paper](https://www.mdpi.com/2410-387X/8/4/48)) adds its tag this way with mod-3 challenges. By our reading the first trick applies to it. We didn't build that scheme.

Each trick picks the challenges *after* the hash, so that the key's equation and the tag's agree.

### The repair, and what it still owes

Take the choice away: a member's challenge is itself a hash, c_i = G(e_i), of 32 bytes e_i, and the e_i XOR to the transcript hash. Now whichever e_i is fixed last gets a challenge nobody picked, with everything else already fixed. Answering it is plain Schnorr on that one key, and section 6 applies.

- **It works:** the toy signs and verifies, with the shift tag.
- **It isn't proven.** A signer can prepare many strings ahead and choose among the combinations that XOR right. We estimate that can't steer anything for rings to 64, since the conditions an attack needs are met by chance about once in q^(n·rows) tries. That's an estimate, not a proof, and this is the kind of gap that has broken schemes before.
- **Until it's proven, section 7's shape is the one to build on.**

## 9. The other tag

Lovejoin's kind, on the lattice: I = B·s for a second public row B, with the proof showing that P and I share s.

| | The shift, P = A·s + T(I) | A second row, I = B·s |
|---|---|---|
| Tag size | 32 bytes | about 740 bytes |
| The proof | nothing added | one more equation in every branch, and it must be **exact**: no rounded-off bits, or a tag has neighbours that also verify |
| Seal before leaving | required (6d) | not needed: a tag can't be copied into a key |
| One key, one tag | 6b | the same argument, on the two equations |

Both work with section 7. The shift is smaller and has less to get wrong. The idea is linkable [Raptor](https://eprint.iacr.org/2018/857)'s: there a member's key is masked by the hash of a one-time signature's public key, and that public key is the tag.

## 10. In UTxO terms

Ours: a sketch.

**What sits on chain**

- **The matrix A**, once, in reference UTxOs, stored ready to multiply ([lattice-arithmetic.md](lattice-arithmetic.md)). It's about 20 KB, so it's split over two or more.
- **A vault** for each batch: one UTxO holding the batch's NFT and one amount for each member who hasn't left. Its datum: the amount, the batch's size M, a deadline, the hash of each member's key in order, and the tags used.
- **A key UTxO** for each member: the key, ready to multiply, and where to send back the ADA that holds it.

**The transactions**

| | Spends | Makes | The script checks |
|---|---|---|---|
| Open | | an empty vault and its NFT | the datum is a fresh batch |
| Join | the vault | the vault with one more amount and one more key hash, and the key UTxO | not sealed. The key is the right length with every coefficient below q. Its hash is what was appended. Nothing else changed |
| Leave | the vault, with the key UTxOs and A as reference inputs | the vault with one amount less and one more tag, and the payout | sealed. The keys match the datum's hashes. The tag is new. The signature verifies |
| Close | the empty vault and its key UTxOs | each member's held ADA, sent back | every member has left. The NFT is burned |

- **Sealed** means the batch has M keys, or the deadline has passed. A batch that never fills seals with the members it has, so nothing is stuck. A member who doesn't like the ring it got leaves and joins another.
- **The message the signature covers** is the batch, the tag and the transaction's outputs. Nobody who sees it in the mempool can pay it elsewhere, and that holds against someone who can forge the Ed25519 signature that pays the fee.
- **The fee** comes out of the amount, and the collateral comes from elsewhere, as for a withdrawal today.
- **One at a time.** Joining and leaving spend the vault, so a batch takes one of either a block. Several batches can be open.
- **Depth is rounds.** A payout can be a join of another batch.

**What the UTxO model gives for free.** The vault is the tag list and the ring at once, and the ledger makes its updates happen in order: there's no separate used-tag store to keep in step, as Obscura-PQ needs on Algorand. Reference inputs let a ring's keys be read without being carried.

## 11. Sizes and cost

Estimates. The byte counts are the papers' own; the steps are [lattice-arithmetic.md](lattice-arithmetic.md)'s count of builtin calls. Nothing was measured.

| | An answer for each member (7) | One answer for the ring (8) |
|---|---|---|
| Safety argument | by hand, in sections 6 and 7 | not proven |
| Signature | 2.3 to 2.9 KB a member | 2.4 to 3.8 KB, plus 24 to 32 bytes a member |
| Steps | 1.5 to 1.8 billion a member | about 2 billion, plus 0.02 to 0.06 billion a member |
| Ring in one transaction | **3 or 4** | **32 to 64** |
| A leave | about 10 KB, 6 to 7 billion steps, about 1.4 ₳ | about 5 KB, 3 to 5 billion steps, about 1 ₳ |
| A join | about 0.4 ₳, and 6 to 12 ₳ held with the key until the batch closes | the same |

- Published sizes for one answer: DualRing-LB, 4,536 bytes + 26 a member with 2,912-byte keys; its optimized form, 3,829 + 24 a member; the 2026 version on ML-DSA's parameters, 2,388 + 32 a member with 1,280-byte keys. None has a tag, and none was sized for 6c's room in q.
- **Against today:** a three-wide mix is 5.8 billion steps, 2.9 KB and 0.84 ₳. A ring of 3 or 4 a round is about what a mix gives a step, at a higher fee, and with a wait for the batch to fill where a mix finds boxes already there.

## 12. To work through, in order

1. Section 2's "one key, one tag", on the curve.
2. Section 3's key and section 4's check, with the toy numbers. Then pick your own y and c.
3. The one-coefficient argument for throwing answers away.
4. 6b with letters, then ask what goes wrong if d·d′ = 0. Find two small elements of the toy ring that multiply to 0 once coefficients up to 10 are allowed.
5. Section 7: that a signature verifies, and that two of them pin one member.
6. Section 8's exercise. Then check that c_1 = c_2 gives two keys the tag of (s_1 + s_2)/2 when challenges sum mod 3.
7. 6d: write out the attack on an unsealed batch.

## Still open

1. **A proof for section 8,** or an attack on it. It decides whether the ring is 4 or 64.
2. **Parameters:** n, the ranks and a q with room for 6c, from a lattice estimator, with a security level.
3. **A smaller answer for section 7.** Dropping low bits as ML-DSA does is assumed in the sizes above. A leaner proof on NTRU-style keys might double the ring: not looked at.
4. **The measured cost** of one branch, in Aiken on preprod.
5. **The batch's rules:** its size, its deadline, who opens one, and what a key UTxO should cost to hold.
6. **Independent review** of sections 6 to 8 before anything is built on them.

## Sources

**Read for this page** (in `seedelf-platform/_reference/papers/`):

- [DualRing](https://eprint.iacr.org/2021/1213) (Yuen, Esgin, Liu, Au, Ding): its construction (section 5), its lattice form and sizes (section 7) and the optimized form (appendix D)
- [Quantum-safe DualRing with shorter signature and public key](https://link.springer.com/article/10.1007/s10207-026-01273-7) (2026): its review of DualRing-LB and its size tables
- [The 2024 linkable dual-ring paper](https://www.mdpi.com/2410-387X/8/4/48): its construction, which is identity-based with a key authority
- [Short, invertible elements in partially splitting cyclotomic rings](https://eprint.iacr.org/2017/523) (Lyubashevsky, Seiler): the introduction and Corollary 1.2
- Lovejoin's `sigma_or.ak`

**Ours, to check:** the shift tag as used here, section 6's four points, the tricks in section 8 and its repair, section 10's layout, and every size and step count that isn't a paper's.
