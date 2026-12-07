# Fuzzing the byte readers

Seedelf Messaging's readers of strangers' bytes, and the funds scan's, under libFuzzer and the address sanitizer. It's the one check that hunts a memory-level bug directly: x and each x_m sit in one WebAssembly instance, so a bug that reads its memory reaches them all ([joint-security.md](../seedelf-platform/seedelf-messaging/docs/joint-security.md) §4.4, §8). The funds scan is here because it hands blst every register at the wallet contract, 96 bytes anyone can put there, and multiplies each by the Seedelf key, with Messages on or off.

It isn't part of CI and nothing in a workspace builds it. `fuzz/run.sh` builds it in a folder outside the repository (`$FUZZ_OUT`, by default `~/.cache/seedelf-fuzz`), with a nightly toolchain named on each cargo line, since the sanitizer needs one: `rust-toolchain.toml` isn't touched. It downloads nothing: libFuzzer and the sanitizer's runtime are clang's own, and every crate is the version a lockfile names, already in cargo's registry.

## The targets

Each is one file under `wallet/fuzz_targets/` or `relay/fuzz_targets/`, and says at its head what it reads and how its input is laid out.

| Target | What reads the bytes | Who can send them |
|---|---|---|
| `envelope` | `Envelope::from_bytes`, the scan's tag (`matches_envelope`), `open`, and the crate's copy of the relay's check | anyone, at the relay's price |
| `first` | A plaintext sealed validly to a reader's handle: the padding, the inner message, F and its two proofs, the ratchet header, `Inbox::receive` with nothing held | anyone who knows a Seedelf's messaging register, which its certificate publishes |
| `session` | The same, at a reader that holds an answered conversation, either side: the ratchet's header, its skipping and its bounds | the same |
| `records` | A conversation's stored state, the requests and the tombstones | the wallet's own sealed records: only a corrupted store |
| `certificate` | `Certificate::from_bytes` under each pool's chain: three points, the hash to the curve, the proof | anyone, through the relay's public list |
| `withdrawal` | `Withdrawal::from_bytes`, then its check against a certificate | the same |
| `reveal` | `Reveal::from_bytes`, then `verify_reveal` at each side | the other side of a conversation |
| `register` | seedelf-crypto's `Register::is_owned`, `is_valid` and `rerandomize`: the funds scan's decode | anyone, in a datum at the wallet contract |
| `relay_envelope` | The relay's own check of a post's envelope, held to the crate's on the same bytes | anyone |
| `relay_certificate` | The relay's own check of a certificate, under each pool, held to the crate's | anyone |
| `relay_withdrawal` | The relay's own check of a withdrawal against a certificate, held to the crate's | anyone |
| `relay_files` | The relay's decoders of its own three files | the relay itself: only a broken disk |

The three `relay_*` targets that compare are differential: the data layer keeps its own copy of each check, and until now only the vector files held a copy to the crate's.

## Two builds of blst

blst is the one C library in the module, and where a memory bug would most likely be. It runs differently in the two places it matters:

- **`wallet-limbs32`:** blst's C alone, with 32-bit limbs and no assembly, as the wallet's WebAssembly module runs it. On x86-64 blst picks 64-bit limbs by `__x86_64__`, so `blst32/build.rs` compiles its one C file with that undefined, and with wasm32's own flags. The crate's Rust, its C and its bindings are untouched; `run.sh` puts that build script in a copy of the crate the lockfile names.
- **`wallet-native`:** blst as the crate builds it for x86-64, assembly and all: what the CLI runs.
- **`relay`:** the same with blstrs' `portable` feature, which the data layer turns on: what the server runs.

The C is compiled with the sanitizer and libFuzzer's coverage in all three; the assembly can't be.

## What it can't see

- **WebAssembly itself.** The sanitizer doesn't run there. So after the fuzzing, `replay.mjs` hands the built module's own bindings every input kept by the five targets whose bytes a binding takes as they are (`envelope`, `certificate`, `withdrawal`, `reveal` and `register`), and counts traps: the exact code the wallet ships, on the inputs that reached the most code natively. `first`, `session` and `records` aren't replayed: their inputs are plaintexts the harness seals itself, and stored records, which no binding takes as bytes.
- **The relay's pages** (protocol.md §17.5, §21.7) are read in TypeScript (`extension/src/background/relay.ts`), where a memory checker has nothing to check. Their part of the fuzzing is in the wallet's own suite: `extension/tests/relay-pages-random.test.ts` reads 20,000 random and changed pages of each kind, from a fixed seed, and takes nothing but a page or a refusal; `relay.test.ts` holds their layout and bounds.
- **A fuzzer finds what it reaches.** A run that finds nothing says the readers held for these inputs, not that no input breaks them.

## Running it

```bash
fuzz/run.sh smoke    # build, then 20 seconds a target, one at a time
fuzz/run.sh build    # build alone
fuzz/run.sh run      # the run: every target on each of its builds (20 runs), $FUZZ_SECONDS each, $FUZZ_JOBS at once
```

- **Its size:** `FUZZ_SECONDS` (900) a target, `FUZZ_JOBS` (4) at once, one core each, on the cores `FUZZ_CORES` names (as `taskset` takes them; none pins nothing). The wallet's eight targets run on both of its builds and the relay's four on its one: twenty runs, 75 minutes of wall clock at the defaults on four cores, after a build of about 20 minutes on two.
- **Its ceilings:** each target stops at `-max_total_time`, with a wall-clock kill three minutes past it; libFuzzer stops a target past `FUZZ_RSS_MB` (3072) of memory, and the kernel past `FUZZ_MEMORY_MAX` (4G) on its scope, with no swap. Inputs are libFuzzer's own, each at most its format's largest: nothing reads a stream.
- **What it leaves:** `$FUZZ_OUT/summary.txt` (a line a target: its exit, runs, coverage, inputs kept, peak memory and findings), `logs/`, `corpus/` (what each target kept, which a later run starts from) and `artifacts/` (the input of each crash, leak, timeout or out-of-memory).

A finding's input runs again alone: `$FUZZ_OUT/build/<build>/target/x86_64-unknown-linux-gnu/release/<target> <the artifact's file>`.

## The run of 2026-12-07

One run so far, before Messages opened on mainnet, of the code as the commit that added this harness has it: ten minutes a run, two at once on two cores, 100 minutes in all.

| Build | Inputs run | Findings |
|---|---|---|
| `wallet-limbs32` | 2.8 million | none |
| `wallet-native` | 36.5 million | none |
| `relay` | 22.4 million | none |

- **Nothing found:** no crash, leak, timeout or out-of-memory in 61.6 million inputs, and none of the 1,154 inputs replayed through the wallet's module trapped it.
- **The thinnest runs** are `first` and `session` on `wallet-limbs32`, 34,776 and 21,020 inputs: each input there is a whole message sealed, opened and received, on blst's C with no assembly and under the sanitizer. Their parsers are the same Rust `wallet-native` ran 420,626 and 297,427 inputs through, and blst's 32-bit C is what `envelope`, `certificate`, `withdrawal`, `reveal` and `register` ran 2.3 million inputs through on that build.
- **A longer run** is `FUZZ_SECONDS` away, and starts from what the last one kept while its `corpus/` is there.
