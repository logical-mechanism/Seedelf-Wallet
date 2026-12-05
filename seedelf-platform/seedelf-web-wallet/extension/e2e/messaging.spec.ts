// Seedelf Messaging's screens end to end (chunk 54f): the top bar's button
// and Home's row, Messages off by default and turned on by a Seedelf's own
// switch, there being none of Messages' own since the owner's 2026-12-04 call
// (off sends nothing), and two
// wallets writing to each other through one relay in memory (relay.ts): a
// stranger's request, accepted by a reply, in a tab wide enough for the list
// and a conversation side by side, and in a narrow side panel's list-then-
// conversation. A first message's stamp is the protocol's 24 bits, solved by
// the worker, about 7 s and sometimes much more: the two-wallet test allows
// for it. Once answered, the wallet that wrote first shows the other its
// Seedelf (protocol.md §19), which the other checks on the chain at its
// press (the 1.10.0 gate's W2) and names. No Seedelf takes first messages
// until it's turned on by its own switch, one this browser minted too (the
// 55h gate's W8): each wallet here holds one from the recorded contract, so
// each turns its own on first.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { relayFake, routeRelay } from "./relay";
import { askWorker, chooseNetwork, dist, expect, fakeKoios, launch, openApp, ownedUtxos, restore, test, transferPreprod, vector } from "./support";

/** vector(12)'s Seedelf, tagged "web-wallet", in the recorded contract. */
const SEEDELF = ownedUtxos
  .flatMap((u: { asset_list?: Array<{ asset_name: string }> }) => u.asset_list ?? [])
  .map((a: { asset_name: string }) => a.asset_name)
  .find((name: string) => name.startsWith("5eed0e1f"))!;

const ENVELOPES = "/messaging/v1/preprod/envelopes";
const CERTIFICATES = "/messaging/v1/preprod/certificates";
/** How many times the relay was asked for a page of the certificate list (any cursor: the calls keep the path alone). */
const listReads = (calls: string[]) => calls.filter((c) => c === `A GET ${CERTIFICATES}`).length;

/** vector(24)'s Seedelf, tagged "b-wallet": put in the contract for the reveal (`koios.addedToContract`). */
const B_SEEDELF = "5eed0e1f" + Buffer.from("b-wallet").toString("hex") + "00" + "cd".repeat(19);

/**
 * A Seedelf of `phrase`'s in the contract, as a mint would leave it: A's recorded UTxO, with this name, and a datum of
 * a fresh re-randomization of the phrase's register, made by the built module.
 */
function seedelfOf(phrase: string, name: string) {
  const pkg = new URL("../../wasm/pkg/", import.meta.url);
  const script = `
    import { readFileSync } from "node:fs";
    const wasm = await import(${JSON.stringify(new URL("seedelf_wasm.js", pkg).href)});
    wasm.initSync({ module: readFileSync(new URL(${JSON.stringify(new URL("seedelf_wasm_bg.wasm", pkg).href)})) });
    const key = wasm.SeedelfKey.fromEntropy(wasm.phraseToEntropy(process.argv[1]), 0);
    process.stdout.write(Buffer.from(wasm.registerToDatum(wasm.rerandomize(key.baseRegister()))).toString("hex"));
  `;
  const datum = execFileSync(process.execPath, ["--input-type=module", "-e", script, phrase], {
    env: { ...process.env, NODE_OPTIONS: "" },
    encoding: "utf8",
  });
  const recorded = ownedUtxos.find((u: { asset_list?: Array<{ asset_name: string }> }) =>
    u.asset_list?.some((a) => a.asset_name === SEEDELF),
  );
  return {
    ...recorded,
    tx_hash: "b2".repeat(32),
    tx_index: 0,
    inline_datum: { bytes: datum, value: {} },
    asset_list: recorded.asset_list.map((a: { asset_name: string }) =>
      a.asset_name === SEEDELF ? { ...a, asset_name: name, fingerprint: "asset1syntheticbseedelf" } : a,
    ),
  };
}

/**
 * Home shows its splash until its first reading of the balances, each time it opens (as from Settings): on a slow
 * runner that's past the default 5 s, so a row of Home's is waited for this long.
 */
const HOME_READ = { timeout: 30_000 };

test("54f: Messages opens from the top bar and from Home, off by default, and off asks the relay nothing", async ({ context }) => {
  // A first message's stamp is solved while off too: about 7 s of the worker's, sometimes much more.
  test.setTimeout(120_000);
  const fake = relayFake();
  await routeRelay(context, fake, "A");
  const page = await openApp(context);
  await restore(page, vector(12).phrase);

  // Home's row says it's off; the top bar's round button is left of Settings.
  await expect(page.getByTestId("home-messages-state")).toHaveText("Off", HOME_READ);
  const buttons = page.locator("header.topbar button");
  const labels = await buttons.evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")));
  expect(labels.indexOf("Messages")).toBe(labels.indexOf("Settings") - 1);

  // The bar's four buttons fit a side panel at Chrome's 360 px: nothing past its edge, no sideways scroll (the 1.10.0
  // gate's screens#5). The wordmark goes there; the mark stays, the way to Home.
  const panel = await openApp(context, "panel");
  await expect(panel.getByTestId("topbar-messages")).toBeVisible(HOME_READ);
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  const edge = await panel.locator("header.topbar button").last().evaluate((b) => b.getBoundingClientRect().right);
  expect(edge).toBeLessThanOrEqual(360);
  await expect(panel.locator("header.topbar .wordmark")).toBeHidden();
  await panel.close();

  await page.getByTestId("home-messages").click();
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
  // No switch of Messages' own (the owner, 2026-12-04): a Seedelf's switch turns them on. Off, the list says so, with
  // the way to the Seedelfs' switches, and with no line about which wallet to test with (the owner, 2026-12-03).
  await expect(page.getByTestId("messages-switch")).toHaveCount(0);
  const offLine = page.getByTestId("messages-seedelfs-off");
  await expect(offLine).toContainText("Turn on one of your Seedelfs to use Messages.", HOME_READ);
  await expect(page.getByTestId("messages-test-wallet")).toHaveCount(0);
  await expect(page.getByTestId("messages-closed")).toHaveCount(0);
  await expect(page.getByTestId("messages-none")).toHaveCount(0);
  // Off, no first message: the pen can't be pressed, and the worker refuses one in words before any read (chunk 55: a
  // first message is written only on the list's certificate, and off, the list isn't read). Asked to read now, it asks
  // the relay nothing.
  await expect(page.getByTestId("messages-new")).toBeDisabled();
  const refused = await askWorker(page, { type: "messaging-start", to: transferPreprod.to, text: "waits for the switch" });
  expect(JSON.stringify(refused.reply)).toContain("Turn on one of your Seedelfs to use Messages.");
  await askWorker(page, { type: "messaging-sync" });
  expect(fake.calls).toEqual([]);

  // The top bar's button goes back to Home, and opens the same page again.
  await page.getByTestId("topbar-messages").click();
  await expect(page.getByTestId("home-messages")).toBeVisible(HOME_READ);
  await page.getByTestId("topbar-messages").click();
  await expect(offLine).toBeVisible();

  // On, by its Seedelf's switch, where what that tells everyone is said before the press (chunk 55's call 2, 55f): the
  // list is public, and a Seedelf goes on it at its own switch alone (the 55h gate's W8). The worker reads the pool at
  // once, and the certificate list. The press waits its turn in the worker meanwhile, so it gets a slow runner's time,
  // not the default 5 s (1.10.0's second review: 2 of 4 runs under a 2-CPU load were still waiting at 5 s).
  await offLine.getByRole("button", { name: "Your Seedelfs" }).click();
  // Behind one line over the switches, closed until pressed (the owner, 2026-12-04).
  await expect(page.getByTestId("messages-seedelfs-listed")).toBeHidden();
  await page.getByTestId("messages-seedelfs-about").getByText("What turning one on does").click();
  await expect(page.getByTestId("messages-seedelfs-listed")).toHaveText("Turning a Seedelf on lists it publicly as taking messages.");
  await expect(page.getByTestId("messages-seedelfs-listed")).toBeVisible();
  await expect(page.getByTestId("messages-seedelfs-none")).toHaveText("Messages are off until you turn a Seedelf on.");
  const mine = page.getByTestId("messages-seedelf-switch");
  await expect(mine).toHaveAttribute("aria-checked", "false");
  await mine.click();
  await expect(mine).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });
  await expect.poll(() => fake.calls.includes(`A GET ${ENVELOPES}`), { timeout: 60_000 }).toBe(true);
  // Its certificate is posted: the list's only post here. A slow runner posts it after the switch shows on.
  await expect.poll(() => fake.calls.includes(`A POST ${CERTIFICATES}`), { timeout: 60_000 }).toBe(true);
  await expect(page.getByTestId("messages-seedelfs-none")).toHaveCount(0);
  // Back to the list where the page took its place, and its line is gone.
  const pageBack = page.getByTestId("messages-seedelfs-page").getByRole("button", { name: "Back" });
  if (await pageBack.count()) await pageBack.click();
  await expect(offLine).toHaveCount(0);
  await expect(page.getByTestId("messages-new")).toBeEnabled();

  // Never to one's own Seedelf.
  await page.getByTestId("messages-new").click();
  await expect(page.getByTestId("messages-new")).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Seedelf name").fill(SEEDELF);
  await expect(page.getByText("That's your own Seedelf.")).toBeVisible();
  await expect(page.getByTestId("composer")).toBeVisible();

  // On, to a Seedelf the relay's list holds no certificate of (chunk 55's 55f): refused in its own words after the list
  // is read to its end, before any work is done, and nothing is posted.
  const posted = () => fake.calls.filter((c) => c.startsWith("A POST") && c !== `A POST ${CERTIFICATES}`);
  await page.getByTestId("messages-new").click();
  await expect(page.getByTestId("messages-new")).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Seedelf name").fill(transferPreprod.to);
  await expect(page.getByText("Found:")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("composer").fill("no certificate there");
  await page.getByTestId("composer").press("Enter");
  await expect(page.getByTestId("composer-error")).toHaveText("That Seedelf doesn't take messages.", { timeout: 60_000 });
  await expect(page.getByTestId("thread")).toHaveCount(0);
  expect(posted()).toEqual([]);

  // A relay that doesn't answer is said; once it answers again, it isn't. A read asked while another runs joins it
  // (the switch's first read may still be posting the waiting message on a slow runner), so the read that meets the
  // relay as it now is may be the page's own next one, 10 s on: each line gets two of those.
  fake.relay.up = false;
  await askWorker(page, { type: "messaging-sync" });
  await expect(page.getByTestId("messages-offline")).toBeVisible({ timeout: 25_000 });
  fake.relay.up = true;
  await askWorker(page, { type: "messaging-sync" });
  await expect(page.getByTestId("messages-offline")).toBeHidden({ timeout: 25_000 });

  // Off again, by its last Seedelf's switch (the owner, 2026-12-04): its certificate withdrawn, and the switch off's one
  // read of the whole list, every wallet's (review 4's #5), then nothing more.
  const before = listReads(fake.calls);
  await page.getByTestId("messages-seedelfs-open").click();
  await mine.click();
  // The last one off turns Messages off in the same press, each step in the worker's queue: a slow runner's time, as
  // the turn-on above has (1.11.1's gate).
  await expect(mine).toHaveAttribute("aria-checked", "false", { timeout: 60_000 });
  await expect(page.getByTestId("messages-seedelfs-none")).toHaveCount(1);
  await expect.poll(() => listReads(fake.calls), { timeout: 30_000 }).toBe(before + 1);
  await expect.poll(() => fake.calls.filter((c) => c.startsWith("A POST") && c.includes("/withdrawals")).length, { timeout: 30_000 }).toBe(1);
  const asked = fake.calls.length;
  await askWorker(page, { type: "messaging-sync" });
  expect(fake.calls).toHaveLength(asked);
  expect(fake.strays).toEqual([]);
});

test("1.10.0's Messages is on preprod only: mainnet's page says so with no switch, and names preprod's while they're on", async ({ context }) => {
  const { host_permissions: hosts } = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8")) as { host_permissions: string[] };
  test.skip(!hosts.includes("https://api.koios.rest/*"), "a preprod-only build has no mainnet to show");
  test.setTimeout(120_000);
  const fake = relayFake();
  await routeRelay(context, fake, "A");
  const page = await openApp(context);
  await restore(page, vector(12).phrase);

  // Preprod's Messages on, by its Seedelf's switch: its pool is read.
  await page.getByTestId("topbar-messages").click();
  await page.getByTestId("messages-seedelfs-open").click(HOME_READ);
  const mine = page.getByTestId("messages-seedelf-switch");
  await mine.click();
  await expect(mine).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });
  await expect.poll(() => fake.calls.includes(`A GET ${ENVELOPES}`), { timeout: 60_000 }).toBe(true);

  // To mainnet, as Settings switches.
  await page.getByRole("button", { name: "Settings" }).click();
  const choice = page.getByRole("group", { name: "Cardano network" });
  await choice.getByRole("button", { name: "Mainnet" }).click();
  await page.getByRole("button", { name: "Switch to Mainnet" }).click();
  await expect(page.getByTestId("network")).toHaveText("MAINNET");

  // One line, no Seedelf's switch, and nothing to write from.
  await page.getByTestId("topbar-messages").click();
  await expect(page.getByTestId("messages-closed")).toHaveText("For now, Messages are on Preprod only.");
  await expect(page.getByTestId("messages-switch")).toHaveCount(0);
  await expect(page.getByTestId("messages-seedelfs-open")).toHaveCount(0);
  await expect(page.getByTestId("messages-new")).toBeDisabled();
  await expect(page.getByTestId("messages-none")).toHaveCount(0);
  // The worker refuses it too, in words, whoever asks.
  const refused = await askWorker(page, { type: "messaging-switch", on: true });
  expect(JSON.stringify(refused.reply)).toContain("Messages can't be turned on for Mainnet yet.");

  // Preprod's are read whichever network the wallet shows (call 9): mainnet's page says so, and nothing is asked for
  // mainnet's pool.
  await expect(page.getByTestId("messages-also-on")).toContainText("Messages are also on for Preprod.", { timeout: 30_000 });
  await askWorker(page, { type: "messaging-sync" });
  expect(fake.calls.filter((call) => call.includes("/mainnet/"))).toEqual([]);
  // Turned off from here: the switch off's one read of the whole list (review 4's #5), then nothing more is asked at
  // all.
  const before = listReads(fake.calls);
  await page.getByTestId("messages-also-on").getByRole("button").click();
  await expect(page.getByTestId("messages-also-on")).toHaveCount(0);
  await expect.poll(() => listReads(fake.calls), { timeout: 30_000 }).toBe(before + 1);
  const asked = fake.calls.length;
  await askWorker(page, { type: "messaging-sync" });
  expect(fake.calls).toHaveLength(asked);
  expect(fake.strays).toEqual([]);
});

test("54f: two wallets write to each other: a stranger's request, accepted by a reply, read in a tab and in a panel", async ({
  context,
  koios,
}) => {
  // A first message's stamp is 24 bits of the worker's work, a matter of luck: about 7 s on the owner's desktop, and
  // several times that on a slow runner beside the rest. Its wait is long enough that only a stuck stamp fails it, and
  // nothing is slower when the stamp is quick (the 1.10.0 gate's tests-ci#9).
  test.setTimeout(600_000);
  const fake = relayFake();
  await routeRelay(context, fake, "A");
  // B holds a Seedelf too, to show A once A has replied.
  koios.addedToContract.push(seedelfOf(vector(24).phrase, B_SEEDELF));

  // A holds vector(12)'s Seedelf, in a tab wide enough for the list and a conversation side by side.
  const a = await openApp(context);
  await a.setViewportSize({ width: 1100, height: 760 });
  await restore(a, vector(12).phrase);
  // Home's row comes with its first reading, the contract's among it: the reading Messages lists the Seedelfs from.
  await expect(a.getByTestId("home-messages-state")).toHaveText("Off", HOME_READ);
  await a.getByTestId("home-messages").click();
  await expect(a.getByTestId("messages-pick")).toBeVisible();
  // A's Seedelf is the recorded contract's, not one this browser minted: off for first messages until A turns it on
  // (W8). The Seedelfs' switches are a page of their own (the
  // owner, 2026-12-03), and Messages' own (2026-12-04): the list says to turn one on, with the way to it.
  const aOff = a.getByTestId("messages-seedelfs-off");
  await expect(aOff).toContainText("Turn on one of your Seedelfs to use Messages.", { timeout: 30_000 });
  await aOff.getByRole("button", { name: "Your Seedelfs" }).click();
  // Wide: the page is in the pane, the list beside it.
  await expect(a.getByTestId("messages-seedelfs-page")).toBeVisible();
  await expect(a.getByTestId("messages-notes")).toBeVisible();
  await expect(a.getByTestId("messages-seedelfs-open")).toHaveAttribute("aria-pressed", "true");
  await expect(a.getByTestId("messages-seedelfs-count")).toHaveCount(0);
  const aSeedelf = a.getByTestId("messages-seedelf-switch");
  await expect(aSeedelf).toHaveCount(1, { timeout: 30_000 });
  await expect(aSeedelf).toHaveAttribute("aria-checked", "false");
  // At the switches, what turning one on tells everyone (chunk 55's call 2, 55f).
  await expect(a.getByTestId("messages-seedelfs-listed")).toHaveText("Turning a Seedelf on lists it publicly as taking messages.");
  await aSeedelf.click();
  // The first one on turns Messages on in the same press, and reads the list before it answers: a slow runner's time,
  // as the first test's turn-on has (1.11.1's gate).
  await expect(aSeedelf).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });
  // Turned on, the page stays open, and the list's line goes.
  await expect(a.getByTestId("messages-seedelfs-page")).toBeVisible();
  await expect(aOff).toHaveCount(0);

  // B, another browser on the same chain and relay, writes first to A's Seedelf from a narrow side panel.
  const dir = mkdtempSync(join(tmpdir(), "seedelf-e2e-b-"));
  const other = await launch(dir);
  try {
    await chooseNetwork(other, "preprod");
    await fakeKoios(other, koios);
    await routeRelay(other, fake, "B");
    const restoring = await openApp(other);
    await restore(restoring, vector(24).phrase);
    const b = await openApp(other, "panel");
    await b.setViewportSize({ width: 400, height: 640 });
    await expect(b.getByTestId("home-messages-state")).toHaveText("Off", HOME_READ);
    await b.getByTestId("topbar-messages").click();
    // B's b-wallet came into the contract by another way than a mint here, so B turns it on: Messages on with it, and
    // only then can B's thread show it to A (W8). Its page from the head's button; narrow, it takes the list's place.
    await expect(b.getByTestId("messages-seedelfs-off")).toBeVisible({ timeout: 30_000 });
    await b.getByTestId("messages-seedelfs-open").click();
    const bPage = b.getByTestId("messages-seedelfs-page");
    await expect(bPage).toBeVisible();
    await expect(b.getByTestId("messages-notes")).toBeHidden();
    const bSeedelf = b.getByTestId("messages-seedelf-switch");
    await expect(bSeedelf).toHaveCount(1, { timeout: 30_000 });
    await bSeedelf.click();
    await expect(bSeedelf).toHaveAttribute("aria-checked", "true", { timeout: 60_000 });
    await expect(bPage).toBeVisible();
    await bPage.getByRole("button", { name: "Back" }).click();
    await expect(b.getByTestId("messages-seedelfs-off")).toHaveCount(0);
    await b.getByTestId("messages-new").click();
    // Narrow: the new message takes the list's place.
    await expect(b.getByTestId("messages-notes")).toBeHidden();
    await b.getByLabel("Seedelf name").fill(SEEDELF);
    await expect(b.getByText("Found:")).toBeVisible({ timeout: 15_000 });
    await b.getByTestId("composer").fill("hello from B");
    await b.getByTestId("composer").press("Enter");

    // Its conversation, named by the Seedelf's tag: preparing (the stamp), then "sent, expires …", never "delivered".
    await expect(b.getByTestId("thread-name")).toHaveText("web-wallet");
    // B wrote to that Seedelf, so its header copies it and saves it to the contacts (the owner, 2026-11-22).
    await other.grantPermissions(["clipboard-read", "clipboard-write"]);
    await b.getByTestId("thread-copy").click();
    expect(await b.evaluate(() => navigator.clipboard.readText())).toBe(SEEDELF);
    await expect(b.getByTestId("thread-save")).toBeVisible();
    await expect(b.getByTestId("bubble")).toHaveText(/hello from B/);
    await expect(b.getByTestId("bubble-state")).toContainText("sent, expires", { timeout: 480_000 });

    // A: a stranger's request, counted on the top bar, until a reply accepts it.
    await expect(a.getByTestId("messages-requests")).toContainText("Unknown sender", { timeout: 30_000 });
    await expect(a.getByTestId("messages-requests")).toContainText("Wrote to your Seedelf web-wallet");
    // The list holds the request, with no Seedelf's switch beside it: those are on their page, still open in the pane.
    await expect(a.getByTestId("messages-seedelfs-page")).toBeVisible();
    await expect(a.locator(".messages__list").getByTestId("messages-seedelf-switch")).toHaveCount(0);
    await expect(a.getByTestId("topbar-messages-unread")).toHaveText("1");
    await a.getByTestId("messages-requests").getByRole("button").click();
    await expect(a.getByTestId("request").getByTestId("bubble")).toHaveText(/hello from B/);
    await expect(a.getByTestId("request")).toContainText("Until you reply, nothing tells them you've read it.");
    await expect(a.getByTestId("topbar-messages-unread")).toBeHidden();
    await a.getByTestId("composer").fill("hi B");
    await a.getByTestId("composer").press("Enter");
    await expect(a.getByTestId("thread")).toBeVisible();
    await expect(a.getByTestId("thread-name")).toHaveText("Unknown sender");
    await expect(a.getByTestId("thread-detail")).toContainText("Wrote to your Seedelf web-wallet");
    // A doesn't know B's Seedelf: nothing to copy or save.
    await expect(a.getByTestId("thread-copy")).toHaveCount(0);
    await expect(a.getByTestId("thread-save")).toHaveCount(0);
    await expect(a.getByTestId("thread").getByTestId("bubble")).toHaveCount(2);
    await expect(a.getByTestId("messages-requests")).toBeHidden();
    await expect(a.getByTestId("messages-conversations")).toContainText("You: hi B");

    // A names it: the name stands over the label, which is still said under it.
    await a.getByTestId("thread-rename").click();
    await a.getByTestId("messages-name").fill("B from the forum");
    await a.getByTestId("messages-name-save").click();
    await expect(a.getByTestId("thread-name")).toHaveText("B from the forum");
    await expect(a.getByTestId("thread-detail").first()).toHaveText("Unknown sender");
    await expect(a.getByTestId("messages-conversations")).toContainText("B from the forum");

    // B reads the reply in its conversation while it's open.
    await expect(b.getByTestId("thread").getByTestId("bubble").last()).toHaveText(/hi B/, { timeout: 30_000 });

    // Answered, B shows A its Seedelf (§19): A's wallet checks the proof as it takes it, the chain only at A's press
    // (W2), and only then names it, as the wallet's own notice, never a bubble of B's (screens#1).
    await b.getByTestId("thread-reveal").click();
    await expect(b.getByTestId("messages-reveal-pick")).toContainText("b-wallet");
    await expect(b.getByText("Only they can check it, so it proves nothing to anyone else.")).toBeVisible();
    await b.getByTestId("messages-reveal-show").click();
    await expect(b.getByTestId("bubble-reveal")).toHaveText(/You showed your Seedelf b-wallet/);
    await expect(a.getByTestId("bubble-reveal")).toHaveText("Showed you a Seedelf, not checked on the chain yet", { timeout: 30_000 });
    await expect(a.getByTestId("reveal-notice")).not.toHaveClass(/\bbubble\b/);
    await a.getByTestId("reveal-check").click();
    await expect(a.getByTestId("bubble-reveal")).toHaveText(/^Showed you their Seedelf tagged “b-wallet” \(5eed0e1f…[0-9a-f]{16}\s#0\), verified on the chain$/, {
      timeout: 30_000,
    });
    await expect(a.getByTestId("reveal-check")).toHaveCount(0);
    // A's own name for it stands; under it, §7's label is now the Seedelf, verified.
    await expect(a.getByTestId("thread-name")).toHaveText("B from the forum");
    await expect(a.getByTestId("thread-detail").first()).toHaveText("b-wallet");
    await expect(a.getByTestId("thread-detail").nth(1)).toContainText("Verified Seedelf");
    await expect(a.getByTestId("messages-conversations")).toContainText("Showed you a Seedelf");
    // Verified, the header copies B's Seedelf and saves it to A's contacts; the chat itself has no links (the owner,
    // 2026-11-22). Saved by A's own name for it, the bubble names it so, and the header asks no more.
    await expect(a.getByTestId("bubble-reveal").getByRole("button")).toHaveCount(0);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await a.getByTestId("thread-copy").click();
    expect(await a.evaluate(() => navigator.clipboard.readText())).toBe(B_SEEDELF);
    await a.getByTestId("thread-save").click();
    await a.getByLabel("Name", { exact: true }).fill("Bea");
    await a.getByRole("button", { name: "Save", exact: true }).click();
    await expect(a.getByTestId("bubble-reveal")).toHaveText(/^Showed you their Seedelf, your contact Bea \(5eed0e1f…[0-9a-f]{16}\s#0\), verified on the chain$/);
    // Under A's name for it, the label says now that it's A's contact's.
    await expect(a.getByTestId("thread-detail").nth(1)).toContainText("your contact");
    await expect(a.getByTestId("thread-save")).toBeHidden();
    await expect(a.getByTestId("thread-copy")).toBeVisible();
    // B never sees a button to reveal on A's side of things, nor A on its own.
    await expect(a.getByTestId("thread-reveal")).toBeHidden();

    // A on Home: a message that comes is counted there, read within seconds by the page on screen, not the alarm's
    // minute (the owner, 2026-11-21).
    await a.getByTestId("topbar-messages").click();
    await expect(a.getByTestId("home-messages-state")).toHaveText("On", HOME_READ);
    await b.getByTestId("composer").fill("are you there?");
    await b.getByTestId("composer").press("Enter");
    await expect(a.getByTestId("topbar-messages-unread")).toHaveText("1", { timeout: 30_000 });
    await expect(a.getByTestId("home-messages-state")).toHaveText("1 unread");

    // B's list, behind Back, says the last message.
    await b.getByRole("button", { name: "Back" }).first().click();
    await expect(b.getByTestId("messages-conversations")).toContainText("You: are you there?");
  } finally {
    await other.close();
    rmSync(dir, { recursive: true, force: true });
  }

  // Envelopes the relay dropped before A read them: said, never as "expired".
  await a.getByTestId("topbar-messages").click();
  fake.relay.gapOnce = true;
  await askWorker(a, { type: "messaging-sync" });
  await expect(a.getByTestId("messages-gap")).toContainText("may be missing");

  // Only the worker asked the relay, both wallets.
  expect(fake.strays).toEqual([]);
  expect(fake.calls.some((c) => c.startsWith("B POST"))).toBe(true);
  expect(fake.calls.some((c) => c.startsWith("A POST"))).toBe(true);
});
