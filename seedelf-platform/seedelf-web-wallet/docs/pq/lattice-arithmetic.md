# Lattice arithmetic in a Plutus script

No builtin verifies a lattice signature, and none is close ([lovejoin.md](lovejoin.md#the-limits)). This page is how a script could check one anyway, with the builtins mainnet has. It's what the step counts in [lovejoin.md](lovejoin.md) rest on, and it applies to any lattice check a script makes: a plain signature for a spend (B1, B2) as much as a ring signature.

**One signature check has been run in Plutus V3's evaluator** ([Measured](#measured), below): 2.25 billion steps. Nothing has been run on chain. The rest of the page is the cost model's own formulas at mainnet's parameters (the wallet's fixture, epoch 658, protocol 11), counting builtin calls, and a transaction on preprod is still the last word.

## The idea: a polynomial is one big integer

A lattice check multiplies polynomials of 256 coefficients mod X^256 + 1 and mod q, then bounds every coefficient. Done a coefficient at a time, that's a loop of a dozen builtin calls for each of 256 coefficients, a quarter of a billion steps or more a polynomial, and a check has dozens of polynomials.

Plutus has big integers and bitwise operations on bytestrings. Pack a polynomial as one integer, each coefficient in its own *limb* of fixed width, and one builtin call works on all 256 at once.

1. **A product is one `multiplyInteger`.** With limbs wide enough that no coefficient of the product overflows its limb, the product of two packed polynomials is the packed product (Kronecker substitution). Its top half is subtracted from its bottom half for X^n = −1, with a constant added to every limb so none goes negative.
2. **A reduction mod q is a few passes over the whole integer.** For q = 2^k − δ: take each limb's bits above k (a shift and one AND with a mask), multiply that integer by q, and subtract. Every limb is now its low part plus δ times its high part. Three such passes and one conditional subtraction leave every limb below q.
3. **A bound on every coefficient is one AND.** Every limb is below 2^b exactly when ANDing with a mask of b ones a limb changes nothing. A bound that isn't a power of two is the same check after adding a constant to every limb.
4. **Tight data can be spread out on chain.** A key or a response travels packed tight, 10 or 18 bits a coefficient. Spreading it to limbs is log₂(n) rounds of AND, shift and OR: 8 rounds for 256 coefficients.

So no number-theoretic transform is needed, and q doesn't have to suit one. That matters: a pool's signature needs a q where short elements are invertible ([lovejoin.md](lovejoin.md#why-the-relaxed-proof-is-enough-here)), which is the opposite of a q that suits a transform. Primes of the form 2^k − δ with q ≡ 5 (mod 8) exist at every size of interest: 2^20 − 3, 2^22 − 3, 2^23 − 27, 2^24 − 3.

## What the builtins cost

Sizes are counted in 8-byte words.

| Builtin | Cost in steps | For 256 coefficients |
|---|---|---|
| `multiplyInteger` | 90,434 + 519 × (words × words) | 13.4 million at 5-byte limbs, 34.1 million at 8-byte limbs |
| `byteStringToInteger` | 1,006,041 + 43,623 × words + 251 × words² | 14.4 million for 1,280 bytes, 28.6 million for 2,048 |
| `integerToByteString` | 1,293,828 + 28,716 × words + 63 × words² | 7.5 million and 12.8 million |
| `andByteString`, `orByteString` | 100,181 + 1,445 × words | 0.33 million and 0.47 million |
| `shiftByteString` | 158,519 + 8,942 × words | 1.6 million and 2.4 million |
| `blake2b_256` | 201,305 + 8,356 × words | 1.3 million a KB |

For scale: one G1 scalar multiplication is 76.5 million steps, and one G1 uncompress 52.9 million.

- **Multiplying is cheap.** A whole polynomial product costs less than half a curve multiplication.
- **Changing between integers and bytestrings is what costs.** Multiplication needs integers, and masks and shifts need bytestrings. Each change is about the price of a product, so a design counts them.

## A ring signature's check, added up

For the illustrative shape in [lovejoin.md](lovejoin.md#sizes-and-cost): 4 rows, 5 columns, 256 coefficients, q ≈ 2^23.

| Work | Count | Each | Steps |
|---|---|---|---|
| The products of A·z | 20 | 22 to 34 million | 0.45 to 0.7 billion |
| Spreading the response and making it integers | 5 | about 60 million | 0.3 billion |
| The tag's row | 6 | 22 to 34 million | 0.15 to 0.2 billion |
| Reducing mod q, four passes a polynomial | 5 | about 0.18 billion | 0.9 billion |
| Hashing | | | 0.02 billion |
| **Fixed** | | | **about 2 billion** |
| A ring member's key, carried tight: spread, made integers, multiplied, 4 polynomials | each member | | about 0.2 billion |
| A ring member's key, read by reference and stored ready to multiply | each member | | 0.02 to 0.06 billion |

- **This is one answer checked once.** A signature with an answer for each member ([pool-by-hand.md](pool-by-hand.md#7-one-of-m-with-an-answer-for-each-member)) does the fixed work once a member, less the tag's row: about 1.5 to 1.8 billion each.
- **A tag under a hash has no row.** It costs one expansion of 32 bytes to four polynomials and their products, about 0.1 to 0.2 billion once a transaction.
- **Keys stored for cheap use are bigger.** A key ready to multiply has limbs as wide as the product needs, about 20 bits a coefficient where a tight one has 10. It's twice the bytes. In a UTxO read by reference those bytes lock ADA but cost the transaction nothing, so the trade goes that way there, and the other way for keys carried in a redeemer.
- **Not counted:** the interpreter's own steps (16,000 each, a few hundred builtin calls' worth) and the script's bookkeeping. Memory looks small: each call allocates a few hundred words against 16.5 million.

## Measured

A scratch prototype, outside the repository: a verifier in Aiken (v1.1.24, Plutus V3) and a reference signer that makes real signatures for it. Run with `aiken check`, which evaluates with Aiken's built-in Plutus V3 cost model.

**What it checks.** A signature of ML-DSA-44's shape: 256 coefficients, q = 8,380,417, a 4 by 4 matrix, responses below 2^17. It isn't ML-DSA: it hashes with blake2b, makes its challenge its own way, keeps the top 5 bits of each coefficient with no hints, and takes the whole key. The matrix and the key come in as integers, as a datum would hold them.

| | Steps | Memory |
|---|---|---|
| **One signature, verified** | **2,245,613,311** | **1,062,349** |
| A transaction's limit | 10,000,000,000 | 16,500,000 |
| Share of the limit | 22% | 6% |

A tampered response and a different message were both refused, at the same cost. The signature is 2,336 bytes: 32 for the challenge and 576 for each of four polynomials.

**Where the steps go:**

| Part | Steps |
|---|---|
| Constants made at the start (masks, the fold's modulus) | 46 million |
| The response: four polynomials spread to limbs, and their bounds checked | 386 million |
| The challenge, from 32 bytes | 157 million |
| Folding X^256 = −1, four rows | 264 million |
| Reducing mod q, four rows at five passes each | 772 million |
| Twenty products, the top bits, the hash and the rest | about 620 million |

- **The estimate above held:** about 2 billion was the count by hand, and 2.25 is the run.
- **Reduction is a third of it,** as expected, and unpacking the response is more than the estimate said.
- **Nothing was tuned.** Fewer passes for a narrower input, a cheaper challenge and one conversion shared between steps are all untried.
- **Not in the figure:** reading the datums and the redeemer from a real script context, and the script's own size.

## What to find out

- **The real figures on chain.** The prototype as a validator, in a transaction on preprod, with mainnet's cost model named.
- **How much of the reduction can go.** It's nearly half the fixed work, all of it changes between integers and bytestrings. A signature that hashes only the high bits, as ML-DSA does, still needs it.
- **The encoding.** Plutus data splits a long bytestring into 64-byte chunks, about 3% more bytes, and that comes out of a transaction's room.
- **Whether another shape is cheaper.** Rings of 128 coefficients with more rows cost about the same in products and less in changes of form.
