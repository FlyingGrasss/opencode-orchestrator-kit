# opencode-orchestrator-kit

A dependency-free Node kit for **OpenCode V2** that adds a five-role agent team and 14 optional workflow skills to a project or global OpenCode setup.

- Repository: <https://github.com/FlyingGrasss/opencode-orchestrator-kit>
- License: MIT (see [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md))

## Purpose

`opencode-orchestrator-kit` packages a reusable, provider-agnostic multi-agent workflow for OpenCode V2:

- a primary coordinator for normal tasks and a second coordinator for long-running, multi-session work;
- read-only planning and review roles;
- bounded worker roles for implementation;
- 14 optional skills that agents load on demand for planning, delivery, testing, project conventions, and web engineering.

The kit has no npm dependencies and no build step. Its installer copies only its own agent and skill files into an OpenCode directory, records what it manages, previews changes with `--dry-run`, refuses to overwrite unmanaged files, and backs up kit-managed files before replacing them. The installer never touches provider settings, credentials, plugins, or the default model.

## What's in the kit

| Path | Contents |
| --- | --- |
| `payload/agents/*.md` | Five agent profiles: `orchestrator`, `big-orchestrator`, `planner`, `reviewer`, `worker` |
| `payload/skills/*/` | 14 optional skills (listed below) |
| `scripts/install.mjs` | Dependency-free installer |
| `scripts/verify-package.mjs` | Package verification script |
| `tests/` | Node test suite |
| `examples/agent-models.opencode.jsonc` | Blank model-assignment template |
| `examples/deepseek.opencode.jsonc` | The DeepSeek setup we used |
| `examples/claude-codex.opencode.jsonc` | Claude + Codex setup |

You can check the checkout directly with Node, without installing dependencies:

```sh
node scripts/verify-package.mjs
node --test tests/package.test.mjs tests/installer.test.mjs
```

`package.json` exposes the same commands as the `verify` and `test` scripts.

## Roles

If you already have an agent or skill with the same name, the installer reports a conflict and writes nothing.

| Agent ID | Role |
| --- | --- |
| `orchestrator` | Primary coordinator for a request or feature. Plans proportionally, delegates independent units, integrates the results, and owns the final answer. |
| `big-orchestrator` | Primary coordinator for larger, multi-session work. Resumes from durable project state under `.harness/`, tracks decisions and progress, and coordinates work across sessions. |
| `planner` | Read-only architect subagent. Investigates the codebase and installed documentation, maps dependencies and risks, and returns an executable implementation plan. |
| `reviewer` | Read-only reviewer subagent. Checks changes for correctness, regressions, security issues, and missing verification, and diagnoses failing checks from their output. |
| `worker` | Bounded implementation subagent. Edits only its assigned files, follows the requested scope, runs targeted checks, and reports files changed plus real results. |

## Optional skills

The kit bundles 14 optional skills under `payload/skills/`. Agents load a skill when its description matches the task, and you can also ask an agent to load a specific skill by ID. No model configuration or external service is required to use them.

| Skill ID | Used for |
| --- | --- |
| `acceptance-check` | Final checklist before calling work complete; reports failing and untested sections. |
| `delivery-planning` | Proportional planning for new features, unclear scope, schema or public-API changes, and risky work. |
| `delivery-report` | Screenshots and release or handover report rules for finished work. |
| `reply-style` | Brevity and structure rules for user-facing replies. |
| `testing-policy` | When and how to write regression tests, invariant tests, auth and idempotency checks, and reviews of AI-written tests. |
| `project-conventions` | Inspecting the installed stack and project rules before code changes, and routing to focused skills. |
| `harness-state` | Durable multi-session state under `.harness/`: features, progress, system knowledge, decisions, and learnings. |
| `git-deployment` | Inspecting changes, committing and pushing safely, and deployment workflow. |
| `analytics-design` | Privacy-aware analytics with typed events, consent, identity lifecycle, URL sanitation, and provider boundaries. |
| `api-hardening` | Validation, authorization, rate limiting, idempotency, safe errors, and abuse-aware logging for routes, mutations, actions, and webhooks. |
| `cache-design` | Caching, invalidation, persistence, and optimistic updates across framework, client, and Redis layers. |
| `content-editor` | Page builders and CMS editors: conflict-safe autosave, explicit publishing, revisions, undo, preview, and unsaved-navigation protection. |
| `nextjs-feature` | Next.js pages, layouts, route handlers, server actions, metadata, and data fetching using the installed version's documentation and conventions. |
| `ui-feature` | Accessible, minimalist React and Tailwind UI features: loading states, modals, in-place editing, toasts, and copy. |

## Prerequisites

- **OpenCode V2** installed and available on your `PATH` (`opencode --version`). This kit targets OpenCode V2 agent and configuration shapes; OpenCode V1 is not supported.
- **Node.js 20 or newer** available on your `PATH` (`node --version`). An active LTS release is recommended. The kit uses only Node built-ins, so there is nothing to install and no lockfile.
- **A target project directory** for the default project-scoped install, or a user-level OpenCode configuration location for `--global`.

## Safe install (project scope, default)

Clone the repository and run the installer from the checkout root:

```sh
git clone https://github.com/FlyingGrasss/opencode-orchestrator-kit
cd opencode-orchestrator-kit
```

For reproducible installs, check out a release tag or pinned commit before installing.

1. Preview the install with `--dry-run`. This changes nothing:

   ```sh
   node scripts/install.mjs --project <path> --dry-run
   ```

   `<path>` is the root of the target project. Default project scope installs into `<path>/.opencode`. The dry run lists the planned file operations, backups, and any conflicts.

2. Review the output, then apply the install without `--dry-run`:

   ```sh
   node scripts/install.mjs --project <path>
   ```

Installer behavior:

- Installs only the kit's agent and skill files under `<path>/.opencode`; exact destination paths appear in the `--dry-run` output.
- Records managed files in an install receipt so later updates and uninstalls know which files the kit owns.
- Refuses to overwrite an existing file at a destination unless it is recorded as kit-managed, and reports the conflict instead of clobbering it.
- Backs up kit-managed files before replacing them during an update.
- Never touches provider settings, credentials, plugins, or the default model. It does not install packages or assign models.

If an unmanaged file conflicts with a kit destination, move or remove it yourself (after checking its contents) and run the dry run again. Do not force an overwrite.

## Global scope (optional)

Use `--global` instead of `--project <path>` to install into your user-level OpenCode configuration so the agents and skills are available in all projects:

```sh
node scripts/install.mjs --global --dry-run
node scripts/install.mjs --global
```

The same dry-run, conflict, backup, and no-touch rules apply. Preview first.

## Uninstall

Preview the uninstall, then run it:

```sh
node scripts/install.mjs --project <path> --uninstall --dry-run
node scripts/install.mjs --project <path> --uninstall
```

For a global install:

```sh
node scripts/install.mjs --global --uninstall --dry-run
node scripts/install.mjs --global --uninstall
```

Uninstall removes only files recorded as kit-managed. Files you created, other OpenCode configuration, provider settings, credentials, plugins, and your default model are not changed. If you manually added model entries for these agents to your `opencode.jsonc`, remove those entries yourself after uninstalling.

## Optional model assignment

No model assignment is required to install or use the kit. The agents are provider-agnostic, and the installer does not edit your model configuration.

In OpenCode V2, a session stores its selected model separately from the agent. Selecting a primary agent (`orchestrator` or `big-orchestrator`) does not change the session's model; use `/models` to choose the model for the session. Agent-level `model` entries configure defaults for the agent: a subagent uses its configured model when one is set, and otherwise inherits the parent session's model.

To configure agent-level model defaults for individual agents:

1. Inspect the model IDs available in your own environment:

   ```sh
   opencode models
   ```

   You can also use `/models` inside OpenCode. Available model IDs depend on the providers and credentials configured in your environment, so do not guess them.

2. Open [`examples/agent-models.opencode.jsonc`](examples/agent-models.opencode.jsonc). It shows the OpenCode V2 `agents` map with only the five agent IDs and `<provider>/<model-id>` placeholders.

3. Replace each placeholder with an ID from your `opencode models` output. Model selectors use the form `provider/model`; append `#<variant>` only when the chosen model exposes that variant in your catalog.

4. Merge only the entries you want into the `agents` map of your existing OpenCode V2 configuration, preserving your other fields. Project configuration can live in `opencode.jsonc` or `.opencode/opencode.jsonc`; global configuration lives in your user-level OpenCode configuration file. Do not replace a whole existing config with the example file.

These entries are resolved as OpenCode agent defaults; they do not switch the active model of an existing session. Use `/models` to choose the session model.

OpenCode watches configuration files and reloads them automatically; use `/reload` if you want to force a reload.

### Ready-made examples

- [`examples/deepseek.opencode.jsonc`](examples/deepseek.opencode.jsonc): what we used before we had Claude or Codex. DeepSeek V4.1 Flash through OpenCode Go: `#high` for the orchestrators, `#max` for planner, reviewer and worker, `#low` for a desktop agent.
- [`examples/claude-codex.opencode.jsonc`](examples/claude-codex.opencode.jsonc): Claude Sonnet for the orchestrators and workers, Codex for planning and review. Needs a Claude plan (Claude Code installed and signed in) and a ChatGPT plan.

Merge the `agents` entries into your own config the same way as above.

## Security note

**Prompts and skills are not a security boundary.** The agent files, skill files, and installer are instructions and file-copy utilities, not a sandbox, policy engine, or access-control system. Agent behavior depends on OpenCode's permission rules, your configuration, the model you choose, and your review of actions and diffs.

- Read `README.md` and `scripts/install.mjs` before running the installer, and always preview with `--dry-run` first.
- Use OpenCode's permission settings and operating-system controls for real enforcement, and keep credentials and sensitive data out of prompts and repositories.
- Always review and test changes made by agents before relying on them.

**No guarantee.** The kit is provided "as is", without warranty of any kind, under the MIT License. There is no guarantee that the agents, skills, installer, or any generated output will be correct, secure, complete, or suitable for your project. You remain responsible for reviewing, testing, and approving changes. Model behavior, availability, and cost are determined by the provider and model you choose, not by this kit.

## Copy-paste teacher prompt

Copy the prompt below when asking a teacher or setup helper to install the kit safely. Replace `<project-path>` with the target project directory first.

```text
Please install opencode-orchestrator-kit for my project at <project-path>, following these rules:

1. Clone https://github.com/FlyingGrasss/opencode-orchestrator-kit (use the `main` branch; if I give you a release commit SHA, check out that exact pinned commit instead).
2. Read README.md and scripts/install.mjs before running anything.
3. Run the installer in dry-run mode first and show me the full output:
   node scripts/install.mjs --project <project-path> --dry-run
   Use --global instead of --project <project-path> only if I ask for a global install.
4. Show me the planned changes and any conflicts, then wait for my explicit approval before applying anything.
5. Do not change my defaults (default agent and default model), provider settings, credentials, or plugins.
6. After I approve, run the same command without --dry-run. If the installer refuses to overwrite an unmanaged file, stop and show me the conflict; do not force it or delete files.
7. Verify that `orchestrator` is selectable in OpenCode (for example, by opening the agent picker), then report what changed and any remaining manual step.
```

## License

MIT © 2026 FlyingGrasss. See [`LICENSE`](LICENSE) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
