// The read a request's pane makes up after an Accept the worker refused (messages-accept-refused-reread.test.ts) is
// made only where somebody sees it (1.11.1's gate, the last look's F4). The worker's `request` clears the request's
// unread count, so a read made with the page out of view, or after the user left the pane, would mark a message that
// came during the Accept read with nobody looking: the rule `useReadWhileSeen` keeps for every other read of the pane.
// The harness is messages-accept-refused-reread.test.ts's.
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { MessagingEntry, MessagingOverview } from "../src/shared/rpc";
import { answer as answered, type Asked, click, elements, FakeElement, fakeDocument, fakeDom, type FakeNode, type Root } from "./fake-dom";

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
const visibility = (state: "visible" | "hidden") => ((fakeDocument as unknown as { visibilityState: string }).visibilityState = state);
visibility("visible");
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
  visibility("visible");
});

const answer = (type: string, value: unknown, error?: Error) => answered(worker.waiting, type, value, error);
const asked = (type: string) => worker.waiting.filter((w) => w.type === type);
const byTest = (root: FakeNode, id: string) => elements(root).filter((e) => e.getAttribute("data-testid") === id);
const one = (root: FakeNode, id: string) => {
  const found = byTest(root, id);
  if (found.length !== 1) throw new Error(`${found.length} elements with data-testid="${id}"`);
  return found[0]!;
};
async function changed() {
  await act(async () => {
    for (const l of [...listeners]) l({ event: "messaging-changed", network: "preprod" });
    await new Promise((done) => setTimeout(done, 0));
  });
}

const now = Date.now();
const MINE = "5eed0e1f" + Buffer.from("web-wallet").toString("hex") + "00" + "c".repeat(18) + "1111222233334444";
const request = { cid: "r1", startedAt: now, to: MINE, messages: 1, lastAt: now, unread: 1 };
const hello: MessagingEntry = { id: 0, dir: "in", at: now, text: "hello" };
const overview: MessagingOverview = { on: true, conversations: [], requests: [request] };

async function acceptingWithANotice() {
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      createElement(
        NetworkContext.Provider,
        { value: "preprod" },
        createElement(Messages, { overview, reload: () => {}, setOverview: () => {}, onBack: () => {} }),
      ),
    ),
  );
  await answer("contacts", []);
  click(elements(one(container, "messages-requests")).find((e) => e.localName === "button")!);
  await answer("messaging-request", [hello]);
  click(one(container, "request-accept"));
  // The stranger writes again while the Accept waits its turn: the pane skips the read.
  await changed();
  expect(asked("messaging-request")).toHaveLength(0);
  return { container, root };
}

describe("the read an Accept kept back is never made unseen", () => {
  it("the page hidden when the Accept is refused: no read, so the new message's unread count stays for when it's seen", async () => {
    const { root } = await acceptingWithANotice();
    visibility("hidden");
    await answer("messaging-accept", undefined, new Error("Messages have no room left on this device."));
    expect(asked("messaging-request"), "a hidden page read the request, marking it read unseen").toHaveLength(0);
    act(() => root.unmount());
  });

  it("the user left the request's pane before the Accept was refused: no read of a request nobody is looking at", async () => {
    const { container, root } = await acceptingWithANotice();
    const back = elements(one(container, "request")).find((e) => e.localName === "button" && e.getAttribute("aria-label") === "Back")!;
    click(back);
    expect(byTest(container, "request")).toHaveLength(0);
    await answer("messaging-accept", undefined, new Error("Messages have no room left on this device."));
    expect(asked("messaging-request"), "a pane that was left read the request, marking it read unseen").toHaveLength(0);
    act(() => root.unmount());
  });
});
