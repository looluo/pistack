import test from "node:test";
import assert from "node:assert/strict";
import { POTETO_AGENT_TEXT } from "../generator/testing/fixture.ts";
import { ProfileError } from "./frontmatter.ts";
import { convertPotetoAgent } from "./poteto-agent.ts";
import { driftReport } from "./testing/diff.ts";

/** The build-tree manifest version a Profile is marked with (the bridge, #6, reads it back). */
const VERSION = "1.2.3-pi.1";

/**
 * Expected frontmatter, written here from plan §6 and the Upstream file — never from the
 * converter's output. Key order is part of the snapshot.
 */
const EXPECTED_FRONTMATTER = [
  "---",
  "name: poteto-agent",
  "description: Delegate subagent for code-writing and helper tasks spawned during a `/poteto-mode` run. Use for delegates, not as the runner for `/poteto-mode` itself. Spawn a fresh `poteto-agent` for each new task, and resume one only in the strict cases that poteto-mode's Subagents section names. Reads the `poteto-mode` skill's `SKILL.md` in full before any work, including its inline Principles index. Substituting `generalPurpose` skips that read and drifts.",
  "run_in_background: true",
  "tools: read, bash, edit, write, grep, find, ls",
  "load_skills: true",
  "mcp: on",
  "prompt_mode: append",
  `generated_by: pstack-bridge ${VERSION}`,
  "---",
  "",
].join("\n");

/**
 * Expected body: the Upstream paragraph with the Cursor fallback chain replaced by the Pi chain
 * (parent's path → own skill catalog → `~/.pi/agent/git/**`), the "catalog hides this skill"
 * claim gone, and the `principle-*` sentence kept.
 */
const EXPECTED_BODY = [
  "",
  "# Poteto subagent",
  "",
  "You are operating as poteto-mode's full agent style. The chat that receives `/poteto-mode` owns the playbook, the todo list, and every Task spawn. You are one of its delegates. Read the `poteto-mode` skill's `SKILL.md` in full before doing any work, including its inline Principles index. Use the absolute path your parent gave you. With no path, before any other work, take the `poteto-mode` entry in your own skill catalog and read the `SKILL.md` at the location it lists. If the catalog has no such entry, search `~/.pi/agent/git/**/skills/poteto-mode/SKILL.md`. If no such file exists, stop and tell your parent. Navigate to a leaf `principle-*` skill whenever you apply that principle.",
  "",
].join("\n");

test("convertPotetoAgent renders the Pi Profile frontmatter: name and description kept, model dropped, is_background → run_in_background, Pi keys and the generated_by marker added", () => {
  const { frontmatter } = convertPotetoAgent(POTETO_AGENT_TEXT, VERSION);
  assert.equal(frontmatter, EXPECTED_FRONTMATTER, driftReport("agents/poteto-agent.md frontmatter", EXPECTED_FRONTMATTER, frontmatter));
});

test("every frontmatter key is snake_case and the Cursor-only keys are gone", () => {
  const { frontmatter } = convertPotetoAgent(POTETO_AGENT_TEXT, VERSION);
  const keys = frontmatter.split("\n").slice(1, -2).map((line) => line.slice(0, line.indexOf(":")));
  for (const key of keys) assert.match(key, /^[a-z][a-z0-9_]*$/, `${key} is snake_case`);
  assert.ok(!keys.includes("model"), "no model: (a Cursor slug; the host would reject it)");
  assert.ok(!keys.includes("is_background"), "no is_background (the host does not read it)");
  assert.ok(!/[A-Z]/.test(frontmatter.split("\n").slice(1, -2).map((l) => l.slice(0, l.indexOf(":"))).join(" ")), "no camelCase key");
});

test("the body replaces the Cursor fallback chain with the Pi one and keeps everything else", () => {
  const { body } = convertPotetoAgent(POTETO_AGENT_TEXT, VERSION);
  assert.equal(body, EXPECTED_BODY, driftReport("agents/poteto-agent.md body", EXPECTED_BODY, body));
});

test("the body no longer points at ~/.cursor/plugins/ or claims the catalog hides the skill", () => {
  const { body } = convertPotetoAgent(POTETO_AGENT_TEXT, VERSION);
  assert.ok(!body.includes("~/.cursor/plugins/"), "no Cursor plugins dir");
  assert.ok(!body.includes(".cursor-plugin"), "no .cursor-plugin manifest");
  assert.ok(!body.includes("catalog hides"), "the catalog does show the skill under load_skills: true");
  assert.ok(body.includes("Navigate to a leaf `principle-*` skill whenever you apply that principle."), "principle-* sentence retained");
});

test("upstream drift: an extra frontmatter key fails the snapshot and the message shows the new line", () => {
  const mutated = POTETO_AGENT_TEXT.replace("is_background: true\n", "is_background: true\nthinking: high\n");
  assert.notEqual(mutated, POTETO_AGENT_TEXT, "fixture really mutated");
  const { frontmatter } = convertPotetoAgent(mutated, VERSION);
  assert.throws(
    () => assert.equal(frontmatter, EXPECTED_FRONTMATTER, driftReport("agents/poteto-agent.md frontmatter", EXPECTED_FRONTMATTER, frontmatter)),
    (err: unknown) => err instanceof assert.AssertionError && err.message.includes("agents/poteto-agent.md frontmatter differs") && err.message.includes("+ thinking: high"),
  );
});

test("upstream drift: a camelCase key is refused by name, since the host would silently ignore it", () => {
  const mutated = POTETO_AGENT_TEXT.replace("is_background: true\n", "is_background: true\nmaxTurns: 3\n");
  assert.throws(() => convertPotetoAgent(mutated, VERSION), (err: unknown) => err instanceof ProfileError && /maxTurns/.test(err.message));
});

test("upstream drift: when the Cursor fallback chain has moved, the conversion fails and names the file", () => {
  const mutated = POTETO_AGENT_TEXT.replace("search `~/.cursor/plugins/`", "search `~/.cursor/plugins-v2/`");
  assert.throws(() => convertPotetoAgent(mutated, VERSION), (err: unknown) => err instanceof ProfileError && /poteto-agent\.md/.test(err.message) && /~\/\.cursor\/plugins\//.test(err.message));
});

test("a value YAML would split (`: `) or truncate (` #`) is refused: the host drops the whole frontmatter on a YAML error", () => {
  for (const bad of ["Delegate: subagent", "Delegate #subagent"]) {
    const mutated = POTETO_AGENT_TEXT.replace("description: Delegate subagent", `description: ${bad}`);
    assert.throws(() => convertPotetoAgent(mutated, VERSION), (err: unknown) => err instanceof ProfileError && /description/.test(err.message), bad);
  }
});
