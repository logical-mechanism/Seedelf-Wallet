#!/usr/bin/env bash
# Seedelf Messaging's byte readers, and the funds scan's, fuzzed under a memory checker (README.md beside this).
#
#   fuzz/run.sh build     builds every target into $FUZZ_OUT and writes the seed corpora
#   fuzz/run.sh run       fuzzes every target for $FUZZ_SECONDS, $FUZZ_JOBS at once, then replays what they kept
#                         through the wallet's built WebAssembly module, and writes $FUZZ_OUT/summary.txt
#   fuzz/run.sh smoke     build, then 20 seconds a target, one at a time: that the harness works
#
# Nothing is built inside the repository, and rust-toolchain.toml isn't touched: the build is in $FUZZ_OUT, by the
# nightly toolchain named on each cargo line (the sanitizer needs one), offline, from the crates the lockfiles name.
# Every run has an end and a ceiling: -max_total_time, -rss_limit_mb, a wall-clock timeout over it, and a memory cap on
# the process's scope. libFuzzer makes its own inputs, each at most -max_len bytes: nothing reads a stream.

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/.." && pwd)"
out="${FUZZ_OUT:-$HOME/.cache/seedelf-fuzz}"
seconds="${FUZZ_SECONDS:-900}"       # a target's fuzzing time
jobs="${FUZZ_JOBS:-4}"               # targets fuzzed at once, one core each
cores="${FUZZ_CORES:-}"              # the cores to use, as taskset takes them (e.g. 4-9); none pins nothing
rss="${FUZZ_RSS_MB:-3072}"           # libFuzzer's own ceiling on a target's memory
cap="${FUZZ_MEMORY_MAX:-4G}"         # the kernel's, on each target's scope
build_jobs="${FUZZ_BUILD_JOBS:-2}"
toolchain="${FUZZ_TOOLCHAIN:-nightly}"
target=x86_64-unknown-linux-gnu
# Nothing is downloaded: a toolchain that isn't installed is said to be missing, never fetched.
export RUSTUP_AUTO_INSTALL=0

platform="$repo/seedelf-platform"
data="$repo/seedelf-data"
build="$out/build"
corpus="$out/corpus"
seeds="$out/seeds"
logs="$out/logs"
found="$out/artifacts"
summary="$out/summary.txt"

wallet_targets="envelope first session records certificate withdrawal reveal register"
relay_targets="relay_envelope relay_certificate relay_withdrawal relay_files"

# The longest input a target is handed: its format's largest, and a little.
max_len() {
  case "$1" in
    envelope|relay_envelope|first|session) echo 33000 ;;
    records|relay_files) echo 8192 ;;
    certificate|relay_certificate|reveal) echo 320 ;;
    withdrawal|relay_withdrawal) echo 420 ;;
    register) echo 256 ;;
    *) echo 4096 ;;
  esac
}

say() { printf '%s\n' "$*"; }

runtime() {
  # clang's own libFuzzer: no crate to download.
  local dir
  dir="$(clang -print-resource-dir 2>/dev/null)/lib/linux"
  if [ -f "$dir/libclang_rt.fuzzer-x86_64.a" ]; then
    echo "$dir/libclang_rt.fuzzer-x86_64.a"
    return 0
  fi
  find /usr/lib -name 'libclang_rt.fuzzer-x86_64.a' 2>/dev/null | sort | tail -1
}

need() {
  local missing=0
  for tool in clang cargo python3 node systemd-run taskset timeout; do
    command -v "$tool" >/dev/null 2>&1 || { say "missing: $tool"; missing=1; }
  done
  rustup toolchain list 2>/dev/null | grep -q "^$toolchain-" || { say "missing: the $toolchain toolchain (rustup toolchain install $toolchain)"; missing=1; }
  [ -n "$(runtime)" ] || { say "missing: clang's libclang_rt.fuzzer-x86_64.a (the compiler-rt package)"; missing=1; }
  return $missing
}

# A crate's folder for the build: this repository's sources and manifest, the workspace's lockfile, the fixtures.
lay_out() {
  local name="$1" from="$2" lock="$3"
  local dir="$build/$name"
  mkdir -p "$dir/src"
  rm -rf "$dir/fuzz_targets"
  cp -r "$here/$from/fuzz_targets" "$dir/fuzz_targets"
  cp "$here/$from/src/lib.rs" "$dir/src/lib.rs"
  sed -e "s|@PLATFORM@|$platform|g" -e "s|@DATA@|$data|g" "$here/$from/Cargo.toml.in" > "$dir/Cargo.toml"
  # Only where there's none yet: a second build keeps the versions the first resolved.
  [ -f "$dir/Cargo.lock" ] || cp "$lock" "$dir/Cargo.lock"
  if [ "$from" = wallet ]; then
    cp "$out/fixtures.rs" "$dir/src/fixtures.rs"
  fi
}

flags() {
  # libFuzzer's coverage, the address sanitizer, and the checks the tests run with.
  local lib
  lib="$(runtime)"
  echo "-Zsanitizer=address -Cpasses=sancov-module -Cllvm-args=-sanitizer-coverage-level=4 -Cllvm-args=-sanitizer-coverage-inline-8bit-counters -Cllvm-args=-sanitizer-coverage-pc-table -Cllvm-args=-sanitizer-coverage-trace-compares --cfg fuzzing -Clink-arg=$lib -Clink-arg=-lstdc++"
}

compile() {
  local name="$1"
  say "== building $name"
  (
    cd "$build/$name" || exit 1
    RUSTFLAGS="$(flags)" systemd-run --user --scope -q -p MemoryMax=12G -p MemorySwapMax=0 \
      cargo "+$toolchain" build --release --offline --target "$target" -j "$build_jobs" "${@:2}"
  ) > "$logs/build-$name.log" 2>&1
  local code=$?
  say "   exit $code ($logs/build-$name.log)"
  return $code
}

do_build() {
  need || return 1
  mkdir -p "$build" "$corpus" "$seeds" "$logs" "$found"
  say "== seeds and fixtures"
  python3 -I "$here/seeds.py" "$repo" "$seeds" "$out/fixtures.rs" > "$logs/seeds.log" 2>&1 || { say "seeds.py failed ($logs/seeds.log)"; return 1; }
  tail -n 20 "$logs/seeds.log"

  # blst with 32-bit limbs, as the wallet's module runs it: a copy of the crate the lockfile names, its build script
  # replaced (blst32/build.rs says how). The crate's Rust, its C and its bindings are untouched.
  local version registry
  version="$(awk '/^name = "blst"$/ {getline; gsub(/version = |"/, ""); print; exit}' "$platform/Cargo.lock")"
  registry="$(ls -d "$HOME"/.cargo/registry/src/*/blst-"$version" 2>/dev/null | head -1)"
  [ -n "$registry" ] || { say "blst $version isn't in cargo's registry: build the wallet once first"; return 1; }
  rm -rf "$build/blst32"
  cp -r "$registry" "$build/blst32"
  cp "$here/blst32/build.rs" "$build/blst32/build.rs"

  lay_out wallet-limbs32 wallet "$platform/Cargo.lock"
  cat >> "$build/wallet-limbs32/Cargo.toml" <<TOML

[patch.crates-io]
blst = { path = "$build/blst32" }
TOML
  lay_out wallet-native wallet "$platform/Cargo.lock"
  lay_out relay relay "$data/Cargo.lock"

  local failed=0
  compile wallet-limbs32 || failed=1
  # blst as the crate builds it, assembly and all: its C through clang with the sanitizer and libFuzzer's coverage.
  CC=clang CFLAGS="-fsanitize=address,fuzzer-no-link -fno-omit-frame-pointer -g" compile wallet-native || failed=1
  CC=clang CFLAGS="-fsanitize=address,fuzzer-no-link -fno-omit-frame-pointer -g" compile relay || failed=1
  {
    say "built $(date -u +%Y-%m-%dT%H:%M:%SZ) from $(git -C "$repo" rev-parse --short HEAD 2>/dev/null) $(git --no-optional-locks -C "$repo" status --short | wc -l) files changed"
    cargo "+$toolchain" --version
    clang --version | head -1
    for name in wallet-limbs32 wallet-native relay; do
      say "$name: $(awk '/^name = "(blst|blstrs|sha2|aes-gcm|hkdf|hmac)"$/ {n=$3; getline; gsub(/version = |"/, ""); printf "%s %s, ", n, $0}' "$build/$name/Cargo.lock")"
    done
  } > "$out/built.txt" 2>&1
  cat "$out/built.txt"
  return $failed
}

# One target, for $1 seconds: its kept inputs go to its corpus folder, a crash's input to its artifacts folder.
fuzz_one() {
  local name="$1" one="$2" time="$3" core="$4"
  local bin="$build/$name/target/$target/release/$one"
  local kept="$corpus/$name/$one" crashes="$found/$name-$one/"
  local log="$logs/run-$name-$one.log"
  mkdir -p "$kept" "$crashes" "$seeds/$one"
  if [ ! -x "$bin" ]; then
    echo "$name/$one: not built" > "$log"
    echo 127 > "$log.exit"
    return 127
  fi
  local pin=()
  [ -n "$core" ] && pin=(taskset -c "$core")
  local symbolizer
  symbolizer="$(ls /usr/lib/llvm-*/bin/llvm-symbolizer 2>/dev/null | sort -V | tail -1)"
  ASAN_OPTIONS="abort_on_error=1:detect_leaks=1:symbolize=1${symbolizer:+:external_symbolizer_path=$symbolizer}" \
    systemd-run --user --scope -q -p MemoryMax="$cap" -p MemorySwapMax=0 \
    "${pin[@]}" timeout --signal=KILL "$((time + 180))" \
    "$bin" -max_total_time="$time" -rss_limit_mb="$rss" -malloc_limit_mb="$((rss / 2))" -max_len="$(max_len "$one")" \
    -timeout=30 -print_final_stats=1 -artifact_prefix="$crashes" "$kept" "$seeds/$one" > "$log" 2>&1
  local code=$?
  echo "$code" > "$log.exit"
  return $code
}

# Every target of every build, $jobs at once.
do_run() {
  local time="$1" at_once="$2"
  mkdir -p "$corpus" "$logs" "$found"
  local list=()
  for one in $wallet_targets; do list+=("wallet-limbs32:$one"); done
  for one in $wallet_targets; do list+=("wallet-native:$one"); done
  for one in $relay_targets; do list+=("relay:$one"); done
  # The cores handed out in turn, where a list was given.
  local pinned=()
  if [ -n "$cores" ]; then
    mapfile -t pinned < <(python3 -I -c 'import sys
out=[]
for part in sys.argv[1].split(","):
    a,_,b=part.partition("-")
    out+=range(int(a), int(b or a)+1)
print("\n".join(map(str,out)))' "$cores")
  fi
  local running=0 index=0
  for entry in "${list[@]}"; do
    local name="${entry%%:*}" one="${entry##*:}" core=""
    [ "${#pinned[@]}" -gt 0 ] && core="${pinned[$((index % ${#pinned[@]}))]}"
    fuzz_one "$name" "$one" "$time" "$core" &
    index=$((index + 1))
    running=$((running + 1))
    if [ "$running" -ge "$at_once" ]; then
      wait -n
      running=$((running - 1))
    fi
  done
  wait

  # What five of the wallet's targets kept, those whose bytes a binding takes as they are, through the module the
  # wallet ships.
  local pkg="$platform/seedelf-web-wallet/wasm/pkg"
  local replay="not run: no built module at $pkg (npm run build:wasm)"
  if [ -f "$pkg/seedelf_wasm_bg.wasm" ]; then
    rm -rf "$out/replay" && mkdir -p "$out/replay"
    for one in envelope certificate withdrawal reveal register; do
      mkdir -p "$out/replay/$one"
      for name in wallet-limbs32 wallet-native; do
        [ -d "$corpus/$name/$one" ] && cp -n "$corpus/$name/$one"/* "$out/replay/$one/" 2>/dev/null
      done
      cp -n "$seeds/$one"/* "$out/replay/$one/" 2>/dev/null
    done
    replay="$(systemd-run --user --scope -q -p MemoryMax=4G -p MemorySwapMax=0 timeout 1800 \
      node "$here/replay.mjs" "$pkg" "$out/replay" "$out/fixtures.json" 2>&1 | tail -n 12)"
  fi

  {
    say "Seedelf Messaging's fuzz run, $(date -u +%Y-%m-%dT%H:%M:%SZ): $time s a target, $at_once at once"
    cat "$out/built.txt" 2>/dev/null
    say ""
    printf '%-16s %-18s %-6s %-12s %-8s %-8s %-9s %s\n' build target exit runs cover kept "peak MB" findings
    local bad=0
    for entry in "${list[@]}"; do
      local name="${entry%%:*}" one="${entry##*:}"
      local log="$logs/run-$name-$one.log"
      local code runs cover kept peak crashes
      code="$(cat "$log.exit" 2>/dev/null || echo '?')"
      runs="$(grep -a 'stat::number_of_executed_units' "$log" 2>/dev/null | awk '{print $2}')"
      cover="$(grep -a -o 'cov: [0-9]*' "$log" 2>/dev/null | tail -1 | awk '{print $2}')"
      kept="$(ls "$corpus/$name/$one" 2>/dev/null | wc -l)"
      peak="$(grep -a 'stat::peak_rss_mb' "$log" 2>/dev/null | awk '{print $2}')"
      crashes="$(ls "$found/$name-$one" 2>/dev/null | wc -l)"
      [ "$code" = 0 ] && [ "$crashes" = 0 ] || bad=$((bad + 1))
      printf '%-16s %-18s %-6s %-12s %-8s %-8s %-9s %s\n' "$name" "$one" "$code" "${runs:-?}" "${cover:-?}" "$kept" "${peak:-?}" "$crashes"
    done
    say ""
    say "the wallet's module: $replay"
    say ""
    if [ "$bad" = 0 ]; then
      say "RESULT: every target ran its time and found nothing."
    else
      say "RESULT: $bad target(s) stopped early or kept a finding: each one's input is under $found/, its log under $logs/."
    fi
  } > "$summary" 2>&1
  cat "$summary"
}

case "${1:-}" in
  build) do_build ;;
  run) do_run "$seconds" "$jobs" ;;
  smoke) do_build && do_run 20 1 ;;
  *) say "usage: fuzz/run.sh build | run | smoke   (FUZZ_OUT, FUZZ_SECONDS, FUZZ_JOBS, FUZZ_CORES, FUZZ_RSS_MB, FUZZ_MEMORY_MAX)"; exit 2 ;;
esac
