// The relay's two pages read from bytes nobody shaped (the AI pass before mainnet; fuzz/README.md, *What it can't
// see*). The envelopes' page (protocol.md §17.5) and the certificate list's (§21.7) come from the relay, or from
// whatever answers in its place where the browser's access to sites is granted, and are read in the worker
// (relay.ts `readPage`, `readCertificatePage`), where no memory checker has anything to check. So this is the pages'
// part of the fuzzing: random bytes, and good pages with a field changed, cut, lengthened or spliced, from a fixed
// seed. A reader must answer a page that holds only what a page may, or throw RelayDown: never another error, and
// never a page that holds more than its bytes.
import { describe, expect, it } from "vitest";

import { readCertificatePage, readPage, RelayDown } from "../src/background/relay";

/** xorshift32 from a fixed seed: the same cases every run. */
function generator(seed: number) {
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  return {
    below: (n: number) => next() % n,
    pick: <T>(from: readonly T[]): T => from[next() % from.length]!,
    bytes: (n: number) => Uint8Array.from({ length: n }, () => next() & 0xff),
  };
}
type Random = ReturnType<typeof generator>;

/** An envelopes' page: its 16-byte header, then each envelope behind its 4-byte length. */
function envelopesPage(r: Random): Uint8Array {
  const sizes = Array.from({ length: r.below(6) }, () => r.pick([512, 2048, 8192, 32768, 1024, 0, 145, 600]));
  const out = new Uint8Array(16 + sizes.reduce((sum, n) => sum + 4 + n, 0));
  const view = new DataView(out.buffer);
  out[0] = 1;
  out[1] = r.below(4);
  view.setBigUint64(2, BigInt(r.below(2 ** 31)) * BigInt(r.below(2 ** 31)));
  out.set(r.bytes(4), 10);
  view.setUint16(14, sizes.length);
  let at = 16;
  for (const n of sizes) {
    view.setUint32(at, n);
    out.set(r.bytes(Math.min(n, 64)), at + 4);
    at += 4 + n;
  }
  return out;
}

/** A list page: its 13-byte header, then each entry behind its kind and 2-byte length. */
function listPage(r: Random): Uint8Array {
  const entries = Array.from({ length: r.below(8) }, () => r.pick([[1, 273], [1, 304], [1, 290], [2, 32], [1, 272], [1, 305], [2, 31], [3, 0], [9, 500], [0, 40]] as const));
  const out = new Uint8Array(13 + entries.reduce((sum, [, n]) => sum + 3 + n, 0));
  const view = new DataView(out.buffer);
  out[0] = 1;
  out[1] = r.below(4);
  view.setBigUint64(2, BigInt(r.below(2 ** 31)) * BigInt(r.below(2 ** 31)));
  out[10] = r.below(64);
  view.setUint16(11, entries.length);
  let at = 13;
  for (const [kind, n] of entries) {
    out[at] = kind;
    view.setUint16(at + 1, n);
    out.set(r.bytes(n), at + 3);
    at += 3 + n;
  }
  return out;
}

/** A page with something wrong, or nothing: a byte changed, a length field at an extreme, cut, longer, or two spliced. */
function changed(r: Random, page: Uint8Array, other: Uint8Array): Uint8Array {
  const out = new Uint8Array(page);
  switch (r.below(8)) {
    case 0:
      return out;
    case 1: {
      for (let i = r.below(4) + 1; i > 0 && out.length > 0; i--) out[r.below(out.length)] = r.below(256);
      return out;
    }
    case 2:
      return out.subarray(0, r.below(out.length + 1));
    case 3:
      return Uint8Array.from([...out, ...r.bytes(r.below(40) + 1)]);
    case 4: {
      // A count, or a length, at an extreme: 0xff over two to four bytes somewhere after the cursor.
      const at = 10 + r.below(Math.max(1, out.length - 10));
      out.fill(0xff, at, Math.min(out.length, at + 2 + r.below(3)));
      return out;
    }
    case 5: {
      const cut = r.below(out.length + 1);
      return Uint8Array.from([...out.subarray(0, cut), ...other.subarray(Math.min(other.length, r.below(other.length + 1)))]);
    }
    case 6: {
      if (out.length > 0) out[0] = r.below(4);
      return out;
    }
    default:
      return r.bytes(r.below(400));
  }
}

const HEX = /^[0-9a-f]*$/;
const CURSOR = /^(0|[1-9][0-9]*)$/;
const CASES = 20_000;

describe("the relay's pages, from bytes nobody shaped", { timeout: 120_000 }, () => {
  it("an envelopes' page reads as one, or is refused as the relay down: never anything else", () => {
    const r = generator(0x5eede1f0);
    let read = 0;
    for (let i = 0; i < CASES; i++) {
      const bytes = changed(r, envelopesPage(r), listPage(r));
      let page;
      try {
        page = readPage(bytes);
      } catch (error) {
        expect(error, `case ${i}`).toBeInstanceOf(RelayDown);
        continue;
      }
      read++;
      expect(page.cursor).toMatch(CURSOR);
      expect(page.prices).toHaveLength(4);
      let held = 0;
      for (const envelope of page.envelopes) {
        expect(envelope).toMatch(HEX);
        expect([512, 2048, 8192, 32768]).toContain(envelope.length / 2);
        held += envelope.length / 2 + 4;
      }
      // Never more than the page's own bytes.
      expect(16 + held).toBeLessThanOrEqual(bytes.length);
    }
    // Both ways happened: the cases aren't all refused, nor all read.
    expect(read).toBeGreaterThan(CASES / 20);
    expect(read).toBeLessThan(CASES);
  });

  it("a list page reads as one, or is refused as the relay down: never anything else", () => {
    const r = generator(0x11570e1f);
    let read = 0;
    for (let i = 0; i < CASES; i++) {
      const bytes = changed(r, listPage(r), envelopesPage(r));
      let page;
      try {
        page = readCertificatePage(bytes);
      } catch (error) {
        expect(error, `case ${i}`).toBeInstanceOf(RelayDown);
        continue;
      }
      read++;
      expect(page.cursor).toMatch(CURSOR);
      expect(page.price).toBeGreaterThanOrEqual(0);
      expect(page.price).toBeLessThanOrEqual(255);
      let held = 0;
      for (const entry of page.entries) {
        if ("certificate" in entry) {
          expect(entry.certificate).toMatch(HEX);
          expect(entry.certificate.length / 2).toBeGreaterThanOrEqual(273);
          expect(entry.certificate.length / 2).toBeLessThanOrEqual(304);
          held += entry.certificate.length / 2 + 3;
        } else {
          expect(entry.removed).toMatch(/^[0-9a-f]{64}$/);
          held += 32 + 3;
        }
      }
      expect(13 + held).toBeLessThanOrEqual(bytes.length);
    }
    expect(read).toBeGreaterThan(CASES / 20);
    expect(read).toBeLessThan(CASES);
  });
});
