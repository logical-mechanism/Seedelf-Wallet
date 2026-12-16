// The pay page's words, in src/i18n/bundles/<language>.json: the page's own
// (src/i18n/own/), and every key of the wallet's that the wallet modules it
// imports can ask for, copied from the wallet's own files, so a phrase the
// wallet says reads the same here. The page's build hands these bundles to
// the wallet's i18n in place of the wallet's (vite.config.ts), which holds
// about 1 MB of words the page never shows.
//
// Which keys: the modules the page imports from the extension are found by
// following its imports from src/; every string literal in them, or in the
// page's own code, that is a key of the wallet's is copied, with its plural
// forms, and so is every key a template literal's start names
// (`format.unit.${…}`).
//
//   node scripts/i18n.mjs --write   writes the bundles
//   node scripts/i18n.mjs --check   fails if they aren't what --write writes
//
// tests/i18n.test.ts runs the check too, and holds the own files to one key set.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const pay = resolve(here, "..");
const extension = resolve(pay, "../extension/src");
const translations = join(extension, "i18n/translations");
export const LANGUAGES = ["en", "es", "ja"];

const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));

/** A module an import names, as a file: the specifier as given, or with .ts, .tsx or an index. */
function resolveImport(from, specifier) {
  const base = resolve(dirname(from), specifier);
  for (const file of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(file) && /\.(ts|tsx)$/.test(file)) return file;
  }
  return undefined;
}

const IMPORTS = /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']/g;

/** Every .ts and .tsx file reached from `roots` by relative imports, the page's and the wallet's. */
export function closure(roots) {
  const seen = new Set();
  const queue = [...roots];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, specifier] of read(file).matchAll(IMPORTS)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolveImport(file, specifier);
      if (target) queue.push(target);
    }
  }
  return [...seen].sort();
}

/** The page's own entry points: everything under src/ that isn't a bundle. */
function roots() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSafe(dir)) {
      const path = join(dir, name);
      if (name === "bundles") continue;
      if (statDir(path)) walk(path);
      else if (/\.(ts|tsx)$/.test(name)) files.push(path);
    }
  };
  walk(join(pay, "src"));
  return files;
}

const readdirSafe = (dir) => (existsSync(dir) ? readdirSync(dir) : []);
const statDir = (path) => statSync(path).isDirectory();

const PLURALS = ["_zero", "_one", "_two", "_few", "_many", "_other"];

/** The wallet's keys the page's code and the wallet modules it imports can ask for. */
export function walletKeys(files, wallet) {
  const keys = new Set();
  const add = (key) => {
    if (key in wallet) keys.add(key);
    for (const suffix of PLURALS) if (`${key}${suffix}` in wallet) keys.add(`${key}${suffix}`);
  };
  for (const file of files) {
    const source = read(file);
    for (const [, literal] of source.matchAll(/["'`]([A-Za-z][\w]*(?:\.[\w]+)+)["'`]/g)) add(literal);
    for (const [, start] of source.matchAll(/`([A-Za-z][\w]*(?:\.[\w]+)*\.)\$\{/g)) {
      for (const key of Object.keys(wallet)) if (key.startsWith(start)) keys.add(key);
    }
  }
  for (const key of ["language.name", "language.code"]) keys.add(key);
  return [...keys].sort();
}

/** Each language's bundle: the wallet's keys the page needs, then the page's own. */
export function bundles() {
  const files = closure(roots());
  const fromWallet = files.filter((f) => f.startsWith(extension));
  const english = json(join(translations, "en.json"));
  const keys = walletKeys(files, english);
  const out = {};
  for (const language of LANGUAGES) {
    const wallet = json(join(translations, `${language}.json`));
    const own = json(join(pay, "src/i18n/own", `${language}.json`));
    for (const key of Object.keys(own)) {
      if (key in english) throw new Error(`The page's own ${key} is a key of the wallet's too: name it pay.*`);
    }
    const bundle = {};
    for (const key of keys) bundle[key] = wallet[key];
    for (const key of Object.keys(own).sort()) bundle[key] = own[key];
    out[language] = bundle;
  }
  return { out, fromWallet: fromWallet.map((f) => relative(extension, f)), keys: keys.length };
}

const file = (language) => join(pay, "src/i18n/bundles", `${language}.json`);
const text = (bundle) => `${JSON.stringify(bundle, null, 2)}\n`;

export function stale() {
  const { out } = bundles();
  return LANGUAGES.filter((l) => !existsSync(file(l)) || read(file(l)) !== text(out[l]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === "--write") {
    const { out, fromWallet, keys } = bundles();
    for (const language of LANGUAGES) writeFileSync(file(language), text(out[language]));
    console.log(`${keys} of the wallet's keys, from ${fromWallet.length} of its modules:\n  ${fromWallet.join("\n  ")}`);
  } else if (mode === "--check") {
    const behind = stale();
    if (behind.length) {
      console.error(`src/i18n/bundles is out of date (${behind.join(", ")}): run npm run i18n`);
      process.exit(1);
    }
  } else {
    console.error("node scripts/i18n.mjs --write | --check");
    process.exit(2);
  }
}
