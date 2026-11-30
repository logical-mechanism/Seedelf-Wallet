// Messages' own worker (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages' own context*): one a
// network, started by the offscreen document. Its logic is worker-host.ts's; this shell gives it the worker's own
// global to post to and receive from. A dedicated worker has no `chrome` and no `navigator.serviceWorker`: it reaches
// nothing but its document.

/// <reference lib="webworker" />

import { workerHost } from "./worker-host";

declare const self: DedicatedWorkerGlobalScope;

const receive = workerHost((message, transfer = []) => self.postMessage(message, transfer));
self.onmessage = (event: MessageEvent<unknown>) => void receive(event.data);
