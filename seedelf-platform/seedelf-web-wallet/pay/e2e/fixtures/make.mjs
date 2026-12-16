// The e2e's fixtures, from the wallet's recorded preprod data:
//
// - wallet-utxos.json: the 12-word test phrase's 6 preprod UTxOs (two payment
//   keys, two holding tokens) as CIP-30's `getUtxos` hands them over, written
//   by the wallet's own encoder (seedelf-wasm `cip30Utxos`);
// - contract.json: two Seedelfs' contract UTxOs, the recorded preprod
//   recipient's ("This is a test.") and the same row renamed "alice";
// - change.json: the wallet's change address, as `getChangeAddress` gives it;
// - params.json: one epoch_params row.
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
writeFileSync(join(here, "contract.json"), `${JSON.stringify([recipient, alice], null, 2)}\n`);

const params = json("../seedelf-core/tests/fixtures/epoch_params.json");
writeFileSync(join(here, "params.json"), `${JSON.stringify([params[0]], null, 2)}\n`);
console.log("wrote wallet-utxos.json, change.json, contract.json, params.json");
