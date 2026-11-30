# Chunk 57 · New elf images

**Status: ⬜ not started.** Future work: nothing is built and no image is made yet. Written 2026-11-30 at the owner's ask. This plan lands on its own branch, `web-wallet/elf-images` from `main`. Each step below gets its own branch, `web-wallet/elf-images-<step>`, and its own PR into `main`, as chunk 53's steps do.

**What the owner asked (2026-11-30):** "We need to make a chunk for future work that will make updated icons for the images of the brand and the images for the web wallet. We are just going to change the hooded elf images. It is used in many places so it may require some interation on the image generation."

**The frame:**
- **The hooded elf is one drawing** [code]: a hooded elf, its face in shadow with lit eyes, pointed ears, a leaf at its chin, inside a ring of beads, in navy and teal. All four images in [brand/](../../brand/README.md) carry it, and every other copy in the inventory below is made from them.
- **Only the elf changes.** The "Seedelf Wallet" lettering, the layouts of the store images and the wallet's screens stay. The palette stays unless call 1 moves it.
- **It will take rounds.** The owner expects to go back and forth on the candidates. 57b plans for several rounds, and keeps each round's prompts, sources and picks.
- **No string changes, and no privacy policy entry** [code]: the images are files inside the extension, nothing is fetched for them, and their alt texts stay.

**The marks:**
- **[code]:** read or looked at in this repository.
- **[assumed]:** nothing here proves it.
- **[choice]:** a call this plan makes, which the owner can overturn.

## Where the elf is

Found by searching the repository from `main` at `607ae75e` [code]: every tracked image file, and every reference to one in the code, the tests, CI and the docs. **30 files in the repository carry the elf.** Paths are from `seedelf-platform/seedelf-web-wallet/` unless they say otherwise.

### The masters, in brand/

| # | File | Format, size | What it is | Read by |
|---|---|---|---|---|
| 1 | `brand/mystical_seed_elf_emblem.png` | PNG with alpha, 1254 × 1254 | The elf alone, on transparency | The source of the extension's icons and emblem (6 to 10, resized by hand); `e2e/store-images.spec.ts`, for cardano.org's icon (29) |
| 2 | `brand/hooded_seed_elf_guardian_icon.png` | PNG with no alpha, 1254 × 1254 | The elf on a rounded blue square with a glow, black in the corners | `store-images.spec.ts`, for the Web Store's icon (12) |
| 3 | `brand/seedelf_wallet_gradient_tech_logo.png` | PNG with alpha, 2172 × 724 | The elf and the "Seedelf Wallet" lettering, in colour | The source of the wordmark (11), by hand |
| 4 | `brand/seedelf_wallet_logo.png` | PNG with alpha, 2172 × 724 | The same in navy `#011833` alone | Nothing in the repository: print and one-colour use |
| 5 | `Seedelf-Wallet-Logo-Set.zip` | ZIP, 3.5 MB | Byte-for-byte copies of 1 to 4 | Nothing in the repository names it |

The repository doesn't say how 1 to 4 were made or under what terms. They came in with chunk 5 (`db18375c`).

### Made from them by hand, in extension/public/

[brand/README.md](../../brand/README.md)'s *For contributors*: resized with Pillow, the emblem cropped to its alpha box and centred on a square, the wordmark cropped, scaled to 720 px and its navy lettering made near-white. No script does it.

| # | File | Format, size | Where it shows |
|---|---|---|---|
| 6 | `extension/public/icons/icon-16.png` | PNG, 16 × 16, 914 B | The manifest's `icons` and `action.default_icon` (`src/manifest.ts:16`): the toolbar and the extension's icon |
| 7 | `extension/public/icons/icon-32.png` | PNG, 32 × 32, 2,728 B | The same |
| 8 | `extension/public/icons/icon-48.png` | PNG, 48 × 48, 5,286 B | The same; the top bar's mark, drawn at 28 px (`src/ui/App.tsx:218`); and the dApp connector's `window.cardano.seedelf.icon`, inlined into the page's script (`src/content/page.ts:8`), which is what a site shows in its wallet list |
| 9 | `extension/public/icons/icon-128.png` | PNG, 128 × 128, 24,196 B | The manifest's icons |
| 10 | `extension/public/brand/emblem.png` | PNG, 256 × 256, 70 KB | Unlock at 88 px (`src/ui/screens/Unlock.tsx:99`), the startup error at 72 px (`App.tsx:403`), and the loading splash at 84 px inside its CSS ring (`src/ui/components/Splash.tsx:70`) |
| 11 | `extension/public/brand/wordmark-on-dark.png` | PNG, 720 × 236, 106 KB | Welcome, at 360 × 118 (`src/ui/screens/Onboarding.tsx:58`); the store's screenshots and promo tile (12 to 28); media/'s sources |

### Made by `npm run store:images`

`e2e/store-images.spec.ts`, the Playwright project `store`, writes these from 2, 1, 11 and the side panel's own screens ([development.md](../development.md#releasing-to-the-web-store)'s step 5).

| # | File | Format, size | What's in it | Used for |
|---|---|---|---|---|
| 12 | `docs/store/images/icon-128.png` | PNG with alpha, 128 × 128 | 2's square at 96 × 96, in 16 px of padding | The Web Store's store icon, uploaded on the dashboard |
| 13 | `docs/store/images/promo-small-440x280.png` | PNG, 440 × 280 | The wordmark (11) on navy | The small promo tile |
| 14–18 | `docs/store/images/screenshot-1.png` to `-5.png` | PNG, 1280 × 800 | The wordmark (11) at the top left, and the side panel, whose top bar shows the mark (8) | The English screenshots |
| 19–23 | `docs/store/images/es/screenshot-1.png` to `-5.png` | The same | The same | The Spanish screenshots |
| 24–28 | `docs/store/images/ja/screenshot-1.png` to `-5.png` | The same | The same | The Japanese screenshots |
| 29 | `brand/cardano-org/seedelf-wallet.png` | PNG with alpha, 512 × 512 | The emblem (1) in 472 px | cardano.org's icon, copied into cardano-org PR #1027 |
| 30 | `brand/cardano-org/seedelf-wallet.webp` | WebP, 2048 × 1440 | Three of the screens, each with the top bar's mark | cardano.org's screenshot, in the same PR |

### What pins them

- **`extension/tests/manifest.test.ts`:** the four icon paths, the action's icon the same as the extension's, and that each file exists (lines 31–37 and 173–178). Not their pixels.
- **`e2e/store-images.spec.ts`:** the two masters' geometry, written into the code. The guardian's rounded square spans (24, 21) to (1228, 1221) of its canvas, with corners a fifth of its side; the emblem's trim box is 1084 × 1189 at (73, 23). New masters need new numbers, or none (57e). It also holds cardano.org's WebP to 2048 × 1440 and under 500,000 bytes.
- **`extension/vite.config.ts:75`'s `assetsInlineLimit: 16_384`** for the content scripts: icon-48.png must stay under 16 KiB to be inlined into the page's script. Nothing tests it today (57c).
- **No test compares an image's pixels or hash:** there's no `toHaveScreenshot` or `toMatchSnapshot` anywhere.
- **CI:** brand/ and public/ are under `seedelf-platform/` and aren't Markdown, so a PR that changes their images runs the whole Web Wallet check ([web-wallet.yml](../../../../.github/workflows/web-wallet.yml)'s `changes` job). media/ is skipped.

### The docs that describe them

None embeds an image: no README or doc in the repository shows the elf. These describe it, and 57e keeps them true:
- [brand/README.md](../../brand/README.md): both tables, the sizes, the colours, and *For contributors*.
- [store/README.md](../store/README.md)'s *Graphic assets*: "the guardian artwork in 96×96".
- [flows.md](../flows.md)'s splash line: "the emblem on navy with a teal arc circling it".
- [architecture.md](../architecture.md)'s *Our own brand*.
- [extension/README.md](../../extension/README.md)'s `public/` line: "icons and logos resized from ../brand".
- [development.md](../development.md#releasing-to-the-web-store)'s step 5, the images.
- [media/README.md](../../media/README.md)'s *For contributors*: its images take the brand files by relative path.

### Out of scope: media/

- **`media/x/private-contracts/01-the-loop.png` to `06-private-again.png`** (3200 × 1800), a thread already posted on X. A record: never edited, never rendered again.
- **Their HTML in `src/` reads `emblem.png` and `wordmark-on-dark.png` from `extension/public/brand/`** by relative path. After the swap that HTML draws the new elf and the posted PNGs keep the old one. That's expected, and nobody renders them again.

### Looked at, and not the elf

- **The CLI's local signing site:** `seedelf-platform/seedelf-cli/static/favicon.ico`, a 48 × 48 ICO of a cartoon monkey, which `web_server.rs` serves. Not the elf, so not touched.
- **Nothing else:** no image at the repository's root, in `seedelf-contracts/`, `seedelf-data/` or `seedelf-verification/`. The QR code has no logo in its middle, the UI's other icons are Lucide's (`src/ui/components/Icons.tsx`), and the extension's `index.html` names no favicon.

### Copies outside the repository

- **The Web Store's listing:** the store icon, the promo tile and the 15 screenshots, as uploaded. Only the owner's next upload changes them.
- **cardano.org:** PR #1027's copies of 29 and 30. Only a PR upstream changes them (call 6).
- **Released packages:** the uploaded zips, the owner's copies in `extension/release/`, and every `web-wallet/<version>` tag. Never rewritten: the new elf ships in a later version.
- **[assumed] Anything else outside git that shows the elf,** such as an X picture, the Discord server's icon, the GitHub repository's social preview, or the website cardano.org's entry links to. The repository can't tell. They're the owner's to list and change.

## The brief

A draft, for the owner to change in 57a.

- **Keep, so users still know it** (call 1):
  - a hooded elf, its face in shadow, its eyes lit;
  - the leaf, the seed in Seedelf;
  - the palette ([brand/README.md](../../brand/README.md)): navy `#011833` and `#000c2c`, teal `#00c4bc` and `#00a8a0`, deep green-teal `#01836e`. The wallet's colours come from these.
- **Change:**
  - fewer, bolder shapes. The ring of beads, the leaf's veins and the glow are lost below 48 px: icon-16.png is a teal blob today [code];
  - flat fills, or few gradients, so it can be a vector and has a one-colour version;
  - whatever the owner wants different, in their words, at 57a.
- **It must:**
  - read at 16 px on a light and on a dark toolbar, as a shape that is still an elf [assumed: Chrome's toolbar follows its light or dark theme]. A 16 and 32 px cut of its own, if the full drawing doesn't;
  - be square and centred, on transparency, with nothing in its corners to crop;
  - work in one colour: navy, and near-white on dark;
  - sit inside the splash's spinning ring: an 84 px image in a 132 px ring (`Splash.tsx`, `styles.css`'s `.splash__mark`). Today's elf has a ring of its own inside it;
  - look like no other wallet's or project's mark. Never Lace's ([development.md](../development.md#rules-for-a-change-to-the-screens): its name, logo, palette and fonts are never ours). No prompt names another brand, product or artist [choice].
- **What the masters must hold** (57d):
  - the elf alone, which replaces 1;
  - the elf on its rounded square, for the store icon, which replaces 2;
  - the elf with the lettering, in colour and in one colour, which replace 3 and 4;
  - the small cut, if 57b's sheets show one is needed.

## What the sizes must meet

**From the repository's own docs** [code]:
- **The Web Store** ([store/README.md](../store/README.md), *Graphic assets*): a 128 × 128 store icon with 96 × 96 of art in 16 px of transparent padding; 1280 × 800 screenshots; a 440 × 280 small promo tile; no marquee tile and no video.
- **Google's checklist, as the repository keeps it** (`extension/.claude/skills/chrome-extensions/references/webstore/review-checklist.md`): the store icon a 128 × 128 PNG, "readable at small sizes"; screenshots current, since "outdated screenshots can trigger rejection"; no other company's logos.
- **The same skill's `references/extensions/icons.md`:** each icon file matches the size the manifest declares, and the store takes PNG.
- **cardano.org** ([brand/README.md](../../brand/README.md) and `store-images.spec.ts`): a square icon of at least 128 px; a 2048 × 1440 WebP screenshot under 500 KB.
- **The extension's pages** ([development.md](../development.md#rules-for-a-change-to-the-screens)): images only from the extension itself (`img-src 'self' data:`).

**Anything else about Chrome's or the store's image rules is [assumed],** to check against Chrome's own documentation at 57a. For example: whether a new store icon goes through review again, and whether the store minds a store icon that differs from the toolbar's (it does today: 12 is the square, 9 the bare elf).

## Steps

### 57a ⬜ The brief and who draws it (docs only)

- The owner answers calls 1 to 3, and the brief above becomes final here, in the owner's words where they give them.
- The [assumed] store rules are checked against Chrome's documentation, and written here with their links.
- The round record's template goes in this plan (57b).

**Done means:** the brief is final, and the owner has named the tool or the designer.

### 57b ⬜ Candidates, in rounds

- **Each round:** 4 to 6 candidates from the brief's words [choice].
- **The owner sees each round on one sheet** [choice]: every candidate at full size, then at 128, 48, 32 and 16 px on a light and a dark background, and at 28 px in a copy of the top bar. It's rendered with the extension's Playwright in the scratchpad, as the screen harness is, and nothing of it is committed.
- **The owner picks one, or says what to change.** The next round starts from those words. No fixed number of rounds: it ends when the owner says "this one".
- **The record, a section a round in this plan:**
  - the date;
  - the tool, its model or version, and its terms that day (the page saved beside the candidates);
  - each prompt in full, with its settings: seed, size, any image given as a reference;
  - the candidates' file names;
  - the owner's words, and what the next round changes.
- **Where the files go** [choice]: the candidates beside the repository, in `../Seedelf-Wallet-brand/chunk-57/round-<n>/`, as the reviews folder is, not in git. Each round is megabytes that every clone would carry for good. The chosen candidate's raw output goes into git in 57d.
- **The PR:** the rounds' record, as one docs PR once the owner has picked.

**Done means:** the owner's pick, in their words, with its round.

### 57c ⬜ The script, on today's art

A PR that changes no image's look: it makes the files that are made by hand today, from today's masters.

- **`npm run brand`** in `extension/` (`scripts/brand.mjs`): from the masters, it writes 6 to 11 and the zip (5), and from 57d's SVG masters, brand/'s four PNGs (1 to 4) too. It renders with the Chromium that the extension's Playwright already installs, as `store:images` and `media/render.mjs` do, so no new dependency [choice]. It reads an SVG master or a PNG one, so it runs on today's PNGs in brand/ now and on `brand/source/`'s SVGs after 57d.
- **Run on today's masters,** its output is checked by eye against today's files: the same crop and the same placement. Then the swap changes only the art.
- **Tests:**
  - each icon's PNG is the size its manifest key names, read from its header;
  - icon-48.png is under `vite.config.ts`'s 16,384-byte inline limit, so the connector's icon stays inside the page's script;
  - the built `cip30-page.js` carries a `data:image/png` icon [choice].
- **Docs:** brand/README.md's *For contributors* and extension/README.md's `public/` line say `npm run brand` instead of Pillow by hand.

**Done means:** the suite passes, and the files it wrote match today's by eye.

### 57d ⬜ The masters

- **The pick redrawn as SVG** [choice]. An image tool's output is a raster, and tracing its gradients makes a heavy, blotchy SVG. So it's drawn again as a vector: in the tool's own vector mode if it has one, by Claude writing the SVG, or by a designer (call 2).
- **The lettering stays as it is.** The repository doesn't name its typeface. Either the owner names the font and it's set again in the SVG, or the letters are traced from 3's 2172 px PNG and cleaned up.
- **The small cut** for 16 and 32 px, drawn on their pixel grids, if 57b's sheets show the full drawing doesn't read there.
- **If no clean vector can be had,** a 2048 px PNG on transparency is the master [choice], and the script scales it down.
- **Where they go:** `brand/source/`, beside the chosen candidate's raw output and a line naming its round. Nothing that ships changes in this PR.

**Done means:** the owner's yes, with the masters shown on 57b's sheet beside the pick.

### 57e ⬜ The swap

- **`npm run brand` on 57d's masters:** brand/'s four PNGs made again at their sizes (1254 × 1254 and 2172 × 724) and under their names [choice: every path that reads them stays], the zip, and the extension's six files.
- **`store-images.spec.ts`'s numbers** for the new masters, or none if the masters fill their canvas with no margin to crop [choice].
- **The top bar's mark from a sharper source** [choice]: it draws icon-48 at 28 px, which a 2× screen stretches to 56. Point `App.tsx:218` at icon-128.png, or at a 64 px copy the script writes.
- **Docs:** brand/README.md's tables and sizes; store/README.md's store icon line, if "the guardian artwork" no longer says what it is; flows.md's splash line, if the ring changes.
- **No store images yet:** they're made once, at the release (57g).

**Done means:** `npm run typecheck`, `npm test` and the e2e tests on a dev and a store build pass, and 57f's check is done on this PR before it merges. The store build's e2e runs without `npm run package`, so the owner's zips in `extension/release/` stay as they are.

### 57f ⬜ Every surface by eye

Not a PR of its own: a check 57e's PR and 57g's release each record. The screenshots are kept beside the round records, and the PR names each surface looked at.

- **Chrome:** the toolbar in a light and a dark theme, pinned and in the extensions menu; `chrome://extensions`; the side panel's own header [assumed: these are where Chrome shows the manifest's icons].
- **The side panel:** the top bar at full width and narrow (where the wordmark goes and the mark stays, `styles.css`), unlock, the splash with its ring, welcome's wordmark, the startup error.
- **The wallet in a tab:** the tab's icon [assumed: Chrome shows the extension's icon, since `index.html` names none].
- **A dApp's wallet list,** through the connector: the inlined icon.
- **GitHub, in its light and dark themes:** brand/'s transparent PNGs, whose navy parts can vanish on dark.
- **At 57g:** the store's preview of the listing, and cardano.org's entry once the PR upstream builds.

### 57g ⬜ At the next release

- **The store images, once, for the release** ([development.md](../development.md#releasing-to-the-web-store)'s step 5): `npm run store:images` makes the 15 screenshots, the promo tile, the store icon and cardano.org's two. Not after each fix.
- **One submission** (step 10): the owner uploads the package with the new store icon, promo tile and screenshots, so the listing and the toolbar agree.
- **The release's record** says the elf changed, under *The branch and what it carried*.
- **cardano.org:** the owner's PR upstream (call 6).
- **This plan goes to the archive,** ending with what its PRs did.

## Not in this chunk

- The wallet's colours and style: they're the style pass's, unless call 1 moves the palette.
- The lettering's typeface.
- The CLI's signing page: its favicon is a monkey, not the elf. The elf there would ship in a CLI release, if the owner asks.
- Lovejoin's mark, token logos and NFT images.
- A marquee tile or a video for the store ([store/README.md](../store/README.md) has none).
- Posts about the new elf. A new thread in media/ may use it, in a folder of its own.

## What doesn't change

- **media/:** never edited, never rendered again.
- **What's released:** tagged releases, uploaded packages and the zips in `extension/release/`.
- **The manifest's icon paths and sizes** (16, 32, 48 and 128), and `manifest.test.ts`'s checks of them.
- **Every string** and the listing's text. No privacy policy entry is owed.
- **cardano.org's copies,** until the owner's PR.

## The owner's calls

Each has a recommendation, which the owner can overturn.

1. ❓ **How far the elf changes.**
   - **Recommended: an update of the same elf:** the hood, the lit eyes, the leaf and the palette, simpler and bolder so it reads at 16 px.
   - The alternative is a new elf, or new colours.
   - **Who loses what:** a new look makes every user's toolbar icon unfamiliar at the update, and a careful user may take a wallet whose icon changed for a fake; new colours also mean restyling the whole wallet.
2. ❓ **Who draws the candidates.**
   - **Recommended: an image tool the owner already uses, whose terms allow commercial use,** for the rounds; then the pick drawn again as a vector (57d).
   - The alternative is a paid designer from the start.
   - **Who loses what:** a tool is quick and cheap over many rounds, but the owner's hold over what it makes may be weaker [assumed], so stopping a copycat is harder; a designer costs money and weeks, and gives a written transfer of rights.
3. ❓ **The terms the new set carries.** Today nothing sets brand/ apart from the repository's MIT licence [code: brand/README.md says nothing of it].
   - **Recommended: a line in brand/README.md** that the logo set isn't under the code's licence, and is used only to refer to Seedelf Wallet.
   - The alternative is to leave it under MIT, as today.
   - **Who loses what:** under MIT anyone may reuse the elf, a phishing copy of the wallet included; with the line the code stays open and the elf stays the wallet's [assumed: what the line holds in law].
4. ❓ **The old elf.**
   - **Recommended: gone from everything that ships or is offered for download** (brand/, the zip, the extension, the store). Git's history keeps it, and so do media/'s posted images.
   - The alternative is to keep the old set in brand/ as a record.
   - **Who loses what:** kept in brand/, someone can pick the old elf by mistake; dropped, nothing is lost that git doesn't keep.
5. ❓ **When it ships.**
   - **Recommended: with the next release that's cut anyway,** its store images made once, then.
   - The alternative is a release of its own for the art alone.
   - **Who loses what:** alone, users see the new elf sooner, but the owner runs a whole release and a store review for no fix; with a release nothing extra is done, and users wait for it. Either way the package, the store icon and the screenshots go in one submission, since outdated screenshots can be rejected (Google's checklist, as the repository keeps it).
6. ❓ **cardano.org.** Its entry (PR #1027) holds its own copies of the icon and the screenshot, and the screenshot shows the top bar's mark.
   - **Recommended: one PR upstream after the release,** replacing both; or a push to #1027's branch, if it's still open then [assumed: its state today]. It's outward-facing, so the owner sends it.
   - **Who loses what:** until it merges, cardano.org shows the old elf beside a wallet that shows the new one.

## Risks and unknowns

- **Unknown: where the current set came from,** and on what terms. The repository doesn't say. If an image tool made it, its terms bind the old elf, not the new one.
- **[assumed] An image tool's output may carry weak rights, or none,** depending on the country and the tool's plan. 57b's saved terms are the record; this plan doesn't settle the law.
- **Small sizes** [code]: the elf at 16 px is a teal blob today. A drawing that's fine at 1254 px may need a cut of its own, and 57b's sheets show it every round.
- **Dark toolbars** [assumed]: a transparent icon's navy parts vanish on a dark toolbar. Its teal carries it today.
- **The inline limit** [code]: an icon-48.png over 16,384 bytes isn't inlined into the page's script, and sites get a path they can't load [assumed: what Vite does past the limit]. 57c's test holds it.
- **The spec's numbers** [code]: `store-images.spec.ts` crops the two masters by hard-coded geometry, which a new master breaks quietly: a wrong crop, not a failure. 57e's look at 12 and 29 catches it.
- **Unknown: the lettering's typeface.**
- **[assumed] The store's rules past the repository's docs:** whether a changed store icon is reviewed again, and how long that takes. 57a checks.
- **[assumed] A look-alike:** an image tool can echo marks it has seen. The owner compares the pick with other wallets' marks before 57d.
- **[assumed] Trust at the update:** a wallet's icon that changes overnight can look like a fake to a careful user. Calls 1 and 5 weigh it, and a post on X is the owner's.
- **[assumed] Chromium's rendering can differ between versions.** The script's output is committed, and the script runs again only when a master changes.
