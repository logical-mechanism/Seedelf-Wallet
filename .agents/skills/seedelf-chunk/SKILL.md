---
name: seedelf-chunk
description: Plan, resume, hand off or archive an owner-selected Seedelf Wallet chunk. Use for numbered plans, decisions, backlog reconciliation and the transition from a merged PR to the design docs.
---

# Seedelf Wallet chunks

Use the [chunk rules](../../../seedelf-platform/seedelf-web-wallet/docs/plans/README.md).
Paths below start at [wallet docs](../../../seedelf-platform/seedelf-web-wallet/docs/).
Read the current branch and worktree status before deciding where work belongs.

## Start or resume

- For a numbered request, search both `plans/` and `archive/plans/` by number
  and topic. Read the status, owner decisions and latest PRs. Confirm the next
  step against the code. An archived plan records past work. A live plan may
  already be waiting for archival.
- For new work, check [the backlog](../../../seedelf-platform/seedelf-web-wallet/docs/backlog.md)
  for prior decisions and declined items. Let the owner choose the scope.
  Small fixes use a focused PR and need no numbered plan.
- Allocate the next number from the highest numeric chunk in both directories,
  including lettered parts. Check concurrent work before claiming it. Create
  `plans/chunk-NN-topic.md` and use `web-wallet/<topic>` from current `main`.
  Keep one topic per PR. Use a separate worktree when another branch is active.
- A planning request ends with a plan. Capture the outcome, the owner's
  decisions and dates where known, open choices, steps, affected files and
  how to verify each step. Mark assumptions distinctly from decisions.
  For wallet features include privacy effects and service request costs.

## Hand off or close

Keep the live plan's status current using its existing symbols. At a pause,
identify the branch, PR, last verified step, outstanding checks and next action.
A step merged in a larger chunk closes that step alone.

When the chunk lands, move lasting decisions into the relevant design docs.
Delete settled backlog lines and leave remaining work as one line per item
with its reference ID. End the plan with the PR outcome and move it into
`archive/plans/`. Check relative links from the new location and update
incoming links in current docs. Preserve historical records.
