// The pay page, built, over a fake browser wallet and the data layer's server (support.ts). Run for the build made:
// preprod alone (VITE_ENABLE_MAINNET unset), or mainnet and preprod, each with tests of its own (`MAINNET`).

import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";
import { ALICE, fakeServer, fakeWallet, MAINNET, TEST_NAME, WITNESSES } from "./support";

const LOOKING = JSON.parse(readFileSync(new URL("../src/i18n/own/en.json", import.meta.url), "utf8"))["pay.recipient.looking"] as string;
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

test("shows nothing inside another site's frame", async ({ page, baseURL }) => {
  await page.setContent(`<iframe src="${baseURL}" width="400" height="400"></iframe>`);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("#root")).toBeAttached();
  await page.waitForTimeout(500);
  await expect(frame.locator("#root")).toBeEmpty();
});
