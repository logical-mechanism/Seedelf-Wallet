# Leaving 256-bit elliptic curves

Seedelf Wallet's public-key cryptography is all on ~256-bit elliptic curves: BLS12-381 for Seedelfs, Lovejoin and Messages, and Ed25519 for Cardano itself. On 2026-12-01 and 02 the U.S. government said AI labs had found attacks on "some cryptography currently in use", and told operators to move off exactly these curves. This page is the list we work from: what breaks if those curves fall, what we can do about it ourselves, what needs research first, and what only Cardano can change. Update it as facts come in. When an item is done, mark it with its PR.

**The order of work** (the owner, 2026-12-03): Messages open on mainnet as planned (chunk 56), and the work after that turns to this list.

## The threat, as of 2026-12-03

### What's confirmed

- **The joint statement** (ONCD, NSA and CISA, 2026-12-02) says "Super Intelligence" companies disclosed discoveries that "impact the security of some cryptography currently in use", and that "recent SI advances do not present an immediate and widespread threat to that cryptography". It names no algorithm, no company and no deadline.
- **NSA advisory PP-26-4956,** *Immediate Actions to Push Toward Post-Quantum*, asks operators to record every algorithm "particularly checking for algorithms not approved in CNSA 2.0 or CNSA 1.0 (e.g., DSA, elliptic curves other than P-384 or P-521 for ECDH or ECDSA, EdDSA, deprecated Diffie-Hellman groups, pairing-based cryptography)". The rest of the advisory says:
  - to remove "all weaker elliptic-curve and deprecated DH options" from TLS;
  - to put roots of trust on RSA 3072 or P-384;
  - that hybrid key exchange under RFC 10024 is acceptable;
  - that the long-term suite (CNSA 2.0) is AES-256, ML-KEM-1024, ML-DSA-87, SHA-384/512 and LMS/XMSS;
  - that CNSA 1.0 (P-384, and RSA or Diffie-Hellman with moduli of at least 3072 bits) is the interim for what can't move yet.
- **Everything we use is in that list.** BLS12-381 is both "pairing-based" and an elliptic curve other than P-384 or P-521. Ed25519 is EdDSA.
- **Nothing public is broken.** No key, challenge number or curve has been shown broken. The public papers so far are theoretical: the conditional sub-exponential ECDLP results (Bochum/Max Planck, ePrint 2026/3020) and the lattice results the Cryptography Incident Review Group (CIRG) and Cloudflare call "galactic". Filippo Valsorda reads the advisory as "256-bit elliptic curves … are likely broken or significantly weaker than we thought". He reads RSA and P-384 as a stopgap and ML-KEM and ML-DSA as fine. The other reading is that the list only restates the long-standing rules for U.S. national security systems, which never allowed these curves.

### What's rumoured (2026-12-03, unconfirmed)

**The undisclosed attack on elliptic-curve discrete logs is said to run in L_n[1, 1/3], which is about n^(1/3).** Today's best attack (Pollard's rho) costs n^(1/2). So a 255-bit group would fall from about 2^128 to about 2^85.

- **It fits the advisory.** P-384 would land at 2^128, which is why it's still allowed. RSA isn't an elliptic-curve problem, which is why RSA 3072 is allowed too.
- **What it would leave each key we use:**
  - BLS12-381 G1 (group order 255 bits): about 2^85;
  - Ed25519 (about 2^252): about 2^84;
  - the P-256 TLS certificates: about 2^85.
- **If the rumour means L_n[1/3, c] instead** (the number field sieve's shape), it's far worse. With the sieve's constant, a 256-bit group would fall to around 2^47, and these curves would be gone outright.
- **Our reasoning, to check:** Shoup's bound says no generic algorithm beats n^(1/2). So an n^(1/3) algorithm has to use the curve's own structure, and by itself it says nothing about groups that aren't elliptic curves, such as a prime-order subgroup of Z_p^* (research item B3).
- **Pairing curves already have a second route.** The pairing moves a discrete log in G1 into the field F_(p^12), where sieve-type attacks apply, and published estimates already put BLS12-381 a few bits under 128 for that reason.
- **Still unknown:**
  - whether the attack covers pairing-friendly curves at all;
  - whether one precomputation serves every key, which would make each further key cheap;
  - what 2^85 costs in money.

### What ~85 bits means for us

**About 85 bits is a cost per key.** It's within reach of a well-funded attacker going after chosen targets, not yet a sweep of everyone, and attacks only get better.

For Seedelf the unit is an owner, not a UTxO. A wallet's Seedelfs and its Lovejoin boxes are all registers of the same scalar x. Solve x from any one of them, and every other register of that owner is a cheap check that [x]·g = u. That check is the one the wallet's own scan does. Messages' key x_m is separate and needs its own solve.

## What we lose if the curves fall

1. **Lovejoin's unlinkability, back to the first mix.** With an owner's x, their boxes can be followed through every mix they were in.
2. **Seedelfs' unlinkability, back to the first register.** It's permanent: the blockchain keeps every register, and moving money later can't take one back.
3. **The money in Seedelfs and Lovejoin boxes.** Whoever solves an owner's x can spend it.
4. **Messages on mainnet, as built today** (open since 1.11.2). Anyone who keeps the relay's posts can read them later, and anyone who solves x_m can forge that owner's messages and certificate.
5. **Every Cardano key whose public half is on the blockchain,** in any wallet, not only this one (C1).

**What we keep:**
- the recovery phrase;
- every key derived from it by hashing;
- the password vault;
- all symmetric encryption and hashing.

So a later version can derive new keys from the same phrase, and nobody writes down a new backup.

## A. Work we can do ourselves

These have known answers, to apply as listed (the owner, 2026-12-03).

| # | What | State |
|---|---|---|
| A1 | Messages: follow Signal, with hybrid ML-KEM in the first message and the ratchet | To do (decided) |
| A2 | Messages' mainnet opening (chunk 56i) before A1 | Decided: it opens as planned |
| A3 | WireGuard preshared key between home and the VPS | To do (owner, both machines) |
| A4 | Check the VPS's SSH key exchange; move the deploy key off Ed25519 | To do (owner) |
| A5 | CLI release signing off Ed25519 | To do (owner) |
| A6 | Ask Koios to turn on post-quantum TLS | To do |
| A7 | The other docs | Decided: each changes with the transition it describes |

### A1. Messages: follow Signal

- **The decision** (the owner, 2026-12-03): Messages take Signal's approach. ML-KEM goes beside the Diffie–Hellman in the first message (PQXDH), and an ML-KEM ratchet beside the Double Ratchet (SPQR), so an attacker has to break both. Start from Signal's published specifications.
- **What breaks today:** the envelope is ECIES on BLS12-381 G1 (`seedelf-messaging/src/envelope.rs`). The Double Ratchet's Diffie–Hellman runs on G1 too (`src/session/ratchet.rs`), and so do the certificate and keys proofs. A post recorded today can be read once G1 falls.
- **Sizes:** ML-KEM-768's encapsulation key is 1,184 bytes and its ciphertext 1,088. ML-KEM-1024's are 1,568 and 1,568. Messages' padding sizes (2, 8 and 32 KiB) have room for either.
- **Before any code:** CLAUDE.md's rule for a new use of a key applies. joint-security.md's inventory and argument are updated first, and the Tamarin model gains the KEM.
- **What a KEM doesn't fix on its own:** finding your envelopes. The tag of w and c = [r]p rest on G1, so who writes to whom would stay exposed after a break. That needs its own design, as part of this work.

### A2. Messages' mainnet opening comes first

**Decided** (the owner, 2026-12-03): Messages open on mainnet as planned, before A1, since that opening is close, and the work after it turns to this list. The cost, accepted: mainnet messages sent before A1 ships can be read later by anyone who kept the relay's posts, should G1 fall.

### A3. WireGuard preshared key

The tunnel between home and the VPS is Curve25519 (`seedelf-data/deploy/*/wg0.conf`). A recording of it shows what the data layer asked home's services, which is what wallets look up. WireGuard's own answer is a preshared key, mixed into every handshake: a recording then needs that key as well as the curve. No restart is needed. Run the home block within a minute of the VPS block, and the tunnel shouldn't drop. A session lasts at most three minutes, and its next handshake comes due within two. If it does drop, the wallet reads through Koios until it's back, as in the runbook's tunnel drill.

```bash
# seedelf-data-layer (the VPS)
sudo bash -c '
f=/etc/wireguard/wg0.conf
if [ "$(hostname)" != seedelf-data-layer ]; then echo "This is $(hostname), not the VPS: nothing changed"; exit 1; fi
if grep -q "^PresharedKey" "$f"; then echo "$f already has a PresharedKey: nothing changed"; exit 1; fi
k=$(wg genpsk) &&
wg set wg0 peer "$(wg show wg0 peers)" preshared-key <(printf "%s\n" "$k") &&
sed -i "s|^PublicKey *=.*|&\nPresharedKey = $k|" "$f" &&
echo && echo "Paste this key into the home block within a minute: $k"
'
```

```bash
# home (the db-sync server)
sudo bash -c '
f=/etc/wireguard/wg0.conf
if [ "$(systemctl is-active cardano-db-sync-new)" != active ]; then echo "This is $(hostname), not the db-sync server: nothing changed"; exit 1; fi
if grep -q "^PresharedKey" "$f"; then echo "$f already has a PresharedKey: nothing changed"; exit 1; fi
read -rsp "The key the VPS printed: " k; echo
if [ "$(printf "%s" "$k" | base64 -d 2>/dev/null | wc -c)" != 32 ]; then echo "That is not a WireGuard key: nothing changed"; exit 1; fi
wg set wg0 peer "$(wg show wg0 peers)" preshared-key <(printf "%s\n" "$k") &&
sed -i "s|^PublicKey *=.*|&\nPresharedKey = $k|" "$f" &&
echo "Set: the next handshake uses it"
'
```

To check, run this on each machine. It should show `preshared key: (hidden)` and a latest handshake under two minutes old. Then `/health` should be all `ok` again ([deploy/README.md §5](../../../seedelf-data/deploy/README.md#5-checks)).

```bash
# home, then seedelf-data-layer (the VPS)
sudo wg show wg0 | grep -E "preshared key|latest handshake"
```

To undo, run on both machines: `sudo bash -c 'wg set wg0 peer "$(wg show wg0 peers)" preshared-key /dev/null && sed -i "/^PresharedKey/d" /etc/wireguard/wg0.conf'`.

Once it's done, the two `wg0.conf` templates and the runbook's steps (§1 and §2) gain the `PresharedKey` line, in the same PR that marks A3 done.

### A4. SSH

- **The key exchange.** OpenSSH 9.0 and later prefer `sntrup761x25519-sha512`, and 10.0 and later prefer `mlkem768x25519-sha256`: both are hybrid post-quantum exchanges. The deploy workflow's runner (Ubuntu 24.04) has OpenSSH 9.6. So if the VPS offers one of them, deploys already use it. To check:

  ```bash
  # seedelf-data-layer (the VPS)
  ssh -V; sudo sshd -T | grep -i '^kexalgorithms'
  ```

  Dropping the classical exchanges from `sshd`'s list comes later, once your own client is checked (`ssh -v` prints `kex: algorithm:`). Otherwise you can lock yourself out, with only DigitalOcean's console left as a way back in.
- **The keys are signatures:** the deploy key (`ssh-keygen -t ed25519` in the runbook) and the host key the workflow pins. Forging one needs a break during the connection, not a recording of it. The interim is an RSA key of 3072 bits or more. After that comes a hybrid ML-DSA key type, once the OpenSSH at both ends has one.

### A5. CLI release signing

The release key (`util/pubkeys/seedelfwallet.asc`, fingerprint `759F … 9053`) is Ed25519, with a Curve25519 subkey. It's one key guarding every CLI download, so one solve would let anyone sign a fake release.

- **Interim:** a new RSA-4096 key, the NSA's interim size, signing beside the Ed25519 one. Publish its fingerprint in the same places, and keep both until the old one is retired.
- **Later:** an ML-DSA or SLH-DSA signature. Which tool to use is research (B6).

The web wallet's packages are signed by the Chrome Web Store, not by us (C4). releases.md's SHA-256 of each zip is a hash, and hashes are safe.

### A6. Koios

On 2026-12-03:
- **Koios's TLS** (`api.koios.rest` and `preprod.koios.rest`) does X25519 alone and refuses a post-quantum-only handshake.
- **The data layer and giveme.my** already negotiate `X25519MLKEM768`.

Mainnet reads go to the data layer first. Koios carries mainnet only when the data layer is down, or for wallets with Koios-only on. Preprod reads Koios alone. Turning it on is a server setting for Koios's operators, so ask them.

### A7. The other docs change with the transitions

**Decided** (the owner, 2026-12-03): privacy.md, SECURITY.md, architecture.md and the rest change as each transition lands, not before. Leaving these curves will be a large fork, a new variant beside variant 1, and the docs follow it. Until then, this page is where the exposure is written down.

## B. Research first

**The spikes go where there's no known answer: Seedelf's privacy and Lovejoin** (the owner, 2026-12-03). The rest of the list already has one. Messages follow Signal (A1), the rest of A is applied as listed, and C waits on Cardano and others.

Each spike runs in its own session, on a model the owner picks. It brings back a write-up in `docs/plans/` with the post-quantum details we need:
- the constructions it looked at, with sources, and what each one assumes;
- their sizes on chain (per payment, per spend, per mix) against a 16 KB transaction, and their costs against its CPU budget, measured where they can be: an Aiken prototype on preprod beats an estimate;
- what each one hides and what it doesn't, compared with today's design;
- a recommendation, and what's still open.

| # | Question | |
|---|---|---|
| B2 | Seedelf's privacy without curves | **Spike** |
| B3 | Seedelf's privacy and Lovejoin in a group that isn't an elliptic curve | **Spike, first:** the one near-term path for new activity in both |
| B4 | Lovejoin without curves | **Spike** |
| B1 | Seedelf spending without curves | A known answer (hash-based one-time signatures). B2's spike measures it, since B2's design needs it |
| B5 | Moving users to a new variant | After the spikes |
| B6 | Tracking the threat, and post-quantum signing tools | As facts land |

### B1. Spending without curves

**What to test:** hash-based one-time signatures (WOTS+ or Lamport), checked by a Plutus V3 validator with the blake2b or sha2 builtins. Cardano needs no change for this.

A one-time key suits a UTxO, which is spent once. WOTS+ with 32-byte hashes and w = 16 has 67 chains:
- a 2,144-byte signature per input, against a 16,384-byte transaction;
- up to 1,005 hash calls to verify one.

**Questions:**
- What do those hash calls cost against a transaction's CPU budget?
- What exactly does the signature sign? It has to be fields the script can see in its context. It can't be the transaction ID, which commits to the redeemer the signature sits in.
- Collateral and fees still need an Ed25519 key input (C1). How much is then at risk?

### B2. Seedelf's privacy without curves

This is the hard one. Today's privacy comes from re-randomizing the owner's key, (g, u) to (g^d, u^d), so a payer makes an output only the owner can spend, and nobody can link it. Hash-based keys can't be re-randomized.

**Candidates:**
1. **Lattice keys that re-randomize.** No Plutus builtin verifies a lattice signature, and the cost in plain Plutus is unknown.
2. **ML-KEM to find payments, plus a hash lock to spend them.** The payer must not be able to spend what it paid, and a spend may have to reveal its owner, which is weaker than today: spends would link.
3. **A hash-based zero-knowledge proof** (STARK-style). Likely too big for one transaction.

**Also look at** how Monero (Carrot addressing), Zcash, ERC-5564's post-quantum proposals and the research on lattice-based stealth addresses handle the same thing.

### B3. A classical stopgap outside elliptic curves

**The idea:** run Seedelf's and Lovejoin's proofs unchanged, but in a prime-order subgroup of Z_p^*, with p of 3072 bits and q of 256. That's the size of Diffie–Hellman the NSA's interim list allows. Re-randomization, the Schnorr proof and Lovejoin's 1-of-N proofs work in any prime-order group. It isn't safe against a quantum computer. But if the rumour is right, it's outside an attack on elliptic curves (see the Shoup reasoning above, which this item checks).

**What it needs:**
- modular exponentiation on chain: is `expModInteger` (CIP-109) live on mainnet, and what does a 3072-bit exponentiation cost?
- registers of about 768 bytes instead of 96, and bigger proofs;
- the usual care for such groups: subgroup membership checks and how generators are chosen.

**What it can't do:** it protects new activity only. Past registers on BLS12-381 stay where they are.

### B4. Lovejoin without curves

**What to compare:** 1-of-N proofs without curves:
- lattice ring signatures and one-of-many proofs (MatRiCT, Raptor, SMILE, and others);
- hash-based ones (STARK, Ligero, Picnic-style).

Compare their sizes with a 16 KB transaction and their checks with its CPU budget. If none fits, B3 is Lovejoin's only near-term path.

### B5. Moving users

**Any of B1 to B4 is a new variant beside variant 1, never an edit to it** (CLAUDE.md).

**Questions:**
- Keys from the same phrase.
- A "move to the new variant" flow in the wallet, and when it stops making new variant-1 registers.
- What to tell holders of variant-1 Seedelfs and Lovejoin boxes, given that moving can't hide their past.

### B6. Tracking the threat

**Watch for:**
- the attack's primary source, once published: which curves it covers (BLS12-381 and Ed25519 in particular), whether a precomputation is shared, and what it costs;
- Cardano's own response (C1 to C3).

**And choose** a signing tool for A5's post-quantum signature.

## C. Only Cardano can change these

We wait for these, and follow them when they come (the owner, 2026-12-03).

| # | What | Ours to do |
|---|---|---|
| C1 | **Transaction witnesses are Ed25519:** payment and stake keys, CIP-30's `signData`, collateral, and Seedelf's own one-time key (`seedelf-crypto/src/convert.rs`). A forged witness spends any address whose key is on the blockchain. Changing this needs a post-quantum witness type in the ledger, a hard fork. | Follow it, and support it in the wallet when it comes. Until then, an address that has never signed shows only a blake2b-224 hash of its key, and the key appears when the address first signs. Seedelf's one-time key is a race within one transaction, not something a recording helps with. |
| C2 | **Consensus:** block production's VRF and KES are in the Ed25519 family. This is Cardano's security, not the wallet's. | Nothing. |
| C3 | **Plutus:** no builtin verifies a post-quantum signature, and BLS12-381 is the only curve with builtins. So there's no bigger curve to move to, as P-384 is the NSA's stopgap. Builtins for ML-DSA or SLH-DSA would make B1 and B2 far cheaper. | Possibly write the CIP. |
| C4 | **Others' services:** Koios's TLS (A6); certificate authorities (the data layer's and giveme.my's certificates are P-256); and the signing done by the Chrome Web Store, GitHub, crates.io and npm. | Ask, and follow. |

## Not affected

None of these is touched by an attack on elliptic curves or RSA. A quantum computer would at most halve their strength, and their 256-bit keys keep 128.

- the BIP39 phrase and its PBKDF2-HMAC-SHA512 seed;
- HKDF-SHA256 deriving x and x_m (`seedelf-crypto/src/derivation.rs`);
- the CIP-1852 root's PBKDF2 (`seedelf-crypto/src/cardano.rs`);
- the password vault, Argon2id with ChaCha20-Poly1305 (`background/secret-box/`), and the private store, XChaCha20-Poly1305 under an HKDF-SHA256 key;
- the CLI's key file, Argon2 with AES-256-GCM;
- AES-256-GCM, HMAC and HKDF inside Messages;
- SHA-256, SHA3 and BLAKE2b everywhere: addresses, the Fiat–Shamir challenges (blake2b-224 in `schnorr.ak`) and fingerprints.

## Already post-quantum (checked 2026-12-03)

With `openssl s_client` (OpenSSL 3.5.5):
- **The wallet's link to the data layer and its relay** (`mainnet.seedelf.logicalmechanism.io`) negotiates `X25519MLKEM768`.
- **giveme.my** negotiates `X25519MLKEM768`.

Their certificates are ECDSA P-256 (C4). Forging one needs a break during the connection, not a recording of it.

## Where each primitive lives

| Part | Primitive | Code |
|---|---|---|
| Seedelf spend | Schnorr on BLS12-381 G1, blake2b-224 challenge | `seedelf-contracts/validators/wallet.ak`, `lib/schnorr.ak`, `seedelf-crypto/src/schnorr.rs` |
| Seedelf registers | (g, [x]g), re-randomized by d | `seedelf-crypto/src/register.rs`, `seedelf-core` |
| Seedelf's one-time key | Ed25519 derived from a BLS scalar | `seedelf-crypto/src/convert.rs` |
| Lovejoin | Schnorr and N-way sigma-OR on G1 | `seedelf-crypto/src/lovejoin.rs`, `seedelf-core/src/lovejoin/` |
| Messages | ECIES on G1, the Double Ratchet's DH on G1, HKDF-SHA256, AES-256-GCM | `seedelf-messaging/src/envelope.rs`, `src/session/` |
| Messages' certificates | proofs over x and x_m on G1 | `seedelf-messaging/src/session/certificate.rs`, `seedelf-data/api/src/messaging/` |
| Cardano accounts | BIP32-Ed25519 (CIP-1852), Ed25519 witnesses | `seedelf-crypto/src/cardano.rs`, pallas |
| dApps | CIP-30 `signData` (COSE, Ed25519) | `extension/src/background/dapp.ts` |
| Transport | TLS 1.3: `X25519MLKEM768` to our services, X25519 to Koios | the browser |
| Tunnel | WireGuard, Curve25519 | `seedelf-data/deploy/*/wg0.conf` |
| Deploys | SSH, Ed25519 keys | `.github/workflows/data-layer-deploy.yml` |
| CLI releases | GPG, Ed25519 | `.github/workflows/release.yml`, `util/pubkeys/seedelfwallet.asc` |

## Sources

- [Joint statement, ONCD, NSA and CISA](https://www.cisa.gov/news-events/news/joint-statement-recent-advances-cryptographic-and-cybersecurity-capabilities) (2026-12-02)
- [NSA, Immediate Actions to Push Toward Post-Quantum](https://media.defense.gov/2026/Dec/01/2004039413/-1/-1/0/CSA_Immediate_Actions_Push_Toward_PQC.PDF) (PP-26-4956)
- [Filippo Valsorda, What to Make of the NSA Advisory](https://words.filippo.io/nsa-advisory/)
- [CIRG, Initial Assessment of Anthropic's Findings on Lattice Cryptography](https://cirg.org/statements/1/)
- [Cloudflare, Post-quantum cryptography is still safe](https://blog.cloudflare.com/pq-is-still-safe/)
- [Cloud Security Alliance research note](https://labs.cloudsecurityalliance.org/research/csa-research-note-nsa-immediate-pqc-directive-private-disclo/)
- [RSA broken by AI? No proof](https://pasqualepillitteri.it/en/news/36835/rsa-broken-by-ai-no-proof-openai-omega-9-4) (the Bochum and Zhejiang ECDLP papers)
