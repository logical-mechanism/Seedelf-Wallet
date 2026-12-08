// Messages with no view of the wallet's Seedelfs, and no reading of the contract on its way (1.11.1's gate). The
// overview has no `seedelfs` until a reading is kept in this unlock (the worker's `seedelfsOf`, from the kept view, which
// a lock wipes with the rest of session storage), and among the screens it's Home's reading that keeps one. App keeps its
// page through an auto-lock, so an unlock can land on Messages with Home never drawn: the page's reads then found the
// same overview for as long as the user stayed, and since the screens lost Messages' own switch that left no way to a
// Seedelf's. So the page asks the worker for the reading itself, and the way to the switches shows, waiting, meanwhile.
import { act, createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { NetworkName } from "../src/networks";
import type { MessagingOverview } from "../src/shared/rpc";
import { type Asked, elements, FakeElement, fakeDocument, fakeDom, type FakeNode, type Root } from "./fake-dom";

const worker = vi.hoisted(() => ({ waiting: [] as Asked[] }));
/** Networks a test closes (none in this release: networks.ts `MESSAGING_NETWORKS` has both). */
const closedHere = vi.hoisted(() => ({ networks: [] as string[] }));
vi.mock("../src/networks", async (original) => {
  const real = await original<typeof import("../src/networks")>();
  const open = () => real.MESSAGING_NETWORKS.filter((n) => !closedHere.networks.includes(n));
  return { ...real, messagingOpen: (network: NetworkName, list = open()) => real.messagingOpen(network, list) };
});
vi.mock("../src/ui/background", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  call: (type: string, payload: unknown) => new Promise((resolve, reject) => worker.waiting.push({ type, payload, resolve, reject })),
}));
vi.stubGlobal("HTMLInputElement", class {});
vi.stubGlobal("location", { search: "", hash: "" });
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
vi.stubGlobal("chrome", {
  runtime: { onMessage: { addListener() {}, removeListener() {} } },
  storage: { local: { onChanged: { addListener() {}, removeListener() {} } } },
});
(fakeDocument as unknown as { visibilityState: string }).visibilityState = "visible";
// React asks whether the browser has the input event before it listens for one: say so, before react-dom loads.
(fakeDocument as unknown as { oninput: null }).oninput = null;
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).showModal = () => {};
(FakeElement.prototype as unknown as { showModal(): void; close(): void }).close = () => {};

const { Messages, SEEDELFS_ASK_AFTER, SEEDELFS_READ_EVERY_MS } = await import("../src/ui/screens/Messages");
const { NetworkContext } = await import("../src/ui/network");

let createRoot: (container: unknown) => Root;
beforeAll(async () => {
  createRoot = await fakeDom();
});
afterEach(() => {
  worker.waiting.length = 0;
  vi.useRealTimers();
});

const byTest = (root: FakeNode, id: string) => elements(root).filter((e) => e.getAttribute("data-testid") === id);
/** The times the page asked the worker for the contract's reading. */
const readingsAsked = () => worker.waiting.filter((w) => w.type === "messaging" && (w.payload as { seedelfs?: true }).seedelfs === true).length;
const REGISTER = { generator: "aa".repeat(48), publicValue: "bb".repeat(48) };
const SEEDELF = "5eed0e1f00" + "626f62";

function draw(overview: MessagingOverview, network: "preprod" | "mainnet" = "preprod") {
  const container = fakeDocument.body.appendChild(fakeDocument.createElement("div"));
  const root = createRoot(container);
  const reload = vi.fn(() => Promise.resolve());
  const render = (next: MessagingOverview) =>
    act(() =>
      root.render(
        createElement(
          NetworkContext.Provider,
          { value: network },
          createElement(Messages, { overview: next, error: undefined, reload, setOverview: () => undefined, onBack: () => undefined }),
        ),
      ),
    );
  render(overview);
  return { container, root, reload, render };
}
const ticks = (n: number) => act(() => vi.advanceTimersByTime(SEEDELFS_READ_EVERY_MS * n));

describe("Messages with no view of the wallet's Seedelfs (an unlock that lands on Messages)", () => {
  for (const on of [false, true]) {
    it(`Messages ${on ? "on" : "off"}: the page asks the worker for the reading, and the way to the switches waits for it`, () => {
      vi.useFakeTimers();
      const { container, root, reload, render } = draw({ on, conversations: [], requests: [] });
      // The way to the switches is there from the first draw, waiting: the list's own button while off, the head's on.
      const way = () => byTest(container, on ? "messages-seedelfs-open" : "messages-seedelfs-go");
      expect(way()).toHaveLength(1);
      expect(way()[0]!.getAttribute("disabled")).not.toBeNull();
      expect(way()[0]!.getAttribute("aria-busy")).toBe("true");
      // Off, the line that says to turn one on; never that the wallet holds none, which nothing has said yet.
      expect(byTest(container, "messages-seedelfs-off").map((e) => e.textContent)).toEqual(on ? [] : [expect.stringContaining("Turn on one of your Seedelfs to use Messages.")]);

      // A reading on its way usually lands within the first reads: none is asked for before then.
      ticks(SEEDELFS_ASK_AFTER - 1);
      expect(readingsAsked()).toBe(0);
      ticks(1);
      expect(readingsAsked()).toBe(1);
      // And again while none comes, at the same pace: the worker makes one at a time (`readSeedelfs`).
      ticks(SEEDELFS_ASK_AFTER * 3);
      expect(readingsAsked()).toBe(4);
      expect(reload.mock.calls.length).toBeGreaterThanOrEqual(SEEDELFS_ASK_AFTER * 4);

      // The reading lands: the wallet's Seedelf, its switch one press away, and nothing more asked.
      render({ on, conversations: [], requests: [], seedelfs: [{ name: SEEDELF, register: REGISTER, on }] });
      expect(way()[0]!.getAttribute("disabled")).toBeNull();
      expect(way()[0]!.getAttribute("aria-busy")).toBeNull();
      const before = { asked: readingsAsked(), reads: reload.mock.calls.length };
      ticks(SEEDELFS_ASK_AFTER * 3);
      expect({ asked: readingsAsked(), reads: reload.mock.calls.length }).toEqual(before);
      act(() => root.unmount());
    });
  }

  it("a wallet the reading finds no Seedelf in is told it needs one, with no button, and nothing more is asked", () => {
    vi.useFakeTimers();
    const { container, root, reload } = draw({ on: false, conversations: [], requests: [], seedelfs: [] });
    expect(byTest(container, "messages-seedelfs-off").map((e) => e.textContent)).toEqual(["You need a Seedelf of your own to use Messages."]);
    expect(byTest(container, "messages-seedelfs-go")).toHaveLength(0);
    expect(byTest(container, "messages-seedelfs-open")).toHaveLength(0);
    ticks(SEEDELFS_ASK_AFTER * 3);
    expect(readingsAsked()).toBe(0);
    expect(reload.mock.calls.length).toBe(1);
    act(() => root.unmount());
  });

  it("on a network Messages isn't open on, nothing is asked and no way to the switches shows", () => {
    // Mainnet, closed as 1.10.0 to 1.11.1 shipped it: the path a network a later release adds closed takes.
    closedHere.networks = ["mainnet"];
    try {
      vi.useFakeTimers();
      const { container, root } = draw({ on: false, conversations: [], requests: [] }, "mainnet");
      ticks(SEEDELFS_ASK_AFTER * 3);
      expect(readingsAsked()).toBe(0);
      expect(byTest(container, "messages-seedelfs-go")).toHaveLength(0);
      expect(byTest(container, "messages-seedelfs-open")).toHaveLength(0);
      act(() => root.unmount());
    } finally {
      closedHere.networks = [];
    }
  });
});
