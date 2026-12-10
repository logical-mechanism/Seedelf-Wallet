// The Messages screen itself (screens/Messages.tsx) on the tree's fake DOM, the worker answered by the test: what it
// draws for each state the 1.10.0 gate's worker rounds added, and what each press asks (the gate's S1 to S6 and its
// Package B). Before it, nothing in tests/ rendered Messages (screens#12): the round-one review's scratch tests are
// the start of this one.
import { readFileSync } from "node:fs";

import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { Contact, MessagingConversation, MessagingEntry, MessagingOverview, MessagingThread } from "../src/shared/rpc";
import { answer as answered, type Asked, click, elements, FakeElement, FakeEvent, fakeDocument, fakeDom, type FakeNode, type Root, submit } from "./fake-dom";

const worker = vi.hoisted(() => ({ waiting: [] as Asked[] }));
vi.mock("../src/ui/background", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  call: (type: string, payload: unknown) => new Promise((resolve, reject) => worker.waiting.push({ type, payload, resolve, reject })),
}));

// What the fake DOM lacks and the screen asks of a browser.
const media = { wide: false };
const listeners = new Set<(m: unknown) => void>();
vi.stubGlobal("HTMLInputElement", class {});
// Settings reads which view it is (view.ts) as it loads.
vi.stubGlobal("location", { search: "", hash: "" });
vi.stubGlobal("matchMedia", () => ({ matches: media.wide, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("chrome", {
  runtime: {
    onMessage: { addListener: (l: (m: unknown) => void) => listeners.add(l), removeListener: (l: (m: unknown) => void) => listeners.delete(l) },
  },
  storage: { local: { onChanged: { addListener() {}, removeListener() {} } } },
});
(fakeDocument as unknown as { visibilityState: string }).visibilityState = "visible";
// React asks whether the browser has the input event before it listens for one: say so, before react-dom loads.
(fakeDocument as unknown as { oninput: null }).oninput = null;
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).showModal = () => {};
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).close = () => {};
// A site's question scrolls a field into view (DappApprovals).
(FakeElement.prototype as unknown as { scrollIntoView(): void }).scrollIntoView = () => {};

const { Messages, PRESS_WAIT_SHOWN_MS } = await import("../src/ui/screens/Messages");
const { EMOJI } = await import("../src/ui/components/EmojiPicker");
const { NetworkContext } = await import("../src/ui/network");
const { ContactEditor } = await import("../src/ui/components/Contacts");
const { RemoveWallet, ServerStatusLine, KoiosOnly } = await import("../src/ui/screens/Settings");
const { Reset } = await import("../src/ui/screens/Unlock");
const { MessagesRow } = await import("../src/ui/screens/Home");
const { PreferencesContext } = await import("../src/ui/preferences");
const { DEFAULT_PREFERENCES } = await import("../src/shared/preferences");
const { DappApprovals } = await import("../src/ui/screens/DappApprovals");

let createRoot: (container: unknown) => Root;
beforeAll(async () => {
  createRoot = await fakeDom();
});
afterEach(() => {
  worker.waiting.length = 0;
  listeners.clear();
  media.wide = false;
});

const answer = (type: string, value: unknown, error?: Error) => answered(worker.waiting, type, value, error);
const asked = (type: string) => worker.waiting.filter((w) => w.type === type);
const byTest = (root: FakeNode, id: string) => elements(root).filter((e) => e.getAttribute("data-testid") === id);
const one = (root: FakeNode, id: string) => {
  const found = byTest(root, id);
  if (found.length !== 1) throw new Error(`${found.length} elements with data-testid="${id}"`);
  return found[0]!;
};
const labelled = (root: FakeNode, label: string) => elements(root).filter((e) => e.getAttribute("aria-label") === label);
const button = (root: FakeNode, text: string) => {
  const found = elements(root).filter((e) => e.localName === "button" && e.textContent === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons "${text}"`);
  return found[0]!;
};
const classes = (e: FakeElement) => (e.getAttribute("class") ?? "").split(/\s+/);
/** Whether the list's line `id` is a row of the list's one box of warnings (a warning callout). */
const inWarnings = (root: FakeNode, id: string) => {
  const box = one(root, "messages-notices");
  return classes(box).includes("callout--warn") && elements(box).includes(one(root, id));
};

/** The worker's broadcast that the network's messages changed. */
async function changed() {
  await act(async () => {
    for (const l of [...listeners]) l({ event: "messaging-changed", network: "preprod" });
    await new Promise((done) => setTimeout(done, 0));
  });
}

/** Types `text` into a box: its value, then the input event React's onChange hears. */
function type(box: FakeElement, text: string) {
  act(() => {
    if (box.localName === "input") (box as unknown as { type: string }).type ??= "text";
    (box as unknown as { value: string }).value = text;
    box.dispatchEvent(new FakeEvent("input"));
  });
}
// A box React has just drawn holds its text as its defaultValue, which a browser shows (the fake DOM keeps it as set).
const valueOf = (box: FakeElement) => (box as unknown as { value?: string; defaultValue?: string }).value ?? (box as unknown as { defaultValue?: string }).defaultValue;

class Key extends FakeEvent {
  constructor(
    readonly key: string,
    readonly shiftKey = false,
    readonly isComposing = false,
  ) {
    super("keydown");
  }
}
function press(box: FakeElement, key: Key) {
  act(() => {
    box.dispatchEvent(key);
  });
  return key;
}

const nameOf = (tag: string, tail: string) => {
  const head = "5eed0e1f" + Buffer.from(tag).toString("hex") + "00";
  return head + "c".repeat(64 - head.length - tail.length) + tail;
};
const MINE = nameOf("web-wallet", "1111222233334444");
const ALICE = nameOf("alice", "0123456789abcdef");
const LOOKALIKE = nameOf("Alice B", "aaaabbbbccccdddd");
const CONTACT: Contact = { id: "1", name: "Alice B", kind: "seedelf", value: ALICE, network: "preprod" };
const now = Date.now();
const REGISTER = { generator: "a".repeat(96), publicValue: "b".repeat(96) };

const conversation = (over: Partial<MessagingConversation> & Pick<MessagingConversation, "cid" | "role">): MessagingConversation => ({
  startedAt: now - 3600_000,
  lastAt: now - 60_000,
  unread: 0,
  outbox: 0,
  unanswered: false,
  ...over,
});
const overviewOf = (conversations: MessagingConversation[], more: Partial<MessagingOverview> = {}): MessagingOverview => ({
  on: true,
  conversations,
  requests: [],
  ...more,
});
const threadOf = (c: MessagingConversation, messages: MessagingEntry[], more: Partial<MessagingThread> = {}): MessagingThread => ({
  conversation: c,
  messages,
  trimmed: 0,
  missing: 0,
  maxTextBytes: 1500,
  ...more,
});

interface Mounted {
  container: FakeElement;
  root: Root;
  setOverview: ReturnType<typeof vi.fn>;
  reload: ReturnType<typeof vi.fn>;
  rerender: (overview: MessagingOverview | undefined, error?: string) => void;
}

async function mount(overview: MessagingOverview | undefined, { contacts = [] as Contact[], error }: { contacts?: Contact[]; error?: string } = {}): Promise<Mounted> {
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  const setOverview = vi.fn();
  const reload = vi.fn();
  const rerender = (next: MessagingOverview | undefined, err?: string) =>
    act(() =>
      root.render(
        createElement(
          NetworkContext.Provider,
          { value: "preprod" },
          createElement(Messages, { overview: next, error: err, reload, setOverview, onBack: () => {} }),
        ),
      ),
    );
  rerender(overview, error);
  await answer("contacts", contacts);
  return { container, root, setOverview, reload, rerender };
}

async function openThread(c: MessagingConversation, messages: MessagingEntry[] = [], more: Partial<MessagingThread> = {}, options: { overview?: Partial<MessagingOverview>; contacts?: Contact[] } = {}) {
  const mounted = await mount(overviewOf([c], options.overview), options.contacts ? { contacts: options.contacts } : {});
  click(byTest(mounted.container, "messages-conversation")[0]!);
  await answer("messaging-thread", threadOf(c, messages, more));
  return mounted;
}

const verified: MessagingEntry = { id: 1, dir: "in", at: now - 60_000, reveal: { status: "verified", name: ALICE } };
const WORDS = "Showed you their Seedelf tagged “alice” (5eed0e1f…0123456789abcdef\u00a0#0), verified on the chain";

describe("the wallet's own notice of a reveal (S1, screens#1)", () => {
  it("is drawn as a notice, never as a bubble, and a text that says its words is a bubble and nothing else", async () => {
    const real = conversation({ cid: "c1", role: "responder", to: MINE, revealed: { name: ALICE, at: now } });
    const { container, root } = await openThread(real, [{ id: 0, dir: "in", at: now - 70_000, text: WORDS }, verified]);
    const notice = one(container, "reveal-notice");
    expect(notice.localName).toBe("li");
    expect(classes(notice)).toContain("thread__notice");
    expect(classes(notice)).not.toContain("bubble");
    expect(one(container, "bubble-reveal").textContent).toBe(WORDS);
    // Marked with the shield, which no bubble has.
    expect(elements(notice).some((e) => e.localName === "svg")).toBe(true);
    // The other side's text of the same words: a bubble of theirs, with none of the notice's markup.
    const [text] = byTest(container, "bubble");
    expect(byTest(container, "bubble")).toHaveLength(1);
    expect(text!.textContent).toContain(WORDS);
    expect(classes(text!)).toEqual(["bubble", "bubble--in"]);
    expect(elements(text!).some((e) => /thread__notice|bubble-reveal|reveal-notice/.test(`${e.getAttribute("class")} ${e.getAttribute("data-testid")}`))).toBe(false);
    expect(elements(text!).some((e) => e.localName === "svg")).toBe(false);
    act(() => root.unmount());
  });

  it("says the list's reveal line and 'You:' in styles of their own, never as the other side's words (screens#13)", async () => {
    const rows = [
      conversation({ cid: "r", role: "responder", to: MINE, revealed: { name: ALICE, at: now }, last: { dir: "in", reveal: true } }),
      conversation({ cid: "o", role: "initiator", handle: ALICE, last: { dir: "out", text: "I agreed to pay" } }),
      conversation({ cid: "i", role: "initiator", handle: LOOKALIKE, last: { dir: "in", text: "You: I agreed to pay" } }),
    ];
    const { container, root } = await mount(overviewOf(rows));
    const [reveal, mine, theirs] = byTest(container, "messages-conversation");
    expect(elements(reveal!).find((e) => classes(e).includes("convo__notice"))?.textContent).toBe("Showed you a Seedelf");
    const own = elements(mine!).find((e) => classes(e).includes("convo__preview"))!;
    expect(classes(own)).toContain("convo__preview--you");
    expect(elements(own).find((e) => classes(e).includes("convo__said"))?.textContent).toBe("I agreed to pay");
    const other = elements(theirs!).find((e) => classes(e).includes("convo__preview"))!;
    expect(other.textContent).toBe("You: I agreed to pay");
    expect(classes(other)).not.toContain("convo__preview--you");
    expect(elements(other).some((e) => classes(e).includes("convo__said") || classes(e).includes("convo__notice"))).toBe(false);
    act(() => root.unmount());
  });
});

describe("what a message draws (screens#11)", () => {
  it("stays inside its bubble: a stack of combining marks can't paint over the bubbles and notices above", () => {
    const css = readFileSync(new URL("../src/ui/styles.css", import.meta.url), "utf8");
    const rule = css.match(/\n\.bubble \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/overflow:\s*hidden|contain:\s*paint/);
  });
});

describe("a reveal not checked on the chain yet (S4, W2)", () => {
  const c = conversation({ cid: "c1", role: "responder", to: MINE });
  const unchecked: MessagingEntry = { id: 0, dir: "in", at: now - 1000, reveal: { status: "unchecked" } };

  it("says so, and checks only at the user's press, with one request", async () => {
    const { container, root } = await openThread(c, [unchecked]);
    expect(one(container, "bubble-reveal").textContent).toBe("Showed you a Seedelf, not checked on the chain yet");
    expect(asked("messaging-check-reveal")).toHaveLength(0);
    click(one(container, "reveal-check"));
    expect(asked("messaging-check-reveal").map((w) => w.payload)).toEqual([{ cid: "c1" }]);
    await answer("messaging-check-reveal", null);
    // Read again: verified, named, and no button left.
    await answer("messaging-thread", threadOf({ ...c, revealed: { name: ALICE, at: now } }, [{ ...unchecked, reveal: { status: "verified", name: ALICE } }]));
    expect(one(container, "bubble-reveal").textContent).toBe(WORDS);
    expect(byTest(container, "reveal-check")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("says why a check was refused, and stays unchecked", async () => {
    const { container, root } = await openThread(c, [unchecked]);
    click(one(container, "reveal-check"));
    await answer("messaging-check-reveal", undefined, new Error("Koios didn't answer."));
    expect(one(container, "thread-press-error").textContent).toBe("Koios didn't answer.");
    expect(byTest(container, "reveal-check")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("offers no check while Messages are off, and none while one runs", async () => {
    const off = await openThread(c, [unchecked], {}, { overview: { on: false } });
    expect(byTest(off.container, "reveal-check")).toHaveLength(0);
    act(() => off.root.unmount());
    const running = await openThread(c, [{ ...unchecked, reveal: { status: "checking" } }]);
    expect(one(running.container, "bubble-reveal").textContent).toBe("Showed you a Seedelf, checking it on the chain");
    expect(byTest(running.container, "reveal-check")).toHaveLength(0);
    act(() => running.root.unmount());
  });

  it("never names one that failed", async () => {
    const { container, root } = await openThread(c, [{ ...unchecked, reveal: { status: "failed" } }]);
    expect(one(container, "bubble-reveal").textContent).toBe("Showed you a Seedelf that couldn't be verified, so it isn't named.");
    expect(classes(one(container, "reveal-notice"))).toContain("thread__notice--failed");
    act(() => root.unmount());
  });
});

describe("a sent message's state (S4)", () => {
  const c = conversation({ cid: "c1", role: "responder", to: MINE });
  const states = async (messages: MessagingEntry[], overview: Partial<MessagingOverview> = {}) => {
    const mounted = await openThread(c, messages, {}, { overview });
    return { ...mounted, texts: byTest(mounted.container, "bubble-state").map((e) => e.textContent) };
  };

  it("offers Send again for what the server refused, its bytes kept, and only that", async () => {
    const { container, root, texts } = await states([
      { id: 0, dir: "out", at: now, text: "a", sent: "refused", refusedBy: "server", resend: true },
      { id: 1, dir: "out", at: now, text: "b", sent: "refused", refusedBy: "wallet" },
    ]);
    expect(texts).toEqual([" · not sent: the server refused it Send again", " · not sent: Seedelf Wallet couldn't encrypt it"]);
    expect(byTest(container, "bubble-resend")).toHaveLength(1);
    click(one(container, "bubble-resend"));
    expect(asked("messaging-resend").map((w) => w.payload)).toEqual([{ cid: "c1", id: 0 }]);
    act(() => root.unmount());
  });

  it("offers no Send again while Messages are off", async () => {
    const { container, root } = await states([{ id: 0, dir: "out", at: now, text: "a", sent: "refused", refusedBy: "server", resend: true }], { on: false });
    expect(byTest(container, "bubble-resend")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("says 'sent' alone once its time on the server has passed, never that it still expires (i18n#5)", async () => {
    const { root, texts } = await states([
      { id: 0, dir: "out", at: now - 40 * 3600_000, text: "old", sent: "posted", expires: now - 4 * 3600_000 },
      { id: 1, dir: "out", at: now, text: "new", sent: "posted", expires: now + 36 * 3600_000 },
    ]);
    expect(texts[0]).toBe(" · sent");
    expect(texts[1]).toMatch(/^ · sent, expires /);
    act(() => root.unmount());
  });

  it("says a text still queued after one already sealed waits for a reply, not for its stamp", async () => {
    const { root, texts } = await states([
      { id: 0, dir: "out", at: now, text: "first", sent: "queued" },
      { id: 1, dir: "out", at: now, text: "second", sent: "posted", expires: now + 3600_000 },
      { id: 2, dir: "out", at: now, text: "third", sent: "queued" },
    ]);
    expect(texts).toEqual([" · preparing", expect.stringMatching(/^ · sent, expires/), " · waiting for a reply"]);
    act(() => root.unmount());
  });

  it("says in how long its own next try comes, in words no time of day reads as, and never reads that out as it changes (screens#14)", async () => {
    const { container, root } = await states([
      { id: 0, dir: "out", at: now, text: "big", sent: "pending", nextTry: Date.now() + 125_000 },
      { id: 1, dir: "out", at: now, text: "small", sent: "pending" },
      { id: 2, dir: "out", at: now, text: "soon", sent: "pending", nextTry: Date.now() + 40_000 },
    ]);
    const [big, small, soon] = byTest(container, "bubble-state");
    // As a declined site's wait is said (ui/sites.ts `waitText`): "2:05" read as a clock's time to the blind reader.
    expect(big!.textContent).toBe(" · sending in 3 min");
    expect(big!.getAttribute("aria-live")).toBe("off");
    expect(small!.textContent).toBe(" · sending");
    expect(small!.getAttribute("aria-live")).toBeNull();
    expect(soon!.textContent).toMatch(/^ · sending in (39|40) s$/);
    expect(byTest(container, "bubble-state").map((e) => e.textContent).join("")).not.toMatch(/\d:\d\d/);
    act(() => root.unmount());
  });
});

// The 1.10.0 gate's blind reading: a first-time reader's worst problem was a message whose row and thread said two
// things. A refused message's row read "You: …", as if it went; with the server paused the row said "Sending…" and
// the thread counted down "sending in 1:54" beside the notice that the server is asked again in an hour. Each state a
// message of the user's can be in, drawn from ONE state in both places (the tab's two panes): the row, and the line.
describe("a message's state says the same in its row and in its thread", () => {
  type Case = {
    name: string;
    overview?: Partial<MessagingOverview>;
    c?: Partial<MessagingConversation>;
    messages: MessagingEntry[];
    row: string | RegExp;
    line: string | RegExp;
  };
  const out = (over: Partial<MessagingEntry>, id = 0): MessagingEntry => ({ id, dir: "out", at: now, text: "hello there", ...over });
  const waiting = { outbox: 1, last: { dir: "out" as const, text: "hello there" } };
  const cases: Case[] = [
    {
      name: "refused by the server",
      c: { last: { dir: "out", text: "hello there", unsent: "refused" } },
      messages: [out({ sent: "refused", refusedBy: "server", resend: true })],
      row: "Not sent",
      line: " · not sent: the server refused it Send again",
    },
    {
      name: "refused by the wallet",
      c: { last: { dir: "out", text: "hello there", unsent: "refused" } },
      messages: [out({ sent: "refused", refusedBy: "wallet" })],
      row: "Not sent",
      line: " · not sent: Seedelf Wallet couldn't encrypt it",
    },
    {
      name: "paused, where the relay had asked it to wait",
      overview: { paused: true, pausedAskAt: Date.now() + 3600_000 },
      c: waiting,
      messages: [out({ sent: "pending", nextTry: Date.now() + 114_000 })],
      row: "Waiting: Messages are paused",
      line: " · waiting: Messages are paused",
    },
    {
      name: "paused, its stamp not yet solved",
      overview: { paused: true },
      c: waiting,
      messages: [out({ sent: "queued", working: { seconds: 7 } })],
      row: "Waiting: Messages are paused",
      line: " · waiting: Messages are paused",
    },
    {
      name: "no answer from the server, where the relay had asked it to wait",
      overview: { offline: true },
      c: waiting,
      messages: [out({ sent: "pending", nextTry: Date.now() + 114_000 })],
      row: "Waiting for the server",
      line: " · waiting for the server",
    },
    {
      name: "no answer from the server, its proof of work under way",
      overview: { offline: true },
      c: waiting,
      messages: [out({ sent: "pending", working: { seconds: 5 } })],
      row: "Waiting for the server",
      line: " · waiting for the server",
    },
    {
      name: "waiting for a reply",
      c: { outbox: 1, last: { dir: "out", text: "hello there", unsent: "reply" } },
      messages: [out({ sent: "posted", expires: Date.now() + 3600_000 }), out({ sent: "queued" }, 1)],
      row: "Waiting for a reply",
      line: " · waiting for a reply",
    },
    {
      name: "waiting for a reply, the switch off",
      overview: { on: false },
      c: { outbox: 1, last: { dir: "out", text: "hello there", unsent: "reply" } },
      messages: [out({ sent: "posted", expires: Date.now() + 3600_000 }), out({ sent: "queued" }, 1)],
      row: "Waiting for a reply",
      line: " · waiting for a reply",
    },
    {
      name: "the switch off",
      overview: { on: false },
      c: waiting,
      messages: [out({ sent: "pending" })],
      row: "Waiting to send",
      line: " · waiting for Messages to be on",
    },
    {
      name: "the relay's own delay",
      c: waiting,
      messages: [out({ sent: "pending", nextTry: Date.now() + 125_000 })],
      row: "Sending…",
      line: " · sending in 3 min",
    },
    {
      name: "its stamp being solved",
      c: waiting,
      messages: [out({ sent: "queued", working: { seconds: 7 } })],
      row: "Sending…",
      line: " · preparing, about 7 s",
    },
    {
      name: "being posted",
      c: waiting,
      messages: [out({ sent: "pending" })],
      row: "Sending…",
      line: " · sending",
    },
    {
      name: "sent",
      c: { last: { dir: "out", text: "hello there" } },
      messages: [out({ sent: "posted", expires: Date.now() + 3600_000 })],
      row: "You: hello there",
      line: /^ · sent, expires /,
    },
    {
      name: "sent, and past its time on the server",
      c: { last: { dir: "out", text: "hello there" } },
      messages: [out({ sent: "posted", expires: Date.now() - 3600_000 })],
      row: "You: hello there",
      line: " · sent",
    },
  ];

  it.each(cases)("$name", async ({ overview, c: over, messages, row, line }) => {
    media.wide = true;
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, ...over });
    const { container, root } = await openThread(c, messages, {}, { overview });
    const shown = elements(one(container, "messages-conversation")).find((e) => classes(e).includes("convo__preview"))!.textContent;
    const said = byTest(container, "bubble-state").at(-1)!.textContent;
    if (typeof row === "string") expect(shown).toBe(row);
    else expect(shown).toMatch(row);
    if (typeof line === "string") expect(said).toBe(line);
    else expect(said).toMatch(line);
    // No clock beside a notice, in either place.
    expect(`${shown}${said}`.replace(/expires .*/, "")).not.toMatch(/\d:\d\d/);
    act(() => root.unmount());
  });

  it("says the same words for each hold in the row and in the line, in three languages", () => {
    for (const code of ["en", "es", "ja"]) {
      const words: Record<string, string> = JSON.parse(readFileSync(new URL(`../src/i18n/translations/${code}.json`, import.meta.url), "utf8"));
      for (const hold of ["waitingPaused", "waitingServer"]) {
        expect(words[`messages.sent.${hold}`]!.toLowerCase(), `${code} ${hold}`).toBe(words[`messages.${hold}`]!.toLowerCase());
      }
      expect(words["messages.waitingReply"]!.toLowerCase(), code).toBe(words["messages.sent.waitsForReply"]!.toLowerCase());
      expect(words["messages.state.warn.notSent"], code).toBeTruthy();
    }
  });

  it("says a last message of the other side's, whatever of the user's before it wasn't sent", async () => {
    // The worker hands `unsent` only for a last message of the user's own (messaging.ts `unsentOf`): their reply's row
    // is their words.
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, last: { dir: "in", text: "are you there?" } });
    const { container, root } = await mount(overviewOf([c]));
    expect(elements(one(container, "messages-conversation")).find((e) => classes(e).includes("convo__preview"))!.textContent).toBe("are you there?");
    act(() => root.unmount());
  });
});

describe("a writer's share of first messages used up (S4, W17)", () => {
  const used = { messages: 0, bytes: 0 };
  const sent: MessagingEntry = { id: 0, dir: "out", at: now, text: "hello", sent: "posted", expires: now + 3600_000 };

  it("says to wait for a reply, offers Start again at once, and counts no bytes", async () => {
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, firstContactLeft: used });
    const { container, root } = await openThread(c, [sent], { maxTextBytes: 0 });
    const state = one(container, "thread-restart");
    expect(state.textContent).toContain("Wait for a reply: until one comes, their wallet takes no more messages from you here.");
    const box = one(container, "composer");
    type(box, "more");
    // No "N bytes too long" for a share with nothing left, and no send: the line says why.
    expect(container.textContent).not.toMatch(/too long/);
    press(box, new Key("Enter"));
    expect(asked("messaging-send")).toHaveLength(0);
    // Start again: what was typed is the new conversation's first message.
    click(button(state, "Start again"));
    const again = one(container, "composer");
    expect(again.getAttribute("placeholder")).toBe("First message of the new conversation");
    expect(valueOf(again)).toBe("more");
    press(again, new Key("Enter"));
    expect(asked("messaging-restart").map((w) => w.payload)).toEqual([{ cid: "c1", text: "more" }]);
    act(() => root.unmount());
  });

  it("only says it for a continuation this wallet wrote, which has no Seedelf to start again with", async () => {
    const c = conversation({ cid: "c1", role: "initiator", to: MINE, continues: { cid: "x", verified: true }, firstContactLeft: used });
    const { container, root } = await openThread(c, [sent], { maxTextBytes: 0 });
    expect(one(container, "thread-no-reply").textContent).toContain("Wait for a reply");
    expect(elements(container).some((e) => e.localName === "button" && e.textContent === "Start again")).toBe(false);
    act(() => root.unmount());
  });
});

describe("a conversation started again, then answered in (S3, screens#2)", () => {
  const sent: MessagingEntry = { id: 0, dir: "out", at: now - 60 * 3600_000, text: "hello Alice", sent: "posted", expires: now - 24 * 3600_000 };

  it("is live again: its row says the reply, and its box and Show my Seedelf are back", async () => {
    const old = conversation({ cid: "old", role: "initiator", handle: ALICE, restartedAs: "new", unread: 1, last: { dir: "in", text: "sorry, only saw this now" } });
    const next = conversation({ cid: "new", role: "initiator", handle: ALICE, unanswered: false, last: { dir: "out", text: "hello again?" } });
    const { container, root } = await mount(overviewOf([old, next]));
    const [row] = byTest(container, "messages-conversation");
    expect(row!.textContent).toContain("sorry, only saw this now");
    expect(row!.textContent).not.toContain("Started again");
    click(row!);
    await answer("messaging-thread", threadOf(old, [sent, { id: 1, dir: "in", at: now, text: "sorry, only saw this now" }], { seedelfs: [MINE] }));
    expect(one(container, "thread-answered-here").textContent).toContain("They answered here after you started again.");
    expect(byTest(container, "composer")).toHaveLength(1);
    expect(byTest(container, "thread-reveal")).toHaveLength(1);
    // The new one is still a press away.
    click(button(one(container, "thread-answered-here"), "Open the new one"));
    expect(asked("messaging-thread").map((w) => w.payload)).toEqual([{ cid: "new" }]);
    act(() => root.unmount());
  });

  it("but with no reply yet, says it was started again and has no box", async () => {
    const old = conversation({ cid: "old", role: "initiator", handle: ALICE, restartedAs: "new", unanswered: true });
    const { container, root } = await openThread(old, [sent]);
    expect(one(container, "thread-restarted").textContent).toContain("Started again as a new conversation.");
    expect(byTest(container, "composer")).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("a tag that reads as a contact's name (S2, screens#3)", () => {
  it("is said as a tag, with its last sixteen and a line saying another Seedelf has the name; the contact says it's one", async () => {
    const stranger = conversation({ cid: "s", role: "responder", to: MINE, revealed: { name: LOOKALIKE, at: now } });
    const real = conversation({ cid: "a", role: "initiator", handle: ALICE });
    const { container, root } = await mount(overviewOf([stranger, real]), { contacts: [CONTACT] });
    // The list: the tag's last sixteen beside it, its own element, never cut (screens#4); the contact's has none.
    const [sRow, aRow] = byTest(container, "messages-conversation");
    expect(elements(sRow!).find((e) => classes(e).includes("convo__tail"))?.textContent).toBe("…aaaabbbbccccdddd\u00a0#0");
    expect(elements(sRow!).find((e) => classes(e).includes("convo__name"))?.textContent).toBe("Alice B");
    // On a line of their own under the tag, so the tag has the row's width.
    const top = elements(sRow!).find((e) => classes(e).includes("convo__top"))!;
    expect(elements(top).some((e) => classes(e).includes("convo__tail"))).toBe(false);
    expect(elements(aRow!).some((e) => classes(e).includes("convo__tail"))).toBe(false);
    // The stranger's header: no "your contact", and the shared name said.
    click(sRow!);
    await answer("messaging-thread", threadOf(stranger, [verified]));
    // Its last sixteen are said once, beside the tag, with "Verified on the chain" beside them: no line under them names
    // the Seedelf again (the owner, 2026-12-03).
    expect(byTest(container, "thread-detail").map((e) => e.textContent)).toEqual([
      "Wrote to your Seedelf web-wallet (5eed0e1f…1111222233334444\u00a0#0)",
    ]);
    expect(one(container, "thread-verified").textContent).toBe("Verified on the chain");
    expect(one(container, "thread-shared-name").textContent).toBe("Another Seedelf has this name too, in your contacts or another conversation.");
    // The header's name is the tag, its last sixteen on a line under it, as the list's row has them, and the verified
    // mark on that line.
    expect(one(container, "thread-name").textContent).toBe("Alice B");
    expect(one(container, "thread-tail").textContent).toBe("…aaaabbbbccccdddd\u00a0#0");
    const idRow = one(container, "thread-tail").parentNode as FakeElement;
    expect(classes(idRow)).toContain("thread__idrow");
    expect(elements(idRow)).toContain(one(container, "thread-verified"));
    // The short name in a line is set in the type the tail is: one name never in two (the owner, 2026-12-03).
    const wrote = one(container, "thread-detail");
    expect(elements(wrote).find((e) => classes(e).includes("mono-id"))?.textContent).toBe("5eed0e1f…1111222233334444\u00a0#0");
    // The mark is the stranger's Seedelf's own picture, never a letter.
    expect(byTest(container, "seedelf-mark").length).toBeGreaterThan(0);
    // Narrow, the mark, the name and the lines sit under the row of buttons, across the pane (screens#14).
    const details = elements(container).find((e) => classes(e).includes("thread__details"))!;
    expect(details.textContent).toContain("Verified on the chain");
    expect(elements(details).some((e) => e.getAttribute("data-testid") === "thread-tail")).toBe(true);
    expect(elements(details).some((e) => e.getAttribute("data-testid") === "seedelf-mark")).toBe(true);
    click(labelled(container, "Back")[0]!);
    // The contact's: says it's one, and nothing shared.
    click(byTest(container, "messages-conversation")[1]!);
    await answer("messaging-thread", threadOf(real, []));
    expect(byTest(container, "thread-detail").map((e) => e.textContent)).toEqual(["Your contact · 5eed0e1f…0123456789abcdef\u00a0#0"]);
    expect(byTest(container, "thread-shared-name")).toHaveLength(0);
    expect(byTest(container, "thread-tail")).toHaveLength(0);
    expect(byTest(container, "thread-verified")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("a Seedelf with no tag goes by its last sixteen and its index alone, in the list and the header", async () => {
    const untagged = conversation({ cid: "u", role: "initiator", handle: nameOf("", "eeeeffff00001111") });
    const { container, root } = await mount(overviewOf([untagged]));
    const top = elements(one(container, "messages-conversation")).find((e) => classes(e).includes("convo__top"))!;
    expect(elements(top).find((e) => classes(e).includes("convo__tail"))?.textContent).toBe("…eeeeffff00001111 #0");
    expect(elements(top).some((e) => classes(e).includes("convo__name"))).toBe(false);
    expect(one(container, "messages-conversation").textContent).not.toContain("Seedelf");
    // The header names it the same way.
    click(one(container, "messages-conversation"));
    await answer("messaging-thread", threadOf(untagged, []));
    expect(one(container, "thread-tail").textContent).toBe("…eeeeffff00001111\u00a0#0");
    expect(byTest(container, "thread-name")).toHaveLength(0);
    // It's the heading itself, and no line under it says it again.
    expect((one(container, "thread-tail").parentNode as FakeElement).localName).toBe("h2");
    expect(byTest(container, "thread-detail")).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("the list's states (S4)", () => {
  it("says each the overview carries, and the line that the phrase doesn't bring conversations back", async () => {
    const { container, root } = await mount(
      overviewOf([], { paused: true, full: true, dropped: 3, clockOff: 2.5, alsoOn: ["mainnet"] }),
    );
    expect(one(container, "messages-paused").textContent).toBe("Messages are paused. An update of Seedelf Wallet is on its way.");
    expect(one(container, "messages-full").textContent).toBe("Messages are full. Delete a conversation to get new ones.");
    expect(one(container, "messages-dropped-text").textContent).toBe("3 messages couldn't be kept. Deleting a conversation makes room.");
    expect(one(container, "messages-clock-text").textContent).toBe(
      "This device's clock is about 2.5 h ahead of the server's: people may not get your first messages. Check its date and time.",
    );
    expect(one(container, "messages-also-on").textContent).toContain("Messages are also on for Mainnet.");
    expect(one(container, "messages-notes").textContent).toBe(
      "Messages arrive while Seedelf Wallet is unlocked. The server keeps them 36 hours. Conversations aren't restored with the recovery phrase.",
    );
    // The other network's: turned off from here, by that network's switch alone.
    click(button(one(container, "messages-also-on"), "Turn off"));
    expect(asked("messaging-switch").map((w) => w.payload)).toEqual([{ on: false, network: "mainnet" }]);
    act(() => root.unmount());
  });

  it("says a clock behind the other way", async () => {
    const { container, root } = await mount(overviewOf([], { clockOff: -0.6 }));
    expect(one(container, "messages-clock-text").textContent).toBe(
      "This device's clock is about 0.6 h behind the server's: you may not get first messages written to you. Check its date and time.",
    );
    act(() => root.unmount());
  });

  // The 1.10.0 gate's f5: what the backlog dropped unopened may be anyone's, and deleting a conversation doesn't bring
  // it back, so it's said apart from what had no room, in words of its own.
  it("says messages dropped before they could be read in a line of their own, never that deleting makes room (f5)", async () => {
    const both = await mount(overviewOf([], { dropped: 2, droppedUnread: 5 }));
    expect(one(both.container, "messages-dropped-text").textContent).toBe("2 messages couldn't be kept. Deleting a conversation makes room.");
    expect(one(both.container, "messages-dropped-unread-text").textContent).toBe("5 messages were dropped before they could be read.");
    expect(inWarnings(both.container, "messages-dropped-unread")).toBe(true);
    act(() => both.root.unmount());
    const alone = await mount(overviewOf([], { droppedUnread: 1 }));
    expect(one(alone.container, "messages-dropped-unread-text").textContent).toBe("1 message was dropped before it could be read.");
    expect(byTest(alone.container, "messages-dropped")).toHaveLength(0);
    expect(alone.container.textContent).not.toContain("makes room");
    act(() => alone.root.unmount());
    const none = await mount(overviewOf([], { dropped: 1 }));
    expect(byTest(none.container, "messages-dropped-unread")).toHaveLength(0);
    act(() => none.root.unmount());
  });

  it("keeps the no-room words out of the dropped-unread line in every language (f5)", () => {
    for (const code of ["en", "es", "ja"]) {
      const words: Record<string, string> = JSON.parse(readFileSync(new URL(`../src/i18n/translations/${code}.json`, import.meta.url), "utf8"));
      const forms = (base: string) => Object.keys(words).filter((k) => k.startsWith(`${base}_`));
      // The no-room line's second sentence: deleting a conversation makes room.
      const makesRoom = words[forms("messages.warn.dropped")[0]!]!.split(/(?<=[.。])\s*/).filter(Boolean).at(-1)!;
      expect(makesRoom.length, code).toBeGreaterThan(4);
      expect(forms("messages.warn.droppedUnread").length, code).toBeGreaterThan(0);
      for (const k of forms("messages.warn.droppedUnread")) expect(words[k], `${code} ${k}`).not.toContain(makesRoom);
    }
  });

  // W16: the relay said this connection read its share of the pool for the day. The day's hold is said in one line,
  // with the time it ends in the language's own words, and never as a server that can't be reached.
  it("says until when the day's reading is held, in one line, while it holds and Messages are on (W16)", async () => {
    const { dateLocale } = await import("../src/i18n");
    const until = Date.now() + 3 * 3600_000;
    const when = new Date(until).toLocaleString(dateLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const held = await mount(overviewOf([], { dayReadUntil: until }));
    expect(one(held.container, "messages-day-read").textContent).toBe(
      `This connection has read its share for the day: new messages wait until ${when}. You can still send.`,
    );
    expect(inWarnings(held.container, "messages-day-read")).toBe(true);
    expect(byTest(held.container, "messages-offline")).toHaveLength(0);
    act(() => held.root.unmount());
    // Past its time, or with Messages off: nothing said.
    for (const more of [{ dayReadUntil: Date.now() - 1000 }, { on: false, dayReadUntil: until }]) {
      const quiet = await mount(overviewOf([], more));
      expect(byTest(quiet.container, "messages-day-read"), JSON.stringify(more)).toHaveLength(0);
      act(() => quiet.root.unmount());
    }
  });

  it("offers Try again where a step stopped, which asks the worker to step over it", async () => {
    const { container, root, reload } = await mount(overviewOf([], { stopped: true }));
    expect(one(container, "messages-stopped").textContent).toContain("Messages stopped on an error and read nothing more until you try again.");
    click(one(container, "messages-retry"));
    expect(asked("messaging-retry")).toHaveLength(1);
    await answer("messaging-retry", null);
    expect(reload).toHaveBeenCalled();
    act(() => root.unmount());
  });

  it("lists the Seedelfs under the key with a switch each, on or off as chosen, and says nothing of who made them", async () => {
    const { container, root, setOverview } = await mount(
      overviewOf([], {
        seedelfs: [
          { name: MINE, register: REGISTER, on: true },
          { name: LOOKALIKE, register: REGISTER, on: false },
        ],
      }),
    );
    // On their own page, from the list's head.
    click(one(container, "messages-seedelfs-open"));
    const switches = byTest(container, "messages-seedelf-switch");
    expect(switches.map((s) => s.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    // What each switch does is its name for a screen reader, with its Seedelf's, never a line under every Seedelf.
    const what = elements(one(container, "messages-seedelfs")).filter((e) => e.textContent === "Take messages at this Seedelf");
    expect(what).toHaveLength(2);
    expect(what.map((e) => e.getAttribute("class"))).toEqual(["sr-only", "sr-only"]);
    expect(switches.map((s) => s.getAttribute("aria-labelledby")!.split(" ")[0])).toEqual(what.map((e) => e.getAttribute("id")));
    // No line says to turn on only one made here (the owner, 2026-12-04): after a restore none is, and a payment to the
    // sum of two registers ties them as such a Seedelf's certificate would (privacy.md).
    expect(one(container, "messages-seedelfs-page").textContent).not.toContain("you made");
    click(switches[1]!);
    expect(asked("messaging-answer-at").map((w) => w.payload)).toEqual([{ name: LOOKALIKE, register: REGISTER, on: true }]);
    const next = overviewOf([]);
    await answer("messaging-answer-at", next);
    expect(setOverview).toHaveBeenCalledWith(next);
    act(() => root.unmount());
  });

  it("says under a Seedelf's switch when its entry on the list names another key (chunk 55, protocol.md §21.8), and only there", async () => {
    const { container, root } = await mount(
      overviewOf([], {
        seedelfs: [
          { name: MINE, register: REGISTER, on: true, elsewhere: true },
          { name: LOOKALIKE, register: REGISTER, on: false },
        ],
      }),
    );
    click(one(container, "messages-seedelfs-open"));
    const notes = byTest(container, "messages-seedelf-elsewhere");
    expect(notes.map((n) => n.textContent)).toEqual(["A key not in this wallet takes its messages: someone else may hold this Seedelf's key."]);
    // Under the first switch's Seedelf, not the second's.
    const rows = byTest(container, "messages-seedelf");
    expect(byTest(rows[0]!, "messages-seedelf-elsewhere")).toHaveLength(1);
    expect(byTest(rows[1]!, "messages-seedelf-elsewhere")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("says a Seedelf's switch lists it publicly, and under one the relay won't list for now that the wallet tries again (chunk 55's review; the merged review's G3)", async () => {
    const { container, root } = await mount(
      overviewOf([], {
        seedelfs: [
          { name: MINE, register: REGISTER, on: true, tooOften: true },
          { name: LOOKALIKE, register: REGISTER, on: false },
        ],
      }),
    );
    click(one(container, "messages-seedelfs-open"));
    expect(one(container, "messages-seedelfs-listed").textContent).toBe("Turning a Seedelf on lists it publicly as taking messages.");
    const rows = byTest(container, "messages-seedelf");
    expect(byTest(rows[0]!, "messages-seedelf-too-often").map((n) => n.textContent)).toEqual([
      "Taken off the list too many times: the wallet tries again in about a week.",
    ]);
    expect(byTest(rows[1]!, "messages-seedelf-too-often")).toHaveLength(0);
    // No line of Messages' own about the list (the owner, 2026-12-04): it's said at the switches, before a press.
    expect(byTest(container, "messages-lists")).toHaveLength(0);
    act(() => root.unmount());
  });

  // Messages have no switch of their own since the owner's 2026-12-04 call: a Seedelf's turns them on, so what that tells
  // everyone is said at the Seedelfs' switches, Messages off too, before the first press.
  it("says, while Messages are off, at the Seedelfs' switches, that turning one on lists it publicly (the owner's call 2; the 55h gate's W8)", async () => {
    const off = await mount(overviewOf([], { on: false, seedelfs: [{ name: MINE, register: REGISTER, on: false }] }));
    expect(byTest(off.container, "messages-lists")).toHaveLength(0);
    click(one(off.container, "messages-seedelfs-open"));
    expect(one(off.container, "messages-seedelfs-listed").textContent).toBe("Turning a Seedelf on lists it publicly as taking messages.");
    act(() => off.root.unmount());
  });

  it("says while withdrawals of the wallet's own still wait, the switch on or off, and nothing once they've gone (the 55h gate's W2)", async () => {
    for (const on of [false, true]) {
      const two = await mount(overviewOf([], { on, withdrawalsWaiting: 2 }));
      expect(one(two.container, "messages-withdrawing").textContent).toBe("Still taking 2 of your Seedelfs off the list.");
      two.rerender(overviewOf([], { on, withdrawalsWaiting: 1 }));
      expect(one(two.container, "messages-withdrawing").textContent).toBe("Still taking a Seedelf of yours off the list.");
      // None queued, the mark standing (the merged review's G4): no count, since none may be listed.
      two.rerender(overviewOf([], { on, withdrawalsChecking: true }));
      expect(one(two.container, "messages-withdrawing").textContent).toBe("Still making sure your Seedelfs are off the list.");
      two.rerender(overviewOf([], { on }));
      expect(byTest(two.container, "messages-withdrawing")).toHaveLength(0);
      act(() => two.root.unmount());
    }
  });

  it("says under a Seedelf off here whose own certificate is listed all the same that it's listed (the 55h gate's W3)", async () => {
    const { container, root } = await mount(
      overviewOf([], {
        seedelfs: [
          { name: MINE, register: REGISTER, on: false, listed: true },
          { name: LOOKALIKE, register: REGISTER, on: false },
        ],
      }),
    );
    click(one(container, "messages-seedelfs-open"));
    const rows = byTest(container, "messages-seedelf");
    expect(byTest(rows[0]!, "messages-seedelf-listed").map((n) => n.textContent)).toEqual(["Listed: turn it on to read what's written to it."]);
    expect(byTest(rows[1]!, "messages-seedelf-listed")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("offers the Seedelfs' switches while Messages are off too", async () => {
    const off = await mount(overviewOf([], { on: false, seedelfs: [{ name: MINE, register: REGISTER, on: false }] }));
    expect(byTest(off.container, "messages-seedelfs")).toHaveLength(0);
    click(one(off.container, "messages-seedelfs-open"));
    expect(byTest(off.container, "messages-seedelf-switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["false"]);
    act(() => off.root.unmount());
    const on = await mount(overviewOf([], { seedelfs: [{ name: MINE, register: REGISTER, on: true }] }));
    click(one(on.container, "messages-seedelfs-open"));
    expect(one(on.container, "messages-seedelfs").textContent).toContain("Take messages at this Seedelf");
    act(() => on.root.unmount());
  });
});

// The owner's call of 2026-12-03: the Seedelfs' switches, folded at the foot of the list since 2026-11-24, opened in the
// conversations' scroll, too much in one place for a wallet with many of both. They're a page of their own, opened from
// the list's head as New message is; the list says, while none takes messages, that no one can write first.
describe("the Seedelfs' page (the owner, 2026-12-03)", () => {
  const seedelf = (tag: string, on: boolean) => ({
    name: nameOf(tag, "1111222233334444"),
    register: { generator: "a".repeat(96), publicValue: Buffer.from(tag).toString("hex").padEnd(96, "b") },
    on,
  });
  const request = { cid: "r1", startedAt: now, to: MINE, messages: 1, lastAt: now, unread: 1 };
  const talk = conversation({ cid: "c1", role: "initiator", handle: ALICE, unread: 2 });
  const opener = (root: FakeNode) => one(root, "messages-seedelfs-open");
  /** Where each of `ids` first is in the document, in the order given. */
  const placesOf = (root: FakeNode, ids: string[]) => {
    const all = elements(root).map((e) => e.getAttribute("data-testid"));
    return ids.map((id) => all.indexOf(id));
  };
  const ascending = (places: number[]) => places.every((p, i) => p >= 0 && (i === 0 || p > places[i - 1]!));

  it("leaves the list its lines, the requests and the conversations, with no switch of a Seedelf's, and its button in the head before the pen", async () => {
    const { container, root } = await mount(
      overviewOf([talk], { requests: [request], full: true, alsoOn: ["mainnet"], seedelfs: [seedelf("one", true), seedelf("two", false)] }),
    );
    const order = [
      "messages-seedelfs-open",
      "messages-new",
      "messages-full",
      "messages-also-on",
      "messages-requests",
      "messages-conversations",
      "messages-notes",
    ];
    expect(placesOf(container, order), order.join(" < ")).toSatisfy(ascending);
    expect(byTest(container, "messages-seedelfs")).toHaveLength(0);
    expect(byTest(container, "messages-seedelf-switch")).toHaveLength(0);
    expect(opener(container).localName).toBe("button");
    expect(opener(container).getAttribute("type")).toBe("button");
    expect(opener(container).getAttribute("aria-label")).toBe("Your Seedelfs");
    expect(opener(container).getAttribute("aria-pressed")).toBe("false");
    // Opening it asks the worker nothing: only a switch does.
    click(opener(container));
    expect(asked("messaging-answer-at")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("opens in the list's place with Back where the list isn't beside it, and in the pane beside the list where it is", async () => {
    const narrow = await mount(overviewOf([talk], { seedelfs: [seedelf("one", true), seedelf("two", false)] }));
    click(opener(narrow.container));
    expect(byTest(narrow.container, "messages-conversations")).toHaveLength(0);
    expect(one(narrow.container, "messages-seedelfs-page").textContent).toContain("Your Seedelfs");
    expect(byTest(narrow.container, "messages-seedelf-switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    click(labelled(narrow.container, "Back")[0]!);
    expect(byTest(narrow.container, "messages-seedelfs-page")).toHaveLength(0);
    expect(byTest(narrow.container, "messages-conversations")).toHaveLength(1);
    act(() => narrow.root.unmount());
    media.wide = true;
    try {
      const wide = await mount(overviewOf([talk], { seedelfs: [seedelf("one", true), seedelf("two", false)] }));
      click(opener(wide.container));
      expect(byTest(wide.container, "messages-conversations")).toHaveLength(1);
      expect(byTest(wide.container, "messages-seedelfs-page")).toHaveLength(1);
      expect(opener(wide.container).getAttribute("aria-pressed")).toBe("true");
      // No Back of its own beside the list: the list's Back is the only one.
      expect(labelled(wide.container, "Back")).toHaveLength(1);
      act(() => wide.root.unmount());
    } finally {
      media.wide = false;
    }
  });

  it("stays open, beside the list, when Messages go off with its last switch, and closes when the wallet's last Seedelf goes", async () => {
    media.wide = true;
    try {
      const { container, root, rerender } = await mount(overviewOf([talk], { seedelfs: [seedelf("one", true)] }));
      click(opener(container));
      expect(byTest(container, "messages-seedelfs-page")).toHaveLength(1);
      // Its last Seedelf turned off there turns Messages off (the owner, 2026-12-04): the page stays, the switch off.
      rerender(overviewOf([talk], { on: false, seedelfs: [seedelf("one", false)] }));
      expect(byTest(container, "messages-seedelfs-page")).toHaveLength(1);
      expect(byTest(container, "messages-seedelf-switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["false"]);
      expect(byTest(container, "messages-seedelfs-open")).toHaveLength(1);
      rerender(overviewOf([talk], { seedelfs: [] }));
      expect(byTest(container, "messages-seedelfs-page")).toHaveLength(0);
      expect(byTest(container, "messages-pick")).toHaveLength(1);
      act(() => root.unmount());
    } finally {
      media.wide = false;
    }
  });

  // The owner, 2026-12-04: no count under the page's title, and its three notes over the switches were a lot of the
  // page. They're behind one line now, closed until it's pressed.
  it("has no count on its page, and what turning one on does behind one closed line over the switches, a switch turned leaving both", async () => {
    const three = [seedelf("one", true), seedelf("two", false), seedelf("three", false)];
    const { container, root, rerender } = await mount(overviewOf([talk], { seedelfs: three }));
    click(opener(container));
    expect(byTest(container, "messages-seedelfs-count")).toHaveLength(0);
    expect(one(container, "messages-seedelfs-page").textContent).not.toContain("taking messages:");
    const about = one(container, "messages-seedelfs-about");
    expect(about.localName).toBe("details");
    expect(about.hasAttribute("open")).toBe(false);
    expect(elements(about).filter((e) => e.localName === "summary").map((e) => e.textContent)).toEqual(["What turning one on does"]);
    // Inside it, and nowhere else: the list is public.
    expect(byTest(about, "messages-seedelfs-listed")).toHaveLength(1);
    expect(one(container, "messages-seedelfs").textContent!.split("Turning a Seedelf on lists it publicly")).toHaveLength(2);
    expect(placesOf(container, ["messages-seedelfs-about", "messages-seedelf-switch"])).toSatisfy(ascending);
    // None on: that Messages are off, inside it too.
    rerender(overviewOf([talk], { seedelfs: three.map((s) => ({ ...s, on: false })) }));
    expect(byTest(one(container, "messages-seedelfs-about"), "messages-seedelfs-none")).toHaveLength(1);
    expect(byTest(container, "messages-seedelfs-none")).toHaveLength(1);
    // Still open: a switch turned never closes it.
    expect(byTest(container, "messages-seedelf-switch")).toHaveLength(3);
    act(() => root.unmount());
  });

  // The fold opened by itself for a wallet none of whose Seedelfs takes messages (one restored from its phrase): nobody's
  // first message would come and nothing would say why. The list says it now, with the way to the page.
  it("says over the list, with none on, to turn one on to use Messages, with the way to the page, and only then", async () => {
    // Messages off with none on (the owner, 2026-12-04), or on for a moment before a run turns them off: said the same.
    for (const on of [false, true]) {
      const none = await mount(overviewOf([talk], { on, seedelfs: [seedelf("one", false), seedelf("two", false)] }));
      expect(one(none.container, "messages-seedelfs-off").textContent).toBe("Turn on one of your Seedelfs to use Messages.Your Seedelfs");
      expect(placesOf(none.container, ["messages-seedelfs-off", "messages-conversations"])).toSatisfy(ascending);
      click(button(one(none.container, "messages-seedelfs-off"), "Your Seedelfs"));
      expect(byTest(none.container, "messages-seedelf-switch").map((s) => s.getAttribute("aria-checked"))).toEqual(["false", "false"]);
      act(() => none.root.unmount());
    }
    // One on: not said.
    const some = await mount(overviewOf([talk], { seedelfs: [seedelf("one", true), seedelf("two", false)] }));
    expect(byTest(some.container, "messages-seedelfs-off")).toHaveLength(0);
    act(() => some.root.unmount());
    // No Seedelf at all: that one is needed, with no page to open.
    const empty = await mount(overviewOf([talk], { on: false, seedelfs: [] }));
    expect(one(empty.container, "messages-seedelfs-off").textContent).toBe("You need a Seedelf of your own to use Messages.");
    expect(byTest(empty.container, "messages-seedelfs-go")).toHaveLength(0);
    act(() => empty.root.unmount());
  });

  // The 1.10.0 gate's blind reading: at 0 of N the reader worked out only from the count that nobody could write
  // first; and the line about which Seedelf to turn on sat under fifteen switches.
  it("says on its page, with none taking messages, that no one can write first: over the switches, in three languages, and only then", async () => {
    const { i18n } = await import("../src/i18n/core");
    const none = [seedelf("one", false), seedelf("two", false)];
    try {
      for (const code of ["en", "es", "ja"]) {
        const words: Record<string, string> = JSON.parse(readFileSync(new URL(`../src/i18n/translations/${code}.json`, import.meta.url), "utf8"));
        await i18n.changeLanguage(code);
        const { container, root } = await mount(overviewOf([], { seedelfs: none }));
        expect(one(container, "messages-seedelfs-off").textContent, code).toContain(words["messages.noneOff"]);
        click(opener(container));
        expect(one(container, "messages-seedelfs-none").textContent, code).toBe(words["messages.seedelfsNone"]);
        expect(words["messages.seedelfsNone"], code).toMatch(/Seedelf/);
        expect(placesOf(container, ["messages-seedelfs-about", "messages-seedelfs-none", "messages-seedelf-switch"]), code).toSatisfy(ascending);
        act(() => root.unmount());
      }
    } finally {
      await i18n.changeLanguage("en");
    }
    // And that Messages are off until one is turned on there (the 55h gate's W8: none is by itself; the owner,
    // 2026-12-04: a Seedelf's switch is Messages' own).
    expect(JSON.parse(readFileSync(new URL("../src/i18n/translations/en.json", import.meta.url), "utf8"))["messages.seedelfsNone"]).toBe(
      "Messages are off until you turn a Seedelf on.",
    );
    // With one on, it isn't said; turned on with the page open, it goes, and so does the list's line.
    const some = await mount(overviewOf([], { seedelfs: [seedelf("one", true), seedelf("two", false)] }));
    click(opener(some.container));
    expect(byTest(some.container, "messages-seedelf-switch")).toHaveLength(2);
    expect(byTest(some.container, "messages-seedelfs-none")).toHaveLength(0);
    act(() => some.root.unmount());
    media.wide = true;
    try {
      const turned = await mount(overviewOf([], { seedelfs: none }));
      click(opener(turned.container));
      expect(byTest(turned.container, "messages-seedelfs-none")).toHaveLength(1);
      turned.rerender(overviewOf([], { seedelfs: [{ ...none[0]!, on: true }, none[1]!] }));
      expect(byTest(turned.container, "messages-seedelfs-page")).toHaveLength(1);
      expect(byTest(turned.container, "messages-seedelfs-none")).toHaveLength(0);
      expect(byTest(turned.container, "messages-seedelfs-off")).toHaveLength(0);
      act(() => turned.root.unmount());
    } finally {
      media.wide = false;
    }
  });

  it("says what turning one on does over the switches, never under fifteen of them", async () => {
    const many = Array.from({ length: 15 }, (_, i) => seedelf(`s${i}`, i === 0));
    const { container, root } = await mount(overviewOf([], { seedelfs: many }));
    click(opener(container));
    const inside = elements(one(container, "messages-seedelfs"));
    const about = inside.findIndex((e) => e.getAttribute("data-testid") === "messages-seedelfs-about");
    const first = inside.findIndex((e) => e.getAttribute("data-testid") === "messages-seedelf");
    expect(about).toBeGreaterThanOrEqual(0);
    expect(first).toBeGreaterThan(about);
    // Said once.
    expect(byTest(container, "messages-seedelfs-about")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("isn't offered for a wallet with no Seedelfs, nor before the overview is read", async () => {
    const empty = await mount(overviewOf([talk], { seedelfs: [] }));
    expect(byTest(empty.container, "messages-seedelfs-open")).toHaveLength(0);
    expect(byTest(empty.container, "messages-notes")).toHaveLength(1);
    act(() => empty.root.unmount());
    const unread = await mount(undefined);
    expect(byTest(unread.container, "messages-seedelfs-open")).toHaveLength(0);
    act(() => unread.root.unmount());
  });

  it("has its words in every language, and no count", () => {
    for (const code of ["en", "es", "ja"]) {
      const words: Record<string, string> = JSON.parse(readFileSync(new URL(`../src/i18n/translations/${code}.json`, import.meta.url), "utf8"));
      expect(words["messages.seedelfs"], code).toMatch(/Seedelf/);
      expect(words["messages.noneOff"], code).toMatch(/Seedelf/);
      expect(words["messages.seedelfsAbout"], code).toBeTruthy();
      expect(Object.keys(words).filter((k) => k.startsWith("messages.seedelfsTaking")), code).toEqual([]);
    }
  });
});

// The 1.10.0 gate's blind reading: the one place the user chooses WHICH Seedelf to show cut each to one line,
// "web-wallet (5eed0e1f…abab…", its last sixteen and its index gone.
describe("Show my Seedelf's pick", () => {
  it("says each Seedelf whole, on as many lines as it takes", async () => {
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE });
    const said: MessagingEntry[] = [
      { id: 0, dir: "out", at: now - 2000, text: "hello", sent: "posted" },
      { id: 1, dir: "in", at: now - 1000, text: "hi" },
    ];
    const { container, root } = await openThread(c, said, { seedelfs: [MINE, LOOKALIKE] });
    click(one(container, "thread-reveal"));
    const labels = elements(one(container, "messages-reveal-pick")).filter((e) => classes(e).includes("token-row__label"));
    expect(labels.map((l) => l.textContent)).toEqual(["web-wallet (5eed0e1f…1111222233334444\u00a0#0)", "Alice B (5eed0e1f…aaaabbbbccccdddd\u00a0#0)"]);
    for (const l of labels) expect(classes(l)).toContain("token-row__label--wrap");
    // The rule that lets it: wrapped, and broken anywhere before it's cut.
    const css = readFileSync(new URL("../src/ui/styles.css", import.meta.url), "utf8");
    const rule = css.match(/\n\.token-row__label--wrap \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/white-space:\s*normal/);
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/);
    // And it comes after the one-line rule it undoes.
    expect(css.indexOf("\n.token-row__label--wrap {")).toBeGreaterThan(css.indexOf("\n.token-row__label {"));
    act(() => root.unmount());
  });
});

describe("what can't be read (S4, screens#7, cross-feature#8)", () => {
  it("says an overview the worker refused in its words, with Try again, and starting Messages again behind a question", async () => {
    const words = "Seedelf Wallet couldn't open its record of your messages on this device, so it won't write over it.";
    const { container, root, reload, setOverview } = await mount(undefined, { error: words });
    expect(one(container, "messages-read-error").textContent).toContain(words);
    click(button(one(container, "messages-read-error"), "Try again"));
    expect(reload).toHaveBeenCalled();
    click(one(container, "messages-clear"));
    expect(container.textContent).toContain("Start Messages again on Preprod?");
    expect(container.textContent).toContain("Every conversation and request on Preprod is deleted from this browser, and doesn't come back.");
    // And what it takes down with them (the 55h gate's W7).
    expect(container.textContent).toContain("Every Seedelf of yours is turned off and taken off the list, ones another browser turned on too.");
    expect(asked("messaging-clear")).toHaveLength(0);
    click(one(container, "messages-clear-confirm"));
    const fresh = overviewOf([]);
    await answer("messaging-clear", fresh);
    expect(setOverview).toHaveBeenCalledWith(fresh);
    act(() => root.unmount());
  });

  it("Start Messages again's question says it takes the Seedelfs off the list only where Messages may be on (the last look's F2)", async () => {
    const words = "Seedelf Wallet couldn't open its record of your messages on this device, so it won't write over it.";
    const taken = "Every Seedelf of yours is turned off and taken off the list, ones another browser turned on too.";
    // The overview can't be read, so the settings say whether Messages are on: on, the worker turns them off, which
    // withdraws every listing; known off, this browser lists nothing and withdraws nothing, and the question doesn't say
    // it does.
    for (const on of [true, false]) {
      const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
      const root = createRoot(container);
      act(() =>
        root.render(
          createElement(
            PreferencesContext.Provider,
            { value: { prefs: { ...DEFAULT_PREFERENCES, messaging: { preprod: on, mainnet: false } }, loaded: true, set: async () => undefined } },
            createElement(
              NetworkContext.Provider,
              { value: "preprod" },
              createElement(Messages, { overview: undefined, error: words, reload: () => {}, setOverview: () => {}, onBack: () => {} }),
            ),
          ),
        ),
      );
      await answer("contacts", []);
      click(one(container, "messages-clear"));
      expect(container.textContent).toContain("Every conversation and request on Preprod is deleted from this browser, and doesn't come back.");
      expect(container.textContent.includes(taken)).toBe(on);
      act(() => root.unmount());
    }
  });

  it("says a conversation whose record won't open, in its row and its pane, and deletes it from there", async () => {
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, unread: 2, unreadable: true });
    const { container, root } = await mount(overviewOf([c]));
    const [row] = byTest(container, "messages-conversation");
    expect(row!.textContent).toContain("Can't be opened");
    click(row!);
    await answer("messaging-thread", undefined, new Error("Seedelf Wallet couldn't open its record of a conversation on this device, so it won't write over it."));
    expect(one(container, "thread-unread").textContent).toContain("couldn't open its record of a conversation");
    click(one(container, "thread-delete-unread"));
    click(one(container, "messages-delete-confirm"));
    expect(asked("messaging-delete").map((w) => w.payload)).toEqual([{ cid: "c1" }]);
    act(() => root.unmount());
  });
});

describe("what's typed (screens#6)", () => {
  const c = conversation({ cid: "c1", role: "responder", to: MINE });

  it("keeps what was typed while a send was on its way, and clears only what it sent", async () => {
    const { container, root } = await openThread(c);
    const box = one(container, "composer");
    type(box, "first");
    press(box, new Key("Enter"));
    expect(asked("messaging-send").map((w) => w.payload)).toEqual([{ cid: "c1", text: "first" }]);
    type(box, "first second, typed meanwhile");
    await answer("messaging-send", null);
    expect(valueOf(one(container, "composer"))).toBe("second, typed meanwhile");
    act(() => root.unmount());
  });

  it("keeps what was typed for a new conversation when a reply turns the box back to this one's", async () => {
    const old = conversation({ cid: "c1", role: "initiator", handle: ALICE, unanswered: true });
    const sent: MessagingEntry = { id: 0, dir: "out", at: now - 60 * 3600_000, text: "hello", sent: "posted", expires: now - 20 * 3600_000 };
    const { container, root } = await openThread(old, [sent]);
    click(button(one(container, "thread-restart"), "Start again"));
    type(one(container, "composer"), "are you still there?");
    await changed();
    await answer("messaging-thread", threadOf({ ...old, unanswered: false }, [sent, { id: 1, dir: "in", at: now, text: "hi!" }]));
    const box = one(container, "composer");
    expect(box.getAttribute("placeholder")).toBe("Message");
    expect(valueOf(box)).toBe("are you still there?");
    act(() => root.unmount());
  });

  it("keeps a request's reply that was refused after the user moved on, for when its conversation is opened", async () => {
    const request = { cid: "r1", startedAt: now, to: MINE, messages: 1, lastAt: now, unread: 1 };
    const { container, root, rerender } = await mount(overviewOf([], { requests: [request] }));
    click(elements(one(container, "messages-requests")).find((e) => e.localName === "button")!);
    await answer("messaging-request", [{ id: 0, dir: "in", at: now, text: "hello" }]);
    type(one(container, "composer"), "a long reply");
    press(one(container, "composer"), new Key("Enter"));
    click(labelled(container, "Back")[0]!);
    await answer("messaging-accept", null);
    await answer("messaging-send", undefined, new Error("A message can be at most 3 bytes."));
    // Still the list: nothing opened.
    expect(byTest(container, "thread")).toHaveLength(0);
    // Accepted, it's a conversation now: opened, it holds the reply and why it wasn't sent.
    rerender(overviewOf([conversation({ cid: "r1", role: "responder", to: MINE })]));
    click(one(container, "messages-conversation"));
    await answer("messaging-thread", threadOf(conversation({ cid: "r1", role: "responder", to: MINE }), [{ id: 0, dir: "in", at: now, text: "hello" }]));
    expect(valueOf(one(container, "composer"))).toBe("a long reply");
    expect(one(container, "composer-error").textContent).toBe("A message can be at most 3 bytes.");
    act(() => root.unmount());
  });
});

// The owner, 2026-12-03: a fixed set of the system's own emoji, so a conversation can start with a wave, and nothing is
// shipped for it but the characters.
describe("the message box's emoji (the owner, 2026-12-03)", () => {
  const c = conversation({ cid: "c1", role: "responder", to: MINE });
  const grid = (root: FakeNode) => byTest(root, "emoji-grid");
  const pick = (root: FakeNode, emoji: string) =>
    click(elements(one(root, "emoji-grid")).find((e) => e.localName === "button" && e.textContent === emoji)!);

  it("is a fixed set of 32, each one emoji with no joiner or skin tone, from Unicode 11 or earlier", () => {
    expect(EMOJI).toHaveLength(32);
    expect(new Set(EMOJI).size).toBe(32);
    for (const emoji of EMOJI) {
      const points = [...emoji].map((ch) => ch.codePointAt(0)!);
      // One character, or one with its emoji variation selector.
      expect(points.length === 1 || (points.length === 2 && points[1] === 0xfe0f), emoji).toBe(true);
      expect(points.some((p) => p === 0x200d || (p >= 0x1f3fb && p <= 0x1f3ff)), emoji).toBe(false);
      // A coarse bound: no code point past 🥳's (U+1F973, Unicode 11), the newest of the set.
      expect(points[0]! <= 0x1f973, emoji).toBe(true);
    }
    expect(EMOJI[0]).toBe("👋");
  });

  it("opens at its button, puts a pick in the box and closes, and sends a wave alone as a message", async () => {
    const { container, root } = await openThread(c);
    const button = one(container, "composer-emoji");
    expect(button.getAttribute("aria-label")).toBe("Emoji");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(grid(container)).toHaveLength(0);
    click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-controls")).toBe(one(container, "emoji-grid").getAttribute("id"));
    expect(elements(one(container, "emoji-grid")).filter((e) => e.localName === "button").map((e) => e.textContent)).toEqual([...EMOJI]);
    pick(container, "👋");
    expect(grid(container)).toHaveLength(0);
    expect(valueOf(one(container, "composer"))).toBe("👋");
    expect(one(container, "composer-send").getAttribute("disabled")).toBeNull();
    press(one(container, "composer"), new Key("Enter"));
    expect(asked("messaging-send").map((w) => w.payload)).toEqual([{ cid: "c1", text: "👋" }]);
    act(() => root.unmount());
  });

  it("adds to what's typed, and opening it asks the worker nothing", async () => {
    const { container, root } = await openThread(c);
    type(one(container, "composer"), "see you ");
    click(one(container, "composer-emoji"));
    pick(container, "🎉");
    expect(valueOf(one(container, "composer"))).toBe("see you 🎉");
    expect(asked("messaging-send")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("closes at Escape, at a press elsewhere and at its button, and is shut where Messages isn't open", async () => {
    const { container, root } = await openThread(c);
    const button = one(container, "composer-emoji");
    click(button);
    press(one(container, "composer"), new Key("Escape"));
    expect(grid(container)).toHaveLength(0);
    click(button);
    act(() => {
      one(container, "composer").dispatchEvent(new FakeEvent("mousedown"));
    });
    expect(grid(container)).toHaveLength(0);
    click(button);
    click(button);
    expect(grid(container)).toHaveLength(0);
    act(() => root.unmount());
  });

  it("starts a conversation with a wave from New message", async () => {
    const { container, root } = await mount(overviewOf([]));
    click(one(container, "messages-new"));
    await answer("contacts", []);
    type(elements(container).find((e) => e.getAttribute("id") === "message-to")!, ALICE);
    await answer("seedelf-lookup", { name: ALICE, label: "alice", own: false });
    click(one(container, "composer-emoji"));
    pick(container, "👋");
    press(one(container, "composer"), new Key("Enter"));
    expect(asked("messaging-start").map((w) => (w.payload as { text: string }).text)).toEqual(["👋"]);
    act(() => root.unmount());
  });
});

describe("contacts (screens#9, screens#10)", () => {
  it("names the conversation New message starts by the contact saved there", async () => {
    const { container, root } = await mount(overviewOf([]));
    click(one(container, "messages-new"));
    await answer("contacts", []);
    type(elements(container).find((e) => e.getAttribute("id") === "message-to")!, ALICE);
    await answer("seedelf-lookup", { name: ALICE, label: "alice", own: false });
    click(button(container, "Save to contacts"));
    type(elements(container).find((e) => e.getAttribute("id") === "contact-name")!, "Alice from work");
    click(elements(container).find((e) => e.localName === "button" && e.textContent === "Save" && e.getAttribute("class") === "primary")!);
    await answer("contact-save", [{ ...CONTACT, name: "Alice from work" }]);
    type(one(container, "composer"), "hello");
    press(one(container, "composer"), new Key("Enter"));
    await answer("messaging-start", { cid: "c1" });
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, outbox: 1 });
    await answer("messaging-thread", threadOf(c, [{ id: 0, dir: "out", at: now, text: "hello", sent: "queued" }]));
    expect(one(container, "thread-name").textContent).toBe("Alice from work");
    expect(byTest(container, "thread-save")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("saves a contact's name only once an input method's conversion is taken", async () => {
    const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(createElement(ContactEditor, { value: ALICE, onClose: () => {}, onSaved: () => {} })));
    const name = elements(container).find((e) => e.getAttribute("id") === "contact-name")!;
    type(name, "たなか");
    press(name, new Key("Enter", false, true));
    expect(asked("contact-save")).toHaveLength(0);
    press(name, new Key("Enter"));
    expect(asked("contact-save")).toHaveLength(1);
    act(() => root.unmount());
  });
});

describe("New message's search (the owner, 2026-12-09)", () => {
  const CAROL = nameOf("carol", "fedcba9876543210");
  async function newMessage(listed: { names: string[] }, contacts: Contact[] = []) {
    const mounted = await mount(overviewOf([]));
    click(one(mounted.container, "messages-new"));
    await answer("contacts", contacts);
    await answer("messaging-listed", listed);
    const to = elements(mounted.container).find((e) => e.getAttribute("id") === "message-to")!;
    return { ...mounted, to };
  }

  it("finds a listed Seedelf by its tag as it's typed, and its row puts the whole name in the field to be looked up", async () => {
    const { container, root, to } = await newMessage({ names: [CAROL, ALICE] });
    expect(to.getAttribute("placeholder")).toBe("Tag or name");
    type(to, "ALI");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows.map((r) => r.textContent)).toEqual([`alice5eed0e1f…${ALICE.slice(-16)} #0`]);
    // A search, never a wrong name: the name's rule isn't said.
    expect(one(container, "message-to-note").textContent).toBe("");
    expect(asked("seedelf-lookup")).toHaveLength(0);
    click(rows[0]!);
    expect(valueOf(to)).toBe(ALICE);
    expect(asked("seedelf-lookup").map((w) => w.payload)).toEqual([{ to: ALICE }]);
    await answer("seedelf-lookup", { name: ALICE, label: "alice", own: false });
    expect(byTest(container, "seedelf-search")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("finds by a run of the name's hex, and by a contact's name, which the row then shows with the tag beside it", async () => {
    const { container, root, to } = await newMessage({ names: [CAROL, ALICE] }, [CONTACT]);
    type(to, CAROL.slice(-10));
    expect(byTest(container, "seedelf-search-row").map((r) => r.textContent)).toEqual([`carol5eed0e1f…${CAROL.slice(-16)} #0`]);
    type(to, "alice b");
    expect(byTest(container, "seedelf-search-row").map((r) => r.textContent)).toEqual([`Alice Balice5eed0e1f…${ALICE.slice(-16)} #0`]);
    act(() => root.unmount());
  });

  it("marks a row whose tag reads like another Seedelf's", async () => {
    const { container, root, to } = await newMessage({ names: [LOOKALIKE, ALICE] }, [CONTACT]);
    type(to, "alice");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows).toHaveLength(2);
    expect(byTest(rows[0]!, "seedelf-search-shared")).toHaveLength(0);
    expect(one(rows[1]!, "seedelf-search-shared").textContent).toBe("Another Seedelf goes by this name too, or one like it.");
    act(() => root.unmount());
  });

  it("says when none matches, in the list as last read, and that a whole name is still looked up", async () => {
    const { container, root, to } = await newMessage({ names: [ALICE] });
    type(to, "zed");
    expect(one(container, "seedelf-search-none").textContent).toBe(
      "No one else's Seedelf found in the list as last read. A whole name pasted is still looked up.",
    );
    // A whole name pasted is looked up whatever the list read here holds.
    type(to, nameOf("zed", "0000111122223333"));
    expect(asked("seedelf-lookup")).toHaveLength(1);
    expect(byTest(container, "seedelf-search-none")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("shows six rows at most and counts the rest", async () => {
    const many = Array.from({ length: 8 }, (_, i) => nameOf(`x${i}`, `${i}`.repeat(16)));
    const { container, root, to } = await newMessage({ names: many });
    type(to, "x");
    expect(byTest(container, "seedelf-search-row")).toHaveLength(6);
    expect(one(container, "seedelf-search-more").textContent).toBe("2 more: keep typing to narrow it.");
    act(() => root.unmount());
  });
});

describe("the rest of the list (screens#14)", () => {
  it("says what a request continues first, and an unread count in words", async () => {
    const request = { cid: "r1", startedAt: now, to: MINE, continues: { cid: "gone", verified: false }, messages: 1, lastAt: now, unread: 2 };
    const { container, root } = await mount(overviewOf([], { requests: [request] }));
    const row = elements(one(container, "messages-requests")).find((e) => e.localName === "button")!;
    expect(elements(row).find((e) => classes(e).includes("convo__preview"))?.textContent).toMatch(
      /^Says it continues an earlier conversation \(unverified\) · Wrote to your Seedelf web-wallet/,
    );
    expect(elements(row).find((e) => classes(e).includes("sr-only"))?.textContent).toBe("2 unread");
    act(() => root.unmount());
  });

  it("says Home's row is off with what's unread still counted", () => {
    const html = (overview: MessagingOverview) => renderToStaticMarkup(createElement(MessagesRow, { overview, onOpen: () => {} }));
    const unread = overviewOf([conversation({ cid: "c", role: "initiator", handle: ALICE, unread: 2 })], { on: false });
    expect(html(unread)).toContain("Off · 2 unread");
    expect(html(overviewOf([], { on: false }))).toContain(">Off<");
  });
});

describe("Settings and the wallet's removal (S5, S6)", () => {
  const plain = (html: string) => html.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ");

  it("never says everything goes through Koios while Messages are on (docs-claims#2)", () => {
    expect(plain(renderToStaticMarkup(createElement(ServerStatusLine, { koiosOnly: true, messages: true })))).toContain(
      "Using Koios only for Cardano. Messages use Seedelf Wallet's own server.",
    );
    expect(plain(renderToStaticMarkup(createElement(ServerStatusLine, { koiosOnly: true })))).toContain("Using Koios only.");
    const note = (messaging: { preprod: boolean; mainnet: boolean }) =>
      plain(
        renderToStaticMarkup(
          createElement(
            PreferencesContext.Provider,
            { value: { prefs: { ...DEFAULT_PREFERENCES, koiosOnly: true, messaging }, loaded: true, set: async () => undefined } },
            createElement(KoiosOnly),
          ),
        ),
      );
    expect(note({ preprod: true, mainnet: false })).toContain("Messages still go through Seedelf Wallet's own server.");
    expect(note({ preprod: true, mainnet: false })).not.toContain("Everything goes through Koios");
    expect(note({ preprod: false, mainnet: false })).toContain("Everything goes through Koios");
  });

  it("says Remove wallet and Forgot password delete conversations, which the phrase doesn't bring back (docs-claims#8)", () => {
    expect(plain(renderToStaticMarkup(createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined })))).toContain(
      "Conversations in Messages are deleted too, and your recovery phrase doesn't bring them back.",
    );
    // Its Seedelfs stay on Messages' public list (protocol.md §21.7: Remove wallet doesn't withdraw): said to a wallet
    // with Messages on, with how to take them off first (the 55h gate's W2), and to no other.
    const listed =
      "Your Seedelfs taking messages stay listed after this: turn them off in Messages first, and wait until its page no longer says it's taking them off the list.";
    const removing = (messaging: { preprod: boolean; mainnet: boolean }) =>
      plain(
        renderToStaticMarkup(
          createElement(
            PreferencesContext.Provider,
            { value: { prefs: { ...DEFAULT_PREFERENCES, messaging }, loaded: true, set: async () => undefined } },
            createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined }),
          ),
        ),
      );
    expect(removing({ preprod: true, mainnet: false })).toContain(listed);
    expect(removing({ preprod: false, mainnet: false })).not.toContain("stay listed");
    expect(plain(renderToStaticMarkup(createElement(Reset, { onCancel: () => undefined, onReset: () => undefined })))).toContain(
      "Conversations in Messages are deleted too, and your phrase doesn't bring them back.",
    );
  });

  it("says it too where Messages are off but a withdrawal is still on its way, beside the review's line for it (the 55h gate's W2)", async () => {
    const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined })));
    expect(container.textContent).not.toContain("stay listed");
    await answer("reset-check", [{ network: "preprod", sessions: [], chainSending: false, withdrawalsWaiting: 1 }]);
    expect(container.textContent).toContain("Your Seedelfs taking messages stay listed after this: turn them off in Messages first");
    expect(one(container, "remove-at-stake").textContent).toContain("Preprod: a Seedelf of yours is still being taken off Messages' list.");
    act(() => root.unmount());
  });

  it("says it too where the wallet is still making sure its Seedelfs are off the list, never as a count (the merged review's G4)", async () => {
    const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(createElement(RemoveWallet, { onBack: () => undefined, onRemoved: () => undefined })));
    await answer("reset-check", [{ network: "preprod", sessions: [], chainSending: false, withdrawalsChecking: true }]);
    expect(container.textContent).toContain("Your Seedelfs taking messages stay listed after this: turn them off in Messages first");
    expect(one(container, "remove-at-stake").textContent).toContain(
      "Preprod: still making sure your Seedelfs are off Messages' list. Removing the wallet now may leave some listed.",
    );
    act(() => root.unmount());
  });
});

describe("the connector's window while a request is on its way (cross-feature#12)", () => {
  it("says it's loading, never that nothing's waiting, while the worker keeps it open for one", async () => {
    const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
    const root = createRoot(container);
    act(() => root.render(createElement(NetworkContext.Provider, { value: "preprod" }, createElement(DappApprovals))));
    await answer("dapp-approvals", []);
    expect(one(container, "dapp-empty").textContent).toBe("Nothing's waiting.");
    // Empty, the window asks to close; the worker keeps it, a request the unlock let go still on its way to the list.
    await act(async () => {
      await new Promise((done) => setTimeout(done, 900));
    });
    await answer("dapp-close", false);
    await answer("dapp-approvals", []);
    expect(one(container, "dapp-empty").textContent).toBe("Loading…");
    act(() => root.unmount());
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The 1.10.0 gate's round 5 (screens5): the freeze's fix B, O4 and O8 on the screens, and the composer under padding.
// THE RULE on a screen: a request starts at the user's press, or on the page's own grid, never at anything a message
// holds; so each press below asks once, at the press alone, and a press that waits says so and can't send twice.
// ---------------------------------------------------------------------------------------------------------------------

/** Lets a press run past PRESS_WAIT_SHOWN_MS, the worker not answering yet: what a press shows while it waits (O8). */
async function waitPastShown() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, PRESS_WAIT_SHOWN_MS + 100));
  });
}

/** Two presses of `e` in one go, before React draws the first: what a ref, not a disabled button, has to stop. */
function twice(e: FakeElement, event: () => FakeEvent = () => new FakeEvent("click")) {
  act(() => {
    e.dispatchEvent(event());
    e.dispatchEvent(event());
  });
}

/** What the page has asked the worker that it hasn't answered yet, by type. */
const pending = () => worker.waiting.map((w) => w.type);

describe("round 5: the list's lines and their presses (fix A, fix B, round 4's #6)", { timeout: 10_000 }, () => {
  it("says when a paused network's server is asked again while that's ahead, and only that it's paused past it", async () => {
    const { momentOf } = await import("../src/ui/messaging");
    const askAt = Date.now() + 40 * 60_000;
    const ahead = await mount(overviewOf([], { paused: true, pausedAskAt: askAt }));
    expect(one(ahead.container, "messages-paused").textContent).toBe(
      `Messages are paused. An update of Seedelf Wallet is on its way. The server is asked again at ${momentOf(askAt)}.`,
    );
    expect(inWarnings(ahead.container, "messages-paused")).toBe(true);
    // Saying it asks nothing: a line is drawn, no request made.
    expect(pending()).toEqual([]);
    act(() => ahead.root.unmount());
    // Past it, the wallet asks at each sync until the server answers: the time is gone from the line, the pause isn't.
    const past = await mount(overviewOf([], { paused: true, pausedAskAt: Date.now() - 1000 }));
    expect(one(past.container, "messages-paused").textContent).toBe("Messages are paused. An update of Seedelf Wallet is on its way.");
    act(() => past.root.unmount());
    const off = await mount(overviewOf([], { on: false, paused: true, pausedAskAt: askAt }));
    expect(byTest(off.container, "messages-paused")).toHaveLength(0);
    act(() => off.root.unmount());
  });

  it("says stopped in its line, and its Try again asks once, at the press alone, saying it waits while it does", async () => {
    const { container, root, reload } = await mount(overviewOf([], { stopped: true }));
    expect(one(container, "messages-stopped").textContent).toBe("Messages stopped on an error and read nothing more until you try again.Try again");
    expect(asked("messaging-retry")).toHaveLength(0);
    let read!: () => void;
    reload.mockImplementation(() => new Promise<void>((done) => (read = done)));
    twice(one(container, "messages-retry"));
    expect(asked("messaging-retry")).toHaveLength(1);
    // A quick press says nothing; one that waits says so on its button, and stays one press.
    expect(one(container, "messages-retry").textContent).toBe("Try again");
    await waitPastShown();
    expect(one(container, "messages-retry").textContent).toBe("Waiting…");
    click(one(container, "messages-retry"));
    expect(asked("messaging-retry")).toHaveLength(1);
    await answer("messaging-retry", null);
    // Still waiting, on its read of the overview, which waits for a sync too.
    expect(one(container, "messages-retry").textContent).toBe("Waiting…");
    await act(async () => {
      read();
      await new Promise((done) => setTimeout(done, 0));
    });
    expect(one(container, "messages-retry").textContent).toBe("Try again");
    act(() => root.unmount());
  });

  it("dismisses messages dropped before they could be read at the press alone, telling the worker the number shown, once", async () => {
    const { container, root, setOverview, rerender } = await mount(overviewOf([], { droppedUnread: 5 }));
    const seen = one(container, "messages-dropped-seen");
    expect(seen.textContent).toBe("Dismiss");
    // Shown, it's not seen by itself: what was dropped is the wallet's envelopes, and nothing they are starts a request.
    expect(pending()).toEqual([]);
    rerender(overviewOf([], { droppedUnread: 7 }));
    await act(async () => {
      await new Promise((done) => setTimeout(done, 50));
    });
    expect(pending()).toEqual([]);
    twice(one(container, "messages-dropped-seen"));
    expect(asked("messaging-seen").map((w) => w.payload)).toEqual([{ droppedUnread: 7 }]);
    await waitPastShown();
    expect(one(container, "messages-dropped-seen").textContent).toBe("Waiting…");
    const next = overviewOf([]);
    await answer("messaging-seen", next);
    expect(setOverview).toHaveBeenCalledWith(next);
    act(() => root.unmount());
  });

  it("dismisses what couldn't be kept, and the clock's warning, at the press alone, each telling the worker what it shows (56e)", async () => {
    const { container, root, setOverview } = await mount(overviewOf([], { dropped: 3, clockOff: 2 }));
    expect(one(container, "messages-dropped-text").textContent).toContain("3 messages couldn't be kept.");
    expect(one(container, "messages-dropped-dismiss").textContent).toBe("Dismiss");
    expect(one(container, "messages-clock-dismiss").textContent).toBe("Dismiss");
    expect(pending()).toEqual([]);
    twice(one(container, "messages-dropped-dismiss"));
    expect(asked("messaging-seen").map((w) => w.payload)).toEqual([{ dropped: 3 }]);
    const next = overviewOf([], { clockOff: 2 });
    await answer("messaging-seen", next);
    expect(setOverview).toHaveBeenCalledWith(next);
    click(one(container, "messages-clock-dismiss"));
    expect(asked("messaging-seen").map((w) => w.payload).at(-1)).toEqual({ clock: true });
    await answer("messaging-seen", overviewOf([]));
    act(() => root.unmount());
  });

  it("says Try again for an overview that couldn't be read waits, and reads once", async () => {
    const { container, root, reload } = await mount(undefined, { error: "Seedelf Wallet couldn't open its record of your messages on this device, so it won't write over it." });
    reload.mockClear();
    reload.mockImplementation(() => new Promise<void>(() => {}));
    const again = one(container, "messages-read-again");
    twice(again);
    expect(reload).toHaveBeenCalledTimes(1);
    await waitPastShown();
    expect(one(container, "messages-read-again").textContent).toBe("Waiting…");
    expect(one(container, "messages-read-again").getAttribute("disabled")).not.toBeNull();
    act(() => root.unmount());
  });

  it("starts Messages again only behind its question, asked once, saying it waits", async () => {
    const { container, root } = await mount(undefined, { error: "Seedelf Wallet couldn't open its record of your messages on this device, so it won't write over it." });
    click(one(container, "messages-clear"));
    expect(asked("messaging-clear")).toHaveLength(0);
    twice(one(container, "messages-clear-confirm"));
    expect(asked("messaging-clear")).toHaveLength(1);
    await waitPastShown();
    expect(one(container, "messages-clear-confirm").textContent).toBe("Waiting…");
    act(() => root.unmount());
  });

  it("says a Seedelf's switch waits, under the switch, and asks it once", async () => {
    const { container, root } = await mount(overviewOf([], { seedelfs: [{ name: LOOKALIKE, register: REGISTER, on: false }] }));
    click(one(container, "messages-seedelfs-open"));
    twice(one(container, "messages-seedelf-switch"));
    expect(asked("messaging-answer-at")).toHaveLength(1);
    await waitPastShown();
    expect(one(container, "press-waits").textContent).toBe("Waiting…");
    expect(one(container, "messages-seedelf-switch").getAttribute("aria-busy")).toBe("true");
    await answer("messaging-answer-at", overviewOf([], { seedelfs: [{ name: LOOKALIKE, register: REGISTER, on: true }] }));
    expect(byTest(container, "press-waits")).toHaveLength(0);
    // No switch of Messages' own to press (the owner, 2026-12-04).
    click(labelled(container, "Back")[0]!);
    expect(byTest(container, "messages-switch")).toHaveLength(0);
    expect(asked("messaging-switch")).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("round 5: a thread's presses (fix B, O8)", { timeout: 10_000 }, () => {
  const c = conversation({ cid: "c1", role: "responder", to: MINE });
  const unchecked: MessagingEntry = { id: 0, dir: "in", at: now - 1000, reveal: { status: "unchecked" } };

  it("says a reveal is being checked only while its check's request runs", async () => {
    const { container, root } = await openThread(c, [unchecked, { ...unchecked, id: 1 }]);
    const texts = () => byTest(container, "bubble-reveal").map((e) => e.textContent);
    expect(texts()).toEqual(["Showed you a Seedelf, not checked on the chain yet", "Showed you a Seedelf, not checked on the chain yet"]);
    // Nothing checks by itself.
    expect(asked("messaging-check-reveal")).toHaveLength(0);
    click(byTest(container, "reveal-check")[0]!);
    expect(asked("messaging-check-reveal").map((w) => w.payload)).toEqual([{ cid: "c1" }]);
    // The press checks every reveal of the conversation not yet checked: each says so, and none offers a second check.
    expect(texts()).toEqual(["Showed you a Seedelf, checking it on the chain", "Showed you a Seedelf, checking it on the chain"]);
    expect(byTest(container, "reveal-check")).toHaveLength(0);
    await waitPastShown();
    expect(texts()[0]).toBe("Showed you a Seedelf, checking it on the chain");
    await answer("messaging-check-reveal", null);
    // Its request over, nothing is said to be checked: the thread read again says what came of it.
    expect(texts()).not.toContain("Showed you a Seedelf, checking it on the chain");
    await answer("messaging-thread", threadOf(c, [{ ...unchecked, reveal: { status: "verified", name: ALICE } }, { ...unchecked, id: 1, reveal: { status: "failed" } }]));
    expect(texts()).toEqual([WORDS, "Showed you a Seedelf that couldn't be verified, so it isn't named."]);
    act(() => root.unmount());
  });

  it("says a refused check's reveal is unchecked again, never still checking", async () => {
    const { container, root } = await openThread(c, [unchecked]);
    click(one(container, "reveal-check"));
    await answer("messaging-check-reveal", undefined, new Error("Koios didn't answer."));
    expect(one(container, "bubble-reveal").textContent).toBe("Showed you a Seedelf, not checked on the chain yet");
    expect(byTest(container, "reveal-check")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("sends a refused message again once, at the press alone, saying it waits on its own button", async () => {
    const { container, root } = await openThread(c, [
      { id: 0, dir: "out", at: now, text: "a", sent: "refused", refusedBy: "server", resend: true },
      { id: 1, dir: "out", at: now, text: "b", sent: "refused", refusedBy: "server", resend: true },
    ]);
    expect(asked("messaging-resend")).toHaveLength(0);
    const [first] = byTest(container, "bubble-resend");
    twice(first!);
    expect(asked("messaging-resend").map((w) => w.payload)).toEqual([{ cid: "c1", id: 0 }]);
    await waitPastShown();
    expect(byTest(container, "bubble-resend").map((e) => e.textContent)).toEqual(["Waiting…", "Send again"]);
    // The other's waits its turn: one press at a time.
    click(byTest(container, "bubble-resend")[1]!);
    expect(asked("messaging-resend")).toHaveLength(1);
    await answer("messaging-resend", null);
    expect(asked("messaging-thread")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("sends once a message whose send waits, says so on its button and under the box, and keeps its text", async () => {
    const { container, root } = await openThread(c);
    const box = one(container, "composer");
    type(box, "hello");
    twice(box, () => new Key("Enter"));
    expect(asked("messaging-send").map((w) => w.payload)).toEqual([{ cid: "c1", text: "hello" }]);
    // A quick send says nothing.
    expect(byTest(container, "composer-waits")).toHaveLength(0);
    expect(one(container, "composer-send").getAttribute("aria-label")).toBe("Send");
    await waitPastShown();
    expect(one(container, "composer-waits").textContent).toBe("Waiting…");
    expect(one(container, "composer-send").getAttribute("aria-label")).toBe("Waiting…");
    expect(valueOf(one(container, "composer"))).toBe("hello");
    press(one(container, "composer"), new Key("Enter"));
    submit(elements(container).find((e) => e.localName === "form")!);
    expect(asked("messaging-send")).toHaveLength(1);
    await answer("messaging-send", null);
    expect(byTest(container, "composer-waits")).toHaveLength(0);
    expect(valueOf(one(container, "composer"))).toBe("");
    act(() => root.unmount());
  });

  it("says a thread's Try again waits, and reads once", async () => {
    const { container, root } = await mount(overviewOf([conversation({ cid: "c1", role: "initiator", handle: ALICE, unreadable: true })]));
    click(one(container, "messages-conversation"));
    await answer("messaging-thread", undefined, new Error("Seedelf Wallet couldn't open its record of a conversation on this device, so it won't write over it."));
    twice(one(container, "thread-read-again"));
    expect(asked("messaging-thread")).toHaveLength(1);
    await waitPastShown();
    expect(one(container, "thread-read-again").textContent).toBe("Waiting…");
    act(() => root.unmount());
  });

  it("deletes once, and names once, Enter included, saying each waits", async () => {
    const { container, root } = await openThread(c);
    click(one(container, "thread-delete"));
    twice(one(container, "messages-delete-confirm"));
    expect(asked("messaging-delete")).toHaveLength(1);
    await waitPastShown();
    expect(one(container, "messages-delete-confirm").textContent).toBe("Waiting…");
    act(() => root.unmount());
    const named = await openThread(c);
    click(one(named.container, "thread-rename"));
    const input = one(named.container, "messages-name");
    type(input, "Bea");
    press(input, new Key("Enter"));
    press(input, new Key("Enter"));
    click(one(named.container, "messages-name-save"));
    expect(asked("messaging-name").map((w) => w.payload)).toEqual([{ cid: "c1", name: "Bea" }]);
    await waitPastShown();
    expect(one(named.container, "messages-name-save").textContent).toBe("Waiting…");
    act(() => named.root.unmount());
  });

  it("accepts a request once, whether by Accept or by a reply, saying Accept waits", async () => {
    const request = { cid: "r1", startedAt: now, to: MINE, messages: 1, lastAt: now, unread: 1 };
    const { container, root } = await mount(overviewOf([], { requests: [request] }));
    click(elements(one(container, "messages-requests")).find((e) => e.localName === "button")!);
    await answer("messaging-request", [{ id: 0, dir: "in", at: now, text: "hello" }]);
    twice(one(container, "request-accept"));
    type(one(container, "composer"), "hi");
    press(one(container, "composer"), new Key("Enter"));
    expect(asked("messaging-accept")).toHaveLength(1);
    expect(asked("messaging-send")).toHaveLength(0);
    await waitPastShown();
    expect(one(container, "request-accept").textContent).toBe("Waiting…");
    // What was typed meanwhile stays in the box.
    expect(valueOf(one(container, "composer"))).toBe("hi");
    act(() => root.unmount());
  });
});

describe("round 5: what the thread offers follows the worker's fields alone (O4)", { timeout: 10_000 }, () => {
  const sent: MessagingEntry = { id: 0, dir: "out", at: now - 3600_000, text: "hello Alice", sent: "posted", expires: now + 30 * 3600_000 };

  it("after a reply the thread doesn't show, offers what an unanswered one does: the held share's room, no Show my Seedelf", async () => {
    // As the worker gives it (worker5b): the held share in firstContactLeft and maxTextBytes, no seedelfs. The reply
    // isn't in the thread, so nothing the screen can see says one came.
    const held = conversation({ cid: "c1", role: "initiator", handle: ALICE, firstContactLeft: { messages: 3, bytes: 900 } });
    const { container, root } = await openThread(held, [sent], { maxTextBytes: 900 });
    expect(byTest(container, "thread-reveal")).toHaveLength(0);
    const box = one(container, "composer");
    type(box, "x".repeat(800));
    expect(container.textContent).toContain("100 bytes left");
    type(box, "x".repeat(901));
    expect(container.textContent).toContain("1 byte too long");
    press(box, new Key("Enter"));
    expect(asked("messaging-send")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("never takes a shown reply's place: with the worker's fields unanswered, the restart prompt stays and Show my Seedelf doesn't come", async () => {
    const c = conversation({ cid: "c1", role: "initiator", handle: ALICE, unanswered: true, firstContactLeft: { messages: 15, bytes: 60_000 } });
    const { container, root } = await openThread(c, [sent, { id: 1, dir: "in", at: now, text: "a reply the screen draws" }], { maxTextBytes: 31_000 });
    expect(one(container, "thread-restart").textContent).toContain("No reply in 48 hours");
    expect(byTest(container, "thread-reveal")).toHaveLength(0);
    act(() => root.unmount());
    // A share used up, held: wait for a reply, and Start again at once.
    const used = await openThread(conversation({ cid: "c1", role: "initiator", handle: ALICE, firstContactLeft: { messages: 0, bytes: 0 } }), [sent], { maxTextBytes: 0 });
    expect(one(used.container, "thread-restart").textContent).toContain("Wait for a reply");
    act(() => used.root.unmount());
  });

  it("offers Show my Seedelf and the whole room once the worker says a shown reply came", async () => {
    const answered = conversation({ cid: "c1", role: "initiator", handle: ALICE });
    const { container, root } = await openThread(answered, [sent, { id: 1, dir: "in", at: now, text: "hi!" }], { maxTextBytes: 32_002, seedelfs: [MINE] });
    expect(byTest(container, "thread-reveal")).toHaveLength(1);
    expect(byTest(container, "thread-restart")).toHaveLength(0);
    type(one(container, "composer"), "x".repeat(26_000));
    expect(container.textContent).toContain("6002 bytes left");
    act(() => root.unmount());
  });
});

describe("round 5: the composer under padding", () => {
  it("counts from the worker's room alone: no envelope's size or text room is a figure of the screens'", () => {
    for (const file of ["../src/ui/screens/Messages.tsx", "../src/ui/messaging.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/\b(512|2_?048|8_?192|32_?768|32_?517|32_?525|65_?536)\b/);
    }
    // And no screen text names an envelope's size.
    for (const code of ["en", "es", "ja"]) {
      const words: Record<string, string> = JSON.parse(readFileSync(new URL(`../src/i18n/translations/${code}.json`, import.meta.url), "utf8"));
      const named = Object.entries(words).filter(([k, v]) => k.startsWith("messages.") && /\b512\b|2[.,\s]?048|32[.,\s]?768/.test(v));
      expect(named, code).toEqual([]);
    }
  });
});

// The second front-end pass (the owner, 2026-12-03): a Seedelf's own picture in the mark's place, the list's warnings in
// one box, Show my Seedelf as a button, and the switch named for what it is.
describe("the second pass on the screens (the owner, 2026-12-03)", () => {
  const marks = (root: FakeNode) => byTest(root, "seedelf-mark");
  const letters = (root: FakeNode) => elements(root).filter((e) => classes(e).includes("convo__mark") && e.localName === "span").map((e) => e.textContent);

  it("draws each known Seedelf's own picture in the list, a letter for a name with no Seedelf, and ? for an unknown sender", async () => {
    const wrote = conversation({ cid: "a", role: "initiator", handle: ALICE });
    const shown = conversation({ cid: "s", role: "responder", to: MINE, revealed: { name: LOOKALIKE, at: now } });
    const named = conversation({ cid: "n", role: "responder", to: MINE, name: "Swap" });
    const stranger = conversation({ cid: "u", role: "responder", to: MINE });
    const { container, root } = await mount(overviewOf([wrote, shown, named, stranger]));
    const rows = byTest(container, "messages-conversation");
    expect(rows.map((r) => marks(r).length)).toEqual([1, 1, 0, 0]);
    expect(letters(rows[2]!)).toEqual(["S"]);
    expect(letters(rows[3]!)).toEqual(["?"]);
    // Two Seedelfs, two pictures: never the same drawing for both.
    const drawn = (r: FakeElement) => elements(marks(r)[0]!).map((e) => `${e.getAttribute("x")},${e.getAttribute("y")},${e.getAttribute("fill")}`).join(" ");
    expect(drawn(rows[0]!)).not.toBe(drawn(rows[1]!));
    // Decorative: the name beside it is what's said.
    expect(marks(rows[0]!)[0]!.getAttribute("aria-hidden")).toBe("true");
    act(() => root.unmount());
  });

  it("puts the list's warnings in one box, a row each, in the order they were said, each with its own Dismiss or Turn off", async () => {
    const { container, root } = await mount(
      overviewOf([], { full: true, dropped: 2, droppedUnread: 1, clockOff: 2, gapAt: now - 3600_000, alsoOn: ["mainnet"] }),
    );
    const box = one(container, "messages-notices");
    expect(classes(box)).toContain("callout--warn");
    expect(byTest(container, "messages-notices")).toHaveLength(1);
    const rows = ["messages-full", "messages-dropped", "messages-dropped-unread", "messages-clock", "messages-gap", "messages-also-on"];
    const inBox = elements(box).map((e) => e.getAttribute("data-testid"));
    expect(rows.map((id) => inBox.indexOf(id)), rows.join(" < ")).toSatisfy((p: number[]) => p.every((x, i) => x >= 0 && (i === 0 || x > p[i - 1]!)));
    expect(button(one(container, "messages-also-on"), "Turn off")).toBeDefined();
    expect(one(container, "messages-dropped-dismiss").textContent).toBe("Dismiss");
    expect(one(container, "messages-dropped-seen").textContent).toBe("Dismiss");
    expect(one(container, "messages-clock-dismiss").textContent).toBe("Dismiss");
    act(() => root.unmount());
    // With nothing to say, no box.
    const quiet = await mount(overviewOf([]));
    expect(byTest(quiet.container, "messages-notices")).toHaveLength(0);
    act(() => quiet.root.unmount());
  });

  it("draws no switch of Messages' own, whichever way they're set (the owner, 2026-12-04)", async () => {
    for (const on of [true, false]) {
      const { container, root } = await mount(overviewOf([], { on }));
      expect(byTest(container, "messages-switch")).toHaveLength(0);
      expect(container.textContent).not.toContain("Use Messages");
      act(() => root.unmount());
    }
  });

  it("offers Show my Seedelf as a button with its shield, never a link", async () => {
    const answered = conversation({ cid: "c1", role: "initiator", handle: ALICE });
    const { container, root } = await openThread(answered, [{ id: 1, dir: "in", at: now, text: "hi!" }], { seedelfs: [MINE] });
    const reveal = one(container, "thread-reveal");
    expect(classes(reveal)).toContain("secondary");
    expect(classes(reveal)).not.toContain("link");
    expect(elements(reveal).some((e) => e.localName === "svg")).toBe(true);
    expect(reveal.textContent).toBe("Show my Seedelf");
    act(() => root.unmount());
  });

  it("says which of the user's Seedelfs a stranger wrote to by its tag alone where it's the only one so named", async () => {
    const stranger = conversation({ cid: "u", role: "responder", to: MINE });
    const mine = { name: MINE, register: REGISTER, on: true };
    const { container, root } = await openThread(stranger, [], {}, { overview: { seedelfs: [mine] } });
    expect(byTest(container, "thread-detail").map((e) => e.textContent)).toEqual(["Wrote to your Seedelf web-wallet"]);
    act(() => root.unmount());
  });

  it("draws each of the user's Seedelfs' pictures on their page", async () => {
    const mine = (tag: string, on: boolean) => ({ name: nameOf(tag, "1111222233334444"), register: REGISTER, on });
    const { container, root } = await mount(overviewOf([], { seedelfs: [mine("one", true), mine("two", false)] }));
    click(one(container, "messages-seedelfs-open"));
    const rows = byTest(container, "messages-seedelf");
    expect(rows.map((r) => marks(r).length)).toEqual([1, 1]);
    act(() => root.unmount());
  });
});

/** New message opened, its contacts answered and, unless `listed` is undefined, its list of Seedelfs taking messages. */
async function newMessageOpened(listed: { names: string[] } | undefined, contacts: Contact[] = [], conversations: MessagingConversation[] = []) {
  const mounted = await mount(overviewOf(conversations));
  click(one(mounted.container, "messages-new"));
  await answer("contacts", contacts);
  if (listed) await answer("messaging-listed", listed);
  const to = elements(mounted.container).find((e) => e.getAttribute("id") === "message-to")!;
  return { ...mounted, to };
}
const NAME_RULE = "A Seedelf's name is 64 characters long, only 0–9 and a–f, and starts 5eed0e1f. Paste the whole name.";

describe("New message's search (1.11.3's gate)", () => {
  // messages#1, words#1: 1.11.2 said the name's rule for each of these; #461 said "None found … A whole name pasted is
  // still looked up." and looked nothing up.
  for (const [what, pasted] of [
    ["a trailing full stop", `${ALICE}.`],
    ["quotes around it", `"${ALICE}"`],
    ["one character too many", `${ALICE}0`],
    ["one character short, of a Seedelf not on the copy", nameOf("zed", "0000111122223333").slice(0, 63)],
    ["64 hex characters that don't start 5eed0e1f", "ab".repeat(32)],
    ["its short form, typed as every Messages screen shows it", `5eed0e1f…${ALICE.slice(-16)} #0`],
    ["a sentence around it", `my Seedelf is ${ALICE} ok`],
  ] as const) {
    it(`messages#1: says the name's rule for ${what}, never that it will be looked up`, async () => {
      const { container, root, to } = await newMessageOpened({ names: [] });
      type(to, pasted);
      const said = `${one(container, "message-to-note").textContent} ${byTest(container, "seedelf-search-none")[0]?.textContent ?? ""}`;
      expect(said).toContain(NAME_RULE);
      expect(said).not.toContain("A whole name pasted is still looked up.");
      expect(byTest(container, "seedelf-search")).toHaveLength(0);
      expect(to.getAttribute("aria-invalid")).toBe("true");
      expect(asked("seedelf-lookup")).toHaveLength(0);
      act(() => root.unmount());
    });
  }

  it("still finds a listed Seedelf by a name pasted a character short, or with characters a page doesn't draw in it", async () => {
    const { container, root, to } = await newMessageOpened({ names: [ALICE] });
    // A row answers it: no rule, though it reads as a name.
    type(to, ALICE.slice(0, 63));
    expect(byTest(container, "seedelf-search-row")).toHaveLength(1);
    expect(one(container, "message-to-note").textContent).toBe("");
    expect(to.getAttribute("aria-invalid")).toBeNull();
    // A zero-width space and a soft hyphen, as some pages put in a long word: neither is hex, both are dropped.
    type(to, `${ALICE.slice(0, 20)}\u200b${ALICE.slice(20, 40)}\u00ad${ALICE.slice(40)}`);
    expect(byTest(container, "seedelf-search-row")).toHaveLength(1);
    act(() => root.unmount());
  });

  it("says the name's rule for a name pasted short of whole before the list is answered, and nothing of the list", async () => {
    const { container, root, to } = await newMessageOpened(undefined);
    type(to, `${ALICE}.`);
    expect(one(container, "message-to-note").textContent).toBe(NAME_RULE);
    expect(byTest(container, "seedelf-search-none")).toHaveLength(0);
    act(() => root.unmount());
  });

  // messages#2: the line's own rule says `white-space: normal`, but `.token-row__sub`'s nowrap comes later at the same
  // specificity and wins, so the line is cut to one line with an ellipsis (about 276 px at a 360 px side panel).
  it("messages#2: lets the line that a tag reads like another's wrap, never cut to one line", async () => {
    const { container, root, to } = await newMessageOpened({ names: [LOOKALIKE, ALICE] }, [CONTACT]);
    type(to, "alice");
    const has = classes(one(container, "seedelf-search-shared"));
    const css = readFileSync(new URL("../src/ui/styles.css", import.meta.url), "utf8");
    // Every top-level rule whose selector is only classes the line holds (`.a` or `.a.b`): the cascade's winner for
    // white-space, by specificity, then by the stylesheet's order.
    let best: { specificity: number; at: number; value: string } | undefined;
    for (const m of css.matchAll(/\n((?:\.[\w-]+)+) \{([^}]*)\}/g)) {
      const names = m[1]!.slice(1).split(".");
      if (!names.every((n) => has.includes(n))) continue;
      const ws = /white-space:\s*([\w-]+)/.exec(m[2]!);
      if (!ws) continue;
      const c = { specificity: names.length, at: m.index!, value: ws[1]! };
      if (!best || c.specificity > best.specificity || (c.specificity === best.specificity && c.at > best.at)) best = c;
    }
    expect(best?.value).toBe("normal");
    act(() => root.unmount());
  });

  // messages#3: the row's aria-label replaces its content as its accessible name, so the line is never heard.
  it("messages#3: says to a screen reader that a row's tag reads like another's", async () => {
    const { container, root, to } = await newMessageOpened({ names: [LOOKALIKE, ALICE] }, [CONTACT]);
    type(to, "alice");
    const row = byTest(container, "seedelf-search-row")[1]!;
    const label = row.getAttribute("aria-label");
    const described = (row.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => elements(container).find((e) => e.getAttribute("id") === id)?.textContent ?? "")
      .join(" ");
    const heard = label === null ? row.textContent : `${label} ${described}`;
    expect(heard).toContain("Another Seedelf goes by this name too, or one like it.");
    act(() => root.unmount());
  });

  // messages#5: the thread's header weighs other conversations' names (`tagShared`'s `others`); the search doesn't.
  it("messages#5: marks a row whose tag reads like a conversation's Seedelf, as that conversation's header would", async () => {
    const written = conversation({ cid: "c1", role: "initiator", handle: ALICE });
    const other = nameOf("alice", "9999888877776666");
    const { container, root, to } = await newMessageOpened({ names: [other] }, [], [written]);
    type(to, "alice");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows).toHaveLength(1);
    expect(byTest(rows[0]!, "seedelf-search-shared")).toHaveLength(1);
    act(() => root.unmount());
  });

  // words#2: a stranger's request the user answered and named "alice", no Seedelf shown: the thread's check counts it.
  it("marks a row whose tag reads like a conversation the user named, whatever its Seedelf", async () => {
    const named = conversation({ cid: "c1", role: "responder", name: "alice" });
    const { container, root, to } = await newMessageOpened({ names: [ALICE] }, [], [named]);
    type(to, "alice");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows).toHaveLength(1);
    expect(one(rows[0]!, "seedelf-search-shared").textContent).toBe("Another Seedelf goes by this name too, or one like it.");
    act(() => root.unmount());
  });

  // The conversation with that very Seedelf is no other: its row stays clean.
  it("never marks a row for the user's own conversation with that Seedelf", async () => {
    const written = conversation({ cid: "c1", role: "initiator", handle: ALICE });
    const { container, root, to } = await newMessageOpened({ names: [ALICE] }, [], [written]);
    type(to, "alice");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows).toHaveLength(1);
    expect(byTest(rows[0]!, "seedelf-search-shared")).toHaveLength(0);
    act(() => root.unmount());
  });

  // The rows go once a name is whole, and the line went with them: said again under what the lookup found, for a row
  // pressed and for a name pasted, never for one that reads like no other.
  it("says under the name found that its tag reads like another Seedelf's, as its row did", async () => {
    const twin = nameOf("alice", "9999888877776666");
    const { container, root, to } = await newMessageOpened({ names: [twin, ALICE, nameOf("carol", "fedcba9876543210")] });
    type(to, "alice");
    const rows = byTest(container, "seedelf-search-row");
    expect(rows.map((r) => byTest(r, "seedelf-search-shared").length)).toEqual([1, 1]);
    click(rows[0]!);
    expect(byTest(container, "message-to-shared")).toHaveLength(0);
    await answer("seedelf-lookup", { name: twin, label: "alice", own: false });
    expect(one(container, "message-to-shared").textContent).toBe("Another Seedelf goes by this name too, or one like it.");
    // One pasted whole that reads like no other: found, and no line.
    type(to, nameOf("carol", "fedcba9876543210"));
    await answer("seedelf-lookup", { name: nameOf("carol", "fedcba9876543210"), label: "carol", own: false });
    expect(one(container, "message-to-note").textContent).toContain("Found:");
    expect(byTest(container, "message-to-shared")).toHaveLength(0);
    act(() => root.unmount());
  });

  // One of the wallet's own, pasted: "That's your own Seedelf." is the pane's line, and the tag's line isn't said of it.
  it("never says under the wallet's own Seedelf that its tag reads like another's", async () => {
    const twin = nameOf("web-wallet", "9999888877776666");
    const { container, root, to } = await newMessageOpened({ names: [twin] });
    type(to, MINE);
    await answer("seedelf-lookup", { name: MINE, label: "web-wallet", own: true });
    expect(one(container, "message-to-note").textContent).toContain("Found:");
    expect(byTest(container, "message-to-shared")).toHaveLength(0);
    // A stranger's under the same tag is told.
    type(to, nameOf("web-wallet", "aaaa000011112222"));
    await answer("seedelf-lookup", { name: nameOf("web-wallet", "aaaa000011112222"), label: "web-wallet", own: false });
    expect(byTest(container, "message-to-shared")).toHaveLength(1);
    act(() => root.unmount());
  });

  // messages#6: before the worker's first answer the page held `{ names: [] }` and said the list holds none.
  it("messages#6: says nothing of the list before the worker has answered", async () => {
    const { container, root, to } = await newMessageOpened(undefined);
    expect(asked("messaging-listed")).toHaveLength(1);
    type(to, "ali");
    expect(byTest(container, "seedelf-search-none")).toHaveLength(0);
    act(() => root.unmount());
  });
});

describe("New message's search: what held (1.11.3's gate)", () => {
  it("still says an address or a $handle is one, and searches neither", async () => {
    const { container, root, to } = await newMessageOpened({ names: [ALICE] });
    type(to, "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp");
    const note = one(container, "message-to-note").textContent ?? "";
    expect(note).toContain("That's an ordinary address, not a Seedelf's name.");
    expect(note).toContain("Messages go to a Seedelf, never to an address.");
    expect(byTest(container, "seedelf-search")).toHaveLength(0);
    expect(byTest(container, "seedelf-search-none")).toHaveLength(0);
    type(to, "$alice");
    expect(one(container, "message-to-note").textContent).toContain("Messages go to a Seedelf, never to an address.");
    expect(byTest(container, "seedelf-search-none")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("reads the list again when the worker says Messages changed, and drops an older answer that comes late", async () => {
    const { container, root, to } = await newMessageOpened({ names: [] });
    await changed();
    await changed();
    const waiting = asked("messaging-listed");
    expect(waiting).toHaveLength(2);
    // The later read's answer first, then the earlier one's, late: the earlier is dropped.
    await act(async () => {
      waiting[1]!.resolve({ names: [ALICE] });
      await new Promise((done) => setTimeout(done, 0));
    });
    await act(async () => {
      waiting[0]!.resolve({ names: [] });
      await new Promise((done) => setTimeout(done, 0));
    });
    type(to, "alice");
    expect(byTest(container, "seedelf-search-row")).toHaveLength(1);
    act(() => root.unmount());
  });
});
