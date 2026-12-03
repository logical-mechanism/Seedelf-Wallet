# Seedelf without curves

This is the research spike [post-quantum.md](../post-quantum.md) lists as B2, with B1 inside it: can a Seedelf be paid privately and spent once 256-bit elliptic curves can't be trusted? It comes before the pool in [lovejoin.md](lovejoin.md) is taken further, because a pool pays out to a Seedelf and a Seedelf spend is one branch of the pool's proof.

**Research only.** Nothing here is built, no parameter is chosen, and no cost was measured on chain: one signature check was run in Plutus V3's evaluator, off chain. Each part says whose it is: **textbook** (in a paper or standard read for this page), or **ours** (worked out here, to be checked). The toy numbers can be redone by hand.

## The answer

- **It can be done, and it's published with proofs** (Spirit, CCS 2023). The owner's register holds two keys: one to find payments, one to spend. A payer shares a secret with the first, and shifts the second by a hidden amount made from that secret. Only the owner can find the result, and only the owner can spend it.
- **The spend is the lattice Schnorr of [pool-by-hand.md](pool-by-hand.md#4-schnorr-on-the-lattice),** alone: no OR and no tag.
- **Plutus V3 can check it today.** A scratch verifier checked a real signature in Aiken's evaluator in 2.25 billion steps, 22% of a transaction ([lattice-arithmetic.md](lattice-arithmetic.md#measured)). So a spend of up to four inputs, each with its own signature, fits now, with no change to Cardano.
- **Nothing in it proves less than it needs to.** A payer who makes a bad key spoils its own payment, as with a wrong address. Nobody re-keys anyone else's money.
- **The cost is size.** A key is 1.3 to 2.9 KB where a register is 96 bytes today. Either an output holds more ADA, or a spend takes fewer inputs. That's a product choice, in [Where the key sits](#where-the-key-sits).
- **Two things change in kind.** Finding and spending become separate keys, so a wallet could watch without being able to spend. And the proof must cover the transaction's outputs itself: today's one-time signing key no longer protects it.

## What a Seedelf does today

From the deployed `wallet.ak`.

- **The register** is (g, u = g^x): 96 bytes, public, in the Seedelf token's datum.
- **Pay:** pick d, and put (g^d, u^d) in the output's datum.
- **Find:** try every datum at the wallet script: is (g′)^x = u′?
- **Spend:** Schnorr on the new base, z = r + c·x, with a one-time signing key's hash inside the challenge. The transaction must be signed by that key, which ties the proof to this transaction.

What has to survive:

1. Anyone can pay from the register alone, with the owner offline.
2. Nobody links a payment to the register, or to another payment.
3. The payer can't spend what it paid.
4. A wallet spends many of its UTxOs in one transaction.

## Two ways to hide a key, on the curve

Both work on the curve. Only the second carries over well.

| | Multiplied (what Seedelf does) | Added (what Monero does) |
|---|---|---|
| The owner has | x, with (g, u = g^x) | a find key v with V = g^v, and a spend key x with P = g^x |
| Pay | (g^d, u^d) | pick r, publish R = g^r, share K = V^r, pay to P′ = P · g^(H(K)) |
| Find | (g′)^x = u′ | K = R^v, then compare P · g^(H(K)) with the datum |
| Spend with | x | x + H(K) |
| The payer knows | d, which opens nothing | H(K), which is only half the secret |

**Check on paper:** in the added form, the payer knows H(K) and P′ but would need x to spend. An observer sees R and P′, and linking P′ to P means telling g^(H(K)) from random.

## The same two ways, on a lattice

Notation as in [pool-by-hand.md](pool-by-hand.md#3-the-lattice-in-one-page): R_q, small, a public matrix A that everyone shares, a key t = A·s with s small.

### Added: share a secret, shift the key

- **The register:** a find key V, which is an ML-KEM public key, and a spend key t = A·s.
- **Pay:** run ML-KEM against V. That gives a ciphertext ct for the owner and a shared secret K. Hash K to a small vector ρ. The payment's key is **P′ = t + A·ρ**. The ciphertext travels with the payment.
- **Find:** open ct with the find secret to get K, make ρ, and compare t + A·ρ with what the output holds. It matches exactly or it isn't yours.
- **Spend with** s + ρ, which is small because both parts are.

In the toy ring (n = 2, q = 101, A = [37 + 12X | 1], s = (1 − X, X), t = 49 − 24X), say K hashes to ρ = (X, 1):

```
A·ρ = (37 + 12X)·X + 1 = −11 + 37X
P′  = t + A·ρ = 38 + 13X
s + ρ = (1, 1 + X)             check: (37 + 12X)·1 + (1 + X) = 38 + 13X
```

- **The payer can't spend:** it knows ρ, and a small preimage of P′ would give it one of t.
- **Nobody links P′ to t:** A·ρ looks random (Module-LWE), so P′ does, and the ciphertext mustn't show whose key it was made for.
- **Textbook.** This is [Spirit](https://eprint.iacr.org/2023/1148) (Pu, Thyagarajan, Döttling, Hanzlik, CCS 2023), figure 8: the register is (t, a Kyber key), a payment's key is t + A·s′₁ + s′₂ rounded as Dilithium rounds a key, with the small s′ expanded from the shared secret, and the spend is a Dilithium signature that Dilithium's own verifier checks. It proves that nobody forges and nobody links, in the random-oracle model, as long as no one-time secret leaks ([below](#the-spend)).
- **Around it:** adding a hashed small vector to a Dilithium key is *key blinding* ([Eaton, Stebila, Stracovsky 2021](https://eprint.iacr.org/2021/963)), and Kyber plus this shift is also [Mikić, Srbakoski, Praška 2025](https://arxiv.org/abs/2501.13733), which gives no spending scheme and no proofs.
- **Spirit calls the find key a tracking key** and defines handing it to a server that watches for you. It also asks more of the encryption than hiding the secret: a ciphertext mustn't show whose key it was made for, even to someone who can test guesses. It uses Kyber "with slight modification" for that. Whether ML-KEM as standardized needs the change is unchecked here.

### Multiplied: an encryption of zero

The direct translation of (g^d, u^d). Ours, as worked out here.

- **The register** is an encryption key: (A, b = A·s + e).
- **Pay:** encrypt zero under it. u = Aᵀ·r + e₁ and v = bᵀ·r + e₂, with r, e₁, e₂ small. The datum is (u, v).
- **Find:** v − sᵀ·u is small exactly when the datum was made for you.
- **Spend:** prove you know a small s that makes v − sᵀ·u small.

It needs no ciphertext, and one secret opens everything, as today. It loses on three counts:

- **Size.** The datum is one polynomial more than a key, and can't be rounded down, because the proof is about the exact pair.
- **Noise.** What's left after v − sᵀ·u is about a hundred times a fresh key's noise, and the proof has to hide it. That pushes q up.
- **Look-alikes.** The pair (0, anything small) passes *every* owner's test, and anyone can spend it. A wallet would show money that its payer can take back. Today's rule against the identity point is the same hazard, and here it needs a rule that's harder to state.

### What else was looked at

| | Verdict |
|---|---|
| ML-KEM to find, and a hash lock naming the owner's signing key to spend (post-quantum.md's second candidate) | Works with standard parts only. But every spend shows the owner's key, so spends link to the Seedelf. That gives up most of what a Seedelf is for |
| Hash-based one-time signatures alone (B1) | They can't be shifted or re-randomized, so a payer can't make a key for someone else. Fine for a public account: 2,144 bytes and up to 1,005 hash calls a signature, an estimated 0.2 to 0.4 billion steps |
| A hash-based zero-knowledge proof | Tens of KB. No |
| Monero | Carrot, and the Jamtis draft after it, protect past payments' privacy against a later quantum computer. They don't aim to stop it spending. From search results only |
| Ethereum | A draft (ERC-8441) announces payments with ML-KEM beside the curve and keeps spending on the curve. From a search result only |

**So: the added form.**

## The spend

One input is plain lattice Schnorr on P′ with the secret s + ρ:

```
commit     y,  w = A·y
challenge  c = H(message, P′, w)
answer     z = y + c·(s + ρ)          too big? start again with a new y
check      z is small, and A·z − c·P′ = w
```

In the toy, with y = (14 − 9X, −15 + 6X) and c = 1 + X:

```
w  = 5 + 43X
c·(s + ρ) = (1 + X, 2X)
z  = (15 − 8X, −15 + 8X)
check: (37 + 12X)(15 − 8X) + (−15 + 8X) − (1 + X)(38 + 13X) = 5 + 43X
```

- **The secret is twice the size of a fresh one,** so answers are thrown away more often. Had y₂ been −17 + 6X as in the pool page, z₂ would be −17 + 8X: over the bound of 16, and thrown away. At ML-DSA-44's bounds, Spirit's formula gives about 18 tries a signature in place of 4 (our arithmetic), or the bounds are doubled, which changes the parameters.
- **If a one-time secret ever leaks to the payer who made its shift, the payer has s:** it subtracts ρ. Spirit says so, and its repair has the one-time key sign a fresh ordinary key that signs the message, at 4.1 to 6.4 KB a signature. A proof doesn't leak a secret, so this is about a broken sampler or a stolen device. Today's x is the same kind of single secret.
- **The key goes into the challenge.** Many keys share one s, and payers know the shifts between them. The key-blinding paper hashes the public key into c for this reason.
- **What a payer learns from a spend:** nothing of s. It knows ρ and can subtract c·ρ from z, which leaves y + c·s: uniform over a window it could already work out.
- **The relaxed proof is enough,** by [pool-by-hand.md](pool-by-hand.md#6-why-the-relaxed-proof-is-enough-here)'s point (a): a proof on P′ without s gives a small vector that [A | P′] sends to 0.

### What the proof signs

Today the challenge holds a one-time Ed25519 key's hash, and that key's signature covers the transaction. Someone who can forge Ed25519 could take a proof from the mempool and sign a different transaction around it.

So the message is **the transaction's outputs and the inputs being spent**, read from the script's context. It can't be the transaction's ID, which commits to the redeemer the proof sits in. With that, the only Ed25519 left in a spend is the collateral's signature, and that risks the collateral alone.

### Many inputs, one proof

Ours. Every key of an owner is over the same A, so their secrets add.

- Give each input a weight γᵢ, a small polynomial hashed from **the whole list** of keys and the message.
- Prove once, for the combined key T = Σ γᵢ·P′ᵢ, with the secret Σ γᵢ·(s + ρᵢ).
- One script run checks it for the whole transaction, as `mix_logic` does for a mix today, and each input only checks that it ran.
- **It isn't free.** The combined secret is far bigger than one secret: up to the number of inputs times the weight's size. The answer has to hide it, so the bounds and q grow, and with them the signature and the keys. That parameter set isn't sized. Until it is, a signature for each input is the measured way: four inputs a transaction.

**Exercise: why the weights.** Without them, T = P′₁ + P′₂. You want a stranger's P′₂. Put a datum on chain with P′₁ = A·s₁ − P′₂. Then T = A·s₁, and you can prove it. With hashed weights the made-up key would have to be chosen after the hash that depends on it. On a toy ring the unweighted theft verified, and the same proof failed with weights. Hashing each key alone isn't enough: the weights must depend on every key in the list.

## In UTxO terms

- **The Seedelf token's datum** is the register: the find key (800 or 1,184 bytes for ML-KEM-512 or 768) and the spend key (1.3 to 2.9 KB). It's made once.
- **A payment** is an output at the wallet script with the payment's key, or its hash, in the datum. The ciphertext (768 or 1,088 bytes) goes in the datum or in the transaction's metadata.
- **Finding** needs the ciphertexts. In the datum they're in the UTxO set. In metadata they cost a fee and lock nothing, and the wallet reads them from the transaction that paid.
- **A spend** runs one proof for all of the wallet's inputs.
- **Change** is a payment to yourself: a fresh shift from the register, never a shift of a shifted key.

### Where the key sits

Estimates, from mainnet's 4,310 lovelace a byte, the standards' sizes and [lattice-arithmetic.md](lattice-arithmetic.md)'s step counts. The ciphertext is taken as metadata.

| | The whole key in the datum | ML-DSA's rounded key in the datum | A hash in the datum |
|---|---|---|---|
| Datum | 2,944 bytes | about 1,300 bytes | 32 bytes |
| An output must hold | about 14 ₳ | about 7 ₳ | about what it does today |
| A spend carries | a signature for each input, 2.3 KB each | a signature for each input, about 2.5 KB each | each input's key and a signature |
| Inputs a transaction | 4 with a signature each, measured: 2.25 billion steps and 2.3 KB each. More only with one proof for all, which needs bigger parameters | 4 or 5 by size. Not measured: its hints add steps | about 4 |
| If Cardano adds ML-DSA verification ([CIPs PR #1300](https://github.com/cardano-foundation/CIPs/pull/1300)) | no help | one builtin call an input: Spirit's keys verify with the standard verifier | no help |

- The ADA an output must hold isn't a fee: it's the payment's own floor, and it comes back when the output is spent. It decides the smallest payment and what a token costs to hold.
- The middle column is Spirit as published: its table gives 2.08 KB for a one-time key, which by our count is the rounded key and a Kyber-512 ciphertext together, and 2.54 KB for a signature.
- A script could accept more than one of these, and let the payer choose.

## What it hides, against today

| | Today | The added form |
|---|---|---|
| Linking a payment to its Seedelf | DDH in G1 | Module-LWE, twice: the shift, and ML-KEM |
| Spending without the secret | discrete log | Module-SIS |
| The payer | knows its own payment, and sees it spent | the same |
| Inputs spent together | linked | linked |
| Who can find payments | whoever can spend | **the find key alone.** It can be held apart from the spend key |
| If the assumption falls later | every past payment links to its Seedelf | the same |

## How it connects to the pool

- **The spend proof is one branch of the pool's.** The script arithmetic, the wallet's sampler and the throw-away rule are built and measured once.
- **A leave pays a Seedelf output.** With a hash in the datum that costs the leave 32 bytes. With a key in the datum it costs 1.3 to 2.9 KB of the room the ring's signature needs.
- **They needn't share a modulus.** A pool key and a Seedelf key never meet in an equation. Seedelf could use ML-DSA's own ring, which a future builtin would verify. The pool needs q ≡ 5 (mod 8) and a larger q for its tags.
- **No Seedelf secret enters the pool.** A pool key is a one-time key of its own.

## Build it now, or wait for Cardano

**The owner's call (2026-12-03): wait and see what Cardano does.** Nothing is built on this page's design for now. What follows is what each path is, so the choice can be made again when Cardano moves.

The two paths can share the same keys.

- **Now, with what Plutus V3 has.** The script does the arithmetic itself, as measured. It can't be standard ML-DSA: that hashes with SHAKE, and Plutus has no SHAKE builtin. So the signature is ours in its hashing and its rounding, on ML-DSA's ring and sizes.
- **Later, if Cardano adds ML-DSA verification** ([CIPs PR #1300](https://github.com/cardano-foundation/CIPs/pull/1300)). One builtin call an input would replace 2.25 billion steps. It would check standard signatures, so it's a second way to spend, in a later script.
- **What keeps both open:** make the key a standard one. The matrix is ML-DSA's own, expanded off chain and stored for the script, and a payment's key is the whole t, from which the standard's rounded key follows. Then today's script and a later builtin spend the same outputs.

## To work through, in order

1. The added form on the curve: who knows what, and why the payer can't spend.
2. The toy payment: A·ρ, P′, and that s + ρ opens it.
3. The toy spend, then again with y₂ = −17 + 6X to see an answer thrown away.
4. Why a payer learns nothing of s from z.
5. The weights exercise.
6. The look-alike in the multiplied form: check that (0, v) with v small passes every owner's test, and write its proof.

## Still open

1. **Read Spirit's proofs** (its appendix F), and check that they cover a message that is the transaction's outputs and inputs.
2. **Parameters:** ML-DSA's own with more tries, or doubled bounds. And whether ML-KEM as standardized hides whose key a ciphertext is for.
3. **The weighted proof:** its parameters, its cost, and a proof over keys an attacker put on chain.
4. **Where the key sits:** the owner's call, once one input is measured on preprod.
5. **The find key.** It's a new key with a new use, so [joint-security.md](../../../seedelf-messaging/docs/joint-security.md)'s inventory comes first. Who may hold it, and whether the wallet ever hands it out, are decisions.
6. **Datums that aren't keys.** Today a UTxO with any other datum can be spent by anyone. The new script needs its own rule.
7. **Moving users** (B5): keys from the same phrase, and what a variant-1 Seedelf's holder is told.
8. **The quantum version of the proofs.** As for the pool, the arguments here are classical ones.

## Sources

**Read for this page:**

- the deployed `wallet.ak` (commit `5b82530`)
- [Post-quantum key-blinding for authentication in anonymity networks](https://eprint.iacr.org/2021/963) (Eaton, Stebila, Stracovsky, LATINCRYPT 2021), from [the author's copy](https://www.douglas.stebila.ca/research/papers/LATINCRYPT-EatSteStr21): its section 4 and figure 2
- [Post-Quantum Stealth Address Protocols](https://arxiv.org/abs/2501.13733) (Mikić, Srbakoski, Praška, 2025): read in full by an agent
- [Spirit: Post Quantum Fuzzy Stealth Signatures and Applications](https://eprint.iacr.org/2023/1148) (Pu, Thyagarajan, Döttling, Hanzlik, CCS 2023): sections 2.1, 2.2 and 6.1, figure 8 and table 1. Not its proofs or its fuzzy tracking
- [DualRing](https://eprint.iacr.org/2021/1213), Algorithm 6, for the lattice Schnorr

**From memory or search results only:** ML-KEM's and ML-DSA's sizes; the [lattice PDPKS](https://ro.uow.edu.au/eispapers1/4406) line of work and [its 2024 revisit](https://eprint.iacr.org/2024/2019); Monero's [Carrot](https://gist.github.com/jeffro256/146bfd5306ea3a8a2a0ea4d660cd2243) and [Jamtis](https://gist.github.com/tevador/639d083c994c1ef9401832c08e2b7832); [ERC-8441](https://eips.ethereum.org/EIPS/eip-8441).

**Measured, off chain:** one signature check in Aiken's Plutus V3 evaluator ([lattice-arithmetic.md](lattice-arithmetic.md#measured)).

**Ours, to check:** the multiplied form and its three faults, what the proof signs, the weighted proof and its exercise, the table of where the key sits, and every step count.
