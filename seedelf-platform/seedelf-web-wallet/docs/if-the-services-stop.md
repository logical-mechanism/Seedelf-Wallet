# If Seedelf's services stop

Seedelf Wallet uses three services of its own: the Cardano server it reads mainnet through first (`mainnet.seedelf.logicalmechanism.io`), the relay Messages go through on that server, and giveme.my, which lends private payments their collateral. None of them holds your money. It sits on the Cardano blockchain, under keys only your recovery phrase makes, and Seedelf's contracts need none of these services. This page says how to keep using the wallet without them, and the one thing you need for it: 5 ₳ in your public account.

## Keep the wallet

- **From the Chrome Web Store,** as you installed it.
- **Or from its source,** if the listing is gone: [extension/README.md](../extension/README.md#build-and-load-in-chrome) says how to build it, and Chrome's **Load unpacked** installs what you built. Build 1.11.0 or later: earlier versions can't make a private payment without giveme.my. [releases.md](releases.md) lists the commit each version was built from.
- **Then restore from your recovery phrase,** on the network you used. It brings back your private balance, your Seedelfs, your Lovejoin boxes and your public accounts. A wallet installed another way starts empty, whatever the old one held: the phrase is what holds your money.
- **What a restore doesn't bring back:** your settings (both switches on this page start off again), Activity's history and what it knew of which money is tied to which account, your contacts and locked UTxOs, and a payment the old install was still waiting on. Money a private session left behind is found again.

## Read Cardano without Seedelf's server

- **Settings → Network → Read Cardano through Koios only.** Koios is a public Cardano API that others run. The wallet then reads and sends everything through it.
- **Turn it on once the server has stopped for good.** Left off, the wallet keeps asking the server's name first. If that name ever passes to someone else, they'd see what the server saw, and could answer wrongly.
- **While the server is only down,** the wallet already turns to Koios for any part it doesn't answer, for 5 minutes at a time, or an hour where the server says it isn't offered where you are. A server that never answers at all can hold a payment up a few minutes before the wallet sends it again through Koios; with Koios only on, nothing waits. Preprod always reads Koios.
- **A new install asks the server first, its first restore included.** To restore without asking it: create a wallet with a new phrase, turn Koios only on, then Settings → Remove wallet, and restore your own phrase. The switch stays on.

## Private payments without giveme.my

- **Settings → Collateral,** which shows whether giveme.my is answering: set aside 5 ₳ in your public account, then turn on **Put it up for private payments too**.
- **If all your ADA is private, the 5 ₳ has to come from outside the wallet.** Making money public is a private payment too, so it needs collateral itself. Send your public account exactly 5 ₳ in one payment, from any wallet or exchange, and the wallet takes it as the collateral with no transaction of its own. Or send more (6.2 ₳ covers it) and press Set collateral: that pays the 5 ₳ and a fee, and leaves change, which Cardano holds to about 1 ₳ at least.
- **Every private transaction then puts up your own collateral** and asks giveme.my nothing: private payments, Make public, creating and removing a Seedelf, private sessions' fundings, Lovejoin boxes coming back and pools started from your private balance.
- **What it costs:** each of those transactions carries your public account's address on the blockchain, so anyone can tie it to that account. A private session's 5 ₳ collateral comes back with the rest of its money, never mixed; one that was already in a Lovejoin pool when you turned this on stays there as a box, and Lovejoin → Bring it back brings it home. [privacy.md](privacy.md#the-public-accounts-collateral) says what that ties.
- **What's at risk:** your 5 ₳ comes back whole unless a contract fails, which the wallet checks before it sends. Even then the most taken is 3/2 of that transaction's fee: the transaction says so itself, and Cardano refuses it otherwise.
- **Turn it off** to go back to giveme.my's, which ties none of them to your account.

## Your public account in another wallet

- **The public account is a standard Cardano account** (CIP-1852). Your recovery phrase restores it in other Cardano wallets too, Lace, Eternl and Yoroi among them, with the same addresses, balance and staking.
- **The private balance needs Seedelf Wallet.** No other wallet reads it.

## What doesn't come back

- **Messages.** They go only through Seedelf's relay, and there's no other relay to switch to. Without it, the Messages page can't read or send. Your money and everything else in the wallet carry on.
