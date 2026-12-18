# Chunk 60 · Pay a Seedelf from any wallet

**Status: ✅ done.** Written 2026-12-15 at the owner's ask; the owner answered its calls the same day. Live on preprod since 2026-12-16 and on mainnet since 2026-12-17. What its PRs did is under *The record*, at the end; what still holds is in the design docs and [pay/README.md](../../../pay/README.md).

**What the owner asked (2026-12-15):**
- The page: "this means we can make it look really nice as the cli is just a thrown together mess to force cli to work. Very simple too but fits our branding and style. It just does a single thing. Allows anyway to connect and pay one or many seedelfs in a single transaction. Honestly most of the code is already written since we have something like that in the web wallet anyway."
- Why: "a user would not have to load their wallet into seedelf then make that payment. And etrnl and lace are not going to implement this feature at all. But we also do want to encourage users to use our wallet becuase they can do the private payments".
- Where: GitHub Pages, built from this repository. "It would mean we dont have to cross the no js with js here and have it be built in this repo too." The website stays without JavaScript.

**The frame:**
- **One page, one job** [choice]. Connect a browser wallet (CIP-30), name one or more Seedelfs with ADA and tokens for each, as the wallet's Send pays them (call 2), review, sign in that wallet, done: one transaction. No account, no history, nothing kept between visits.
- **The payer is public; the Seedelf paid is not.** The payment is an ordinary transaction from the payer's wallet, so the chain shows who paid and how much, as with any wallet. What it hides is which Seedelf was paid: each output sits under a fresh re-randomization of the Seedelf's register, as a payment from Seedelf Wallet does. Paying with the payer hidden too stays the wallet's own Send privately, and the page says so in one line.
- **Reuse, not rewrite** [choice]. The transaction is core's `build::account_send_many`, the builder the wallet's Send publicly uses to pay Seedelfs. The register checks, the contract read and the brand are the wallet's. What's new is the glue: reading a browser wallet's UTxOs, a small WebAssembly crate, the page and its deploy.
- **The CLI's signing page isn't the base** (the owner: "a thrown together mess to force cli to work"). It stays as it is, for the CLI.
- **Every payment passes the wallet's checks** [code]: the Seedelf sits at the contract's own address, its register is payable (`is_payable`: torsion-free, neither point the identity), and no output is under its minimum.

**The marks:**
- **[code]:** read in this repository at `e3f418fb` (`main`).
- **[assumed]:** nothing here proves it.
- **[choice]:** a call this plan makes, which the owner can overturn.

## What the payer sees

1. **The form:** a Seedelf's name, an amount in ADA, *Add tokens* once a wallet is connected (from what it holds), and *Add recipient*. A pay link (below) fills in the first row.
2. **Connect:** the browser wallets the page finds in `window.cardano`, by their own names and icons. Seedelf Wallet is among them when its Settings let sites connect; the page treats it like any other.
3. **Review:** each Seedelf by its whole name, with its tag where the name has one, and its amount; the fee; the total; the network. One line: the payment shows your wallet and the amounts, not which Seedelf you paid.
4. **Pay:** the payer's wallet asks them to sign, and the page submits through that wallet.
5. **Paid:** the transaction's id, an explorer link, and one line pointing to Seedelf Wallet for paying privately, with the store link.

Screen text stays short: a button and one short line. Details go in the page's README.

## What's already built

[code], at `e3f418fb`. Paths are from `seedelf-platform/` unless they say otherwise.

| What the page needs | Where it is | How the page gets it |
|---|---|---|
| A payment from a key account's UTxOs to 1 to 100 Seedelfs, each under a fresh register, change to a given address, the fee priced for every distinct payment key among the inputs | `seedelf-core/src/build.rs`: `account_send_many` (line 861), the signer count at 1101 | Called as it is, with `Staking::none()` and no note |
| A Seedelf's register from a contract row: a whole name, the row at the contract's own address (never the KEY address carrying the contract's hash), holding that Seedelf | `seedelf-web-wallet/wasm/src/lib.rs`: `recipient_register` (3326), `is_seedelf_name` (3317), `at_wallet_contract` (2538) | Called in `seedelf-wasm`'s `api`, which the page's crate uses without the wallet's exports (60a) |
| At most 100 recipients | `lib.rs`: `MAX_RECIPIENTS` (1562), `check_recipients` (1564) | The same |
| Each recipient's ADA and tokens, the ADA raised to the least that output needs | `lib.rs`: `account_amount` (260), `picked_of` (242), `lovelace_of` (195), `assets_of` (206), `TokenAmount` (126) | The same |
| Tokens' names and decimals, and the marks for one posing as a listed token | `extension/src/ui/tokens.ts`, over `extension/src/tokens/registry.mainnet.json` (158 KB) and `registry.preprod.json`, refreshed each release by `npm run tokens` | Imported, after the split in *The look and the words* |
| A browser wallet's witness set added to an unsigned transaction, the body byte for byte | `wasm/src/cip30.rs`: `attach_witnesses` (2385) | Called in `seedelf-wasm`'s `cip30` |
| Address bytes as CIP-30 gives them | `cip30.rs`: `address_hex` (496) | The same |
| A UTxO as CIP-30's `TransactionUnspentOutput` | `cip30.rs`: `utxo_cbor` (341), which writes the wallet's UTxOs for sites | The page needs the reverse, new in 60a; `utxo_cbor` is its round-trip test |
| Finding a Seedelf without telling a server which: read every row at the contract, find the name on the device | `extension/src/background/contract-scan.ts`: `readKoiosView` (150); `transfer.ts`: `seedelfUtxo` (194) | The same read, from the page, through Koios |
| A name's rules: the whole name, its tag, the spaces a page wouldn't draw | `extension/src/shared/seedelf-name.ts` | Imported (see *The look and the words*) |
| The look: navy `#011833`, teal `#00c4bc`, the dark surfaces, Inter | `extension/src/ui/styles.css`'s `:root` tokens and `@font-face` rules, `extension/public/fonts/`, [brand/](../../../brand/README.md) | Read from `styles.css` at the page's build (60b) |

What the page can't take as it is [code]:
- **The wallet's WebAssembly module is 4 MB** (`wasm/pkg/seedelf_wasm_bg.wasm`, 4,047,019 bytes), with Messages, Lovejoin and the script evaluator in it. A module exports every `#[wasm_bindgen]` item it links, a dependency's too, so 60a put the wallet's exports behind a `bindings` feature, on by default, and the page's own small crate depends on `seedelf-wasm` without it.
- **The wallet's translations are about 1 MB** (`extension/src/i18n/translations/`: en 288 KB, es 338 KB, ja 369 KB). `ui/format.ts` and `shared/seedelf-name.ts` import them, through `i18n`. The page's build swaps them for its own small bundles (*The look and the words*).
- **`i18n/core.ts` touches `chrome` only inside functions, guarded** (`storedLanguage`, `setLanguage`, `follow`), so importing it on a page doesn't throw. `startI18n` is the wallet's and the page doesn't call it.
- **`Recipients.tsx`, `ReviewTotals.tsx`, `TokenAmounts.tsx`, `TokenList.tsx` and `ui/preferences.tsx`** reach the worker or the wallet's preferences (`./background`, `shared/rpc`, `useAmounts`), and stay the wallet's. The page's form is its own, in the same look. Its token picker is the wallet's `TokenPicker` (`TokenAmounts.tsx`), which calls no worker: it reads the network and the preferences from React's context, which the page gives it (*The look and the words*).

## Design

### Where it lives

- **`seedelf-platform/seedelf-web-wallet/pay/`** [choice], beside `extension/` and `wasm/`: its own `package.json` (Vite, React, TypeScript, Vitest and Playwright, as the extension's), `src/`, `e2e/` and `README.md`.
- **`pay/wasm/`, the crate `seedelf-pay-wasm`** (`publish = false`): a workspace member, built with the workspace's `[profile.wasm-release]`. `wasm/build.sh` takes a crate's manifest as an argument, so both builds share its toolchain checks [choice], rather than a second copy of the script.
- **Its exports, and nothing else** (`pay/wasm/exports.txt`, which `build.sh` holds the module to, with wasm-bindgen's `initSync` and `__wbg_reset_state`):
  - `readUtxos(cbors, network)`: CIP-30's `getUtxos` answer, a JSON array of hex, to rows (`cip30::utxo_row`). It keeps only UTxOs whose payment credential is a key: the page can't witness a native script's or a Byron address's, so those are left out and counted (`leftOut`) for the review to say.
  - `buildPayment(request)`: `api::pay_seedelfs`, the unsigned twin of Send's `account_send`, in `wasm/src/api/pay.rs`. Each payment is a Seedelf's whole name, the contract UTxO holding it (checked by `recipient_register`, so a row at the KEY address carrying the contract's hash is refused) and an amount, its ADA and tokens through `account_amount`; its change goes to the wallet's change address, which must be a key's. It returns the unsigned transaction, its id, the fee, each amount paid and each minimum.
  - `attachWitnesses(tx, witnessSet)`: `cip30`'s.
- **No `findSeedelfs` export** [choice, 60a]: the page finds the row holding a name in its own TypeScript, as the wallet's worker does (`transfer.ts` `seedelfUtxo` over `contract-scan.ts`), and `buildPayment` checks that row. A wrong row is refused there, never paid.

### Reading the payer's wallet (CIP-30)

- `enable()`, then `getNetworkId()`: 1 is mainnet, and 0 is read as preprod [choice]. A preview wallet then finds nothing on preprod to spend, and its own check refuses to sign; nothing is lost.
- `getUtxos()` and `getChangeAddress()`. The UTxOs are read in the page's WebAssembly, never looked up on a server, so no server sees the payer's addresses.
- `signTx(tx, false)`, `attachWitnesses`, then `submitTx`. The page never submits through a server of its own.
- **Wallets differ** [assumed until 60d]: what `getUtxos` returns for several addresses or accounts, whether it holds back the collateral UTxO, its optional `paginate`. The page calls `getUtxos()` with no arguments and builds from what it's given.

### Finding a Seedelf

- **The page reads every Seedelf at once and finds the name on the payer's device** [choice], as the wallet does: the data layer's `GET /pay/v1/{network}/names`, every Seedelf name unspent at the contract with the row that holds it (mainnet's names answer; preprod's made by the server from Koios). No request names a Seedelf.
- **Through the data layer, since 60d's first change** (2026-12-16). The plan first read Koios from the page, but Koios's public tier sends a page on another site no CORS header (*Hosting and deploy*). The server lets the page's origin read `/pay/v1/` and nothing else.
- **A Seedelf is paid only by its whole name.** `seedelf-name.ts`: "Tags aren't unique (anyone can mint "alice"), so a seedelf is only ever paid by its full name." The review shows the whole name and the tag, and the module's handling of lookalike spaces (`SHOWN_SPACE`) comes with it.
- A name that isn't in the contract: "No Seedelf by that name on Mainnet." A row the checks refuse: the check's own words.

### The pay link

- **The link's details go in the fragment** [choice]: `…/#to=5eed0e1f…&ada=25&network=preprod`, every part but `to` optional. A browser never sends the fragment to the server, nor in a `Referer`, so the host's logs never show which Seedelf a visitor came to pay.
- **One recipient a link** [choice]; more are added on the page. The amount stays editable.
- **The whole name shows on the review, large.** A link can carry anyone's name, so the payer checks it with the person they're paying.

### The look and the words

60b changed two of this plan's first calls, so that the page changes nothing in the extension [choice, 60b]:

- **The wallet's look, read where it is.** The page's `vite.config.ts` reads `styles.css`'s `:root` block (its colours, type, radii and spacing) from the file at build time, as a stylesheet of its own (`virtual:wallet-tokens.css`).
  - The first call was to move the block into a `tokens.css`. Five of the extension's tests read `styles.css`'s text (`review-layout.test.ts`, `messages-screen.test.ts`), so the move was riskier than reading it.
  - The page's own short CSS uses the wallet's names (`--bg`, `--surface`, `--accent`, the 4 px grid, pill buttons) and styles the wallet components' classes (`amount-box`, `callout`). Inter is served from the page's own files, emitted from `extension/public/fonts`; no font service.
- **The wallet's words, swapped at build time.** The wallet's i18n (`i18n/core.ts`, `index.tsx`) runs on the page as it is: it touches `chrome` only inside guarded functions. The page's build hands its translations module `src/i18n/bundles/<language>.json` in place of the wallet's 1 MB.
  - `scripts/i18n.mjs` writes those bundles. It follows the page's imports into the extension, and copies every key of the wallet's that the page's code or those modules names, with its plural forms, from the wallet's own files; then it adds the page's own (`src/i18n/own/`, keys `pay.*`).
  - In all, 155 of the wallet's keys, from the 25 wallet modules the page reaches; none of the worker. The build stops if the bundles are stale, and a test checks it too.
  - The first call was to split `seedelf-name.ts`, `ui/tokens.ts` and `ui/format.ts` into pure parts; `format.ts` alone calls `t()` 32 times, so that would have meant real changes to the extension.
- **What it runs of the wallet's, as it is:** the name rule (`seedelfName`, `SEEDELF_NAME_RULE`, `seedelfLabel`), `AdaInput` with its minimum notes and `amountText`, `AmountField`, `tokenRules` and `tokenChoices` (`TokenAmounts.tsx`, whose screen the page doesn't draw), `viewToken` and `tokenAmountText` with the registry and the marks on a token posing as a listed one, `Callout`, the icons, `explorerUrl`, and `networks.ts`. The emblem and favicon come from `extension/public/`.
- **The token picker is the wallet's** (`TokenPicker`, in its `Modal`), over the payer's holdings, from the connected wallet's UTxOs: search, tap the tokens, add them at once.
  - The page gives it the page's network (`NetworkContext`), so it names tokens by that network's list. It also gives it preferences read with balances shown (`PreferencesContext`): unread, `useAmounts` masks every amount.
  - Its rules are copied into the page's `styles.css` in the wallet's class names; the page's own picked rows are `picked-token`.
  - It replaced a `<select>` that listed every token held: a click could pick one by mistake (the owner's report on the live page).
- **Its own words** in English, Spanish and Japanese (call 7), in the browser's language: `startI18n` finds nothing stored and takes the system's.
- **The name: "Pay a Seedelf"** [choice]. *Seedelf* and *Seedelf Wallet* are written as the wallet writes them, held by the page's own words test.
- **The footer:** the source link, the privacy link and the commit the page was built from. No maker line.

### What it asks, and who learns what

**What a payment costs in requests** [code]: three GETs to the data layer, which need no preflight. The names once a whole name is typed, then the names and the protocol parameters again at review (the names carry the tip, for `invalid_hereafter`). The payer's UTxOs and the submit go through the payer's wallet, and tokens' names and decimals are in the page. On mainnet the server answers from its own index, kept a block; on preprod it reads Koios itself, its answers kept (names 2 minutes, parameters 10) within 600 Koios requests a day (seedelf-data's README, *The pay page's reads*).

| Who | Learns |
|---|---|
| GitHub, the host | The visitor's IP, and that the page was opened. Not the fragment, so not which Seedelf |
| The data layer (Seedelf Wallet's own server) | That the visitor's IP read the names and the parameters, as every visitor does. Not which Seedelf, nor the payer's addresses |
| Koios, on preprod | That the data layer read the contract. Nothing of the visitor |
| The payer's wallet | The transaction it signs, as for any site |
| Anyone reading the chain | The payer's inputs and change, and an amount into the contract under a fresh register. Not which Seedelf |
| The payer | Which output they made, so they can see when it's spent, as with any payment to a Seedelf ([privacy.md](../../privacy.md)) |

The page sets no cookie and keeps nothing in the browser. It isn't the extension, so the privacy policy doesn't cover it today (call 4).

### Safety on the page

- **A Content Security Policy in a meta tag**, since GitHub Pages can't send headers: scripts and WebAssembly from the page's own origin (`'wasm-unsafe-eval'`), `connect-src` the data layer's server alone, `img-src` the page and `data:` (the wallets' icons), no inline script.
- **It refuses to run inside a frame.** The check is in script, since `frame-ancestors` doesn't work from a meta tag.
- **One address, linked from the wallet and the website only.** Anyone can copy an open-source page; the defence is that the real one is always reached the same way.
- **A deploy needs the owner** (60c): run by hand on `main` and approved on the `github-pages` environment, with third-party actions pinned by commit as [web-wallet.yml](../../../../../.github/workflows/web-wallet.yml) pins them. The footer shows the deployed commit.

### Hosting and deploy

- **This repository has a Pages site today** [code: GitHub's API, 2026-12-15]: the legacy build from `main`'s root, which renders the root README at `https://logical-mechanism.github.io/Seedelf-Wallet/`. A repository has one Pages site, so the page replaces it (call 8). Nothing in the repository links that address [code]. The switch is the owner's: Settings → Pages → Source → *GitHub Actions*.
- **The check and the deploy** (60c changed this from one path-filtered workflow):
  - **Pull requests:** a `pay` job in `web-wallet.yml`, part of *Web Wallet required*. It runs whenever that check runs.
  - **The deploy:** `.github/workflows/pay-page-deploy.yml`, by hand from `main`, with `actions/upload-pages-artifact` and `actions/deploy-pages`. Vite's `base` is relative (`./`) [choice], so the same build serves the github.io address and a custom one (call 1).
- **GitHub's rule for Pages** [code: docs.github.com, 2026-12-15]: it "is not intended for or allowed to be used as a free web-hosting service to run your online business, e-commerce site, or any other website that is primarily directed at either facilitating commercial transactions or providing commercial software as a service (SaaS)", and sites "shouldn't be used for sensitive transactions like sending passwords or credit card numbers". The page is a free, open-source tool that charges nothing, and the payer's own wallet signs; it handles no password and no card. If GitHub ever reads it otherwise, the build is static files and moves to any host.
- **Koios doesn't answer a page on another site** [code: a GET and a POST with the page's `Origin`, both networks, 2026-12-16; Koios's tiers page lists CORS as restricted without a key, as the wallet found on 2026-09-25]. Its preflight says `access-control-allow-origin: *`, but its answers carry none, so the browser refuses them. The plan's first check (2026-12-15) looked at the preflight alone, and the e2e's fake Koios added the header, so the first live run found it: "Koios didn't answer". The page reads the data layer instead (60d).

## Steps

### 60a ✅ The Rust (two PRs)

1. ✅ **The wallet's exports behind a feature** (a light review; PR #467, branch `web-wallet/pay-page-move`).
   - `lib.rs`'s export layer moved whole, in order, to `src/bindings.rs`: its lines 6973 to 8718, the start function and the imports only they used. `lib.rs` declares it behind `bindings`, a feature on by default, and re-exports it (`pub use bindings::*`), so every path the tests and the extension use stays. `pub mod api` stays on lines 35 to 6971, so no cite into it moves.
   - [joint-security.md](../../../../seedelf-messaging/docs/joint-security.md)'s cites into the exports now name `bindings.rs`, each checked to land on the same line of code (an old line N is now N − 6951). So do the comments and docs that put `Wiped`, `scrub_stack`, `SCRUB_DEPTH`, `messaging_network` or the start function in `lib.rs`, and chunk 59's map of the crate.
   - **Why not the move into core this plan first chose** [code]: `attach_witnesses` brings its CBOR helpers, some of which the wallet's other readers share (`raw_item`, `at_end`, `raw_map`, `raw_vkeys`, `uses_set_tags`), and `recipient_register` takes the wallet's own `Chain`. Behind a feature, the page runs the wallet's own code, and nothing moves between crates.
   - Checked: the crate builds, and passes clippy with `-D warnings`, with the feature and without it, native and for wasm32; `cargo fmt` is clean.
2. ✅ **The crate** (branch `web-wallet/pay-page-crate`, on #467).
   - **The reader,** `cip30::utxo_row`, beside `utxo_cbor` in `wasm/src/cip30.rs`, returns `seedelf-koios`'s `UtxoResponse`, filling only what the builders read (no block, epoch, decimals or fingerprint: they aren't in the bytes, and nothing that builds reads them). `wasm/tests/cip30_utxo_row_test.rs`, 14 tests: rows written by `utxo_cbor` read back with ADA alone, tokens of two policies (one at u64's top), a datum hash, an inline datum, Plutus and native reference scripts (with the size a builder prices), both together, an enterprise address; a script's UTxO left out; another network's, bytes after the end, a field named twice and a wrong tag refused; indefinite lengths read.
   - **The payment,** `api::pay_seedelfs` in `wasm/src/api/pay.rs`, a child of `api` declared after its last line, so it uses Send's private helpers (`SendTo`, `chain_of`, `account_amount`, `picked_of`, `check_recipients`) with none made public, and no cite into `lib.rs` moves. `wasm/tests/pay_seedelfs_test.rs`, 6 tests, every one from the bytes up (the phrase's 6 preprod UTxOs under 2 payment keys, through `utxo_cbor` and `utxo_row`): 1 Seedelf; 3, one with a token; 100 in one transaction (about 150 bytes an output, so all 100 fit 16 KiB [code]) and 101 refused by the cap; an address or a missing amount refused; a Seedelf at the KEY address refused; a script's change address refused. Each payment checked: every Seedelf paid exactly, at the contract, under a payable register that's neither its own nor another output's; value conserved; the change back to the wallet; the fee at least `linear_fee` of the size with one witness for each payment key spent from.
   - **`seedelf-pay-wasm`,** `pay/wasm/`, depending on `seedelf-wasm` with `default-features = false`: `readUtxos`, `buildPayment`, `attachWitnesses`, JSON in and out, over a plain-Rust `api`. `pay/wasm/tests/json_test.rs`: the page's whole call path as JSON, and an unknown network or a list that isn't one refused.
   - **`wasm/build.sh` takes a crate's `Cargo.toml`,** builds it alone and holds it to its `exports.txt` if it has one. Measured, 2026-12-15 [code]: the page's module is **900 KB, 280 KB gzipped**, with exactly its 5 exports; the wallet's, rebuilt through the same script with no argument, is 3.9 MB, 1,146 KB gzipped, with the same 106 exports it had before the move, and its 95 Node tests pass.
   - Both CLAUDE.md files name the crate, the feature and how to build it.

### 60b ✅ The page (one PR; branch `web-wallet/pay-page-ui`, on #468)

- **Built** in `pay/`: `src/App.tsx` (the form, the wallet, the review, paid), `src/components/` (`Recipient`, `WalletPanel`, `Review`, `Paid`), `src/form.ts` (each row checked with the wallet's rules; holdings; tokens over what's held across rows), `src/lib/` (`koios.ts`, `cip30.ts`, `link.ts`, `seedelfs.ts`, `contract.ts`, `wasm.ts`), `src/i18n/`, `vite.config.ts`, `scripts/i18n.mjs`, `README.md`. Nothing in the extension changed.
- **One Rust change:** `pay_seedelfs` takes the change address as CIP-30 gives it, the address's bytes in hex, or bech32 (a seventh test in `pay_seedelfs_test.rs`).
- **The flow:**
  - A pay link fills in the first Seedelf.
  - A whole name is looked up among the contract's rows, read once, and shows its tag.
  - Connecting reads the wallet's network and UTxOs, and tokens can be added from what it holds.
  - Review reads the wallet's UTxOs again and builds the payment. Pay asks the wallet to sign, adds its witnesses and submits through it. Paid shows the id and the Cardanoscan link, and points to Seedelf Wallet for paying privately.
  - Mainnet is off in the build (`VITE_ENABLE_MAINNET`): a mainnet wallet is told the page pays on Preprod only, for now.
- **The CSP** is added to the built page only, since Vite's dev server injects inline scripts. It must allow `connect-src 'self'`: wasm-bindgen fetches the module. Found when the first e2e run refused it.
- **Measured, 2026-12-15:** the page's JavaScript is 364 KB (118 KB gzipped), its WebAssembly 921 KB (291 KB gzipped), its CSS 8 KB; the fonts and emblem 206 KB.
- **Tests:**
  - **Vitest, 18:** the link; wallet discovery (once each, `data:` icons only, long names cut); the form's rows (the wallet's name rule; an empty amount with tokens; a token over what's held; two rows over it together); the contract's hashes against the worker's and core's; the bundles current; every key in every language with the same placeholders; the words test; the tokens read from `styles.css`; a name in eights.
  - **Playwright, 7, on the built page** with no network (`e2e/support.ts`: a fake CIP-30 wallet holding the test phrase's recorded preprod UTxOs, written by the wallet's own encoder; Koios answered from `e2e/fixtures/`):
    - A pay link paid end to end: no request to Koios carries the name.
    - Two Seedelfs, one with a token, in one transaction.
    - A half name, and a name not on the network.
    - The wallet declining: nothing is submitted.
    - A mainnet wallet turned away.
    - Koios down, then read again.
    - Nothing drawn inside another site's frame; that test fails with the frame check removed.
  - All 7 passed four times each on two CPUs (`taskset -c 0,1 … --repeat-each=4`).
- **Looked at,** each screen at 420 px wide: the form, a pay link with a wallet to connect, connected with a token, the review, paid. One change from looking: an empty token box shows what's held, not a warning; the warning comes once something wrong is typed.

### 60c ✅ CI and the first deploy (one PR, then the owner; branch `web-wallet/pay-page-ci`, on #469)

- **The pull request check is a job in `web-wallet.yml`, not a workflow of its own.** The plan's path list missed what the page is built from: the wallet's modules in `extension/src`, their words, `styles.css`, and seedelf-wasm's own code. A workflow that a path filter skips never reports, so it can't be required (that file's header). The `pay` job:
  - runs whenever the check does, beside the other five jobs, and *Web Wallet required* waits for it;
  - runs `npm ci`, `npm run build` (the module held to `exports.txt`, the words' check, the typecheck, Vite), `npm test`, then the e2e on `dist/`.
  - The `rust` job's clippy covers `seedelf-pay-wasm` too.
- **The deploy, `pay-page-deploy.yml`, follows `data-layer-deploy.yml`:**
  - It runs by hand from `main` alone. Its first step fails on any other branch.
  - It builds from scratch with no cache and runs the unit and e2e tests on the very `dist/` it uploads. It logs each file's SHA-256 as the record.
  - A second job publishes it with `deploy-pages`, in the `github-pages` environment. That job builds nothing and is the only one whose token can write (`pages`, `id-token`), as `workflows.test.ts` requires; adding a build step to it fails that test.
  - It builds for preprod alone, with no switch yet (60d).
- **Measured, 2026-12-16:**
  - **A clean worktree,** with only the page's own `npm ci` and no `extension/node_modules`, as CI has it: the build, Vitest 18/18 and Playwright 7/7 all pass. So nothing the wallet's modules import resolves only through the extension's packages.
  - **The rules:** `workflows.test.ts` passes 22/22, and clippy is clean with the pay crate added.
- **The owner, once it merges:**
  1. Settings → Pages → Source: *GitHub Actions*. This takes down the README page at the github.io address.
  2. Settings → Environments → `github-pages`: the owner as its required reviewer, with deployments from `main` alone. Make it if it isn't there: a run that names an environment that doesn't exist makes one with no reviewer, so this comes before the first run.
  3. Actions → *Pay page deploy* → Run workflow, on `main`, then approve the publish.

### 60d ✅ Live, preprod then mainnet

- **First, the page reads through the data layer** (one PR; branch `web-wallet/pay-page-data`). The deployed page couldn't read Koios (*Hosting and deploy*). What changed:
  - **seedelf-data:** `api/src/pay.rs`, two GET routes on each network, `/pay/v1/{network}/names` and `/params`. Mainnet's are the index's names answer and `epoch_params`' own. Preprod's are made from Koios's `tip`, `credential_utxos` and `epoch_params`: kept, sent up to 30 minutes old while Koios can't be read, within 600 requests a day (the relay keeps 4,000 of the public tier's 5,000), and resting after a 429. CORS (`edge::cors`) and the edge's refusal of a web page's requests let `https://logical-mechanism.github.io` read `/pay/v1/` and nothing else.
  - **The page:** `src/lib/data.ts` in place of `koios.ts`. A names answer's row is made into Koios's shape as the worker's `utxoOf` makes one, and `tests/data.test.ts` holds it to that. The CSP's `connect-src` names the server alone. The words say "Couldn't reach the server", and Try again shows it's reading for at least 0.7 s, where one that failed at once looked dead. The e2e's fake server answers CORS on `/pay/v1/` alone, as the real one does.
  - **Checked:** seedelf-data's clippy and its tests: the edge's (11), the library's (246) and a new `tests/pay.rs` (8, against a Koios on loopback). Both CORS rules fail their tests when loosened. The page: Vitest 22/22, Playwright 7/7 and 28/28 at four repeats on two CPUs.
  - **Deploy order, the owner's:** *Data layer deploy* first, then *Pay page deploy*. A page deployed first reads routes that don't exist yet.

- **Claude, on preprod, 2026-12-16: passed.** The live page, built from `45b19f21`, with Seedelf Wallet 1.11.3's dev build as the connected wallet (Settings → Sites letting sites connect, the public account chosen), paying wallet A's own Seedelfs from A's public account. Each private balance then showed its payment to the lovelace, and the page asked only GitHub Pages and the data layer's `/pay/v1/preprod/` routes:
  - one Seedelf, 5 ₳: `0e0381e5a42d6cf39c10cca449f858c73b84d5dbd5b7fed3b4f21d9d6f3a1dd5`;
  - three in one transaction, two of them sharing the tag "live-1" (2, 3 and 4.5 ₳): `23f8c10fb8575de18cde9d6ea7a9f064d33d8fc569fa166239028e9e85aa4fd6`;
  - tokens: 300 of one and 2 ₳ to one Seedelf, and 200 of another to a second with its ADA left empty, raised to the 1.75417 ₳ minimum with the note saying so: `b6fca54bd60b40523b0521ed1e28bed0b40e01422440f28a1e1c031e565939e8` (the tokens made public first, `a84df185c5eb377b20c116afab500158e5cdde5c28fba09e457b78b036838edc`);
  - a pay link, `#to=…&ada=1.5&network=preprod`, with none of the page's 11 requests carrying the name: `01066375f0eba42bbe9bfb56d5b2cf4e182f90807ec91dbc1785edff4f44732f`;
  - the wallet declining: "Seedelf Wallet didn't sign, so nothing was sent."
  - Not run: inputs at several addresses, since A's public account uses one. A token with no readable name shows its short fingerprint twice in the form, as the wallet's own lists do: left as it is.
- **The owner, on preprod, 2026-12-16:** Eternl paid a Seedelf and the page showed Paid. Its one note, that the details were in the wallet's window and not on the page, became Paid's summary (below). Lace, and a hardware wallet through one of them, not yet.

- **Then mainnet** (one PR; branch `web-wallet/pay-page-mainnet`). What changed:
  - **The deploy chooses the networks:** `pay-page-deploy.yml` takes *mainnet and preprod* (the default) or *preprod only*, which takes a live page back off mainnet. It sets `VITE_ENABLE_MAINNET` for the build and the e2e alike, and writes what it chose to the run's summary.
  - **Each build has e2e of its own.** `e2e/support.ts` reads `VITE_ENABLE_MAINNET` as the build did. The preprod-only build's turns a mainnet wallet away. The mainnet build's pays a Seedelf on mainnet, reading `/pay/v1/mainnet/` alone with a Cardanoscan link on mainnet, and says when a link's network isn't the wallet's. A page with no wallet and no link's network reads the build's first network. Tested as the other build, each fails (checked both ways). The pull request check builds the page a second time, mainnet on, and runs the e2e on it too.
  - **Mainnet fixtures:** `make.mjs` writes the same recorded UTxOs and rows with every address moved to mainnet (the header's network nibble, the same keys and script): `wallet-utxos-mainnet.json`, `change-mainnet.json`, `names-mainnet.json`. The preprod fixtures came out unchanged.
  - **Paid keeps the payment's summary:** each Seedelf by its whole name, its amount and tokens, the fee, the total and the network, as the review showed them (`components/Summary.tsx`, which the review uses too), then the transaction's id and link.
  - **The token lists come without their logos** (`vite.config.ts`'s `walletLists`). The page never shows a logo, and mainnet's list is 157 KB with them and 4 KB without: the mainnet build's script was 522 KB (221 KB gzipped) with them, and is 364 KB (116 KB gzipped).
- **Checked:**
  - Vitest 23/23 and the typecheck.
  - Playwright on each build: 7 passed and 2 skipped preprod-only, 8 passed and 1 skipped mainnet; 28/28 and 32/32 at four repeats on two CPUs.
  - **Every Seedelf on mainnet, with nothing sent:** the mainnet build, served at its real address, over mainnet's live names answer (13 Seedelfs, 5 at the contract's address with a stake part) and a fake mainnet wallet. Each reached its review (2 ₳, fee 0.178261 ₳).
- **The owner, once it merges:**
  1. Actions → *Pay page deploy* → Run workflow on `main`, *mainnet and preprod*, then approve the publish.
  2. The first mainnet payment, a small one to a Seedelf of the owner's. Claude makes none.
  3. Lace on preprod, when there's time.

### 60e ✅ The wallet's link, and the docs (one PR; branch `web-wallet/pay-page-docs`)

- **Receive privately links the page** (call 5). Its line now reads "Only someone using Seedelf Wallet can pay this. Anyone else needs your public address." [code: flows.md's *Receive privately*]. It gets a *Copy pay link* beside the name. A changed translated value takes the i18n checks: the tests that read it, the reasons, back-translation.
- **The docs:** `pay/README.md`; flows.md's *Receive privately*; privacy.md, from the table above; architecture.md (the crate, and the `bindings` feature); development.md (the build and the deploy); a line in the root README; SECURITY.md (call 6); the privacy policy, with a dated *Changes* entry (call 4), saying the data layer answers the page and sees a visitor's IP.
- **The plan moves to the archive**, with what its PRs did.
- **Done:**
  - **Receive privately's cards each have Copy pay link** (`CopyButton`, beside Show QR code): the page's address, `PAY_PAGE`, with the whole name after the `#` and `&network=preprod` on preprod. The link's writer moved from the page into the wallet, `extension/src/shared/pay-link.ts`, and the page reads it from there, so the two can't drift; `pay/tests/link.test.ts` holds `PAY_PAGE`'s origin to the data layer's `pay::ORIGINS`, and fails when they part.
  - **Its first line** now reads "Seedelf Wallet can pay this, and so can other browser wallets, with its pay link. Anyone else needs your public address." A critical key: its Spanish and Japanese were read back blind by a second model and recorded in `docs/i18n/verified-critical-*.json`, with no correction.
  - **The page's Spanish now says *billetera*, and its Japanese ブラウザ,** the wallet's glossary words, where it said *monedero* and ブラウザー beside the wallet's own lines.
  - **The page's footer links its own section of the privacy policy.**
  - **Docs:** the page's README (its address, the policy, the bounty); flows.md's *Receive privately*; privacy.md's *Paid through the pay page*; architecture.md (the `bindings` feature, the page's crate, the module at 3.9 MB, 1,146 KB gzipped); development.md's *The pay page*; the root README; SECURITY.md (the page at the commit its footer shows; a copy elsewhere out of scope); the privacy policy's *The pay page*, with its dated *Changes* entry; two lines in the backlog.
  - **Checked:** the Receive screen's two e2e tests, with the copied link read back from the clipboard; the extension's i18n and words tests (13 files, 245 tests); the page's Vitest (24) and its e2e on the preprod build (9, 2 skipped); the Receive screen looked at in the e2e's screenshot.

## Not in this chunk

- **Paying an address or an ADA Handle.** The page pays Seedelfs only.
- **Paying privately.** That's the wallet's Send privately.
- **A note on the payment (CIP-20).** It's public, and nothing asked for one.
- **The website.** It's outside this repository. Its "Create a Seedelf and share its name. Anyone can pay it." becomes true once the page is live.
- **The CLI's signing page.**
- **`web+cardano` links (CIP-13).** The backlog's line stands.

## What doesn't change

- The contracts and variant 1's hashes, the key derivations and every frozen vector.
- The wallet's behaviour. 60a's and 60b's moves are moves, with the wallet's tests unchanged; the only change a user sees is 60e's link, if call 5 says so.
- The extension's manifest, permissions and CSP.

## The owner's calls

All answered by the owner on 2026-12-15, in their words where quoted.

1. ✅ **The address: `https://logical-mechanism.github.io/Seedelf-Wallet/` now, a custom one later.** The owner: "do the github address maybe later we do the forwarding unless that is easy. We use digital ocean app for this project so maybe its really easy."
   - **It is easy** [code: `logicalmechanism.io`'s NS records are `ns1` to `ns3.digitalocean.com`, 2026-12-15]. In DigitalOcean's DNS for the domain: a `CNAME` such as `pay` → `logical-mechanism.github.io`, and the `TXT` record GitHub asks for to verify the domain for the organization, so no one else can claim it. Then the domain goes in Settings → Pages, with HTTPS enforced.
   - GitHub then sends the github.io address on to the custom one [assumed: GitHub's documented behaviour], and the relative `base` serves both without a rebuild. The owner says when.
2. ✅ **ADA and tokens, as the wallet pays them.** The owner: "I want to do tokens and ada just how it works in the wallet."
3. ✅ **Deploys run by hand on `main`, approved by the owner**, as the data layer's do. "thats ok"
4. ✅ **A short section for the page in the existing privacy policy**, with a dated *Changes* entry, linked from the footer. "thats ok"
5. ✅ **The wallet links the page, in 60e.** The owner: "seems simple enough, it can auto fill in the seedelf field for that payment or something." The link carries the Seedelf's name in its fragment, and the page fills in the Seedelf field.
6. ✅ **The page is in the bug bounty's scope**, at the commit it shows. "thats ok"
7. ✅ **English, Spanish and Japanese**, as the wallet. "thats ok"
8. ✅ **The README page at github.io goes.** "that is the intention."

## Risks and unknowns

- **Browser wallets read CIP-30 differently** [assumed]. 60d tries Eternl and Lace; others are fixed as they're reported.
- **The page's module size** is 280 KB gzipped (60a). The extension's is 1,146 KB, which architecture.md now says (60e).
- **Chunk 59 splits the wasm crate too.** 60a's first step moved the exports to `bindings.rs` and updated chunk 59's map to match: 59c now splits `bindings.rs`, under the same feature.
- **GitHub's rule for Pages** (above).
- **The data layer down:** the page can't find a Seedelf, and says so; on preprod, an answer up to 30 minutes old is sent while Koios can't be read. There's no fallback to Koios: a page can't read it.
- **A copied page** can carry a changed builder. The defence is the one address.
- **A hardware wallet behind a browser wallet** signs an output to a script address with an inline datum [assumed: Ledger's and Trezor's Cardano apps do].

## Start here (for each step)

1. `git fetch origin`, then a branch `web-wallet/pay-page-<step>` from `origin/main`. Check the branch and `git status --short` in the same command before every commit: other sessions work in the main folder.
2. Read this plan and the step. Check the line numbers against the files as they are now: they're from `e3f418fb`.
3. Check for open work on the files, chunk 59's especially. If there is any, ask the owner.
4. Build and test on two cores, then open the PR. Update this plan: the step's status, what was decided and what was measured.

When the last step merges, what still holds moves into the design docs, and the plan moves to the archive, as [the plans README](../../plans/README.md) says.

## The record

Merged in eleven PRs, 2026-12-16 and 17, and 60e's:

- **#466** (`469c7d4b`): this plan.
- **60a:** **#467** (`01335b8f`), the wallet's exports behind a default `bindings` feature; **#468** (`a0dc53cb`), `cip30::utxo_row`, `api::pay_seedelfs`, the crate `seedelf-pay-wasm` and `build.sh <Cargo.toml>` with its `exports.txt` guard. #468 also fixed `wasm_profile_test.rs`, which reads `build.sh`'s text: after changing that script, run seedelf-core's tests too.
- **60b, #469** (`e65e64ec`): the page, running the wallet's own modules, with its own words bundles and the wallet's look read at build time.
- **60c, #470** (`25feb320`): the `pay` job inside *Web Wallet required*, and `pay-page-deploy.yml`, by hand from `main` and approved in `github-pages`. The owner switched Pages to GitHub Actions, which took down the README page at the github.io address (call 8). The `github-pages` environment takes deployments from `main` alone, but as this was archived (2026-12-17) it had no required reviewer, which call 3 asks for: a run published without an approval.
- **60d:**
  - **#471** (`45b19f21`): the page reads the data layer's `/pay/v1/` routes. Koios's public tier sends a page on another site no CORS header on its answers, only on its preflight; the wallet had found that on 2026-09-25, and the plan checked the preflight alone. Deployed data layer first, then the page.
  - **#472** (`12d11886`): the deploy's networks choice, each build's own e2e, mainnet fixtures, Paid's summary and the token lists without logos. Its Networks step had a plain YAML value with `: ` in it, so the workflow file didn't parse and its Run workflow button vanished: that shows only as a failed push run named by the file's path, never in a pull request's checks.
  - **#474** (`6cdf98b0`): that step as a block, and `workflows.test.ts`'s scan for a plain value with `: ` in any workflow.
  - **#475** (`9f995e1a`): the wallet's `TokenPicker` in place of a `<select>` that picked a token on one click (the owner's report on the live page). Deployed with mainnet on, 2026-12-17.
  - **#476** (`c0739056`): the first token box added is focused once the picker closes, where focus fell to the page and typing went nowhere (the owner couldn't send 0.000001 USDM, and took it for their own slip), and a box's notes say why it refuses what's typed or waits.
- **60e:** the wallet's Copy pay link and the docs, as above.

**Live runs:** Claude's on preprod, five payments (60d); the owner's with Eternl on preprod, which brought Paid's summary. The owner's first mainnet payment was still to come as this was archived, and Lace is in the backlog.
