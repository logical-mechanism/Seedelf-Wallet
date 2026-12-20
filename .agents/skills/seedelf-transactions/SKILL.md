---
name: seedelf-transactions
description: Maintain or test Seedelf transaction construction across Rust, the CLI, WASM, the extension and pay page. Use for coin selection, fees, change, collateral, transaction review or submission behavior.
---

# Seedelf transactions

Read the [platform guide](../../../seedelf-platform/CLAUDE.md) for the relevant
builder and ledger details. Work from `seedelf-platform/`. Use offline fixtures
and synthetic keys. Keep live transactions and wallet secrets out of local tests.

## Trace one transaction

Start with the user-visible amount, destination, asset set and network.
Find the caller and follow it through construction, review, signing and submission.
Locate the first point that disagrees with the expected result.

- The CLI owns network calls in `seedelf-cli/src/commands/`. Some commands
  still build inline. Find all callers before changing a shared builder.
- The extension's worker calls [WASM](../../../seedelf-platform/seedelf-web-wallet/wasm/README.md).
  Follow `wasm/src/bindings.rs` into the Rust API, then into
  [core](../../../seedelf-platform/seedelf-core/src/). Keep core builders
  network-free. Preserve amount strings across JS and Rust.
- The [pay page](../../../seedelf-platform/seedelf-web-wallet/pay/README.md)
  builds its own WASM module separately with wallet bindings disabled.
  Preserve its export list and external CIP-30 signing.

## Verify the bytes

Add a focused regression test where the behavior originates. Decode the actual
transaction and check the affected invariants against the inputs and review.

- Account for lovelace, every token, mint or burn, rewards, deposits, refunds
  and fees. Check each output minimum, including change. Exercise exact funds,
  a shortfall and a split or Max payment when relevant. Use checked arithmetic
  or wider totals for quantities from outside the wallet.
- Price the final shape with protocol parameters. Match execution budgets by
  purpose and index, including extra inputs. Apply body patches before signing.
  Check collateral source, return and declared total for the applicable path.
- Match the selected network and frozen contract variant. Use `build::is_payable`
  for recipients. Preserve fresh registers and the selection rules that keep
  histories apart. Respect [protocol invariants](../../../CLAUDE.md#core-protocol-invariants)
  and frozen vectors.
- Compare decoded recipients, fee and change with the review. Confirm a retry
  after an uncertain submit uses the original bytes where the flow requires it.

## Pick tests by caller

Use `cargo test --locked -p seedelf-core --test <target>` with the affected
[core test](../../../seedelf-platform/seedelf-core/tests/). Exercise the CLI
with `cargo test --locked -p seedelf-cli --test cli <command>` and the WASM
API with `cargo test --locked -p seedelf-wasm --test api_test <filter>` or
its more specific target. Check that the filter ran the intended cases.
After a binding change rebuild WASM before its Node and worker tests. Update
the export table for changed exports. Preserve frozen fixtures.
