# Post-quantum research

Research for the list in [post-quantum.md](../post-quantum.md): what Seedelf Wallet does if 256-bit elliptic curves can't be trusted. That page is the list of work. This folder holds what the research spikes find, for now.

**It's research, not a plan.** Nothing here is built or decided. For Seedelf the owner's call is to wait and see what Cardano does ([seedelf.md](seedelf.md#build-it-now-or-wait-for-cardano), 2026-12-03). A page becomes a chunk, with a plan in [docs/plans/](../plans/), only when the owner says so.

## Pages

| Page | Spike | Says |
|---|---|---|
| [lovejoin.md](lovejoin.md) | B4, Lovejoin without curves | Sigmajoin can't be carried over to lattices: the short proofs aren't exact, so a mixer could spoil a stranger's box. A batch pool can. Its ring is 3 or 4 with a signature argued by hand, and 32 to 64 only if an unproven one holds. |
| [pool-by-hand.md](pool-by-hand.md) | B4, the pool's mathematics | The pool derived step by step, on the curve and then on a lattice, with toy numbers to check on paper, and what it is in UTxO terms. Start here to check the design. |
| [seedelf.md](seedelf.md) | B2 and B1, Seedelf without curves | A published construction (Spirit) fits: a register with a key to find payments and a key to spend. A payer shifts the spend key by a hidden amount, and the spend is the pool's proof for one key. The cost is size: where the key sits is a product choice. It comes before the pool is taken further. |
| [lattice-arithmetic.md](lattice-arithmetic.md) | for B1, B2 and B4 | How a Plutus script can check a lattice signature with the builtins it has, and what that costs by the cost model. |

## How to read a claim

Each page says where a figure comes from. The kinds, weakest last:

- **Measured:** run on chain or in an evaluator. One so far, off chain: a signature check in Aiken's Plutus V3 evaluator, in [lattice-arithmetic.md](lattice-arithmetic.md#measured).
- **From the cost model or a paper read in full.**
- **From an abstract or a search result.** ePrint, MDPI and Springer refuse automated reads, so a paper is read only once its PDF is in `seedelf-platform/_reference/papers/`. The pages list which were seen only this way.
- **Ours, to check:** reasoning or an estimate made here. It needs an independent check before anything is built on it.

## Papers

In `seedelf-platform/_reference/papers/` (gitignored):

| Paper | File | Read |
|---|---|---|
| [DualRing](https://eprint.iacr.org/2021/1213) (CRYPTO 2021) | `2021-1213.pdf` | its construction, lattice form, sizes and appendix D |
| [Quantum-safe DualRing with shorter signature and public key](https://link.springer.com/article/10.1007/s10207-026-01273-7) (2026) | `s10207-026-01273-7.pdf` | its review of DualRing-LB and its size tables |
| [Post-quantum secure ID-based linkable dual-ring signature](https://www.mdpi.com/2410-387X/8/4/48) (2024) | `cryptography-08-00048.pdf` | its construction |
| [Short, invertible elements in partially splitting cyclotomic rings](https://eprint.iacr.org/2017/523) (EUROCRYPT 2018) | `978-3-319-78381-9_8.pdf` | the introduction and Corollary 1.2 |
| [Efficient Updatable Public-Key Encryption from Lattices](https://eprint.iacr.org/2023/1400) (ASIACRYPT 2023) | `978-981-99-8733-7_11.pdf` | not yet |
| [Spirit: Post Quantum Fuzzy Stealth Signatures and Applications](https://eprint.iacr.org/2023/1148) (CCS 2023) | `2023-1148.pdf` | its overview, construction and size table. Not its proofs |
| [Raptor](https://eprint.iacr.org/2018/857) (2018) | `2018-857.pdf` | how its linkable form makes a tag, and its sizes |

[Post-quantum key-blinding](https://eprint.iacr.org/2021/963) (LATINCRYPT 2021) was read from its author's copy and isn't in the folder.
