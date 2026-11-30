// Builds manifest.json at build time (see vite.config.ts).

import { corsOrigins, enabledNetworks, grantedOrigins, networkOrigins, serviceHosts } from "./networks.ts";
import { DAPP_ORIGINS } from "./shared/dapp.ts";

/**
 * Public half of a throwaway RSA key. It pins the extension ID of unpacked
 * builds to `jfekiogplaamnceifeehipmomhojngcb`, so the test wallet in
 * chrome.storage survives moving the folder. No private key exists or is
 * needed. Web Store builds must omit it (VITE_STORE_BUILD=true).
 */
export const DEV_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqswlP9QH0iugVcCP5EqIZK/i6IRI29WwHe6R5ng2hQ8w1lSZvqAJ0aTNY8/CrCr79ROgPMfMubq2ErJQAJ0OlD2frXpbl7gj1KFV16z+HRpZkapcVtTCD2r+rEocPt+ryx0w+5Y+m+uWNXUgCNL6sdHXC8qidMpkXJ4Y2onvV7BJRAoptpiv8dgdsFb8pIgdjiNBdR/Uaow/QKHWOE5clcgiP0QOMRfmeGIv/8ChDnTneLiRw6I6rIOtAXbvi/Ay2SO00Yoje7N7KCHUhqQscekyHpBvjOANNAs4lv9+qgEFhVPaq51COoXfSmuIzuefXKA5v5zcTSvbS/Fzv+vz0QIDAQAB";

/** The emblem at Chrome's icon sizes (public/icons, from ../brand). */
const ICONS = Object.fromEntries([16, 32, 48, 128].map((n) => [String(n), `icons/icon-${n}.png`]));

/**
 * The manifest's description in each language the wallet speaks, which is
 * also the Web Store's summary line: at most 132 characters each. The store
 * shows a visitor the one in their language, English otherwise. Built into
 * Chrome's _locales (`buildLocales`); the description, the screenshots and
 * the rest of each language's listing are in docs/store/README.md. Its
 * languages are written out, not imported: what vite.config.ts loads reaches
 * no i18n module (tests/import-boundaries.test.ts), and tests/manifest.test.ts
 * holds them to the bundled ones.
 */
export const SUMMARY: Record<"en" | "es" | "ja", string> = {
  en: "A Cardano wallet with a private balance built in. Stake and send in public, or pay anyone's Seedelf privately.",
  es: "Una billetera de Cardano con saldo privado integrado. Haz staking y envía en público, o paga en privado a cualquier Seedelf.",
  ja: "プライベート残高を内蔵した Cardano ウォレット。公開アカウントでステーキングや送金を行うことも、どの Seedelf にもプライベートに支払うこともできます。",
};

/** Chrome's _locales/<language>/messages.json, by language: what the manifest's `__MSG_appDesc__` reads. */
export function buildLocales() {
  return Object.fromEntries(
    Object.entries(SUMMARY).map(([language, message]) => [
      language,
      { appDesc: { message, description: "The extension's description, and the Web Store's summary line." } },
    ]),
  );
}

export interface ManifestOptions {
  version: string;
  mainnetEnabled: boolean;
  storeBuild: boolean;
  /** VITE_DATA_ORIGIN: the data layer a dev or e2e build reads (networks.ts `dataOrigin`). Never a store build's. */
  dataOrigin?: string;
}

export function buildManifest({ version, mainnetEnabled, storeBuild, dataOrigin = "" }: ManifestOptions) {
  // The store's build reads only the origin networks.ts gives it: a local API's would ship to every user.
  if (storeBuild && dataOrigin) throw new Error("A store build never takes VITE_DATA_ORIGIN: unset it.");
  const networks = enabledNetworks(mainnetEnabled);
  const origins = networkOrigins(networks);
  return {
    manifest_version: 3,
    name: "Seedelf Wallet",
    short_name: "Seedelf",
    // SUMMARY, in Chrome's language where the wallet speaks it.
    default_locale: "en",
    description: "__MSG_appDesc__",
    version,
    icons: ICONS,
    // No popup: the button opens the wallet in a full tab (the worker's
    // action.onClicked), or in the side panel when the user chooses it
    // (shared/open-in.ts).
    action: {
      default_title: "Seedelf Wallet",
      default_icon: ICONS,
    },
    side_panel: {
      default_path: "index.html?view=panel",
    },
    background: {
      service_worker: "sw.js",
      type: "module",
    },
    // storage: the vault and the unlocked session; alarms: auto-lock;
    // sidePanel: the wallet in Chrome's side panel, when the user chooses it;
    // scripting: the dApp connector's content scripts, registered only while
    // the user has it on (shared/dapp.ts); offscreen: Seedelf Messaging's own
    // document, whose workers hold its key apart from the wallet's (chunk 56,
    // background/messaging-proxy.ts). Chrome shows no warning for it.
    permissions: ["storage", "alarms", "sidePanel", "scripting", "offscreen"],
    // runtime.getContexts, which finds the wallet's open tab.
    minimum_chrome_version: "116",
    host_permissions: serviceHosts(networks),
    // Asked for only when the user turns the dApp connector on: nothing is
    // added to any page until then. Kept when it's turned off: taking back
    // `https://*/*` would take the hosts above too (background/connector.ts).
    optional_host_permissions: DAPP_ORIGINS,
    // WebAssembly needs 'wasm-unsafe-eval'; connect-src limits network access
    // to the extension itself, the wallet's own services, Minswap's
    // aggregator for swaps in private sessions, the data layer where the
    // build has one, and the IPFS gateway for an NFT's image the user asks to
    // see (which the worker fetches, and the page shows as data). Fonts and
    // images ship inside the extension.
    content_security_policy: {
      extension_pages: [
        "default-src 'self'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "object-src 'none'",
        `connect-src 'self' ${[...origins, ...corsOrigins(networks, dataOrigin), ...grantedOrigins()].join(" ")}`,
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
      ].join("; "),
    },
    ...(storeBuild ? {} : { key: DEV_KEY }),
  };
}
