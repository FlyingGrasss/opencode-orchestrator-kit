---
name: kit-harness-state
description: Durable project state for long-running agent work in .harness/. Maintains features, progress, system knowledge, decisions, evals, and learnings; use when starting, resuming, checkpointing, or closing a multi-session task.
---

# Harness State

The repository is the system of record. `.harness/` holds state and pointers, not code, diffs, or secrets. Only the primary agent writes it.

## Files

`baseline.md` (gitignored), `features.json`, `progress.md`, `system.md`, `decisions.md`, `evals.md`, `learnings.md`, `reviewer-calibration.md` (gitignored).

Read `references/state-templates.md` for when to write each file and its exact template.

## Knowledge map

| Item | Where |
| --- | --- |
| Intent & requirements | `features.json` behavior and verification |
| Constraints & invariants | `system.md` invariants; feature verification |
| Contracts & boundaries | `system.md` contracts; `features.json.links.contracts` |
| Decisions & rationale | `decisions.md` ADRs |
| Plans & alternatives | ADR options; `progress.md` Plan/Alternatives |
| System knowledge | `system.md` components and flows |
| Generation context | `progress.md` session header |
| Durable evals | `evals.md`; `baseline.md` gate |
| Production learnings | `learnings.md` |
| Data & state | `system.md` data section |
| Provenance | `features.json.links` and evidence |
| Agent conversations | `progress.md` session ID and prompt summary; transcript stays in OpenCode |

## Verification

The baseline records the project's real gate. Features run the narrowest relevant command plus that gate. Do not downgrade a project with tests to typecheck-only. Do not run a full suite when a targeted check proves the change, but never skip an executable check the project owns. Record a check that cannot run instead of guessing.

## Baseline

1. Inspect the manifest, lockfile, and test/typecheck config. Use pnpm only.
2. Record install, verify, and start commands as a list. Do not join commands with `&&`.
3. Record `git rev-parse --short HEAD`, branch, and `git status --porcelain`; write `no git` if absent.
4. Run each verify command. Install first only if dependencies are absent.
5. Write `baseline.md` from the reference template; gitignore `baseline.md` and `reviewer-calibration.md`; keep the other state files trackable; commit.
6. Seed `system.md`, `decisions.md`, `evals.md`, and `learnings.md` from existing docs or the templates. Link docs instead of duplicating them.

## Features

- One feature is one user-visible behavior, verifiable in one session; split anything over about four files.
- `files` are owned path globs; a later commit touching them invalidates evidence.
- `verification` steps must be executable or directly checkable.
- Status is `not_started`, `in_progress` (one active), `blocked`, or `passing`.
- `passing` requires a real commit SHA reachable from the branch, the exact commands, and their results. `uncommitted` is valid only for `in_progress` or `blocked`.
- `links` points to the decisions, contracts, evals, and session that explain the feature.

## Progress

Start with `Current verified state`: root, branch, startup, verification, last green commit, highest unfinished feature, blocker, active feature. Each session header records Session, Agent, Prompt/inputs, Plan, Alternatives, Commit, Completed, Verification run, Evidence, Decisions, Knowledge updates, Risks, and Next. Newest on top; verification lists commands that actually ran.

## Knowledge files

- `system.md`: product boundary, components and flows, contracts, invariants, data and state, links.
- `decisions.md`: ADRs with context, decision, reason, chosen and rejected options, consequences, links.
- `evals.md`: gate and golden scenarios.
- `learnings.md`: symptom, root cause, fix, prevention, links.

## Update discipline

- Set the feature `in_progress` before the first edit.
- Write the ADR, system, eval, or learning update in the same turn the change happens.
- Record the reviewer verdict in `progress.md`; write evidence and `passing` only after the code commit.
- Before a long delegation, write the next step so an interrupted session can resume.
- At close: refresh `Current verified state`, prepend the session header, ensure every passing feature has a real SHA and links, then commit state.

## Migrating legacy state

If `.harness` predates this schema, seed the missing files from docs and progress; for every `passing` feature with `uncommitted` evidence, commit it or set it back to `in_progress` and re-verify. Do not rewrite history.

## Resuming

Read `baseline.md`, `system.md`, `decisions.md`, `evals.md`, `features.json`, `progress.md`, then `git log --oneline -10`. Read `learnings.md` before touching a related area.

Re-run one `passing` feature's verification. If its evidence commit is unreachable or a later commit touched its `files`, mark it and overlapping features for re-verification before new work.
