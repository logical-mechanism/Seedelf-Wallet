// Chunk 58's screens: the Collateral page's switch for private payments, and the note every private review shows,
// giveme.my's or the account's, as the build put up. Rendered as the pages render them.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { DEFAULT_PREFERENCES, type Preferences } from "../src/shared/preferences";
import type { GivemeStatus } from "../src/shared/rpc";
import { GivemeNote } from "../src/ui/components/GivemeNote";
import { PreferencesContext } from "../src/ui/preferences";

let Collateral: typeof import("../src/ui/screens/Collateral").Collateral;
let GivemeStatusLine: typeof import("../src/ui/screens/Collateral").GivemeStatusLine;

beforeAll(async () => {
  // The page's view (ui/view.ts) is read from its URL when the module loads.
  vi.stubGlobal("location", { search: "?view=tab", hash: "" });
  ({ Collateral, GivemeStatusLine } = await import("../src/ui/screens/Collateral"));
});

/** The text a person reads, without the markup. */
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&#x27;/g, "'").trim();

const withPrefs = (prefs: Partial<Preferences>, node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(
    createElement(PreferencesContext.Provider, { value: { prefs: { ...DEFAULT_PREFERENCES, ...prefs }, loaded: true, set: async () => undefined } }, node),
  );

describe("the Collateral page's switch for private payments (chunk 58)", () => {
  const page = (prefs: Partial<Preferences>) => withPrefs(prefs, createElement(Collateral, { onBack: () => undefined }));
  const button = (html: string) => html.match(/<button[^>]*data-testid="collateral-private-switch"[^>]*>/)![0];

  it("is off by default, and says giveme.my's collateral keeps private payments off the account", () => {
    const off = page({});
    expect(button(off)).toContain('aria-checked="false"');
    expect(button(off)).not.toContain("disabled");
    expect(text(off)).toContain("Put it up for private payments too");
    expect(text(off)).toContain("Private payments use giveme.my's collateral instead, so the collateral doesn't tie them to your account.");
  });

  it("on, says private payments put up this 5 ₳ and what that ties", () => {
    const on = page({ privateCollateral: "account" });
    expect(button(on)).toContain('aria-checked="true"');
    expect(text(on)).toContain(
      "Private payments put up this 5 ₳ instead of giveme.my's, so they need no service, and anyone can tie each one to this account.",
    );
    expect(text(on)).not.toContain("Private payments use giveme.my's collateral instead");
  });
});

describe("the Collateral page's light for giveme.my (the owner, 2026-12-02)", () => {
  const line = (status?: GivemeStatus) => renderToStaticMarkup(createElement(GivemeStatusLine, { status }));

  it("is green while giveme.my answers", () => {
    const html = line("up");
    expect(html).toContain('class="server-status server-status--up"');
    expect(html).toContain('role="status"');
    expect(html).toContain('data-testid="giveme-status"');
    expect(text(html)).toBe("giveme.my is answering.");
  });

  it("is red when it doesn't, and says private payments need it or the switch", () => {
    const html = line("down");
    expect(html).toContain("server-status--down");
    expect(text(html)).toBe("giveme.my isn't answering. Private payments need it, or the switch above.");
  });

  it("is red where giveme.my isn't offered, which a health check alone would show green, and points at the switch", () => {
    const html = line("notHere");
    expect(html).toContain("server-status--down");
    expect(text(html)).toBe("giveme.my isn't offered where you are. Private payments need the switch above.");
  });

  it("is grey with the account's collateral chosen, which asks giveme.my nothing", () => {
    const html = line("unused");
    expect(html).toContain("server-status--off");
    expect(text(html)).toBe("giveme.my isn't asked while this is on.");
  });

  it("says nothing before the worker has answered, on the page as it first renders too", () => {
    expect(line()).toBe("");
    for (const prefs of [{}, { privateCollateral: "account" as const }]) {
      const page = withPrefs(prefs, createElement(Collateral, { onBack: () => undefined }));
      expect(page).toContain('data-testid="collateral-private-switch"');
      expect(page).not.toContain("giveme-status");
      expect(page).not.toContain("server-status");
    }
  });
});

describe("a private review's collateral note (chunk 58)", () => {
  const note = (props: { funding?: boolean; account?: number }) => text(renderToStaticMarkup(createElement(GivemeNote, props)));

  it("is giveme.my's where the build put up giveme.my's", () => {
    expect(note({})).toContain("giveme.my lends the collateral, free: 5 ₳ of its own.");
    expect(note({ funding: true })).toContain("not the one-time account's");
  });

  it("is the account's, as a privacy note, where the build put up the account's", () => {
    const html = renderToStaticMarkup(createElement(GivemeNote, { account: 0 }));
    expect(html).toContain("callout--privacy");
    expect(note({ account: 0 })).toContain(
      "Your public account's set-aside 5 ₳ is the collateral, as Settings has it, so anyone can tie this transaction to that account.",
    );
    expect(note({ account: 0 })).not.toContain("giveme.my");
    expect(note({ account: 2, funding: true })).toContain("so anyone can tie this payment, and the session, to that account");
  });
});
