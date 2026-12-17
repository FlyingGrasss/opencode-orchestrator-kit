# Harness State Templates

Read the relevant section before creating or editing that file.

## Files and write triggers

| File | Write when | Commit | Purpose |
| --- | --- | --- | --- |
| `baseline.md` | Once before work; again when the gate changes | No, gitignored | What was already broken |
| `features.json` | After every unit | Yes | Backlog, status, verification, evidence, links |
| `progress.md` | Session start, per unit, close | Yes | Current state, session log, generation context |
| `system.md` | First session; when a component, contract, invariant, or data boundary changes | Yes | System knowledge and boundaries |
| `decisions.md` | When a decision is made, reversed, or superseded | Yes | ADRs with options and consequences |
| `evals.md` | First session; when the gate or a golden scenario changes | Yes | Durable evals |
| `learnings.md` | After an incident or production lesson | Yes | Symptom, cause, fix, prevention |
| `reviewer-calibration.md` | Optional; when reviewer calibration notes change | No, gitignored | Reviewer accuracy |

## baseline.md

```md
# Baseline
Captured: <date>
Commit: <sha> (<branch>)
Working tree: clean | <n> modified, <m> untracked

## Commands
- Install: <command>
- Verify: <command>; <command>
- Start: <command>

## Results
| Check | Status | Notes |
| --- | --- | --- |
| <command> | pass/fail | <first error or failing test> |

## Pre-existing failures
- <check> — <exact failure>
```

## features.json

```json
{
  "project": "project-name",
  "updated": "2026-10-27",
  "verification": {
    "install": "pnpm install",
    "verify": ["pnpm exec tsc --noEmit", "pnpm test"],
    "start": "pnpm dev"
  },
  "features": [{
    "id": "auth-password-reset",
    "priority": 10,
    "area": "auth",
    "title": "Password reset by email",
    "user_visible_behavior": "A user can request a reset link and set a new password.",
    "files": ["app/api/auth/reset/**", "lib/email/reset.ts"],
    "status": "not_started",
    "verification": ["pnpm test -- auth/reset", "POST /api/auth/reset returns 204 for a known email"],
    "links": {
      "decisions": ["ADR-003"],
      "contracts": ["system.md#contracts"],
      "evals": ["evals.md#password-reset"],
      "session": "ses_..."
    },
    "evidence": null,
    "notes": ""
  }]
}
```

Statuses:

- `not_started` — untouched.
- `in_progress` — the one active feature; `notes` says where it stopped.
- `blocked` — cannot proceed; `notes` holds the error and what was tried.
- `passing` — verification passed and evidence is recorded.

`files` are the path globs the feature owns; a later commit touching them invalidates the evidence. `links` points to the decisions, contracts, evals, and session that explain the feature.

Evidence:

```json
{
  "date": "2026-10-27",
  "commit": "a1b2c3d",
  "commands": ["pnpm exec tsc --noEmit", "pnpm test -- auth/reset"],
  "result": "typecheck clean; 12 passed"
}
```

`passing` requires a real commit SHA reachable from the branch. `uncommitted` is valid only for `in_progress` or `blocked`. Reopening a feature clears its evidence.

One feature is one user-visible behavior, verifiable in one session. Split anything over about four files. Verification steps must be executable or directly checkable. IDs are stable kebab-case.

## progress.md

```md
# Progress

## Current verified state
- Repository root:
- Branch:
- Standard startup:
- Standard verification:
- Last known green commit:
- Highest priority unfinished feature:
- Current blocker: none
- Active feature:

## Session record

### 2026-10-27 — <goal>
- Session: ses_... (transcript link; do not paste it)
- Agent: <agent>
- Prompt/inputs: <one line; link files>
- Plan: <chosen approach>
- Alternatives: <rejected and why>
- Commit:
- Completed:
- Verification run:
- Evidence recorded:
- Decisions: ADR-...
- Knowledge updates: system.md, evals.md, learnings.md
- Known risks:
- Next best action:
```

Newest entry on top. `Verification run` lists commands that actually ran. If nothing was verified, say so. The session header is the generation context.

## system.md

```md
# System
## Product boundary and non-goals
## Components and flows
## Contracts and boundaries
## Invariants
## Data and state
## Links
```

One page. Link existing docs instead of copying them. Update when any section changes.

## decisions.md

```md
# Decisions

## ADR-001: <title>
- Date:
- Status: accepted | superseded by ADR-00X
- Context:
- Options considered:
  - Chosen:
  - Rejected: <option> — <why rejected>
- Decision:
- Reason:
- Consequences:
- Links: features, files, contracts, commits
```

Record every non-trivial choice, including rejected alternatives and reversals. Never delete a superseded ADR.

## evals.md

```md
# Evals

## Gate
- <project gate commands>

## Golden scenarios
| Scenario | Fixture | Expected | Command |
```

Link the project's testing doc when one exists. Add a golden scenario when a bug, decision, or contract needs durable proof. The gate must match `baseline.md` and `features.json.verification`.

## learnings.md

```md
# Production learnings

## 2026-10-27 — <incident>
- Symptom:
- Root cause:
- Fix:
- Prevention:
- Links:
```

Append-only. Record incidents and review findings that should change future behavior.

## Legacy migration

If `.harness` predates this schema:

- Seed `system.md`, `decisions.md`, `evals.md`, and `learnings.md` from existing docs and progress.
- For every `passing` feature with `uncommitted` evidence, either commit it and replace the evidence or set it back to `in_progress` and re-verify.
- Do not rewrite history; add only what is missing.
