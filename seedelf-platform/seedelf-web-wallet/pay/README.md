# Pay a Seedelf

A single web page where anyone pays one Seedelf or several from their own browser wallet (CIP-30: Lace, Eternl and the others), in one transaction. Without it, only Seedelf Wallet and the CLI can pay a Seedelf.

The payer's wallet signs. The page holds no key and keeps nothing between visits.

It's at **<https://logical-mechanism.github.io/Seedelf-Wallet/>**, and that address alone is the real one. Seedelf Wallet's Receive copies a link to it for each of your Seedelfs. What it and the services it reads learn is in the privacy policy's [*The pay page*](../docs/store/privacy-policy.md#the-pay-page); a flaw in it that loses funds is in the bug bounty's scope, at the commit its footer shows ([SECURITY.md](../../../SECURITY.md)).

## What a payment shows

- **The chain:** the payer's wallet and the amounts, as any payment does. Each Seedelf is paid under a fresh copy of its key, so nobody reading the chain can tell which Seedelf was paid.
- **The wallet's data layer:** the page reads every Seedelf with the UTxO that holds it, and the protocol parameters, from Seedelf Wallet's own server ([`seedelf-data`](../../../seedelf-data/README.md#the-pay-pages-reads)): the same two requests for every visitor, naming only the network. A Seedelf is looked up among them on the payer's device, so no request names one. The payer's UTxOs come from their wallet, so the server never sees the payer's addresses; it sees their IP address, as any server does. Not Koios: its public tier sends a page on another site no CORS header, so a browser can't read it from here. On preprod the server reads Koios itself.
- **The host:** a pay link keeps its details after the `#` (`…/#to=5eed0e1f…&ada=25&network=preprod`; with no `network`, mainnet). A browser never sends that part to the server, so the host never learns which Seedelf a visitor came to pay. The wallet writes these links and the page reads them with the same module, [`extension/src/shared/pay-link.ts`](../extension/src/shared/pay-link.ts).
- **Paying privately,** so the payer's wallet doesn't show either, is Seedelf Wallet's Send privately. The page says so once a payment is sent.

## How it's built

- **The transaction is the wallet's own.** [`wasm/`](wasm/) is the crate `seedelf-pay-wasm`, three exports over `seedelf-wasm`'s code, taken without that crate's own exports:
  - `readUtxos`: the payer's UTxOs, read from the bytes their wallet hands over. One the payer's key can't spend alone (a script's, a Byron address's) is left out, and so is one it can't read: anyone can send a wallet a UTxO, so one never costs the payer the rest. The page says how many of each;
  - `buildPayment`: the payment, built as Seedelf Wallet's Send builds one to a Seedelf, with the same checks on each Seedelf and each amount;
  - `attachWitnesses`: the wallet's signature, added to the transaction.
- **The screens run the wallet's own modules** from [`../extension/src`](../extension/src): the name rule, the amount fields, the token registry and its marks, the minimum notes and the notes' look. [`vite.config.ts`](vite.config.ts) supplies two things at build time:
  - **The words.** The wallet's i18n reads [`src/i18n/bundles/`](src/i18n/bundles/) in place of the wallet's 1 MB of bundles. [`scripts/i18n.mjs`](scripts/i18n.mjs) writes them: the page's own words ([`src/i18n/own/`](src/i18n/own/), keys `pay.*`), plus every key of the wallet's that the wallet modules the page imports can ask for, copied from the wallet's files. A phrase the wallet says reads the same here.
  - **The look.** The wallet's colours, type and spacing are its `styles.css`'s `:root` block, read from that file when the page is built.
  - **The token lists, without their logos,** which the page never shows: mainnet's is 157 KB with them and 4 KB without.
- **A token off the wallet's list is typed and shown by the token registry's decimals,** as in the wallet. The wallet reads them with every row its data layer sends; the page's rows come from the payer's wallet, whose bytes carry none. So the page brings the file the data layer builds in ([`token-decimals.json`](../../../seedelf-data/api/data/token-decimals.json), mainnet's) as one of its own files, 43 KB gzipped, and fetches it with its WebAssembly at Connect, whatever the network and whatever the wallet holds. A load of either that failed is made again by the next Connect. A token the registry doesn't list, and every token on preprod, is in its smallest unit.
- **Keep ADA Handles in a public account.** Anyone can take a later payment to a handle in a private balance if it arrives without a datum. The page shows the wallet's [warning](../extension/src/ui/components/HandleWarning.tsx) as soon as a handle is picked for a Seedelf and again at Review for all handles in the payment. It recognises them [from the tokens alone](../extension/src/shared/handles.ts), without a network request.
- **The wallet is read again at Review, and only then:** its UTxOs and its change address, with the names and the parameters, so a payment is built from the wallet as it is then, an account switched to since Connect included. So Review never waits on how much ADA the wallet held at Connect, or on its having held nothing: the form says so, and pressing Review reads it again. A token is picked from what the wallet held when last read, so one received since isn't offered until the next read: a Review, or Disconnect and Connect.
- **A second pay link put in the same tab is read in place,** since a change after the `#` alone loads nothing: the new link's form, the wallet still connected. Never from under a payment the wallet is signing or sending, one it didn't sign or that may have gone out, or one just paid: then once that screen is left.
- **A payment the wallet signed and couldn't confirm it sent** is said on its review, then on the form and above every later review, with its Cardanoscan link (the newest five, were there more). It ends when that payment is itself sent, at a later try: another payment sent says nothing of it. The page keeps nothing between visits, so while one stands, or the wallet is signing or sending, the browser asks before the page is left.
- **The page is static.** `dist/` is all of it, built with a relative base, so it works at any address.
- **Content Security Policy:** a meta tag in the built page. Scripts and WebAssembly come from the page alone; the page connects only to itself and the data layer's server; images are its own or a wallet's `data:` icon. The page shows nothing inside another site's frame.
- **Networks:** `VITE_ENABLE_MAINNET=true` builds a page that pays on mainnet and preprod, mainnet first: what the deploy builds unless told otherwise. Unset, as in a local build, it pays on preprod alone and tells a mainnet wallet so.

## Build and test

From this folder (it needs the toolchain [`../wasm/build.sh`](../wasm/build.sh) asks for):

```bash
npm ci
npm run build        # the WebAssembly (../wasm/build.sh wasm/Cargo.toml), then the page into dist/
npm run dev          # a dev server, with no Content Security Policy
npm run typecheck
npm test             # Vitest
npm run e2e          # Playwright, on the built dist/
npm run i18n         # rewrite src/i18n/bundles after changing src/i18n/own or what the page imports
```

- **`build.sh` holds the module to [`wasm/exports.txt`](wasm/exports.txt):** the page's three exports and wasm-bindgen's two. Nothing of the wallet's may appear in it.
- **`npm run build:page`** stops if `src/i18n/bundles` is out of date.
- **CI:** pull requests run all of this in [`web-wallet.yml`](../../../.github/workflows/web-wallet.yml)'s `pay` job, then build the page again with mainnet on and run its e2e on that build too. The page is published only through [`pay-page-deploy.yml`](../../../.github/workflows/pay-page-deploy.yml), run by hand from `main`, with the owner's approval. The run chooses the networks (mainnet and preprod, or preprod only, which takes a live page back off mainnet), and it builds and tests the files it publishes.
- **Each build has e2e of its own.** The tests read `VITE_ENABLE_MAINNET` as the build did, so test a build with the same setting: `VITE_ENABLE_MAINNET=true npm run build:page && VITE_ENABLE_MAINNET=true npm run e2e`. A build tested as the other fails.
- **The e2e runs with no network:**
  - A fake browser wallet ([`e2e/support.ts`](e2e/support.ts)) holds the test phrase's recorded preprod UTxOs, or the same with every address moved to mainnet.
  - The data layer's server is answered from [`e2e/fixtures/`](e2e/fixtures/), written by [`e2e/fixtures/make.mjs`](e2e/fixtures/make.mjs) from the wallet's recorded data, with CORS on the page's routes alone, as the real one. Koios isn't answered: a read of it fails, as it would from the page.

## Writing the page's words

- Screen text stays short.
- A note about what the payment shows is named `pay.privacy.*`, and a warning `pay.warn.*`, as the wallet names them.
- English, Spanish and Japanese each have every key, with the same placeholders. [`tests/i18n.test.ts`](tests/i18n.test.ts) holds them to it, and to writing *Seedelf* and *Seedelf Wallet* as the wallet does.
