# Security Policy

How to report a security vulnerability in Seedelf, and the bug bounty a report may earn. Seedelf is a stealth wallet for Cardano. This repository holds its contracts, the `seedelf-cli`, the Seedelf Wallet for Chrome, the wallet's data layer and the pay page, where any browser wallet pays Seedelfs (see the [README](./README.md)).

## Reporting a Vulnerability

Please do not open a GitHub issue or a support ticket in the [Seedelf Discord](https://discord.gg/r8VwV2jGBy) to report security issues: those are for support and bugs.

To report a vulnerability, send an email to support@logicalmechanism.io

If you need to communicate sensitive information to the developers, encrypt it with OpenPGP (such as GnuPG) to the following key.

| Name                        | Fingerprint                                       |
|-----------------------------|---------------------------------------------------|
| support@logicalmechanism.io | 8DF2 B3E9 B711 42BF E4F2 DF15 9C67 8E93 1E72 130D |

The support key can be found in the [/util/pubkeys/support.asc](./util/pubkeys/support.asc) file.

## Bug Bounty Program

A vulnerability report may result in a bounty **if and only if** the issue can result in **a loss of funds**.

You must describe a **plausible scenario** in which a loss of funds can occur (or has occurred) that **isn't solely attributable to user error**.

Only **the code** of the **latest tagged release** of **[this repository](https://github.com/logical-mechanism/Seedelf-Wallet/)** is in scope. For the CLI and the contracts, that's the latest version tag, of the form `x.y.z`; for the Seedelf Wallet, the latest tag of the form `web-wallet/x.y.z`. The repository's [tags](https://github.com/logical-mechanism/Seedelf-Wallet/tags) list both. For the pay page, it's the commit its footer shows, as published at `https://logical-mechanism.github.io/Seedelf-Wallet/`.

**The bounty can only be rewarded in ADA**, paid to a Cardano mainnet address or a Seedelf that you give us. No identity verification is required. The developers determine the bounty amount for your report, which depends on the severity of the issue and other factors, and ranges from 1 USD to 10,000 USD (in terms of ADA).

**US sanctions apply to the bounty,** which is paid from the US. Before paying we ask you to confirm that you aren't on a US sanctions list and aren't in, or ordinarily resident in, a country or region US sanctions cover as a whole (today Cuba, Iran, North Korea, and Ukraine's Crimea, Sevastopol, Donetsk and Luhansk), and we check the name or handle you report under against OFAC's public list. We can't pay where the law doesn't allow it.

Clarifications on scope:

- Custom builds are out of scope, and so is a copy of the pay page at any other address.
- The developers **must be able to reproduce and fix the issue**. It is out of scope if the issue cannot be fixed **in our code** for any reason.
- Loss of funds due to malware on the user's machine is out of scope.
- Memory imaging, including cold boot attacks, is out of scope.
- Social engineering against users is out of scope.
- Any form of physical or psychological coercion is out of scope.
- Vulnerabilities that are attributable to hardware are out of scope.
- A report is invalid and not eligible for a bounty from this program if the developers fix the issue noted in the report in the `main` branch before we receive your report.
- If the vulnerability involves binary exploitation, we may ask you to provide a proof of concept of secret key exfiltration.
- Vulnerabilities present in Aiken (the language the contracts are written in) that the Seedelf developers have not introduced are not eligible for a bounty from this program.
- Vulnerabilities present in any of our third-party dependencies must be reported upstream and are not eligible for a bounty from this program.
- Attacks that need a compromised or dishonest data source (the data layer the Seedelf Wallet reads mainnet through, or a backend of Koios, a public Cardano API) are out of scope: the CLI and the Seedelf Wallet trust their data sources to report the chain truthfully (see [Data Layer Reliance](./README.md#data-layer-reliance)).
- Seedelf Messaging (the seedelf-messaging crate, its relay, and the wallet's Messages) is out of scope, except a flaw in it that exposes the Seedelf key.
- Known vulnerabilities will result in a bounty not being awarded. We might make an exception if the developers underestimated the severity of the reported issue without an immediate fix.
- If, during your research, you disrupt Seedelf's release infrastructure or services or attempt to coerce its developers, you will not be awarded a bounty.