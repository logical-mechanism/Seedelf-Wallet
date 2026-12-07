// A read of the list on its way when the copy is sent back to the list's start (the merged fixes' review of the AI pass
// before mainnet). A certificate's post answered `already` with bytes the copy doesn't hold has the copy read again
// from the list's start, kept as it is (`settledEntry`), every certificate it holds counted as not met again yet
// (`stale`). A post's lane runs beside a read's, and a read that began after the old cursor could end after that:
// it put the cursor back at the list's end, called the copy whole, and dropped every certificate the copy held as
// `stale`, each of them still listed. The wallet then took every listed Seedelf for one that takes no messages, and
// a Seedelf of its own turned off meanwhile kept its certificate on the list with no withdrawal owed. A restart made
// under a read now stands when that read ends (`listRestarts`, `listNow`).
import { describe, expect, it } from "vitest";

import type { NetworkName } from "../src/networks";
import { ALICE_SEEDELF, another, BOB_SEEDELF, listed, pair, turns } from "./messaging-harness";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

type Copy = { certificates: Map<string, string>; cursor?: string; behind: boolean; stale: number };

describe("a list read on its way while a post's answer restarts the copy from the list's start", { timeout: 120_000 }, () => {
  it("keeps every certificate still on the list", async () => {
    const { relay, directory, alice } = await pair();
    expect(relay.certificatesIn("preprod").some((c) => c.includes(BOB_SEEDELF))).toBe(true);
    const lists = (alice.messaging as unknown as { lists: Map<NetworkName, Copy> }).lists;

    // A second Seedelf of Alice's, in her view (as messaging-switch-off-sweep.test.ts's bobWithTwo).
    const name2 = ALICE_SEEDELF + "02";
    const register2 = await another(alice);
    alice.own.push({ name: name2, register: register2 });
    directory.set(name2, register2);

    // Hold the next certificate post, and later one read of the list, at the relay's door.
    const real = relay.fetch.bind(relay);
    const postGate = deferred();
    const getGate = deferred();
    const postHeld = deferred();
    const getHeld = deferred();
    let holdPost = true;
    let holdGet = false;
    relay.fetch = async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (holdPost && init.method === "POST" && path.endsWith("/certificates")) {
        holdPost = false;
        postHeld.resolve();
        await postGate.promise;
      } else if (holdGet && init.method === "GET" && path.endsWith("/certificates")) {
        holdGet = false;
        getHeld.resolve();
        await getGate.promise;
      }
      return real(url, init);
    };

    // Alice turns the second Seedelf on: its press reads the list, then posts its certificate (held here).
    const pressing = alice.messaging.answerAt("preprod", name2, register2, true);
    await postHeld.promise;
    // Meanwhile another browser of the phrase lists that Seedelf with its own bytes: the relay will answer `already`
    // with their digest, which Alice's copy doesn't hold.
    await listed(relay, alice, name2, register2);
    // And a read of the list starts (a first message's press, a check's, a sync's): its page held.
    holdGet = true;
    const reading = (alice.messaging as unknown as { readList(n: NetworkName): Promise<unknown> }).readList("preprod");
    await getHeld.promise;

    // The post's answer lands: `settledEntry` deletes the cursor, sets `behind` (and, with this change, counts the
    // copy `stale`), to read the list again from its start for the bytes the relay named.
    expect(lists.get("preprod")!.cursor).toBeDefined();
    postGate.resolve();
    for (let i = 0; i < 400 && lists.get("preprod")?.cursor !== undefined; i++) await turns(1);
    expect(lists.get("preprod")!.cursor).toBeUndefined();
    expect(lists.get("preprod")!.behind).toBe(true);

    // The held read's page lands after it.
    getGate.resolve();
    await reading;
    await pressing.catch(() => undefined);
    await alice.messaging.whenIdle();

    // Bob is still listed on the relay.
    expect(relay.certificatesIn("preprod").some((c) => c.includes(BOB_SEEDELF))).toBe(true);
    // Alice's copy holds his certificate, or at least still owes the read from the list's start that finds it again.
    const copy = lists.get("preprod")!;
    const copyHoldsBob = [...copy.certificates.values()].some((c) => c.includes(BOB_SEEDELF));
    const readFromStartOwed = copy.cursor === undefined && copy.behind;
    expect(copyHoldsBob || readFromStartOwed).toBe(true);
    // So Alice can write to Bob.
    await expect(alice.messaging.start("preprod", BOB_SEEDELF, "hello again")).resolves.toEqual(expect.any(String));
  });
});
