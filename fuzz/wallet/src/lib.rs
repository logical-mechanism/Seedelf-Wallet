//! What the wallet's fuzz targets share: libFuzzer's entry point, and the
//! fixed readers the targets hand strangers' bytes to. Every key here is a
//! test key out of the crate's own vector files (`fixtures.rs` is written
//! from them by `../seeds.py` when the harness is built).

use std::sync::OnceLock;

use seedelf_messaging::session::{Chain, Conversation, Handle, Seedelf};
use seedelf_messaging::{Register, SecretKey};

pub mod fixtures;

/// Defines libFuzzer's `LLVMFuzzerTestOneInput` from a closure over the
/// input's bytes. A panic aborts (the profile's `panic = "abort"`), which
/// libFuzzer keeps as a crash with the input that made it.
#[macro_export]
macro_rules! fuzz {
    (|$data:ident: &[u8]| $body:block) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn LLVMFuzzerTestOneInput(bytes: *const u8, len: usize) -> i32 {
            // libFuzzer hands a pointer that may be null for an empty input.
            let input: &[u8] = if len == 0 {
                &[]
            } else {
                unsafe { std::slice::from_raw_parts(bytes, len) }
            };
            $crate::checked();
            // A closure, so a target's early `return` ends its own run.
            let run = |$data: &[u8]| $body;
            run(input);
            0
        }
    };
}

/// Once, before a target's first input: this build's arithmetic gives the
/// vectors' answers. The 32-bit-limb build of blst is made by a build script
/// of this harness's own (`../blst32/build.rs`), and a build that computed
/// wrongly would refuse every input and find nothing, so it must fail here.
pub fn checked() {
    static CHECKED: std::sync::Once = std::sync::Once::new();
    CHECKED.call_once(|| {
        use seedelf_messaging::session::{Certificate, Reveal};
        // A certificate: three points decoded, a hash to the curve, two proofs.
        let chain = &chains()[usize::from(fixtures::GOOD_CERTIFICATE_NETWORK)];
        let good = unhex(fixtures::GOOD_CERTIFICATE);
        let certificate =
            Certificate::from_bytes(chain, &good).expect("the vectors' certificate checks");
        assert_eq!(certificate.to_bytes(), good);
        // A reveal, at the conversation's reader.
        let reveal = Reveal::from_bytes(&answered().chain, &unhex(fixtures::GOOD_REVEAL))
            .expect("the vectors' reveal reads");
        responder()
            .verify_reveal(&reveal)
            .expect("the vectors' reveal verifies");
        // The funds scan: the key owns its own register, and no other key does.
        let scalar = |hex: &str| {
            Option::<blstrs::Scalar>::from(blstrs::Scalar::from_bytes_be(
                &unhex(hex).try_into().expect("32 bytes"),
            ))
            .expect("a fixture's scalar")
        };
        let owned = seedelf_crypto::register::Register::new(
            fixtures::OWNED_GENERATOR.to_owned(),
            fixtures::OWNED_PUBLIC_VALUE.to_owned(),
        );
        assert_eq!(owned.is_owned(scalar(fixtures::OWNER_KEY)).ok(), Some(true));
        assert_eq!(
            owned.is_owned(scalar(fixtures::REVEAL_RESPONDER_KEY)).ok(),
            Some(false)
        );
    });
}

pub fn unhex(hex: &str) -> Vec<u8> {
    hex::decode(hex).expect("a fixture is hex")
}

fn key(hex: &str) -> SecretKey {
    SecretKey::from_bytes(&unhex(hex).try_into().expect("32 bytes")).expect("a fixture's key")
}

fn chain(network: u8, policy: &str) -> Chain {
    Chain::new(network, unhex(policy).try_into().expect("28 bytes")).expect("a fixture's chain")
}

/// A reader a session of the vectors writes to: its messaging key, the
/// handle its Seedelf gives that key, and the conversation's `t`.
pub struct Reader {
    pub key: SecretKey,
    pub handle: Handle,
    pub t: u64,
}

/// The session file's readers, one for each session started from a handle.
pub fn readers() -> &'static [Reader] {
    static READERS: OnceLock<Vec<Reader>> = OnceLock::new();
    READERS.get_or_init(|| {
        fixtures::SESSION_READERS
            .iter()
            .map(|r| {
                let key = key(r.key);
                let register = Register::from_bytes(
                    &unhex(r.generator).try_into().expect("48 bytes"),
                    &unhex(r.public_value).try_into().expect("48 bytes"),
                )
                .expect("a fixture's register");
                let seedelf = Seedelf::new(chain(r.network, r.policy), &unhex(r.name), register)
                    .expect("a fixture's Seedelf");
                let handle = seedelf.handle(&key).expect("a fixture's handle");
                Reader {
                    key,
                    handle,
                    t: r.t,
                }
            })
            .collect()
    })
}

/// The reveal file's first conversation, answered: its two keys and its two
/// stored states, and the chain its reveals are read under.
pub struct Answered {
    pub chain: Chain,
    pub initiator_key: SecretKey,
    pub responder_key: SecretKey,
    pub initiator_state: Vec<u8>,
    pub responder_state: Vec<u8>,
}

pub fn answered() -> &'static Answered {
    static ANSWERED: OnceLock<Answered> = OnceLock::new();
    ANSWERED.get_or_init(|| Answered {
        chain: chain(fixtures::REVEAL_NETWORK, fixtures::REVEAL_POLICY),
        initiator_key: key(fixtures::REVEAL_INITIATOR_KEY),
        responder_key: key(fixtures::REVEAL_RESPONDER_KEY),
        initiator_state: unhex(fixtures::REVEAL_INITIATOR_STATE),
        responder_state: unhex(fixtures::REVEAL_RESPONDER_STATE),
    })
}

/// The answered conversation at the side that was written to, from its
/// stored state: a fresh copy for each input.
pub fn responder() -> Conversation {
    Conversation::from_bytes(&answered().responder_state).expect("the vectors' state reads")
}

/// And at the side that wrote first.
pub fn initiator() -> Conversation {
    Conversation::from_bytes(&answered().initiator_state).expect("the vectors' state reads")
}

/// The two pools' chains under the vectors' Seedelf policy.
pub fn chains() -> &'static [Chain; 2] {
    static CHAINS: OnceLock<[Chain; 2]> = OnceLock::new();
    CHAINS.get_or_init(|| {
        [
            chain(0, fixtures::CERTIFICATE_POLICY),
            chain(1, fixtures::CERTIFICATE_POLICY),
        ]
    })
}
