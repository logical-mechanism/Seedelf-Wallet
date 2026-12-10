// New message's search (src/ui/seedelf-search.ts, the owner's 2026-12-09 call): what a query finds among the listed
// Seedelfs, in what order, and which rows say their tag reads like another's. Nothing here asks the worker: the search
// is the screen's alone.
import { describe, expect, it } from "vitest";

import type { Contact } from "../src/shared/rpc";
import { nameLooksShared, readsAsName, SEARCH_SHOWN, searchSeedelfs } from "../src/ui/seedelf-search";

/** A whole name: the prefix, the tag's bytes, the output index, then `fill` for the transaction id, cut to 32 bytes. */
function nameOf(tag: string, fill: string, index = 0): string {
  const tagHex = [...tag].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  return `5eed0e1f${tagHex}${index.toString(16).padStart(2, "0")}${fill.repeat(64)}`.slice(0, 64);
}

const contact = (name: string, value: string): Contact => ({ id: name, kind: "seedelf", name, value }) as Contact;
const found = (query: string, names: string[], contacts?: Contact[]) => searchSeedelfs(query, names, contacts).hits.map((h) => h.name);

describe("what a query finds", () => {
  const abby = nameOf("abby", "c3");
  const crab = nameOf("crab", "d4");
  const untagged = `5eed0e1f00${"ab".repeat(27)}`;
  const names = [untagged, crab, abby];

  it("finds nothing for an empty query", () => {
    expect(searchSeedelfs("", names, undefined)).toEqual({ hits: [], more: 0 });
    expect(searchSeedelfs("  \n", names, undefined)).toEqual({ hits: [], more: 0 });
  });

  it("puts a tag that starts with it first, then one that holds it, then a name whose hex holds it", () => {
    expect(found("ab", names)).toEqual([abby, crab, untagged]);
  });

  it("reads a tag case aside", () => {
    expect(found("ABB", names)).toEqual([abby]);
    expect(found("Crab", names)).toEqual([crab]);
  });

  it("finds by any run of the name's hex past the prefix, so the unique end finds its Seedelf alone", () => {
    expect(found(crab.slice(-16), names)).toEqual([crab]);
    expect(found(crab.slice(-16).toUpperCase(), names)).toEqual([crab]);
  });

  it("never by the prefix's own hex alone, which every name shares, but by a name's start, as one pasted in part", () => {
    expect(found("0e1f", names)).toEqual([]);
    expect(found("5eed0e1f", names).sort()).toEqual([...names].sort());
    expect(found(abby.slice(0, 20), names)).toEqual([abby]);
  });

  it("finds a whole name pasted, its spaces and line breaks aside", () => {
    expect(found(`${crab.slice(0, 30)} \n${crab.slice(30)}`, names)).toEqual([crab]);
  });

  it("finds by a contact's name for a Seedelf, contacts first among as good matches", () => {
    const bob = nameOf("bob", "e5");
    const bobby = nameOf("bobby", "f6");
    const contacts = [contact("Bob from work", bob)];
    expect(found("work", [bobby, bob], contacts)).toEqual([bob]);
    expect(found("bob", [bobby, bob], contacts)).toEqual([bob, bobby]);
  });

  it("keeps the list's own order among as good matches (the last listed first)", () => {
    const one = nameOf("x1", "a1");
    const two = nameOf("x2", "b2");
    expect(found("x", [two, one])).toEqual([two, one]);
  });

  it(`shows ${SEARCH_SHOWN} at most and counts the rest`, () => {
    const many = Array.from({ length: SEARCH_SHOWN + 2 }, (_, i) => nameOf(`x${i}`, "c5"));
    const { hits, more } = searchSeedelfs("x", many, undefined);
    expect(hits).toHaveLength(SEARCH_SHOWN);
    expect(more).toBe(2);
  });
});

describe("a tag that reads like another's", () => {
  it("is marked on both rows: anyone can mint any tag", () => {
    const one = nameOf("alice", "a1");
    const two = nameOf("Alice", "b2");
    const other = nameOf("carol", "c3");
    const { hits } = searchSeedelfs("ali", [one, two, other], undefined);
    expect(hits).toEqual([
      { name: one, shared: true },
      { name: two, shared: true },
    ]);
    expect(searchSeedelfs("carol", [one, two, other], undefined).hits).toEqual([{ name: other, shared: false }]);
  });

  it("is marked where a contact's name for another Seedelf reads like it, never on the contact's own row", () => {
    const mine = nameOf("dave", "a1");
    const stranger = nameOf("dave", "b2");
    const { hits } = searchSeedelfs("dave", [stranger, mine], [contact("Dave", mine)]);
    expect(hits).toEqual([
      { name: mine, shared: false },
      { name: stranger, shared: true },
    ]);
  });
});

// 1.11.3's gate (messages#5, words#2): the thread's own header holds a tag to the user's other conversations' names
// (messaging.ts `tagShared`); the search held it to the listed tags and the contacts alone, so a row read clean here and
// flagged in the thread it started, after the first message had gone.
describe("a tag that reads like one of the user's conversations", () => {
  const alice = nameOf("alice", "a1");
  const twin = nameOf("alice", "b2");

  it("is marked for a conversation with another Seedelf, or with none known, never for its own", () => {
    const marked = (others: Array<{ title: string; seedelf?: string }>) =>
      searchSeedelfs("alice", [twin], undefined, SEARCH_SHOWN, others).hits;
    expect(marked([])).toEqual([{ name: twin, shared: false }]);
    // A Seedelf the user wrote to that's on the list no more, shown by its tag.
    expect(marked([{ title: "alice", seedelf: alice }])).toEqual([{ name: twin, shared: true }]);
    // A stranger's request the user named, no Seedelf shown.
    expect(marked([{ title: "Alice" }])).toEqual([{ name: twin, shared: true }]);
    // The user's own conversation with that very Seedelf is no other.
    expect(marked([{ title: "alice", seedelf: twin }])).toEqual([{ name: twin, shared: false }]);
    expect(marked([{ title: "carol" }])).toEqual([{ name: twin, shared: false }]);
  });

  it("is said of a whole name too, picked or pasted, on the list or not", () => {
    expect(nameLooksShared(alice, [alice, twin], undefined)).toBe(true);
    // Pasted, and not on the copy: it still reads like the one that is.
    expect(nameLooksShared(alice, [twin], undefined)).toBe(true);
    expect(nameLooksShared(alice, [alice], undefined)).toBe(false);
    expect(nameLooksShared(alice, [alice], undefined, [{ title: "alice" }])).toBe(true);
    // A contact's own Seedelf is named by the user, never by its tag.
    expect(nameLooksShared(alice, [alice, twin], [contact("Al", alice)])).toBe(false);
  });
});

// 1.11.3's gate (messages#1, words#1): what reads as a name pasted short of whole, where no row answers it, gets the
// name's rule from the field (Transfer.tsx `SeedelfNameInput`).
describe("what reads as a name pasted, short of whole", () => {
  const alice = nameOf("alice", "a1");

  it("holds the prefix every name starts with, or is as long as a name", () => {
    for (const typed of [
      `${alice}.`,
      `"${alice}"`,
      `${alice}0`,
      alice.slice(0, 63),
      "ab".repeat(32),
      `5eed0e1f…${alice.slice(-16)} #0`,
      `my Seedelf is ${alice}`,
      alice.toUpperCase().slice(0, 40),
      `5eed 0e1f 616c`,
    ]) {
      expect(readsAsName(typed), typed).toBe(true);
    }
  });

  it("is never a tag, a contact's name or the end of a name as the screens show it", () => {
    for (const typed of ["ali", "Bob from work", alice.slice(-16), alice.slice(8, 40), "5eed0e1", "   ", "🌱"]) {
      expect(readsAsName(typed), typed).toBe(false);
    }
  });

  it("finds by hex whatever a page doesn't draw in it", () => {
    const broken = `${alice.slice(0, 30)}\u200b${alice.slice(30, 50)}\u00ad\n${alice.slice(50)}`;
    expect(found(broken, [alice])).toEqual([alice]);
    expect(found(` ${alice.slice(-16).toUpperCase()}\u200b `, [alice])).toEqual([alice]);
  });
});
