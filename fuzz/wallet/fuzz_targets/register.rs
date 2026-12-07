//! The funds scan's register decode (seedelf-crypto's `Register`): every
//! datum at the wallet contract is 96 bytes anyone can put there, and the
//! scan decodes both points with blst and multiplies the generator by the
//! Seedelf key, Messages on or off. The input is cut in two and read as the
//! datum's two hex strings; a first byte with its top bit set leaves the
//! halves as raw text, for what isn't hex at all.
#![no_main]

use blstrs::Scalar;
use seedelf_crypto::register::Register;
use seedelf_fuzz_wallet::fuzz;

fuzz!(|data: &[u8]| {
    let Some((&how, rest)) = data.split_first() else {
        return;
    };
    let (g, u) = rest.split_at(rest.len() / 2);
    let text = |bytes: &[u8]| {
        if how & 0x80 == 0 {
            hex::encode(bytes)
        } else {
            String::from_utf8_lossy(bytes).into_owned()
        }
    };
    let register = Register::new(text(g), text(u));
    // A fixed key: the scan's question is whether [x]g is u.
    let x = Scalar::from(0x5eed_e1f0_0000_0000_u64 | u64::from(how));
    let owned = register.is_owned(x);
    let valid = register.is_valid();
    let _ = register.to_vec();
    if let Ok(true) = valid {
        // A register the wallet would pay: re-randomized, it's still one.
        let again = register
            .clone()
            .rerandomize()
            .expect("a valid register re-randomizes");
        assert_eq!(again.is_valid().ok(), Some(true));
    }
    if let Ok(true) = owned {
        assert_eq!(
            valid.ok(),
            Some(true),
            "an owned register isn't a valid one"
        );
    }
});
