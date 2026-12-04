// A Seedelf's round picture (components/SeedelfMark.tsx, the owner, 2026-12-03): drawn from its name alone, the same
// every time, never empty or full, mirrored, and unlike for two Seedelfs a mint made side by side.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { HUES, markDesign, SeedelfMark } from "../src/ui/components/SeedelfMark";

/** A Seedelf's name: the prefix, its tag, a zero, filler and its last sixteen, with `index` in the byte after the tag. */
const nameOf = (tag: string, tail = "0123456789abcdef", index = "00") => {
  const head = "5eed0e1f" + Buffer.from(tag).toString("hex") + index;
  return head + "c".repeat(64 - head.length - tail.length) + tail;
};

/** Many names, as random as a mint's: a fixed generator, so a failure is the same every run. */
function names(count: number): string[] {
  let seed = 12345;
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
  return Array.from({ length: count }, () => {
    let hex = "5eed0e1f";
    while (hex.length < 64) hex += (next() >>> 24).toString(16).padStart(2, "0");
    return hex;
  });
}

const key = (name: string) => {
  const d = markDesign(name);
  return `${d.cells.map(Number).join("")}:${d.hue}:${d.shade}`;
};

describe("a Seedelf's picture", () => {
  it("is drawn from the name alone: the same every time, and the same for its name in capitals", () => {
    const name = nameOf("alice");
    expect(markDesign(name)).toEqual(markDesign(name));
    expect(markDesign(name.toUpperCase())).toEqual(markDesign(name));
    expect(renderToStaticMarkup(createElement(SeedelfMark, { name }))).toBe(renderToStaticMarkup(createElement(SeedelfMark, { name })));
  });

  it("is never an empty disc or a full square, is mirrored about its middle column, and takes one of the hues", () => {
    for (const name of names(2000)) {
      const { cells, hue } = markDesign(name);
      expect(cells).toHaveLength(25);
      const on = cells.filter(Boolean).length;
      expect(on, name).toBeGreaterThanOrEqual(4);
      expect(on, name).toBeLessThan(25);
      for (let row = 0; row < 5; row++) {
        expect(cells[row * 5], name).toBe(cells[row * 5 + 4]);
        expect(cells[row * 5 + 1], name).toBe(cells[row * 5 + 3]);
      }
      expect(HUES as readonly number[]).toContain(hue);
    }
  });

  it("draws two Seedelfs from one mint, which differ in one byte, unlike each other", () => {
    for (const tag of ["alice", "bob", "x", ""]) {
      expect(key(nameOf(tag, "0123456789abcdef", "00"))).not.toBe(key(nameOf(tag, "0123456789abcdef", "01")));
    }
  });

  it("spreads many names over many pictures, every hue among them", () => {
    const all = names(2000);
    const drawn = new Set(all.map(key));
    // 2,000 names over 2^15 patterns, ten hues and two shades: a few may share, never many.
    expect(drawn.size).toBeGreaterThan(1990);
    expect(new Set(all.map((n) => markDesign(n).hue)).size).toBe(HUES.length);
  });

  it("is decorative: hidden from a screen reader, with nothing in it but shapes", () => {
    const html = renderToStaticMarkup(createElement(SeedelfMark, { name: nameOf("alice"), size: 32 }));
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('width="32"');
    expect(html).not.toMatch(/<(image|text|use|foreignObject)\b/);
  });
});
