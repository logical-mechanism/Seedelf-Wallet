# Seedelf terms of use

**Effective 2 December 2026.** These terms cover Seedelf Wallet (the browser extension), the Seedelf CLI, and the services they use that Logical Mechanism LLC runs: the Cardano server at `mainnet.seedelf.logicalmechanism.io`, with its message relay, and giveme.my. Using any of them means you accept these terms. What changed, and when, is under *Changes* at the end.

## What Seedelf is

- **Software on your device.** Seedelf Wallet and the CLI make and keep your recovery phrase and keys on your device, and build and sign every transaction there.
- **Your funds are yours.** Logical Mechanism never holds your funds and can't move them: only your keys can. It doesn't take, hold or send money for you, and it isn't your bank, broker, exchange or custodian.
- **The contracts are code on Cardano.** The Seedelf and Lovejoin contracts have no owner and no admin key. No one, Logical Mechanism included, can change or stop them.
- **Open source.** The software is published under its licenses (MIT, and Apache-2.0 for some parts). Nothing here takes away what those licenses give you.

## Our services

- **What they do.** The Cardano server reads the blockchain for the wallet and passes on the transactions you've signed. giveme.my lends its own collateral to private transactions and signs for that collateral alone. The relay carries sealed messages. They're free.
- **Your funds don't need them.** The wallet can read Cardano and send through Koios instead (Settings → Network), the wallet and the CLI can put up your own collateral (Settings → Collateral, `--own-collateral`), and the contracts never need any of them. Messages do need the relay: there's no other. [If the services stop](../if-the-services-stop.md) says how to keep using the wallet without them.
- **We may change, limit or stop them** at any time, for anyone or anywhere, including where the law requires it. We don't promise they're available.
- **What they see and keep** is in the [privacy policy](privacy-policy.md).

## Your part

- **Keep your recovery phrase safe.** Anyone who has it controls your funds. No one, us included, can recover it, undo a transaction, or get funds back.
- **Check what you sign.** A Cardano transaction is final, and public: its amounts, tokens and timing.
- **Use Seedelf lawfully.** Don't use it, or our services, to break the law: sanctions, money laundering and fraud laws included.
- **Sanctions.** You may not use our services if you're on a US sanctions list, or from a country or region US sanctions cover as a whole (today Cuba, Iran, North Korea, and Ukraine's Crimea, Sevastopol, Donetsk and Luhansk). Our services refuse requests from those places.
- **Your own laws.** The software uses encryption and is published as open source. Following the laws where you use it is up to you.

## No warranty, and limits

- **As is.** The software and the services come "as is", with no warranty of any kind. Seedelf and Lovejoin have had no third-party audit.
- **No liability for losses.** As far as the law allows, Logical Mechanism isn't liable for any loss from using them: lost funds, fees, or a service that isn't there when you need it.
- **Others' terms.** Koios, Minswap, CoinGecko, Blockfrost, and the sites you connect have terms of their own.

## Contact

Open an issue on [GitHub](https://github.com/logical-mechanism/Seedelf-Wallet/issues), or write to support@logicalmechanism.io.

## Changes

If these terms change, we'll update this page and its date, and list the change here.

- **2 December 2026:** the wallet can put up your own collateral too, and *Our services* links to what to do if they stop and says Messages need the relay.
- **1 December 2026:** the first version.
