// The page's overview of Messages, and whether its poll runs (ui/messaging.ts `useMessagingOverview`; the owner's hand
// test of 2026-12-04, as a candidate: a reply showed only once Messages was opened again). A read the worker refuses
// leaves the poll running, as the last answer that said Messages are on had it; an older answer never draws over a
// newer one; a lock stops it.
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

/** A page holding the hook, and what it last drew. */
function mount(unlocked = true) {
  const seen: { now?: Seen } = {};
  function Page({ unlocked }: { unlocked: boolean }) {
    seen.now = useMessagingOverview("preprod", unlocked);
    return null;
  }
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  const render = (u: boolean) => act(() => root.render(createElement(Page, { unlocked: u })));
  render(unlocked);
  return { seen, root, render };
}

/** The worker answers the page's `index`th unanswered `messaging` read, or refuses it. */
async function answerRead(index: number, value: MessagingOverview | Error) {
  const reads = worker.waiting.filter((w) => w.type === "messaging");
  const asked = reads[index]!;
  worker.waiting.splice(worker.waiting.indexOf(asked), 1);
  await act(async () => {
    if (value instanceof Error) asked.reject(value);
    else asked.resolve(value);
    await new Promise((done) => setTimeout(done, 0));
  });
}

/** The worker says preprod's messages changed: the page reads again. */
const changed = () =>
  act(() => {
    for (const l of listeners) l({ event: "messaging-changed", network: "preprod" });
  });

describe("the page's overview and its poll (useMessagingOverview)", () => {
  it("keeps Messages on through a read the worker refuses, so the poll goes on, and says the refusal", async () => {
    const { seen, root } = mount();
    await answerRead(0, overviewOf(true));
    expect(seen.now!.on).toBe(true);
    changed();
    await answerRead(0, new Error("The wallet's background service didn't answer."));
    expect(seen.now!.overview).toBeUndefined();
    expect(seen.now!.error).toBe("The wallet's background service didn't answer.");
    expect(seen.now!.on).toBe(true);
    // The next answer that says off stops it.
    changed();
    await answerRead(0, overviewOf(false));
    expect(seen.now!.on).toBe(false);
    expect(seen.now!.error).toBeUndefined();
    act(() => root.unmount());
  });

  it("drops an older read's answer that comes after a newer one's", async () => {
    const { seen, root } = mount();
    await answerRead(0, overviewOf(false));
    changed();
    changed();
    // The second read answers first, on; the first, off, comes after it and is dropped.
    await answerRead(1, overviewOf(true));
    await answerRead(0, overviewOf(false));
    expect(seen.now!.overview?.on).toBe(true);
    expect(seen.now!.on).toBe(true);
    act(() => root.unmount());
  });

  it("drops a read's answer that comes after an overview a press brought back", async () => {
    const { seen, root } = mount();
    await answerRead(0, overviewOf(false));
    changed();
    act(() => seen.now!.setOverview(overviewOf(true)));
    await answerRead(0, overviewOf(false));
    expect(seen.now!.overview?.on).toBe(true);
    expect(seen.now!.on).toBe(true);
    act(() => root.unmount());
  });

  it("is off at a lock, whatever it said", async () => {
    const { seen, root, render } = mount();
    await answerRead(0, overviewOf(true));
    expect(seen.now!.on).toBe(true);
    render(false);
    expect(seen.now!.on).toBe(false);
    expect(seen.now!.overview).toBeUndefined();
    act(() => root.unmount());
  });
});
