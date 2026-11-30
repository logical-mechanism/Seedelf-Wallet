/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { build, defineConfig, loadEnv, type Plugin } from "vite";

import pkg from "./package.json" with { type: "json" };
import { buildLocales, buildManifest, type ManifestOptions } from "./src/manifest.ts";

const wasmPkg = fileURLToPath(new URL("../wasm/pkg/", import.meta.url));

/** Emits manifest.json into the build, and the _locales its description reads. */
function manifest(options: ManifestOptions): Plugin {
  return {
    name: "seedelf-manifest",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: `${JSON.stringify(buildManifest(options), null, 2)}\n`,
      });
      for (const [language, messages] of Object.entries(buildLocales())) {
        this.emitFile({
          type: "asset",
          fileName: `_locales/${language}/messages.json`,
          source: `${JSON.stringify(messages, null, 2)}\n`,
        });
      }
    },
  };
}

/**
 * Stops the build if a page's code imports the worker's own chunk. Importing
 * sw.js runs all of it: the page would carry a second worker, answering the
 * pages' requests, and a site's, and reading Koios, beside the real one.
 */
function workerAlone(): Plugin {
  return {
    name: "seedelf-worker-alone",
    generateBundle(_, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || chunk.fileName === "sw.js") continue;
        if ([...chunk.imports, ...chunk.dynamicImports].includes("sw.js")) {
          this.error(`${chunk.fileName} imports sw.js, so a page would run the whole worker as well.`);
        }
      }
    },
  };
}

/**
 * Builds the dApp connector's content scripts (src/content/) after the rest:
 * each one file with nothing imported at run time, wrapped so nothing but
 * `window.cardano.seedelf` reaches the page. Chrome runs content scripts as
 * classic scripts, which the main build's module chunks can't be.
 *
 * And Seedelf Messaging's offscreen relay (src/messaging/document.ts, chunk
 * 56's 56c) the same way: its document is the spending side's and must run
 * nothing but the relay, where the main build's chunk imports the shared
 * bundle (tests/messaging-document.test.ts holds it).
 */
function standaloneScripts(mode: string): Plugin {
  const scripts = {
    "cip30-page": "src/content/page.ts",
    "cip30-bridge": "src/content/bridge.ts",
    offscreen: "src/messaging/document.ts",
  };
  // The main build's own output folder, so a build with another --outDir puts these beside it.
  let outDir = "dist";
  return {
    name: "seedelf-standalone-scripts",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    async closeBundle() {
      for (const [name, entry] of Object.entries(scripts)) {
        await build({
          configFile: false,
          logLevel: "warn",
          mode,
          build: {
            outDir,
            emptyOutDir: false,
            target: "es2022",
            minify: mode !== "development",
            // The icon is written into the page's script, as dApps show it.
            assetsInlineLimit: 16_384,
            // `name` is required for an IIFE, but with nothing exported no global is made.
            lib: {
              entry: fileURLToPath(new URL(entry, import.meta.url)),
              formats: ["iife"],
              name: "seedelf",
              fileName: () => `${name}.js`,
            },
          },
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  // Every build has both networks (mainnet first, preprod in Settings and on
  // the welcome screen); VITE_ENABLE_MAINNET=false makes a preprod-only one.
  const mainnetEnabled = env.VITE_ENABLE_MAINNET !== "false";
  const storeBuild = env.VITE_STORE_BUILD === "true";
  // The data layer a dev or e2e build reads instead of networks.ts's (chunk
  // 26b), e.g. http://127.0.0.1:8099 for a local seedelf-data-api. A store
  // build refuses it, here and in scripts/package.mjs.
  const dataOrigin = env.VITE_DATA_ORIGIN ?? "";
  if (storeBuild && dataOrigin) throw new Error("A store build never takes VITE_DATA_ORIGIN: unset it.");
  if (dataOrigin) new URL(dataOrigin);

  return {
    plugins: [
      react(),
      manifest({ version: pkg.version, mainnetEnabled, storeBuild, dataOrigin }),
      workerAlone(),
      standaloneScripts(mode),
    ],
    define: {
      __MAINNET_ENABLED__: JSON.stringify(mainnetEnabled),
      __VERSION__: JSON.stringify(pkg.version),
      __DATA_ORIGIN__: JSON.stringify(dataOrigin),
    },
    resolve: {
      alias: {
        // Built by ../wasm/build.sh (npm run build:wasm).
        "@seedelf/wasm": `${wasmPkg}seedelf_wasm.js`,
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      target: "es2022",
      sourcemap: mode === "development",
      minify: mode !== "development",
      rolldownOptions: {
        input: {
          index: fileURLToPath(new URL("index.html", import.meta.url)),
          sw: fileURLToPath(new URL("src/background/sw.ts", import.meta.url)),
          // The worker Seedelf Messaging's own document starts, one a network (chunk 56's 56c). The document's
          // relay is built apart, with nothing imported (`standaloneScripts`), and public/offscreen.html loads it.
          "messaging-worker": fileURLToPath(new URL("src/messaging/worker.ts", import.meta.url)),
        },
        output: {
          // The manifest points at sw.js, so the worker keeps a fixed name; the
          // offscreen document starts messaging-worker.js by its name too.
          entryFileNames: (chunk) =>
            chunk.name === "sw" ? "sw.js" : chunk.name === "messaging-worker" ? "messaging-worker.js" : "assets/[name]-[hash].js",
          // What the pages and the worker share goes in a chunk of its own,
          // and Rolldown's helpers then do too. Left to itself, Rolldown put
          // its helpers in sw.js, and the pages imported them from there
          // (workerAlone stops that build).
          codeSplitting: { groups: [{ name: "shared", minShareCount: 2 }] },
        },
      },
    },
    test: {
      include: ["tests/**/*.test.ts"],
      environment: "node",
    },
  };
});
