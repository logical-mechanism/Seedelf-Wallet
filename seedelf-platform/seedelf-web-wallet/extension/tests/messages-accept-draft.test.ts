// A request's box keeps what was typed through its Accept (the owner's hand test on preprod, 2026-12-04: typing a reply,
// then pressing Accept, emptied the box). Accept swaps the request's pane for its conversation's, and each pane holds
// its own box: so the accept carries the box's text to the conversation as its draft, what was typed while it ran too,
// and a reply sent leaves what was typed after it, as a thread's own box does. Accept still sends nothing. The harness is
// messages-screen.test.ts's own, cut to what these need.
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { MessagingConversation, MessagingEntry, MessagingOverview, MessagingThread } from "../src/shared/rpc";
import { answer as answered, type Asked, click, elements, FakeElement, FakeEvent, fakeDocument, fakeDom, type FakeNode, type Root } from "./fake-dom";

const worker = vi.hoisted(() => ({ waiting: [] as Asked[] }));
vi.mock("../src/ui/background", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  call: (type: string, payload: unknown) => new Promise((resolve, reject) => worker.waiting.push({ type, payload, resolve, reject })),
}));

const listeners = new Set<(m: unknown) => void>();
vi.stubGlobal("HTMLInputElement", class {});
vi.stubGlobal("location", { search: "", hash: "" });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("chrome", {
  runtime: {
    onMessage: { addListener: (l: (m: unknown) => void) => listeners.add(l), removeListener: (l: (m: unknown) => void) => listeners.delete(l) },
  },
  storage: { local: { onChanged: { addListener() {}, removeListener() {} } } },
});
(fakeDocument as unknown as { visibilityState: string }).visibilityState = "visible";
(fakeDocument as unknown as { oninput: null }).oninput = null;
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).showModal = () => {};
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).close = () => {};
(FakeElement.prototype as unknown as { scrollIntoView(): void }).scrollIntoView = () => {};

const { Messages } = await import("../src/ui/screens/Messages");
const { NetworkContext } = await import("../src/ui/network");

let createRoot: (container: unknown) => Root;
beforeAll(async () => {
  createRoot = await fakeDom();
});
afterEach(() => {
  worker.waiting.length = 0;
  listeners.clear();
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
const classes = (e: FakeElement) => (e.getAttribute("class") ?? "").split(/\s+/);
/** What the page draws in red (styles.css): an error's box, a refused message's state, a box over its length. */
const red = (root: FakeNode) =>
  elements(root)
    .filter((e) => classes(e).some((c) => c === "error" || c === "bubble__state--refused" || c === "composer__count--over"))
    .map((e) => e.textContent);

/** The worker's broadcast that the network's messages changed. */
async function changed() {
  await act(async () => {
    for (const l of [...listeners]) l({ event: "messaging-changed", network: "preprod" });
    await new Promise((done) => setTimeout(done, 0));
  });
}
/** What the worker says to a request's read once its accept has run: the request is a conversation now. */
const NO_REQUEST = "This request isn't in this browser any more.";
async function refuseRequestReads() {
  while (asked("messaging-request").length) await answer("messaging-request", undefined, new Error(NO_REQUEST));
}

function type(box: FakeElement, text: string) {
  act(() => {
    (box as unknown as { value: string }).value = text;
    box.dispatchEvent(new FakeEvent("input"));
  });
}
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
}

const nameOf = (tag: string, tail: string) => {
  const head = "5eed0e1f" + Buffer.from(tag).toString("hex") + "00";
  return head + "c".repeat(64 - head.length - tail.length) + tail;
};
const MINE = nameOf("web-wallet", "1111222233334444");
const now = Date.now();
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
const threadOf = (c: MessagingConversation, messages: MessagingEntry[]): MessagingThread => ({
  conversation: c,
  messages,
  trimmed: 0,
  missing: 0,
  maxTextBytes: 1500,
});

const request = { cid: "r1", startedAt: now, to: MINE, messages: 1, lastAt: now, unread: 1 };
const hello: MessagingEntry = { id: 0, dir: "in", at: now, text: "hello" };
const accepted = conversation({ cid: "r1", role: "responder", to: MINE });

/** Messages with one request, opened (narrow: the pane alone). */
async function openRequest() {
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  const rerender = (overview: MessagingOverview) =>
    act(() =>
      root.render(
        createElement(
          NetworkContext.Provider,
          { value: "preprod" },
          createElement(Messages, { overview, reload: () => {}, setOverview: () => {}, onBack: () => {} }),
        ),
      ),
    );
  rerender(overviewOf([], { requests: [request] }));
  await answer("contacts", []);
  click(elements(one(container, "messages-requests")).find((e) => e.localName === "button")!);
  await answer("messaging-request", [hello]);
  return { container, root, rerender };
}

/** The conversation the accept opened, read. */
async function threadRead(container: FakeElement) {
  await answer("messaging-thread", threadOf(accepted, [hello]));
  expect(byTest(container, "thread")).toHaveLength(1);
  return one(container, "composer");
}

describe("a request's box, accepted (the owner's hand test, 2026-12-04)", () => {
  it("keeps what was typed before Accept in the conversation's box, sends nothing, and says no error", async () => {
    const { container, root } = await openRequest();
    type(one(container, "composer"), "hi back");
    click(one(container, "request-accept"));
    expect(asked("messaging-accept").map((w) => w.payload)).toEqual([{ cid: "r1" }]);
    await answer("messaging-accept", null);
    expect(valueOf(await threadRead(container))).toBe("hi back");
    expect(byTest(container, "composer-error")).toHaveLength(0);
    // Accept is never a send: nothing was asked to be sent, answered or not.
    expect(asked("messaging-send")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("keeps what was typed while Accept waited, not only what the box held at the press", async () => {
    const { container, root } = await openRequest();
    type(one(container, "composer"), "hi");
    click(one(container, "request-accept"));
    // The box still takes typing while the accept runs (only its send is disabled).
    type(one(container, "composer"), "hi back, typed meanwhile");
    await answer("messaging-accept", null);
    expect(valueOf(await threadRead(container))).toBe("hi back, typed meanwhile");
    expect(asked("messaging-send")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("keeps, after a reply is sent, what was typed after it (as a thread's own box does)", async () => {
    const { container, root } = await openRequest();
    const box = one(container, "composer");
    type(box, "first");
    press(box, new Key("Enter"));
    type(box, "first second, typed meanwhile");
    await answer("messaging-accept", null);
    expect(asked("messaging-send").map((w) => w.payload)).toEqual([{ cid: "r1", text: "first" }]);
    await answer("messaging-send", null);
    expect(valueOf(await threadRead(container))).toBe("second, typed meanwhile");
    // Only the one send pressed.
    expect(asked("messaging-send")).toHaveLength(0);
    act(() => root.unmount());
  });

  it("keeps, for a refused reply, its text and what was typed since, with why", async () => {
    const { container, root } = await openRequest();
    const box = one(container, "composer");
    type(box, "a long reply");
    press(box, new Key("Enter"));
    type(box, "a long reply, and more");
    await answer("messaging-accept", null);
    await answer("messaging-send", undefined, new Error("A message can be at most 3 bytes."));
    expect(valueOf(await threadRead(container))).toBe("a long reply, and more");
    expect(one(container, "composer-error").textContent).toBe("A message can be at most 3 bytes.");
    act(() => root.unmount());
  });

  it("keeps what was typed when the user moved on before Accept came back, for when the conversation is opened", async () => {
    const { container, root, rerender } = await openRequest();
    type(one(container, "composer"), "hi back");
    click(one(container, "request-accept"));
    click(labelled(container, "Back")[0]!);
    await answer("messaging-accept", null);
    // Still the list: nothing opened.
    expect(byTest(container, "thread")).toHaveLength(0);
    rerender(overviewOf([accepted]));
    click(one(container, "messages-conversation"));
    expect(valueOf(await threadRead(container))).toBe("hi back");
    expect(byTest(container, "composer-error")).toHaveLength(0);
    act(() => root.unmount());
  });

  // The owner's hand test, 2026-12-04: a reply typed in a request's box and sent with Enter flashed something red before
  // its conversation opened. The accept's notice that the messages changed had the request's pane read it again, which
  // the worker, in turn after the accept, refused; said in red over the box until the reply's send was answered. Here in
  // the worker's order: the accept's notice, its answer, the reads it asked, then the send's notice and its answer.
  it("draws nothing red while a reply accepts the request and is sent, before its conversation opens", async () => {
    const { container, root } = await openRequest();
    const box = one(container, "composer");
    type(box, "hi back");
    press(box, new Key("Enter"));
    await changed();
    await answer("messaging-accept", null);
    await refuseRequestReads();
    expect(red(container)).toEqual([]);
    await changed();
    await refuseRequestReads();
    expect(red(container)).toEqual([]);
    expect(byTest(container, "request")).toHaveLength(1);
    await answer("messaging-send", null);
    await threadRead(container);
    expect(red(container)).toEqual([]);
    act(() => root.unmount());
  });

  // What the request's pane still says: a read refused while nothing of its own accepts it (the request deleted in
  // another window, say). It passes before and after the fix above.
  it("still says a read of the request refused while it isn't being accepted", async () => {
    const { container, root } = await openRequest();
    await changed();
    await refuseRequestReads();
    expect(red(container)).toEqual([NO_REQUEST]);
    act(() => root.unmount());
  });

  // messages-screen.test.ts's own case (screens#6), here so this file covers the path the fix changes: it passes before
  // and after.
  it("still keeps a reply refused after the user moved on, with why", async () => {
    const { container, root, rerender } = await openRequest();
    type(one(container, "composer"), "a long reply");
    press(one(container, "composer"), new Key("Enter"));
    click(labelled(container, "Back")[0]!);
    await answer("messaging-accept", null);
    await answer("messaging-send", undefined, new Error("A message can be at most 3 bytes."));
    expect(byTest(container, "thread")).toHaveLength(0);
    rerender(overviewOf([accepted]));
    click(one(container, "messages-conversation"));
    expect(valueOf(await threadRead(container))).toBe("a long reply");
    expect(one(container, "composer-error").textContent).toBe("A message can be at most 3 bytes.");
    act(() => root.unmount());
  });
});
