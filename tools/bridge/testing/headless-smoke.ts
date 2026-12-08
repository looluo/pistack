/**
 * Headless smoke for a build tree: load it the way the host does — with the pi SDK's own
 * `DefaultResourceLoader` (jiti, SDK aliasing) — then fire the bridge's `before_agent_start`
 * handler once with a stand-in context and show what it changed, call its three tools the way the
 * host would, and run the one script the tree ships. No Electron, no TTY, no LLM.
 *
 *   PI_CODING_AGENT_DIR=<scratch agent dir> node tools/bridge/testing/headless-smoke.ts [<build dir>] [<cwd>]
 *
 * Defaults: `<build dir>` = `build`, `<cwd>` = the build dir. Proves, and exits 1 otherwise:
 *   - the entry loads under the real loader with no extension errors;
 *   - the handler adds one `<pstack>` section (shown as the SDK's own `buildSystemPrompt` renders it)
 *     and returns nothing — no `systemPrompt` key;
 *   - with built-ins off (a fresh scratch dir): one warning, once; profiles are self-written when
 *     the tree ships `agents/*.md`;
 *   - `ask_question`, `todo_write` and `pstack_models` are registered, with object parameter
 *     schemas, and run under the loader's module mapping (so the host-provided `typebox` and
 *     `pi-ai` resolved): a scripted `select` answer comes back, a subagent and a session without
 *     UI get text and open nothing, a forked session still asks, the todo list lands as a
 *     `pstack:todo` entry and as widget lines, and `pstack_models` answers the clamped shape for a
 *     scripted registry;
 *   - `scripts/enable-builtins.mjs` is in the tree and runs under plain `node` against the scratch
 *     agent dir: it creates `agents/settings.json` with `builtInEnabled: true`, a second run
 *     changes nothing, and `pstack_models` reports the switch — then the scratch dir is put back.
 *
 * Safety: the bridge writes into the agent dir, so the script refuses to run without
 * PI_CODING_AGENT_DIR or when it is the real `~/.pi/agent`. Redirect HOME / USERPROFILE into the
 * scratch dir as well, so nothing the SDK resolves from the home directory lands outside it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult, BeforeAgentStartEvent, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { ENABLE_BUILTINS_PATH } from "../../generator/bridge.ts";
import { BRIDGE_PATH } from "../../generator/manifest.ts";
import { SUBAGENT_SETTINGS_REL } from "../builtin.ts";
import { PSTACK_SECTION } from "../inject.ts";
import { BUDGET_TIERS } from "../pstack-models.ts";
import { PROFILE_FILES } from "../profiles.ts";
import { defaultSessionDir, toSlashPath } from "../root.ts";

// Not re-exported by the package root; read from the SDK's dist next to its entry, as the host does.
const sdkCore = new URL("./core/", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { buildSystemPrompt, normalizeBuildSystemPromptOptions } = await import(new URL("system-prompt.js", sdkCore).href);

function fail(message: string): never {
  console.error(`headless-smoke: ${message}`);
  process.exit(1);
}

/** JSON, or `undefined` when the text is not (a tool's error text). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const agentDir = process.env.PI_CODING_AGENT_DIR;
if (!agentDir) fail("set PI_CODING_AGENT_DIR to a scratch agent dir — the bridge writes Profiles into it");
if (resolve(agentDir) === resolve(homedir(), ".pi", "agent")) fail("PI_CODING_AGENT_DIR is the real ~/.pi/agent; use a scratch dir");

const buildDir = resolve(process.argv[2] ?? "build");
const cwd = resolve(process.argv[3] ?? buildDir);
const entry = join(buildDir, ...BRIDGE_PATH.split("/"));
if (!existsSync(entry)) fail(`${entry} not found: run \`npm run build\` first`);

const loader = new DefaultResourceLoader({ cwd, agentDir, additionalExtensionPaths: [entry] });
await loader.reload(); // lazy: nothing is loaded until reload()
const { extensions, errors, warnings, runtime } = loader.getExtensions();
const bridge = extensions.find((e) => resolve(e.path) === entry);
const handlers = bridge?.handlers.get("before_agent_start") ?? [];
const tools = bridge?.tools;

const notifications: { message: string; type: string | undefined }[] = [];
const ctx = {
  hasUI: true,
  mode: "tui",
  cwd,
  ui: { notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push({ message, type }) },
  sessionManager: { getSessionDir: () => "" }, // not persisted: the bridge falls back to the cwd's default dir
} as unknown as ExtensionContext;
const event: BeforeAgentStartEvent = {
  type: "before_agent_start",
  messageType: "user",
  prompt: "smoke",
  get systemPrompt() {
    return buildSystemPrompt(this.systemPromptOptions);
  },
  systemPromptOptions: normalizeBuildSystemPromptOptions({ cwd, selectedTools: ["read", "bash"] }),
};
const before = event.systemPrompt;
const result = handlers.length === 1 ? await handlers[0]!(event, ctx) : undefined;

const section: string | undefined = event.systemPromptOptions.sections[PSTACK_SECTION];
const rendered = event.systemPrompt;
const agentsDir = join(agentDir, "agents");
const profiles = PROFILE_FILES.map((name) => (existsSync(join(agentsDir, name)) ? name : null));

// ---- The tools, called the way the host calls them: execute(id, args, signal, onUpdate, ctx) ----
// The loader's runtime holds throwing stubs until a runner binds, so the entry `todo_write` appends
// (it delegates to `runtime.appendEntry`) is recorded here instead of written to a session.
const entries: [customType: string, data: unknown][] = [];
runtime.appendEntry = (customType: string, data?: unknown) => void entries.push([customType, data]);

const uiCalls: string[] = [];

/**
 * The registry as the host reports it with the credentials of this machine: a scripted list, so
 * the smoke needs none. Only `getAvailable` exists — the tool must never look elsewhere.
 */
const MODELS = [
  { id: "glm-5", provider: "zhipu", reasoning: true, thinkingLevelMap: { xhigh: "max" } },
  { id: "claude-opus-5-5", provider: "anthropic", reasoning: true },
  { id: "gpt-5-mini", provider: "openai", reasoning: false },
];

/** What `pstack_models` must answer for {@link MODELS}: sorted ids, the host's levels, each budget pre-clamped. */
const EXPECTED_MODELS = [
  { id: "anthropic/claude-opus-5-5", thinkingLevels: ["off", "minimal", "low", "medium", "high"], tiers: { large: "high", medium: "high", small: "medium" } },
  { id: "openai/gpt-5-mini", thinkingLevels: ["off"], tiers: { large: null, medium: null, small: null } },
  { id: "zhipu/glm-5", thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"], tiers: { large: "xhigh", medium: "high", small: "medium" } },
];

/** A stand-in tool context: every `ctx.ui` call is logged; `select` answers with `answer`, `input` is dismissed. */
function toolCtx(user: { hasUI?: boolean; parentSession?: string; forked?: boolean }, answer?: string): ExtensionToolContext {
  return {
    hasUI: user.hasUI ?? true,
    cwd,
    modelRegistry: { getAvailable: () => [...MODELS] },
    ui: {
      select: async (title: string, options: string[]) => {
        uiCalls.push(`select(${JSON.stringify(title)}, ${options.length} options)`);
        return answer;
      },
      input: async (title: string) => {
        uiCalls.push(`input(${JSON.stringify(title.split("\n")[0])})`);
        return undefined;
      },
      setWidget: (key: string, lines: string[] | undefined) => void uiCalls.push(`setWidget(${key}, ${JSON.stringify(lines)})`),
      notify: () => {},
    },
    sessionManager: {
      getSessionDir: () => "",
      getHeader: () =>
        user.parentSession ? { type: "session", version: 3, id: "smoke-child", timestamp: "", cwd, parentSession: user.parentSession } : null,
      // pi-web writes this first into a subagent session; a fork of a session has the header but no marker.
      getEntries: () =>
        user.parentSession && !user.forked
          ? [
              {
                type: "custom",
                id: "smoke-entry",
                parentId: null,
                timestamp: "",
                customType: "pi-web:subagent",
                data: { version: 1, parentSessionId: "smoke-parent", parentSessionPath: user.parentSession },
              },
            ]
          : [],
    },
  } as unknown as ExtensionToolContext;
}

const textOf = (result: AgentToolResult<unknown>): string => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

async function call(name: string, args: unknown, user: { hasUI?: boolean; parentSession?: string; forked?: boolean }, answer?: string) {
  const tool = tools?.get(name);
  if (!tool) return { text: `${name} is not registered`, isError: true, ui: [] as string[] };
  const from = uiCalls.length;
  const result = await tool.definition.execute(`${name}:smoke`, args as never, undefined, undefined, toolCtx(user, answer));
  return { text: textOf(result), isError: result.isError === true, ui: uiCalls.slice(from) };
}

// The budget question `setup-pstack` asks, with the user picking the middle option; arena's todolist mid-run.
const BUDGET_OPTIONS = ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"];
const budget = { questions: [{ question: "Which reasoning budget should pstack use?", header: "Budget", options: BUDGET_OPTIONS }] };
const TODOLIST = [
  { content: "Frame", status: "completed" },
  { content: "Fan out", status: "in_progress" },
  { content: "Cross-judge", status: "pending" },
];
const runs = {
  "ask_question, one question": await call("ask_question", budget, {}, BUDGET_OPTIONS[1]),
  "ask_question, in a subagent": await call("ask_question", budget, { parentSession: "parent.jsonl" }, BUDGET_OPTIONS[1]),
  "ask_question, in a fork": await call("ask_question", budget, { parentSession: "source.jsonl", forked: true }, BUDGET_OPTIONS[2]),
  "ask_question, without a UI": await call("ask_question", budget, { hasUI: false }, BUDGET_OPTIONS[1]),
  "todo_write": await call("todo_write", { items: TODOLIST }, {}),
  "pstack_models, built-ins off": await call("pstack_models", {}, {}),
};
// ---- The script `setup-pstack` runs: plain `node` against the scratch agent dir, as the model's shell would ----
const settingsFile = join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/"));
const settingsBefore = existsSync(settingsFile) ? readFileSync(settingsFile, "utf8") : null;
const script = join(buildDir, ...ENABLE_BUILTINS_PATH.split("/"));
const scriptRuns: { code: number | null; out: string; err: string }[] = [];
const runScript = (...args: string[]) => {
  const run = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, PI_CODING_AGENT_DIR: agentDir } });
  scriptRuns.push({ code: run.status, out: run.stdout, err: run.stderr });
  return run;
};
// Start from a file as the host leaves it — the user's own keys next to a switch that is off — so the
// merge has something to keep. (The handler above already ran against the scratch dir as it was.)
mkdirSync(dirname(settingsFile), { recursive: true });
writeFileSync(settingsFile, JSON.stringify({ version: 1, disabledBuiltIns: ["plan"], maxConcurrent: 4, builtInEnabled: false }));
const shipped = existsSync(script);
if (shipped) runScript();
const settingsMerged = readFileSync(settingsFile, "utf8");
if (shipped) runScript(); // idempotent
const settingsAfterSecond = readFileSync(settingsFile, "utf8");
const modelsAfter = shipped ? await call("pstack_models", {}, {}) : { text: "", isError: true, ui: [] };
// Put the scratch dir back, so the smoke can run again against it: what was there before is restored.
if (settingsBefore === null) rmSync(settingsFile, { force: true });
else writeFileSync(settingsFile, settingsBefore);

interface Settings {
  builtInEnabled?: unknown;
  version?: unknown;
  disabledBuiltIns?: unknown;
  maxConcurrent?: unknown;
}
const settingsOf = (text: string): Settings | undefined => parseJson(text) as Settings | undefined;

const registered = [...(tools?.keys() ?? [])].sort();
const parameters = Object.fromEntries(
  [...(tools ?? [])].map(([name, { definition }]) => [name, Object.keys((definition.parameters as { properties?: object }).properties ?? {})]),
);

console.log(
  JSON.stringify(
    {
      buildDir,
      agentDir,
      loaded: extensions.map((e) => e.path),
      errors,
      warnings,
      handler: {
        registered: handlers.length,
        returned: result ?? null,
        returnedSystemPrompt: typeof result === "object" && result !== null && "systemPrompt" in result,
      },
      section,
      renderedBySdk: rendered.includes(`<${PSTACK_SECTION}>`) && rendered.includes(`</${PSTACK_SECTION}>`),
      promptChanged: rendered !== before,
      profilesOnDisk: profiles,
      profilesShipped: PROFILE_FILES.filter((name) => existsSync(join(buildDir, "agents", name))),
      notifications,
      tools: { registered, parameters, runs, entries },
      script: { path: ENABLE_BUILTINS_PATH, shipped, runs: scriptRuns, settingsMerged, settingsAfterSecond },
    },
    null,
    2,
  ),
);

const asked = runs["ask_question, one question"]!;
const inSubagent = runs["ask_question, in a subagent"]!;
const inFork = runs["ask_question, in a fork"]!;
const withoutUi = runs["ask_question, without a UI"]!;
const wrote = runs["todo_write"]!;
const listed = runs["pstack_models, built-ins off"]!;

const checks: [string, boolean][] = [
  ["no extension errors", errors.length === 0],
  ["bridge loaded", bridge !== undefined],
  ["one before_agent_start handler", handlers.length === 1],
  ["handler returned no systemPrompt", !(typeof result === "object" && result !== null && "systemPrompt" in result)],
  ["<pstack> section injected and rendered by the SDK", section !== undefined && rendered.includes(`<${PSTACK_SECTION}>`)],
  ["session dir and root blocks present", section?.includes("<pstack-session-dir path=") === true && section.includes("<pstack-root path=") === true],
  ["built-ins off: warned once", notifications.length === 1 && notifications[0]!.type === "warning"],
  ["ask_question, todo_write and pstack_models registered", JSON.stringify(registered) === JSON.stringify(["ask_question", "pstack_models", "todo_write"])],
  [
    "tool parameters are object schemas (the host's typebox resolved under the loader)",
    parameters["ask_question"]?.join() === "questions" && parameters["todo_write"]?.join() === "items" && parameters["pstack_models"]?.join() === "",
  ],
  [
    "ask_question: the selected option flows back to the model",
    asked.text === "Answers:\n1. Budget: medium — high reasoning" && asked.ui.length === 1 && asked.ui[0]!.startsWith('select("Budget", 3 options)'),
  ],
  [
    "ask_question: a subagent gets the fallback text and opens no dialog",
    inSubagent.text === "You are a subagent; do not ask a human. Decide, act, and report what you chose and why." && inSubagent.ui.length === 0,
  ],
  [
    "ask_question: a forked session (parent in the header, no pi-web:subagent entry) still asks",
    inFork.text === `Answers:\n1. Budget: ${BUDGET_OPTIONS[2]}` && inFork.ui.length === 1 && inFork.ui[0]!.startsWith('select("Budget", 3 options)'),
  ],
  ["ask_question: without a UI, plain-text guidance and no dialog", withoutUi.text.startsWith("ask_question: this session has no dialog UI") && withoutUi.ui.length === 0],
  [
    "todo_write: a pstack:todo entry and the widget lines",
    JSON.stringify(entries) === JSON.stringify([['pstack:todo', TODOLIST]]) && wrote.ui[0] === 'setWidget(pstack-todo, ["[x] Frame","[>] Fan out","[ ] Cross-judge"])',
  ],
  // The levels come from pi-ai's own rule under the loader: had the import not resolved, nothing above would have loaded.
  [
    "pstack_models: compact JSON with sorted credentialed models, the host's levels and pre-clamped tiers (the host's pi-ai resolved under the loader)",
    JSON.stringify(parseJson(listed.text)) ===
      JSON.stringify({
        sessionDir: toSlashPath(defaultSessionDir(cwd, agentDir)), // not persisted: the cwd's default, as the handler injects it
        builtInEnabled: false,
        agentDir: toSlashPath(agentDir),
        budgetTiers: BUDGET_TIERS,
        models: EXPECTED_MODELS,
      }) &&
      listed.ui.length === 0 &&
      listed.isError === false,
  ],
  ["scripts/enable-builtins.mjs is in the build", shipped],
  [
    "enable-builtins.mjs: turned the built-ins on and kept version, disabledBuiltIns and maxConcurrent; a second run changed nothing",
    scriptRuns[0]?.code === 0 &&
      settingsOf(settingsMerged)?.builtInEnabled === true &&
      settingsOf(settingsMerged)?.version === 1 &&
      settingsOf(settingsMerged)?.maxConcurrent === 4 &&
      Array.isArray(settingsOf(settingsMerged)?.disabledBuiltIns) &&
      JSON.stringify(settingsOf(settingsMerged)?.disabledBuiltIns) === '["plan"]' &&
      scriptRuns[1]?.code === 0 &&
      /nothing written/.test(scriptRuns[1]?.out ?? "") &&
      settingsAfterSecond === settingsMerged &&
      scriptRuns.every((run) => run.err === ""),
  ],
  ["pstack_models after the script: builtInEnabled is true", settingsOf(modelsAfter.text)?.builtInEnabled === true],
];
for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
