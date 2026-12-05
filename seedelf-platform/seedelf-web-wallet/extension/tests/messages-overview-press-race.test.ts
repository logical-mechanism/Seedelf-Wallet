// The page's overview after a press (ui/messaging.ts `useMessagingOverview`; 1.11.1's gate). An overview a press brought
// back is drawn at once, and a read asked before it arrived is dropped. But that read can be the newer of the two: asked
// for a notice of something taken in after the press's overview was made (a request, say), and before that overview
// reached the page. So a press's overview is followed by one more read, whose answer is the one that stands. The harness
// is messages-overview-hook.test.ts's, whose "drops a read's answer that comes after an overview a press brought back"
// holds beside this.
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { MessagingOverview } from "../src/shared/rpc";
import { type Asked, fakeDocument, fakeDom, type Root } from "./fake-dom";

const worker = vi.hoisted(() => ({ waiting: [] as Asked[] }));
vi.mock("../src/ui/background", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  call: (type: string, payload: unknown) => new Promise((resolve, reject) => worker.waiting.push({ type, payload, resolve, reject })),
}));
const listeners = new Set<(m: unknown) => void>();
vi.stubGlobal("chrome", {
  runtime: {
    onMessage: { addListener: (l: (m: unknown) => void) => listeners.add(l), removeListener: (l: (m: unknown) => void) => listeners.delete(l) },
  },
});

const { useMessagingOverview } = await import("../src/ui/messaging");

let createRoot: (container: unknown) => Root;
beforeAll(async () => {
  createRoot = await fakeDom();
});
afterEach(() => {
  worker.waiting.length = 0;
  listeners.clear();
});

type Seen = ReturnType<typeof useMessagingOverview>;
const overviewOf = (on: boolean): MessagingOverview => ({ on, conversations: [], requests: [] });

function mount() {
  const seen: { now?: Seen } = {};
  function Page() {
    seen.now = useMessagingOverview("preprod", true);
    return null;
  }
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(createElement(Page)));
  return { seen, root };
}

async function answerRead(index: number, value: MessagingOverview) {
  const reads = worker.waiting.filter((w) => w.type === "messaging");
  const asked = reads[index]!;
  worker.waiting.splice(worker.waiting.indexOf(asked), 1);
  await act(async () => {
    asked.resolve(value);
    await new Promise((done) => setTimeout(done, 0));
  });
}

const changed = () =>
  act(() => {
    for (const l of listeners) l({ event: "messaging-changed", network: "preprod" });
  });

describe("the page's overview after a press (useMessagingOverview)", () => {
  it("never settles on a press's overview older than a read asked while the press ran", async () => {
    const { seen, root } = mount();
    await answerRead(0, overviewOf(false));
    // A Seedelf's switch is pressed (its answer is the setOverview below). While it runs, a stranger's request is taken
    // in, and the worker says the messages changed: the page reads again.
    changed();
    // The press's own overview arrives first: Messages on, computed before the request came.
    act(() => seen.now!.setOverview(overviewOf(true)));
    // Then the read asked after the press began, which holds the request; and any read the page asks after it, answered
    // as the worker now stands.
    const now: MessagingOverview = {
      ...overviewOf(true),
      requests: [{ cid: "r1", startedAt: 0, to: "5eed0e1f" + "0".repeat(56), messages: 1, lastAt: 1, unread: 1 }],
    };
    await answerRead(0, now);
    while (worker.waiting.some((w) => w.type === "messaging")) await answerRead(0, now);
    expect(seen.now!.overview?.requests, "the page settled on the press's older overview").toHaveLength(1);
    act(() => root.unmount());
  });
});
