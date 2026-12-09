# pistack

Cursor's [pstack](https://github.com/cursor/plugins/tree/main/pstack) plugin as a Pi package for pi-agent-electron: the 60 upstream skills vendored byte for byte, one adapter that maps Cursor names to the host, and one bridge extension. Install it with `pi install`, then run pstack skills the way you run any skill: `/skill:poteto-mode`, `/skill:arena`, `/skill:recall`.

`vendor/pstack/` is pstack 0.15.51 at `ecaecf2a` (MIT, Lauren Tan; the full Ref is in `docs/vendor-patches.md`), unchanged except for one patched file, two hunks in a shell script. Everything else in this repository is the delta that makes it run here.

## Install

From GitHub, once this repository is pushed:

```bash
pi install git:github.com/looloo/pistack@main
```

Or from a local checkout (loaded in place, nothing is copied):

```bash
pi install /path/to/pistack
```

In the app, where there is no terminal, the same install is one entry in the `packages` array of `~/.pi/agent/settings.json` (create the array when it is absent), then `/reload`:

```json
{ "packages": ["git:github.com/looluo/pistack@main"] }
```

A git package at `@main` follows the branch on every start and `/reload`; a commit ref stays pinned.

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
extensions/pstack-bridge.ts   the Bridge: prompt injection, Profile self-write, ask_question, todo_write
agents/                   the three Profiles the bridge copies into ~/.pi/agent/agents/
scripts/enable-builtins.mjs   turns Pi's built-in subagents on (merge-write)
tests/                    node --test unit tests; npm run smoke loads the package under the real SDK
docs/plan-v3.md, docs/vendor-patches.md, docs/verify/smoke.md, docs/adr/
```

How a pstack run works here: the skill catalog advertises the 60 skills; the bridge's prompt line tells the model to read the adapter before following one; the adapter maps `Task` to `Agent`, `AskQuestion` to `ask_question`, the todolist to `todo_write`, model slugs to `provider/model:level`, and skips Cursor-only features. Skills that read transcripts use the `<pstack-session-dir>` the bridge injects. The three Profiles give delegates their tools, MCP servers and skill catalog; `pstack-worker` stands in for Cursor's `generalPurpose`.

## Known boundaries

- **Same-name skills win over pstack's.** Pi keeps the first skill it discovers; a `tdd` or `teach` in `~/.agents/skills/` shadows the pstack one. Remove or rename the global copy to use pstack's.
- **Profiles are written once.** A file already in `~/.pi/agent/agents/` is yours: a package update never overwrites it. Delete it and start a session to get the new default. `pi remove <source>` leaves the three files behind.
- **The adapter is a prompt hint, not a per-skill line.** Upstream inserts a line into 23 skills; here the bridge points at the adapter from the system prompt of every session, so it is always in context and fires a little less reliably when a skill is read.
- **Thinking levels are clamped by the host.** `pi --list-models` says whether a model reasons, not at which levels, and the host runs a model at the nearest level it has when the asked one is missing. `setup-pstack` writes the level pstack's ladder names; on a model with sparse levels a role can run above its budget.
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
