//! One wallet on two networks, through the public API (docs/protocol.md
//! §21.2 to §21.5, §21.7; docs/joint-security.md §7.6).
//!
//! One recovery phrase gives one Seedelf key x, the same on preprod and on
//! mainnet, and a messaging key x_m for each. Both networks run one Seedelf
//! policy (seedelf-core's `constants.rs`), so the policy tells no
//! certificate of one from the other's: the network byte does, in the
//! statement and in h_S's hash.
//!
//! The Seedelf here is the worst case: the same name and the same register
//! on both networks, as one copied from a network to the other is. The keys
//! are the ones the web wallet derives, from seedelf-crypto.
//!
//! - One phrase gives three keys, no two alike, and the derivation's network
//!   bytes are the certificate's.
//! - Each network's certificate reads under its own chain alone, and so does
//!   every mix of the two: the fields that differ between them (the network
//!   byte, m_S, c, z_x and z_m) taken from either, all 32 ways, under both
//!   chains. A preprod certificate with mainnet's byte written in is one of
//!   them.
//! - A withdrawal takes down its own network's certificate alone, and only
//!   that network's key makes it.

use seedelf_crypto::derivation::{
    MESSAGING_GENERATION_V1, MESSAGING_MAINNET, MESSAGING_PREPROD, messaging_key_v1, seedelf_key_v1,
};
use seedelf_messaging::session::{
    Certificate, Chain, NETWORK_MAINNET, NETWORK_PREPROD, POLICY_LEN, Seedelf, Withdrawal,
};
use seedelf_messaging::{Error, Register, SecretKey, matches_register, rerandomize_register};

/// BIP39's all-`abandon` test phrase: no wallet's.
const PHRASE: &str =
    "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/// A full name: the Seedelf prefix, then 28 bytes.
const NAME: [u8; 32] = [
    0x5e, 0xed, 0x0e, 0x1f, 0x74, 0x77, 0x6f, 0x20, 0x6e, 0x65, 0x74, 0x77, 0x6f, 0x72, 0x6b, 0x73,
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
];

/// Variant 1's Seedelf policy: the same on preprod and on mainnet.
fn policy() -> [u8; POLICY_LEN] {
    hex::decode("84967d911e1a10d5b4a38441879f374a07f340945bcf9e7697485255")
        .unwrap()
        .try_into()
        .unwrap()
}

fn preprod() -> Chain {
    Chain::new(NETWORK_PREPROD, policy()).unwrap()
}

fn mainnet() -> Chain {
    Chain::new(NETWORK_MAINNET, policy()).unwrap()
}

/// The phrase's keys, as the web wallet derives them: the Seedelf key x,
/// which takes no network, and the messaging key of each network.
struct Wallet {
    x: SecretKey,
    m_preprod: SecretKey,
    m_mainnet: SecretKey,
}

fn wallet() -> Wallet {
    let messaging = |network: u8| {
        SecretKey::from_scalar(
            messaging_key_v1(PHRASE, 0, network, MESSAGING_GENERATION_V1).unwrap(),
        )
        .unwrap()
    };
    Wallet {
        x: SecretKey::from_scalar(seedelf_key_v1(PHRASE, 0).unwrap()).unwrap(),
        m_preprod: messaging(MESSAGING_PREPROD),
        m_mainnet: messaging(MESSAGING_MAINNET),
    }
}

/// One register of x and one name, as a Seedelf on each network, each with
/// the certificate the wallet makes for it there.
struct Twins {
    register: Register,
    preprod: (Seedelf, Certificate),
    mainnet: (Seedelf, Certificate),
}

fn twins(wallet: &Wallet) -> Twins {
    let register = rerandomize_register(&wallet.x.register());
    let on = |chain: Chain, messaging: &SecretKey| {
        let seedelf = Seedelf::new(chain, &NAME, register).unwrap();
        let certificate = Certificate::make(&wallet.x, messaging, &seedelf).unwrap();
        (seedelf, certificate)
    };
    Twins {
        register,
        preprod: on(preprod(), &wallet.m_preprod),
        mainnet: on(mainnet(), &wallet.m_mainnet),
    }
}

/// One phrase: one Seedelf key, whatever the network, and a messaging key
/// for each, no two of the three alike. The network bytes the messaging
/// key's derivation takes are the ones a certificate's statement holds.
#[test]
fn one_phrase_gives_one_seedelf_key_and_a_messaging_key_for_each_network() {
    assert_eq!(
        (MESSAGING_PREPROD, MESSAGING_MAINNET),
        (NETWORK_PREPROD, NETWORK_MAINNET)
    );
    let wallet = wallet();
    assert!(!matches_register(
        &wallet.m_preprod,
        &wallet.m_mainnet.register()
    ));
    assert!(!matches_register(&wallet.x, &wallet.m_preprod.register()));
    assert!(!matches_register(&wallet.x, &wallet.m_mainnet.register()));
    // The same register is x's on either network: x has no network in it.
    let twins = twins(&wallet);
    assert!(matches_register(&wallet.x, &twins.register));
    assert_eq!(twins.preprod.0.register(), twins.mainnet.0.register());
    assert_eq!(twins.preprod.0.name(), twins.mainnet.0.name());
    assert_eq!(
        twins.preprod.0.chain().policy(),
        twins.mainnet.0.chain().policy()
    );
    assert_ne!(twins.preprod.0, twins.mainnet.0);
}

/// The same name and register on both networks, certified on each with that
/// network's key. Each certificate reads under its own chain alone. Its
/// messaging register is its network's own: another base, since h_S hashes
/// the network byte, and another key's value on it. And no mix of the two
/// certificates reads under either chain: of the five fields they differ in
/// (the network byte, m_S, c, z_x and z_m), each taken from either, only the
/// two whole certificates check, each under its own chain.
#[test]
fn a_certificate_of_one_network_is_never_the_others() {
    let wallet = wallet();
    let twins = twins(&wallet);
    let (seedelf_p, certificate_p) = &twins.preprod;
    let (seedelf_m, certificate_m) = &twins.mainnet;
    let (bytes_p, bytes_m) = (certificate_p.to_bytes(), certificate_m.to_bytes());

    assert_eq!(
        Certificate::from_bytes(&preprod(), &bytes_p).as_ref(),
        Ok(certificate_p)
    );
    assert_eq!(
        Certificate::from_bytes(&mainnet(), &bytes_m).as_ref(),
        Ok(certificate_m)
    );
    assert_eq!(
        Certificate::from_bytes(&mainnet(), &bytes_p).err(),
        Some(Error::InvalidCertificate)
    );
    assert_eq!(
        Certificate::from_bytes(&preprod(), &bytes_m).err(),
        Some(Error::InvalidCertificate)
    );
    assert!(certificate_p.is_for(seedelf_p) && !certificate_p.is_for(seedelf_m));
    assert!(certificate_m.is_for(seedelf_m) && !certificate_m.is_for(seedelf_p));

    // Each network's messaging register: its own base and its own key's value.
    let (handle_p, handle_m) = (certificate_p.handle(), certificate_m.handle());
    assert_eq!(handle_p, &seedelf_p.handle(&wallet.m_preprod).unwrap());
    assert_eq!(handle_m, &seedelf_m.handle(&wallet.m_mainnet).unwrap());
    assert_ne!(
        handle_p.register().generator_bytes(),
        handle_m.register().generator_bytes()
    );
    assert_ne!(
        handle_p.register().public_value_bytes(),
        handle_m.register().public_value_bytes()
    );
    assert!(matches_register(&wallet.m_preprod, handle_p.register()));
    assert!(matches_register(&wallet.m_mainnet, handle_m.register()));
    assert!(!matches_register(&wallet.m_mainnet, handle_p.register()));
    assert!(!matches_register(&wallet.m_preprod, handle_m.register()));
    // Neither is a register of x, nor on the Seedelf's own base.
    for handle in [handle_p, handle_m] {
        assert!(!matches_register(&wallet.x, handle.register()));
        assert_ne!(
            handle.register().generator_bytes(),
            twins.register.generator_bytes()
        );
    }

    // Where the two differ: the network byte, then m_S, c, z_x and z_m. All
    // else (version, generation, policy, name, g_S, u_S) is the same bytes.
    let m_at = 3 + POLICY_LEN + 1 + NAME.len() + 2 * 48;
    let fields = [
        1..2,
        m_at..m_at + 48,
        m_at + 48..m_at + 80,
        m_at + 80..m_at + 112,
        m_at + 112..m_at + 144,
    ];
    assert_eq!(bytes_p.len(), m_at + 144);
    assert_eq!(bytes_m.len(), bytes_p.len());
    for (at, (p, m)) in bytes_p.iter().zip(&bytes_m).enumerate() {
        let differs = fields.iter().any(|field| field.contains(&at));
        assert!(
            differs || p == m,
            "byte {at} differs outside the five fields"
        );
    }
    for field in &fields {
        assert_ne!(bytes_p[field.clone()], bytes_m[field.clone()], "{field:?}");
    }

    for mix in 0u32..32 {
        let mut bytes = bytes_p.clone();
        for (i, field) in fields.iter().enumerate() {
            if mix & (1 << i) != 0 {
                bytes[field.clone()].copy_from_slice(&bytes_m[field.clone()]);
            }
        }
        for (chain, whole) in [(preprod(), 0), (mainnet(), 31)] {
            let read = Certificate::from_bytes(&chain, &bytes);
            if mix == whole {
                assert!(read.is_ok(), "mix {mix:05b} under its own chain");
            } else {
                assert_eq!(
                    read.err(),
                    Some(Error::InvalidCertificate),
                    "mix {mix:05b} under network {}",
                    chain.network()
                );
            }
        }
    }
}

/// A withdrawal is its network's: only that network's messaging key makes
/// one for that network's certificate, it checks against that certificate
/// alone, and it doesn't read under the other chain, as it is or with the
/// other network's byte written in.
#[test]
fn a_withdrawal_takes_down_its_own_networks_certificate_alone() {
    let wallet = wallet();
    let twins = twins(&wallet);
    let (_, certificate_p) = &twins.preprod;
    let (_, certificate_m) = &twins.mainnet;

    let withdrawal_p = Withdrawal::make(&wallet.m_preprod, certificate_p).unwrap();
    let withdrawal_m = Withdrawal::make(&wallet.m_mainnet, certificate_m).unwrap();
    assert_eq!(withdrawal_p.check(certificate_p), Ok(()));
    assert_eq!(withdrawal_m.check(certificate_m), Ok(()));
    assert_eq!(
        withdrawal_p.check(certificate_m),
        Err(Error::InvalidWithdrawal)
    );
    assert_eq!(
        withdrawal_m.check(certificate_p),
        Err(Error::InvalidWithdrawal)
    );
    assert_ne!(
        certificate_p.listing_digest(),
        certificate_m.listing_digest()
    );

    // The other network's key makes none, and the Seedelf key makes none.
    for (key, certificate) in [
        (&wallet.m_mainnet, certificate_p),
        (&wallet.m_preprod, certificate_m),
        (&wallet.x, certificate_p),
        (&wallet.x, certificate_m),
    ] {
        assert_eq!(
            Withdrawal::make(key, certificate).err(),
            Some(Error::NotForThisKey)
        );
    }

    // Under the other chain it doesn't read; with that chain's byte written
    // in it reads, and checks against neither certificate.
    let bytes = withdrawal_p.to_bytes();
    assert_eq!(
        Withdrawal::from_bytes(&mainnet(), &bytes).err(),
        Some(Error::InvalidWithdrawal)
    );
    let mut moved = bytes.clone();
    moved[1] = NETWORK_MAINNET;
    let moved = Withdrawal::from_bytes(&mainnet(), &moved).unwrap();
    assert_eq!(moved.check(certificate_m), Err(Error::InvalidWithdrawal));
    assert_eq!(moved.check(certificate_p), Err(Error::InvalidWithdrawal));
    // And with mainnet's digest written in too: the proof is preprod's key's,
    // on preprod's base.
    let mut renamed = bytes;
    renamed[1] = NETWORK_MAINNET;
    renamed[2..34].copy_from_slice(&certificate_m.listing_digest());
    let renamed = Withdrawal::from_bytes(&mainnet(), &renamed).unwrap();
    assert_eq!(renamed.check(certificate_m), Err(Error::InvalidWithdrawal));
}
