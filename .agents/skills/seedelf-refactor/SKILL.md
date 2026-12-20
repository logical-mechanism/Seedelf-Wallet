---
name: seedelf-refactor
description: Plan or perform behavior-preserving Seedelf Rust and TypeScript module splits, including chunk 59. Use to check source-reading tests, import paths, visibility and evidence that code only moved.
---

# Split a Seedelf module

For chunk 59, find `chunk-59-refactor.md` under the wallet's
[live plans](../../../seedelf-platform/seedelf-web-wallet/docs/plans/) or
[archive](../../../seedelf-platform/seedelf-web-wallet/docs/archive/plans/).
Check its status and prerequisites against today's files. Its line numbers
and proposed tools describe the planning commit.

## Before moving code

- Confirm the requested step, base commit and files. Check overlapping PRs
  and local worktrees. Coordinate overlapping edits with the owner. Keep
  independent fixes and renames separate from a mechanical move.
- Record line counts and applicable public exports, build outputs and focused
  test results. Search for tests reading the old source by name, constructed
  path, directory walk or `include_str!`. Verify each will still cover the
  moved implementation. Check 59a's prerequisites before dependent steps.

## Keep existing callers working

- In TypeScript use named value and type re-exports from the original module.
  Have moved modules import directly from each other. Check cycles, top-level
  reads and lazy translations. Preserve UI and service worker boundaries.
- In Rust retain the original parent with private child modules and explicit
  re-exports. Limit visibility to the narrowest scope needed. Recalculate
  relative includes. Check the public API and JavaScript export names.
- Update current references to moved definitions, including the key inventory
  when relevant. Preserve archived records.

## Prove the scope of the move

Use the plan's move checker if present. Otherwise compare removed and added
nonblank trimmed lines with multiplicity and account for unmatched lines.
Report a missing prerequisite honestly. A manual comparison alone cannot
complete a step that calls for the checker itself. Explain imports, re-exports,
visibility and include path changes. Investigate other differences.

For chunk 59 keep local checks light. Use `cargo check --locked -j 2` scoped
to the crate, targeted Clippy or `npm run typecheck` as applicable. Run focused
tests with limited workers, e.g. `npm test -- --maxWorkers=2 tests/<file>`.
Compare the extension build file list and worker output, WASM declarations or
crate exports as appropriate. CI covers the full suites.

Report the base, before and after sizes, remaining differences, source-reading
tests and checks actually run. Update the active plan for completed steps.
