# seedelf-messaging

The Rust library behind Seedelf Messaging ("Messages"): end-to-end encrypted messages to a Seedelf, by its name. A Seedelf is an NFT that works like an ADA Handle for the Seedelf contract on Cardano ([the root README](../../README.md) explains it). This crate is for anyone who builds a Messages client or checks one: the Seedelf Wallet, a Chrome extension, is the client that uses it.

What's in it:
- **The envelope:** end-to-end encryption of a byte payload to a re-randomized Seedelf register, and its discovery by the recipient.
- **Sessions:** one-to-one conversations on top of it, with the Double Ratchet inside the envelope.
- **The relay's rules:** what a post to the relay must be, and what it costs.
- **The verified reveal:** the writer shows the reader which Seedelf it holds.
- **Messages' own key:** each Seedelf's certificate, which binds its messaging register to it, and the certificate's withdrawal.

It's a library only, with no network, no storage and no clock. The relay is the data layer's ([seedelf-data](../../seedelf-data/README.md#seedelf-messagings-relay)). It keeps its own copy of the `relay` checks and of the certificate's and withdrawal's, held to `messaging_relay_v1.json` and `messaging_certificate_v1.json`. There's no UI here: the wallet's WebAssembly module binds the crate ([seedelf-wasm](../seedelf-web-wallet/wasm/README.md)), and the wallet's worker and its Messages screens call it ([architecture.md](../seedelf-web-wallet/docs/architecture.md#seedelf-messaging)).

It's unaudited. It's outside the bug bounty, except a flaw in it that exposes the Seedelf key. [docs/security.md](docs/security.md) says what holds and what doesn't.

Messages has a key of its own, x_m, derived from the recovery phrase beside the Seedelf key, one per network. The Seedelf key makes only a Seedelf's certificate, which binds the Seedelf's messaging register to it ([docs/protocol.md](docs/protocol.md) §21). [docs/joint-security.md](docs/joint-security.md) argues why the two keys are safe together: every use of each, the rules they keep, and a proof in the random-oracle model.

**Open on preprod and mainnet.** The wallet opens Messages on both networks, mainnet's since 1.11.2. One recovery phrase has the same Seedelf key on every network, and that key makes each Seedelf's certificate and shares the WebAssembly module with Messages' keys: a flaw in making a certificate, or one that read the module's memory, would reach the wallet's funds, mainnet's included ([docs/security.md](docs/security.md)). The formats are frozen from 1.11.2 on: a later one is a new version, never an edit ([docs/protocol.md](docs/protocol.md) §20).

## What it does

A recipient's register is (g, v) with v = [y]g: a root register (G, [y]G), a Seedelf's messaging register (h_S, [y]h_S), or any Seedelf datum's.

1. **The sender re-randomizes it** to (p, w) = ([b]g, [b]v), with no secret needed.
2. **The sender encrypts** under a key derived from [r]w, publishing p, a tag of w and c = [r]p (ECIES with HKDF-SHA256 and AES-256-GCM). The tag is SHA-256 of a label and w: never w itself, so no envelope holds a register of its recipient's key, which a payment could be aimed at.
3. **The recipient finds their envelopes** by testing whether the tag is that of [y]p: one scalar multiplication and one SHA-256, no pairing.
4. **The recipient reads them** with [y]c = [r]w.

```rust
use seedelf_messaging::{Envelope, SecretKey, decrypt_message, encrypt_message, matches_envelope};

let alice = SecretKey::generate();
let bytes = encrypt_message(&alice.register(), b"hello")?.to_bytes();

assert!(matches_envelope(&alice, &bytes)?); // the scan: checks p, compares the tag of [y]p
let envelope = Envelope::from_bytes(&bytes)?; // checks every point
assert_eq!(decrypt_message(&alice, &envelope)?, b"hello");
```

| API | |
|---|---|
| `SecretKey::{generate, from_bytes, from_scalar, register}` | The recipient's y. `from_scalar` takes a scalar. In the Seedelf Wallet that's Messages' key x_m, and the Seedelf key x only as `Certificate::make`'s `spend` (joint-security.md, rule 8). |
| `Register::{from_bytes, to_bytes, generator_bytes, public_value_bytes}` | A checked (g, v), in the bytes a Seedelf datum holds. |
| `rerandomize_register`, `matches_register` | Re-randomization and discovery. |
| `matches_envelope` | The scan: whether an envelope's raw bytes are yours. It checks p, not c, and compares the tag in constant time, so an envelope that isn't yours costs one subgroup check, one multiplication and one SHA-256. |
| `encrypt_message`, `decrypt_message` | One envelope, up to 64 KiB of plaintext. |
| `Envelope::{from_bytes, to_bytes, is_for}` | The wire format. |

Every refusal is an `Error` variant, never a panic.

## The envelope (v1)

```text
0x01 | p (48) | tag (32) | c (48) | AES-256-GCM ciphertext | AES-GCM tag (16)
```

- **Size:** 145 bytes plus the plaintext.
- **The header** (version, p, the tag of w, c) is both the HKDF info's tail and the AEAD's associated data, so a change to any byte fails.
- **The nonce** is derived with the key, not sent, since every envelope's key is new.

[docs/construction.md](docs/construction.md) has the mathematics and the exact key schedule. [tests/vectors/messaging_v1.json](tests/vectors/messaging_v1.json) has every intermediate value for four cases. Another model's harness, written from the spec and the files alone, reproduced the file as it is now (2026-11-23 and 2026-11-24; [docs/protocol.md](docs/protocol.md) §16.6). Another, with noble-curves and WebCrypto, had reproduced an earlier version byte for byte, when the header carried w in its tag's place.

## Why no pairing

PEACE's pairing capsule was considered. For one recipient it reduces to ElGamal with a pairing that adds nothing, so v1 is plain ECIES ([docs/construction.md §3](docs/construction.md#3-why-there-is-no-pairing)).

## Sessions

The `session` module builds [docs/protocol.md](docs/protocol.md) §3 to §6. A writer writes to a Seedelf at the messaging register its certificate names (§21). The sender of a first message makes both conversation identities on one base. A first-contact block F carries what the reader needs. It proves, to the reader alone and while the writer's random source was sound (protocol.md §7), that the base comes from the handle it names, and that its writer knows the keys of the other points the reader's key meets. A stamp of proof of work prices a stranger's first message. A static DH in the session secret proves the writer holds their identity's key. The Double Ratchet runs inside v1 envelopes, each bound to its conversation by its p and its c.

Every message, either side's, is padded to the size its text would take as a first-contact message, 2, 8 or 32 KiB, so a reply's coming changes no size; a reader takes 512 bytes too. Before a reply, a writer has a request's share, 16 first-contact messages and 64 KiB, which is all a reader keeps of it. §16 fixes every byte and rule, and §20 what 1.11.2, the release that opens Messages on mainnet, freezes for later versions.

Once answered, the side that wrote first can show the other one of its Seedelfs (`Conversation::reveal`, `Conversation::verify_reveal`). It's a designated-verifier proof bound to the conversation, which convinces the reader alone (§19), while the writer's random source was sound (protocol.md §7).

```rust
use seedelf_messaging::SecretKey;
use seedelf_messaging::relay::find_stamp;
use seedelf_messaging::session::{
    Certificate, Chain, FIRST_CONTACT_STAMP_BITS, Inbox, NETWORK_PREPROD, Received, Seedelf,
};

// Each side's messaging key, and Bob's Seedelf key, whose register holds his Seedelf.
let (alice, bob, bob_seedelf_key) = (SecretKey::generate(), SecretKey::generate(), SecretKey::generate());
let now = 1_800_000_000; // Unix seconds, by each side's clock
let policy = [0x84; 28]; // the Seedelf policy's hash
let chain = Chain::new(NETWORK_PREPROD, policy)?;

// Bob's Seedelf as the chain shows it, and the certificate he lists for it.
let bobs = Seedelf::new(chain, b"bob", bob_seedelf_key.register())?;
let listed = Certificate::make(&bob_seedelf_key, &bob, &bobs)?.to_bytes();

// Alice reads it from the list and checks it against her own read of the chain.
let certificate = Certificate::from_bytes(&chain, &listed)?; // checks the proof
assert!(certificate.is_for(&bobs)); // write only while the chain gives the name that register

let mut alice_inbox = Inbox::new();
let cid = alice_inbox.start(&alice, certificate.handle(), now)?; // Bob's messaging register
let digest = alice_inbox.stamp_digest(cid)?; // about 7 s of work in a browser: solve it in slices
alice_inbox.set_stamp(cid, find_stamp(&digest, FIRST_CONTACT_STAMP_BITS, 0, u64::MAX).unwrap())?;
let envelope = alice_inbox.send(cid, b"hello Bob")?; // store the state with it, then post

let mut bob_inbox = Inbox::new();
let bob_handles = [bobs.handle(&bob)?]; // one for each register each of his Seedelfs has held
let Received::Request { plaintext, .. } = bob_inbox.receive(&bob, &bob_handles, &envelope, now)? else { unreachable!() };
bob_inbox.accept(&bob, cid)?; // a request until Bob replies
let reply = bob_inbox.send(cid, b"hello")?;
```

| API | |
|---|---|
| `Conversation::{start, start_continuing, stamp_digest, set_stamp, send, receive, expire, missing, max_text_len, first_contact_left, to_bytes, from_bytes}` | One side of a conversation. Every operation that fails leaves it as it was; its bytes are versioned and hold its secrets. Before a reply, `first_contact_left` says what's left of the request's share. |
| `Inbox::{start, start_continuing, stamp_digest, set_stamp, send, receive, accept, delete, expire, from_parts}` | One network's conversations, requests and tombstones, with §5 and §6's rules over them. `set_first_contact_bits` is for tests and tuning. |
| `Chain::{new, network, policy, pool}` | Where a Seedelf lives: its network's byte (`NETWORK_PREPROD`, `NETWORK_MAINNET`) and the Seedelf policy's hash. Every Seedelf, certificate and reveal is read under one. |
| `Seedelf::{new, handle}` | A Seedelf: its chain, its asset name (1 to 32 bytes) and its datum's register (g_S, u_S). `handle` takes the wallet's own messaging key, never a base: the crate hashes the base h_S from the Seedelf (§21.3). |
| `Handle` | A Seedelf's messaging register M_S = (h_S, [x_m]h_S), made only by `Seedelf::handle` (the wallet's own) or a checked `Certificate` (the other side's). A first message's proof is checked against the reader's own handles, a reveal is made with one, and a writer writes to the other side's. |
| `Certificate::{make, from_bytes, to_bytes, handle, is_for, listing_digest}` | The proof that binds a Seedelf's messaging register to its datum's register (§21.4), 273 to 304 bytes. `make` is the one function in Messages that takes the Seedelf key, and it refuses a Seedelf whose register isn't that key's. A writer writes to `handle` only while `is_for` holds against its own read of the chain. |
| `Withdrawal::{make, from_bytes, check}` | Takes one certificate off the relay's list (§21.7), 98 bytes: a proof by Messages' key alone, over the certificate's listing digest, checked against that certificate. |
| `Reveal::{from_bytes, to_bytes, seedelf, messaging_register}` | A verified reveal (§19), made by `Conversation::reveal` and checked by `Conversation::verify_reveal`. It shows a `Seedelf`, never a `Handle`, so nothing writes to it. |
| `Requests`, `Tombstones`, `Continues` | Strangers' first messages, bounded, each within its share, and holding no state; deleted conversations' IDs until t + 48 hours and 7 days, whatever the clock; what a `replaces` amounts to. |
| `open`, `Opened`, `FirstContact`, `Header` | An envelope opened and parsed, every point checked, before any conversation sees it. |

The caller passes `now`, in Unix seconds by the reader's clock, and stores what each state gives: protocol.md §4.2 says in what order.

## Posting to the relay

The `relay` module says what the relay keeps and what a post costs: [docs/protocol.md](docs/protocol.md) §17 fixes every byte. A post is `nonce (8) ‖ envelope`, and its proof of work is the leading zero bits of SHA-256 over the envelope's digest and the nonce. A certificate's post and a withdrawal's are stamped the same way, over their own digests (§21.7).

```rust
use seedelf_messaging::relay::{check_envelope, post_body, solve_stamp};

check_envelope(&envelope)?; // what the relay checks: the version, one of the four sizes, the points
let nonce = solve_stamp("mainnet", &envelope, 18)?; // the price, in bits, the relay named
let body = post_body(nonce, &envelope); // POST /messaging/v1/mainnet/envelopes
```

| API | |
|---|---|
| `check_envelope` | Whether the relay keeps an envelope, and if not, why. |
| `stamp_digest`, `stamp_bits` | The digest that binds the work to the envelope and the pool, and the work a nonce shows. |
| `listing_digest`, `unlisting_digest` | A certificate's digest under the pool, which its post's stamp is over and a removal names it by, and a withdrawal's, which its post's stamp is over. |
| `find_stamp`, `solve_stamp` | A nonce meeting a price: in a slice of nonces, so a caller can yield between slices, or all at once. |
| `post_body` | The bytes to post. |

## Dependencies

| Crate | Why |
|---|---|
| `blstrs` 0.7.1 | G1 arithmetic. It's already the workspace's BLS12-381 library (seedelf-crypto, the WebAssembly module): blst's audited C and assembly behind a safe API. |
| `hkdf` 0.12.4 | The only crate the envelope added to the lockfile. |
| `hmac` 0.12.1 | The ratchet's chain keys, and the derived nonces and the writer's b (HMAC-SHA-512). Already in the lockfile, under `hkdf`. |
| `sha2`, `aes-gcm` | Already in the lockfile. |
| `rand_core` (`OsRng`), `zeroize`, `ff`, `group` | Randomness, wiping, and the curve traits. |

`blst` directly would mean unsafe FFI here, and arkworks would be a second, slower curve stack next to blstrs. Nothing here uses a pairing.

## Tests

`cargo test -p seedelf-messaging` runs them all, and CI runs it with the workspace. The sealed soak alone takes about 15 seconds at its defaults.

| File | What it covers |
|---|---|
| tests/register_algebra.rs | Tests 1–3: the register algebra. |
| tests/envelope.rs | Tests 4, 6–10, 12, 14 and 15: round trips, the wrong key, tampering with every part, a mixed collection, serialization, versions. |
| tests/invalid_inputs.rs | Test 11: every bad point in every position, bad scalars, and what the scan leaves to the full parse. |
| tests/properties.rs | The envelope's properties, with proptest. |
| tests/seedelf_registers.rs | A Seedelf datum's register as the recipient, read with the key that holds it: the envelope's formats and algebra fit any register of a key. |
| tests/vectors.rs, `src/tests.rs` | Test 13: the vectors, the key schedule's binding and labels, decryption forced past discovery, and secrets absent from envelopes. |
| tests/pool.rs | A local pool: 10 recipients and 1,000 envelopes in one collection. Each scans the raw bytes and reads exactly theirs. |
| src/session/tests/first_contact.rs | Sessions, part 1: F's layout and refusals, the base proof and the stamp's digest, SK on both sides and its binding, both inits, the identities. |
| src/session/tests/ratchet.rs | Part 2: KDF_RK, KDF_CK, ENCRYPT's salt, the envelope's scalars, the labels, skipping within and across chains, MAX_SKIP in all, the stored keys' cap, the 48 hours. |
| src/session/tests/state.rs, `rules.rs` | Part 3: storage at every step, sized exactly, corrupted states, failures changing nothing, padding (every message padded to its first-contact size, at each size's edge, before a reply and after one, at both sides), parsing, the skipped keys as runs in the order stored (a ratchet key used twice, one encoding for a list, eviction's order through storage), the versions, and §5 and §6's rules, tombstones under a clock set back among them. |
| src/session/tests/adversarial.rs | Part 4: protocol-review.md §E's cases 1–3 and 6–14, one test each. |
| src/session/tests/linking.rs | Part 5: what keeps a writer from learning whether two Seedelfs are one wallet's: the stamp, the base proof, and each envelope bound to its conversation identity. Envelopes aimed at a reader's second handle or at the sum of two, a base on the sum, the reader's handles, the stamp checked first, every envelope at its identity times the outer scalar, its c on another register on every path, its p on one with c the honest one, and no envelope holding a register of either side's key. |
| src/session/tests/keys_proof.rs | Part 6: F's keys proof. The base proof's designated verifier, and a register of another key under the reader's name binding no base, E_A, A and S_A on another register on every path, the reader's own F, the nonces over every subset of a start's draws, the three mutants, the chain verifier. |
| src/session/tests/far.rs | Part 7: "too far ahead" only for a message that authenticates at the conversation's identity, forged and genuine, on every chain, at the bound and past it, counted in chain steps. |
| src/session/tests/share.rs | Part 8: a request's share. A first-contact header past it doesn't parse; the writer's 16 and 64 KiB, refused before the chain moves; joins past it or past 256 KiB refused before the replay, never pushing a request out; a new request never pushing itself out; the writer's stored count; stored requests held to it. |
| src/session/tests/vectors.rs, tests/session_vectors.rs | The session vectors, written from fixed draws and read back through the public API, with b, the proofs' nonces and each envelope's scalars rebuilt from the file alone. |
| src/session/tests/reveal.rs, tests/reveal_vectors.rs | The reveal (§19): who may make and check one, its binding to the conversation, name and register, every bit flipped, the reader's own forgery verifying, every malformed reveal's code, two bad points refused as the first read, a reveal with a fault in a response, a share or its nonce never leaving its maker, and its vectors, read back through the public API. |
| src/session/tests/mutants.rs | Every proof the vectors hold (base proofs, keys proofs and reveals), mutated, both the proof and what it's checked against, through the three verifiers: 780,597 mutants, none verifying, 740,232 failing the proof's equation and 40,365 not parsing. An independent verifier written from the spec refused an earlier set of 749,621, before the vectors were re-recorded for the two keys; it hasn't seen these. |
| src/session/tests/seedelf.rs | A Seedelf's messaging register (§21.3): h_S is RFC 9380's hash to G1, pinned by RFC 9380's own vectors, never the datum's generator g_S, and differs for every network, policy, name and register; a handle is the messaging key's, never the Seedelf key's; the two keys apart in a conversation (§21.6, §21.8). |
| src/session/tests/certificate.rs, `certificate_mutants.rs`, `certificate_nonces.rs` | The certificate (§21.4): made, read back and checked, and held to the nonces its aux derives, so one a fault changed, in a response or in a nonce, never leaves its maker; every refusal of its parser, in order, and the maker's; its nonces recomputed from §21.4's formulas; the spending verifiers refusing its transcript; its vectors. Every mutant of the nonces' derivation but one aux for each fails the vectors (that one fails the draw count and its own test), and the dangerous ones are shown giving a key away. Broken random sources (stuck, cycling, hostile) over 384 statements, 2,688 certificates, and the bias of 2¹⁵ recovered nonces. |
| src/session/tests/withdrawal.rs | The withdrawal (§21.7): made, read back and checked against its certificate, and held to the nonce its aux derives, so one a fault changed never leaves its maker; its network byte checked for itself; the maker's refusal; its nonce, challenge and response recomputed from §21.7's formulas; every refusal of its parser and its check, in order; the spending verifiers refusing its transcript; a withdrawal and a certificate never read as each other; its unlisting digest; its part of the certificate vectors. |
| tests/certificate_vectors.rs | The certificate and withdrawal vectors, read back through the public API alone: every intermediate value rebuilt from §21.3, §21.4 and §21.7's formulas with the hash functions called directly, and every refusal as the file says, a scalar plus q among them. |
| src/session/tests/labels.rs | Every label, sorted by the function it goes into, and prefix-free within each (joint-security.md, rule 3). A scan of the crate's source holds the lists to the code, so a new label or hash fails until it's sorted. |
| tests/two_keys.rs, `src/compile_fail.rs` | The two keys through the public API: no handle of a Seedelf is its datum register, for any key; a bad point never reaches the certificate's ownership test. The doctests in compile_fail.rs show what doesn't compile: a `Handle` made outside the crate, `Seedelf::handle` given a base, `Conversation::start` or `Inbox::start` given a register in a handle's place, and a reveal read as a `Handle`. two_keys.rs makes the same calls as the API takes them. |
| tests/two_networks.rs | One recovery phrase on preprod and mainnet: one Seedelf key, a messaging key for each, and the derivation's network bytes the certificate's. Each network's certificate reads under its own chain alone, and so does every mix of the fields that differ, all 32 ways, under both chains. A withdrawal takes down its own network's certificate alone, and only that network's key makes it. |
| tests/old_records.rs | Records that development builds wrote at commit 3ab5bf9f, before an earlier change of v1's format (tests/fixtures/old_records_v1.json): refused by their version through the public API; the tombstones' still read. |
| tests/session_properties.rs | Any schedule of sends, out-of-order deliveries, duplicates, losses and restarts; both sides first; resets; skipped keys' 48 hours. |
| tests/simulation.rs | Two wallets over a 36-hour relay, killed at every point of §4.2 and locked past 36 hours, a writer's share used up before a reply; cases 4 and 5. `SIMULATION_SEEDS=n` runs more than 24 seeds. |
| tests/sealed_soak.rs | Plaintext a stranger chose, sealed validly to the reader, through the padding, every parser and `Inbox::receive`, at many states of the reader's records; then two wallets writing to each other over a relay that drops, delays, repeats and re-seals. No panic, nothing a stranger sealed accepted, and a refusal changes no record. `SOAK_CASES`, `SOAK_WALK`, `SOAK_SEED`, `SOAK_THREADS`, `SOAK_OUT` and `SOAK_EXPORT` set a longer run and where it writes. |
| src/relay.rs | What the relay keeps and the stamp: the relay's vectors, every refusal, two faults refused as the first read (the version before the length, p before c), session envelopes of each size kept, the stamp's binding and its first nonce. |

`RECORD_MESSAGING_VECTORS=1 cargo test -p seedelf-messaging --lib` rewrites the envelope's vectors, `RECORD_MESSAGING_SESSION_VECTORS=1` the session's (in a release build: it searches 24-bit stamps), `RECORD_MESSAGING_RELAY_VECTORS=1` the relay's, which the data layer's copy of the checks is held to, `RECORD_MESSAGING_REVEAL_VECTORS=1` the reveal's, and `RECORD_MESSAGING_CERTIFICATE_VECTORS=1` the certificate's and withdrawal's, which the data layer's copy is held to too. Other implementations are held to them, and they're frozen since 1.11.2 ([docs/protocol.md](docs/protocol.md) §20): tests/vectors.rs pins each by its SHA-256, so a rewrite that changes a byte fails, and a later format is a new version with files of its own.

Each file as it is now was reproduced by an AI implementation written from the spec and the files alone, without the Rust. The envelope's and the relay's were reproduced on 2026-11-24, but for what protocol.md §16.6 lists. The session's, the reveal's and the certificate's were reproduced on 2026-11-26, 1,042 values of 1,042 (protocol.md §16.6, §19.6). All five, and seedelf-crypto's `seedelf_messaging_key_v1.json`, were reproduced again on 2026-12-07 by a clean-room implementation: 1,671 comparisons of 1,671, every negative case judged from the text before its result was read. protocol.md §16.6 lists the ten rules their bytes can't hold, and the test that holds each. Earlier versions of the envelope's, the session's and the reveal's were reproduced by independent implementations (noble-curves and WebCrypto), the session's written from protocol.md §16 alone and the reveal's from §19.

## Measured performance

```bash
cargo run --release -p seedelf-messaging --example pool_bench -- 10000 10
```

Measured on an Intel Core i5-12400F (one thread, `powersave` governor), Linux 7.0, rustc 1.98.1, release profile, 2026-11-20. The plaintexts were 256 bytes, so each envelope was 417 bytes. That was an earlier version of the envelope, which carried w where it now carries w's tag: an envelope was then 161 bytes more than its plaintext, and the scan checked p and w. The scan now checks p alone and hashes [y]p, one subgroup check fewer and one SHA-256 more, and the full parse checks two points; the multiplication is unchanged.

| Operation | 1,000 messages | 10,000 messages |
|---|---|---|
| Key and root register (10 of them) | 122 µs | 79 µs |
| Re-randomize a register | 161 µs | 157 µs |
| Encrypt, to bytes | 309 µs | 310 µs |
| **Scan raw bytes** (`matches_envelope`: two subgroup checks, one test) | **179 µs** | **180 µs** |
| Full parse, for comparison (three subgroup checks) | 155 µs | 165 µs |
| Discovery on a parsed envelope, for comparison | 74 µs | 78 µs |
| Open a match (full parse, then decrypt) | 330 µs | 307 µs |

One recipient's scan took 179 ms for 1,000 envelopes and 1.80 s for 10,000 (100 and 1,000 matched). A full parse followed by discovery costs about 0.23 ms an envelope, so scanning raw bytes saves about a fifth.

**In WebAssembly,** built as the wallet builds its module (wasm-bindgen 0.2.128, clang 21, the `wasm-release` profile) and run in Node 24 (V8, Chrome's engine) on the same machine:

| Operation | WebAssembly | Against native |
|---|---|---|
| Scan raw bytes | 1.02 ms | about 5.7× |
| Full parse | 0.88 ms | about 5.5× |
| Open a match | 1.77 ms | about 5.7× |
| Encrypt | 2.2 ms | about 7× |

Without blst's x86 assembly, the scan is the scaling limit. A 36-hour pool at 10,000 envelopes a day takes about 15 s to scan on a fresh sync ([docs/protocol.md §8](docs/protocol.md#8-what-each-message-costs)). The size-optimized profile measured the same as `-O3`. That harness was a scratch crate outside the repo. The wallet's module measures its own, through its bindings (`node scale.mjs messaging`, [seedelf-wasm's README](../seedelf-web-wallet/wasm/README.md)): 0.97 ms an envelope in Node, 1.09 ms in a Chrome worker.

## Next

The protocol's Tamarin model is [model/](model/): `model/check.sh` proves it in Docker. Its README says what each lemma states and what the model leaves out.

Two more checks ran before Messages opened on mainnet (2026-12-07). An implementation written from the spec alone, without the Rust, reproduced every vector file byte for byte. And the byte readers were fuzzed under a memory checker, which found nothing: the harness is [fuzz/](../../fuzz/README.md), at the repository's root. [docs/security.md](docs/security.md#whats-still-open) lists what's still open.

For contributors: the plans that built Messages are in the web wallet's [archive](../seedelf-web-wallet/docs/archive/plans/README.md), and the one for its mainnet opening is with its live [plans](../seedelf-web-wallet/docs/plans/README.md).
