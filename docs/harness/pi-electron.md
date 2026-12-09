# pstack in pi-agent-electron

pstack skills use Cursor names. In pi-agent-electron, read this file once per session, then map each Cursor name in a skill with the tables below. The pstack bridge points here from the system prompt of every session, subagent sessions included, because the three pstack Profiles load the bridge. `<pstack>` means the value of the `<pstack-root>` element the bridge injects: the package's `vendor/pstack` folder, which holds `skills/` and `docs/`. If a Cursor field has no row, drop it and say so. Never pass a field or value the tool schema rejects.

## Tools

| Cursor | pi-agent-electron |
| --- | --- |
| `Task` | `Agent`. It takes `subagent_type`, `prompt`, `description`, `model`, `run_in_background`, `isolation`, `input_files`, `resume`, and `wait_timeout`, and several calls in one message run in parallel. The tool exists only when built-in subagents are enabled. See setup-pstack. |
| `AskQuestion` | `ask_question`, a tool the pstack bridge registers. One question is a single-choice dialog. `allow_multiple: true` becomes one text input with numbered options, which the user answers as `1,3,4`. Inside a subagent the tool returns text instead of showing a dialog, and that text tells the agent to decide, act, and report, as poteto-mode's `worker.md` already demands. |
| Open a todolist, or copy steps into the todolist tool | Call `todo_write`, a bridge tool, when the session offers it. It shows the list above the editor and records it in the session. Otherwise keep the list in your reply and update it at each phase. |
| Run another pstack skill (`/name` or "the **name** skill") | `read` `<pstack>/skills/<name>/SKILL.md` and follow it, when that file exists. No tool refuses a pstack skill here. When you tell the user to type it, write `/skill:<name>`: Pi has no `pstack:` prefix, whatever poteto-help says about Claude Code. A name with no file under `<pstack>/skills/` is a Cursor built-in or another plugin's skill, not a pstack skill. See the Cursor-only features table for `/loop`, `/deslop`, `control-ui`, `control-cli` and `create-skill`. |
| `Grep`, `Glob` | `grep`, `find`. Both are built in. |

## Subagent fields

| Cursor | pi-agent-electron |
| --- | --- |
| `subagent_type: generalPurpose` | `subagent_type: "pstack-worker"`. It is pistack's own profile, with the full tools, MCP on, and the skill catalog. The built-in `general-purpose` has neither MCP nor skills, so it is not the substitute. |
| An unstated `subagent_type` (arena's candidates, recall's slices) | `subagent_type: "pstack-worker"` as well. Never omit the type: with the built-ins off, a call without one fails. |
| `poteto-agent`, `comment-sicko` | `subagent_type: "poteto-agent"`, `subagent_type: "comment-sicko"`. Same names. The bridge keeps the three pstack profiles in `~/.pi/agent/agents/`. |
| The `model:` line in `poteto-agent`'s file | It holds a Cursor slug. The pi-agent-electron `poteto-agent` profile carries no model. Pass `model` on every `Agent` call that spawns it, taken from the role's line in `~/.pi/agent/pstack-models.md` and mapped with the Models table, so that slug never reaches the API. |
| `readonly: true` | `subagent_type: "explore"`. It is a built-in profile with `read`, `grep`, `find`, and `ls` and nothing else, so it cannot edit. It has no MCP and no skills. When the `Agent` tool's listed types have no `explore`, because built-ins are off, spawn `pstack-worker`, write "do not edit files" in the brief, and check `git status` afterward. |
| `readonly: false` | `subagent_type: "pstack-worker"`. It keeps the session's MCP servers, which is what "agent mode" means in pstack. |
| `environment: "cloud"` | `isolation: "worktree"`. The worker gets its own worktree on a new branch cut from the repository's local HEAD, without the parent's uncommitted changes. Name the branch or commit the worker checks out, and when it needs uncommitted work, give it a patch (`git diff` output) to apply. A worker that finishes clean loses its worktree but keeps its branch; a dirty one is kept, and its report names the path and branch. |
| `environment: "local"` | Omit `isolation`. The worker runs in the session's own folder. |
| `cloud_base_branch: <b>` | `isolation: "worktree"`, and the brief's first step tells the worker to run `git fetch`, then `git reset --hard <b>` on the branch it already has. Never `git checkout -B work <b>`: every worker gets its own worktree, and git refuses a branch another worktree has checked out, so all but one worker fail at step one. |
| `run_in_background: true` | Pass `run_in_background: true` through. The `Agent` call returns at once, and the worker's report arrives in this conversation when it finishes. |
| `resume` | Native. Pass `resume: <session id>` with the ID the first call returned. The worker keeps its profile, model, thinking level, and context. Omit `model`, `input_files`, `isolation`: the host rejects them on a resume. |
| `file_attachments` | `input_files`: at most 8 files, together at most 512 KB, each one UTF-8 text under the session cwd (less when the worker's context window is small). Anything else, list the paths in the brief and let the worker read them. |
| A step where a subagent spawns its own subagents (poteto-mode's `worker.md`, the autopilot playbook) | The host never gives a subagent the `Agent` tool. The main thread does the fan-out: the delegate returns the sub-tasks it would have spawned, each with the brief it wrote, and the main thread spawns every one of them flat, as its own subagents. |
| A codemode script that starts, collects, or steers subagents | It cannot. `Agent`, `get_subagent_result`, and `steer_subagent` are declared to the model but never callable from a script. Call them from the main thread. |

More than `maxConcurrent` workers at once queue and start as others finish. That limit lives in `~/.pi/agent/agents/settings.json` and defaults to 10; 32 is the most.

## Models

| Cursor | pi-agent-electron |
| --- | --- |
| `claude-<family>-<version>-<effort>[-fast]`, such as `claude-opus-5-5-xhigh-fast` | `model: "<provider>/<modelId>:<thinking>"`, such as `anthropic/claude-opus-5-5:xhigh`. The id is the `<provider>/<model>` that `pi --list-models` gives for that family, and the level is the slug's effort. Drop `-fast`. |
| A `gemini-*` or other non-Claude slug | Same row: the id `pi --list-models` gives for that family at the slug's effort. When no model of that family is available, omit `model` so the agent runs on the session model, and say so. |
| `auto` or `inherit-parent` | Omit `model`, and spawn `pstack-worker`. |
| A model the session cannot name | The call fails with `Subagent model not found`. There is no fallback, so never guess an id: use the role's line, then the skill's default, then the closest model of the same family, then omit `model`. Say which you did. |
| A thinking level the model lacks | The host runs the model at that level when it has it, otherwise at the nearest level it has above, or below when there is none above. So a role can run a step above its budget on a model with sparse levels. `pi --list-models` does not say which levels a model has; keep to the ladder and tell the user when a non-Claude model got a level it may not have. |
| The `pstack-models.mdc` rule, `~/.cursor/rules/pstack-models.mdc` | `~/.pi/agent/pstack-models.md`. The pstack bridge injects it into the system prompt at the start of every agent run, so its role lines are already in context. If they are not, read the file. If the file or the role's line is missing, use the skill's default slug through the rows above. |
| A role value `<provider>/<modelId>:<thinking>`, such as `anthropic/claude-opus-5-5:high` | Pass it as `model` unchanged. `inherit-parent` and `auto` stay as they are. |

## setup-pstack

pi-agent-electron has no rules folder and loads no `.mdc` file, so `setup-pstack` writes its model file and the pstack bridge injects it. Follow its steps with these changes:

- Step 0, before step 1. The system prompt has a `pstack:` line while the `Agent` tool is unavailable, because Pi's built-in subagents are off; it names the command that turns them on. When that line is present, ask with `ask_question` whether to turn them on. On yes, run that command in the shell: `node "<pistack>/scripts/enable-builtins.mjs"`, where `<pistack>` is the folder that holds `vendor/pstack`. It merge-writes `~/.pi/agent/agents/settings.json`, setting `"builtInEnabled": true` and keeping every other key (`version`, `disabledBuiltIns`, `maxConcurrent`), then says what it did; run it again and it changes nothing. If the script cannot run, do the same by hand: read `~/.pi/agent/agents/settings.json` when it exists, set `"builtInEnabled": true`, keep every other key, and write the object back: a merge, never a replacement. The file is read when a session starts, so the tool appears in the next session, not this one; tell the user so. On no, go on; the model file is still worth writing. Without that line the built-ins are already on.
- Detect. Run `pi --list-models` in the shell. It prints one row per model whose provider has credentials in this agent dir: `provider`, `model`, `context`, `max-out`, `thinking` (`yes` or `no`), `images`. That is the same set an `Agent` call can use. A real slug is `<provider>/<model>:<thinking>`, such as `anthropic/claude-opus-5-5:xhigh`, where the level is yours to choose from the ladder. A `thinking: no` row takes no `:<thinking>` suffix: it runs with no reasoning, so it suits no role whose default is a reasoning slug. When the command fails or prints nothing, the skill's own fallback applies: ask the user.
- Defaults. Map each default slug with the rows above: `claude-opus-5-5-xhigh-fast` is the Opus family's id at `xhigh`, `claude-opus-5-5-high-fast` is the same id at `high`, `claude-fable-5-2-high` is the Fable family's id at `high`, and `gemini-4-neon-xhigh` is the Gemini family's id at `xhigh`, or `inherit-parent` when no such family is listed. Step 2's old `grok-*` entries become the Opus family's id at `high`, and a `gpt-*` entry takes the GPT family's id at the same effort. A family with no listed model needs a choice; mark it as the skill says.
- Budget. `large` → `xhigh`, `medium` → `high`, `small` → `medium` for a role whose default is `xhigh`; the ladder `xhigh` > `high` > `medium` > `low` works as written. Write the level the ladder gives. The host clamps a level the model lacks, as the Models table says, and `pi --list-models` cannot tell you which levels a model has, so say so to the user when the budget is `medium` or `small` and a role's model is not from its default's family.
- Write. Overwrite `~/.pi/agent/pstack-models.md` (the whole file, so re-runs stay idempotent) with no frontmatter, then the comment lines, the `# defaults: N` line (3 today), the `# budget` line, and one line per role from step 5. A role's value is `<provider>/<model>:<level>`. `inherit-parent` and `auto` stay as they are. Never put the role lines in `AGENTS.md` or `APPEND_SYSTEM.md`: the bridge reads only `pstack-models.md`.
- Confirm. Tell the user the file was written and that the bridge reads it at the start of every agent run, so it applies from the next run. Re-running this skill updates it.

## Paths

| Cursor | pi-agent-electron |
| --- | --- |
| `.cursor/skills/`, `~/.cursor/skills/` | `.pi/skills/`, `~/.pi/agent/skills/`. Pi also reads `.agents/skills/` and `~/.agents/skills/`. |
| `~/.cursor/plugins/`, `.cursor-plugin/plugin.json` | `~/.pi/agent/git/<host>/<owner>/<repo>/`. `pi install git:github.com/looluo/pistack` puts the package in `~/.pi/agent/git/github.com/looluo/pistack/`, with pstack under its `vendor/pstack/`. There is no `plugin.json`; the package's `package.json` holds the version. poteto-agent's fallback is `<pstack-root>/skills/poteto-mode/SKILL.md`, then a search of `~/.pi/agent/git/` for `**/skills/poteto-mode/SKILL.md`, which finds nothing for a local-path install. |
| `.cursor/rules/*.mdc`, always-applied rules | `AGENTS.md`, at the project or `~/.pi/agent/AGENTS.md`, is loaded into every session. Pi never reads `.mdc` files. The model rule is the exception. See Models. |
| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | `<pstack>/<path>` when that file exists. The package ships everything upstream except its Cursor automations and assets: the skills, `docs/guide/`, `docs/harness/claude-code.md`, `README.md`, and `LICENSE`. Read the local copy and never fetch it. Give the user the URL when they need a link. |
| The Claude Code adapter, `docs/harness/claude-code.md` | This file, which the system prompt's `<pstack-adapter>` element names. |
| Transcripts in `~/.cursor/projects/<slug>/agent-transcripts/`, or the `agent-transcripts/` directory the system prompt names | `<pstack-session-dir>`, the element the bridge injects for the current workspace. Without it, `~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl`. `<cwd>` is the slug: the workspace path with the leading path separator removed and each `/`, `\` and `:` changed to `-`, wrapped in `--` on both sides, so `/Users/you/proj` is `--Users-you-proj--` and `D:\Users\you\proj` is `--D--Users-you-proj--`. `<ts>` is the start time with `:` and `.` changed to `-`, so names sort by age, and `<id>` is the session ID. The newest file is the current session. |
| Every line of a transcript is one chat message | Not here. The first line is the header, `{"type":"session",...}`, with `id` and `cwd`. Every other line is an entry with a `type`: `message` is a chat message, with `message.role` of `user`, `assistant`, `toolResult`, or `system`; the rest are `model_change`, `thinking_level_change`, `usage`, `compaction`, `context_edit`, `branch_summary`, `custom`, `custom_message`, `label`, and `session_info`. Entries link by `id` and `parentId`, so one file can hold abandoned branches. When the order matters, walk from the last entry back to the root. |
| A subagent's transcript | Its own session file, in the same folder or in the worktree's folder when it ran isolated. The header's `parentSession` names the parent's session file, and the first entries carry `customType` `pi-web:subagent` with `parentSessionId`, `profile`, `description`, and `task`; `pi-web:subagent-status` and `pi-web:subagent-result` follow. Read only this workspace's folder. |

## Cursor-only features

pi-agent-electron has no Cursor Automations, Bugbot, Cursor cloud agents, or built-in PR tool. When a step needs one, put one line in your reply, `Skipped in pi-agent-electron: <step>. <reason>.`, then go on to the next step. Do not stop, ask, or retry. When a later step needs what the skipped step made, such as a URL or a key, leave a placeholder and name it in the line.

| Cursor | pi-agent-electron |
| --- | --- |
| Cursor Automations: routines, `update_state` routine calls, `api2.cursor.sh/automations` webhooks, routine wakes, and `SendToUser` secret requests | Skip with the line. The package does not ship `automations/`, so a link into it is dead here. |
| Cursor's `/loop` (the Autonomous run, Bug fix, Autopilot-full, Shipping and Visual parity playbooks use it to wake and re-run) | No loop command here. The main thread runs the iterations itself: each one ends in the check the playbook names, and you stop when the check passes or the budget is spent. For an unattended run, keep going until the finish condition, as the Autonomous run playbook says. That is not a skip, so write no line. |
| `/deslop` from the `cursor-team-kit` plugin (poteto-mode's "Before commit", the Autopilot-full and Opening a PR playbooks) | Not installed here. Skip with the line. |
| `control-ui`, `control-cli` from `cursor-team-kit` (poteto-mode's "Shipping UI / IDE / CLI") | Not installed here. Drive the app with the project's own verification skill or harness. With none, offer `/skill:create-verification-skill` once, as setup-pstack does, and otherwise skip with the line. |
| Cursor's built-in `create-skill` (automate-me, the Authoring a skill playbook) | Not a pstack skill and not installed. Write the `SKILL.md` yourself: a frontmatter with `name` in lowercase hyphens and a `description`, then the instructions. The user runs it as `/skill:<name>`. |
| A Custom Mode, "Use as Mode", Option+Enter (poteto-help's advice on keeping `/poteto-mode` on) | No modes here. Start each new task with `/skill:poteto-mode` and the goal. Mid-chat, "new task" matches a fresh playbook. |
| Cursor's Plan Mode (poteto-help: "pstack has no planning skill") | No plan mode here. Ask `/skill:poteto-mode` for a plan; the Multi-phase plan playbook writes one. |
| Installing with `/add-plugin pstack`, or from the Customize sidebar (poteto-help, guide page 1) | Here the package is installed with `pi install`, as its README says. When a skill says it is already installed, believe it. |
| Links into cursor.com docs (Custom Modes, Cursor Projects) | Cursor's documentation. It describes behavior this host does not have. Give a link only as background, and say so. |
| Cursor's built-in babysit skill | Not here. The **Babysit** playbook is the only babysit, as poteto-mode already says. |
| A Cursor Project or a Project worker (poteto-mode's kickoffs, guide page 7) | No Projects here. Every delegate is one `Agent` call, and the main thread is the coordinator. |
| Bugbot | Bugbot comments on a GitHub PR are ordinary review threads, so triage them with the forge command that the step gives, such as `gh api`. Skip a step that starts, waits for, or configures Bugbot when the PR has no Bugbot check or comment. |
| Cursor cloud agents | `environment: "cloud"` maps to a worktree, as in Subagent fields. Skip a step that needs the cloud agent itself, such as its dashboard status or its own machine. |
| A built-in PR tool | Use the forge command that the step gives, such as `gh pr create`. That is not a skip, so write no line. |
