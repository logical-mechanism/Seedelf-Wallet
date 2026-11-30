import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { bundles } from "../src/i18n/translations";
import { buildLocales, buildManifest, DEV_KEY, SUMMARY } from "../src/manifest";

describe("manifest", () => {
  it("defaults to a preprod-only build", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: false });
    expect(m.manifest_version).toBe(3);
    expect(m.name).toBe("Seedelf Wallet");
    expect(m.background).toEqual({ service_worker: "sw.js", type: "module" });
    // No popup: a click opens a tab, or the side panel the user chose.
    expect(m.action).not.toHaveProperty("default_popup");
    expect(m.side_panel).toEqual({ default_path: "index.html?view=panel" });
    expect(m.minimum_chrome_version).toBe("116");
    expect(m.host_permissions).toEqual(["https://preprod.koios.rest/*", "https://www.giveme.my/*"]);
    expect(m.content_security_policy.extension_pages).toContain("script-src 'self' 'wasm-unsafe-eval'");
    // Minswap's aggregator answers with CORS headers: the page may reach it, with no host permission.
    expect(m.content_security_policy.extension_pages).toContain(
      "connect-src 'self' https://preprod.koios.rest https://www.giveme.my https://aggr.monorepo-testnet-preprod.minswap.org",
    );
    expect(m.content_security_policy.extension_pages).not.toContain("api.koios.rest");
    expect(m.content_security_policy.extension_pages).not.toContain("coingecko");
    expect(m.content_security_policy.extension_pages).toContain("font-src 'self'");
    expect(m.permissions).toEqual(["storage", "alarms", "sidePanel", "scripting", "offscreen"]);
    // Sites only when the user turns the dApp connector on: optional, asked for then.
    expect(m.optional_host_permissions).toEqual(["https://*/*", "http://localhost/*", "http://127.0.0.1/*"]);
    expect(m).not.toHaveProperty("content_scripts");
    expect(m.icons).toEqual({
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png",
      "48": "icons/icon-48.png",
      "128": "icons/icon-128.png",
    });
    expect(m.action.default_icon).toBe(m.icons);
  });

  it("adds mainnet hosts only behind the flag, and keeps preprod's for the switch in Settings", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: false });
    expect(m.name).toBe("Seedelf Wallet");
    // CoinGecko for ADA's price: mainnet only. Preprod's Koios: the network
    // switch, and the worker's runs for what's on its way there.
    expect(m.host_permissions).toEqual([
      "https://api.koios.rest/*",
      "https://www.giveme.my/*",
      "https://api.coingecko.com/*",
      "https://preprod.koios.rest/*",
    ]);
    expect(m.content_security_policy.extension_pages).toContain("https://api.coingecko.com");
    expect(m.content_security_policy.extension_pages).toContain("https://agg-api.minswap.org");
    expect(m.host_permissions.join(" ")).not.toContain("minswap");
  });

  it("pins the dev extension ID unless building for the Web Store", () => {
    expect(buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: false }).key).toBe(DEV_KEY);
    expect(buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: true })).not.toHaveProperty("key");
  });

  it("the store's build (npm run package): no key, mainnet's hosts then preprod's, and the strict page CSP", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: true });
    expect(m).not.toHaveProperty("key");
    expect(m.permissions).toEqual(["storage", "alarms", "sidePanel", "scripting", "offscreen"]);
    expect(m.host_permissions).toEqual([
      "https://api.koios.rest/*",
      "https://www.giveme.my/*",
      "https://api.coingecko.com/*",
      "https://preprod.koios.rest/*",
    ]);
    expect(m.content_security_policy.extension_pages).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "object-src 'none'",
        "connect-src 'self' https://api.koios.rest https://www.giveme.my https://api.coingecko.com https://preprod.koios.rest https://agg-api.minswap.org https://aggr.monorepo-testnet-preprod.minswap.org https://mainnet.seedelf.logicalmechanism.io https://ipfs.blockfrost.dev",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
      ].join("; "),
    );
  });

  it("a preprod store build (for tests): no key, the preprod hosts only, and the strict page CSP", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: true });
    expect(m).not.toHaveProperty("key");
    expect(m.name).toBe("Seedelf Wallet");
    expect(m.permissions).toEqual(["storage", "alarms", "sidePanel", "scripting", "offscreen"]);
    expect(m.host_permissions).toEqual(["https://preprod.koios.rest/*", "https://www.giveme.my/*"]);
    expect(m.content_security_policy.extension_pages).toBe(
      [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "object-src 'none'",
        // Seedelf Messaging's relay, for preprod's pool on the data layer's server (chunk 54's call 4).
        "connect-src 'self' https://preprod.koios.rest https://www.giveme.my https://aggr.monorepo-testnet-preprod.minswap.org https://mainnet.seedelf.logicalmechanism.io https://ipfs.blockfrost.dev",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
      ].join("; "),
    );
  });

  it("gives the store's summary in each language the wallet speaks, through Chrome's _locales", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: true });
    expect(m.default_locale).toBe("en");
    expect(m.description).toBe("__MSG_appDesc__");
    const locales = buildLocales();
    expect(Object.keys(locales).sort()).toEqual(Object.keys(bundles).sort());
    for (const [language, { appDesc }] of Object.entries(locales)) {
      // The description is the store's summary line, which allows 132 characters.
      expect(appDesc.message.length, language).toBeGreaterThan(0);
      expect(appDesc.message.length, language).toBeLessThanOrEqual(132);
      expect(appDesc.message, language).toContain("Seedelf");
    }
    expect(locales.en?.appDesc.message).toBe(SUMMARY.en);
  });

  it("the store's build reaches the data layer through connect-src alone, never a host permission (chunk 26c)", () => {
    // The API answers CORS for the store's ID (seedelf-data DATA_ORIGINS), so installing asks for nothing new.
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: true });
    expect(m.content_security_policy.extension_pages).toMatch(/connect-src [^;]*https:\/\/mainnet\.seedelf\.logicalmechanism\.io /);
    expect(m.content_security_policy.extension_pages).not.toMatch(/127\.0\.0\.1|http:\/\//);
    expect(m.host_permissions.join(" ")).not.toContain("seedelf.logicalmechanism.io");
    // A preprod build reads the chain through Koios alone, and reaches the server only for Seedelf Messaging's
    // preprod pool (chunk 54's call 4): through connect-src too, never a host permission.
    const preprod = buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: true });
    expect(preprod.content_security_policy.extension_pages).toMatch(/connect-src [^;]*https:\/\/mainnet\.seedelf\.logicalmechanism\.io /);
    expect(preprod.host_permissions.join(" ")).not.toContain("seedelf.logicalmechanism.io");
  });

  it("reaches a dev build's data layer through connect-src alone, never a host permission", () => {
    // The API answers CORS for the wallet's own origin (seedelf-data DATA_ORIGINS), so nothing more is asked at
    // install. Mainnet only: a preprod-only build has no data layer, whatever the override.
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: false, dataOrigin: "http://127.0.0.1:8099/x" });
    expect(m.content_security_policy.extension_pages).toContain(
      "connect-src 'self' https://api.koios.rest https://www.giveme.my https://api.coingecko.com https://preprod.koios.rest https://agg-api.minswap.org https://aggr.monorepo-testnet-preprod.minswap.org http://127.0.0.1:8099 https://ipfs.blockfrost.dev",
    );
    expect(m.host_permissions.join(" ")).not.toContain("127.0.0.1:8099");
    // A preprod-only build reads no data layer, but its relay lives where the override says (chunk 54's call 4).
    const preprod = buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: false, dataOrigin: "http://127.0.0.1:8099" });
    expect(preprod.content_security_policy.extension_pages).toMatch(/connect-src [^;]*http:\/\/127\.0\.0\.1:8099 /);
    expect(preprod.host_permissions.join(" ")).not.toContain("8099");
  });

  it("a store build refuses VITE_DATA_ORIGIN", () => {
    expect(() =>
      buildManifest({ version: "1.0.0", mainnetEnabled: true, storeBuild: true, dataOrigin: "http://127.0.0.1:8099" }),
    ).toThrow(/VITE_DATA_ORIGIN/);
  });

  it("reaches the IPFS gateway for an NFT's image through the CSP alone: no host permission, no remote image", () => {
    // Chunk 20. The worker reads the gateway with Chrome's grant for that one
    // host, asked for at the first image shown, a part of the optional
    // https://*/* already declared: installing asks for nothing new. The page
    // shows what came as data, so img-src stays the extension and data.
    for (const mainnetEnabled of [true, false]) {
      const m = buildManifest({ version: "1.0.0", mainnetEnabled, storeBuild: true });
      expect(m.content_security_policy.extension_pages).toMatch(/connect-src [^;]*https:\/\/ipfs\.blockfrost\.dev/);
      expect(m.content_security_policy.extension_pages).toContain("img-src 'self' data:;");
      expect(m.host_permissions.join(" ")).not.toContain("blockfrost");
      expect(m.optional_host_permissions).toContain("https://*/*");
    }
  });

  it("dev key maps to the documented extension ID", async () => {
    const { createHash } = await import("node:crypto");
    const hex = createHash("sha256").update(Buffer.from(DEV_KEY, "base64")).digest("hex").slice(0, 32);
    const id = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
    expect(id).toBe("jfekiogplaamnceifeehipmomhojngcb");
  });

  it("ships every icon the manifest names", () => {
    const m = buildManifest({ version: "1.0.0", mainnetEnabled: false, storeBuild: false });
    for (const path of Object.values(m.icons)) {
      expect(existsSync(new URL(`../public/${path}`, import.meta.url)), path).toBe(true);
    }
  });
});
