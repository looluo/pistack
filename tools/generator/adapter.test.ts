import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../upstream/paths.ts";
import { ENABLE_BUILTINS_PATH } from "./bridge.ts";
import { ADAPTER_SOURCE } from "./manifest.ts";
import { TERMS } from "./terms.ts";

// Source of the Adapter (GLOSSARY "Adapter"); the generator copies it into the build tree as
// docs/harness/pi-electron.md (ticket #4). These tests read it as the text artifact it is.
const adapter: string = readFileSync(join(REPO_ROOT, ...ADAPTER_SOURCE.split("/")), "utf8");

/** The six H2 sections of the Upstream `claude-code.md`, in its order (upstream-pstack.md §3). */
export const ADAPTER_SECTIONS: readonly string[] = [
  "Tools",
  "Subagent fields",
  "Models",
  "setup-pstack",
  "Paths",
  "Cursor-only features",
];

function headings(level: number): string[] {
  return adapter.split("\n").flatMap((line) => {
    const m = /^#{2} (.+)$/.exec(line);
    return m ? [m[1]] : [];
  });
}

test("the adapter spells every TERMS key literally, as the Upstream coverage check requires", () => {
  // generate-pstack-harness-trees.mjs:99-102 fails the build for a key a skill uses that the
  // adapter lacks. Only keys a skill matches must be present; all 22 are, so a new skill that
  // hits a so-far unused term (resume, file_attachments) is covered before it ships.
  const missing = TERMS.map((t) => t.key).filter((key) => !adapter.includes(key));
  assert.deepEqual(missing, []);
});

test("the adapter has exactly the six H2 sections of claude-code.md, in order, under a single H1", () => {
  assert.deepEqual(headings(2), [...ADAPTER_SECTIONS]);
  assert.equal((adapter.match(/^# /gm) ?? []).length, 1);
  assert.equal((adapter.match(/^#{3,} /gm) ?? []).length, 0, "no deeper headings: claude-code.md has none");
});

test("the adapter defines <pstack> as the value of the bridge-injected <pstack-root> element, in its intro", () => {
  const intro = adapter.split("\n## ")[0];
  assert.match(intro, /`<pstack>`[^.\n]*`<pstack-root>`/);
  assert.match(intro, /<pstack-root>/);
  assert.match(intro, /If a Cursor field has no row, drop it and say so\./);
});

test("the adapter is model-facing English in the shape the generator copies: LF, trailing newline, tables", () => {
  assert.ok(!/\r/.test(adapter), "LF only");
  assert.ok(adapter.endsWith("\n"), "trailing newline");
  assert.ok(!/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(adapter), "English only");
  assert.ok(/^## Tools\n\n\| Cursor \| pi-agent-electron \|\n\| --- \| --- \|\n/m.test(adapter), "tables like claude-code.md");
  assert.ok(!/[ \t]+$/m.test(adapter), "no trailing whitespace");
});

/**
 * Plan §8, row by row. Each snippet is a decision that must reach the model; a failure names it.
 */
const DECISIONS: readonly [string, string | RegExp][] = [
  ["Tools: `Task` → `Agent`", /^\| `Task` \| `Agent`/m],
  ["Tools: `AskQuestion` → `ask_question`, text in a subagent", /^\| `AskQuestion` \| `ask_question`[^\n]*[Ss]ubagent/m],
  ["Tools: todolist → `todo_write`, else keep in the reply", /^\| Open a todolist[^\n]*\| [^\n]*`todo_write`[^\n]*keep the list in your reply/m],
  ["Tools: run another skill → `read` SKILL.md, user types `/skill:<name>`", /^\| Run another pstack skill[^\n]*\| `read`[^\n]*\/skill:<name>/m],
  ["Tools: `Grep`, `Glob` → `grep`, `find`", /^\| `Grep`, `Glob` \| `grep`, `find`/m],
  ["Subagent fields: generalPurpose → pstack-worker", /^\| `subagent_type: generalPurpose` \| `subagent_type: "pstack-worker"`/m],
  ["Subagent fields: unstated type → pstack-worker (ADR 0003)", /^\| (An? )?(unstated|omitted)[^\n]*`subagent_type`[^\n]*\| `subagent_type: "pstack-worker"`/m],
  ["Subagent fields: poteto-agent, comment-sicko keep their names", /^\| `poteto-agent`, `comment-sicko` \| `subagent_type: "poteto-agent"`, `subagent_type: "comment-sicko"`/m],
  ["Subagent fields: the `model:` line → pass `model` per call from pstack-models", /^\| The `model:` line in `poteto-agent`'s file[^\n]*\| [^\n]*Pass `model` on every `Agent` call[^\n]*pstack-models\.md`/m],
  ["Subagent fields: readonly: true → explore", /^\| `readonly: true` \| `subagent_type: "explore"`/m],
  ["Subagent fields: readonly: false → pstack-worker, keeps MCP", /^\| `readonly: false` \| `subagent_type: "pstack-worker"`[^\n]*MCP/m],
  ["Subagent fields: environment: cloud → isolation: worktree", /^\| `environment: "cloud"` \| `isolation: "worktree"`/m],
  ["Subagent fields: the worktree starts from local HEAD without the parent's uncommitted changes", /local HEAD[^\n]*uncommitted|uncommitted[^\n]*local HEAD/],
  ["Subagent fields: environment: local → omit", /^\| `environment: "local"` \| Omit/m],
  ["Subagent fields: cloud_base_branch → the brief names the base", /^\| `cloud_base_branch: <b>` \| [^\n]*check out `<b>`/m],
  ["Subagent fields: run_in_background: true passes through", /^\| `run_in_background: true` \| Pass `run_in_background: true` through/m],
  ["Subagent fields: resume is native; omit model, input_files, isolation", /^\| `resume` \| [^\n]*`resume: <session id>`[^\n]*`model`, `input_files`, `isolation`/m],
  ["Subagent fields: file_attachments → input_files with its limits, or paths in the brief", /^\| `file_attachments` \| `input_files`[^\n]*8[^\n]*512 KB[^\n]*UTF-8[^\n]*brief/m],
  ["Subagent fields: a subagent cannot spawn subagents → the main thread fans out flat", /^\| [^\n]*spawn[^\n]*own subagent[^\n]*\| [^\n]*main thread[^\n]*flat/m],
  ["Subagent fields: codemode scripts cannot start, collect or steer subagents", /^\| [^\n]*[Cc]odemode[^\n]*\| [^\n]*subagent/m],
  ["Models: slug → provider/modelId:<thinking>", /^\| `claude-<family>-<version>-<effort>\[-fast\]`[^\n]*\| `model: "<provider>\/<modelId>:<thinking>"`/m],
  ["Models: drop -fast", /^\| `claude-<family>-<version>-<effort>\[-fast\]`[^\n]*\| [^\n]*Drop `-fast`/m],
  ["Models: a non-Claude slug", /^\| A `gemini-\*` or other non-Claude slug \|/m],
  ["Models: auto or inherit-parent → omit model, pstack-worker", /^\| `auto` or `inherit-parent` \| Omit `model`[^\n]*`pstack-worker`/m],
  ["Models: clamp to the model's highest supported level", /^\| `claude-<family>-<version>-<effort>\[-fast\]`[^\n]*clamp[^\n]*highest level/m],
  ["Models: pstack-models.mdc → ~/.pi/agent/pstack-models.md, bridge-injected", /^\| The `pstack-models\.mdc` rule, `~\/\.cursor\/rules\/pstack-models\.mdc` \| `~\/\.pi\/agent\/pstack-models\.md`[^\n]*bridge/m],
  ["Models: a role value", /^\| A role value `<provider>\/<modelId>:<thinking>`[^\n]*\| Pass it as `model` unchanged/m],
  ["setup-pstack: Step 0 pstack_models → builtInEnabled", /Step 0[^\n]*`pstack_models`[^\n]*`builtInEnabled`/],
  ["setup-pstack: ask_question to confirm, then merge-write ~/.pi/agent/agents/settings.json", /`ask_question`[^\n]*`~\/\.pi\/agent\/agents\/settings\.json`[^\n]*[Mm]erge/],
  ["setup-pstack: on yes, run the package's script — quoted, since a path may hold spaces", /On yes, run `node "<pstack-root>\/scripts\/enable-builtins\.mjs"`/],
  ["setup-pstack: the switch takes effect in the next session, not this one", /read when a session starts[^\n]*next session, not this one/],
  ["setup-pstack: the script is a merge that keeps the host's other keys", /merge-writes `~\/\.pi\/agent\/agents\/settings\.json`[^\n]*`"builtInEnabled": true`[^\n]*`version`, `disabledBuiltIns`, `maxConcurrent`/],
  ["setup-pstack: verify with pstack_models that the switch is on", /Call `pstack_models` once more and check that `builtInEnabled` is now `true`/],
  ["setup-pstack: the manual fallback when the script cannot run", /If the script cannot run[^\n]*merge, never a replacement/],
  ["setup-pstack: detect with pstack_models, never pi --list-models", /Detect\. Use `pstack_models`, never `pi --list-models`/],
  ["setup-pstack: budget large/medium/small → xhigh/high/medium, clamped", /`large` → `xhigh`, `medium` → `high`, `small` → `medium`[^\n]*clamp/],
  ["setup-pstack: the tier is the model's pre-clamped tiers.<budget>, never above the budget", /`tiers`[^\n]*`tiers\.large`, `tiers\.medium`, `tiers\.small`[^\n]*at or below the budget[^\n]*never above/],
  ["setup-pstack: a null tier means the role needs a choice", /`null` tier[^\n]*needs a choice/],
  ["setup-pstack: keep inherit-parent and auto", /Write\. Overwrite[^\n]*`inherit-parent` and `auto` stay as they are/m],
  ["setup-pstack: overwrite pstack-models.md keeping `# defaults: N` and `# budget`", /Overwrite[^\n]*`~\/\.pi\/agent\/pstack-models\.md`[^\n]*`# defaults: N`[^\n]*`# budget`/],
  ["setup-pstack: never write AGENTS.md or APPEND_SYSTEM.md", /[Nn]ever[^\n]*`AGENTS\.md`[^\n]*`APPEND_SYSTEM\.md`/],
  ["Paths: skills under ~/.pi/agent/git/…/skills/", /`~\/\.pi\/agent\/git\/[^\n]*skills\//],
  ["Paths: sessions ~/.pi/agent/sessions/--<cwd>--/<ts>_<id>.jsonl", /`~\/\.pi\/agent\/sessions\/--<cwd>--\/<ts>_<id>\.jsonl`/],
  ["Paths: the slug rule", /leading path separator[^\n]*`\/`, `\\` and `:`[^\n]*`-`/],
  ["Paths: entry types, not one message per line", /^\| [^\n]*one chat message[^\n]*\| Not here\.[^\n]*"type":"session"[^\n]*`message`[^\n]*`model_change`[^\n]*`custom`/m],
  ["Paths: subagents linked via header parentSession and pi-web:subagent entries", /`parentSession`[^\n]*`pi-web:subagent`/],
  ["Paths: .cursor/skills/ → .pi/skills/, ~/.pi/agent/skills/", /^\| `\.cursor\/skills\/`, `~\/\.cursor\/skills\/` \| `\.pi\/skills\/`, `~\/\.pi\/agent\/skills\/`/m],
  ["Paths: ~/.cursor/plugins/ → ~/.pi/agent/git/<host>/<owner>/<repo>/", /^\| `~\/\.cursor\/plugins\/`, `\.cursor-plugin\/plugin\.json` \| `~\/\.pi\/agent\/git\/<host>\/<owner>\/<repo>\/`/m],
  ["Paths: .cursor/rules/ → AGENTS.md, Pi never reads .mdc", /^\| `\.cursor\/rules\/\*\.mdc`, always-applied rules \| `AGENTS\.md`[^\n]*\.mdc/m],
  ["Paths: GitHub main URLs → <pstack>/<path>", /^\| `https:\/\/github\.com\/cursor\/plugins\/blob\/main\/pstack\/<path>` \| `<pstack>\/<path>`/m],
  ["Cursor-only: the skip line", /`Skipped in pi-agent-electron: <step>\. <reason>\.`/],
  ["Cursor-only: Automations skipped", /^\| Cursor Automations:[^\n]*\| Skip with the line\./m],
  ["Cursor-only: Bugbot", /^\| Bugbot \| [^\n]*`gh api`[^\n]*Skip a step/m],
  ["Cursor-only: cloud agents → worktree", /^\| Cursor cloud agents \| `environment: "cloud"` maps to a worktree/m],
  ["Cursor-only: built-in PR tool → gh, no skip line", /^\| A built-in PR tool \| [^\n]*`gh pr create`[^\n]*write no line/m],
  ["maxConcurrent default 10", /`maxConcurrent`[^\n]*defaults to 10[^\n]*32/],
];

test("every mapping the plan (§8) and ADR 0003 decided is in the adapter", () => {
  const missing = DECISIONS.filter(([, needle]) =>
    typeof needle === "string" ? !adapter.includes(needle) : !needle.test(adapter),
  ).map(([label]) => label);
  assert.deepEqual(missing, []);
});

test("the adapter names the pi-agent-electron side of its core mappings", () => {
  for (const name of ["pstack-worker", "explore", "/skill:", "pstack_models", "parentSession", "enable-builtins.mjs", "thinkingLevels", "tiers"]) {
    assert.ok(adapter.includes(name), `mentions ${name}`);
  }
});

test("setup-pstack's Step 0 names the script by the path the generator really emits it to", () => {
  // The Adapter is copied into the tree next to `scripts/`; a renamed script would break Step 0.
  assert.ok(existsSync(join(REPO_ROOT, "tools", "bridge", ...ENABLE_BUILTINS_PATH.split("/"))), "the source the generator copies");
  assert.ok(adapter.includes(`\`node "<pstack-root>/${ENABLE_BUILTINS_PATH}"\``), `the adapter says node "<pstack-root>/${ENABLE_BUILTINS_PATH}"`);
});
