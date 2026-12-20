---
name: seedelf-frontend
description: Implement or review Seedelf Wallet React screens, the Chrome side panel, full tab, connector windows or the pay page. Use for layout, accessibility, interaction and UI regression checks.
---

# Seedelf Wallet UI

Start at the [screen rules](../../../seedelf-platform/seedelf-web-wallet/docs/development.md#rules-for-a-change-to-the-screens)
and the affected [flow](../../../seedelf-platform/seedelf-web-wallet/docs/flows.md).
Paths below start at the [extension](../../../seedelf-platform/seedelf-web-wallet/extension/).
For Manifest V3 API details, consult the relevant topic in the
[existing Chrome references](../../../seedelf-platform/seedelf-web-wallet/extension/.claude/skills/chrome-extensions/references/extensions/).

## Follow the interaction

Trace the route from `src/ui/App.tsx` into the screen, its shared components
and the state that controls each action. Compare a nearby screen before adding
styles. Reuse `Screen`, `Callout`, `Hint`, amount and review components, and
`src/ui/styles.css`. Preserve the distinction between public account and
private balance, the chosen network and what a confirmation actually sends.

- Keep key operations, state transitions and network access in the worker.
  Follow typed requests through `src/shared/rpc.ts` and the worker handlers.
  Check the [architecture](../../../seedelf-platform/seedelf-web-wallet/docs/architecture.md)
  before changing ports, storage, content scripts or worker lifetime.
- Keep costs, privacy consequences and irreversible actions visible before the
  relevant choice. Use hints for optional explanation. New requests or hosts
  need an owner decision, request counts and a privacy policy update.
- For copy changes use the [translation workflow](../seedelf-i18n/SKILL.md).
  A renamed control updates the flow and affected e2e, store-image and live
  script selectors in the same commit. Prefer accessible names and roles.
- Check [pay page](../../../seedelf-platform/seedelf-web-wallet/pay/README.md)
  imports before changing shared UI. The page supplies its own branding,
  translations and wallet connection. Keep signing in the payer's wallet.

## Verify the changed state

Run `npm run typecheck` and focused Vitest tests. Markup checks alone miss
interactions. Build fresh with `npm run build` and use a matching Playwright
test, e.g. `npm run e2e -- --grep "pattern"`. Confirm tests actually ran.
Use the repository's fake services and wallets for browser checks.

Inspect the full tab and narrow side panel where applicable. Exercise keyboard
focus and dismissal, long translated labels and asset names, empty balances,
loading, refusal and retry. For approval flows also check repeated presses,
lock, account or network changes and an outdated review. Report which states
were exercised and what remains unverified.
