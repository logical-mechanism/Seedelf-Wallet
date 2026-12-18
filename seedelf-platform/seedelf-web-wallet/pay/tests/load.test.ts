import { describe, expect, it } from "vitest";
import { NotLoaded, once } from "../src/lib/load";

// Kept, a failed load failed every later Connect until a reload, and the wallet was named for it.
describe("a file of the page's", () => {
  it("is loaded once while that holds, and again after a load that failed", async () => {
    let calls = 0;
    const load = once(async () => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return calls;
    });
    await expect(load()).rejects.toBeInstanceOf(NotLoaded);
    await expect(load()).resolves.toBe(2);
    await expect(load()).resolves.toBe(2);
    expect(calls).toBe(2);
  });

  it("is one load for calls made together", async () => {
    let calls = 0;
    const load = once(async () => ++calls);
    expect(await Promise.all([load(), load(), load()])).toEqual([1, 1, 1]);
  });
});
