/**
 * Headless smoke for a build tree: load it the way the host does — with the pi SDK's own
 * `DefaultResourceLoader` (jiti, SDK aliasing) — then fire the bridge's `before_agent_start`
 * handler once with a stand-in context and show what it changed, and call its two tools the way
 * the host would. No Electron, no TTY, no LLM.
 *
 *   PI_CODING_AGENT_DIR=<scratch agent dir> node tools/bridge/testing/headless-smoke.ts [<build dir>] [<cwd>]
 *
 * Defaults: `<build dir>` = `build`, `<cwd>` = the build dir. Proves, and exits 1 otherwise:
 *   - the entry loads under the real loader with no extension errors;
 *   - the handler adds one `<pstack>` section (shown as the SDK's own `buildSystemPrompt` renders it)
 *     and returns nothing — no `systemPrompt` key;
 *   - with built-ins off (a fresh scratch dir): one warning, once; profiles are self-written when
 *     the tree ships `agents/*.md`;
 *   - `ask_question` and `todo_write` are registered, with object parameter schemas, and run under
 *     the loader's module mapping (so the host-provided `typebox` resolved): a scripted `select`
 *     answer comes back, a subagent and a session without UI get text and open nothing, a forked
 *     session still asks, and the todo list lands as a `pstack:todo` entry and as widget lines.
 *
 * Safety: the bridge writes into the agent dir, so the script refuses to run without
 * PI_CODING_AGENT_DIR or when it is the real `~/.pi/agent`. Redirect HOME / USERPROFILE into the
 * scratch dir as well, so nothing the SDK resolves from the home directory lands outside it.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DefaultResourceLoader } from "@earendil-works/pi-coding-agent";
import type { AgentToolResult, BeforeAgentStartEvent, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { BRIDGE_PATH } from "../../generator/manifest.ts";
import { PSTACK_SECTION } from "../inject.ts";
import { PROFILE_FILES } from "../profiles.ts";

// Not re-exported by the package root; read from the SDK's dist next to its entry, as the host does.
const sdkCore = new URL("./core/", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { buildSystemPrompt, normalizeBuildSystemPromptOptions } = await import(new URL("system-prompt.js", sdkCore).href);

function fail(message: string): never {
  console.error(`headless-smoke: ${message}`);
  process.exit(1);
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

/** A stand-in tool context: every `ctx.ui` call is logged; `select` answers with `answer`, `input` is dismissed. */
function toolCtx(user: { hasUI?: boolean; parentSession?: string; forked?: boolean }, answer?: string): ExtensionToolContext {
  return {
    hasUI: user.hasUI ?? true,
    cwd,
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
};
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

const checks: [string, boolean][] = [
  ["no extension errors", errors.length === 0],
  ["bridge loaded", bridge !== undefined],
  ["one before_agent_start handler", handlers.length === 1],
  ["handler returned no systemPrompt", !(typeof result === "object" && result !== null && "systemPrompt" in result)],
  ["<pstack> section injected and rendered by the SDK", section !== undefined && rendered.includes(`<${PSTACK_SECTION}>`)],
  ["session dir and root blocks present", section?.includes("<pstack-session-dir path=") === true && section.includes("<pstack-root path=") === true],
  ["built-ins off: warned once", notifications.length === 1 && notifications[0]!.type === "warning"],
  ["ask_question and todo_write registered", JSON.stringify(registered) === JSON.stringify(["ask_question", "todo_write"])],
  [
    "tool parameters are object schemas (the host's typebox resolved under the loader)",
    parameters["ask_question"]?.join() === "questions" && parameters["todo_write"]?.join() === "items",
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
];
for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
