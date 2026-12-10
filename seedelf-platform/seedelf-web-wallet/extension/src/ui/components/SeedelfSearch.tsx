// New message's search rows (the owner, 2026-12-09): the listed Seedelfs a query finds (seedelf-search.ts), each a
// button that puts its whole name in the field, where it's looked up as a pasted one is. A row says the Seedelf as
// every Messages screen does: its picture, the contact's name or its tag, and its short name, whose last sixteen and
// index tell two alike apart. One whose tag reads like another's says so on a line of its own, whole on as many lines
// as it takes, and in the row's label (1.11.3's gate, messages#2 and #3: it was cut to one line at the side panel's
// width, and the row's label, which a screen reader says in place of what the row holds, left it out). The line itself
// holds nothing but its own words: the critical-set guard follows whatever a warning's element reads
// (tests/i18n-critical-helpers.test.ts), and a row's name comes from a list the conversations' names helped rank.

import { useT } from "../../i18n";
import type { Contact } from "../../shared/rpc";
import { seedelfShown, seedelfTitle } from "../messaging";
import type { SeedelfHit } from "../seedelf-search";
import { SeedelfMark } from "./SeedelfMark";

export function SeedelfSearch({
  hits,
  more,
  contacts,
  onPick,
}: {
  /** What the query found, best first (seedelf-search.ts `searchSeedelfs`), and how many more it found. */
  hits: readonly SeedelfHit[];
  more: number;
  contacts: readonly Contact[] | undefined;
  onPick: (name: string) => void;
}) {
  const t = useT();
  if (!hits.length) {
    return (
      // The list as last read here, which may not hold one listed since: a whole name is still looked up. "No one
      // else's": the wallet's own aren't in it, and a new user's first try is their own tag (1.11.3's gate, words#3).
      <p className="note" role="status" data-testid="seedelf-search-none">
        {t("messages.searchNone")}
      </p>
    );
  }
  return (
    <div className="stack-tight">
      <ul className="list" aria-label={t("messages.searchFound")} data-testid="seedelf-search">
        {hits.map(({ name, shared }) => {
          const shown = seedelfShown(name, contacts);
          const title = seedelfTitle(shown);
          return (
            <li key={name}>
              <button
                type="button"
                className="token-row"
                onClick={() => onPick(name)}
                aria-label={shared ? `${title} ${shown.short} ${t("messages.warn.searchShared")}` : `${title} ${shown.short}`}
                data-testid="seedelf-search-row"
              >
                <SeedelfMark name={name} size={32} />
                <span className="token-row__label">{title}</span>
                {/* A contact's name in the title's place, its tag beside it: what anyone else sees it as. */}
                {shown.contact !== undefined && shown.tag !== undefined && (
                  <span className="token-row__amount token-row__amount--head note">{shown.tag}</span>
                )}
                <code className="token-row__sub token-row__sub--across">{shown.short}</code>
                {shared && (
                  <span className="token-row__sub token-row__sub--across wrap token-row__sub--warn" data-testid="seedelf-search-shared">
                    {t("messages.warn.searchShared")}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {more > 0 && (
        <p className="note" data-testid="seedelf-search-more">
          {t("messages.searchMore", { count: more })}
        </p>
      )}
    </div>
  );
}
