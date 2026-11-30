// Seedelf Messaging's gates (chunk 56's 56c; joint-security.md §4.4): what the spending side alone decides about
// Messages, from the screens' presses, and never from anything Messages' worker asks. A worker is the side a flaw in
// Messages would hand an attacker, so none of these can be set by one:
//
// - a network's switch: the settings' own (preferences.ts), written at the user's press, and by the server only where
//   the worker's echo of that press agrees (`pressSwitch`, `echo`);
// - which Seedelfs are turned on, each at its register (`gateTurnedOn.<network>`, sealed): what a certificate is made
//   for (messaging-server.ts `certify`), and nothing else;
// - a network's owed withdrawals (`gateOwed.<network>`, a mark with no key, so a lock never loses one): set by a switch's
//   turn-off, a Seedelf's turn-off and its removal, cleared when that network's worker says its queue is empty, which
//   can only lessen what crosses.
//
// Each is named outside Messages' families (messaging-channel.ts `isMessagesRecord`), so no request reaches it. They
// decide whether a network's messaging key crosses to its worker (`mayCross`), and what's certified.
//
// What 1.10.x's Messages kept of them, in its own records, is adopted once (`migrate`), before any worker has run:
// those records predate the split, so they're the wallet's own. Nothing a worker writes after is ever read here.

import type { NetworkName } from "../networks";
import type { RegisterHex } from "./chain";
import { isRegisterHex } from "./messaging-channel";
import type { PreferencesService } from "./preferences";
import { PRIVATE_PREFIX, type PrivateStore, type RecordName, UnreadableRecordError } from "./private-store";
import type { Area } from "./storage";
import type { Admit } from "./wallet";

/** A Seedelf at a register: its asset name (hex) and the register its UTxO holds. */
export interface SeedelfPair {
  name: string;
  register: RegisterHex;
}

/** The Seedelfs the user turned on, on `network`: a sealed record of the spending side's own. */
export const turnedOnRecord = (network: NetworkName) => `gateTurnedOn.${network}` as const satisfies RecordName;

/** The mark that `network`'s withdrawals are owed (not sealed): its messaging key crosses with the switch off. */
export const owedKey = (network: NetworkName) => `${PRIVATE_PREFIX}gateOwed.${network}`;

/** The mark that the gates adopted, once, what 1.10.x's Messages kept (`migrate`). */
export const MIGRATED_KEY = `${PRIVATE_PREFIX}gateMigrated`;

/** 1.10.x's Messages records the migration reads, once: its inbox (sealed) and its withdrawals' mark (not sealed). */
const LEGACY_INBOX = (network: NetworkName): RecordName => `messaging.${network}`;
const LEGACY_WITHDRAW = (network: NetworkName) => `${PRIVATE_PREFIX}messagingWithdraw.${network}`;

const NETWORK_NAMES: readonly NetworkName[] = ["preprod", "mainnet"];

/** The turn-ons' record as stored. */
interface StoredTurnedOn {
  v: 1;
  pairs: SeedelfPair[];
}

/** A Seedelf's asset name, as the channel reads one: hex, a whole number of bytes, at most 64. */
const isName = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{2,128}$/.test(v) && v.length % 2 === 0;
const isPair = (v: unknown): v is SeedelfPair =>
  !!v && typeof v === "object" && isName((v as SeedelfPair).name) && isRegisterHex((v as SeedelfPair).register);

/** Whether `a` and `b` are one Seedelf at one register. */
export const samePair = (a: SeedelfPair, b: SeedelfPair) =>
  a.name === b.name && a.register.generator === b.register.generator && a.register.publicValue === b.register.publicValue;

/** `pair` with its register's two points alone, as a turn-on keeps it. */
const bare = (pair: SeedelfPair): SeedelfPair => ({
  name: pair.name,
  register: { generator: pair.register.generator, publicValue: pair.register.publicValue },
});

/** The valid pairs of a turn-ons record's text: none for text that doesn't read as one. */
function pairsOf(text: string | undefined): SeedelfPair[] {
  if (text === undefined) return [];
  try {
    const stored = JSON.parse(text) as Partial<StoredTurnedOn>;
    return Array.isArray(stored?.pairs) ? stored.pairs.filter(isPair).map(bare) : [];
  } catch {
    return [];
  }
}

export interface GatesDeps {
  store: PrivateStore;
  /** chrome.storage.local: the owed marks and the migration's, which need no key. */
  local: Area;
  /** The switches as the settings read them (a closed network's off), and their write. */
  preferences: Pick<PreferencesService, "get" | "set" | "messagingOpen">;
}

export class MessagingGates {
  /**
   * Each network's switch as the user just pressed it, until its worker's echo writes it (`echo`): in memory alone. The
   * worker's `switch` reads the switch before it writes it, to tell a turn-on from off, so the press isn't written first.
   */
  private readonly pressed = new Map<NetworkName, boolean>();
  /** Each network's turn-ons' writes, one after the other: two quick presses never write over each other. */
  private readonly writes = new Map<NetworkName, Promise<unknown>>();

  constructor(private readonly deps: GatesDeps) {}

  /**
   * The Seedelfs turned on on `network`, each at its register. A record that won't open holds none: nothing is
   * certified for it, and the user's next press writes it again. `admit`: the unseal's own check (`Wallet.withStoreKey`).
   */
  async turnedOn(network: NetworkName, admit?: Admit): Promise<SeedelfPair[]> {
    return (await this.turnedOnAt(network, admit)).pairs;
  }

  /**
   * `turnedOn`, with the nonce the record was sealed under (undefined for none, or one that won't open): a certificate
   * is made only in a turn where the record is still that write (messaging-server.ts `certify`).
   */
  async turnedOnAt(network: NetworkName, admit?: Admit): Promise<{ pairs: SeedelfPair[]; nonce?: string }> {
    try {
      const read = await this.deps.store.getText(turnedOnRecord(network), admit);
      return read ? { pairs: pairsOf(read.text), nonce: read.nonce } : { pairs: [] };
    } catch (e) {
      if (e instanceof UnreadableRecordError) return { pairs: [] };
      throw e;
    }
  }

  /**
   * Turns the Seedelf `name` at `register` on or off, at the user's press, before it's forwarded to the worker. Off, the
   * withdrawals are marked owed first (where Messages is open on the network, as Messages marks its own), so a lock after
   * the mark keeps the intent; a removal of the Seedelf is its turn-off. A record that won't open starts again from this
   * press: the turn-ons it held read as off, and nothing is certified for them.
   */
  async turn(network: NetworkName, name: string, register: RegisterHex, on: boolean): Promise<void> {
    const pair = { name, register: { generator: register?.generator, publicValue: register?.publicValue } };
    if (!isPair(pair)) throw new Error("Not a Seedelf at a register");
    if (!on && this.deps.preferences.messagingOpen(network)) await this.markOwed(network);
    await this.chained(network, async () => {
      const kept = (await this.turnedOn(network)).filter((p) => !samePair(p, pair));
      const pairs = on ? [...kept, bare(pair)] : kept;
      if (pairs.length) await this.deps.store.set(turnedOnRecord(network), { v: 1, pairs } satisfies StoredTurnedOn);
      else await this.deps.store.remove(turnedOnRecord(network));
    });
  }

  /** Every Seedelf of `network` turned off: the switch turned on from off, where every Seedelf starts off. */
  async clearTurnedOn(network: NetworkName): Promise<void> {
    await this.chained(network, () => this.deps.store.remove(turnedOnRecord(network)));
  }

  /** Whether `network`'s withdrawals are owed. No key needed. */
  async owed(network: NetworkName): Promise<boolean> {
    const mark = await this.deps.local.get<unknown>(owedKey(network));
    return mark !== undefined && mark !== null;
  }

  /** Marks `network`'s withdrawals owed: a random value, which says only that something may wait. */
  async markOwed(network: NetworkName): Promise<void> {
    const draw = new Uint8Array(8);
    crypto.getRandomValues(draw);
    await this.deps.local.set(owedKey(network), { id: Array.from(draw, (b) => b.toString(16).padStart(2, "0")).join("") });
  }

  /** `network`'s withdrawals all posted, as its worker says: the mark goes, which only lessens what crosses. */
  async clearOwed(network: NetworkName): Promise<void> {
    await this.deps.local.remove(owedKey(network));
  }

  /**
   * The user's press of `network`'s switch, before it's forwarded to the worker, whose `switch` reads the switch as
   * written to tell a turn-on from off, then echoes its write (`echo`), which writes it. What must go first is done
   * here: on from off, every Seedelf turned off (every Seedelf starts off), before the press is noted, so nothing reads
   * the switch on with turn-ons from before; off, the withdrawals marked owed. An on of a network Messages isn't open on
   * notes nothing: the worker refuses it.
   */
  async pressSwitch(network: NetworkName, on: boolean): Promise<void> {
    const open = this.deps.preferences.messagingOpen(network);
    if (on) {
      if (!open) return;
      // From off as the user last saw it: a press of on still waiting for its echo is the switch on.
      if (!(await this.switchOn(network))) await this.clearTurnedOn(network);
      this.pressed.set(network, true);
    } else {
      if (open) await this.markOwed(network);
      this.pressed.set(network, false);
    }
  }

  /** `network`'s press still waiting for its worker's echo, if there is one. */
  pendingPress(network: NetworkName): boolean | undefined {
    return this.pressed.get(network);
  }

  /** Forgets the presses still waiting (one network's, or all): a life that ended before its worker echoed them. */
  forgetPress(network?: NetworkName): void {
    if (network) this.pressed.delete(network);
    else this.pressed.clear();
  }

  /**
   * The worker's write of `network`'s switch (its `preferences.set`), taken only where it says what the user pressed:
   * a press waiting with that value is written now, and goes; with none, a write of what's already written changes
   * nothing. Anything else is refused (false), and nothing is written: a worker never sets a switch.
   */
  async echo(network: NetworkName, on: boolean): Promise<boolean> {
    if (this.pressed.get(network) === on) {
      await this.deps.preferences.set({ messaging: { [network]: on } as never });
      // Only that press: one made meanwhile waits for its own echo.
      if (this.pressed.get(network) === on) this.pressed.delete(network);
      return true;
    }
    return (await this.deps.preferences.get()).messaging[network] === on;
  }

  /** `network`'s switch as the user last pressed it: a press waiting for its echo, else as written (a closed network's off). */
  async switchOn(network: NetworkName): Promise<boolean> {
    const pressed = this.pressed.get(network);
    if (pressed !== undefined) return pressed && this.deps.preferences.messagingOpen(network);
    return (await this.deps.preferences.get()).messaging[network];
  }

  /**
   * Whether `network`'s messaging key may cross to its worker (joint-security.md §4.4): its switch on as written, or
   * pressed on and waiting for its echo, or its withdrawals owed. No key needed.
   */
  async mayCross(network: NetworkName): Promise<boolean> {
    if ((await this.deps.preferences.get()).messaging[network]) return true;
    if (this.pressed.get(network) === true && this.deps.preferences.messagingOpen(network)) return true;
    return this.owed(network);
  }

  /**
   * Once, before any of Messages' documents starts: the gates adopted from what 1.10.x's Messages kept, which predates
   * the split and so is the wallet's own. Each network's inbox (`messaging.<network>`): its turned-on pairs (`answerAt`,
   * `on: true`). Each network's withdrawals' mark (`messagingWithdraw.<network>`): there, and the network's withdrawals
   * are owed. A record that won't open, or a read that fails, adopts nothing. Then the marker is written, whatever
   * happened, so this never runs once a worker could have written those records; it throws only where the marker
   * couldn't be read or written, and then no document may start.
   */
  async migrate(): Promise<void> {
    if ((await this.deps.local.get<unknown>(MIGRATED_KEY)) !== undefined) return;
    try {
      for (const network of NETWORK_NAMES) {
        await this.adoptTurnOns(network).catch(() => undefined);
        await this.adoptOwed(network).catch(() => undefined);
      }
    } finally {
      await this.deps.local.set(MIGRATED_KEY, { v: 1 });
    }
  }

  /** 1.10.x's turned-on pairs on `network`, beside any the gates hold already. */
  private async adoptTurnOns(network: NetworkName): Promise<void> {
    const inbox = await this.deps.store.get<{ answerAt?: unknown }>(LEGACY_INBOX(network));
    const choices = Array.isArray(inbox?.answerAt) ? (inbox.answerAt as unknown[]) : [];
    const on = choices.filter((c): c is SeedelfPair & { on: true } => isPair(c) && (c as { on?: unknown }).on === true).map(bare);
    if (!on.length) return;
    await this.chained(network, async () => {
      const kept = await this.turnedOn(network);
      const pairs = [...kept, ...on.filter((p) => !kept.some((k) => samePair(k, p)))];
      await this.deps.store.set(turnedOnRecord(network), { v: 1, pairs } satisfies StoredTurnedOn);
    });
  }

  /** 1.10.x's withdrawals' mark on `network`: there, and they're owed. */
  private async adoptOwed(network: NetworkName): Promise<void> {
    const mark = await this.deps.local.get<unknown>(LEGACY_WITHDRAW(network));
    if (mark !== undefined && mark !== null) await this.markOwed(network);
  }

  /** Runs `task` after `network`'s turn-ons' writes before it. */
  private chained<T>(network: NetworkName, task: () => Promise<T>): Promise<T> {
    const run = (this.writes.get(network) ?? Promise.resolve()).catch(() => undefined).then(task);
    this.writes.set(network, run.catch(() => undefined));
    return run;
  }
}
