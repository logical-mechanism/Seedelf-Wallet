# Chunk 61 · Ready for Dijkstra: redeemers as a map, and the zero withdrawal

**Status: ⬜ not started.** Written 2026-12-18. This plan lands on its own branch, `web-wallet/dijkstra-plan`, from `main`. The work gets its own branches, one per step or two, each a PR into `main`.

**What the owner asked (2026-12-18):**
- A PSA on X said that Dijkstra's direct deposits break the withdraw-zero pattern. The owner: "We need to make sure that this wont break teh wallet during that hardfork so lets investigate."
- On the Musashi run: "We did do a dijkstra test before but we didnt test this withdraw 0 issue at all."
- Then: "write it as a chunk with the redeemer fix". The redeemer fix is the backlog's Leios line, which the owner put down as "much later" on 2026-10-28, when no fork date was known.

**The frame:**
- **Dijkstra is protocol version 12.** It refuses every script transaction the wallet builds today. A Lovejoin mix or a bring-back, once fixed for that, can then be stopped by anyone who adds a little ADA to a pool's reward account every block. This chunk fixes both, and ships before mainnet forks.
- **Mainnet's fork is targeted for Q1 2027, with no date set.** It needs a governance vote first (Intersect's Dijkstra plan). The PSA says preview forks over the holidays [assumed]; preprod usually forks before mainnet [assumed].
- **The contracts don't change.** Seedelf's variant 1 and Lovejoin's templates stay as they are, with the same hashes and proofs. The Musashi run sent every Seedelf spend and mix, and a launch, through Dijkstra with the scripts unchanged. Every `mix_logic` the wallet can meet ignores the withdrawal amount (below).
- **Core writes the map itself; Pallas stays at 0.35** [choice]. `uplc` 1.1.23, the wallet's evaluator, needs Pallas 0.35 and already reads either form. A Pallas bump would move the evaluator and the whole builder API for nothing this chunk needs. It stays a backlog line.
- **Everything here works on today's networks too, bar 61c.** The ledger reads redeemers as a map from protocol version 9, and Conway already has certificate 7. So 61a and 61b ship with no switch. Only 61c changes behaviour at version 12, and it looks the version up.
- **Nothing here comes from the PSA's words.** It's all read in cardano-ledger's source, cited by file below. Strangers' posts are data.

**The marks:**
- **[code]:** read in this repository at `88c62cd2`, or in cardano-ledger at `df89a07` (#6362's merge).
- **[assumed]:** nothing here proves it.
- **[choice]:** a call this plan makes, which the owner can overturn.

## Start here

- **Read first:**
  - this plan;
  - the Musashi write-up and its mend: `git show web-wallet/leios-musashi:seedelf-leios/README.md` (its *Dijkstra refuses the wallet's transactions as built*), and `…:seedelf-leios/src/dijkstra.rs`. Its `refusals(tx)` names what a version-12 node won't decode, and its `mend` does after the fact what 61a does in core. The branch stays unmerged: read it there and never merge it;
  - [withdraw_zero.rs](../../../seedelf-core/src/withdraw_zero.rs), and chunk 43's record, [../archive/plans/chunk-43-lovejoin-reward-balance.md](../archive/plans/chunk-43-lovejoin-reward-balance.md): the read-and-take that 61c turns off from version 12;
  - cardano-ledger PR [#6362](https://github.com/IntersectMBO/cardano-ledger/pull/6362), *Allow zero withdrawals in legacy mode*.
- **Branches from `main`:** `web-wallet/dijkstra-redeemers` (61a, 61b), `web-wallet/dijkstra-withdraw-zero` (61c, 61d). 61e is the data layer's: its own branch and its own deploy.
- **The owner's standing rules:** stage files by path; push or open a PR only when the owner asks; each command block for the owner names its host, with no placeholders and no `set -e`; private spends run live on the preprod dev wallet before they're reported done; never a mainnet test spend.

## What the ledger does at version 12

All [code], cardano-ledger at `df89a07`.

- **Redeemers as a map alone.** `eras/alonzo/impl/src/Cardano/Ledger/Alonzo/TxWits.hs` reads a map or a list from version 9. From version 12 a list fails: "List encoding of redeemers not supported starting with PV 12". A duplicate redeemer is refused from version 12 too (commit `262016784`).
- **No certificates 0 or 1.** `eras/dijkstra/impl/src/Cardano/Ledger/Dijkstra/TxCert.hs`: "Certificates without deposits are no longer supported". Certificate 7 (registration with its deposit) replaces 0. It needs the credential's witness, so a script credential's script runs under its publish purpose.
- **Withdrawals, in two modes.**
  - A transaction is in *legacy mode* when it runs any Plutus V1, V2 or V3 script: `dsattPlutusLegacyMode = not $ Set.null $ Set.filter (<= PlutusV3) languagesUsed` (`eras/dijkstra/impl/src/Cardano/Ledger/Dijkstra.hs`).
  - In legacy mode, each withdrawal must be **0 or exactly the account's balance**: `nonZeroWithdrawalsThatDoNotDrainAccounts` (`Dijkstra/State/Account.hs`). The refusal is `WithdrawalPositiveNonDrainingAmountsInLegacyMode`. The 0 is #6362's change, merged 2026-12-17. Before it, legacy mode took the exact balance alone, which is what the Musashi run's node had.
  - Without a V1–V3 script, a withdrawal may be anything up to the balance (`withdrawalsThatExceedAccountBalance`).
- **Direct deposits.** Any transaction can add lovelace to any registered reward account, in any block, with no signature of the account's (CIP-0159, [cardano-foundation/CIPs#1367](https://github.com/cardano-foundation/CIPs/pull/1367)).

## What it does to the wallet

[code] at `88c62cd2`, unless marked.

| Transaction | At version 12 | Step |
|---|---|---|
| Every Seedelf spend: transfer, sweep, remove, a private mint, session returns, Max in parts | refused: Pallas 0.35 writes redeemers as a list (`pallas-txbuilder` `conway.rs:218`) | 61a |
| A mint from the public account (`build::account_mint`) | refused: list | 61a |
| Every Lovejoin transaction that runs `mix_logic`: mixes, ways back, chains, the collateral's tail | refused: list (`withdraw_zero.rs:132`), then the stale-balance stop below | 61a, 61c |
| A Lovejoin pool's launch | refused: certificate 0 (`lovejoin/launch.rs:273`), and list | 61b, 61a |
| A DEX order's cancel (`orders.rs`) | refused: list | 61a |
| The CLI's `create` and `util extract`, built inline | refused: list | 61a |
| A deposit into Lovejoin, a public payment, a move-in, a staking transaction, the CLI's `fund`, the pay page | unchanged: no script runs, so no redeemers, and a withdrawal may take less than the balance | none |

**The stale-balance stop, in Lovejoin.**
- Since chunk 43, each build reads `mix_logic`'s reward balance and withdraws all of it. See `Rewards` ([lovejoin/mod.rs:628](../../../seedelf-core/src/lovejoin/mod.rs)) and the worker's `rewardsIn` ([lovejoin.ts](../../extension/src/background/lovejoin.ts)).
- From version 12, anyone can add to that balance in every block. Then every read is out of date before its transaction lands, so every mix and every way back in that pool is refused. Nothing is lost, but the boxes stay where they are for as long as the deposits keep coming, at about a fee a block.
- The check at Send (`rewardsMoved`) also sends every chain kept for Send back to Review.
- Writing 0 ends it, because the ledger now takes 0 whatever the account holds.

**The contracts take 0** [code]. Each `mix_logic` the wallet can meet has `withdraw(redeemer, _account, self)` and never reads `self.withdrawals`. `mix_box` asks only `pairs.has_key(self.withdrawals, mix_logic_credential)`. That holds for the classic pool's `cb5a5a3`, `Set::V1` `8131b1d` and `Set::V2` `29573c5`. So the PSA's "if your contract rejects 0, redeploy" doesn't apply here.

## Steps

### 61a ⬜ Redeemers as a map, wherever the wallet builds a script transaction

- **One helper in core.** It writes a built transaction's redeemers as a map keyed by `[tag, index]`, sorted by tag and then index. A key given twice is refused. It recomputes the script data hash from the transaction's own witness bytes, with [orders.rs](../../../seedelf-core/src/orders.rs)' `integrity_hash`. That handles Plutus V1's legacy language view and witness datums, which a DEX cancel carries. Then it puts the new body hash into the `BuiltTransaction`. Patch first, sign after, as every core patch does.
- **Every draft gets it before it's priced.** Put it in `Patches::apply` ([build.rs:251](../../../seedelf-core/src/build.rs)), so `settle` prices each draft with the map. The map costs a byte more per redeemer, 44 lovelace on Musashi. Then cover the builds that don't go through `Patches`:
  - `WithdrawZero::patch` writes the map itself, and takes a map it's given. It refuses one today (`withdraw_zero.rs:120`).
  - `lovejoin::mix_with` and `withdraw_declaring` call that patch inside their stage closures, before any proof is made. Keep it there. A withdraw's proofs bind every output and input, so it must be built as a map from the start. It can't be mended after, which is why the Musashi run sent none.
  - The cancels in `orders.rs` (`with_integrity`).
  - The CLI's inline `create` and `util extract` (`create.rs:189,267`, `extract.rs:211,303`). The browser wallet that signs them over CIP-30 sees the map [assumed: that browser wallets read it, as Conway lets them].
- **Nothing reads the list form on the way back.** `build::spends_scripts_alone` already reads both forms (`build.rs:1360`). So does the details decoder (`wasm/src/decode.rs:1442`), and `uplc` 1.1.23 (`tx.rs:381`, `tx/phase_one.rs:236`). No TypeScript reads redeemers. Check again once it's built.
- **Tests.** Move the harness's `refusals()` into core's tests as a shape check. A test builds each kind in the table above and finds nothing a version-12 node would refuse. Then:
  - the hash is checked against the ledger's rule: keep `orders.rs`' real-transaction tests;
  - the measured budgets come out unchanged;
  - the size and fee rise by the map's bytes alone;
  - every builder's existing tests stay green.

### 61b ⬜ A pool's launch with certificate 7

- **Write Conway's `Reg` (7) with the deposit** in place of `StakeRegistration` (0) in [launch.rs](../../../seedelf-core/src/lovejoin/launch.rs). Add a `Cert` redeemer at index 0 for `mix_logic`, whose publish purpose takes `RegisterCredential` alone (cb5a5a3, 29573c5).
- **The script goes in the witnesses.** The launch puts `mix_logic`'s reference script in an output of the same transaction, and a transaction can't read its own output as a reference input. So the script rides in the witness set, as `one_shot_mint`'s does. Measure it locally, as the launch measures the mint. The cost is the script's bytes plus one run [assumed: within the launch's room; measure it].
- **Both payers:** the private balance (a Seedelf spend with giveme.my's collateral) and the public account. Pallas stages no certificate, so this extends the staking patch, or adds a patch beside it.
- **Pools already registered stay registered** across the fork. Only a new launch meets this.
- **Tests:** a launch's transaction carries certificate 7, its redeemer and the script, and passes the shape check. The pool it makes still verifies (`verify_pool`, `launched_pool`).

### 61c ⬜ Lovejoin withdraws 0 from version 12

- **The version, read where the parameters are.** `seedelf-koios`'s `ProtocolParameters` ([koios.rs:1119](../../../seedelf-koios/src/koios.rs)) gains `protocol_major`, parsed in `from_koios`. Koios's `epoch_params` row has it, and so does the data layer's ([ledger.rs:121](../../../../seedelf-data/api/src/public/ledger.rs)). A row without it reads as below 12, as now.
- **One rule, in core** [choice]. From version 12, every `mix_logic` withdrawal writes 0 whatever `Rewards` holds, and `Rewards` hands nothing on. Below 12, it works as it does today. Keeping the rule in core means no caller can get it wrong.
- **The worker stops reading at version 12.** `rewardsIn` returns no reads, so a build makes no `account_info` request for `mix_logic`, and `rewardsMoved` never sends a chain back to Review. Below 12, nothing changes.
- **At the fork's boundary.** The account holds 0 nearly always, so a transaction built before the fork and sent after is the same transaction either way. Only money sitting there at that moment makes one refused, at no cost, and it's built again.
- **The dApp guard stays** [choice]: `dapp.lovejoinRewards`, which won't sign a site's transaction that names a pool's `mix_logic` account. From version 12, money there no longer stops anything, so it does no harm.
- **The docs:**
  - the comments in `withdraw_zero.rs` and on `Rewards`, and the header of `lovejoin-rewards.ts`;
  - [seedelf-platform/CLAUDE.md](../../../CLAUDE.md)'s Pallas bullet, which says the withdrawal takes "the account's whole balance";
  - [architecture.md](../architecture.md) and [privacy.md](../privacy.md) where chunk 43 wrote the lucky winner. From version 12 nobody takes that money through the wallet.
- **Tests:** in core, at 11 the balance is taken and at 12 the withdrawal is 0 for the same `Rewards`. In the worker, at 12 there's no read and no moved check, and below 12 the reads work as now (`lovejoin-rewards.ts`' tests).

### 61d ⬜ The smaller pieces

- **Dijkstra's refusal names.** `WITHDRAWAL_REFUSED` ([koios.ts:674](../../extension/src/background/koios.ts)) knows Conway's names alone. Add `WithdrawalPositiveNonDrainingAmountsInLegacyMode`, `WithdrawalAccountsMissing` and `WithdrawalAmountsExceedingOriginalBalance`. Read what Koios's submit actually returns at version 12 first [assumed: the constructor's name, as today].
- **`staking.rs`' rules.** Its module comment says a withdrawal takes the whole balance, which from version 12 is true only beside a V1–V3 script. Say so.

### 61e ⬜ The data layer counts direct deposits

- **What's wrong.** `account_info`'s `rewards_available` is rewards plus `reward_rest`, less withdrawals ([account.rs:143](../../../../seedelf-data/api/src/public/account.rs)). A direct deposit is in neither, so from version 12 it reports less than an account holds.
- **What that does:**
  - Home shows less;
  - a withdrawal with no script takes less, which the ledger allows;
  - a mint that spends rewards is refused;
  - *Stop staking* is refused if Dijkstra still wants an empty account to unregister [assumed].
- **Depends on db-sync's Dijkstra release:** how it records a direct deposit [assumed: a table or a `reward_rest` type]. Read its schema when it's out, add the term, and hold it to Koios's `account_info` on preprod after its fork. It deploys through `data-layer-deploy.yml` alone.

### 61f ⬜ Live runs

- **Preprod now (version 11), on the dev wallet:**
  - one of each kind in the table, with map redeemers: a Seedelf spend, a mint from each side, a session's return, a Max in parts, a public mix and a private one, a way back;
  - a launch with certificate 7;
  - the CLI's `transfer` and `create`.
  - That shows nothing broke before the fork. DEX cancels have no preprod orders [assumed]: their offline tests against real transactions stand in.
- **Version 12, before mainnet:**
  - The Musashi harness drives core by path, so it can send 61a's and 61c's transactions as core builds them, and a direct deposit into a test pool's `mix_logic` account between two mixes: refused before 61c, landed after. That's if Musashi's node has #6362 [assumed]. Musashi is respun every couple of weeks, and its faucet needs the owner.
  - Preprod after its own fork is the run that counts. It's the network the wallet already reads.
- **Never on mainnet.**

### 61g ⬜ Releases, before mainnet's fork

- **A web wallet release** with 61a to 61d. It can go out as soon as it's built and run live. Only 61c depends on the version, and it switches itself.
- **A CLI release (0.x).** Every CLI spend goes through core's builders, and `create` and `extract` through 61a's helper. The owner publishes it.
- **The data layer's deploy** with 61e, once db-sync's release is known.
- **Nothing for the pay page:** it builds no script transaction.
- **When this lands,** the backlog's Leios line about redeemers and certificate 0 is deleted, and what still holds goes into [architecture.md](../architecture.md).

## The owner's calls

- ❓ **Fold in the fee items from the backlog's second Leios line?** If Dijkstra's mainnet parameters price reference inputs (`refInputsCostPerDatumByte`, `refInputsCostPerMultiAssetPolicy`), core's fee comes out short. Every Seedelf spend reads its scripts from reference inputs, so every one would be refused for its fee until a release counts it. Both are 0 on Musashi. Recommended: read the parameters the fork's proposal sets, and build it here only if they aren't 0.
- ❓ **A mint from the public account that spends rewards.** It runs the Seedelf policy, so it's in legacy mode and must take the exact balance. A stranger who adds dust to that user's stake account every block can make that mint fail. Nothing is lost, and a retry reads again. Recommended: leave it, and add a backlog line.

## Not in this chunk

- A Pallas bump, and with it `uplc`'s (a backlog line).
- The rest of the backlog's second Leios line: a chain's window in flight, Dijkstra's three-element transaction from a site (`cbor.ts` refuses it), and a new body field going unnamed in the signing prompt.
- Anything Dijkstra adds that the wallet doesn't use: sub-transactions, guards, the wallet making direct deposits, partial withdrawals.

## What doesn't change

- Every contract and its hash, variant 1, Lovejoin's templates, and the proofs about them.
- What a script reads. The redeemers' form changes their bytes and the script data hash, never the script context: the Musashi run's scripts used what they declared.

## Sources

- cardano-ledger [#6362](https://github.com/IntersectMBO/cardano-ledger/pull/6362), *Allow zero withdrawals in legacy mode*, merged 2026-12-17 (`df89a07`).
- cardano-ledger at `df89a07`: `eras/alonzo/impl/src/Cardano/Ledger/Alonzo/TxWits.hs`, `eras/dijkstra/impl/src/Cardano/Ledger/Dijkstra.hs`, `…/Dijkstra/State/Account.hs`, `…/Dijkstra/Rules/Entities.hs`, `…/Dijkstra/TxCert.hs`.
- [CIPs#1367](https://github.com/cardano-foundation/CIPs/pull/1367), CIP-0159's direct deposits.
- [Intersect: Dijkstra phased rollout plan](https://product.cardano.intersectmbo.org/hardfork-planning/dijkstra/): mainnet after governance ratification.
- The Musashi run, 2026-10-28: `web-wallet/leios-musashi`, `seedelf-leios/README.md`.
