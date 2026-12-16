import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain script, with no types.
import { LANGUAGES, stale } from "../scripts/i18n.mjs";

const own = (language: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../src/i18n/own/${language}.json`, import.meta.url), "utf8"));
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe("the page's words", () => {
  it("bundles what the page and the wallet modules it imports can ask for, as the wallet says it (npm run i18n)", () => {
    expect(stale()).toEqual([]);
  });

  it("has every key in every language, with the same placeholders", () => {
    const english = own("en");
    for (const language of LANGUAGES as string[]) {
      const words = own(language);
      expect(Object.keys(words).sort()).toEqual(Object.keys(english).sort());
      for (const [key, text] of Object.entries(english)) expect(placeholders(words[key]!), `${language} ${key}`).toEqual(placeholders(text));
    }
  });

  it("names every key the page's own, pay.*", () => {
    expect(Object.keys(own("en")).every((k) => k.startsWith("pay."))).toBe(true);
  });

  it("writes Seedelf and Seedelf Wallet as the wallet does", () => {
    for (const language of LANGUAGES as string[]) {
      for (const [key, text] of Object.entries(own(language))) {
        expect(text, `${language} ${key}`).not.toMatch(/\bseedelf/);
        expect(text, `${language} ${key}`).not.toMatch(/Seedelf wallet/);
        expect(text, `${language} ${key}`).not.toMatch(/\bSEEDELF/);
      }
    }
  });
});
