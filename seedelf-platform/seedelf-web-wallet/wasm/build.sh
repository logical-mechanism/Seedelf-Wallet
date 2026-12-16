#!/usr/bin/env bash
# Build the seedelf-wasm crate into an ES module under ./pkg; or, given its
# Cargo.toml, another crate of the workspace into one under its own pkg/: the
# pay page's (../pay/wasm/Cargo.toml). Each builds alone, so Cargo settles its
# features alone: the pay page's crate takes seedelf-wasm without its exports.
#
# Needs: the Rust toolchain seedelf-platform/rust-toolchain.toml pins, with
# its wasm32-unknown-unknown target, clang with a wasm32 backend (blst is C
# code), llvm-ar, and wasm-bindgen-cli at the exact version of the
# wasm-bindgen crate in Cargo.lock.
#
# The crates are the ones Cargo.lock records (--locked: the build stops rather
# than resolve others), and no path on this machine goes into the module
# (--remap-path-prefix), so the same commit and toolchain give the same bytes
# on any machine (launch review #61). The toolchain is the pinned Rust and
# wasm-bindgen, and clang, which nothing pins: the end prints which.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
workspace="$(cd "$here/../.." && pwd)"
crate="$(cd "$(dirname "${1:-$here/Cargo.toml}")" && pwd)"
lib="$(sed -n 's/^name = "\(.*\)"$/\1/p' "$crate/Cargo.toml" | head -1 | tr - _)"
target="${CARGO_TARGET_DIR:-$workspace/target}"

if [[ ! -f "$workspace/Cargo.lock" ]]; then
  echo "$workspace/Cargo.lock is missing: it's tracked in git, and the build uses only the crates it records." >&2
  exit 1
fi

export CC_wasm32_unknown_unknown="${CC_wasm32_unknown_unknown:-clang}"
if [[ -z "${AR_wasm32_unknown_unknown:-}" ]]; then
  # Ubuntu ships llvm-ar with a version suffix.
  AR_wasm32_unknown_unknown="$(command -v llvm-ar || compgen -c llvm-ar- | sort -V | tail -1 || true)"
  export AR_wasm32_unknown_unknown
fi
if [[ -z "$AR_wasm32_unknown_unknown" ]]; then
  echo "llvm-ar not found; install llvm or set AR_wasm32_unknown_unknown" >&2
  exit 1
fi

wanted="$(grep -A1 '^name = "wasm-bindgen"$' "$workspace/Cargo.lock" | sed -n 's/^version = "\(.*\)"$/\1/p')"
have="$(wasm-bindgen --version 2>/dev/null | awk '{print $2}' || true)"
if [[ "$have" != "$wanted" ]]; then
  echo "wasm-bindgen-cli $wanted required (found: ${have:-none})." >&2
  echo "Install it with: cargo install wasm-bindgen-cli --version $wanted --locked" >&2
  exit 1
fi

# Panic messages carry source paths: each is named from where it sits under
# these stand-ins, never from this machine's disk (the last match wins, so the
# target folder, inside the workspace by default, comes after it).
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
sysroot="$(rustc --print sysroot)"
remap=(
  "--remap-path-prefix=$workspace=/seedelf-platform"
  "--remap-path-prefix=$target=/target"
  "--remap-path-prefix=$cargo_home/registry/src=/cargo/registry/src"
  "--remap-path-prefix=$cargo_home/git/checkouts=/cargo/git/checkouts"
  "--remap-path-prefix=$sysroot=/rustc/sysroot"
)
# The encoded form keeps a path with a space whole; it replaces RUSTFLAGS.
CARGO_ENCODED_RUSTFLAGS="$(IFS=$'\x1f'; echo "${remap[*]}")"
export CARGO_ENCODED_RUSTFLAGS

# wasm-release (the workspace Cargo.toml) is release built for size.
cargo build --locked --manifest-path "$crate/Cargo.toml" --target wasm32-unknown-unknown --profile wasm-release
# The reset function lets the extension replace an instance that trapped
# (extension/src/background/wasm.ts).
wasm-bindgen --target web --experimental-reset-state-function --out-dir "$crate/pkg" \
  "$target/wasm32-unknown-unknown/wasm-release/$lib.wasm"

wasm="$crate/pkg/${lib}_bg.wasm"
# The check the remapping is for: nothing under a home folder.
if grep -aq -e "$HOME/" -e "/home/" "$wasm"; then
  echo "The module still carries a local path:" >&2
  grep -ao -e "$HOME/[[:print:]]*" -e "/home/[[:print:]]*" "$wasm" | sort -u | head -5 >&2
  exit 1
fi
# A crate that lists its exports (exports.txt) exports those and nothing
# else: none of the wallet's reach the pay page's module.
if [[ -f "$crate/exports.txt" ]]; then
  built="$(grep -oE '^export (function|class) [A-Za-z0-9_]+' "$crate/pkg/$lib.d.ts" | awk '{print $3}' | sort)"
  if [[ "$built" != "$(grep -v '^#' "$crate/exports.txt" | sort)" ]]; then
    echo "The module's exports aren't the ones $crate/exports.txt lists:" >&2
    diff <(grep -v '^#' "$crate/exports.txt" | sort) <(echo "$built") >&2 || true
    exit 1
  fi
fi
echo "Built $(du -h "$wasm" | cut -f1) ($(gzip -9 -c "$wasm" | wc -c | awk '{printf "%d KB", $1 / 1024}') gzipped) -> $crate/pkg"
# The Rust cargo ran: rust-toolchain.toml pins it, but a RUSTUP_TOOLCHAIN or
# RUSTC left in the shell overrides the pin (chunk 51, b1#2). Its release and
# commit, from rustc -vV, for the release record too.
echo "Rust: $("${RUSTC:-rustc}" -vV 2>/dev/null | awk '/^release: /{r=$2} /^commit-hash: /{c=$2} END{if (!r) exit 1; printf "%s (%s)", r, c}' || echo unknown)"
# blst's C goes through this compiler, and another version gives another
# module: for the release record, never a check.
echo "C compiler: $("$CC_wasm32_unknown_unknown" --version 2>/dev/null | sed -n 1p || echo unknown)"
