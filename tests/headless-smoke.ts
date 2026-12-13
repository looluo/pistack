/**
 * Headless smoke for the package: load it the way the host does — with the pi SDK's own
 * `DefaultResourceLoader`, from a settings file that names the package — then fire the bridge's
 * `before_agent_start` handler with a stand-in context, call its three tools, and run the one script
 * the package ships. No Electron, no TTY, no LLM.
 *
 *   npm run smoke          (= node tests/headless-smoke.ts)
 *
 * Everything it touches stays inside `<repo>/.tmp-agent` (gitignored): the agent dir the bridge
 * writes Profiles into, and HOME / USERPROFILE, so nothing the SDK resolves from the home directory
 * lands in the real one. The script re-runs itself with those variables set, and refuses an agent
 * dir that is the real `~/.pi/agent`. Ambient `PI_*` variables are not passed on. Exit 0 when
 * every check passes; each prints `ok` or `FAIL`.
 *
 * Needs `npm install` once (the SDK is a dev dependency; the package itself has none).
 */
import { spawnSync } from "node:child_process";
import type { BeforeAgentStartEvent, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SCRATCH = join(PACKAGE_ROOT, ".tmp-agent");
const CHILD = "PISTACK_SMOKE_CHILD";

// ---- Re-run inside the scratch environment --------------------------------------------------------------------

if (process.env[CHILD] !== "1") {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PI_")));
  const home = join(SCRATCH, "home");
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    stdio: "inherit",
    env: { ...env, [CHILD]: "1", PI_CODING_AGENT_DIR: SCRATCH, HOME: home, USERPROFILE: home },
  });
  process.exit(run.status ?? 1);
}

const agentDir = process.env.PI_CODING_AGENT_DIR!;
if (resolve(agentDir) !== resolve(SCRATCH)) fail(`PI_CODING_AGENT_DIR must be ${SCRATCH}, got ${agentDir}`);
if (resolve(agentDir) === resolve(homedir(), ".pi", "agent")) fail("the scratch dir resolves to the real ~/.pi/agent");

function fail(message: string): never {
  console.error(`headless-smoke: ${message}`);
  process.exit(1);
}

const { DefaultResourceLoader } = await import("@earendil-works/pi-coding-agent");
const sdkCore = new URL("./core/", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { buildSystemPrompt, normalizeBuildSystemPromptOptions } = await import(new URL("system-prompt.js", sdkCore).href);

// ---- Load the package as a user's Pi would ---------------------------------------------------------------------

// A fresh scratch: the profiles and the settings file the last run left would answer for this one.
for (const name of ["agents", "settings.json", "sessions", "home"]) rmSync(join(SCRATCH, name), { recursive: true, force: true });
mkdirSync(join(SCRATCH, "home"), { recursive: true });
// Personal settings, as `pi install <path>` writes them: the package is local, so nothing is fetched.
writeFileSync(join(SCRATCH, "settings.json"), JSON.stringify({ packages: [PACKAGE_ROOT] }, null, 2));

const cwd = join(SCRATCH, "cwd");
mkdirSync(cwd, { recursive: true });
const loader = new DefaultResourceLoader({ cwd, agentDir, noContextFiles: true, packageCommandOutput: "capture" });
await loader.reload(); // lazy: nothing is loaded until reload()
const { extensions, errors, warnings, runtime } = loader.getExtensions();
const { skills, diagnostics: skillDiagnostics } = loader.getSkills();

const entry = join(PACKAGE_ROOT, "extensions", "pstack-bridge.ts");
const bridge = extensions.find((e) => resolve(e.path) === entry);
const handlers = bridge?.handlers.get("before_agent_start") ?? [];
const toolCallHandlers = bridge?.handlers.get("tool_call") ?? [];
const toolResultHandlers = bridge?.handlers.get("tool_result") ?? [];
const tools = bridge?.tools;

// The vendored skills: every directory under vendor/pstack/skills is a skill, and nothing else loads.
const skillsDir = join(PACKAGE_ROOT, "vendor", "pstack", "skills");
const vendored = readdirSync(skillsDir).filter((name) => existsSync(join(skillsDir, name, "SKILL.md"))).sort();
const loaded = skills.map((skill) => skill.name).sort();
const everySkillVendored = skills.every((skill) => !relative(skillsDir, skill.filePath).startsWith(".."));

// ---- The handler, with the built-ins off (a fresh scratch) --------------------------------------------------------

const notifications: { message: string; type: string | undefined }[] = [];
const ctx = {
  hasUI: true,
  mode: "tui",
  cwd,
  ui: { notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push({ message, type }) },
  sessionManager: { getSessionDir: () => "" }, // not persisted: the bridge falls back to the cwd's default dir
} as unknown as ExtensionContext;

/** A `before_agent_start` event as the host builds it, with the SDK's own renderer behind `systemPrompt`. */
function agentEvent() {
  const systemPromptOptions = normalizeBuildSystemPromptOptions({ cwd, selectedTools: ["read", "bash"] });
  const event = {
    type: "before_agent_start",
    messageType: "user",
    prompt: "smoke",
    get systemPrompt() {
      return buildSystemPrompt(systemPromptOptions);
    },
    systemPromptOptions,
  } as unknown as BeforeAgentStartEvent;
  return { event, before: event.systemPrompt };
}

/** pi-memory's `before_agent_start` handler as it runs when its package is listed before pistack's: the prompt it sees, then its snapshot. */
async function piMemoryLoadedFirst(event: Pick<BeforeAgentStartEvent, "systemPrompt">): Promise<{ systemPrompt: string }> {
  return { systemPrompt: `${event.systemPrompt}\n\n## Memory\n(snapshot)` };
}

/** The SDK's rule for a handler's result: a returned `systemPrompt` replaces the whole prompt for the run. */
function applyResult(result: unknown, event: Pick<BeforeAgentStartEvent, "systemPromptOptions">): void {
  const systemPrompt = (result as { systemPrompt?: string } | undefined)?.systemPrompt;
  if (systemPrompt !== undefined) event.systemPromptOptions.forceSystemPrompt = systemPrompt;
}

const first = agentEvent();
const returned = handlers.length === 1 ? await handlers[0]!(first.event, ctx) : undefined;
const section: string | undefined = first.event.systemPromptOptions.sections["pstack"];
const rendered = first.event.systemPrompt;
const warnedWhileOff = notifications.length;
const warnedTypeWhileOff = notifications[0]?.type;
const agentsDir = join(agentDir, "agents");
const profilesOnDisk = existsSync(agentsDir) ? readdirSync(agentsDir).filter((n) => n.endsWith(".md")).sort() : [];

// ---- The tools, called the way the host calls them: execute(id, args, signal, onUpdate, ctx) -------------------

// The runtime's actions are throwing stubs until a runner binds, so record the entry the tool appends here.
const entries: [customType: string, data: unknown][] = [];
runtime.appendEntry = (customType: string, data?: unknown) => void entries.push([customType, data]);
const uiCalls: string[] = [];

/**
 * The registry as the host reports it with the credentials of this machine: a scripted list, so
 * the smoke needs none. Only `getAvailable` exists: the tool must never look elsewhere.
 */
const MODELS = [
  { id: "glm-5", provider: "zhipu", reasoning: true, thinkingLevelMap: { xhigh: "max" } },
  { id: "claude-opus-5-5", provider: "anthropic", reasoning: true },
  { id: "gpt-5-mini", provider: "openai", reasoning: false },
];

/** What `pstack_models` must answer for {@link MODELS}: sorted ids, vendors, the host's levels, each budget pre-clamped downward. */
const EXPECTED_MODELS = [
  { id: "anthropic/claude-opus-5-5", vendor: "anthropic", thinkingLevels: ["off", "minimal", "low", "medium", "high"], tiers: { large: "high", medium: "high", small: "medium" } },
  { id: "openai/gpt-5-mini", vendor: "openai", thinkingLevels: ["off"], tiers: { large: null, medium: null, small: null } },
  { id: "zhipu/glm-5", vendor: "zhipu", thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"], tiers: { large: "xhigh", medium: "high", small: "medium" } },
];

function toolCtx(user: { hasUI?: boolean; parentSession?: string }, answer?: string) {
  return {
    hasUI: user.hasUI ?? true,
    cwd,
    modelRegistry: { getAvailable: () => [...MODELS] },
    ui: {
      select: async (title: string, options: string[]) => {
        uiCalls.push(`select(${JSON.stringify(title)}, ${options.length} options)`);
        return answer;
      },
      input: async () => undefined,
      setWidget: (key: string, lines: string[] | undefined) => void uiCalls.push(`setWidget(${key}, ${JSON.stringify(lines)})`),
      notify: () => {},
    },
    sessionManager: {
      getSessionDir: () => "",
      getHeader: () => (user.parentSession ? { type: "session", version: 3, id: "smoke-child", timestamp: "", cwd, parentSession: user.parentSession } : null),
      getEntries: () =>
        user.parentSession
          ? [{ type: "custom", id: "smoke-entry", parentId: null, timestamp: "", customType: "pi-web:subagent", data: { version: 1, parentSessionId: "smoke-parent" } }]
          : [],
    },
  } as unknown as ExtensionToolContext;
}

async function call(name: string, args: unknown, user: { hasUI?: boolean; parentSession?: string } = {}, answer?: string) {
  const tool = tools?.get(name);
  if (!tool) return { text: `${name} is not registered`, isError: true, ui: [] as string[] };
  const from = uiCalls.length;
  const result = await tool.definition.execute(`${name}:smoke`, args as never, undefined, undefined, toolCtx(user, answer));
  return { text: result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"), isError: result.isError === true, ui: uiCalls.slice(from) };
}

const BUDGET_OPTIONS = ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"];
const budget = { questions: [{ question: "Which reasoning budget should pstack use?", header: "Budget", options: BUDGET_OPTIONS }] };
const TODOLIST = [
  { content: "Frame", status: "completed" },
  { content: "Fan out", status: "in_progress" },
];
const asked = await call("ask_question", budget, {}, BUDGET_OPTIONS[1]);
const inSubagent = await call("ask_question", budget, { parentSession: "parent.jsonl" }, BUDGET_OPTIONS[1]);
const noUi = await call("ask_question", budget, { hasUI: false }, BUDGET_OPTIONS[1]);
const wrote = await call("todo_write", { items: TODOLIST });
const wroteInSubagent = await call("todo_write", { items: TODOLIST }, { parentSession: "parent.jsonl" });
const listed = await call("pstack_models", {});
const registered = [...(tools?.keys() ?? [])].sort();
const parameterKeys = Object.fromEntries(
  [...(tools ?? [])].map(([name, { definition }]) => [name, Object.keys((definition.parameters as { properties?: object }).properties ?? {})]),
);

// ---- The script `setup-pstack` runs: plain `node` against the scratch agent dir, as the model's shell would ------

const settingsFile = join(agentDir, "agents", "settings.json");
const script = join(PACKAGE_ROOT, "scripts", "enable-builtins.mjs");
const runScript = (...args: string[]) => {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, PI_CODING_AGENT_DIR: agentDir } });
  return { code: run.status, out: run.stdout, err: run.stderr };
};
writeFileSync(settingsFile, JSON.stringify({ version: 1, disabledBuiltIns: ["plan"], maxConcurrent: 4, builtInEnabled: false }, null, 2));
const shipped = existsSync(script);
const run1 = shipped ? runScript() : { code: null, out: "", err: "script missing" };
const settingsMerged = readFileSync(settingsFile, "utf8");
const run2 = shipped ? runScript() : { code: null, out: "", err: "script missing" };
const settingsAfterSecond = readFileSync(settingsFile, "utf8");

notifications.length = 0;
const second = agentEvent();
if (handlers.length === 1) await handlers[0]!(second.event, ctx);
const sectionOn: string | undefined = second.event.systemPromptOptions.sections["pstack"];
const warnedWhileOn = notifications.length;

const afterMemory = agentEvent();
applyResult(await piMemoryLoadedFirst(afterMemory.event), afterMemory.event);
const fixedByMemory: string = afterMemory.event.systemPrompt;
if (handlers.length === 1) applyResult(await handlers[0]!(afterMemory.event, ctx), afterMemory.event);
const chained: string = afterMemory.event.systemPrompt;

const subagentEvent = agentEvent();
const subagentCtx = {
  hasUI: true,
  mode: "tui",
  cwd,
  ui: { notify: () => {} },
  sessionManager: {
    getSessionDir: () => "",
    getHeader: () => ({ type: "session", version: 3, id: "smoke-child", timestamp: "", cwd, parentSession: "parent.jsonl" }),
    getEntries: () => [{ type: "custom", id: "smoke-entry", parentId: null, timestamp: "", customType: "pi-web:subagent", data: { version: 1, parentSessionId: "smoke-parent" } }],
  },
} as unknown as ExtensionContext;
if (handlers.length === 1) await handlers[0]!(subagentEvent.event, subagentCtx);
const subagentSection: string | undefined = subagentEvent.event.systemPromptOptions.sections["pstack"];

const clampedToolEvent = { type: "tool_call", toolCallId: "tc1", toolName: "get_subagent_result", input: { agent_id: "sub1", wait: true, wait_timeout: 900 } };
const bgToolEvent = { type: "tool_call", toolCallId: "tc2", toolName: "Agent", input: { subagent_type: "comment-sicko", prompt: "review", run_in_background: false } };
if (toolCallHandlers.length === 1) {
  await toolCallHandlers[0]!(clampedToolEvent as never, ctx);
  await toolCallHandlers[0]!(bgToolEvent as never, ctx);
}
const highCtx = { ...ctx, getContextUsage: () => ({ tokens: 130_000, contextWindow: 400_000, percent: 32.5 }) } as unknown as ExtensionContext;
const bashNudgeResult =
  toolResultHandlers.length === 1
    ? ((await toolResultHandlers[0]!(
        {
          type: "tool_result",
          toolCallId: "tc3",
          toolName: "bash",
          isError: false,
          input: { command: "cd /d/wt && sed -n 1,20p app.js" },
          content: [{ type: "text", text: "line" }],
        } as never,
        highCtx,
      )) as { content?: { type: string; text?: string }[] } | undefined)
    : undefined;

// ---- Report ---------------------------------------------------------------------------------------------------------

const parseSettings = (text: string) => JSON.parse(text) as { builtInEnabled?: unknown; version?: unknown; disabledBuiltIns?: unknown; maxConcurrent?: unknown };
const ok = (condition: boolean) => (condition ? "ok  " : "FAIL");
const toSlash = (p: string) => p.replaceAll("\\", "/");
const checks: [string, boolean][] = [
  ["no extension errors", errors.length === 0],
  ["bridge loaded from the package", bridge !== undefined],
  ["60 vendored skills loaded, by name", vendored.length === 60 && loaded.length === 60 && JSON.stringify(loaded) === JSON.stringify(vendored)],
  ["every loaded skill lives under vendor/pstack/skills", everySkillVendored],
  ["no skill diagnostics", skillDiagnostics.length === 0],
  ["one before_agent_start handler", handlers.length === 1],
  ["handler returned no systemPrompt", !(typeof returned === "object" && returned !== null && "systemPrompt" in returned)],
  ["<pstack> section injected and rendered by the SDK", section !== undefined && rendered.includes("<pstack>") && rendered.includes("</pstack>")],
  [
    "section names the adapter, the vendored root and the session dir",
    section?.includes(`<pstack-adapter path="${toSlash(join(PACKAGE_ROOT, "docs", "harness", "pi-electron.md"))}"/>`) === true &&
      section.includes(`<pstack-root path="${toSlash(join(PACKAGE_ROOT, "vendor", "pstack"))}"/>`) &&
      section.includes("<pstack-session-dir path="),
  ],
  ["prompt changed from its base", rendered !== first.before],
  ["built-ins off: the line carries the enable command", section?.includes("unavailable") === true && section.includes(`node "${toSlash(script)}"`)],
  ["built-ins off: one warning to the user", warnedWhileOff === 1 && warnedTypeWhileOff === "warning"],
  ["three Profiles self-written into <agentDir>/agents", JSON.stringify(profilesOnDisk) === JSON.stringify(["comment-sicko.md", "poteto-agent.md", "pstack-worker.md"])],
  ["ask_question, pstack_models and todo_write registered", JSON.stringify(registered) === JSON.stringify(["ask_question", "pstack_models", "todo_write"])],
  ["tool parameters are object schemas (the host's typebox resolved under the loader)", parameterKeys["ask_question"]?.join() === "questions" && parameterKeys["todo_write"]?.join() === "items" && parameterKeys["pstack_models"]?.join() === ""],
  [
    "pstack_models: sorted credentialed models with the host's levels and tiers clamped downward (the host's pi-ai resolved under the loader)",
    listed.isError === false && listed.ui.length === 0 && JSON.stringify(JSON.parse(listed.text)) === JSON.stringify({ budgetTiers: { large: "xhigh", medium: "high", small: "medium" }, models: EXPECTED_MODELS }),
  ],
  ["ask_question: the selected option flows back", asked.text === "Answers:\n1. Budget: medium — high reasoning" && asked.ui.length === 1],
  ["ask_question: a subagent gets the fallback text and opens no dialog", inSubagent.text === "You are a subagent; do not ask a human. Decide, act, and report what you chose and why." && inSubagent.ui.length === 0],
  ["ask_question: without a UI, plain-text guidance and no dialog", noUi.text.startsWith("ask_question: this session has no dialog UI") && noUi.ui.length === 0],
  ["todo_write: a pstack:todo entry and the widget lines", JSON.stringify(entries) === JSON.stringify([["pstack:todo", TODOLIST]]) && wrote.ui[0] === 'setWidget(pstack-todo, ["[x] Frame","[>] Fan out"])'],
  ["todo_write: a subagent is refused without appending entries or setting the widget", wroteInSubagent.text.includes("Subagents do not own the session todolist") && wroteInSubagent.ui.length === 0 && entries.length === 1],
  ["scripts/enable-builtins.mjs is in the package", shipped],
  [
    "enable-builtins.mjs: turned the built-ins on and kept version, disabledBuiltIns and maxConcurrent; a second run changed nothing",
    run1.code === 0 &&
      parseSettings(settingsMerged).builtInEnabled === true &&
      parseSettings(settingsMerged).version === 1 &&
      parseSettings(settingsMerged).maxConcurrent === 4 &&
      JSON.stringify(parseSettings(settingsMerged).disabledBuiltIns) === '["plan"]' &&
      run2.code === 0 &&
      /nothing written/.test(run2.out) &&
      settingsAfterSecond === settingsMerged &&
      run1.err === "" &&
      run2.err === "",
  ],
  ["built-ins on: the handler injects neither the line nor the warning", sectionOn !== undefined && !sectionOn.includes("unavailable") && warnedWhileOn === 0],
  [
    "after pi-memory replaced the whole prompt (it loads first): the <pstack> section is sent after its text, once",
    !fixedByMemory.includes("<pstack>") && chained.includes("## Memory") && chained.split("<pstack>").length === 2 && chained.trimEnd().endsWith("</pstack>"),
  ],
  [
    "subagent before_agent_start inlines worker.md and cheatsheet without built-ins unavailable line",
    subagentSection !== undefined &&
      subagentSection.includes("<pstack-worker-rules>") &&
      subagentSection.includes("You are working for the operator.") &&
      subagentSection.includes("<pstack-subagent-cheatsheet>") &&
      subagentSection.includes("ffgrep") &&
      subagentSection.includes("contact sheets") &&
      !subagentSection.includes("Agent tool (subagents) is unavailable"),
  ],
  [
    "main before_agent_start injects runtime hygiene, tool_call clamps wait_timeout & enforces background subagents, and tool_result nudges bash/context anti-patterns",
    section?.includes("<pstack-runtime-hygiene>") === true &&
      section.includes("hard-capped at 240s") &&
      section.includes("exceeds ~120k tokens") &&
      toolCallHandlers.length === 1 &&
      toolResultHandlers.length === 1 &&
      clampedToolEvent.input.wait_timeout === 240 &&
      bgToolEvent.input.run_in_background === true &&
      (bashNudgeResult?.content?.[1]?.text?.includes("Avoid shelling out to `bash`") === true) &&
      (bashNudgeResult?.content?.[1]?.text?.includes("~130k tokens") === true),
  ],
];

console.log(
  JSON.stringify(
    {
      packageRoot: PACKAGE_ROOT,
      agentDir,
      loaded: extensions.map((e) => e.path),
      errors,
      warnings,
      skillDiagnostics,
      section,
      fixedByMemory,
      chained,
      warnedWhileOff,
      tools: { registered, runs: { asked, inSubagent, noUi, wrote, listed }, entries },
      script: { shipped, run1, run2, settingsMerged },
    },
    null,
    2,
  ),
);
for (const [name, passed] of checks) console.log(`${ok(passed)} ${name}`);
if (checks.some(([, passed]) => !passed)) process.exitCode = 1;
