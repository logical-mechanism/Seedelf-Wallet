// What a refused review's alert says when giveme.my turned it away (blind test §9.5; chunk 58): an outage or a limit
// (5xx, 429), or a refusal (any other 4xx), is what a service that's gone, or going, most likely answers, a dead app's
// 503 or a deleted one's 404. The way round it, the public account's collateral (Settings, Collateral), is said in the
// alert itself, not only in the worker's words under Details, as the 451's headline says it (1.11.0's release review). A
// private review's (StaleFoot) and a session funding's (SessionRefusedFoot) alike. Rendered as the pages render them.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { RefusedBy } from "../src/shared/rpc";
import { SessionRefusedFoot } from "../src/ui/components/SessionRefused";
import { StaleFoot } from "../src/ui/components/StaleReview";

/** The text of a foot's alert alone, not its Details. */
function alertIn(html: string): string {
  const alert = html.match(/<p class="error" role="alert">([\s\S]*?)<\/p>/);
  return (alert?.[1] ?? "").replace(/&#x27;/g, "'");
}

const stale = (by: RefusedBy) =>
  alertIn(renderToStaticMarkup(createElement(StaleFoot, { detail: "the worker's words", by, busy: false, onAgain: () => undefined })));

const session = (by: RefusedBy) =>
  alertIn(
    renderToStaticMarkup(
      createElement(SessionRefusedFoot, {
        refusal: { kind: "again", changed: false, by, detail: "the worker's words" },
        busy: false,
        onAgain: () => undefined,
      }),
    ),
  );

const CHOICE = "Settings, Collateral can put up your public account's 5 ₳ instead, which ties the transaction to that account.";

describe("a giveme.my refusal's alert names the account's collateral", () => {
  it.each(["givemeBusy", "giveme"] as const)("on a private review, for %s", (by) => {
    expect(stale(by)).toContain(CHOICE);
  });

  it.each(["givemeBusy", "giveme"] as const)("on a session's refused funding, for %s", (by) => {
    expect(session(by)).toContain(CHOICE);
  });

  it("says it once for a 451, whose headline names it already", () => {
    expect(stale("givemeNotHere")).toContain("Choose your account's collateral in Settings, Collateral");
    expect(stale("givemeNotHere")).not.toContain(CHOICE);
    expect(session("givemeNotHere")).not.toContain(CHOICE);
  });

  it("doesn't, where nobody named refused it", () => {
    expect(alertIn(renderToStaticMarkup(createElement(StaleFoot, { detail: "x", busy: false, onAgain: () => undefined })))).not.toContain(CHOICE);
  });
});
