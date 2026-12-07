// The fuzzers' corpus through the wallet's built WebAssembly module. No memory checker runs in WebAssembly, but this
// is the code the wallet ships: blst's C compiled to wasm32, where a write past a buffer or a failed check is a trap.
// Every input a target's run kept (each reached code no earlier one did) is handed to the binding that reads those
// bytes in the wallet, and the only thing asked is that the module doesn't trap: a refusal is an answer.
//
// Usage: node replay.mjs <the built pkg folder> <the corpora's folder> <the fixtures' JSON>
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [pkg, corpora, fixturesPath] = process.argv.slice(2);
const wasm = await import(pathToFileURL(join(pkg, "seedelf_wasm.js")).href);
const load = () => wasm.initSync({ module: readFileSync(join(pkg, "seedelf_wasm_bg.wasm")) });
load();
const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8"));
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const network = (n) => (n === 1 ? "mainnet" : "preprod");

/** Each target's input, laid out as its fuzz target lays it out, to the bindings that read it. */
const targets = {
  envelope(data) {
    const key = wasm.MessagingKey.fromHex(fixtures.readers[0].key, "preprod");
    try {
      wasm.messagingScan(key, JSON.stringify([hex(data)]));
      wasm.messagingOpen(key, hex(data));
    } finally {
      key.free();
    }
  },
  certificate(data) {
    for (const n of ["preprod", "mainnet"]) wasm.messagingCheckCertificate(JSON.stringify({ network: n, certificate: hex(data) }));
  },
  withdrawal(data) {
    if (data.length === 0) return;
    const rest = data.subarray(1);
    const cut = Math.min(rest.length, 98);
    wasm.messagingCheckWithdrawal(
      JSON.stringify({ network: network(data[0] & 1), withdrawal: hex(rest.subarray(0, cut)), certificate: hex(rest.subarray(cut)) }),
    );
  },
  reveal(data) {
    wasm.messagingCheckReveal(JSON.stringify({ network: "preprod", conversation: fixtures.responderState, reveal: hex(data) }));
  },
  register(data) {
    if (data.length === 0) return;
    const rest = data.subarray(1);
    const half = Math.floor(rest.length / 2);
    const text = (bytes) => (data[0] & 0x80 ? Buffer.from(bytes).toString("utf8") : hex(bytes));
    const key = wasm.SeedelfKey.fromHex(fixtures.seedelfKey);
    const register = new wasm.Register(text(rest.subarray(0, half)), text(rest.subarray(half)));
    try {
      key.isOwned(register);
    } finally {
      key.free();
    }
  },
};

let ran = 0;
const traps = [];
for (const [target, run] of Object.entries(targets)) {
  const folder = join(corpora, target);
  if (!existsSync(folder)) continue;
  for (const name of readdirSync(folder)) {
    const data = readFileSync(join(folder, name));
    ran++;
    try {
      run(data);
    } catch (error) {
      // A refusal is thrown as an Error, or answered. A trap is the engine's RuntimeError: the instance is unusable
      // after one, so a fresh one is loaded for the rest.
      if (error instanceof WebAssembly.RuntimeError) {
        traps.push(`${target}/${name}: ${error.message}`);
        load();
      }
    }
  }
}
console.log(`replayed ${ran} inputs through the wallet's module: ${traps.length} trapped`);
for (const trap of traps) console.log(`  TRAP ${trap}`);
process.exit(traps.length ? 1 : 0);
