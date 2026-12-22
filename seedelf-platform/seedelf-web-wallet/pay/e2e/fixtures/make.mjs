// The e2e's fixtures, from the wallet's recorded preprod data:
//
// - wallet-utxos.json: the 12-word test phrase's 6 preprod UTxOs (two payment
//   keys, two holding tokens) as CIP-30's `getUtxos` hands them over, written
//   by the wallet's own encoder (seedelf-wasm `cip30Utxos`);
// - names.json: the data layer's names answer on preprod (seedelf-data's
//   README, The pay page's reads) for two Seedelfs: the recorded preprod
//   recipient's contract UTxO ("This is a test.") and the same row renamed
//   "alice", each as the server makes a row from Koios's;
// - change.json: the wallet's change address, as `getChangeAddress` gives it;
// - params.json: one epoch_params row;
// - wallet-utxos-mainnet.json, change-mainnet.json, names-mainnet.json: the
//   same, with every address moved to mainnet (its header's network nibble
//   0 → 1, the same keys and script), for the build with mainnet on, and
//   1,000 Snek in the wallet too. Made up, but a payment's shape on mainnet:
//   a mainnet wallet at the contract's mainnet address. params.json serves
//   both networks.
//
// Run after building the wallet's module (../../../wasm/build.sh):
//   node e2e/fixtures/make.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "../../..");
const json = (path) => JSON.parse(readFileSync(join(web, path), "utf8"));

const wasm = await import(join(web, "wasm/pkg/seedelf_wasm.js"));
wasm.initSync({ module: readFileSync(join(web, "wasm/pkg/seedelf_wasm_bg.wasm")) });

// BIP-173 bech32, for moving an address to mainnet: Cardano's addresses run past the 90 characters BIP-173 allows.
const CHARS = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const polymod = (values) => {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk;
};
const expand = (prefix) => [...[...prefix].map((c) => c.charCodeAt(0) >> 5), 0, ...[...prefix].map((c) => c.charCodeAt(0) & 31)];
const regroup = (data, from, to, pad) => {
  const out = [];
  let acc = 0;
  let bits = 0;
  for (const v of data) {
    acc = (acc << from) | v;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & ((1 << to) - 1));
    }
  }
  if (pad && bits > 0) out.push((acc << (to - bits)) & ((1 << to) - 1));
  return out;
};
function fromBech32(text) {
  const at = text.lastIndexOf("1");
  const prefix = text.slice(0, at);
  const words = [...text.slice(at + 1)].map((c) => CHARS.indexOf(c));
  if (words.includes(-1) || polymod([...expand(prefix), ...words]) !== 1) throw new Error(`not bech32: ${text}`);
  return { prefix, bytes: regroup(words.slice(0, -6), 5, 8, false) };
}
function toBech32(prefix, bytes) {
  const words = regroup(bytes, 8, 5, true);
  const mod = polymod([...expand(prefix), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${prefix}1${[...words, ...checksum].map((w) => CHARS[w]).join("")}`;
}
/** A preprod Shelley address (`addr_test1…`) as the same keys' or script's on mainnet (`addr1…`). */
function onMainnet(address) {
  const { prefix, bytes } = fromBech32(address);
  if (prefix !== "addr_test" || (bytes[0] & 0x0f) !== 0) throw new Error(`not a preprod address: ${address}`);
  bytes[0] = (bytes[0] & 0xf0) | 1;
  return toBech32("addr", bytes);
}

const accounts = json("extension/tests/fixtures/koios-preprod.json").accounts;
const rows = Object.values(accounts).find((a) => a.account_utxos?.length === 6).account_utxos;
writeFileSync(join(here, "wallet-utxos.json"), `${JSON.stringify(wasm.cip30Utxos(JSON.stringify(rows)), null, 2)}\n`);
// Its change address as CIP-30's `getChangeAddress` gives it: the first UTxO's address, its bytes in hex.
writeFileSync(join(here, "change.json"), `${JSON.stringify(wasm.cip30Address(rows[0].address))}\n`);

const recipient = json("extension/tests/fixtures/transfer-preprod.json").recipient;
const alice = structuredClone(recipient);
alice.tx_hash = "a".repeat(64);
// "5eed0e1f" ‖ "alice" ‖ the index byte ‖ the rest, 32 bytes in all.
alice.asset_list[0].asset_name = `5eed0e1f${Buffer.from("alice").toString("hex")}00${"ab".repeat(22)}`;
// A preprod slot is its time past Shelley's start (seedelf-data's pay.rs `preprod_slot`).
const slotOf = (time) => time - 1_655_683_200;
const row = (utxo) => ({
  ref: `${utxo.tx_hash}#${utxo.tx_index}`,
  address: utxo.address,
  lovelace: utxo.value,
  assets: utxo.asset_list.map((a) => [a.policy_id, a.asset_name, a.quantity, 0]),
  ...(utxo.inline_datum ? { datum: utxo.inline_datum.bytes } : {}),
  ...(utxo.reference_script ? { script: true } : {}),
  created: { slot: slotOf(utxo.block_time), time: utxo.block_time },
});
const tipTime = 1_797_417_073;
const names = {
  network: "preprod",
  tip: { slot: slotOf(tipTime), hash: "ab".repeat(32), time: tipTime },
  complete: true,
  mintHistoryComplete: true,
  ambiguous: [],
  names: [recipient, alice].map((utxo) => ({ name: utxo.asset_list.find((a) => a.asset_name.startsWith("5eed0e1f")).asset_name, row: row(utxo) })),
};
writeFileSync(join(here, "names.json"), `${JSON.stringify(names, null, 2)}\n`);

// Mainnet's: the same rows, every address moved there. A mainnet slot is its time past 1,591,566,291 (Shelley began
// at slot 4,492,800, 2020-07-29 21:44:51 UTC). And Snek beside the third's tokens: on mainnet's token list alone, so
// read on preprod's it's a lookalike, which is how pay.spec.ts sees the picker name tokens on the page's network.
const SNEK = { policy_id: "279c909f348e533da5808898f87f9a14bb2c3dfbbacccd631d927a3f", asset_name: "534e454b", quantity: "1000", decimals: 0 };
const mainnetRows = rows.map((utxo, i) => ({
  ...utxo,
  address: onMainnet(utxo.address),
  ...(i === 2 ? { asset_list: [...utxo.asset_list, SNEK] } : {}),
}));
writeFileSync(join(here, "wallet-utxos-mainnet.json"), `${JSON.stringify(wasm.cip30Utxos(JSON.stringify(mainnetRows)), null, 2)}\n`);
writeFileSync(join(here, "change-mainnet.json"), `${JSON.stringify(wasm.cip30Address(mainnetRows[0].address))}\n`);
const mainnetSlotOf = (time) => time - 1_591_566_291;
const mainnetNames = {
  network: "mainnet",
  tip: { slot: mainnetSlotOf(tipTime), hash: "cd".repeat(32), time: tipTime },
  complete: true,
  mintHistoryComplete: true,
  ambiguous: [],
  names: names.names.map(({ name, row: r }) => ({
    name,
    row: { ...r, address: onMainnet(r.address), created: { slot: mainnetSlotOf(r.created.time), time: r.created.time } },
  })),
};
writeFileSync(join(here, "names-mainnet.json"), `${JSON.stringify(mainnetNames, null, 2)}\n`);

const params = json("../seedelf-core/tests/fixtures/epoch_params.json");
writeFileSync(join(here, "params.json"), `${JSON.stringify([params[0]], null, 2)}\n`);
console.log("wrote wallet-utxos.json, change.json, names.json, params.json, and the three -mainnet files");
