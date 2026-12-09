// New message's search rows (the owner, 2026-12-09): the listed Seedelfs a query finds (seedelf-search.ts), each a
// button that puts its whole name in the field, where it's looked up as a pasted one is. A row says the Seedelf as
// every Messages screen does: its picture, the contact's name or its tag, and its short name, whose last sixteen and
// index tell two alike apart. One whose tag reads like another's says so on a line of its own.

import { useT } from "../../i18n";
import type { Contact, MessagingListed } from "../../shared/rpc";
import { seedelfShown, seedelfTitle } from "../messaging";
import { searchSeedelfs } from "../seedelf-search";
import { SeedelfMark } from "./SeedelfMark";

export function SeedelfSearch({
  query,
  listed,
  contacts,
  onPick,
}: {
  query: string;
  listed: MessagingListed;
  contacts: readonly Contact[] | undefined;
  onPick: (name: string) => void;
}) {
  const t = useT();
  const { hits, more } = searchSeedelfs(query, listed.names, contacts);
  if (!hits.length) {
    return (
      // The list as last read here, which may not hold one listed since: a whole name is still looked up.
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
                aria-label={`${title} ${shown.short}`}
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
                  <span className="token-row__sub token-row__sub--across token-row__sub--warn" data-testid="seedelf-search-shared">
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
