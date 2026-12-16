// The page's words: its own keys (own/*.json) through the wallet's i18n,
// which the page's build runs on src/i18n/bundles (scripts/i18n.mjs). The
// wallet's `t` takes the wallet's keys; `pt` takes the page's.

import { useT } from "../../../extension/src/i18n";
import { i18n } from "../../../extension/src/i18n/core";
import type own from "./own/en.json";

type Plural = "_zero" | "_one" | "_two" | "_few" | "_many" | "_other";
type WithoutPlural<K extends string> = K extends `${infer Base}${Plural}` ? Base : K;

/** A key of the page's own, or the base of a plural pair (`pay.wallet.leftOut`). */
export type PayKey = WithoutPlural<keyof typeof own & string>;

export function pt(key: PayKey, options?: Record<string, unknown>): string {
  return i18n.t(key, options ?? {}) as string;
}

/** `pt`, and a redraw when the language changes. */
export function usePt(): typeof pt {
  useT();
  return pt;
}
