// New message's search (the owner, 2026-12-09): the Seedelfs taking first messages, as the worker's copy of the
// relay's list holds them (`messaging-listed`), searched here on the screen, so nothing typed reaches the worker or
// any server. A query finds a Seedelf by its tag, by the name a contact gives it, or by any run of its name's hex (what
// someone knows of the unique part). A tag is the text of the name's first bytes after the prefix, so matching the
// tag as text is matching the query's bytes in the name, case and lookalike letters aside. Tags aren't unique: a row
// whose tag reads like another's is marked, as a conversation's is (messaging.ts `tagShared`).

import type { Contact } from "../shared/rpc";
import { SEEDELF_PREFIX, SHOWN_SPACE } from "../shared/seedelf-name";
import { foldName, nameSkeleton } from "./format";
import { seedelfShown } from "./messaging";

/** The most rows the search shows; the rest are counted, for a longer query to narrow. */
export const SEARCH_SHOWN = 6;

export interface SeedelfHit {
  name: string;
  /**
   * Its tag reads like another listed Seedelf's, like a contact's name for another, or like another conversation's name:
   * anyone can mint any tag.
   */
  shared: boolean;
}

/**
 * The user's conversations' names, each with its Seedelf where it has one: what a tag is held to beside the listed tags
 * and the contacts, as a thread's own header holds it (messaging.ts `tagShared`), so a row never reads clean here and
 * flagged in the thread it starts (1.11.3's gate, messages#5 and words#2).
 */
export type NamedOthers = ReadonlyArray<{ title: string; seedelf?: string }>;

/** What's typed with nothing a page doesn't draw: spaces, line breaks and the format characters some pages put in long words. */
const bare = (typed: string): string => typed.replace(/[\s\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, "").toLowerCase();

/**
 * Whether what's typed reads as a Seedelf's name pasted, short of a whole one: it holds the prefix every name starts
 * with, or it's as long as a name. Where that finds no row, the field says the name's rule, as Send's does, never that
 * a whole name is still looked up: a name copied with a full stop, in quotes, a character over or under, or in its
 * short form (1.11.3's gate, messages#1 and words#1).
 */
export function readsAsName(query: string): boolean {
  const typed = bare(query);
  return typed.includes(SEEDELF_PREFIX) || typed.length >= NAME_CHARS;
}

/** A whole name's length, in hex characters (seedelf-name.ts `seedelfName`). */
const NAME_CHARS = 64;

/**
 * The listed Seedelfs `query` finds, best first, at most `shown`, and how many more it finds. Best: a tag or a
 * contact's name that starts with it, then one that holds it, then a name whose hex holds it (past the prefix, which
 * every name shares, or from the name's start, as a name pasted whole or in part is). Within each, contacts first, then
 * as `names` has them (the last listed first). Nothing for an empty query. `others`: the user's conversations' names,
 * which a row's tag is held to too.
 */
export function searchSeedelfs(
  query: string,
  names: readonly string[],
  contacts: readonly Contact[] | undefined,
  shown = SEARCH_SHOWN,
  others: NamedOthers = [],
): { hits: SeedelfHit[]; more: number } {
  const typed = query.trim();
  if (typed === "") return { hits: [], more: 0 };
  // Folded as names are compared everywhere (`foldName`): case and lookalike letters aside. A query that folds to
  // nothing (marks alone) finds by hex or not at all.
  const text = foldName(typed);
  const hex = bare(typed);
  const isHex = /^[0-9a-f]+$/.test(hex);
  const ranked: { name: string; rank: number; contact: boolean }[] = [];
  for (const name of names) {
    const { contact, tag } = seedelfShown(name, contacts);
    const words = [contact, tag?.replaceAll(SHOWN_SPACE, " ")].filter((w): w is string => w !== undefined).map(foldName);
    const rank = text !== "" && words.some((w) => w.startsWith(text))
      ? 0
      : text !== "" && words.some((w) => w.includes(text))
        ? 1
        : isHex && (name.startsWith(hex) || name.slice(SEEDELF_PREFIX.length).includes(hex))
          ? 2
          : undefined;
    if (rank !== undefined) ranked.push({ name, rank, contact: contact !== undefined });
  }
  ranked.sort((a, b) => a.rank - b.rank || Number(b.contact) - Number(a.contact));
  const looks = lookalikes(names, contacts, others);
  const hits = ranked.slice(0, shown).map(({ name }) => ({ name, shared: tagLooksShared(name, contacts, looks) }));
  return { hits, more: Math.max(0, ranked.length - shown) };
}

/**
 * Whether `name`, a whole name in the field (picked from a row or pasted), reads by its tag like another Seedelf's: the
 * row's own line, said again under what the lookup found, since the rows go once a name is whole (1.11.3's gate).
 */
export function nameLooksShared(
  name: string,
  names: readonly string[],
  contacts: readonly Contact[] | undefined,
  others: NamedOthers = [],
): boolean {
  return tagLooksShared(name, contacts, lookalikes(names, contacts, others));
}

/**
 * How many Seedelfs each look of a name stands for: the listed ones' tags, contacts' names for Seedelfs, and the
 * conversations' names (one with no Seedelf known counts as one of its own).
 */
function lookalikes(names: readonly string[], contacts: readonly Contact[] | undefined, others: NamedOthers): Map<string, Set<string>> {
  const looks = new Map<string, Set<string>>();
  const add = (look: string, name: string) => {
    if (!look) return;
    let of = looks.get(look);
    if (!of) looks.set(look, (of = new Set()));
    of.add(name);
  };
  for (const name of names) {
    const { tag } = seedelfShown(name, undefined);
    if (tag !== undefined) add(nameSkeleton(tag), name);
  }
  for (const c of contacts ?? []) if (c.kind === "seedelf") add(nameSkeleton(c.name), c.value);
  // No name is "#" and a number, so a conversation with no Seedelf known is never taken for a listed one.
  others.forEach((o, i) => add(nameSkeleton(o.title), o.seedelf ?? `#${i}`));
  return looks;
}

/** Whether `name`, shown by its tag (not a contact's name), reads like another Seedelf's tag, contact name or conversation. */
function tagLooksShared(name: string, contacts: readonly Contact[] | undefined, looks: Map<string, Set<string>>): boolean {
  const { contact, tag } = seedelfShown(name, contacts);
  if (contact !== undefined || tag === undefined) return false;
  const look = nameSkeleton(tag);
  return !!look && [...(looks.get(look) ?? [])].some((other) => other !== name);
}
