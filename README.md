# pistack

Cursor's [pstack](https://github.com/cursor/plugins/tree/main/pstack) plugin as a Pi package for pi-agent-electron: the 60 upstream skills vendored byte for byte, one adapter that maps Cursor names to the host, and one bridge extension. Install it with `pi install`, then run pstack skills the way you run any skill: `/skill:poteto-mode`, `/skill:arena`, `/skill:recall`.

`vendor/pstack/` is pstack 0.15.51 at `ecaecf2a` (MIT, Lauren Tan; the full Ref is in `docs/vendor-patches.md`), unchanged except for one patched file, two hunks in a shell script. Everything else in this repository is the delta that makes it run here.

## Install

From GitHub, once this repository is pushed:

```bash
pi install git:github.com/looluo/pistack
```

Or from a local checkout (loaded in place, nothing is copied):

```bash
pi install /path/to/pistack
```

In the app, where there is no terminal, the same install is one entry in the `packages` array of `~/.pi/agent/settings.json` (create the array when it is absent), then `/reload`:

```json
{ "packages": ["git:github.com/looluo/pistack"] }
```

A configured git package is not fetched at start or on `/reload`. Updates arrive through `pi update` or the Plugins page's Update button, and a source with a ref such as `@main` is treated as pinned there, with no update notice. Install without a ref, as above, unless you mean to pin a tag or a commit.

Then, once per agent dir:

1. Start a session. The bridge copies its three Profiles (`poteto-agent`, `comment-sicko`, `pstack-worker`) into `~/.pi/agent/agents/` and adds a `<pstack>` section to the system prompt.
2. Turn on Pi's built-in subagents, which are off by default; without them the `Agent` tool is not registered and no pstack skill can delegate. Run `/skill:setup-pstack`: it asks, then runs the `node …/scripts/enable-builtins.mjs` command the prompt's warning line names, which merge-writes `"builtInEnabled": true` into `~/.pi/agent/agents/settings.json`. Or run that command yourself.
3. Start a new session. The `Agent` tool is there, and the warning is gone.

## Prerequisites on Windows

- Node 22.19 or newer (23.6+ on the 23 line), and Git Bash (Pi's default shell on Windows).
- `jq`, `rg` (ripgrep), `gh` for the `worktree-audit` script and the PR playbooks; [bun](https://bun.sh) for `watch-pr`.
- `statechart` needs Java 11+ with TLA+ Tools (`tla2tools.jar` 1.7.4) and Lean 4.34.1. Its launcher looks for `mise`; without it, set `TLA2TOOLS` (path to the jar), `JAVA` (path to `java`) and `LEAN_SYSROOT` in the user environment. On native Windows run it as `node --disable-warning=ExperimentalWarning <skill>/scripts/statechart.ts`.
- Watch for the network: `pi install git:` clones from GitHub, and `watch-pr` installs `commander` with bun on first run.

## Layout

```
package.json              the Pi manifest: skills → vendor/pstack/skills, extension → extensions/pstack-bridge.ts
vendor/pstack/            the upstream pstack: skills/, agents/, docs/guide/, docs/harness/claude-code.md, README, LICENSE
docs/harness/pi-electron.md   the Adapter: every Cursor name a skill uses, mapped to this host
extensions/pstack-bridge.ts   the Bridge: prompt injection, tool_call wait_timeout cap, Profile self-write, ask_question, todo_write, pstack_models
agents/                   the three Profiles the bridge copies into ~/.pi/agent/agents/
scripts/enable-builtins.mjs   turns Pi's built-in subagents on (merge-write)
tests/                    node --test unit tests; npm run smoke loads the package under the real SDK
docs/plan-v3.md, docs/vendor-patches.md, docs/verify/smoke.md, docs/adr/
```

How a pstack run works here: Pi loads the 60 skills and advertises one of them, `setup-pstack`, in the catalog, because the other 59 carry `disable-model-invocation: true` upstream; the model reaches those by `/skill:<name>` or by path under `<pstack-root>/skills/`. The bridge's prompt line tells the model to read the adapter before following a skill; the adapter maps `Task` to `Agent`, `AskQuestion` to `ask_question`, the todolist to `todo_write`, model slugs to `provider/model:level` through `pstack_models`, and sends Cursor-only features, including the `/loop`, `/deslop`, `control-ui` and `create-skill` built-ins the skills name, to a skip line or a substitute. Skills that read transcripts use the `<pstack-session-dir>` the bridge injects. An extension that replaces the whole system prompt does not drop the section: when its package is listed before pistack (pi-memory appends its snapshot this way), the bridge appends `<pstack>` to that prompt and returns it. The three Profiles open session extensions (`load_extensions: true` with `tools: ..., ext:*`) while blocking `pi-memory` and coordinator-only bridge tools via `disallowed_tools`, so delegates keep extensions such as `pi-fff` and `pi-lsp` and receive `<pstack>` with `worker.md` inlined; `pstack-worker` stands in for Cursor's `generalPurpose`.

## Known boundaries

- **Same-name skills win over pstack's.** Pi keeps the first skill it discovers; a `tdd` or `teach` in `~/.agents/skills/` shadows the pstack one. Remove or rename the global copy to use pstack's.
- **Profiles auto-upgrade by `pistack_profile_rev`.** Shipped Profiles carry `pistack_profile_rev` in frontmatter. On package updates, the bridge atomically refreshes older managed revisions and legacy v1 Profiles (`extensions: pstack-bridge`) in `~/.pi/agent/agents/`, while preserving any Profile with a user-pinned `model:` or custom non-pistack frontmatter. `pi remove <source>` still leaves the three files behind.
- **The adapter is a prompt hint, not a per-skill line.** Upstream inserts a line into 23 skills; here the bridge points at the adapter from the system prompt of every session, so it is always in context and fires a little less reliably when a skill is read.
- **Thinking levels are clamped by the host, upward first.** The host runs a model at the nearest level it has above the asked one, so a level the model lacks can spend above the budget. `setup-pstack` therefore writes the `tiers` that `pstack_models` reports, the highest level at or below the budget. On models with sparse levels the tiers collapse: a model with only `low` and `high` runs the same under `large` and `medium`.
- **Two dead links.** The vendored README and `docs/guide/07-overnight.md` link into `automations/benny/`, which is not vendored (Cursor-only). The adapter maps Automations to a skip line.
- **Nested subagents and codemode-driven subagents** are refused by the host; the adapter tells the main thread to do the fan-out.

## Develop

```bash
npm install          # dev dependencies only: the SDK for types and the smoke, typebox, typescript
npm test             # node --test tests/**/*.test.ts: the bridge at its public seams
npm run typecheck    # tsc --noEmit
npm run smoke        # loads the package under the SDK's DefaultResourceLoader inside .tmp-agent/
```

The smoke and the tests never touch the real `~/.pi/agent`: the smoke writes inside `.tmp-agent/`, the tests use a temp folder, both with `PI_CODING_AGENT_DIR` set.

## Bump

Three steps, written out with the exact lines in `docs/vendor-patches.md`: re-copy `pstack/` from the new upstream commit with `git archive` (and drop `automations/`, `assets/`, `plugin.json`, `.cursor-plugin/`, `.gitignore`); re-apply the one patch to `worktree-audit.sh`; then check every blob hash against upstream and, on Windows, restore the five executable bits with `git update-index --chmod=+x`.

The smoke checklist for the app is `docs/verify/smoke.md`.
