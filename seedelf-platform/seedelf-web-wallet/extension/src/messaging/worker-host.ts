// Messages' own worker's logic (chunk 56's 56c; joint-security.md §4.4, architecture.md's *Messages' own context*): one a
// network, started by the offscreen document, with an instance of its own of the module and that network's messaging
// key alone, made from the 32 bytes the spending side hands over. It runs `MessagingService` on requests to the
// spending side (messaging-remote.ts), and reaches nothing but its document: a dedicated worker has no `chrome` and no
// `navigator.serviceWorker`.
//
// What it answers: the calls the spending side's proxy forwards, the answers to its own requests, a key handed later,
// and a lock's wipe. Each carries the life's token, and one of another life is never acted on.

import type * as Wasm from "@seedelf/wasm";

import { setLanguage, t } from "../i18n";
import { isSupportedLanguage } from "../i18n/translations";
import { enabledNetworks, relayOrigin, type NetworkName } from "../networks";
import { MessagingService } from "../background/messaging";
import { SERVICE_METHODS, type FromWorker, type ToWorker, type LifeToken } from "../background/messaging-channel";
import { Channel, remoteDeps, toCrossed } from "../background/messaging-remote";
import { isTrap, loadWasm, renewWasm } from "../background/wasm";
import { stackScrub } from "../background/wallet";

/**
 * Messages' worker as a function of where it posts: what worker.ts runs on its own global, and what a test runs in
 * process, as a document would, the proxy's posts passed straight to it and its posts back to the proxy. Its answer is
 * the receiver for every message the document passes on.
 */
export function workerHost(
  post: (message: FromWorker, transfer?: Transferable[]) => void,
  {
    load = loadWasm,
    renew = renewWasm,
  }: {
    /** The module, wasm.ts's own instance by default; a test's, in process. */
    load?: () => Promise<typeof Wasm>;
    /** A lock's replacement of the instance and zeroing of its memory (wasm.ts `renewWasm`). */
    renew?: () => void;
  } = {},
): (data: unknown) => Promise<void> {
  interface Life {
    token: LifeToken;
    network: NetworkName;
    wasm: typeof Wasm;
    channel: Channel;
    service: MessagingService;
    key: Wasm.MessagingKey | undefined;
  }

  let life: Life | undefined;
  /** Set by a lock's wipe or a trap: nothing more is done in this life. */
  let ending = false;
  /**
   * Done once the start has run, its module loaded or not: every other message waits for it, so a call posted right
   * after the start isn't dropped while the module loads.
   */
  let begin: () => void = () => undefined;
  const begun = new Promise<void>((resolve) => (begin = resolve));

  async function handle(data: unknown): Promise<void> {
    if (!data || typeof data !== "object") return;
    const message = data as ToWorker;
    if (message.kind === "start") return start(message);
    await begun;
    switch (message.kind) {
      case "key":
        if (life && message.token === life.token && !ending) takeKey(life, message.key);
        else zero(message.key);
        return;
      case "call":
        return call(message);
      case "answer":
        life?.channel.answered(message.token, message.id, message.ok, "value" in message ? message.value : undefined, "error" in message ? message.error : undefined);
        return;
      case "wipe":
        return wipe(message.token);
    }
  }

  /** The life's start: its module loaded, its key made where the bytes came with it, its service built. Once a worker. */
  async function start(message: Extract<ToWorker, { kind: "start" }>): Promise<void> {
    if (life || ending) {
      zero(message.key);
      return;
    }
    try {
      await begin_(message);
    } finally {
      begin();
    }
  }

  async function begin_(message: Extract<ToWorker, { kind: "start" }>): Promise<void> {
    let wasm: typeof Wasm;
    try {
      wasm = await load();
    } catch {
      // No module, no life: said as a trap is, so the spending side ends this worker and starts another later.
      zero(message.key);
      ending = true;
      post({ kind: "trapped", token: message.token, network: message.network });
      return;
    }
    const { token, network } = message;
    const channel = new Channel(post, token, network);
    const at = { token, network, wasm, channel, key: undefined } as Life;
    at.service = new MessagingService(
      remoteDeps(
        channel,
        {
          wasm,
          network,
          unlockedAt: message.unlockedAt,
          key: () => at.key,
          networks: enabledNetworks(__MAINNET_ENABLED__),
          relayOrigin: relayOrigin(network, __DATA_ORIGIN__),
        },
        () => trapped(),
      ),
    );
    life = at;
    if (message.key) takeKey(at, message.key);
    post({ kind: "ready", token, network });
  }

  /**
   * The network's messaging key from its 32 bytes: `fromBytes` zeroes them where they lie, the transferred buffer
   * itself, and the stack is scrubbed after, as after any derivation. A key already held keeps: the bytes are zeroed.
   */
  function takeKey(at: Life, buffer: ArrayBuffer): void {
    const bytes = new Uint8Array(buffer);
    try {
      if (!at.key) at.key = at.wasm.MessagingKey.fromBytes(bytes, at.network);
    } finally {
      bytes.fill(0);
      stackScrub(at.wasm)();
    }
  }

  const zero = (buffer: ArrayBuffer | undefined) => {
    if (buffer) new Uint8Array(buffer).fill(0);
  };

  /** A call the proxy forwarded: one of the service's public methods alone, in the wallet's language. */
  async function call(message: Extract<ToWorker, { kind: "call" }>): Promise<void> {
    const at = life;
    if (!at || message.token !== at.token) return;
    const result = (ok: boolean, value?: unknown, error?: unknown) =>
      ok
        ? post({ kind: "result", token: at.token, network: at.network, id: message.id, ok: true, value })
        : post({ kind: "result", token: at.token, network: at.network, id: message.id, ok: false, error: toCrossed(error) });
    if (ending) return result(false, undefined, new Error(t("worker.wallet.locked")));
    if (!(SERVICE_METHODS as readonly string[]).includes(message.method) || !Array.isArray(message.args)) {
      return result(false, undefined, new Error("not a call Messages' worker takes"));
    }
    if (isSupportedLanguage(message.language)) await setLanguage(message.language);
    try {
      const method = (at.service as unknown as Record<string, (...args: unknown[]) => unknown>)[message.method]!;
      result(true, await method.apply(at.service, message.args));
    } catch (e) {
      if (isTrap(e)) trapped();
      result(false, undefined, e);
    }
  }

  /** Its WebAssembly trapped: nothing more is done, and the spending side ends this worker alone (the wallet stays unlocked). */
  function trapped(): void {
    const at = life;
    if (!at || ending) return;
    ending = true;
    at.channel.close();
    post({ kind: "trapped", token: at.token, network: at.network });
  }

  /**
   * A lock: the key freed, where its object kept it overwritten (the module's `Wiped`), the stack scrubbed, and the
   * instance replaced and its whole memory zeroed (wasm.ts `renewWasm`), then said. The document is closed after, said
   * or not, and this worker with it.
   */
  function wipe(token: unknown): void {
    const at = life;
    if (!at || token !== at.token) return;
    ending = true;
    at.channel.close();
    try {
      at.key?.free();
    } catch {
      // An instance that trapped refuses it: its memory goes below all the same.
    }
    at.key = undefined;
    try {
      stackScrub(at.wasm)();
    } catch {
      // As above.
    }
    try {
      renew();
    } catch {
      // The instance stays, scrubbed, and the document's close takes the worker with it.
    }
    post({ kind: "wiped", token: at.token, network: at.network });
  }

  return (data: unknown) => handle(data).catch(() => undefined);
}
