/**
 * The Bridge's tests, at its public seams: the entry (`pstackBridge`) driven through a stand-in `pi`
 * and `ctx`, and the three pure functions the handler and the tools are built from. Plain
 * `node --test`: the SDK is imported for types only, so only the host-provided `typebox` has to
 * resolve, from node_modules. Nothing here touches the real `~/.pi/agent`: every agent dir is a
 * temp folder, named through `PI_CODING_AGENT_DIR` for the handler.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolResult, BeforeAgentStartEvent, ExtensionAPI, ExtensionContext, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import pstackBridge, {
  ADAPTER_REL,
  BACKGROUND_SUBAGENT_TYPES,
  BUDGET_TIERS,
  CONTEXT_OFFLOAD_THRESHOLDS,
  ENABLE_BUILTINS_REL,
  MAX_BASH_ANTIPATTERN_NUDGES,
  MAX_WAIT_TIMEOUT_SECONDS,
  MODELS_FILE,
  PROFILE_FILES,
  PSTACK_REL,
  PSTACK_SECTION,
  SUBAGENT_FALLBACK,
  buildInjectionBlocks,
  checkContextOffloadNudge,
  clampSubagentWaitTimeout,
  clampTier,
  defaultSessionDir,
  describeModels,
  detectBashFileAntipattern,
  enforceBackgroundSubagent,
  ensureProfiles,
  findSameVendorChannelEntries,
  inferModelVendor,
  parseMultiSelection,
  readBuiltInEnabled,
  resolveAgentDir,
} from "../extensions/pstack-bridge.ts";

/** The package root: `tests/` is one level under it, as `extensions/` is. */
const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

type Handler = (event: unknown, ctx: unknown) => unknown;

/** A registered tool as a test calls it: `execute` takes any arguments, as the host would pass them. */
interface FakeTool {
  name: string;
  execute(toolCallId: string, params: unknown, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<AgentToolResult<unknown>>;
}

/** What the entry does to `pi`: the handlers and tools it registers, and the entries it appends. */
function fakePi() {
  const handlers: [name: string, handler: Handler][] = [];
  const tools: FakeTool[] = [];
  const entries: [customType: string, data: unknown][] = [];
  return {
    handlers,
    tools,
    entries,
    on(name: string, handler: Handler) {
      handlers.push([name, handler]);
    },
    registerTool(tool: FakeTool) {
      tools.push(tool);
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push([customType, data]);
    },
    handler(name: string): Handler {
      const found = handlers.filter(([n]) => n === name).map(([, h]) => h);
      assert.equal(found.length, 1, `one ${name} handler`);
      return found[0]!;
    },
    tool(name: string) {
      const found = tools.filter((tool) => tool.name === name);
      assert.equal(found.length, 1, `one ${name} tool`);
      return found[0]!;
    },
  };
}

/**
 * `before_agent_start` as the SDK builds it: `sections` is empty, and `systemPrompt` is a getter that renders the
 * sections, or shows the text a handler fixed in their place, as the request then does.
 */
function hostEvent(cwd: string): BeforeAgentStartEvent {
  const options = { selectedTools: ["read", "bash"], sections: {}, cwd } as unknown as NormalizedBuildSystemPromptOptions;
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "go",
    get systemPrompt() {
      return options.forceSystemPrompt ?? Object.entries(options.sections).map(([name, content]) => `<${name}>\n${content}\n</${name}>`).join("\n\n");
    },
    systemPromptOptions: options,
  };
}

/** The SDK's rule for a handler's result: a returned `systemPrompt` replaces the whole prompt for the run. */
function applyResult(result: unknown, event: BeforeAgentStartEvent): void {
  const systemPrompt = (result as { systemPrompt?: string } | undefined)?.systemPrompt;
  if (systemPrompt !== undefined) event.systemPromptOptions.forceSystemPrompt = systemPrompt;
}

/** pi-memory's handler as it runs when its package is listed before pistack's: the prompt it sees, then its snapshot. */
async function piMemoryLoadedFirst(event: Pick<BeforeAgentStartEvent, "systemPrompt">): Promise<{ systemPrompt: string }> {
  return { systemPrompt: `${event.systemPrompt}\n\n## Memory\n(snapshot)` };
}

interface FakeCtxOptions {
  hasUI?: boolean;
  /** What the user picks per `ui.select` call; a dismissed dialog when the list runs out. */
  select?: (string | undefined)[];
  /** What the user types per `ui.input` call. */
  input?: string[];
  /** The parent's session file, as a child session's header records it. With the `pi-web:subagent` entry unless `forked`. */
  parentSession?: string;
  forked?: boolean;
  /** Optional session id returned by `sessionManager.getHeader()`. */
  sessionId?: string;
  /** Optional context token count returned by `ctx.getContextUsage()`. */
  contextTokens?: number | null;
}

/** A tool context: scripted dialogs, and spies on what the tools show the user. */
function fakeCtx(opts: FakeCtxOptions = {}) {
  const picks = [...(opts.select ?? [])];
  const typed = [...(opts.input ?? [])];
  const dialogs: { method: "select" | "input"; title: string; options?: string[] }[] = [];
  const widgets: [key: string, lines: string[] | undefined][] = [];
  const notifications: [message: string, type: string | undefined][] = [];
  const cwd = PACKAGE_ROOT;
  let contextTokens = opts.contextTokens;
  const ctx = {
    hasUI: opts.hasUI ?? true,
    cwd,
    getContextUsage: () => (contextTokens === undefined ? undefined : { tokens: contextTokens, contextWindow: 400_000, percent: contextTokens === null ? null : (contextTokens / 400_000) * 100 }),
    ui: {
      select: async (title: string, options: string[]) => {
        dialogs.push({ method: "select", title, options: [...options] });
        return picks.length > 0 ? picks.shift() : undefined;
      },
      input: async (title: string) => {
        dialogs.push({ method: "input", title });
        return typed.length > 0 ? typed.shift() : undefined;
      },
      setWidget: (key: string, lines: string[] | undefined) => void widgets.push([key, lines === undefined ? undefined : [...lines]]),
      notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push([message, type]),
    },
    sessionManager: {
      getSessionDir: () => "",
      getHeader: () =>
        opts.parentSession || opts.sessionId
          ? { type: "session", version: 3, id: opts.sessionId ?? "child", timestamp: "", cwd, ...(opts.parentSession ? { parentSession: opts.parentSession } : {}) }
          : null,
      getEntries: () =>
        opts.parentSession && !opts.forked
          ? [{ type: "custom", id: "e1", parentId: null, timestamp: "", customType: "pi-web:subagent", data: { parentSessionId: "parent" } }]
          : [],
    },
  };
  return {
    ctx: ctx as unknown as ExtensionContext,
    dialogs,
    widgets,
    notifications,
    setContextTokens: (tokens: number | null | undefined) => {
      contextTokens = tokens;
    },
  };
}

const textOf = (result: AgentToolResult<unknown>): string => result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

/** Forward slashes, as the prompt carries a path on every OS. */
const slashes = (p: string): string => p.replace(/\\/g, "/");

/** A fresh temp folder, removed after the test. */
function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Environment variables for one test, restored after it. */
function useEnv(t: TestContext, vars: Record<string, string | undefined>): void {
  const previous = Object.keys(vars).map((name) => [name, process.env[name]] as const);
  for (const [name, value] of Object.entries(vars)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

const BUDGET = { questions: [{ question: "Which reasoning budget should pstack use?", header: "Budget", options: ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"] }] };
const TODOLIST = [
  { content: "Frame", status: "completed" },
  { content: "Fan out", status: "in_progress" },
];

test("parseMultiSelection reads option numbers, in any order and any separator, and reports what names no option", () => {
  assert.deepEqual(parseMultiSelection("1,3,4", 5), { selected: [1, 3, 4], rejected: [] });
  assert.deepEqual(parseMultiSelection("3 1，1;7;x", 5), { selected: [1, 3], rejected: ["7", "x"] });
  assert.deepEqual(parseMultiSelection("", 5), { selected: [], rejected: [] });
});

test("the three shipped Profiles open session extensions, deny memory/bridge tools, carry pistack_profile_rev, and set expected background/skills flags", () => {
  for (const name of PROFILE_FILES) {
    const text = readFileSync(join(PACKAGE_ROOT, "agents", name), "utf8");
    assert.ok(text.startsWith("---\n"), `${name}: frontmatter at byte 0, or the host sees no Profile`);
    assert.match(text, /^load_extensions: true$/m, `${name} must open session extensions`);
    assert.doesNotMatch(text, /^extensions:/m, `${name} must not whitelist only pstack-bridge`);
    assert.match(text, /^tools: .*\bext:\*/m, `${name} must include ext:* in tools so disallowed_tools applies`);
    assert.match(text, /^disallowed_tools: .*ext:pi-memory/m, `${name} must block pi-memory tools`);
    assert.match(text, /^disallowed_tools: .*ext:pstack-bridge\/ask_question/m, `${name} must block ask_question`);
    assert.match(text, /^disallowed_tools: .*ext:pstack-bridge\/todo_write/m, `${name} must block todo_write`);
    assert.match(text, /^disallowed_tools: .*ext:pstack-bridge\/pstack_models/m, `${name} must block pstack_models`);
    assert.match(text, /^pistack_profile_rev: [2-9]\d*$/m, `${name} must carry pistack_profile_rev >= 2`);
  }
  const workerText = readFileSync(join(PACKAGE_ROOT, "agents", "pstack-worker.md"), "utf8");
  assert.match(workerText, /^run_in_background: true$/m, "pstack-worker defaults to background execution");
  const sickoText = readFileSync(join(PACKAGE_ROOT, "agents", "comment-sicko.md"), "utf8");
  assert.match(sickoText, /^load_skills: false$/m, "comment-sicko skips global skill catalog");
  assert.match(sickoText, /^run_in_background: true$/m, "comment-sicko defaults to background execution");
  assert.match(sickoText, /^pistack_profile_rev: [4-9]\d*$/m, "comment-sicko bumped rev for background execution");
  assert.match(sickoText, /^disallowed_tools: .*ext:pi-web-access/m, "comment-sicko blocks pi-web-access tools");
});

test("resolveAgentDir follows the host's rule: PI_CODING_AGENT_DIR with ~ expanded, else ~/.pi/agent", () => {
  assert.equal(resolveAgentDir({}, "/home/u"), join("/home/u", ".pi", "agent"));
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "~" }, "/home/u"), "/home/u");
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "~/scratch" }, "/home/u"), join("/home/u", "scratch"));
  assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: join("/abs", "scratch") }, "/home/u"), join("/abs", "scratch"));
  // The host's getAgentDir() also takes a Git-Bash drive path on Windows; the bridge must agree with it there.
  if (process.platform === "win32") assert.equal(resolveAgentDir({ PI_CODING_AGENT_DIR: "/d/scratch" }, "/home/u"), "D:\\scratch");
});

test("buildInjectionBlocks names the vendored pstack, the adapter and the session dir; the models file only when it exists", (t) => {
  const dir = tempDir(t);
  const agentDir = join(dir, "agent");
  const packageRoot = join(dir, "pkg");
  mkdirSync(agentDir);
  const input = { agentDir, packageRoot, sessionDir: join(dir, "sessions", "--proj--"), builtInEnabled: true };

  const text = buildInjectionBlocks(input).join("\n");
  assert.ok(text.includes(`<pstack-root path="${slashes(join(packageRoot, PSTACK_REL))}"/>`), text);
  assert.ok(text.includes(`<pstack-adapter path="${slashes(join(packageRoot, ADAPTER_REL))}"/>`), text);
  assert.ok(text.includes(`<pstack-session-dir path="${slashes(join(dir, "sessions", "--proj--"))}"/>`), text);
  assert.ok(!text.includes("<pstack-models>"), "no models file: no models block");
  assert.ok(!text.includes("unavailable"), "built-ins on: no warning line");

  writeFileSync(join(agentDir, MODELS_FILE), "feature, refactoring: anthropic/claude-opus-5-5:xhigh\n");
  const withModels = buildInjectionBlocks(input).join("\n");
  assert.ok(withModels.includes("<pstack-models>\nfeature, refactoring: anthropic/claude-opus-5-5:xhigh\n</pstack-models>"), withModels);

  const off = buildInjectionBlocks({ ...input, builtInEnabled: false }).join("\n");
  assert.ok(off.includes("Agent tool (subagents) is unavailable") && off.includes(`node "${slashes(join(packageRoot, ENABLE_BUILTINS_REL))}"`), off);
});

test("ensureProfiles writes a missing Profile, auto-upgrades older pistack revisions, and keeps user-customized or current Profiles", (t) => {
  const dir = tempDir(t);
  const agentDir = join(dir, "agent");
  const sourcesDir = join(dir, "pkg", "agents");
  mkdirSync(sourcesDir, { recursive: true });
  const shippedV2 = "---\nname: poteto-agent\npistack_profile_rev: 2\nload_extensions: true\n---\nShipped v2\n";
  const shippedSicko = "---\nname: comment-sicko\npistack_profile_rev: 2\nload_extensions: true\n---\nSicko v2\n";
  writeFileSync(join(sourcesDir, PROFILE_FILES[0]), shippedV2);
  writeFileSync(join(sourcesDir, PROFILE_FILES[1]), shippedSicko);

  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), {
    written: [PROFILE_FILES[0], PROFILE_FILES[1]],
    upgraded: [],
    kept: [],
    missing: [PROFILE_FILES[2]],
  });
  assert.equal(readFileSync(join(agentDir, "agents", PROFILE_FILES[0]), "utf8"), shippedV2);

  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), {
    written: [],
    upgraded: [],
    kept: [PROFILE_FILES[0], PROFILE_FILES[1]],
    missing: [PROFILE_FILES[2]],
  });

  const legacyV1SavedByUi = "---\ndisplay_name: poteto-agent\ncodemode: 'off'\nload_extensions: true\nextensions: pstack-bridge\nname: poteto-agent\n---\nOld body\n";
  writeFileSync(join(agentDir, "agents", PROFILE_FILES[0]), legacyV1SavedByUi);
  writeFileSync(join(agentDir, "agents", PROFILE_FILES[1]), "---\nname: comment-sicko\npistack_profile_rev: 1\n---\nOld v1\n");
  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), {
    written: [],
    upgraded: [PROFILE_FILES[0], PROFILE_FILES[1]],
    kept: [],
    missing: [PROFILE_FILES[2]],
  });
  assert.equal(readFileSync(join(agentDir, "agents", PROFILE_FILES[0]), "utf8"), shippedV2);
  assert.equal(readFileSync(join(agentDir, "agents", PROFILE_FILES[1]), "utf8"), shippedSicko);

  const pinnedModel = "---\nname: poteto-agent\npistack_profile_rev: 1\nmodel: anthropic/claude-opus-5-5:high\n---\nCustom\n";
  writeFileSync(join(agentDir, "agents", PROFILE_FILES[0]), pinnedModel);
  writeFileSync(join(agentDir, "agents", PROFILE_FILES[1]), "mine now\n");
  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), {
    written: [],
    upgraded: [],
    kept: [PROFILE_FILES[0], PROFILE_FILES[1]],
    missing: [PROFILE_FILES[2]],
  });
  assert.equal(readFileSync(join(agentDir, "agents", PROFILE_FILES[0]), "utf8"), pinnedModel);
  assert.equal(readFileSync(join(agentDir, "agents", PROFILE_FILES[1]), "utf8"), "mine now\n");
});

test("before_agent_start: the package's three Profiles land in the agent dir and one <pstack> section carries the hint", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const event = hostEvent(PACKAGE_ROOT);
  const seen = fakeCtx();

  const returned = await pi.handler("before_agent_start")(event, seen.ctx);

  assert.equal(returned, undefined, "the prompt is still built from its sections, so the handler replaces nothing");
  assert.deepEqual(readdirSync(join(agentDir, "agents")).sort(), [...PROFILE_FILES].sort());
  for (const name of PROFILE_FILES) assert.equal(readFileSync(join(agentDir, "agents", name), "utf8"), readFileSync(join(PACKAGE_ROOT, "agents", name), "utf8"));
  const section = event.systemPromptOptions.sections[PSTACK_SECTION]!;
  assert.ok(section.includes(`<pstack-adapter path="${slashes(join(PACKAGE_ROOT, ADAPTER_REL))}"/>`), section);
  assert.ok(section.includes(`<pstack-session-dir path="${slashes(defaultSessionDir(PACKAGE_ROOT, agentDir))}"/>`), "an unpersisted session falls back to the cwd's default dir");
});

test("before_agent_start with the built-ins off: one prompt line with the enable command, and one warning to the user; with them on: neither", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const off = fakePi();
  pstackBridge(off as unknown as ExtensionAPI);
  const event = hostEvent(PACKAGE_ROOT);
  const seen = fakeCtx();
  await off.handler("before_agent_start")(event, seen.ctx);
  await off.handler("before_agent_start")(hostEvent(PACKAGE_ROOT), seen.ctx); // every turn

  const section = event.systemPromptOptions.sections[PSTACK_SECTION]!;
  assert.ok(section.includes("unavailable") && section.includes(`node "${slashes(join(PACKAGE_ROOT, ENABLE_BUILTINS_REL))}"`), section);
  assert.deepEqual(seen.notifications.map(([, type]) => type), ["warning"], "told once per session");

  const on = fakePi();
  pstackBridge(on as unknown as ExtensionAPI);
  const eventOn = hostEvent(PACKAGE_ROOT);
  const seenOn = fakeCtx();
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true })); // the agents/ dir exists: the profiles are in it
  assert.equal(readBuiltInEnabled(agentDir), true);
  await on.handler("before_agent_start")(eventOn, seenOn.ctx);
  assert.ok(!eventOn.systemPromptOptions.sections[PSTACK_SECTION]!.includes("unavailable"));
  assert.deepEqual(seenOn.notifications, []);
});

test("before_agent_start after pi-memory, listed before pistack, replaced the whole prompt: the <pstack> section is sent after its text instead of being dropped", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  writeFileSync(join(agentDir, MODELS_FILE), "bug-fix: inherit-parent\n");
  mkdirSync(join(agentDir, "agents"));
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  const event = hostEvent(PACKAGE_ROOT);

  applyResult(await piMemoryLoadedFirst(event), event);
  const fixedByMemory = event.systemPrompt;
  applyResult(await pi.handler("before_agent_start")(event, fakeCtx().ctx), event);

  assert.ok(fixedByMemory.endsWith("## Memory\n(snapshot)") && !fixedByMemory.includes("<pstack>"), "pi-memory fixed the prompt before the bridge ran");
  assert.ok(event.systemPrompt.includes("## Memory\n(snapshot)"), "the memory snapshot stays");
  assert.equal(event.systemPrompt.split("<pstack>").length, 2, `one section: ${event.systemPrompt}`);
  const section = event.systemPromptOptions.sections[PSTACK_SECTION]!;
  assert.ok(section.includes("<pstack-models>\nbug-fix: inherit-parent\n</pstack-models>") && section.endsWith(`<pstack-session-dir path="${slashes(defaultSessionDir(PACKAGE_ROOT, agentDir))}"/>`), section);
  assert.ok(event.systemPrompt.endsWith(`<pstack>\n${section}\n</pstack>`), `the section follows the memory text: ${event.systemPrompt}`);
  assert.ok(event.systemPrompt.indexOf("## Memory") < event.systemPrompt.indexOf("<pstack>"));
});

test("ask_question: the selected option flows back; a subagent and a session without a UI get text and open no dialog; a fork still asks", async (t) => {
  useEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const ask = pi.tool("ask_question");
  const picked = fakeCtx({ select: [BUDGET.questions[0]!.options[1]] });
  const answered = await ask.execute("c1", BUDGET, undefined, undefined, picked.ctx);
  assert.equal(textOf(answered), "Answers:\n1. Budget: medium — high reasoning");
  assert.equal(picked.dialogs.length, 1);
  assert.equal(picked.dialogs[0]!.method, "select");

  const typed = fakeCtx({ input: ["1, 3"] });
  const several = await ask.execute("c2", { questions: [{ question: "Which roles?", options: ["a", "b", "c"], allow_multiple: true }] }, undefined, undefined, typed.ctx);
  assert.equal(typed.dialogs[0]!.method, "input", "Cursor's allow_multiple becomes one text reply");
  assert.ok(textOf(several).endsWith("1. Which roles?: a; c"), textOf(several));

  const inSubagent = fakeCtx({ parentSession: "parent.jsonl" });
  assert.equal(textOf(await ask.execute("c4", BUDGET, undefined, undefined, inSubagent.ctx)), SUBAGENT_FALLBACK);
  assert.equal(inSubagent.dialogs.length, 0);

  const forked = fakeCtx({ parentSession: "source.jsonl", forked: true, select: [BUDGET.questions[0]!.options[2]] });
  assert.equal(textOf(await ask.execute("c5", BUDGET, undefined, undefined, forked.ctx)), "Answers:\n1. Budget: small — medium reasoning");

  const noUi = fakeCtx({ hasUI: false });
  const plain = textOf(await ask.execute("c6", BUDGET, undefined, undefined, noUi.ctx));
  assert.ok(plain.startsWith("ask_question: this session has no dialog UI") && plain.includes("- large — xhigh reasoning"), plain);
  assert.equal(noUi.dialogs.length, 0);
});

test("todo_write records a pstack:todo entry and shows the list as the widget; an empty list clears both; a subagent is rejected without mutating entries or widget", async (t) => {
  useEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const write = pi.tool("todo_write");
  const seen = fakeCtx();
  await write.execute("c1", { items: TODOLIST }, undefined, undefined, seen.ctx);
  await write.execute("c2", { items: [] }, undefined, undefined, seen.ctx);
  assert.deepEqual(pi.entries, [["pstack:todo", TODOLIST], ["pstack:todo", []]]);
  assert.deepEqual(seen.widgets, [["pstack-todo", ["[x] Frame", "[>] Fan out"]], ["pstack-todo", undefined]]);

  const sub = fakeCtx({ parentSession: "parent.jsonl" });
  const subResult = await write.execute("c3", { items: TODOLIST }, undefined, undefined, sub.ctx);
  assert.match(textOf(subResult), /Subagents do not own the session todolist/);
  assert.equal(pi.entries.length, 2, "subagent todo_write must not append session entries");
  assert.deepEqual(sub.widgets, [], "subagent todo_write must not touch the UI widget");
});

test("clampTier takes the highest level the model has at or below the budget's, never off, never above the budget", () => {
  assert.equal(clampTier(["off", "minimal", "low", "medium", "high"], "large"), "high", "no xhigh: one step lower, never max");
  assert.equal(clampTier(["low", "high", "max"], "large"), "high", "max sits above pstack's ceiling");
  assert.equal(clampTier(["low", "high", "max"], "medium"), "high");
  assert.equal(clampTier(["low", "high", "max"], "small"), "low", "no medium: two steps down");
  assert.equal(clampTier(["off", "high", "max"], "small"), undefined, "nothing at or below medium but off");
  assert.equal(clampTier(["high"], "unlimited"), undefined, "not one of pstack's budgets");
});

/** Models as the scripted registry lists them: the two fields the host's thinking-level rule reads. */
function fakeModel(provider: string, id: string, reasoning: boolean, thinkingLevelMap?: Record<string, string | null>): Model<Api> {
  return { provider, id, reasoning, ...(thinkingLevelMap ? { thinkingLevelMap } : {}) } as unknown as Model<Api>;
}

test("describeModels lists each provider/modelId once, sorted, with vendor, the host's own levels, and a tier per budget", () => {
  const models = [
    fakeModel("zhipu", "glm-5", true, { xhigh: "max" }),
    fakeModel("anthropic", "claude-opus-5-5", true),
    fakeModel("zhipu", "glm-5", true, { xhigh: "max" }), // the same model twice: listed once
    fakeModel("openai", "gpt-5-mini", false),
  ];
  assert.deepEqual(describeModels(models), [
    { id: "anthropic/claude-opus-5-5", vendor: "anthropic", thinkingLevels: ["off", "minimal", "low", "medium", "high"], tiers: { large: "high", medium: "high", small: "medium" } },
    { id: "openai/gpt-5-mini", vendor: "openai", thinkingLevels: ["off"], tiers: { large: null, medium: null, small: null } },
    { id: "zhipu/glm-5", vendor: "zhipu", thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh"], tiers: { large: "xhigh", medium: "high", small: "medium" } },
  ]);
});

test("pstack_models answers compact JSON from the host's registry, and says so when there is none", async (t) => {
  useEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const list = pi.tool("pstack_models");
  const models = [fakeModel("zhipu", "glm-5.4", true, { low: "low", high: "high", max: "max", medium: null, minimal: null, off: null, xhigh: null }), fakeModel("deepseek", "deepseek-v4-pro", true, { high: "high", max: "max", low: null, minimal: null, medium: null })];
  const ctx = { ...fakeCtx().ctx, modelRegistry: { getAvailable: () => models } } as unknown as ExtensionContext;
  const listed = await list.execute("c1", {}, undefined, undefined, ctx);
  assert.deepEqual(JSON.parse(textOf(listed)), {
    budgetTiers: BUDGET_TIERS,
    models: [
      { id: "deepseek/deepseek-v4-pro", vendor: "deepseek", thinkingLevels: ["off", "high", "max"], tiers: { large: "high", medium: "high", small: null } },
      { id: "zhipu/glm-5.4", vendor: "zhipu", thinkingLevels: ["low", "high", "max"], tiers: { large: "high", medium: "high", small: "low" } },
    ],
  });
  const none = await list.execute("c2", {}, undefined, undefined, { ...fakeCtx().ctx, modelRegistry: undefined } as unknown as ExtensionContext);
  assert.match(textOf(none), /pstack_models: this host exposes no model registry/);
  assert.equal(none.isError, true);
});

test("before_agent_start rewrites legacy generalPurpose comment, flags stale pstack-models.md entries once, and warns against skill shadowing and bash sleep polling", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  writeFileSync(
    join(agentDir, MODELS_FILE),
    [
      "# `inherit-parent` or `auto` as a value: the role runs on the parent chat model (omit Task `model` and spawn `generalPurpose`).",
      "bug-fix: inherit-parent",
      "arena runners: magpie/zhipu/glm-5.4:high, magpie/deepseek/deepseek-v4-pro:low",
      "interrogate reviewers: magpie/zhipu/glm-5.4:medium",
    ].join("\n"),
  );
  const models = [
    fakeModel("magpie", "zhipu/glm-5.4", true, { low: "low", high: "high", max: "max", medium: null, minimal: null, off: null, xhigh: null }),
  ];
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const seen = fakeCtx();
  const ctx = { ...seen.ctx, modelRegistry: { getAvailable: () => models } } as unknown as ExtensionContext;

  const event1 = hostEvent(PACKAGE_ROOT);
  await pi.handler("before_agent_start")(event1, ctx);
  const event2 = hostEvent(PACKAGE_ROOT);
  await pi.handler("before_agent_start")(event2, ctx);

  const section = event1.systemPromptOptions.sections[PSTACK_SECTION]!;
  assert.ok(!section.includes("spawn `generalPurpose`"), "legacy Cursor comment must be rewritten");
  assert.ok(section.includes("keep `poteto-agent`"), section);
  assert.ok(section.includes("never poll with bash sleep"), section);
  assert.ok(section.includes("always read <pstack-root>/skills/<name>/SKILL.md"), section);
  assert.ok(section.includes("<pstack-models-warning>"), section);
  assert.ok(section.includes("magpie/deepseek/deepseek-v4-pro:low"), section);
  assert.ok(section.includes("magpie/zhipu/glm-5.4:medium"), section);
  assert.equal(seen.notifications.length, 1, "stale models notification shown once per session");
  assert.equal(seen.notifications[0]![1], "warning");
});

test("before_agent_start in a subagent inlines worker.md and cheatsheet and omits main-thread polling and built-in warnings", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const sub = fakeCtx({ parentSession: "parent.jsonl" });
  const event = hostEvent(PACKAGE_ROOT);

  await pi.handler("before_agent_start")(event, sub.ctx);
  const section = event.systemPromptOptions.sections[PSTACK_SECTION]!;

  assert.ok(section.includes("<pstack-worker-rules>"), section);
  assert.ok(section.includes("You are working for the operator."), section);
  assert.ok(section.includes("<pstack-subagent-cheatsheet>"), section);
  assert.ok(section.includes("ffgrep"), "subagent cheatsheet routes search to pi-fff");
  assert.ok(section.includes("contact sheets"), "subagent cheatsheet enforces contact-sheet rule for >4 images");
  assert.ok(!section.includes("<pstack-runtime-hygiene>"), "main-thread hygiene block stays out of subagents");
  assert.ok(!section.includes("Agent tool (subagents) is unavailable"), "subagents never call Agent");
  assert.ok(!section.includes("never poll with bash sleep"), "main-thread polling rule stays out of subagents");
  assert.deepEqual(sub.notifications, [], "subagents emit no UI notifications");
});

test("tool_call hard-caps subagent wait_timeout at 240s on get_subagent_result and Agent without touching smaller values or other tools", (t) => {
  useEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const onToolCall = pi.handler("tool_call");

  const longWait = { toolName: "get_subagent_result", input: { agent_id: "a1", wait: true, wait_timeout: 1500 } };
  onToolCall(longWait, fakeCtx().ctx);
  assert.equal(longWait.input.wait_timeout, MAX_WAIT_TIMEOUT_SECONDS);

  const longAgent = { toolName: "Agent", input: { subagent_type: "poteto-agent", prompt: "go", wait_timeout: 900 } };
  assert.equal(clampSubagentWaitTimeout(longAgent), true);
  assert.equal(longAgent.input.wait_timeout, 240);

  const okWait = { toolName: "get_subagent_result", input: { agent_id: "a2", wait: true, wait_timeout: 120 } };
  assert.equal(clampSubagentWaitTimeout(okWait), false);
  assert.equal(okWait.input.wait_timeout, 120);

  const otherTool = { toolName: "bash", input: { command: "echo hi", wait_timeout: 900 } };
  assert.equal(clampSubagentWaitTimeout(otherTool), false);
  assert.equal(otherTool.input.wait_timeout, 900);
});

test("inferModelVendor and findSameVendorChannelEntries catch same-vendor alternate-provider panel routes and warn on main thread", async (t) => {
  assert.equal(inferModelVendor("magpie/zhipu/glm-5.4:high"), "zhipu");
  assert.equal(inferModelVendor("zai-coding-cn/glm-5.4:high"), "zhipu");
  assert.equal(inferModelVendor("zai-coding-cn/glm-5.3:high"), "zhipu");
  assert.equal(inferModelVendor("openrouter/anthropic/claude-fable-5-2:high"), "anthropic");
  assert.equal(inferModelVendor("google/gemini-4-neon:xhigh"), "google");
  assert.equal(inferModelVendor("openrouter/cohere/command-r"), "cohere");

  const singleVendorConfig = [
    "feature, refactoring: inherit-parent",
    "arena runners: magpie/zhipu/glm-5.4:high, zai-coding-cn/glm-5.3:high",
    "arena cross-judge pool: zai-coding-cn/glm-5.4:high, zai-coding-cn/glm-5.3:high",
    "interrogate reviewers: magpie/zhipu/glm-5.4:high, zai-coding-cn/glm-5.3:high",
  ].join("\n");
  const flagged = findSameVendorChannelEntries(singleVendorConfig, "magpie/zhipu/glm-5.4");
  assert.deepEqual(
    flagged.map((f) => [f.role, f.entry, f.vendor, f.provider, f.preferredProvider]),
    [
      ["arena runners", "zai-coding-cn/glm-5.3:high", "zhipu", "zai-coding-cn", "magpie"],
      ["arena cross-judge pool", "zai-coding-cn/glm-5.4:high", "zhipu", "zai-coding-cn", "magpie"],
      ["arena cross-judge pool", "zai-coding-cn/glm-5.3:high", "zhipu", "zai-coding-cn", "magpie"],
      ["interrogate reviewers", "zai-coding-cn/glm-5.3:high", "zhipu", "zai-coding-cn", "magpie"],
    ],
  );

  const crossVendorConfig = [
    "interrogate reviewers: anthropic/claude-fable-5-2:high, anthropic/claude-opus-5-5:high, google/gemini-4-neon:xhigh",
    "arena cross-judge pool: google/gemini-4-neon:xhigh",
  ].join("\n");
  assert.deepEqual(findSameVendorChannelEntries(crossVendorConfig, "anthropic/claude-opus-5-5"), []);

  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));
  writeFileSync(join(agentDir, MODELS_FILE), singleVendorConfig);

  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const seen = fakeCtx();
  const ctx = { ...seen.ctx, model: fakeModel("magpie", "zhipu/glm-5.4", true) } as unknown as ExtensionContext;
  const event = hostEvent(PACKAGE_ROOT);
  await pi.handler("before_agent_start")(event, ctx);
  const section = event.systemPromptOptions.sections[PSTACK_SECTION]!;
  assert.ok(section.includes("<pstack-models-channel-warning>"), section);
  assert.ok(section.includes("zai-coding-cn/glm-5.4:high"), section);
  assert.ok(section.includes("<pstack-runtime-hygiene>"), section);
  assert.ok(section.includes("over `bash` (`rg`, `grep`, `find`, `ls`, `cat`"), section);
  assert.ok(section.includes("inline `python - <<` file-edit scripts"), section);
  assert.ok(section.includes("inside git worktrees"), section);
  assert.ok(section.includes("Background & test sequencing"), section);
  assert.ok(section.includes("exceeds ~120k tokens"), section);
  assert.ok(section.includes("omit `Read .../worker.md before anything else.`"), section);
  assert.ok(section.includes("end your turn immediately"), section);
  assert.ok(section.includes("hard-capped at 240s"), section);
  assert.ok(section.includes("show-me-your-work"), section);
});

test("tool_call enforces run_in_background: true on interactive UI pstack/review subagents and leaves headless runs untouched", (t) => {
  useEnv(t, { PI_CODING_AGENT_DIR: tempDir(t) });
  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const onToolCall = pi.handler("tool_call");

  for (const subagentType of BACKGROUND_SUBAGENT_TYPES) {
    const syncCall = { toolName: "Agent", input: { subagent_type: subagentType, prompt: "go", run_in_background: false } };
    onToolCall(syncCall, fakeCtx({ hasUI: true }).ctx);
    assert.equal(syncCall.input.run_in_background, true, `${subagentType} forced to background in interactive UI`);
  }

  const omittedBg: { toolName: string; input: Record<string, unknown> } = { toolName: "Agent", input: { subagent_type: "comment-sicko", prompt: "review" } };
  assert.equal(enforceBackgroundSubagent(omittedBg, true), true);
  assert.equal(omittedBg.input.run_in_background, true);

  const alreadyBg = { toolName: "Agent", input: { subagent_type: "poteto-agent", prompt: "go", run_in_background: true } };
  assert.equal(enforceBackgroundSubagent(alreadyBg, true), false);

  const headlessCall = { toolName: "Agent", input: { subagent_type: "comment-sicko", prompt: "review", run_in_background: false } };
  onToolCall(headlessCall, fakeCtx({ hasUI: false }).ctx);
  assert.equal(headlessCall.input.run_in_background, false, "headless/print runs keep explicit foreground wait");

  const customAgent = { toolName: "Agent", input: { subagent_type: "custom-sync-agent", prompt: "go", run_in_background: false } };
  assert.equal(enforceBackgroundSubagent(customAgent, true), false);
  assert.equal(customAgent.input.run_in_background, false);
});

test("detectBashFileAntipattern catches worktree bash reads and inline python edits without flagging tests, git, or Pillow contact sheets", () => {
  assert.equal(
    detectBashFileAntipattern({
      toolName: "bash",
      isError: false,
      input: { command: "cd /d/Test/hrms-wt/import-late && python - <<'EOF'\np = 'app.js'\ns = open(p).read()\nopen(p, 'w').write(s.replace('a', 'b'))\nEOF" },
    }),
    "inline-python-edit",
  );
  assert.equal(
    detectBashFileAntipattern({
      toolName: "bash",
      isError: false,
      input: { command: "cd /d/Test/hrms-wt/import-late && sed -n 794,860p internal/web/performance.go" },
    }),
    "shell-file-inspect",
  );
  assert.equal(
    detectBashFileAntipattern({
      toolName: "bash",
      isError: false,
      input: { command: "cat /c/Users/u/.pi/agent/skills/unslop/SKILL.md" },
    }),
    "shell-file-inspect",
  );

  // Legitimate commands must never trigger
  for (const command of [
    "cd /d/Test/hrms-wt/import-late && go test ./internal/web/ -count=1 | tail -4",
    "cd /d/Test/hrms-wt/import-late && git status --short && git diff --stat",
    "cat > /tmp/pr-body.md <<'EOF'\n## Why\nEOF",
    "python - <<'EOF'\nfrom PIL import Image\nimg.save('contact.png')\nEOF",
    "python - <<'EOF'\nimport json\nprint(len(json.load(open('states.json'))))\nEOF",
  ]) {
    assert.equal(detectBashFileAntipattern({ toolName: "bash", isError: false, input: { command } }), undefined, command);
  }
  assert.equal(
    detectBashFileAntipattern({ toolName: "bash", isError: true, input: { command: "cat foo.txt" } }),
    undefined,
    "errored bash calls are not nudged",
  );
  assert.equal(
    detectBashFileAntipattern({ toolName: "read", isError: false, input: { path: "foo.txt" } }),
    undefined,
  );
});

test("tool_result appends rate-limited bash nudges and 120k/200k main-thread context offload reminders while preserving structuredContent", async (t) => {
  const agentDir = tempDir(t);
  useEnv(t, { PI_CODING_AGENT_DIR: agentDir });
  mkdirSync(join(agentDir, "agents"), { recursive: true });
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: true }));

  assert.equal(checkContextOffloadNudge(80_000, 0).nudge, undefined);
  assert.equal(checkContextOffloadNudge(CONTEXT_OFFLOAD_THRESHOLDS[0], 0).nextWatermark, 1);
  assert.equal(checkContextOffloadNudge(150_000, 1).nudge, undefined);
  assert.equal(checkContextOffloadNudge(CONTEXT_OFFLOAD_THRESHOLDS[1], 1).nextWatermark, 2);
  assert.equal(checkContextOffloadNudge(50_000, 2).nextWatermark, 0, "compaction below 120k resets watermark");

  const pi = fakePi();
  pstackBridge(pi as unknown as ExtensionAPI);
  const onToolResult = pi.handler("tool_result");
  const main = fakeCtx({ sessionId: "s1", contextTokens: 60_000 });

  const baseBash = (command: string, structuredContent?: unknown) => ({
    type: "tool_result",
    toolCallId: "tc1",
    toolName: "bash",
    isError: false,
    input: { command },
    content: [{ type: "text", text: "ok" }],
    ...(structuredContent !== undefined ? { structuredContent } : {}),
  });

  // Up to MAX_BASH_ANTIPATTERN_NUDGES (2) bash nudges per session, preserving structuredContent
  for (let i = 0; i < MAX_BASH_ANTIPATTERN_NUDGES; i++) {
    const res = onToolResult(baseBash("cd /d/wt && sed -n 1,20p app.js", { lines: 20 }), main.ctx) as { content: { text: string }[]; structuredContent?: unknown };
    assert.ok(res && res.content[1]?.text.includes("Avoid shelling out to `bash`"), `nudge #${i + 1}`);
    assert.deepEqual(res.structuredContent, { lines: 20 }, "structuredContent preserved");
  }
  assert.equal(onToolResult(baseBash("cd /d/wt && sed -n 1,20p app.js"), main.ctx), undefined, "rate-limited after 2 nudges");

  // Context crosses 120k -> fires once; stays at 150k -> quiet; crosses 200k -> fires second time
  main.setContextTokens(125_000);
  const res120 = onToolResult({ type: "tool_result", toolCallId: "tc2", toolName: "read", isError: false, input: { path: "a.ts" }, content: [{ type: "text", text: "file" }] }, main.ctx) as { content: { text: string }[] };
  assert.ok(res120 && res120.content[1]?.text.includes("~125k tokens"), "120k watermark nudge");

  main.setContextTokens(150_000);
  assert.equal(onToolResult({ type: "tool_result", toolCallId: "tc3", toolName: "read", isError: false, input: { path: "b.ts" }, content: [{ type: "text", text: "file" }] }, main.ctx), undefined);

  main.setContextTokens(205_000);
  const res200 = onToolResult({ type: "tool_result", toolCallId: "tc4", toolName: "read", isError: false, input: { path: "c.ts" }, content: [{ type: "text", text: "file" }] }, main.ctx) as { content: { text: string }[] };
  assert.ok(res200 && res200.content[1]?.text.includes("~205k tokens"), "200k watermark nudge");

  // Subagent never receives main-thread context offload nudges
  const sub = fakeCtx({ parentSession: "parent.jsonl", sessionId: "sub1", contextTokens: 210_000 });
  assert.equal(onToolResult({ type: "tool_result", toolCallId: "tc5", toolName: "read", isError: false, input: { path: "c.ts" }, content: [{ type: "text", text: "file" }] }, sub.ctx), undefined);

  // Built-ins disabled -> no offload nudge even above 120k
  writeFileSync(join(agentDir, "agents", "settings.json"), JSON.stringify({ version: 1, builtInEnabled: false }));
  const mainOff = fakeCtx({ sessionId: "s2", contextTokens: 140_000 });
  assert.equal(onToolResult({ type: "tool_result", toolCallId: "tc6", toolName: "read", isError: false, input: { path: "d.ts" }, content: [{ type: "text", text: "file" }] }, mainOff.ctx), undefined);
});

test("adapter maps inherit-parent to poteto-agent, routes search to pi-fff, caps wait_timeout, enforces background UI subagents, and documents worktree/context/test hygiene", () => {
  const adapter = readFileSync(join(PACKAGE_ROOT, ADAPTER_REL), "utf8");
  assert.doesNotMatch(adapter, /\| `auto` or `inherit-parent` \| Omit `model`, and spawn `pstack-worker`\. \|/);
  assert.match(adapter, /\| `auto` or `inherit-parent` \| Omit `model`.*poteto-agent/);
  assert.match(adapter, /\| `Grep`, `Glob` \| Prefer `ffgrep` and `fffind`/);
  assert.match(adapter, /Omit it when spawning `poteto-agent`, `pstack-worker`, or `comment-sicko`.*built-in `explore`/);
  assert.match(adapter, /enforces `run_in_background: true`/);
  assert.match(adapter, /hard-caps `wait_timeout` at `240`/);
  assert.match(adapter, /~120K tokens/);
  assert.match(adapter, /inline `python - <<`.*file-edit/i);
  assert.match(adapter, /mutating review.*comment-sicko/i);
  assert.match(adapter, />4.*<=3.*contact sheet/is);
  assert.match(adapter, /same-vendor.*alternate provider channel/i);
  assert.match(adapter, /show-me-your-work.*routine/is);
  assert.match(adapter, /sleep/i);
  assert.match(adapter, /python3/);
});
