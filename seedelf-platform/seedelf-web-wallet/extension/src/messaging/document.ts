// The offscreen document's relay (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages' own context*).
// The document is the spending side's, not Messages': Chrome gives it chrome.runtime, which is enough to be served as a
// wallet page, so it runs this relay and nothing else, under rules tests hold (tests/messaging-document.test.ts):
// - no imports, and no code but this;
// - no chrome.runtime listener of any kind;
// - no frame, tab or window it opens;
// - every message passed on as it came. It reads a message's kind and network, to route it, and a key's buffer, to
//   transfer it rather than copy it, and nothing else: it never spreads, merges or interprets what it passes.
//
// It starts Messages' workers, one a network, ends one, and passes messages between them and the service worker: from
// the service worker by its Client's postMessage, to it by the registration's active.postMessage, which starts a
// stopped one. Messages' workers reach nothing but this document.

const NETWORKS = ["preprod", "mainnet"];
const WORKER = "messaging-worker.js";
const workers = new Map<string, Worker>();

/** To the service worker, as it came from a worker. */
async function toService(data: unknown): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  registration.active?.postMessage(data);
}

/** A key's buffer, which crosses transferred, never copied, so no heap but the receiver's keeps it. */
function keyOf(message: unknown): ArrayBuffer | undefined {
  const key = message && typeof message === "object" ? (message as { key?: unknown }).key : undefined;
  return key instanceof ArrayBuffer ? key : undefined;
}

navigator.serviceWorker.onmessage = (event: MessageEvent<unknown>) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;
  const { kind, network } = message as { kind?: unknown; network?: unknown };
  if (typeof network !== "string" || !NETWORKS.includes(network)) return;
  if (kind === "worker") {
    if (workers.has(network)) return;
    const worker = new Worker(WORKER, { type: "module", name: network });
    worker.onmessage = (from: MessageEvent<unknown>) => void toService(from.data);
    workers.set(network, worker);
  } else if (kind === "end") {
    workers.get(network)?.terminate();
    workers.delete(network);
  } else if (kind === "pass") {
    const inner = (message as { message?: unknown }).message;
    const key = keyOf(inner);
    const worker = workers.get(network);
    if (!worker) {
      // No worker to take it: a key that came with it is zeroed here.
      if (key) new Uint8Array(key).fill(0);
      return;
    }
    worker.postMessage(inner, key ? [key] : []);
  }
};
