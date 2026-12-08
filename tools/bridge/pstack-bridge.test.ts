import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PSTACK_SECTION } from "./inject.ts";
import pstackBridge from "./pstack-bridge.ts";
import { fakeCtx, fakePi, hostEvent, runTool, slashes, tempAgentDir, textOf, useEnv } from "./testing/fake-pi.ts";
import type { FakePi } from "./testing/fake-pi.ts";
/** `<repo>/tools`: the entry sits at `tools/bridge/pstack-bridge.ts` in the source repo, so its package root is `tools/`. */
const TOOLS_DIR = slashes(dirname(fileURLToPath(new URL("./", import.meta.url)))).replace(/\/$/, "");
/** An absolute cwd and the slug the host's rule gives it: leading separator dropped, `:` becomes `-` (Windows only here). */
const CWD = process.platform === "win32" ? "D:\\proj" : "/proj";
const SLUG = process.platform === "win32" ? "--D--proj--" : "--proj--";

function load(t: TestContext, agentDir: string): FakePi {
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  return pi;
}

/** The one setting that registers the host's `Agent` tool. */
function enableBuiltIns(agentDir: string): void {
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ builtInEnabled: true }));
}

test("the entry registers before_agent_start and puts the three blocks into systemPromptOptions, returning nothing", async (t) => {
  const agentDir = tempAgentDir(t);
  writeFileSync(join(agentDir, "pstack-models.md"), "# budget: medium\nfeature, refactoring: a/b:high\n");
  enableBuiltIns(agentDir); // otherwise a fourth line says Agent is off (see below)
  const pi = load(t, agentDir);

  const { ctx } = fakeCtx({ cwd: CWD, sessionDir: "" }); // ephemeral session: the host reports no directory
  const event = hostEvent(CWD);
  const result = await pi.handler("before_agent_start")(event, ctx);

  assert.equal(result, undefined, "no return value: a returned systemPrompt would replace the whole prompt");
  assert.equal(
    event.systemPromptOptions.sections[PSTACK_SECTION],
    [
      "<pstack-models>",
      "# budget: medium",
      "feature, refactoring: a/b:high",
      "</pstack-models>",
      `<pstack-session-dir path="${slashes(agentDir)}/sessions/${SLUG}"/>`, // the host's default dir for the cwd
      `<pstack-root path="${TOOLS_DIR}"/>`,
    ].join("\n"),
  );
  assert.equal(pi.registered.filter(([name]) => name === "before_agent_start").length, 1);
  assert.deepEqual(readdirSync(join(agentDir, "agents")), ["settings.json"], "this source repo ships no profiles, so none are written");
});

test("the entry registers the three tools next to the handler: ask_question, todo_write, pstack_models", (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  assert.deepEqual(
    pi.tools.map((tool) => tool.name),
    ["ask_question", "todo_write", "pstack_models"],
  );
  assert.equal(pi.registered.filter(([name]) => name === "before_agent_start").length, 1, "the handler from #6 stays");
});

test("pstack_models, reached through the entry, reads the entry's agent dir and the session's registry", async (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  const user = fakeCtx({ cwd: CWD, models: [{ provider: "anthropic", id: "claude-opus-5-5", reasoning: true }] });

  const report = JSON.parse(textOf(await runTool(pi, "pstack_models", {}, user.ctx)));
  assert.equal(report.agentDir, slashes(agentDir));
  assert.equal(report.sessionDir, `${slashes(agentDir)}/sessions/${SLUG}`, "the same default the handler injects");
  assert.equal(report.builtInEnabled, false);
  assert.deepEqual(report.models, [{ id: "anthropic/claude-opus-5-5", thinkingLevels: ["off", "minimal", "low", "medium", "high"], tiers: { large: "high", medium: "high", small: "medium" } }]);
});

test("the tools are wired to the entry's own pi: todo_write appends its entry through it, and ask_question answers through the session's ui", async (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  const ui = fakeCtx({ select: ["small — medium reasoning"] });

  const todo = await runTool(pi, "todo_write", { items: [{ content: "Frame", status: "completed" }] }, ui.ctx);
  assert.deepEqual(pi.entries, [["pstack:todo", [{ content: "Frame", status: "completed" }]]], "appended on the pi the entry was given");
  assert.equal(textOf(todo), "Todo list: 1 item — 1 completed, 0 in progress, 0 pending");

  const budget = ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"];
  const asked = await runTool(pi, "ask_question", { questions: [{ question: "Budget?", options: budget }] }, ui.ctx);
  assert.equal(textOf(asked), "Answers:\n1. Budget?: small — medium reasoning");
});

test("the host's session directory is reported as-is when it has one", async (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  const { ctx } = fakeCtx({ cwd: CWD, sessionDir: "D:\\elsewhere\\sessions" });
  const event = hostEvent(CWD);
  await pi.handler("before_agent_start")(event, ctx);
  assert.match(event.systemPromptOptions.sections[PSTACK_SECTION]!, /<pstack-session-dir path="D:\/elsewhere\/sessions"\/>/);
  // The block is absent (checked by its tag: a worktree path may itself contain "pstack-models").
  assert.ok(!event.systemPromptOptions.sections[PSTACK_SECTION]!.includes("<pstack-models"));
});

test("built-ins off (the host default): one extra line says Agent is unavailable, and the user is warned once per session", async (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  const { ctx, notifications } = fakeCtx({ cwd: CWD, sessionDir: "" });
  const event = hostEvent(CWD);
  await pi.handler("before_agent_start")(event, ctx);

  const lines = event.systemPromptOptions.sections[PSTACK_SECTION]!.split("\n");
  assert.equal(lines.length, 3, "no models block; session dir, root, and one disabled line");
  assert.match(lines[2]!, /Agent/);
  assert.match(lines[2]!, /builtInEnabled/);
  assert.deepEqual(notifications, [[`pistack: the Agent tool is off — Pi's built-in subagents are disabled, so pstack skills cannot delegate. To enable: set "builtInEnabled": true in ${slashes(agentDir)}/agents/settings.json, then reload.`, "warning"]]);

  await pi.handler("before_agent_start")(hostEvent(CWD), ctx);
  assert.equal(notifications.length, 1, "not once per turn");
});

test("built-ins on: no line, no notification", async (t) => {
  const agentDir = tempAgentDir(t);
  enableBuiltIns(agentDir);
  const pi = load(t, agentDir);
  const { ctx, notifications } = fakeCtx({ cwd: CWD, sessionDir: "" });
  const event = hostEvent(CWD);
  await pi.handler("before_agent_start")(event, ctx);
  assert.equal(notifications.length, 0);
  assert.ok(!/Agent/.test(event.systemPromptOptions.sections[PSTACK_SECTION]!));
});

test("built-ins off without a UI (print mode): the line is injected, nobody is notified", async (t) => {
  const agentDir = tempAgentDir(t);
  const pi = load(t, agentDir);
  const { ctx, notifications } = fakeCtx({ hasUI: false, cwd: CWD, sessionDir: "" });
  const event = hostEvent(CWD);
  await pi.handler("before_agent_start")(event, ctx);
  assert.equal(notifications.length, 0);
  assert.match(event.systemPromptOptions.sections[PSTACK_SECTION]!, /Agent/);
});

test("without PI_CODING_AGENT_DIR the agent dir is ~/.pi/agent under the home directory", async (t) => {
  const home = tempAgentDir(t);
  const agentDir = join(home, ".pi", "agent");
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, "pstack-models.md"), "feature: c/d:high\n");
  useEnv(t, { PI_CODING_AGENT_DIR: undefined, HOME: home, USERPROFILE: home });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const { ctx } = fakeCtx({ cwd: CWD, sessionDir: "" });
  const event = hostEvent(CWD);
  await pi.handler("before_agent_start")(event, ctx);
  assert.match(event.systemPromptOptions.sections[PSTACK_SECTION]!, /^<pstack-models>\nfeature: c\/d:high\n<\/pstack-models>/);
});
