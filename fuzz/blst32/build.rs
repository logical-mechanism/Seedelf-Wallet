//! blst's C alone, with 32-bit limbs, as the wallet's WebAssembly module
//! runs it: no assembly, the generic code, and wasm32's own flags
//! (`-ffreestanding`, the scratch limit). On x86-64 blst picks 64-bit limbs
//! by `__x86_64__`, so that's undefined for this one file, which includes
//! nothing but `<stddef.h>`. The bindings are the same on every target (a
//! limb is `u64` there, two of C's here, little-endian), as they are for
//! wasm32. fuzz/run.sh puts this file in a copy of the blst crate and
//! points the wallet's fuzz build at it; nothing else is changed.
use std::path::PathBuf;

fn main() {
    let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let source = dir.join("blst").join("src");
    let mut cc = cc::Build::new();
    cc.compiler("clang")
        .file(source.join("server.c"))
        .flag("-U__x86_64__")
        .flag("-U__x86_64")
        .define("__BLST_NO_ASM__", None)
        .define("SCRATCH_LIMIT", "(45 * 1024)")
        .flag("-ffreestanding")
        .flag("-fno-builtin")
        .flag("-fsanitize=address,fuzzer-no-link")
        .flag("-fno-omit-frame-pointer")
        .flag("-g")
        .opt_level(2)
        .warnings(false);
    cc.compile("blst");
    println!("cargo:rerun-if-changed=build.rs");
    // What blstrs reads of the crate's build (its headers).
    println!(
        "cargo:BINDINGS={}",
        dir.join("blst").join("bindings").display()
    );
    println!("cargo:C_SRC={}", source.display());
}
