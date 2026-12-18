// The pay page (chunk 60): one static page, built into dist/ and served by
// GitHub Pages. It runs the wallet's own modules from ../extension/src, with
// two things handed over at build time:
//
// - the wallet's words: its i18n reads src/i18n/bundles/<language>.json, the
//   keys the page can ask for (scripts/i18n.mjs), in place of the wallet's
//   1 MB of bundles;
// - the wallet's look: styles.css's `:root` block (its colours, type and
//   spacing), read from the file at build time, so nothing is copied;
// - the wallet's token lists, without their logos, which the page never
//   shows: mainnet's is 157 KB with them and 4 KB without.

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const here = dirname(fileURLToPath(import.meta.url));
const extension = resolve(here, "../extension");
const translations = resolve(extension, "src/i18n/translations");

/** The server the page reads, on both networks: src/lib/data.ts `SERVER` (tests/data.test.ts holds the two together). */
const SERVER = "https://mainnet.seedelf.logicalmechanism.io";

/** The wallet's i18n, on the page's bundles: each `./<language>.json` its translations module imports. */
function walletWords(): Plugin {
  return {
    name: "seedelf-pay:wallet-words",
    enforce: "pre",
    resolveId(source, importer) {
      const language = /^\.\/(en|es|ja)\.json$/.exec(source)?.[1];
      if (!language || !importer || dirname(importer.split("?")[0]!) !== translations) return null;
      return resolve(here, "src/i18n/bundles", `${language}.json`);
    },
  };
}

export const WALLET_TOKENS = "virtual:wallet-tokens.css";

/** The `:root { … }` block of the wallet's styles.css, whole. */
export function walletTokens(css: string): string {
  const start = css.indexOf(":root {");
  if (start < 0) throw new Error("styles.css has no :root block");
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start, i + 1);
  }
  throw new Error("styles.css's :root block doesn't end");
}

function walletLook(): Plugin {
  const resolved = "\0wallet-tokens.css";
  return {
    name: "seedelf-pay:wallet-look",
    resolveId: (source) => (source === WALLET_TOKENS ? resolved : null),
    load(id) {
      if (id !== resolved) return null;
      const file = resolve(extension, "src/ui/styles.css");
      this.addWatchFile(file);
      return walletTokens(readFileSync(file, "utf8"));
    },
  };
}

const registries = resolve(extension, "src/tokens");

/** A token list (src/tokens/registry.<network>.json) without its logos: each entry but its `logo`. */
export function withoutLogos(json: string): string {
  const list = JSON.parse(json) as Record<string, Record<string, unknown>>;
  return JSON.stringify(Object.fromEntries(Object.entries(list).map(([key, { logo: _logo, ...rest }]) => [key, rest])));
}

function walletLists(): Plugin {
  return {
    name: "seedelf-pay:wallet-lists",
    enforce: "pre",
    transform(code, id) {
      const file = id.split("?")[0]!;
      if (dirname(file) !== registries || !/^registry\.(mainnet|preprod)\.json$/.test(file.slice(registries.length + 1))) return null;
      return { code: withoutLogos(code), map: null };
    },
  };
}

/**
 * The built page's Content Security Policy, as a meta tag: GitHub Pages sends
 * no headers. Scripts and WebAssembly from the page alone, the data layer's
 * server the only other host it talks to, no frame (`frame-ancestors` doesn't work from a meta tag, so
 * main.tsx refuses one itself). Only in the build: Vite's dev server injects
 * inline scripts.
 */
function policy(): Plugin {
  const csp = [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    // The page's own WebAssembly is fetched too.
    `connect-src 'self' ${SERVER}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "seedelf-pay:policy",
    apply: "build",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: csp }, injectTo: "head-prepend" }],
  };
}

/** The commit the page is built from, for its footer. */
function commit(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 8);
  try {
    return execSync("git rev-parse --short=8 HEAD", { cwd: here }).toString().trim();
  } catch {
    return "unknown";
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, here, "VITE_");
  return {
    // Relative: the same build serves the github.io address and a custom one.
    base: "./",
    plugins: [walletWords(), walletLook(), walletLists(), react(), policy()],
    define: {
      // Mainnet as well as preprod, when the build is told so: the deploy's
      // choice of networks, and the pull request check's second build. Unset,
      // as in a local build, the page pays on preprod alone.
      __MAINNET_ENABLED__: JSON.stringify(env.VITE_ENABLE_MAINNET === "true"),
      __COMMIT__: JSON.stringify(commit()),
    },
    resolve: {
      // One copy of each, the page's, for the wallet's modules too.
      dedupe: ["react", "react-dom", "i18next", "@noble/hashes"],
    },
    // The token registry's decimals, the data layer's own file (src/lib/decimals.ts).
    server: { fs: { allow: [here, extension, resolve(here, "../../../seedelf-data/api/data")] } },
    build: { outDir: "dist", target: "es2022", assetsInlineLimit: 0 },
    test: { include: ["tests/**/*.test.ts"], environment: "node" },
  };
});
