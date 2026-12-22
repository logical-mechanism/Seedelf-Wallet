# Chunk 62 · Private input selection

✅ Merged in [#487](https://github.com/logical-mechanism/Seedelf-Wallet/pull/487) at `3a2499c7`.

On 2026-12-20 the owner asked for the selector to work in Seedelf and for the independent algorithm, Lean proofs and paper to live outside the wallet. The wallet must build on its own.

## Implementation choices

- Preserve the current feasible selection, including purpose, box and token rules. Prefer fewer new pairs of source labels when merging. Break ties between single histories by choosing the smallest sufficient balance. Current labels are evidence of prior links. Equal amounts alone say nothing about shared ownership.
- Use bounded local comparisons and the wallet builder's estimate. Retain the working selection if a candidate fails to build or costs more. No probabilities or assumed future deposits. No global optimality claim.
- Work with the sealed histories the worker already supplies. No new service requests, identifiers, storage, telemetry or UI. No intervention in Max, manually chosen inputs, public funding, pool launches or history-blind selection.
- Keep every companion of a Lovejoin return. Preserving the boxes alone changed the outcome of the box rule's reference cases. Leave every token input fixed on a token send. For a mint or an ADA payment a candidate can leave an incidental bundle behind.
- Compare up to 4,096 choices and rebuild up to six drafts after a spend fits. Those limits are engineering choices. The selector uses the current balance in a connected history as a tie-breaker and makes no forecast of later payments or receipts.

## Checks

- ✅ Trace the worker, WebAssembly and core calls for a privately funded mint and payments.
- ✅ Exercise the core selector, including transitive overlap, fees, assets, session and return protections, the six-build cap and fallback on a fragmented wallet. The unchanged box reference suite passes.
- ✅ Check the private mint through both the Rust API and built WebAssembly, including the selected input, mint name, change and fee. Check the CLI transfer, extension history and payment tests. Update [architecture](../../architecture.md#transaction-building), [flows](../../flows.md) and [privacy](../../privacy.md#known-links). No live transaction or release.
- ✅ Formatting and Clippy on the changed Rust targets pass. A broader Clippy run with all test targets reports an existing `unnecessary_unwrap` in `seedelf-core/tests/exact_after_too_large_test.rs` at line 421.

## Integration review

- ✅ Two regressions reproduced on `41093262`. A merge could win a tie because its balance was recorded as zero. Six candidates with extra review classes could displace a valid alternative before the wallet applied its class limit. Prefer a single connected history on ties and apply the limit before keeping candidates.
- ✅ Build private mints, Sends and Make public transactions through the worker with two synthetic receipt histories. Check the stored transaction inputs, review, fee, change history and requests. Run with recorded parameters and [live preprod parameters](../../development.md#testing-layers). The separate read-only Koios test now compares the public account's balance with the actual rows, since anyone can empty the public test account.
- ✅ Run the preprod-only worker tests and Chromium flows for public and private payments, session funding, Lovejoin and Max over recorded responses. No test submits a transaction to the network.

## Local timing

The built WebAssembly `buildMint` took a median of 68 ms with 16 inputs available, 161 ms with 128 and 860 ms with 1,000 on this machine under Node 24.19.0. Three calls per size followed one warm-up call. The fixture was the private mint test's 4 + 10 ₳ history and separate 6 ₳ receipt with the remaining outputs each a separate 10 ₳ receipt. Each build spent only the 6 ₳. These figures include input checks and transaction measurement. They describe a single synthetic workload and give no worst-case latency guarantee.

## The record

PR #487 added the comparison to private mints, Send, Make public and session funding. It kept the working spend as a fallback and added tests in core, WebAssembly and the worker. The 1.11.5 review found two cases where a replacement could link independent histories. The release branch scopes a bare `unknown` to its transaction and keeps separate public accounts out of a replacement when the original inputs did not touch them.
