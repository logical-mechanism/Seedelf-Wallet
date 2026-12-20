---
name: seedelf-release
description: Guide a Seedelf Wallet Chrome Web Store release through review, release PR, verified build, owner submission and final tagging. Use for a full release, a single stage or resuming a paused release. Excludes CLI releases and pay page publishing.
---

# Seedelf Wallet release

Work interactively. Establish the requested version, stage and scope from the
conversation, open PRs, tags and any previous handoff. A status request or review
alone stays read-only. A request for one stage ends there. For a full release,
continue through the authorized work until an owner decision or action is needed.
Ask only for missing decisions. Keep pushes, merges, live transactions, deploys
and tagging within the owner's authorization.

Read the [repository guide](../../../CLAUDE.md) and [platform guide](../../../seedelf-platform/CLAUDE.md).
Use the wallet's [release procedure](../../../seedelf-platform/seedelf-web-wallet/docs/development.md#web-store-release-copypaste-procedure)
for commands and [release checklist](../../../seedelf-platform/seedelf-web-wallet/docs/development.md#releasing-to-the-web-store)
for what to verify. Substitute the chosen version for examples. Keep track of
checks passed, failed, pending and explicitly skipped, including the owner's
decisions for this release.

## Review the release

1. Confirm which PRs belong in the release. Check CI and merge status. Keep
   unrelated work on its own branch. Once the intended changes land, identify
   the latest published `web-wallet/x.y.z` tag and the full commit ID of the
   current remote `main`. Cross-check the [release table](../../../seedelf-platform/seedelf-web-wallet/docs/releases.md).
2. For a full release, create `web-wallet/release-<version>` from that exact
   `origin/main` commit before review. When resuming, check the existing
   branch, its commits and any open release PR to avoid repeating work.
3. Review the entire tag-to-commit diff as a PR, including shared Rust and WASM,
   extension, pay page, data layer, dependencies and workflow changes where
   present. Use the merged PR list for context. Report findings in severity order
   with file and line references, user impact, test evidence and uncovered cases.
   Give the owner the reviewed range and any release blockers.
4. For a full release, test each review fix and commit it separately on the
   release branch. Review how the fixes interact with the rest of the release.
   Hold the PR until the version bump and list refreshes are ready too.

## Prepare the release PR

- Continue on `web-wallet/release-<version>`. If starting at this stage, create
  it from the reviewed `main` commit if needed. Bump the extension with
  `--no-git-tag-version`. Refresh and inspect the token registry, API token
  decimals, DReps and Lovejoin pools.
  Commit the version and refreshed lists together, separately from the fixes.
  Cardanoscan updates are a separate owner task.
- Follow the [preprod checklist](../../../seedelf-platform/seedelf-web-wallet/docs/development.md#preprod-checklist-before-a-release).
  Run the named suites. A blanket run of ignored tests rewrites a fixture.
  Coordinate manual and funded checks with the owner. Leave secrets with them.
  Check translations, store images, listing and privacy changes as applicable.
- Push the prepared commits together and open **one release PR into `main`**
  covering review fixes and release preparation. If the PR already exists,
  update it. This avoids a separate full CI run for the version and lists.
- Wait for successful required checks and the merge. Capture the full merge
  commit ID and review any changes since the reviewed branch tip, including
  intervening changes on `main`, before building the upload.

## Build and verify

Check whether the data layer or token list changed. When required, follow the
owner-approved [deployment procedure](../../../seedelf-data/deploy/README.md)
and verify the routes in the release guide before packaging.

Build with `npm run package` from the extension directory in a clean checkout of
the exact release merge commit on `main`. Confirm its version. Keep refreshes and
version edits on the release branch. Save the build's toolchain lines immediately.
Run the store e2e suite, cover manual checklist item 9 and compare the second,
isolated build's SHA-256 as the guide specifies. Resolve failures or mismatches
before handoff. Preserve the original ZIP. Rebuilding in place can overwrite it.

## Pause for the owner

Give the owner the absolute path to `extension/release/seedelf-wallet-<version>-mainnet.zip`,
its SHA-256, size in bytes, full build commit ID, version, release PR and check
results. Include any skipped checks and the toolchain lines for the record.
Keep this summary in the conversation so it can be pasted into a new session.

**Stop here.** The owner uploads the verified mainnet ZIP and submits it for
review in the Chrome Web Store. Ask them to confirm submission of this exact
version and ZIP, and to authorize tagging if that permission is still missing.
A successful build, an upload saved as a draft or silence leaves the release
waiting. No tag is created during preparation or packaging.

## Finish after submission

- On resume, recover the handoff and the owner's confirmation. Recheck the
  original ZIP's hash and size against the handoff and the version against
  the package manifest at the recorded commit. If evidence is missing or
  disagrees, pause and reconcile it with the owner. Never substitute a new
  build or the current branch tip.
- With submission confirmed and tagging authorized, inspect the exact tag
  locally and on `origin`. Stop on conflicting targets or a failed lookup.
  Reuse a matching local tag. A matching remote tag already completes this step.
  Otherwise create the lightweight `web-wallet/<version>` tag on the **recorded
  build commit** if absent, push only that tag and verify the remote target.
  Never move a published tag. A bare version tag triggers the CLI release.
- After tagging, keep the [release record](../../../seedelf-platform/seedelf-web-wallet/docs/plans/release-records.md#recording-a-release)
  and release table update in their own documentation PR. Record what actually
  ran, the build and tag evidence and any exceptions. Leave dates and Store
  review status out of the records.
