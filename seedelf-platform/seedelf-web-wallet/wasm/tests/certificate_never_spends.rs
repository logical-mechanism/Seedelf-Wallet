//! A Seedelf's certificate is never a spend, on the deployed wallet contract
//! itself (gate 55h; protocol.md §21.4, "Never a spending proof";
//! joint-security.md rule 3).
//!
//! A certificate's x half is a Schnorr transcript (T_x, c, z_x) on the
//! Seedelf's own register (g_S, u_S), the register a spend at the wallet
//! contract proves. seedelf-messaging's
//! `the_spending_verifiers_refuse_a_certificates_transcript` shows
//! seedelf-crypto's off-chain verifiers refuse it. Here it's put to the
//! chain's own script: a certificate is made by the bindings, as the worker
//! makes one (`messaging::certificate`, with x and x_m from a phrase, as the
//! web wallet derives them), its x half is read from its bytes (§21.4:
//! T_x = [z_x]g_S − [c]u_S), and it's the redeemer of a spend of a UTxO at
//! the wallet contract whose datum is that register, built by seedelf-core's
//! `ScriptSpend` and run through its local evaluator (`eval`, Aiken's `uplc`)
//! against variant 1's deployed script, the reference UTxOs
//! `seedelf_core::eval::seedelf_references` bundles (`references.rs`, held to
//! the chain by seedelf-core's `eval_test.rs`). On both networks, for the
//! register and a payer's re-randomization of it, and under several one-time
//! keys, the wallet's own included:
//!
//! - the transcript as it is, (T_x, z_x), fails the script;
//! - and mauled, T′ = T_x + [c − t]u_S with z_x unchanged, a transcript under
//!   t: for t the chain's own challenge of T_x under the spend's vkh, under
//!   another vkh, one step further along (the chain's challenge of that T′),
//!   and an arbitrary t. Each fails the script;
//! - the control: x's real spend proof (`schnorr::create_proof`) for the same
//!   register and vkh, in the same transaction, passes the same evaluator, and
//!   the spend finishes (`measure_locally`). Without it a failure would prove
//!   nothing.
//!
//! # What the chain accepts
//!
//! seedelf-verification/CLAIMS.md, *What backs it*, kernel-checked (chunk
//! 48), on variant 1's deployed bytes:
//!
//! > | Seedelf wallet | `Seedelf.Every.wallet_accepts_iff` (`walletAccepts`,
//! > in the terms of its Aiken source, `wallet.ak`), any number of
//! > signatories | the kernel |
//!
//! The theorem, `Seedelf.Every.wallet_accepts_iff` in
//! seedelf-verification/Seedelf/Every/Typed.lean, says the deployed program
//! returns `()` for a typed V3 context exactly when `walletAccepts` holds,
//! and for a datum that's a register:
//!
//! > a `Register { generator, public_value }` moves exactly when
//! > `schnorr.prove(…)` holds and
//! > `list.has(transaction.extra_signatories, proof.vkh)`.
//!
//! with `schnorrProve g u z gr vkh` (the same file): "the three points
//! decompress, z and the Fiat-Shamir challenge c = blake2b_224(g ‖ g_r ‖ u ‖
//! vkh) decode into the scalar field (`expect Some`), and g^z = g_r · u^c".
//!
//! # Why a certificate meets it only through a collision
//!
//! For the datum (g_S, u_S) and a redeemer `Proof { z_b, g_r_b, vkh }` signed
//! by vkh, the chain takes (R, z) exactly when [z]g_S = R + [c′]u_S with
//! c′ = blake2b_224(g_S ‖ R ‖ u_S ‖ vkh) read big-endian: the wallet
//! contract's `schnorr.fiat_shamir_heuristic` (5b82530 lib/schnorr.ak;
//! `challenge` in seedelf-verification/Seedelf/Every/Prove.lean;
//! seedelf-crypto's `schnorr::fiat_shamir_heuristic`), over 172 bytes, three
//! compressed points and the 28-byte key hash. That is, R = [z]g_S − [c′]u_S
//! with c′ the hash of R itself. The certificate's x half has T_x =
//! [z_x]g_S − [c]u_S with c = SHA-256(`Seedelf-Messaging|v1|certificate` ‖
//! statement ‖ T_x ‖ T_m) mod q: seedelf-messaging's
//! `session::certificate::challenge`, over the label, the 177-to-208-byte
//! statement and both commitments. As it is (R = T_x, z = z_x), it passes only
//! if c′ = c, since u_S has prime order and isn't O: the chain's blake2b-224
//! of g_S ‖ T_x ‖ u_S ‖ vkh must equal, as an integer, the certificate's
//! SHA-256 of label ‖ statement ‖ T_x ‖ T_m reduced mod q (which must then
//! also be below 2²²⁴), a collision between the two challenge hashes. Mauled,
//! for any other c′, R = T_x + [c − c′]u_S is [z_x]g_S − [c′]u_S, a point
//! anyone computes from the register and any z, certificate or not: the chain
//! then needs blake2b_224(g_S ‖ [z_x]g_S − [c′]u_S ‖ u_S ‖ vkh) = c′, the fixed
//! point every forger without x is searching for, about 2²²⁴ hashes for each
//! vkh, and z_x is no better a z than any other. So the certificate gives a
//! spend only through a collision between the chain's challenge and its own.

use blstrs::{G1Affine, G1Projective, Scalar};
use pallas_crypto::hash::{Hash, Hasher};
use seedelf_core::address::wallet_contract;
use seedelf_core::build::{Chain, ScriptSpend};
use seedelf_core::constants::{VARIANT, get_config};
use seedelf_core::eval;
use seedelf_crypto::derivation::{messaging_key_v1, seedelf_key_v1};
use seedelf_crypto::lovejoin::reduce;
use seedelf_crypto::register::Register;
use seedelf_crypto::schnorr;
use seedelf_koios::koios::{ProtocolParameters, UtxoResponse};
use seedelf_messaging::session::HANDLE_BASE_DST;
use seedelf_wasm::api::one_time_key;
use seedelf_wasm::messaging::{
    self, Answer, CertificateRequest, CheckCertificateRequest, RegisterHex,
};
use serde_json::{Value, json};

/// The test wallet's recovery phrase: x and x_m come from it as the web
/// wallet derives them (derivation.rs's v1, and `messaging_key_v1`).
const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/// seedelf-messaging's challenge label (session/certificate.rs
/// `CERTIFICATE_LABEL`, crate-private there).
const CERTIFICATE_LABEL: &[u8] = b"Seedelf-Messaging|v1|certificate";

/// The network a spend is built on.
struct Network {
    /// The bindings' name for it.
    name: &'static str,
    /// The workspace's flag: `true` is preprod.
    flag: bool,
    /// Messages' network byte (protocol.md §21.2).
    byte: u8,
}

const NETWORKS: [Network; 2] = [
    Network {
        name: "preprod",
        flag: true,
        byte: 0x00,
    },
    Network {
        name: "mainnet",
        flag: false,
        byte: 0x01,
    },
];

/// The network's protocol parameters, from seedelf-core's fixtures (each
/// with its 350-entry V3 cost model).
fn params(network: &Network) -> ProtocolParameters {
    let rows: Value = serde_json::from_str(if network.flag {
        include_str!("../../../seedelf-core/tests/fixtures/epoch_params.json")
    } else {
        include_str!("../../../seedelf-core/tests/fixtures/epoch_params_mainnet.json")
    })
    .unwrap();
    let row = if rows.is_array() { &rows[0] } else { &rows };
    ProtocolParameters::from_koios(row).unwrap()
}

fn chain(network: &Network) -> Chain {
    Chain {
        params: params(network),
        network_flag: network.flag,
        config: get_config(VARIANT, network.flag).unwrap(),
    }
}

fn point(bytes: &[u8]) -> G1Projective {
    G1Projective::from(G1Affine::from_compressed(bytes.try_into().unwrap()).unwrap())
}

fn hex_point(point: &G1Projective) -> String {
    hex::encode(point.to_compressed())
}

/// A canonical scalar from 32 big-endian bytes.
fn scalar(bytes: &[u8]) -> Scalar {
    Scalar::from_bytes_be(bytes.try_into().unwrap()).unwrap()
}

/// A register of x on the base [d]G: what a payer who re-randomized the
/// Seedelf's register by d would put in a datum.
fn register_of(x: Scalar, d: Scalar) -> (G1Projective, G1Projective) {
    let root = Register::create(x).unwrap();
    let g = point(&hex::decode(&root.generator).unwrap()) * d;
    (g, g * x)
}

/// The wallet contract's challenge, `schnorr.fiat_shamir_heuristic` at
/// 5b82530: blake2b_224(g ‖ g_r ‖ u ‖ vkh), read big-endian. It's below
/// 2²²⁴, so a scalar as it is. Held to seedelf-crypto's copy, the one the
/// wallet proves with.
fn chain_challenge(g: &G1Projective, r: &G1Projective, u: &G1Projective, vkh: &Hash<28>) -> Scalar {
    let input = [
        &g.to_compressed()[..],
        &r.to_compressed(),
        &u.to_compressed(),
        vkh.as_ref(),
    ]
    .concat();
    let hash = cryptoxide::hashing::blake2b_224(&input);
    let theirs =
        schnorr::fiat_shamir_heuristic(hex_point(g), hex_point(r), hex_point(u), hex::encode(vkh))
            .unwrap();
    assert_eq!(theirs, hex::encode(hash));
    let mut wide = [0u8; 32];
    wide[4..].copy_from_slice(&hash);
    scalar(&wide)
}

/// A certificate's x half, read from its bytes (protocol.md §21.4):
/// `version ‖ network ‖ generation ‖ policy ‖ len(N) ‖ N ‖ g_S ‖ u_S ‖ m_S ‖
/// c ‖ z_x ‖ z_m`.
struct XHalf {
    g: G1Projective,
    u: G1Projective,
    t_x: G1Projective,
    c: Scalar,
    z_x: Scalar,
}

/// Reads the x half of `bytes`, a certificate under `network`, and checks
/// the reading: T_x = [z_x]g_S − [c]u_S, and c is §21.4's challenge,
/// SHA-256(label ‖ statement ‖ T_x ‖ T_m) mod q, with T_m = [z_m]h_S −
/// [c]m_S and h_S §21.3's hash of the Seedelf.
fn x_half(network: &Network, bytes: &[u8]) -> XHalf {
    let len = usize::from(bytes[31]);
    assert_eq!(bytes.len(), 272 + len);
    let at = 32 + len;
    let (g, u, m) = (
        point(&bytes[at..at + 48]),
        point(&bytes[at + 48..at + 96]),
        point(&bytes[at + 96..at + 144]),
    );
    let proof = at + 144;
    let statement = &bytes[..proof];
    let (c, z_x, z_m) = (
        scalar(&bytes[proof..proof + 32]),
        scalar(&bytes[proof + 32..proof + 64]),
        scalar(&bytes[proof + 64..proof + 96]),
    );
    let t_x = g * z_x - u * c;
    assert_eq!(bytes[1], network.byte);
    let (h, _) = messaging_register(bytes);
    let t_m = h * z_m - m * c;
    let hashed = cryptoxide::hashing::sha256(
        &[
            CERTIFICATE_LABEL,
            statement,
            &t_x.to_compressed(),
            &t_m.to_compressed(),
        ]
        .concat(),
    );
    assert_eq!(reduce(&hashed), c, "c is the certificate's own challenge");
    XHalf { g, u, t_x, c, z_x }
}

/// The messaging register (h_S, m_S) a certificate's bytes name: m_S as it
/// holds it, and h_S = hash_to_G1(network ‖ policy ‖ len(N) ‖ N ‖ g_S ‖ u_S)
/// (§21.3), the statement's network byte, then its bytes from the policy to
/// u_S.
fn messaging_register(bytes: &[u8]) -> (G1Projective, G1Projective) {
    let at = 32 + usize::from(bytes[31]);
    let base = [&bytes[1..2], &bytes[3..at + 96]].concat();
    (
        G1Projective::hash_to_curve(&base, HANDLE_BASE_DST, &[]),
        point(&bytes[at + 96..at + 144]),
    )
}

/// A wallet-contract UTxO of 20 ₳ whose inline datum is the register (g, u),
/// as Koios lists it.
fn contract_row(network: &Network, tx: u8, g: &G1Projective, u: &G1Projective) -> UtxoResponse {
    let wallet = wallet_contract(
        network.flag,
        get_config(VARIANT, network.flag)
            .unwrap()
            .contract
            .wallet_contract_hash,
    );
    let register = Register::new(hex_point(g), hex_point(u));
    serde_json::from_value(json!({
        "tx_hash": hex::encode([tx; 32]), "tx_index": 0,
        "address": wallet.to_bech32().unwrap(), "value": "20000000",
        "stake_address": null, "payment_cred": "", "epoch_no": 0, "block_height": 0,
        "block_time": 0, "datum_hash": null,
        "inline_datum": {
            "bytes": hex::encode(register.to_vec().unwrap()),
            "value": { "constructor": 0, "fields": [
                { "bytes": register.generator }, { "bytes": register.public_value },
            ]},
        },
        "reference_script": null, "asset_list": [], "is_spent": false,
    }))
    .unwrap()
}

/// One spend of `row` under the one-time key hash `vkh`, its change back to
/// the wallet, its one redeemer `(z, g_r)`: the same transaction for the
/// certificate's transcripts and the control. `ScriptSpend::proven` puts the
/// pair in the spend redeemer as it's given, `Proof { z_b, g_r_b, vkh }`, and
/// lists vkh as the transaction's signer.
fn spend(
    network: &Network,
    row: &UtxoResponse,
    change: &Register,
    vkh: Hash<28>,
    proof: &(String, String),
) -> ScriptSpend {
    ScriptSpend::new(&chain(network), std::slice::from_ref(row), change, vkh)
        .unwrap()
        .proven(|_, bound| {
            assert_eq!(bound, hex::encode(vkh));
            Ok(proof.clone())
        })
        .unwrap()
}

/// Runs the spend's draft through seedelf-core's evaluator against the
/// bundled variant-1 references: Ogmios's shape of answer.
fn evaluate(network: &Network, row: &UtxoResponse, spend: &ScriptSpend) -> Value {
    let draft = spend.draft().unwrap();
    let mut known = vec![eval::resolve_row(row).unwrap()];
    known.extend(eval::seedelf_references(network.flag).unwrap());
    eval::evaluate(
        &draft.tx_bytes.0,
        &known,
        &params(network).cost_model_v3,
        network.flag,
    )
    .unwrap()
}

/// The control: the wallet contract takes the spend, its one script measured
/// at input 0, and the whole spend finishes in the wallet.
fn assert_accepted(network: &Network, row: &UtxoResponse, spend: &ScriptSpend, what: &str) {
    let answer = evaluate(network, row, spend);
    let measured = answer["result"]
        .as_array()
        .unwrap_or_else(|| panic!("{what}: the control was refused: {answer}"));
    assert_eq!(measured.len(), 1, "{what}: {answer}");
    assert_eq!(measured[0]["validator"]["purpose"], "spend", "{what}");
    assert_eq!(measured[0]["validator"]["index"], 0, "{what}");
    spend
        .measure_locally(&[])
        .unwrap_or_else(|e| panic!("{what}: the control doesn't finish: {e}"));
}

/// Every certificate transcript: the wallet contract fails, at the spend
/// of input 0, the one script the transaction runs, and the spend can't
/// finish.
fn assert_refused(network: &Network, row: &UtxoResponse, spend: &ScriptSpend, what: &str) {
    let answer = evaluate(network, row, spend);
    assert!(
        answer.get("result").is_none(),
        "{what}: the wallet contract took a certificate's transcript as a spend: {answer}"
    );
    let failed = &answer["error"]["data"];
    assert_eq!(failed.as_array().map(Vec::len), Some(1), "{what}: {answer}");
    assert_eq!(failed[0]["validator"]["purpose"], "spend", "{what}");
    assert_eq!(failed[0]["validator"]["index"], 0, "{what}");
    let error = spend.measure_locally(&[]).err().unwrap().to_string();
    assert!(
        error.starts_with("The Seedelf contract refused this transaction (spending input 0:"),
        "{what}: {error}"
    );
}

/// The one-time key hashes a spend is signed under: two of the wallet's own
/// (seedelf-wasm's `one_time_key`, HKDF of x and a seed, as every Seedelf
/// spend's), and two fixed ones.
fn vkhs(x: &Scalar) -> Vec<Hash<28>> {
    let mut out: Vec<Hash<28>> = [[0x01u8; 32], [0xa7; 32]]
        .iter()
        .map(|seed| Hasher::<224>::hash(one_time_key(x, seed).public_key().as_ref()))
        .collect();
    out.push(Hash::new([0x00; 28]));
    out.push(Hash::new([0x5e; 28]));
    out
}

/// The certificate's transcript, mauled or not, never spends the register it
/// certifies, at the deployed wallet contract, while x's own proof in the same
/// transaction does.
#[test]
fn the_deployed_wallet_contract_refuses_a_certificates_transcript() {
    assert_eq!(VARIANT, 1, "variant 1 is the deployed contract");
    let x = seedelf_key_v1(PHRASE, 0).unwrap();
    let mut refused = 0;
    let mut accepted = 0;
    for network in &NETWORKS {
        let x_m = messaging_key_v1(PHRASE, 0, network.byte, 0).unwrap();
        assert_ne!(x, x_m);
        // The Seedelf's register: x's, on a base a payer re-randomized.
        let d_s = Scalar::from(0x5eed_0e1f_u64) * Scalar::from(0x0dd5_eed5_u64);
        let (g_s, u_s) = register_of(x, d_s);
        let name = [0x5e, 0xed, 0x0e, 0x1f, 0x00, 0x01, 0x02, 0x03];
        let made = messaging::certificate(
            x,
            x_m,
            CertificateRequest {
                network: network.name.to_string(),
                name: hex::encode(name),
                register: RegisterHex {
                    generator: hex_point(&g_s),
                    public_value: hex_point(&u_s),
                },
            },
        )
        .unwrap();
        let Answer::Done(made) = made else {
            panic!("the bindings refused the certificate: {made:?}")
        };
        // It checks, as the relay and every writer check it.
        assert!(
            messaging::check_certificate(CheckCertificateRequest {
                network: network.name.to_string(),
                certificate: made.certificate.clone(),
            })
            .unwrap()
            .done()
            .is_some()
        );
        let half = x_half(network, &hex::decode(&made.certificate).unwrap());
        assert_eq!(
            (half.g, half.u),
            (g_s, u_s),
            "the certificate names the register"
        );

        let change = {
            let (g, u) = register_of(x, Scalar::from(7u64));
            Register::new(hex_point(&g), hex_point(&u))
        };
        let signers = vkhs(&x);
        // The datum is the certified register itself (d = 1), and a payer's
        // re-randomization of it by a d the payer knows, under which
        // ([d]T_x, c, z_x) is a transcript too.
        for (tx, d, datum) in [
            (0x31u8, 1u64, "the certified register"),
            (0x32, 0x1d, "its re-randomization by 0x1d"),
        ] {
            let d = Scalar::from(d);
            let (g, u, t) = (half.g * d, half.u * d, half.t_x * d);
            assert_eq!(g * half.z_x, t + u * half.c, "a transcript under c");
            let row = contract_row(network, tx, &g, &u);
            for (i, vkh) in signers.iter().enumerate() {
                let what = |label: &str| format!("{}, {datum}, vkh {i}: {label}", network.name);
                // The chain's own challenge of T_x under this vkh and under
                // another, one step along it, and any t at all.
                let own = chain_challenge(&g, &t, &u, vkh);
                let other = chain_challenge(&g, &t, &u, &signers[(i + 1) % signers.len()]);
                let stepped = chain_challenge(&g, &(t + u * (half.c - own)), &u, vkh);
                let any = Scalar::from(0xc0ffee_u64);
                let mut transcripts = vec![("as it is".to_string(), t)];
                for (label, target) in [
                    ("mauled to the chain's challenge", own),
                    ("mauled to another vkh's challenge", other),
                    ("mauled one step further", stepped),
                    ("mauled to any t", any),
                ] {
                    let mauled = t + u * (half.c - target);
                    // A true transcript under `target`, for the same z_x.
                    assert_eq!(g * half.z_x, mauled + u * target);
                    transcripts.push((label.to_string(), mauled));
                }
                for (label, r) in &transcripts {
                    let proof = (hex::encode(half.z_x.to_bytes_be()), hex_point(r));
                    let spend = spend(network, &row, &change, *vkh, &proof);
                    assert_refused(network, &row, &spend, &what(label));
                    // seedelf-crypto's copy of the check agrees.
                    assert!(
                        !schnorr::prove(
                            &hex_point(&g),
                            &hex_point(&u),
                            &proof.0,
                            &proof.1,
                            &hex::encode(vkh)
                        )
                        .unwrap()
                    );
                    refused += 1;
                }

                // The control: x's own proof for the same register and vkh.
                let register = Register::new(hex_point(&g), hex_point(&u));
                let control = schnorr::create_proof(register, x, hex::encode(vkh)).unwrap();
                let spend = spend(network, &row, &change, *vkh, &control);
                assert_accepted(network, &row, &spend, &what("x's proof"));
                accepted += 1;
            }
        }
    }
    assert_eq!((refused, accepted), (80, 16));
}

/// joint-security.md §10, rule 8 (x_m never spends): the test it lacked, a
/// payment to a register of x_m that the funds scan doesn't find (chunk 56's
/// 56c; 56e). A Seedelf's messaging register (h_S, m_S), m_S = [x_m]h_S, is
/// public: its certificate on the relay's list names m_S, and anyone computes
/// h_S from the Seedelf. So anyone can pay a wallet-contract UTxO to it, or to
/// a re-randomization of it. The funds scan asks the Seedelf key alone whether
/// a register is the wallet's (balances.ts `ownedUtxos`, the binding's
/// `SeedelfKey::isOwned`, which is seedelf-crypto's `Register::is_owned` with
/// x): for each it's no, so no such UTxO is counted, proved or spent, and x_m,
/// which no funds method takes, never meets one. The control: the Seedelf's
/// own register, and re-randomizations of it, are found.
#[test]
fn a_payment_to_a_messaging_register_is_never_found_by_the_funds_scan() {
    let x = seedelf_key_v1(PHRASE, 0).unwrap();
    let owned = |g: &G1Projective, u: &G1Projective| {
        Register::new(hex_point(g), hex_point(u))
            .is_owned(x)
            .unwrap()
    };
    for network in &NETWORKS {
        let x_m = messaging_key_v1(PHRASE, 0, network.byte, 0).unwrap();
        let (g_s, u_s) = register_of(x, Scalar::from(0x5eed_0e1f_u64));
        let made = messaging::certificate(
            x,
            x_m,
            CertificateRequest {
                network: network.name.to_string(),
                name: hex::encode([0x5e, 0xed, 0x0e, 0x1f, 0x00, 0x01]),
                register: RegisterHex {
                    generator: hex_point(&g_s),
                    public_value: hex_point(&u_s),
                },
            },
        )
        .unwrap();
        let Answer::Done(made) = made else {
            panic!("the bindings refused the certificate: {made:?}")
        };
        let (h_s, m_s) = messaging_register(&hex::decode(&made.certificate).unwrap());
        assert_eq!(h_s * x_m, m_s, "the register is x_m's");
        for d in [
            Scalar::from(1u64),
            Scalar::from(7u64),
            Scalar::from(0x0dd5_eed5_u64) * Scalar::from(0xface_u64),
        ] {
            assert!(
                !owned(&(h_s * d), &(m_s * d)),
                "{}: a payment to x_m's register, re-randomized by {d:?}, found by the funds scan",
                network.name
            );
            assert!(
                owned(&(g_s * d), &(u_s * d)),
                "{}: the control, the Seedelf's own register re-randomized by {d:?}",
                network.name
            );
        }
    }
}
