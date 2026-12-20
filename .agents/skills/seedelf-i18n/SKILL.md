---
name: seedelf-i18n
description: Maintain English, Spanish and Japanese copy in Seedelf Wallet and its pay page. Use for translation, changed warnings, critical keys, blind back-translation, provenance and generated bundles.
---

# Wallet translations

Work from [the glossary](../../../seedelf-platform/seedelf-web-wallet/docs/i18n/glossary.md)
and [the locale tests](../../../seedelf-platform/seedelf-web-wallet/extension/tests/i18n.test.ts).
Paths below start at [the wallet](../../../seedelf-platform/seedelf-web-wallet/).

## Follow a string to the screen

1. Find the key, its callers and the values passed into it. Check whether it
   reaches a warning through a helper, a worker error or a placeholder. Keep
   translations lazy so switching language updates the UI.
2. Update `extension/src/i18n/translations/{en,es,ja}.json` together. Match
   placeholders, locale-specific plural forms, negation, amounts, network names
   and who learns or pays what. Preserve the glossary's fixed names and BIP39
   words. Read the whole rendered sentence, including interpolated text.
3. Name privacy and warning keys with `.privacy.` and `.warn.` as applicable.
   From `extension/`, run `node scripts/i18n-critical.mjs` to inspect the
   derived set. Use `--write` when the set changes and inspect the diff.
   Check changed values even if every key was already present.

## Verify meaning

For new or changed critical translations, have the translated value rendered
back into English without the English source in view. Compare that result with
the source, correct any drift and repeat as needed. A reviewer who has seen
the source cannot claim a blind check. If independent review is unavailable,
identify the pending keys and leave the verification outstanding.

Maintain the ES and JA provenance files in `docs/i18n/` with the actual method
used. Credit the actual reviewer in `verified-critical-<lang>.json` for verified
values. Preserve earlier attribution. A key's previous approval does not verify
its new wording. Never relabel a draft to satisfy a test.

## Check both consumers

- From `extension/` run `npm test -- tests/i18n tests/words.test.ts`. For
  renamed controls also check `tests/live-runs-copy.test.ts`,
  `tests/store-images-copy.test.ts` and the affected browser flows.
- Edit the [pay page](../../../seedelf-platform/seedelf-web-wallet/pay/README.md)'s
  own strings under `pay/src/i18n/own/`. When its own words, imported wallet
  strings or imports change, run `npm run i18n` from `pay/`, review the
  generated bundles and run `npm test -- tests/i18n.test.ts` there.
- Report changed critical values, verification evidence and open translations.
