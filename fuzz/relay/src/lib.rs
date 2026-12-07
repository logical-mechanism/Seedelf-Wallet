//! What the relay's fuzz targets share: libFuzzer's entry point, and the
//! crate's refusals named as the vector files name them, so each target can
//! hold the relay's own copy of a check to seedelf-messaging's on the same
//! bytes. The relay keeps its copies because the data layer can't take them
//! from that crate (seedelf-data's api/src/messaging/check.rs and
//! certificate.rs), and until now only the vector files held the two together.

use seedelf_messaging::Error;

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
            // A closure, so a target's early `return` ends its own run.
            let run = |$data: &[u8]| $body;
            run(input);
            0
        }
    };
}

/// A refusal's name in snake case, as the vector files and the wallet's
/// bindings name it: `InvalidCertificate` is `invalid_certificate`.
pub fn code(error: &Error) -> String {
    let name = format!("{error:?}");
    let mut out = String::new();
    for (i, c) in name.split('(').next().unwrap_or("").chars().enumerate() {
        if c.is_ascii_uppercase() && i > 0 {
            out.push('_');
        }
        out.push(c.to_ascii_lowercase());
    }
    out
}

/// The Seedelf policy both pools run, as the relay holds it.
pub fn policy() -> [u8; 28] {
    seedelf_data_api::messaging::certificate::POLICY
}
