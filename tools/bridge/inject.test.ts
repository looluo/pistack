import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { applyBeforeAgentStart, buildInjectionBlocks, PSTACK_SECTION } from "./inject.ts";

function tempAgentDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-inject-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SESSION_DIR = "D:\\u\\.pi\\agent\\sessions\\--D--proj--";
const PACKAGE_ROOT = "D:\\x\\pistack";

test("buildInjectionBlocks: a missing pstack-models.md injects no <pstack-models> block and throws nothing", (t) => {
  const blocks = buildInjectionBlocks({ agentDir: tempAgentDir(t), sessionDir: SESSION_DIR, packageRoot: PACKAGE_ROOT });
  assert.equal(blocks.length, 2);
  assert.ok(!blocks.some((b) => b.includes("pstack-models")));
});

test("buildInjectionBlocks: the session dir and the package root are self-closing tags with forward-slash paths", (t) => {
  const blocks = buildInjectionBlocks({ agentDir: tempAgentDir(t), sessionDir: SESSION_DIR, packageRoot: PACKAGE_ROOT });
  assert.deepEqual(blocks, ['<pstack-session-dir path="D:/u/.pi/agent/sessions/--D--proj--"/>', '<pstack-root path="D:/x/pistack"/>']);
});

test("buildInjectionBlocks: a double quote in a path is escaped inside the attribute", (t) => {
  const blocks = buildInjectionBlocks({ agentDir: tempAgentDir(t), sessionDir: SESSION_DIR, packageRoot: 'D:/a"b' });
  assert.equal(blocks[1], '<pstack-root path="D:/a&quot;b"/>');
});

test("buildInjectionBlocks: with pstack-models.md present its trimmed content is the first block, wrapped in <pstack-models>", (t) => {
  const agentDir = tempAgentDir(t);
  writeFileSync(join(agentDir, "pstack-models.md"), "# budget: medium\n# defaults: 3\nfeature, refactoring: anthropic/claude-opus-4-6:high\n\n");
  const blocks = buildInjectionBlocks({ agentDir, sessionDir: SESSION_DIR, packageRoot: PACKAGE_ROOT });
  assert.equal(blocks.length, 3);
  assert.equal(
    blocks[0],
    "<pstack-models>\n# budget: medium\n# defaults: 3\nfeature, refactoring: anthropic/claude-opus-4-6:high\n</pstack-models>",
  );
});

/** The shape the host hands to before_agent_start (normalizeBuildSystemPromptOptions): every collection complete. */
function hostOptions(): NormalizedBuildSystemPromptOptions {
  return {
    selectedTools: ["read", "bash"],
    hiddenTools: [],
    toolSnippets: { read: "Read files", bash: "Run shell commands" },
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "user's APPEND_SYSTEM.md text",
    sections: { existing: "from another extension" },
    contextFiles: [],
    skills: [],
    cwd: "D:/proj",
  };
}

test("applyBeforeAgentStart: the blocks land in event.systemPromptOptions.sections under one pstack section; nothing else moves", () => {
  const event = { systemPromptOptions: hostOptions() };
  applyBeforeAgentStart(event, ['<pstack-root path="D:/x/pistack"/>', "<pstack-note>one line</pstack-note>"]);
  const o = event.systemPromptOptions;
  assert.equal(o.sections[PSTACK_SECTION], '<pstack-root path="D:/x/pistack"/>\n<pstack-note>one line</pstack-note>');
  assert.equal(o.sections.existing, "from another extension", "other extensions' sections stay");
  assert.equal(o.appendSystemPrompt, "user's APPEND_SYSTEM.md text", "the user's addendum is not concatenated into");
  assert.deepEqual(o.selectedTools, ["read", "bash"]);
});

test("applyBeforeAgentStart: no blocks means no pstack section; a second call replaces the section instead of growing it", () => {
  const event = { systemPromptOptions: hostOptions() };
  applyBeforeAgentStart(event, []);
  assert.equal(PSTACK_SECTION in event.systemPromptOptions.sections, false);
  applyBeforeAgentStart(event, ["<a/>"]);
  applyBeforeAgentStart(event, ["<a/>"]);
  assert.equal(event.systemPromptOptions.sections[PSTACK_SECTION], "<a/>");
});
