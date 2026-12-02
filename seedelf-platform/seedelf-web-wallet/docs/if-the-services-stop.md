# If Seedelf's services stop

Seedelf Wallet uses three services of its own: the Cardano server it reads mainnet through first (`mainnet.seedelf.logicalmechanism.io`), the relay Messages go through on that server, and giveme.my, which lends private payments their collateral. Your money never depends on them. It sits on the Cardano blockchain, under keys only your recovery phrase makes, and Seedelf's contracts need none of these services. This page says how to keep using the wallet without them.

## Keep the wallet

- **From the Chrome Web Store,** as you installed it.
- **Or from its source,** if the listing is gone: [extension/README.md](../extension/README.md#build-and-load-in-chrome) says how to build it, and Chrome's **Load unpacked** installs what you built. [releases.md](releases.md) lists the commit each version was built from, so you can build the one you had.
- **Then restore from your recovery phrase,** on the network you used. It brings back your private balance, your Seedelfs, your Lovejoin boxes and your public accounts. A wallet installed another way starts empty, whatever the old one held: the phrase is what holds your money.

## Read Cardano without Seedelf's server

- **Settings → Network → Read Cardano through Koios only.** Koios is a public Cardano API that others run. The wallet then reads and sends everything through it.
- **Without that switch,** the wallet already turns to Koios for any part Seedelf's server doesn't answer, for 5 minutes at a time. Preprod always reads Koios.

## Private payments without giveme.my

- **Settings → Collateral:** set aside 5 ₳ in your public account, then turn on **Put it up for private payments too**.
- **Every private transaction then puts up your own collateral** and asks giveme.my nothing: private payments, Make public, creating and removing a Seedelf, private sessions' fundings, Lovejoin boxes coming back and pools started from your private balance.
- **What it costs:** each of those transactions carries your public account's address on the blockchain, so anyone can tie it to that account. A private session's 5 ₳ collateral comes back with the rest of its money, never mixed. [privacy.md](privacy.md#the-public-accounts-collateral) says what that ties.
- **Turn it off** to go back to giveme.my's, which ties none of them to your account.

## Your public account in another wallet

- **The public account is a standard Cardano account** (CIP-1852). Your recovery phrase restores it in other Cardano wallets too, Lace, Eternl and Yoroi among them, with the same addresses, balance and staking.
- **The private balance needs Seedelf Wallet.** No other wallet reads it.

## What doesn't come back

- **Messages.** They go only through Seedelf's relay, and there's no other relay to switch to. Without it, the Messages page can't read or send. Your money and everything else in the wallet carry on.
