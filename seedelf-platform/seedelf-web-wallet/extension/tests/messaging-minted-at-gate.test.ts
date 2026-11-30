// `mintedAt.<network>` is the one record Messages and the money flows both write: a mint's submit puts the register it
// minted under there (`rememberRegister`, mint.ts) and a Remove takes one out (`forgetRegisters`, withdraw.ts), through
// the plain store, at once; Messages lifts a removal's mark and adopts a pair in admitted calls, which wait at the gate
// while a lane runs or a tick is near. Each write is one read and one write of the record, after every write of it
// asked before (minted-by.ts `changeMintedAt`; chunk 54's *Before Messages opens on mainnet*, 56e), and Messages' is one
// admitted call: turned away between its read and its write, it writes nothing and reads again after the gate. Before
// 1.10.0's second review, Messages read the record, waited, then wrote back the copy from before the wait (the
// wallet-regressions lens's finding 1, the worker-rule lens's F5); after it, its read came after the gate but its write
// waited there too, so a lane or a tick's margin that began between the two, with a mint or a Remove sent in that
// moment, could still be written over (the merged diff's finding 3).
import { describe, expect, it } from "vitest";

import { MessagingService } from "../src/background/messaging";
import { clearRemoved, forgetRegisters, mintedAt, rememberRegister } from "../src/background/minted-by";
import type { Admit } from "../src/background/wallet";
import type { NetworkName } from "../src/networks";
import { fakeRelay } from "./fake-relay";
import { loadTestWasm, testBalances } from "./fakes";

const PASSWORD = "correct horse battery";
const A = { generator: "a".repeat(96), publicValue: "b".repeat(96) };
const NEW = { generator: "c".repeat(96), publicValue: "d".repeat(96) };
const turns = () => new Promise<void>((done) => setTimeout(done, 20));

/** What the test reaches of the service: its lanes' marks, and the admitted calls its own writes are made in. */
interface Inside {
  laneStart(network: NetworkName): void;
  laneEnd(network: NetworkName): void;
  admitted<T>(call: (admit: Admit) => Promise<T>): Promise<T>;
}

async function setup() {
  const t = testBalances();
  await t.wallet.create(loadTestWasm().generatePhrase(), PASSWORD);
  const relay = fakeRelay(t.clock);
  const messaging = new MessagingService({
    wasm: loadTestWasm(),
    wallet: t.wallet,
    store: t.store,
    local: t.local,
    session: t.session,
    preferences: t.preferences,
    relay: (n) => relay.client(n),
    ownSeedelfs: async () => undefined,
    seedelfRegister: async () => {
      throw new Error("none");
    },
    revealedRegisters: async () => () => undefined,
    networks: ["preprod", "mainnet"],
    now: () => t.clock.now,
    wait: async () => undefined,
  });
  return { t, inside: messaging as unknown as Inside };
}

describe("mintedAt: Messages' write, held at its gate, against a money flow's write made meanwhile", () => {
  it("keeps a mint's pair written while Messages waited", async () => {
    const { t, inside } = await setup();
    // A Seedelf removed here earlier: its mark, which the user's own turn-on in Messages lifts (`clearRemoved`).
    await forgetRegisters(t.store, "preprod", "5eed01");
    // A lane is running: Messages' calls wait at the gate.
    inside.laneStart("preprod");
    let lifted = false;
    const lifting = inside.admitted((admit) => clearRemoved(t.store, "preprod", "5eed01", admit)).then(() => (lifted = true));
    await turns();
    expect(lifted).toBe(false);
    // Meanwhile the user's mint is submitted, through the plain store.
    await rememberRegister(t.store, "preprod", "5eed02", NEW);
    expect(await mintedAt(t.store, "preprod")).toEqual({ "5eed01": [], "5eed02": [NEW] });
    // The lane ends, and Messages' write is made over what the mint left.
    inside.laneEnd("preprod");
    await lifting;
    const after = await mintedAt(t.store, "preprod");
    expect(after["5eed02"], "the mint's pair").toEqual([NEW]);
    expect(after["5eed01"], "the removal's mark, lifted").toBeUndefined();
  });

  it("keeps a Remove's mark written while Messages waited", async () => {
    const { t, inside } = await setup();
    await rememberRegister(t.store, "preprod", "5eed03", A);
    await forgetRegisters(t.store, "preprod", "5eed01");
    inside.laneStart("preprod");
    let lifted = false;
    const lifting = inside.admitted((admit) => clearRemoved(t.store, "preprod", "5eed01", admit)).then(() => (lifted = true));
    await turns();
    expect(lifted).toBe(false);
    // The user removes Seedelf 5eed03, through the plain store.
    await forgetRegisters(t.store, "preprod", "5eed03");
    expect(await mintedAt(t.store, "preprod")).toEqual({ "5eed01": [], "5eed03": [] });
    inside.laneEnd("preprod");
    await lifting;
    const after = await mintedAt(t.store, "preprod");
    expect(after["5eed03"], "the removed Seedelf takes no first messages").toEqual([]);
    expect(after["5eed01"], "the other removal's mark, lifted").toBeUndefined();
  });

  it("keeps a mint's pair written when a lane begins between Messages' read and its write", async () => {
    const { t, inside } = await setup();
    await forgetRegisters(t.store, "preprod", "5eed01");
    // A lane begins right after Messages' read of the record, before its write.
    const open = t.store.open.bind(t.store);
    let began = false;
    t.store.open = async <T>(name: Parameters<typeof open>[0], stored: unknown, admit?: Admit) => {
      const read = await open<T>(name, stored, admit);
      if (name === "mintedAt.preprod" && admit && !began) {
        began = true;
        inside.laneStart("preprod");
      }
      return read;
    };
    let lifted = false;
    const lifting = inside.admitted((admit) => clearRemoved(t.store, "preprod", "5eed01", admit)).then(() => (lifted = true));
    await turns();
    expect(began).toBe(true);
    expect(lifted).toBe(false);
    // The user's mint is submitted meanwhile, through the plain store, and isn't held up by Messages' wait.
    await rememberRegister(t.store, "preprod", "5eed02", NEW);
    expect(await mintedAt(t.store, "preprod")).toEqual({ "5eed01": [], "5eed02": [NEW] });
    inside.laneEnd("preprod");
    await lifting;
    const after = await mintedAt(t.store, "preprod");
    expect(after["5eed02"], "the mint's pair").toEqual([NEW]);
    expect(after["5eed01"], "the removal's mark, lifted").toBeUndefined();
  });

  it("keeps a mint's pair sent between Messages' read and its write, with no lane", async () => {
    const { t, inside } = await setup();
    await forgetRegisters(t.store, "preprod", "5eed01");
    // The mint's submit is sent right after Messages' read, and its own read and write get every turn they ask for
    // before Messages' write goes on.
    const open = t.store.open.bind(t.store);
    let minting: Promise<void> | undefined;
    t.store.open = async <T>(name: Parameters<typeof open>[0], stored: unknown, admit?: Admit) => {
      const read = await open<T>(name, stored, admit);
      if (name === "mintedAt.preprod" && admit && !minting) {
        minting = rememberRegister(t.store, "preprod", "5eed02", NEW);
        await turns();
      }
      return read;
    };
    await inside.admitted((admit) => clearRemoved(t.store, "preprod", "5eed01", admit));
    await minting;
    const after = await mintedAt(t.store, "preprod");
    expect(after["5eed02"], "the mint's pair").toEqual([NEW]);
    expect(after["5eed01"], "the removal's mark, lifted").toBeUndefined();
  });
});

describe("mintedAt: the money flows' own writes, sent together", () => {
  it("keep a mint's pair and a Remove's mark both", async () => {
    const { t } = await setup();
    await rememberRegister(t.store, "preprod", "5eed03", A);
    // Two windows: one sends a mint, the other a Remove of another Seedelf, in the same moment.
    await Promise.all([rememberRegister(t.store, "preprod", "5eed02", NEW), forgetRegisters(t.store, "preprod", "5eed03")]);
    expect(await mintedAt(t.store, "preprod")).toEqual({ "5eed02": [NEW], "5eed03": [] });
  });

  it("go on after one the browser refused", async () => {
    const { t } = await setup();
    const set = t.store.set.bind(t.store);
    let refused = 0;
    t.store.set = async (name, value, admit) => {
      if (name === "mintedAt.preprod" && refused++ === 0) throw new Error("QUOTA_BYTES quota exceeded");
      return set(name, value, admit);
    };
    const [first, second] = await Promise.allSettled([rememberRegister(t.store, "preprod", "5eed02", NEW), forgetRegisters(t.store, "preprod", "5eed03")]);
    expect(first.status).toBe("rejected");
    expect(second.status).toBe("fulfilled");
    expect(await mintedAt(t.store, "preprod")).toEqual({ "5eed03": [] });
  });
});
