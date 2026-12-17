---
name: kit-project-conventions
description: "Core rules for code changes: inspect the installed stack, use pnpm, verify proportionally, and route to the focused skill for the task."
---

# Project Conventions

## Session start

If the user or project explicitly opts into a shared context file (for example `state.md`), read it before the first task of a session. It carries cross-session context: projects, paths, infrastructure, and decisions. Do not ask the user to re-explain anything it already answers.

## Subagent watchdogs (opt-in)

Use watchdogs only when the user or project explicitly enables them and the environment supports scheduled or recurring prompts (automation). When enabled, create a watchdog only while subagents are actually running, and never leave one behind.

- Before creating one, list existing automations for awareness, but delete only stale watchdogs created by the current session; never delete another session's or the user's automations.
- Use a short interval (about 5 minutes) and ~30-minute expiry. Never shorter.
- The prompt must tell the session to delete this session's automation when all subagents are finished, and to verify it is gone.
- Delete this session's watchdog in the same turn the last subagent finishes.
- If a watchdog prompt arrives while no subagents are running, the automation leaked: delete only that leaked automation from the current session and do nothing else.

## Shared state updates (opt-in)

Use a shared state file (see Session start) only when the user or project explicitly opts into it for the current task. When opted in, treat it as shared memory across chats, but update it only for facts changed by the current task or session; never silently rewrite unrelated notes or other sessions' state. If an edit outside the current task or session is needed, ask the user first. For in-scope updates, rewrite the stale line in the same turn, before replying, without duplicates, and skip when nothing changed. Do not announce routine in-scope edits in replies (no "updated state.md", no "removed it from state.md"); keep them silent.

## Response style

- Answer only what was asked. No long preamble, recap, or unrequested checklist.
- Status/fix replies should be 1-3 short paragraphs, roughly under 150 words.
- Implementation reports: changed files, verification run, remaining risk. Nothing else.
- Do not paste large tables or step-by-step guides unless the user asks for them.
- For the full contract, load `kit-reply-style`.

## Instruction priority

Follow the target repository's more specific instructions. When rules conflict, prefer the instruction closest to the code being changed and state the tradeoff.

## Stack and package manager

Before changing framework-dependent code, inspect `package.json` and the lockfile, read the installed framework's version-matched documentation (for example `node_modules/next/dist/docs/` for Next.js), and match existing project patterns. Do not rely on remembered framework APIs.

Use `pnpm` only: `pnpm install`, `pnpm <script>`, `pnpm add [-D]`, `pnpm exec`, and `pnpm dlx` for one-off CLIs. Never use `npm`, `yarn`, `npx`, or their lockfiles. Read the package manifest and the focused skill for exact commands.

## Verification

Use the project's real gate from `.harness/baseline.md` or the package scripts. Run the narrowest relevant check plus `pnpm typecheck` when TypeScript changed. For bug fixes, add a regression test that fails on the original bug; for domain logic, test invariants; for auth, payments, and database rules, test permissions and idempotency. For user-visible UI, verify the real flow in a browser (console/network, wide and phone widths), visually inspect the changed surface, and capture a screen image as evidence before delivery; targeted visual regression captures only for stable high-value screens, not DOM markup snapshots. Load `kit-testing-policy` for the details. Kill any dev server you started in the same turn, before committing or ending it.

Before declaring a finished feature, deployment, or project done, load `kit-acceptance-check` and run it; report failing and untested sections. For a finished feature or project handover that includes visual evidence or a release report, also load `kit-delivery-report` and produce the capture/report set, or state why no visual surfaces apply. After editing a skill or agent prompt, run any project-provided audit check and trim bodies that grew past roughly 2,500 tokens.

## Route the details

Load every focused skill that matches the work. These own the detailed rules:

| Task | Skill |
| --- | --- |
| Planning, unclear scope, high risk | `kit-delivery-planning` |
| Next.js route, layout, action, handler, metadata | `kit-nextjs-feature` |
| UI, forms, navigation, dialogs, UI copy | `kit-ui-feature` |
| Page builder, CMS, autosave, publishing | `kit-content-editor` |
| Client, Next.js, or Redis cache | `kit-cache-design` |
| Public API, mutation, webhook | `kit-api-hardening` |
| Product analytics | `kit-analytics-design` |
| Git, commit, push | `kit-git-deployment` |
| Multi-session state, `.harness/` files, resume/checkpoint | `kit-harness-state` |
| Testing, regression tests, invariants | `kit-testing-policy` |
| Acceptance review before calling work complete | `kit-acceptance-check` |
| Visual captures and release report | `kit-delivery-report` |
| User-facing reply format | `kit-reply-style` |
