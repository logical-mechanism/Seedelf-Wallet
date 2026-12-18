// The page's own files that load after it: its WebAssembly (lib/wasm.ts) and
// the token registry's decimals (lib/decimals.ts), each fetched at Connect.

/** One of the page's own files didn't load. */
export class NotLoaded extends Error {}

/**
 * A file of the page's, loaded once: `load`'s promise is kept only while it holds. A load that failed (a moment
 * offline, the host answering an error) is tried again by the next call, as the wallet's own loader does
 * (background/wasm.ts); kept, every later Connect failed until a reload, and the wallet was named for it.
 */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () =>
    (kept ??= load().catch((e: unknown) => {
      kept = undefined;
      throw new NotLoaded(e instanceof Error ? e.message : String(e));
    }));
}
