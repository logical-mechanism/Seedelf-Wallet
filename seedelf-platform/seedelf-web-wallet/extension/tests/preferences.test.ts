// The settings, ADA's price, and ADA Handles among a balance's tokens.
import { describe, expect, it } from "vitest";

import { PreferencesService } from "../src/background/preferences";
import { LOCAL_PRICES, PRICE_TTL_MS, PriceService, SESSION_PRICES } from "../src/background/prices";
import { ADA_HANDLE_POLICY, handleOf, handlesIn } from "../src/shared/handles";
import { DEFAULT_PREFERENCES } from "../src/shared/preferences";
import { fakeCoinGecko, memoryArea } from "./fakes";

const hex = (text: string) => Buffer.from(text).toString("hex");

describe("preferences", () => {
  it("start from the defaults, and take only values they may", async () => {
    const prefs = new PreferencesService(memoryArea());
    expect(await prefs.get()).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES).toEqual({
      spendRewards: true,
      hideBalances: false,
      lockAfterMinutes: 15,
      currency: "usd",
      // Sites can't see the wallet until the user turns the connector on.
      dappConnector: false,
      // A site's signature needs the password until the user says otherwise.
      dappPassword: true,
      dappAccount: 0,
      // A session's spare ADA comes back through Lovejoin, fanned out two waves deep, and each box waits 1 to 6 hours.
      lovejoinReturns: true,
      // With them, a session's 5 ₳ collateral into a pool of 5 ₳ boxes, where one is shown (the owner, 2026-10-22).
      lovejoinCollateral: true,
      lovejoinDepth: 2,
      lovejoinDelay: "1-6",
      // Three boxes a mix; four is the option (chunk 34's D3).
      lovejoinWidth: 3,
      // Mainnet reads the wallet's own data layer first, where the build has one (chunk 26b).
      koiosOnly: false,
      // Private spends put up giveme.my's collateral until the user chooses the account's (chunk 58).
      privateCollateral: "giveme",
      // Seedelf Messaging off on both networks until the user turns one on (chunk 54's call 9).
      messaging: { preprod: false, mainnet: false },
    });

    expect(await prefs.set({ hideBalances: true, lockAfterMinutes: 60, currency: "eur" })).toEqual({
      spendRewards: true,
      hideBalances: true,
      lockAfterMinutes: 60,
      currency: "eur",
      dappConnector: false,
      dappPassword: true,
      dappAccount: 0,
      lovejoinReturns: true,
      lovejoinCollateral: true,
      lovejoinDepth: 2,
      lovejoinDelay: "1-6",
      lovejoinWidth: 3,
      koiosOnly: false,
      privateCollateral: "giveme",
      messaging: { preprod: false, mainnet: false },
    });
    expect(await prefs.lockAfterMs()).toBe(60 * 60_000);

    // Messages' switches: one network's at a time, the other kept, and only ever a boolean. Both networks are open
    // since 1.11.2 (networks.ts `MESSAGING_NETWORKS`; messaging-open.test.ts has a closed one's).
    await prefs.set({ messaging: { preprod: true } as never });
    expect((await prefs.get()).messaging).toEqual({ preprod: true, mainnet: false });
    await prefs.set({ messaging: { mainnet: true } as never });
    expect((await prefs.get()).messaging).toEqual({ preprod: true, mainnet: true });
    await prefs.set({ messaging: { preprod: "yes", mainnet: false } as never });
    expect((await prefs.get()).messaging).toEqual({ preprod: true, mainnet: false });
    await prefs.set({ messaging: { preprod: false } as never });
    expect((await prefs.get()).messaging).toEqual({ preprod: false, mainnet: false });

    // Nothing it can't be: 7 minutes, a currency the wallet doesn't offer, a string for a switch.
    await prefs.set({ lockAfterMinutes: 7 as never, currency: "xyz" as never, hideBalances: "yes" as never });
    expect(await prefs.get()).toMatchObject({ hideBalances: true, lockAfterMinutes: 60, currency: "eur" });
    await prefs.set({ currency: "off" });
    expect((await prefs.get()).currency).toBe("off");
    await prefs.set({ dappConnector: "on" as never });
    expect((await prefs.get()).dappConnector).toBe(false);
    await prefs.set({ dappConnector: true });
    expect((await prefs.get()).dappConnector).toBe(true);
    await prefs.set({ lovejoinCollateral: "off" as never });
    expect((await prefs.get()).lovejoinCollateral).toBe(true);
    await prefs.set({ lovejoinCollateral: false });
    expect((await prefs.get()).lovejoinCollateral).toBe(false);
    // Four boxes a mix, or three, and nothing else (chunk 34's D3).
    await prefs.set({ lovejoinWidth: 5 as never });
    expect((await prefs.get()).lovejoinWidth).toBe(3);
    await prefs.set({ lovejoinWidth: 4 });
    expect((await prefs.get()).lovejoinWidth).toBe(4);
    await prefs.set({ lovejoinWidth: "3" as never });
    expect((await prefs.get()).lovejoinWidth).toBe(4);
    await prefs.set({ dappPassword: "no" as never });
    expect((await prefs.get()).dappPassword).toBe(true);
    await prefs.set({ dappPassword: false });
    expect((await prefs.get()).dappPassword).toBe(false);
    // Lovejoin: 1 to 3 waves, and only the offered waits.
    await prefs.set({ lovejoinDepth: 4 as never, lovejoinDelay: "1-2" as never });
    expect(await prefs.get()).toMatchObject({ lovejoinDepth: 2, lovejoinDelay: "1-6" });
    await prefs.set({ lovejoinDepth: 3, lovejoinDelay: "6-24" });
    expect(await prefs.get()).toMatchObject({ lovejoinDepth: 3, lovejoinDelay: "6-24" });
    // Returns through Lovejoin: a switch, turned off only by false (privacy review §4.1).
    await prefs.set({ lovejoinReturns: "off" as never });
    expect((await prefs.get()).lovejoinReturns).toBe(true);
    await prefs.set({ lovejoinReturns: false });
    expect((await prefs.get()).lovejoinReturns).toBe(false);
    // Koios only: a switch, turned on only by true.
    await prefs.set({ koiosOnly: "yes" as never });
    expect((await prefs.get()).koiosOnly).toBe(false);
    await prefs.set({ koiosOnly: true });
    expect((await prefs.get()).koiosOnly).toBe(true);
  });

  // Chunk 51, t1i#17: an account index past 2^31 - 1 can't be hardened, so it's no account. The account picker has
  // accounts.ts's bound too; the dApp account Settings sets has this one alone.
  it("take a dApp account only within the hardened range, and read one kept past it as the default", async () => {
    const local = memoryArea();
    const prefs = new PreferencesService(local);
    await prefs.set({ dappAccount: 5 });
    await prefs.set({ dappAccount: 0x8000_0000 });
    expect((await prefs.get()).dappAccount).toBe(5);
    await prefs.set({ dappAccount: 0x7fff_ffff });
    expect((await prefs.get()).dappAccount).toBe(0x7fff_ffff);
    await local.set("seedelf.preferences", { dappAccount: 0x8000_0000 });
    expect((await prefs.get()).dappAccount).toBe(DEFAULT_PREFERENCES.dappAccount);
  });

  it("read a kept value that's no longer allowed as the default", async () => {
    const local = memoryArea();
    await local.set("seedelf.preferences", { spendRewards: false, lockAfterMinutes: 1440, currency: 3 });
    expect(await new PreferencesService(local).get()).toEqual({ ...DEFAULT_PREFERENCES, spendRewards: false });
  });
});

describe("ADA's price", () => {
  function prices(rates?: Record<string, number>) {
    const local = memoryArea();
    const session = memoryArea();
    const preferences = new PreferencesService(local);
    const clock = { now: 1_800_000_000_000 };
    const coingecko = fakeCoinGecko(rates);
    const service = new PriceService({ session, local, preferences, now: () => clock.now, fetch: coingecko.fetch });
    return { local, session, preferences, clock, coingecko, service };
  }

  it("asks no one on preprod: test ADA has no price", async () => {
    const t = prices();
    expect(await t.service.get("preprod")).toBeNull();
    expect(t.coingecko.state.urls).toEqual([]);
  });

  it("reads every currency in one request on mainnet, and keeps it five minutes", async () => {
    const t = prices();
    expect(await t.service.get("mainnet")).toEqual({ currency: "usd", rate: 0.25, updatedAt: t.clock.now });
    expect(t.coingecko.state.urls).toEqual([
      "https://api.coingecko.com/api/v3/simple/price?ids=cardano&vs_currencies=usd,eur,gbp,jpy,cad,aud,chf,brl",
    ]);

    // Another currency, or asking again, is answered from what's kept.
    await t.preferences.set({ currency: "eur" });
    t.clock.now += PRICE_TTL_MS - 1;
    expect(await t.service.get("mainnet")).toMatchObject({ currency: "eur", rate: 0.22 });
    expect(t.coingecko.state.urls).toHaveLength(1);

    // Five minutes on, it's read again.
    t.clock.now += 1;
    t.coingecko.state.rates.eur = 0.3;
    expect(await t.service.get("mainnet")).toMatchObject({ currency: "eur", rate: 0.3, updatedAt: t.clock.now });
    expect(t.coingecko.state.urls).toHaveLength(2);
  });

  it("asks nothing with the currency off, and shows nothing for one it didn't answer", async () => {
    const t = prices({ usd: 0.25 });
    await t.preferences.set({ currency: "off" });
    expect(await t.service.get("mainnet")).toBeNull();
    expect(t.coingecko.state.urls).toEqual([]);
    await t.preferences.set({ currency: "chf" });
    expect(await t.service.get("mainnet")).toBeNull();
    expect(t.coingecko.state.urls).toHaveLength(1);
  });

  it("keeps showing the last price for an hour when CoinGecko can't be read, then nothing", async () => {
    const t = prices();
    await t.service.get("mainnet");
    t.coingecko.state.fail = true;
    t.clock.now += PRICE_TTL_MS;
    expect(await t.service.get("mainnet")).toMatchObject({ rate: 0.25 });
    t.clock.now += 60 * 60_000;
    expect(await t.service.get("mainnet")).toBeNull();
    // A nonsense answer isn't kept.
    t.coingecko.state.fail = false;
    t.coingecko.state.rates = { usd: -1 };
    expect(await t.service.get("mainnet")).toBeNull();
    expect((await t.session.get<{ rates: object }>(SESSION_PRICES))!.rates).toEqual({
      usd: 0.25,
      eur: 0.22,
      gbp: 0.19,
      jpy: 39.65,
    });
  });

  it("is kept in session storage, never on the disk, and one kept there before is removed (privacy review §3.13)", async () => {
    const t = prices();
    await t.local.set(LOCAL_PRICES, { at: 1, rates: { usd: 0.1 } });
    expect(await t.service.get("mainnet")).toMatchObject({ rate: 0.25 });
    expect(await t.local.get(LOCAL_PRICES)).toBeUndefined();
    expect([...t.local.data.keys()].filter((k) => k.includes("price"))).toEqual([]);
    expect(await t.session.get(SESSION_PRICES)).toMatchObject({ at: t.clock.now });
  });
});

describe("ADA Handles", () => {
  it("are the policy's plain and CIP-68 user tokens, by name", () => {
    expect(handleOf({ policyId: ADA_HANDLE_POLICY, assetName: hex("alice") })).toBe("alice");
    expect(handleOf({ policyId: ADA_HANDLE_POLICY, assetName: `000de140${hex("bob.sub")}` })).toBe("bob.sub");
    // The reference token (label 100) sits with the handle's contract, not its owner.
    expect(handleOf({ policyId: ADA_HANDLE_POLICY, assetName: `000643b0${hex("bob")}` })).toBeUndefined();
    // Another policy, or a name no handle can have.
    expect(handleOf({ policyId: "ab".repeat(28), assetName: hex("alice") })).toBeUndefined();
    expect(handleOf({ policyId: ADA_HANDLE_POLICY, assetName: hex("Not A Handle") })).toBeUndefined();
    expect(
      handlesIn([
        { policyId: ADA_HANDLE_POLICY, assetName: hex("zed") },
        { policyId: ADA_HANDLE_POLICY, assetName: `000de140${hex("amy")}` },
        { policyId: ADA_HANDLE_POLICY, assetName: hex("zed") },
      ]),
    ).toEqual(["amy", "zed"]);
  });
});
