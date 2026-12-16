// Build-time constants from vite.config.ts `define`. The wallet's own
// (__MAINNET_ENABLED__) are declared in ../extension/src/env.d.ts.
declare const __COMMIT__: string;

declare module "virtual:wallet-tokens.css";
