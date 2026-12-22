// The pay page, built, over a fake browser wallet and the data layer's server (support.ts). Run for the build made:
// preprod alone (VITE_ENABLE_MAINNET unset), or mainnet and preprod, each with tests of its own (`MAINNET`).

import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";
import { ADA_HANDLE_POLICY, CIP68_USER_TOKEN } from "../../extension/src/shared/handles";
import { ALICE, CHANGE, fakeServer, fakeWallet, MAINNET, MAINNET_CHANGE, TEST_NAME, utxo, UTXOS, WITNESSES } from "./support";

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
/** The page's own words, as written. */
const WORDS = read("../src/i18n/own/en.json") as Record<string, string>;
const SPANISH = read("../src/i18n/own/es.json") as Record<string, string>;
const LOOKING = WORDS["pay.recipient.looking"]!;
const inEights = (name: string) => name.match(/.{8}/g)!.join(" ");
/** The network a page with no wallet and no link's network reads: mainnet, once the build pays there. */
const HOME = MAINNET ? { name: "mainnet", label: "Mainnet" } : { name: "preprod", label: "Preprod" };
const seen = (page: Page) => page.evaluate(() => (window as unknown as { __wallet: { signed: string[]; submitted: string[] } }).__wallet);

test("pays a Seedelf from a pay link, and the server never learns which", async ({ page }) => {
  const server = await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);

  await expect(page.getByTestId("name-0")).toHaveValue(TEST_NAME);
  await expect(page.getByTestId("name-0-lookup")).toHaveText("Found on Preprod: This is a test.");
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  await page.getByTestId("review-button").click();

  const review = page.getByTestId("review");
  await expect(review.getByTestId("review-0-name")).toHaveText(inEights(TEST_NAME));
  await expect(review).toContainText("2 ₳");
  await expect(review.getByTestId("privacy-what-shows")).toBeVisible();
  await expect(review.getByTestId("warn-check-name")).toBeVisible();
  const fee = await review.getByTestId("review-fee").innerText();
  await page.getByTestId("pay").click();

  await expect(page.getByTestId("paid")).toBeVisible();
  // Paid keeps what was paid: the whole name, the amount and the fee the review showed.
  await expect(page.getByTestId("paid-0-name")).toHaveText(inEights(TEST_NAME));
  await expect(page.getByTestId("paid-0")).toContainText("2 ₳");
  await expect(page.getByTestId("paid-fee")).toHaveText(fee);
  await expect(page.getByRole("link", { name: /Cardanoscan/ })).toHaveAttribute("href", /^https:\/\/preprod\.cardanoscan\.io\/transaction\/[0-9a-f]{64}$/);
  const wallet = await seen(page);
  expect(wallet.signed).toHaveLength(1);
  expect(wallet.submitted).toHaveLength(1);
  // Submitted: the transaction it was asked to sign, with the wallet's witness added to it.
  expect(wallet.submitted[0]).toContain(WITNESSES.slice(8));
  await expect(page.getByTestId("paid-tx")).toHaveText(/^[0-9a-f]{64}$/);

  // The names once a name is typed, then the names and the parameters again at review: a network, never a name.
  expect(server.calls).toEqual(["GET /pay/v1/preprod/names", "GET /pay/v1/preprod/names", "GET /pay/v1/preprod/params"]);
  for (const request of server.sent) {
    expect(request).not.toContain(TEST_NAME);
    expect(request).not.toContain(TEST_NAME.slice(8, 30));
  }
});

test("pays two Seedelfs in one transaction, one with a token", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto("./");
  await page.getByTestId("name-0").fill(TEST_NAME);
  await page.getByTestId("recipient-0").getByRole("textbox", { name: "Amount" }).fill("2");
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("add-token-0").click();
  const picker = page.getByRole("dialog", { name: "Add tokens" });
  await picker.getByTestId("token-picker").getByRole("button").first().click();
  await picker.getByRole("button", { name: "Add 1 token" }).click();
  await expect(picker).toBeHidden();
  await page.locator('[data-testid^="token-0-"] input').fill("1");
  await page.getByTestId("add-recipient").click();
  await page.getByTestId("name-1").fill(ALICE);
  await expect(page.getByTestId("name-1-lookup")).toHaveText("Found on Preprod: alice");
  await page.getByTestId("recipient-1").getByRole("textbox", { name: "Amount" }).fill("3");
  await page.getByTestId("review-button").click();

  await expect(page.getByTestId("review-0-name")).toHaveText(inEights(TEST_NAME));
  await expect(page.getByTestId("review-1-name")).toHaveText(inEights(ALICE));
  await expect(page.getByTestId("review-0")).toContainText(/^.*1 \S+/);
  await expect(page.getByTestId("review-1")).toContainText("3 ₳");
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  await expect(page.getByTestId("paid-0-name")).toHaveText(inEights(TEST_NAME));
  await expect(page.getByTestId("paid-1-name")).toHaveText(inEights(ALICE));
  await expect(page.getByTestId("paid-1")).toContainText("3 ₳");
  expect((await seen(page)).submitted).toHaveLength(1);
});

test("warns about ADA Handles per recipient when picked and together before signing", async ({ page }) => {
  await fakeServer(page);
  const address = MAINNET ? MAINNET_CHANGE : CHANGE;
  const token = (index: number, policy: string, name: string) =>
    utxo(address, { index, lovelace: 5_000_000, token: { policy, name, quantity: 1 } });
  await fakeWallet(page, {
    networkId: MAINNET ? 1 : 0,
    utxos: [
      token(0, ADA_HANDLE_POLICY, Buffer.from("cedar").toString("hex")),
      token(1, ADA_HANDLE_POLICY, CIP68_USER_TOKEN + Buffer.from("maple").toString("hex")),
      token(2, "ab".repeat(28), Buffer.from("pine").toString("hex")),
    ],
  });
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await page.getByTestId("connect-demo").click();
  const pick = async (row: number, name: string) => {
    await page.getByTestId(`add-token-${row}`).click();
    const picker = page.getByRole("dialog", { name: "Add tokens" });
    await picker.getByRole("button", { name, exact: true }).click();
    await picker.getByRole("button", { name: "Add 1 token" }).click();
  };
  const warning = "handle-into-seedelf";
  await pick(0, "cedar");
  // As soon as it's picked, even with its amount still blank.
  await expect(page.getByTestId("recipient-0").getByTestId(warning)).toBeVisible();
  await expect(page.getByTestId("recipient-0").getByTestId(warning)).toContainText("$cedar is an ADA Handle");
  await page.getByRole("textbox", { name: "cedar" }).fill("1");
  await page.getByTestId("add-recipient").click();
  await page.getByTestId("name-1").fill(ALICE);
  await pick(1, "maple");
  await expect(page.getByTestId("recipient-1").getByTestId(warning)).toContainText("$maple is an ADA Handle");
  await page.getByRole("textbox", { name: "maple" }).fill("1");
  await page.getByTestId("review-button").click();
  const review = page.getByTestId("review");
  await expect(review.getByTestId(warning)).toBeVisible();
  await expect(review.getByTestId(warning)).toContainText("$cedar, $maple are ADA Handles");
  await expect(review.getByTestId(warning)).toContainText("anyone can take payments to them");
  expect((await seen(page)).signed).toEqual([]);

  // The wallet still holds both handles. Only an ordinary token is going now.
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "Remove cedar" }).click();
  await page.getByRole("button", { name: "Remove maple" }).click();
  await pick(1, "pine");
  await page.getByRole("textbox", { name: "pine" }).fill("1");
  await expect(page.getByTestId(warning)).toHaveCount(0);
  await page.getByTestId("review-button").click();
  await expect(review.getByTestId("review-1")).toContainText("1 pine");
  await expect(review.getByTestId(warning)).toHaveCount(0);
});

// A <select> listed every token the wallet holds, and a click could land on one: a token picked that wasn't chosen.
test("picks tokens in the wallet's picker, and only its Add picks them", async ({ page }) => {
  await fakeServer(page);
  // On mainnet where the build pays there.
  await fakeWallet(page, MAINNET ? { networkId: 1 } : {});
  await page.goto("./");
  await page.getByTestId("connect-demo").click();
  const picked = page.locator('[data-testid^="token-0-"]');
  const picker = page.getByRole("dialog", { name: "Add tokens" });
  // The wallet's six tokens, and on mainnet Snek too (fixtures/make.mjs).
  const held = MAINNET ? 7 : 6;

  // A click opens it, and picks nothing; Escape closes it, and picks nothing.
  await page.getByTestId("add-token-0").click();
  await expect(picker).toBeVisible();
  const rows = picker.getByTestId("token-picker").getByRole("button");
  await expect(rows).toHaveCount(held);
  await expect(picked).toHaveCount(0);
  // What the wallet holds, shown: unread, the wallet's settings would mask it.
  await expect(picker).not.toContainText("••••");
  // Named and warned of on the page's network, as the page does once they're picked: the picker reads a network of
  // its own, preprod unless told, where Snek, on mainnet's list alone, is a lookalike.
  const words = async (label: string, sub: string, at = page.locator("body")) =>
    [...(await at.locator(label).allTextContents()), ...(await at.locator(sub).allTextContents())].sort();
  const offered = await words(".token-row__label", ".token-row__sub", picker);
  expect(offered).toHaveLength(2 * held);
  if (MAINNET) expect(offered).toEqual(expect.arrayContaining(["SNEK", "Snek"]));
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();
  await expect(picked).toHaveCount(0);

  // Two tapped, then added at once.
  await page.getByTestId("add-token-0").click();
  await rows.nth(0).click();
  await rows.nth(1).click();
  await expect(picked).toHaveCount(0);
  await picker.getByRole("button", { name: "Add 2 tokens" }).click();
  await expect(picker).toBeHidden();
  await expect(picked).toHaveCount(2);
  // The first added takes the keys at once: the closing dialog left them on nothing, and what was typed went nowhere.
  await expect(picked.first().locator("input")).toBeFocused();
  await page.keyboard.type("1");
  await expect(picked.first().locator("input")).toHaveValue("1");

  // It offers the rest alone, and takes them all; then the button offers none.
  await page.getByTestId("add-token-0").click();
  await expect(rows).toHaveCount(held - 2);
  await picker.getByRole("button", { name: "Select all" }).click();
  await picker.getByRole("button", { name: `Add ${held - 2} tokens` }).click();
  await expect(picked).toHaveCount(held);
  await expect(page.getByTestId("add-token-0")).toHaveCount(0);
  expect(await words(".picked-token__label", ".picked-token__sub")).toEqual(offered);

  // One taken off comes back to the picker, alone.
  await picked.first().getByRole("button", { name: /^Remove / }).click();
  await expect(picked).toHaveCount(held - 1);
  await page.getByTestId("add-token-0").click();
  await expect(rows).toHaveCount(1);
});

// The page dropped what a box refused, and a box left empty said only what's held: Review waited, and nothing said why.
test("says why a token's box refuses what's typed, and when it's left empty", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto("./");
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("add-token-0").click();
  const picker = page.getByRole("dialog", { name: "Add tokens" });
  await picker.getByRole("searchbox").fill("VEGA");
  await picker.getByTestId("token-picker").getByRole("button").first().click();
  await picker.getByRole("button", { name: "Add 1 token" }).click();
  const box = page.locator('[data-testid^="token-0-"] input');
  const note = page.locator('[data-testid^="note-0-"]');
  await expect(note).toHaveText("1,000,000,000 held");

  // More than it holds: the box keeps what it had, and says why.
  await page.keyboard.type("5");
  await expect(box).toHaveValue("5");
  await page.keyboard.type("000000000000");
  await expect(box).toHaveValue("500,000,000");
  await expect(note).toHaveText("That's more than the 1,000,000,000 VEGA you hold.");
  // Taken back to nothing: the empty box is why Review waits, and it says so.
  await box.fill("");
  await expect(note).toHaveText("Enter an amount, or take it off.");
  await expect(page.getByTestId("review-button")).toBeDisabled();
  // Left once added, it says so too.
  await page.getByTestId("add-token-0").click();
  await picker.getByTestId("token-picker").getByRole("button").first().click();
  await picker.getByRole("button", { name: "Add 1 token" }).click();
  const second = page.locator('[data-testid^="token-0-"]').nth(1);
  await expect(second.locator("input")).toBeFocused();
  await expect(second.locator(".field-note")).toContainText(" held");
  await page.getByTestId("name-0").click();
  await expect(second.locator(".field-note")).toHaveText("Enter an amount, or take it off.");
});

test("says when a name isn't a whole one, or isn't on the network, and waits", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto("./");
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("recipient-0").getByRole("textbox", { name: "Amount" }).fill("2");

  await page.getByTestId("name-0").fill("hello");
  await expect(page.getByTestId("name-0-note")).toContainText("starts 5eed0e1f");
  await page.getByTestId("name-0").fill(`5eed0e1f${"0".repeat(56)}`);
  await expect(page.getByTestId("name-0-lookup")).toHaveText("No Seedelf by that name on Preprod.");
  await expect(page.getByTestId("review-button")).toBeDisabled();
});

test("refuses to review a name held twice", async ({ page }) => {
  const server = await fakeServer(page);
  server.ambiguous = [TEST_NAME];
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("name-0-lookup")).toHaveText(WORDS["pay.recipient.warn.ambiguous"]!);
  await expect(page.getByTestId("review-button")).toBeDisabled();
  expect((await seen(page)).signed).toEqual([]);
});

test("sends nothing when the wallet doesn't sign", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { signError: { code: 2, info: "user declined" } });
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("pay-problem")).toHaveText("Demo didn't sign, so nothing was sent.");
  expect((await seen(page)).submitted).toEqual([]);
});

test("turns a mainnet wallet away while the page pays on preprod alone", async ({ page }) => {
  test.skip(MAINNET, "the preprod-only build's");
  await fakeServer(page);
  await fakeWallet(page, { networkId: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await expect(page.getByText("Preprod only, for now.")).toBeVisible();
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-problem")).toHaveText("Demo is on Mainnet. This page pays on Preprod only, for now.");
  await expect(page.getByTestId("review-button")).toBeDisabled();
});

test("says when the server doesn't answer, and reads it again", async ({ page }) => {
  const server = await fakeServer(page);
  server.down = true;
  // No wallet and no network in the link: the build's first network.
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await expect(page.getByTestId("network")).toHaveText(HOME.label);
  await expect(page.getByRole("alert")).toContainText("Couldn't reach the server.");
  // Still down: Try again is seen to try, then says so again.
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("name-0-lookup")).toHaveText(LOOKING);
  await expect(page.getByRole("alert")).toContainText("Couldn't reach the server.");
  expect(server.calls).toEqual([`GET /pay/v1/${HOME.name}/names`, `GET /pay/v1/${HOME.name}/names`]);
  server.down = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("name-0-lookup")).toHaveText(`Found on ${HOME.label}: This is a test.`);
});

test("pays a Seedelf on mainnet, reading mainnet's names alone", async ({ page }) => {
  test.skip(!MAINNET, "the mainnet build's");
  const server = await fakeServer(page);
  await fakeWallet(page, { networkId: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2`);

  await expect(page.getByTestId("network")).toHaveText("Mainnet");
  await expect(page.getByText("Preprod only, for now.")).toHaveCount(0);
  await expect(page.getByTestId("name-0-lookup")).toHaveText("Found on Mainnet: This is a test.");
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Mainnet");
  await expect(page.getByTestId("wallet-problem")).toHaveCount(0);
  await page.getByTestId("review-button").click();

  const review = page.getByTestId("review");
  await expect(review.getByTestId("review-0-name")).toHaveText(inEights(TEST_NAME));
  await expect(review).toContainText("Mainnet");
  await page.getByTestId("pay").click();

  await expect(page.getByTestId("paid")).toBeVisible();
  await expect(page.getByTestId("paid-0")).toContainText("2 ₳");
  await expect(page.getByRole("link", { name: /Cardanoscan/ })).toHaveAttribute("href", /^https:\/\/cardanoscan\.io\/transaction\/[0-9a-f]{64}$/);
  expect((await seen(page)).submitted).toHaveLength(1);
  // Mainnet's routes alone, and never a name.
  expect(server.calls).toEqual(["GET /pay/v1/mainnet/names", "GET /pay/v1/mainnet/names", "GET /pay/v1/mainnet/params"]);
  for (const request of server.sent) expect(request).not.toContain(TEST_NAME.slice(8, 30));
});

test("says when a link's network isn't the wallet's", async ({ page }) => {
  test.skip(!MAINNET, "the mainnet build's");
  await fakeServer(page);
  await fakeWallet(page, { networkId: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await expect(page.getByTestId("network")).toHaveText("Preprod");
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-problem")).toHaveText("This link is for Preprod, and Demo is on Mainnet.");
  await expect(page.getByTestId("network")).toHaveText("Mainnet");
});

// The fragment was read once, as the page loaded, and a change of the fragment alone loads nothing: the address bar
// showed the second link while the form still paid the first one's Seedelf.
test("reads a pay link again when another is put in the same tab", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await expect(page.getByTestId("name-0")).toHaveValue(TEST_NAME);
  await expect(page.getByTestId("name-0-lookup")).toHaveText("Found on Preprod: This is a test.");
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("add-recipient").click();
  await expect(page.getByTestId("name-1")).toBeVisible();

  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `to=${ALICE}&ada=3&network=preprod`);
  // The new link's form, whole: its one row. The wallet stays connected.
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
  await expect(page.getByTestId("recipient-0").getByRole("textbox", { name: "Amount" })).toHaveValue("3");
  await expect(page.getByTestId("name-0-lookup")).toHaveText("Found on Preprod: alice");
  await expect(page.getByTestId("name-1")).toHaveCount(0);
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-0-name")).toHaveText(inEights(ALICE));
  await expect(page.getByTestId("review-0")).toContainText("3 ₳");
});

// A payment is built from the form as it was at the click. Another link read while it's built starts another form:
// the payment arriving late was for the first link's Seedelf, under the address bar's second.
test("drops a payment still being built when another link is read", async ({ page }) => {
  const server = await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  let release = (): void => undefined;
  server.slow = new Promise<void>((done) => {
    release = done;
  });
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-button")).toHaveText("Building the payment…");
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `to=${ALICE}&ada=3&network=preprod`);
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
  await expect(page.getByTestId("review-button")).toHaveText("Review");
  release();
  // Its answer comes, and nothing of it shows.
  await page.waitForTimeout(500);
  await expect(page.getByTestId("review")).toHaveCount(0);
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
  await expect(page.getByTestId("form-problem")).toHaveCount(0);
});

// The wallet is read again only at Review. A wallet that held nothing at Connect, paid into since, stayed "nothing
// this page can spend" with Review off, until it was disconnected and connected again.
test("reviews from a wallet that held nothing at connect and holds enough now", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { utxos: [], later: { utxos: [utxo(CHANGE, { index: 0, lovelace: 20_000_000 })] } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet")).toContainText("This wallet has nothing this page can spend.");
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-0")).toContainText("2 ₳");
});

test("says a wallet that still holds nothing can't pay", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { utxos: [] });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("form-problem")).toHaveText(WORDS["pay.short.ada"]!);
  await expect(page.getByTestId("wallet")).toContainText("This wallet has nothing this page can spend.");
});

// The wallet answers for the account it's on as it's asked. The UTxOs were read again at review and the change
// address wasn't: after a switch in the wallet, the payment spent the new account and left its change at the old one.
test("sends the change where the wallet says at review, not where it said at connect", async ({ page }) => {
  await fakeServer(page);
  // Another account's address: the same network and kind, another payment key.
  const other = `${CHANGE.slice(0, 2)}${"ab".repeat(28)}${CHANGE.slice(58)}`;
  await fakeWallet(page, { later: { change: other } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  const [signed] = (await seen(page)).signed;
  expect(signed).toContain(other);
  expect(signed).not.toContain(CHANGE);
});

const lovelaceOf = (ada: string): bigint => {
  const [whole = "0", fraction = ""] = ada.replaceAll(",", "").split(".");
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
};
const adaOf = (lovelace: bigint): string => `${lovelace / 1_000_000n}.${(lovelace % 1_000_000n).toString().padStart(6, "0")}`;

/**
 * Asks for more ADA than the wallet holds, then for all it holds but a little, and reviews each: `words` is the
 * language the page is in. The first is said at once, with what the page can spend; the second fits, and its fee
 * and what must stay don't, which only the builder can tell. Either way the builder's refusal is the page's words.
 */
async function asksTooMuch(page: Page, words: Record<string, string>): Promise<void> {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&network=preprod`);
  await page.getByTestId("connect-demo").click();
  const amount = page.getByTestId("recipient-0").locator("input").first();
  await amount.fill("40000000");
  const over = page.getByTestId("ada-over");
  await expect(over).toContainText(words["pay.ada.warn.over"]!.split("{{amount}}")[0]!.trim());
  // What it can spend, from the note: "…: 1,234.5 ₳."
  const held = lovelaceOf(/([\d,]+(?:\.\d+)?)\s*₳/.exec(await over.innerText())![1]!);
  expect(held).toBeGreaterThan(5_000_000n);
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("form-problem")).toHaveText(words["pay.short.ada"]!);
  await expect(over).toBeVisible();

  await amount.fill(adaOf(held - 50_000n));
  await expect(over).toHaveCount(0);
  await expect(page.getByTestId("form-problem")).toHaveCount(0);
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("form-problem")).toHaveText(words["pay.short.ada"]!);
  await expect(page.getByTestId("review")).toHaveCount(0);
}

// A payment the builder refuses came back as core's own sentence: "Not enough ADA in the Cardano account for this
// payment, its fee and the change", about a place this page has none of.
test("says in its own words when the payment asks for more ADA than the wallet can pay", async ({ page }) => {
  await asksTooMuch(page, WORDS);
});

test.describe("in Spanish", () => {
  test.use({ locale: "es-ES" });

  // And in English whatever the page's language.
  test("says a payment's refusal in the page's language", async ({ page }) => {
    await asksTooMuch(page, SPANISH);
    await expect(page.getByTestId("form-problem")).not.toContainText("Not enough ADA");
  });
});

// The note of more ADA than the wallet holds is from what it held at Connect, and the wallet is read again only at
// Review: were Review to wait on the note, a wallet topped up since could never be read again.
test("reads the wallet again at review, however little it held at connect", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, {
    utxos: [utxo(CHANGE, { index: 0, lovelace: 5_000_000 })],
    later: { utxos: [utxo(CHANGE, { index: 0, lovelace: 5_000_000 }), utxo(CHANGE, { index: 1, lovelace: 20_000_000 })] },
  });
  await page.goto(`./#to=${TEST_NAME}&ada=8&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("ada-over")).toContainText("5 ₳");
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-0")).toContainText("8 ₳");
  // Back on the form, the note is gone: it holds 25 ₳ now.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("ada-over")).toHaveCount(0);
});

// What a review said was about the wallet as it was: it stayed up through the Disconnect and Connect it asked for.
test("takes a review's refusal down when the wallet is disconnected", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { utxos: [utxo(CHANGE, { index: 0, lovelace: 5_000_000 })] });
  await page.goto(`./#to=${TEST_NAME}&ada=4.99&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("form-problem")).toHaveText(WORDS["pay.short.ada"]!);
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByTestId("form-problem")).toHaveCount(0);
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  await expect(page.getByTestId("form-problem")).toHaveCount(0);
});

// The names were read once a network, and Try again showed only after a read that failed: a Seedelf made since
// stayed "No Seedelf by that name" until the page was loaded again, and nothing said to.
test("looks again for a Seedelf made since the page read the names", async ({ page }) => {
  const server = await fakeServer(page);
  server.empty = true;
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await expect(page.getByTestId("name-0-lookup")).toHaveText("No Seedelf by that name on Preprod.");
  server.empty = false;
  await page.getByTestId("look-again-0").click();
  await expect(page.getByTestId("name-0-lookup")).toHaveText("Found on Preprod: This is a test.");
  await expect(page.getByTestId("look-again-0")).toHaveCount(0);
  expect(server.calls).toEqual(["GET /pay/v1/preprod/names", "GET /pay/v1/preprod/names"]);
});

// "It wasn't sent", it said, of a submit the wallet rejected: a wallet whose server took the transaction and then
// timed out rejects all the same, and Back then Review builds a second payment.
test("says a payment may have gone out when the wallet signs it and then can't send it", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();

  await expect(page.getByTestId("pay-problem")).toHaveText(
    "Demo signed it but couldn't confirm it was sent. Check this transaction before you pay again. It said: timed out",
  );
  await expect(page.getByTestId("maybe-sent-tx")).toHaveText(/^[0-9a-f]{64}$/);
  const link = page.getByTestId("review").getByRole("link", { name: /Cardanoscan/ });
  await expect(link).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${await page.getByTestId("maybe-sent-tx").innerText()}`);
  await expect(page.getByTestId("paid")).toHaveCount(0);
  // Pay again, here, sends the transaction it showed: never another one.
  await page.getByTestId("pay").click();
  await expect.poll(async () => (await seen(page)).submitted.length).toBe(2);
  const wallet = await seen(page);
  expect(wallet.submitted[1]).toBe(wallet.submitted[0]);
  expect(wallet.signed[1]).toBe(wallet.signed[0]);
});

// Back from that review left nothing of it: the form, and the review of another payment built next, said nothing of
// a payment that may already have gone out.
test("keeps saying a payment may have gone out: on the form, on the next review, and once another is sent", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" }, submitFails: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  const first = await page.getByTestId("maybe-sent-tx").innerText();
  // Its own review says it once, where it shows the id.
  await expect(page.getByTestId("maybe-sent-before")).toHaveCount(0);

  await page.getByRole("button", { name: "Back" }).click();
  const before = page.getByTestId("maybe-sent-before");
  await expect(before).toContainText("A payment you signed here may already have gone out. Check it before you pay again.");
  await expect(before.getByRole("link")).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${first}`);
  // Another payment, built anew: its review says it too.
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review")).toBeVisible();
  await expect(before.getByRole("link")).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${first}`);
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  await expect(page.getByTestId("paid-tx")).not.toHaveText(first);
  // Another payment sent says nothing of the first: it's still said.
  await page.getByRole("button", { name: "Pay again" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue("");
  await expect(before.getByRole("link")).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${first}`);
});

test("ends a payment's doubt when that payment itself is sent at a later try", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" }, submitFails: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  const first = await page.getByTestId("maybe-sent-tx").innerText();
  // Pay, on its own review: the same transaction, and this time the wallet sends it.
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid-tx")).toHaveText(first);
  await page.getByRole("button", { name: "Pay again" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue("");
  await expect(page.getByTestId("maybe-sent-before")).toHaveCount(0);
});

// One slot held the payment in doubt, and the next one's rejection took it: the first, which may be why the second
// was rejected, was nowhere on the page.
test("keeps each payment that may have gone out, a second one's rejection not ending the first", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  const first = await page.getByTestId("maybe-sent-tx").innerText();
  await page.getByRole("button", { name: "Back" }).click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("maybe-sent-tx")).not.toHaveText(first);
  const second = await page.getByTestId("maybe-sent-tx").innerText();
  // The second's review shows its own id, and the first's line above it.
  const before = page.getByTestId("maybe-sent-before");
  await expect(before).toHaveCount(1);
  await expect(before.getByRole("link")).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${first}`);
  // The form: both.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(before).toHaveCount(2);
  const links = await before.getByRole("link").evaluateAll((all) => all.map((a) => a.getAttribute("href")));
  expect(links).toEqual([first, second].map((id) => `https://preprod.cardanoscan.io/transaction/${id}`));
});

// The page keeps nothing between visits: loaded again, it has no word left of a payment that may have gone out, or
// of one the wallet is sending. So the browser asks before it leaves, then and only then.
test("has the browser ask before leaving a payment that may have gone out, and at no other time", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" }, submitFails: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  /** Whether leaving now would be asked about: a `beforeunload` a listener of the page's cancels. */
  const asks = () =>
    page.evaluate(() => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    });
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review")).toBeVisible();
  expect(await asks()).toBe(false);
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("maybe-sent-tx")).toBeVisible();
  await expect.poll(asks).toBe(true);
  // Still, on the form Back leads to.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("maybe-sent-before")).toBeVisible();
  await expect.poll(asks).toBe(true);
});

test("has the browser stop asking once the payment in doubt is itself sent", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" }, submitFails: 1 });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  const asks = () =>
    page.evaluate(() => {
      const leaving = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(leaving);
      return leaving.defaultPrevented;
    });
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("maybe-sent-tx")).toBeVisible();
  await expect.poll(asks).toBe(true);
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  await expect.poll(asks).toBe(false);
});

// A new link is read whatever the page is doing, but never from under a payment: one that may have gone out, whose
// id went with it, or one the wallet was sending, which the payer then never saw Paid.
test("doesn't read a new link from under a payment that may have gone out, until its screen is left", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { submitError: { code: 2, info: "timed out" } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  const id = await page.getByTestId("maybe-sent-tx").innerText();

  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `to=${ALICE}&ada=3&network=preprod`);
  // Seen, and waiting: the payment's screen is still there, where the form would have been back at once.
  await expect(page.locator(".page")).toHaveAttribute("data-link-waiting", "true");
  await page.waitForTimeout(300);
  await expect(page.getByTestId("maybe-sent-tx")).toHaveText(id);
  // Left: the page reads the link the address bar shows, and still says what may have gone out.
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
  await expect(page.getByTestId("recipient-0").getByRole("textbox", { name: "Amount" })).toHaveValue("3");
  await expect(page.getByTestId("maybe-sent-before").getByRole("link")).toHaveAttribute("href", `https://preprod.cardanoscan.io/transaction/${id}`);
});

// A wallet that didn't sign says so on the review. A new link waiting was read the moment the signing ended, and the
// new link's form took that line's place: nothing said the first payment hadn't been made.
test("keeps a wallet's refusal on screen though a new link is waiting, until Back", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page, { signError: { code: 2, info: "user declined" } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("pay-problem")).toHaveText("Demo didn't sign, so nothing was sent.");
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `to=${ALICE}&ada=3&network=preprod`);
  await expect(page.locator(".page")).toHaveAttribute("data-link-waiting", "true");
  await page.waitForTimeout(300);
  await expect(page.getByTestId("pay-problem")).toHaveText("Demo didn't sign, so nothing was sent.");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
});

test("reads a link put in the tab once a payment is paid at Pay again, where it would have tidied the address", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `to=${ALICE}&ada=3&network=preprod`);
  await expect(page.locator(".page")).toHaveAttribute("data-link-waiting", "true");
  await expect(page.getByTestId("paid")).toBeVisible();
  await page.getByRole("button", { name: "Pay again" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue(ALICE);
  expect(await page.evaluate(() => window.location.hash)).toContain(ALICE);
});

// Changed, and changed back to the link just paid: nothing new to read, so Pay again starts an empty form.
test("starts an empty form at Pay again when the link in the tab is back to the one paid", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  const paid = `to=${TEST_NAME}&ada=2&network=preprod`;
  await page.goto(`./#${paid}`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("review-button").click();
  await page.getByTestId("pay").click();
  await expect(page.getByTestId("paid")).toBeVisible();
  const waiting = page.locator(".page[data-link-waiting]");
  await page.evaluate((to) => {
    window.location.hash = to;
  }, `to=${ALICE}&ada=3&network=preprod`);
  await expect(waiting).toHaveCount(1);
  await page.evaluate((to) => {
    window.location.hash = to;
  }, paid);
  await expect(waiting).toHaveCount(0);
  await page.getByRole("button", { name: "Pay again" }).click();
  await expect(page.getByTestId("name-0")).toHaveValue("");
  expect(await page.evaluate(() => window.location.hash)).toBe("");
});

// A failed load of the WebAssembly was kept: every Connect after it failed until the page was loaded again, each
// naming the wallet for it, "Demo didn't connect: Failed to fetch".
test("loads its own files again after a load that failed, and doesn't name the wallet for it", async ({ page }) => {
  await fakeServer(page);
  await fakeWallet(page);
  // Its two files that load at Connect, together: the WebAssembly, and the token registry's decimals.
  const asked = { wasm: 0, decimals: 0 };
  let failing: Array<"wasm" | "decimals"> = [];
  await page.route("**/*.wasm", (route) => {
    asked.wasm += 1;
    return failing.includes("wasm") ? route.abort() : route.continue();
  });
  await page.route("**/token-decimals*", (route) => {
    asked.decimals += 1;
    return failing.includes("decimals") ? route.abort() : route.continue();
  });
  await page.goto("./");
  // Neither loads; then the WebAssembly does and the decimals still don't.
  for (const down of [["wasm", "decimals"], ["decimals"]] as const) {
    failing = [...down];
    await page.getByTestId("connect-demo").click();
    await expect(page.getByTestId("wallet-problem")).toHaveText("The page didn't finish loading. Check your connection, then try again.");
    await expect(page.getByTestId("wallet-problem")).not.toContainText("Demo");
    await expect(page.getByTestId("connect-demo")).toBeEnabled();
  }
  failing = [];
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  await expect(page.getByTestId("wallet-problem")).toHaveCount(0);
  // Each asked for again after it failed, and not once it had loaded: the WebAssembly twice, the decimals three times.
  expect(asked).toEqual({ wasm: 2, decimals: 3 });
});

// One UTxO the page can't read failed the whole wallet, at Connect and at every Review: and anyone can send one.
test("leaves out a UTxO it can't read, and pays from the rest", async ({ page }) => {
  await fakeServer(page);
  // Data nested deeper than the page reads: a list in a list, 200 times.
  const deep = utxo(CHANGE, { index: 0, lovelace: 2_000_000, datum: `${"81".repeat(199)}80` });
  await fakeWallet(page, { utxos: [...UTXOS, deep] });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  await expect(page.getByTestId("wallet-unread")).toHaveText("1 of its UTxOs can't be read here, so it's left out.");
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-0")).toContainText("2 ₳");
});

// The payment is built from the form as it was at the click. A Disconnect while it was built was undone by the
// review that followed, and a row changed then was ignored by it.
test("holds the form still while a payment is built", async ({ page }) => {
  const server = await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  let release = (): void => undefined;
  server.slow = new Promise<void>((done) => {
    release = done;
  });
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-button")).toHaveText("Building the payment…");
  await expect(page.locator(".form")).toHaveAttribute("inert", "");
  // A click where Disconnect is lands on nothing.
  await page.getByRole("button", { name: "Disconnect" }).click({ force: true });
  await expect(page.getByTestId("wallet-connected")).toHaveText("Demo on Preprod");
  release();
  await expect(page.getByTestId("review-0")).toContainText("2 ₳");
});

// The page reads the wallet again at review. A token picked and spent since had no box and held nothing back: the
// first review failed, the next paid the ADA without the token, and nothing on the form said it was gone.
test("waits for a token to be taken off once the wallet no longer holds it", async ({ page }) => {
  await fakeServer(page);
  const ada = utxo(CHANGE, { index: 0, lovelace: 10_000_000 });
  const token = { policy: "ab".repeat(28), name: "544f4b", quantity: 100 };
  await fakeWallet(page, { utxos: [ada, utxo(CHANGE, { index: 1, lovelace: 2_000_000, token })], later: { utxos: [ada] } });
  await page.goto(`./#to=${TEST_NAME}&ada=2&network=preprod`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("add-token-0").click();
  const picker = page.getByRole("dialog", { name: "Add tokens" });
  await picker.getByTestId("token-picker").getByRole("button").first().click();
  await picker.getByRole("button", { name: "Add 1 token" }).click();
  await page.locator('[data-testid^="token-0-"] input').fill("5");
  await page.getByTestId("review-button").click();

  await expect(page.getByTestId("form-problem")).toHaveText(WORDS["pay.short.token"]!);
  const gone = page.locator('[data-testid^="gone-0-"]');
  await expect(gone).toContainText("TOK");
  await expect(gone).toContainText("The wallet no longer holds this token. Take it off.");
  await expect(page.locator('[data-testid^="token-0-"]')).toHaveCount(0);
  await expect(page.getByTestId("review-button")).toBeDisabled();

  await gone.getByRole("button", { name: /^Remove / }).click();
  await expect(gone).toHaveCount(0);
  await expect(page.getByTestId("form-problem")).toHaveCount(0);
  await page.getByTestId("review-button").click();
  await expect(page.getByTestId("review-0")).toContainText("2 ₳");
  await expect(page.locator(".summary__token")).toHaveCount(0);
});

// A token off the wallet's own list had no decimals here: 12.5 of one read "12,500,000 held", and 10 typed sent
// 0.00001 of it.
test("types and shows a token off the wallet's list by the token registry's decimals", async ({ page }) => {
  test.skip(!MAINNET, "the mainnet build's: the registry's decimals are mainnet's");
  await fakeServer(page);
  const registry = read("../../../../seedelf-data/api/data/token-decimals.json") as Record<string, number>;
  const listed = new Set((read("../../extension/src/tokens/list.json") as { mainnet: Array<{ policy: string; name: string }> }).mainnet.map((t) => `${t.policy}${t.name}`));
  const [unit] = Object.entries(registry).find(([unit, decimals]) => decimals === 6 && !listed.has(unit) && unit.length > 56)!;
  const token = { policy: unit.slice(0, 56), name: unit.slice(56), quantity: 12_500_000 };
  await fakeWallet(page, {
    networkId: 1,
    utxos: [utxo(MAINNET_CHANGE, { index: 0, lovelace: 10_000_000 }), utxo(MAINNET_CHANGE, { index: 1, lovelace: 2_000_000, token })],
  });
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await page.getByTestId("connect-demo").click();
  await page.getByTestId("add-token-0").click();
  const picker = page.getByRole("dialog", { name: "Add tokens" });
  await picker.getByTestId("token-picker").getByRole("button").first().click();
  await picker.getByRole("button", { name: "Add 1 token" }).click();
  await expect(page.locator('[data-testid^="note-0-"]')).toHaveText("12.5 held");
  await page.locator('[data-testid^="token-0-"] input').fill("10");
  await page.getByTestId("review-button").click();
  await expect(page.locator(".summary__token")).toHaveText(/^10 \S/);
  await page.getByTestId("pay").click();
  await expect(page.locator(".summary__token")).toHaveText(/^10 \S/);
  // Ten of it, in its smallest unit: 10,000,000, as CBOR writes the number.
  expect((await seen(page)).signed[0]).toContain(`${unit.slice(56)}1a00989680`);
});

// A mainnet Seedelf's link names no network (the wallet writes one for preprod alone), and read as no preference:
// a wallet on preprod was told only "No Seedelf by that name on Preprod."
test("says a link to a mainnet Seedelf is mainnet's when the wallet is on preprod", async ({ page }) => {
  test.skip(!MAINNET, "the mainnet build's");
  await fakeServer(page);
  await fakeWallet(page);
  await page.goto(`./#to=${TEST_NAME}&ada=2`);
  await expect(page.getByTestId("network")).toHaveText("Mainnet");
  await page.getByTestId("connect-demo").click();
  await expect(page.getByTestId("wallet-problem")).toHaveText("This link is for Mainnet, and Demo is on Preprod.");
  await expect(page.getByTestId("network")).toHaveText("Preprod");
});

test("shows nothing inside another site's frame", async ({ page, baseURL }) => {
  await page.setContent(`<iframe src="${baseURL}" width="400" height="400"></iframe>`);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#root")).toBeAttached();
  await page.waitForTimeout(500);
  await expect(frame.locator("#root")).toBeEmpty();
});
