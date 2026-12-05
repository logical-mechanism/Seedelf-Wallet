// A request's pane after an Accept the worker refused (1.11.1's gate). While its Accept runs, the pane skips the reads a
// `messaging-changed` notice asks for (RequestPane `load`: the accept's own notice asked for a read of a request that
// was a conversation by then, and its refusal flashed red). Where the worker refuses the Accept, the request is still
// the pane's, so a read it skipped is made then: a message the stranger sent meanwhile shows, and the refusal's words
// stay. The harness is messages-accept-draft.test.ts's, cut down.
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
const again: MessagingEntry = { id: 1, dir: "in", at: now, text: "are you there?" };
const overview: MessagingOverview = { on: true, conversations: [], requests: [request] };

describe("a request's pane after an Accept the worker refused", () => {
  it("reads the request again when its messages changed while the Accept ran", async () => {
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
    // The stranger writes again while the Accept waits its turn: the pane, accepting, skips the read.
    await changed();
    expect(asked("messaging-request")).toHaveLength(0);
    await answer("messaging-accept", undefined, new Error("Messages have no room left on this device."));
    expect(byTest(container, "request")).toHaveLength(1);
    // Refused, the pane is the request's still: the read it skipped is made, and the new message shown.
    expect(asked("messaging-request"), "the skipped read is never made up").toHaveLength(1);
    await answer("messaging-request", [hello, again]);
    expect(byTest(container, "bubble").some((b) => (b.textContent ?? "").includes("are you there?"))).toBe(true);
    // And why the Accept didn't go is still said: the read after it clears nothing.
    expect(container.textContent).toContain("Messages have no room left on this device.");
    // One read for the one skipped, never a second.
    expect(asked("messaging-request")).toHaveLength(0);
    act(() => root.unmount());
  });
});
