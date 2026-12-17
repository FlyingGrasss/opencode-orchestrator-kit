---
name: kit-testing-policy
description: Decide when and how to write useful tests: regression tests for bug fixes, invariant tests for domain logic, auth and idempotency checks, and reviewing AI-written tests. Use when fixing bugs, adding tests, or planning verification.
---

# Testing Policy

Tests are a bug net, not a coverage ritual. Write the smallest test that would have caught a real failure. Do not add tests for their own sake.

## When to write one

- **Every bug fix:** one regression test that fails on the original bug and passes after the fix. If no correct seam exists, document the exact reproduction command and say where a seam belongs instead of faking a shallow unit test.
- **Domain invariants:** solver, pricing, scheduling, state machines. Examples: no double-booked resource; every item is scheduled once; same seed and input produce the same output; computed score matches its breakdown; idempotent transitions; import/export round-trip.
- **Security and data boundaries:** authentication 401/403, tenant and ownership scoping, duplicate/conflict responses, idempotency, webhook verification, database constraints, cache invalidation.
- **Parsing and migrations:** malformed input, missing fields, Unicode characters, partial failure, rollback.
- Prefer pure-function/domain tests. Add one API test when the boundary is the risk.

## When not to

- Trivial copy, style, className, or layout changes; exploratory prototypes; one-off scripts.
- DOM or markup snapshot tests. Do not treat them as behavior tests. For user-visible features, verify the real flow in a browser before delivery; add targeted visual regression captures only for stable, high-value screens with deterministic data and masked dynamic areas.
- Private functions and implementation details. Test the contract at a seam.
- Chasing coverage percentages. A small suite around buggy paths beats a large suite of shallow tests.
- Adding a new test framework to a project that has none unless the user agrees. If a small check is needed, use the existing runner or a runnable script and record the exact command.

## Test-first development

Test-first development is optional: red, green, refactor, one behavior at a time. Use it when the behavior is clear and testable and you want the test to drive the design. Do not make it the default for every feature or exploratory UI. If the project defines its own test-first workflow, follow it; otherwise use the regression-test rule above.

## AI-written tests

Before accepting a generated test:

- Confirm it fails on the current bug or unimplemented behavior. If it passes before the fix, it is not a regression test.
- Assert user-visible behavior or a public contract, not internal calls.
- Make it deterministic: fixed seed, date, and time; no network, sleeps, or shared mutable state.
- One behavior per test; make the failure message say what broke.
- Delete or rewrite tautological tests, tests that only assert mocks, and tests that encode the current bug.

## Bug-fix loop

1. Reproduce with the smallest check; for hard bugs, isolate the cause before editing code.
2. Write the failing test at the correct seam.
3. Fix the cause, not the symptom.
4. Watch the test pass and run the project gate.
5. Keep the test; add the case to `.harness/evals.md` if it is a durable golden scenario (see `kit-harness-state`).

## Browser verification before delivery

For user-visible changes, use the project's existing browser runner or browser tooling to verify:

- The page loads without console errors or failed network requests.
- The primary path works, and one empty, error, or loading state is checked.
- Layout holds at wide and phone widths.
- Visually inspect the changed surface at wide and phone widths; do not rely only on DOM or console assertions.
- Capture a screen image of the changed state as evidence. Skip only when the screen cannot be captured or the user explicitly declines; say so.

This is behavior and visual verification, not a DOM snapshot test.

## Visual regression snapshots

Use targeted visual comparisons only for stable, high-value screens with deterministic fixtures. Prefer your browser test runner's visual assertion (for example, Playwright or Vitest browser visual matchers). Commit baselines, fix the viewport, mask dynamic content, disable animations, and compare specific components rather than the whole page. Do not add a visual regression suite to a project without an existing browser test setup unless the user agrees. Visual tests complement behavior tests; they do not replace them.

## Project gate

Use the real gate from `.harness/baseline.md` or the package scripts. Run the narrowest relevant test plus `pnpm typecheck` when TypeScript changed. Do not downgrade a project with tests to typecheck-only. Do not run a full suite when a targeted test proves the change, but never skip an existing suite the project owns.
