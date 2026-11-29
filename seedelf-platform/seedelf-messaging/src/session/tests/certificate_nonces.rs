//! A certificate's nonces under broken random sources (gate 55h; protocol.md
//! §21.4, "Why the nonces are derived this way"; joint-security.md rules 2
//! and 2m).
//!
//! `a_repeated_draw_gives_the_identical_certificate` tries one stuck source
//! on five statements. Here it's a sweep: sources stuck at all-zero, all-0xff
//! and fixed values, short cycles of two and three values, and a hostile
//! source that picks each draw from what it has seen of the certificates made
//! so far; over 384 statements (both networks, three policies, four
//! re-randomized registers of x, eight names, two messaging keys), 2,688
//! certificates in all. Then x's other proofs on the same registers under the
//! same sources (the spend proof and Lovejoin's owner proof), and the bias of
//! 2¹⁵ certificates' recovered nonces, with a 32-byte reduction as the
//! statistic's control.
//!
//! The test knows both keys, so it recovers each nonce from what a
//! certificate shows: k_x = z_x − c·x and k_m = z_m − c·x_m.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use blstrs::{G1Affine, Scalar};
use ff::Field;
use group::Curve;
use sha2::{Digest, Sha256};

use super::certificate::{GROUP_ORDER, hmac_sha512, name};
use super::support::{Scripted, datum_register, key, spend_key, test_policy};
use crate::SecretKey;
use crate::keys::scalar_mod_q;
use crate::register::Register;
use crate::session::certificate::{Certificate, nonce_x_message, statement};
use crate::session::draw::{Draw, hedge_okm};
use crate::session::seedelf::{Chain, NETWORK_MAINNET, NETWORK_PREPROD, POLICY_LEN, Seedelf};

/// A certificate as the sweep keeps it: its bytes and statement, both
/// commitments compressed, its challenge, and both nonces, recovered.
struct Made {
    bytes: Vec<u8>,
    statement: Vec<u8>,
    t_x: [u8; 48],
    t_m: [u8; 48],
    c: Scalar,
    k_x: Scalar,
    k_m: Scalar,
}

/// What a hostile source sees of each certificate: what it shows (both
/// commitments, c and z_x), and the draw it was given.
#[derive(Clone, Copy)]
struct Seen {
    aux: [u8; 32],
    t_x: [u8; 48],
    t_m: [u8; 48],
    c: [u8; 32],
    z_x: [u8; 32],
}

fn scalar_at(bytes: &[u8], at: usize) -> Scalar {
    Option::from(Scalar::from_bytes_be(
        bytes[at..at + 32].try_into().unwrap(),
    ))
    .unwrap()
}

/// The Seedelf key x, and the two messaging keys the statements are under.
fn keys() -> (SecretKey, [SecretKey; 2]) {
    (
        spend_key("alice"),
        [key("alice"), key("alice's second messaging key")],
    )
}

/// The policies: variant 1's, and two a later variant could have.
fn policies() -> [[u8; POLICY_LEN]; 3] {
    let other: [u8; POLICY_LEN] = Sha256::digest(b"a later variant's policy")[..POLICY_LEN]
        .try_into()
        .unwrap();
    [test_policy(), [0x00; POLICY_LEN], other]
}

/// Four registers of x, each on a base of its own, as a datum holds one.
fn registers() -> Vec<Register> {
    (0..4)
        .map(|i| datum_register("alice", &format!("nonce sweep register {i}")))
        .collect()
}

/// Eight names, 1 to 32 bytes, two of 32 bytes a bit apart from a third.
fn names() -> Vec<Vec<u8>> {
    let mut out: Vec<Vec<u8>> = [1usize, 2, 4, 16, 31, 32]
        .iter()
        .map(|len| name(*len))
        .collect();
    for (at, bit) in [(31usize, 0x01u8), (0, 0x80)] {
        let mut flipped = name(32);
        flipped[at] ^= bit;
        out.push(flipped);
    }
    out
}

/// Every statement of the sweep: a Seedelf and the index of its messaging
/// key. 2 × 3 × 4 × 8 × 2 = 384, each a different statement.
fn statements() -> Vec<(Seedelf, usize)> {
    let mut out = Vec::new();
    for network in [NETWORK_PREPROD, NETWORK_MAINNET] {
        for policy in policies() {
            let chain = Chain::new(network, policy).unwrap();
            for register in registers() {
                for name in names() {
                    for messaging in 0..2 {
                        out.push((Seedelf::new(chain, &name, register).unwrap(), messaging));
                    }
                }
            }
        }
    }
    out
}

/// Makes the certificate of `seedelf` with x and the messaging key
/// `messaging` from `draw`, which must draw exactly one aux, and recovers
/// both nonces from what it shows: k_x = z_x − c·x and k_m = z_m − c·x_m,
/// checked against the commitments, T_x = [k_x]g_S and T_m = [k_m]h_S.
fn make(
    x: &SecretKey,
    messaging: &SecretKey,
    seedelf: &Seedelf,
    draw: &mut Scripted,
) -> (Made, Seen) {
    let certificate = Certificate::make_with(x, messaging, seedelf, draw).unwrap();
    let drawn = draw.drain();
    assert_eq!(drawn.len(), 1, "a certificate draws its aux alone");
    let bytes = certificate.to_bytes();
    let proof = bytes.len() - 96;
    let (c, z_x, z_m) = (
        scalar_at(&bytes, proof),
        scalar_at(&bytes, proof + 32),
        scalar_at(&bytes, proof + 64),
    );
    let (t_x, t_m) = certificate.commitments();
    let (k_x, k_m) = (z_x - c * x.scalar(), z_m - c * messaging.scalar());
    assert_eq!((seedelf.register().generator() * k_x).to_affine(), t_x);
    assert_eq!(
        (certificate.handle().register().generator() * k_m).to_affine(),
        t_m
    );
    let seen = Seen {
        aux: drawn[0],
        t_x: t_x.to_compressed(),
        t_m: t_m.to_compressed(),
        c: c.to_bytes_be(),
        z_x: z_x.to_bytes_be(),
    };
    let made = Made {
        statement: statement(certificate.handle()),
        bytes,
        t_x: seen.t_x,
        t_m: seen.t_m,
        c,
        k_x,
        k_m,
    };
    (made, seen)
}

/// The broken sources, each a fresh [`Scripted`]: stuck at all-zero, at
/// all-0xff, at 0x5a and at the counting bytes 0, 1, … 31; a cycle of two
/// (all-zero, all-0xff) and of three (0x5a, 0xa5, all-zero); and a hostile
/// source that, at its n-th call, gives back something of what `seen` holds:
/// the last T_x's first 32 bytes, the last T_m's last 32, the last c, the
/// last z_x, the last aux xored with the last T_x, or the aux of the
/// certificate made two before.
fn sources(seen: &RefCell<Vec<Seen>>) -> Vec<(&'static str, Scripted<'_>)> {
    let counting: [u8; 32] = std::array::from_fn(|i| i as u8);
    let cycle = |values: Vec<[u8; 32]>| {
        let mut at = 0;
        Scripted::new(move || {
            at += 1;
            values[(at - 1) % values.len()]
        })
    };
    let mut calls = 0usize;
    let hostile = Scripted::new(move || {
        let seen = seen.borrow();
        let last = *seen.last().expect("the hostile source sees something");
        calls += 1;
        match calls % 6 {
            0 => last.t_x[..32].try_into().unwrap(),
            1 => last.t_m[16..].try_into().unwrap(),
            2 => last.c,
            3 => last.z_x,
            4 => std::array::from_fn(|i| last.aux[i] ^ last.t_x[i]),
            _ => seen[seen.len().saturating_sub(3)].aux,
        }
    });
    vec![
        ("stuck at all-zero", Scripted::new(|| [0x00; 32])),
        ("stuck at all-0xff", Scripted::new(|| [0xff; 32])),
        ("stuck at 0x5a", Scripted::new(|| [0x5a; 32])),
        ("stuck at 0, 1, … 31", Scripted::new(move || counting)),
        ("a cycle of two", cycle(vec![[0x00; 32], [0xff; 32]])),
        (
            "a cycle of three",
            cycle(vec![[0x5a; 32], [0xa5; 32], [0x00; 32]]),
        ),
        ("hostile", hostile),
    ]
}

/// Every statement under every broken source, the sources in turn over all
/// 384 statements. Two certificates with the same T_x, or the same T_m, have
/// the same challenge and are the same bytes; no two statements share a T_x
/// or a T_m; and every nonce, recovered, is nonzero and never another
/// statement's, nor the other half's. The repeats are counted, so the first
/// check isn't empty: the cycles give 640 of their certificates an aux a
/// stuck source gave the same statement, and each of those is, byte for
/// byte, the stuck source's certificate.
#[test]
fn a_broken_source_never_puts_a_nonce_under_two_statements() {
    let (x, messaging) = keys();
    let statements = statements();
    assert_eq!(statements.len(), 384);
    let seen: RefCell<Vec<Seen>> = RefCell::new(Vec::new());
    let mut made: Vec<Made> = Vec::new();
    let mut by_t_x: HashMap<[u8; 48], usize> = HashMap::new();
    let mut by_t_m: HashMap<[u8; 48], usize> = HashMap::new();
    let mut k_x_of: HashMap<[u8; 32], Vec<u8>> = HashMap::new();
    let mut k_m_of: HashMap<[u8; 32], Vec<u8>> = HashMap::new();
    let mut repeats = 0;
    for (source, mut draw) in sources(&seen) {
        for (seedelf, m) in &statements {
            let (one, shown) = make(&x, &messaging[*m], seedelf, &mut draw);
            seen.borrow_mut().push(shown);
            let what = format!("{source}, {}", hex::encode(&one.statement));
            assert!(!bool::from(one.k_x.is_zero()), "{what}: k_x is zero");
            assert!(!bool::from(one.k_m.is_zero()), "{what}: k_m is zero");
            let at_x = by_t_x.get(&one.t_x).copied();
            let at_m = by_t_m.get(&one.t_m).copied();
            for at in [at_x, at_m].into_iter().flatten() {
                let earlier = &made[at];
                assert_eq!(earlier.c, one.c, "{what}: one commitment, two challenges");
                assert_eq!(
                    earlier.bytes, one.bytes,
                    "{what}: one commitment, two certificates"
                );
            }
            assert_eq!(at_x, at_m, "{what}: one commitment again, not the other");
            for (k, of, half) in [
                (&one.k_x, &mut k_x_of, "k_x"),
                (&one.k_m, &mut k_m_of, "k_m"),
            ] {
                let earlier = of
                    .entry(k.to_bytes_be())
                    .or_insert_with(|| one.statement.clone());
                assert_eq!(
                    *earlier, one.statement,
                    "{what}: {half} under two statements"
                );
            }
            if at_x.is_some() {
                repeats += 1;
                continue;
            }
            by_t_x.insert(one.t_x, made.len());
            by_t_m.insert(one.t_m, made.len());
            made.push(one);
        }
    }
    assert_eq!(repeats, 384 + 256);
    assert_eq!(made.len(), 7 * 384 - repeats);
    // One certificate for each statement and draw it was given: the four
    // stuck values and the hostile one's for every statement, and 0xa5,
    // the cycle of three's own, for a third of them.
    let mut per_statement: HashMap<&[u8], usize> = HashMap::new();
    for one in &made {
        *per_statement.entry(&one.statement).or_default() += 1;
    }
    assert_eq!(per_statement.len(), 384);
    assert_eq!(per_statement.values().filter(|n| **n == 6).count(), 128);
    assert_eq!(per_statement.values().filter(|n| **n == 5).count(), 256);
    // Every commitment and nonce once: no T_x is a T_m, no k_x a k_m.
    assert_eq!(by_t_x.len(), made.len());
    assert_eq!(by_t_m.len(), made.len());
    assert!(by_t_x.keys().all(|t| !by_t_m.contains_key(t)));
    assert_eq!(k_x_of.len(), made.len());
    assert_eq!(k_m_of.len(), made.len());
    assert!(k_x_of.keys().all(|k| !k_m_of.contains_key(k)));

    // x's other proofs on the same registers, under the same sources: none
    // shares a commitment with a certificate's T_x, nor a nonce with a k_x.
    let commitments: HashSet<[u8; 48]> = by_t_x.keys().copied().collect();
    let nonces: HashSet<[u8; 32]> = k_x_of.keys().copied().collect();
    others_never_meet_a_certificate(&x, &seen, &commitments, &nonces);
}

/// seedelf-crypto's spend nonce (schnorr.rs `proof_nonce_with`, private
/// there, its 32 bytes drawn from the OS by `proof_nonce`):
/// HMAC-SHA-512(x as 32 big-endian bytes, `seedelf/schnorr/nonce/v1` ‖ g ‖ u
/// ‖ vkh ‖ aux), its 64 bytes reduced mod q ([`spend_nonce_is_the_provers`]
/// holds it to that source).
fn spend_nonce(x: &SecretKey, g: &[u8], u: &[u8], vkh: &[u8], aux: &[u8; 32]) -> Scalar {
    let message = [&b"seedelf/schnorr/nonce/v1"[..], g, u, vkh, aux].concat();
    seedelf_crypto::derivation::scalar_from_okm(&hmac_sha512(&x.scalar().to_bytes_be(), &message))
        .unwrap()
}

/// seedelf-crypto's schnorr.rs still makes a spend proof's nonce and
/// response as [`spend_nonce`] has them.
fn spend_nonce_is_the_provers() {
    let source = std::fs::read_to_string(
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../seedelf-crypto/src/schnorr.rs"),
    )
    .unwrap();
    for line in [
        "const NONCE_TAG: &[u8] = b\"seedelf/schnorr/nonce/v1\";",
        "OsRng.fill_bytes(&mut aux);",
        "let mut key = sk.to_bytes_be();",
        "let mut mac = Hmac::new(Sha512::new(), &key);",
        "for part in [NONCE_TAG, generator, public_value, vkh, aux] {",
        "let r = scalar_from_okm(&wide);",
        "let r: Scalar = proof_nonce(&sk, &generator, &public_value, &vkh_bytes)?;",
        "let g_r: G1Projective = G1Projective::from(g1) * r;",
        "let z: Scalar = r + c * sk;",
    ] {
        assert!(source.contains(line), "schnorr.rs no longer reads `{line}`");
    }
}

/// The spend proof, as the wallet makes it (`create_proof`'s statement: the
/// register, x and a one-time key's hash), its 32 bytes drawn from each
/// broken source in turn, the hostile one still watching the certificates;
/// `create_proof` itself, with the OS's bytes; and Lovejoin's owner proof
/// (`prove_schnorr`, deterministic: RFC 6979 over x and the statement, so no
/// source reaches it) under several contexts. Each is a proof its verifier
/// takes, on every register of the sweep, and none shares a commitment with
/// a certificate's T_x, nor its nonce, recovered, with a k_x.
fn others_never_meet_a_certificate(
    x: &SecretKey,
    seen: &RefCell<Vec<Seen>>,
    commitments: &HashSet<[u8; 48]>,
    nonces: &HashSet<[u8; 32]>,
) {
    use seedelf_crypto::lovejoin::{fs_hash_schnorr, prove_schnorr, reduce, verify_schnorr};
    use seedelf_crypto::schnorr::{create_proof, fiat_shamir_heuristic, prove};
    spend_nonce_is_the_provers();
    let vkhs: Vec<Vec<u8>> = vec![
        vec![0x00; 28],
        vec![0xff; 28],
        Sha256::digest(b"a one-time key")[..28].to_vec(),
        Sha256::digest(b"another one-time key")[..28].to_vec(),
    ];
    let contexts: Vec<[u8; 32]> = (0..4)
        .map(|i| Sha256::digest(format!("a Lovejoin withdraw {i}").as_bytes()).into())
        .collect();
    let mut checked = 0;
    for register in registers() {
        let (g, u) = (register.generator(), register.public_value());
        let (g_hex, u_hex) = (
            hex::encode(g.to_compressed()),
            hex::encode(u.to_compressed()),
        );
        // The spend's challenge, blake2b-224 of g ‖ T ‖ u ‖ vkh, as a scalar.
        let spend_challenge = |t: &[u8], vkh: &[u8]| -> Scalar {
            let c = fiat_shamir_heuristic(
                g_hex.clone(),
                hex::encode(t),
                u_hex.clone(),
                hex::encode(vkh),
            )
            .unwrap();
            let c: [u8; 32] = hex::decode(format!("{c:0>64}"))
                .unwrap()
                .try_into()
                .unwrap();
            scalar_mod_q(&c)
        };
        let mut fresh = |r: &Scalar, t: &[u8; 48], what: &str| {
            assert_eq!(&(g * r).to_compressed(), t, "{what}: its nonce");
            assert!(!commitments.contains(t), "{what}: a certificate's T_x");
            assert!(
                !nonces.contains(&r.to_bytes_be()),
                "{what}: a certificate's k_x"
            );
            checked += 1;
        };
        for (source, mut draw) in sources(seen) {
            for vkh in &vkhs {
                let aux = draw.bytes32();
                let r = spend_nonce(x, &g.to_compressed(), &u.to_compressed(), vkh, &aux);
                let t = (g * r).to_compressed();
                let z = r + spend_challenge(&t, vkh) * x.scalar();
                assert!(
                    prove(
                        &g_hex,
                        &u_hex,
                        &hex::encode(z.to_bytes_be()),
                        &hex::encode(t),
                        &hex::encode(vkh)
                    )
                    .unwrap(),
                    "{source}: a spend proof, as the prover makes one"
                );
                fresh(&r, &t, &format!("{source}'s spend proof"));
            }
        }
        for vkh in &vkhs {
            let register = seedelf_crypto::register::Register::new(g_hex.clone(), u_hex.clone());
            let (z, t) = create_proof(register, x.scalar(), hex::encode(vkh)).unwrap();
            let t: [u8; 48] = hex::decode(t).unwrap().try_into().unwrap();
            let z = scalar_at(&hex::decode(z).unwrap(), 0);
            let r = z - spend_challenge(&t, vkh) * x.scalar();
            fresh(&r, &t, "create_proof");
        }
        for ctx in &contexts {
            let proof = prove_schnorr(&g, &x.scalar(), ctx).unwrap();
            assert!(verify_schnorr(&g, &u, &proof, ctx));
            let c = reduce(&fs_hash_schnorr(
                &g.to_compressed(),
                &u.to_compressed(),
                &proof.t,
                ctx,
            ));
            let r = scalar_at(&proof.z, 0) - c * x.scalar();
            fresh(&r, &proof.t, "Lovejoin's owner proof");
        }
    }
    assert_eq!(checked, 4 * (7 * 4 + 4 + 4));
}

/// The bins of a scalar's top byte, for a scalar uniform in [0, q): 0x00 to
/// 0x73, q's own top byte, each weighted by its share of [0, q): 1 for all
/// but the last, which holds only q's fraction of 2²⁴⁸ past 0x73·2²⁴⁸.
fn top_byte_weights() -> Vec<f64> {
    let q = hex::decode(GROUP_ORDER).unwrap();
    let last = q[1..]
        .iter()
        .rev()
        .fold(0.0, |acc, b| (acc + f64::from(*b)) / 256.0);
    let mut weights = vec![1.0; usize::from(q[0]) + 1];
    *weights.last_mut().unwrap() = last;
    weights
}

/// Pearson's chi-square statistic of the top bytes `tops` against
/// [`top_byte_weights`]: 116 bins, so 115 degrees of freedom.
fn chi_square(tops: &[u8]) -> f64 {
    let weights = top_byte_weights();
    let total: f64 = weights.iter().sum();
    let mut counts = vec![0u64; weights.len()];
    for top in tops {
        counts[usize::from(*top)] += 1;
    }
    let n = tops.len() as f64;
    counts
        .iter()
        .zip(&weights)
        .map(|(observed, weight)| {
            let expected = n * weight / total;
            (*observed as f64 - expected).powi(2) / expected
        })
        .sum()
}

/// The chi-square value a sample must stay under, at significance 10⁻³ for
/// `df` degrees of freedom, by Wilson and Hilferty's approximation (good to
/// a few tenths here): about 167.7 for 115.
fn threshold(df: f64) -> f64 {
    let z = 3.090_232_306;
    let a = 2.0 / (9.0 * df);
    df * (1.0 - a + z * a.sqrt()).powi(3)
}

/// The bias sweep's size: 2¹⁵ certificates, each of another statement (2¹⁶
/// guards no better, at twice the time in CI).
const BIAS_COUNT: usize = 1 << 15;

/// The `i`-th statement of the bias sweep: its network, messaging key and
/// policy from i's three low bits, its 32-byte name ending in the rest.
fn bias_statement(i: usize, register: &Register) -> (Seedelf, usize) {
    let network = if i & 1 == 0 {
        NETWORK_PREPROD
    } else {
        NETWORK_MAINNET
    };
    let policy = policies()[(i >> 2) & 1];
    let mut name = name(32);
    name[28..].copy_from_slice(&((i >> 3) as u32).to_be_bytes());
    (
        Seedelf::new(Chain::new(network, policy).unwrap(), &name, *register).unwrap(),
        (i >> 1) & 1,
    )
}

/// One in this many of the bias sweep's certificates also has its k_x
/// derived again from §21.4's message, and the control taken: 2¹⁴ of them.
const CONTROL_EVERY: usize = 2;

/// The nonces' bias. Over 2¹⁵ certificates of different statements under an
/// aux stuck at all-zero, the recovered k_x and k_m are all different, and
/// their top bytes pass a chi-square test against the uniform distribution
/// on [0, q) at 10⁻³ (the statistic is fixed by the fixed keys and
/// statements).
///
/// The control: k_x is HMAC-SHA-512 of §21.4's message, reduced from 64
/// bytes, and for one certificate in [`CONTROL_EVERY`] the test derives it
/// again from that message (and finds the recovered nonce). The same
/// statistic over those HMAC outputs' first 32 bytes reduced (`scalar_mod_q`
/// of 32 bytes, which 2²⁵⁶ ≈ 2.2q leaves uneven: the lowest tenth of [0, q)
/// comes up half again as often) fails it several times over, at a quarter
/// of the sample, so the test would catch that slip. Spread over the threads
/// the machine gives, at most four.
#[test]
fn the_nonces_top_bytes_are_uniform_under_a_stuck_source() {
    let register = datum_register("alice", "the bias sweep's register");
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
    let parts: Vec<Vec<(Scalar, Scalar, Option<Scalar>)>> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .map(|worker| {
                let register = &register;
                scope.spawn(move || {
                    let (x, messaging) = keys();
                    let mut draw = Scripted::new(|| [0x00; 32]);
                    (worker..BIAS_COUNT)
                        .step_by(workers)
                        .map(|i| {
                            let (seedelf, m) = bias_statement(i, register);
                            let messaging = &messaging[m];
                            let certificate =
                                Certificate::make_with(&x, messaging, &seedelf, &mut draw).unwrap();
                            assert_eq!(draw.drain(), vec![[0x00; 32]]);
                            let bytes = certificate.to_bytes();
                            let proof = bytes.len() - 96;
                            let c = scalar_at(&bytes, proof);
                            let k_x = scalar_at(&bytes, proof + 32) - c * x.scalar();
                            let k_m = scalar_at(&bytes, proof + 64) - c * messaging.scalar();
                            if i % CONTROL_EVERY != 0 {
                                return (k_x, k_m, None);
                            }
                            // k_x's HMAC from §21.4's message: the recovered
                            // nonce is its 64 bytes reduced, the control its
                            // first 32.
                            let t_m: G1Affine =
                                (certificate.handle().register().generator() * k_m).to_affine();
                            let okm = hedge_okm(
                                &x.scalar(),
                                &nonce_x_message(&bytes[..proof], &t_m, &[0x00; 32]),
                            );
                            assert_eq!(scalar_mod_q(&okm[..]), k_x);
                            (k_x, k_m, Some(scalar_mod_q(&okm[..32])))
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let all: Vec<&(Scalar, Scalar, Option<Scalar>)> = parts.iter().flatten().collect();
    assert_eq!(all.len(), BIAS_COUNT);
    let distinct: HashSet<[u8; 32]> = all
        .iter()
        .flat_map(|(k_x, k_m, _)| [k_x.to_bytes_be(), k_m.to_bytes_be()])
        .collect();
    assert_eq!(distinct.len(), 2 * BIAS_COUNT, "a nonce repeated");
    let top = |scalar: &Scalar| scalar.to_bytes_be()[0];
    let df = (top_byte_weights().len() - 1) as f64;
    let limit = threshold(df);
    assert!((167.0..168.5).contains(&limit), "{limit}");
    let short: Vec<u8> = all
        .iter()
        .filter_map(|one| one.2.as_ref())
        .map(top)
        .collect();
    assert_eq!(short.len(), BIAS_COUNT / CONTROL_EVERY);
    let (k_x, k_m, short) = (
        chi_square(&all.iter().map(|one| top(&one.0)).collect::<Vec<_>>()),
        chi_square(&all.iter().map(|one| top(&one.1)).collect::<Vec<_>>()),
        chi_square(&short),
    );
    eprintln!(
        "chi-square, {df} df, limit {limit:.1}: k_x {k_x:.1}, k_m {k_m:.1}, a 32-byte reduction {short:.1}"
    );
    assert!(
        k_x < limit,
        "k_x's top bytes: chi-square {k_x}, over {limit}"
    );
    assert!(
        k_m < limit,
        "k_m's top bytes: chi-square {k_m}, over {limit}"
    );
    assert!(
        short > 3.0 * limit,
        "a 32-byte reduction passed: chi-square {short}, under three times {limit}"
    );
}
