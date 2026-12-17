---
name: kit-git-deployment
description: "Git commit and push rules for project repositories: inspect changes, run the pre-push gate, commit and push safely, and verify a clean state after pushing."
---

# Git Workflow

These rules apply to the target project repository, never to the assistant's own configuration directory.

## Before committing

- Never override the commit author. Do not pass `-c user.email` or `-c user.name`. Use the repository's configured identity, or if none is set, the GitHub noreply address of the user or organization that owns the repo (`<id>+<username>@users.noreply.github.com`).
- Inspect `git status` and the diff. Stage only the intended files; do not sweep unrelated changes into the commit with `git add -A`.
- Do not commit secrets, `.env` files, credentials, `node_modules`, build output, or generated artifacts the project does not track.
- If a hook or check fails, fix the cause. Do not bypass it with `--no-verify` unless the user explicitly asks.
- Do not force-push a shared branch.

## Pre-push gate

- Run the project's verification gate on the committed tree before every push: baseline/verify scripts, typecheck, and targeted or regression tests for the change. Do not push if it fails; report the failure.
- If `.harness/features.json` exists, confirm no `passing` feature has missing or non-SHA evidence. Fix the state before pushing.
- Before a finished feature, project, or release is handed over, load `kit-acceptance-check` and run it before the final push. If the handover includes visual evidence or a release report, load `kit-delivery-report`.

## Commit and push

- Do not push until the pre-push gate passes.
- Push only when the user explicitly requests or confirms a push that names or clearly covers the destination repository and branch. Otherwise leave the changes local and report that they are ready to push.
- If the target branch is linked to a deployment (for example, a branch that triggers a release or preview), treat the push as deployment-affecting: confirm the destination, branch, and expected deployment effect before pushing unless the user's explicit request already covers them.
- Use a concise, human commit message written like a list of things added. Sacrifice grammar; avoid full sentences.
- Push to the confirmed current branch. Do not rewrite shared history.
- After pushing, verify the remote branch points at the new commit.
- If a push is confirmed and no remote or GitHub repository exists, create the repository with the GitHub CLI and add the remote before pushing.

## Clean state after the push

- Confirm `git status --porcelain` is empty: no uncommitted edits, no untracked leftovers, no stray build output.
- Confirm local HEAD matches the remote tracking branch (`git rev-parse HEAD` vs `git rev-parse "@{u}"`, when an upstream exists) and the working branch is the intended one.
- The pre-push gate ran on this commit; if the tree changed after it, re-run the project's verification commands before pushing.
- If `.harness/features.json` exists, confirm no feature is left `in_progress` without a resuming note and every `passing` entry has recorded evidence.
- Do not edit `.harness/features.json` to satisfy this gate; report the violation.
- If `.harness/progress.md` exists, confirm the session record for this session was prepended.
- If any check fails, do not rewrite history or force-push to hide it; report exactly which check failed and leave the tree as-is.
- A session that stopped mid-feature may leave a dirty tree by design; report that outcome instead of forcing a pass.
