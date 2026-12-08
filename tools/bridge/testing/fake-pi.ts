/**
 * Test doubles for the bridge entry: a `pi` that records `on(name, handler)`, `registerTool` and
 * `appendEntry`; a `ctx` with the fields the handlers and tools read — scripted dialog answers,
 * widget and notification spies, a session header, a model registry answering `getAvailable()` with
 * the models a test scripts (`models`; `noRegistry` for a host that exposes none) — and an agent
 * dir in a temp folder, never the real `~/.pi/agent`.
 *
 * The entry reads the agent dir from `PI_CODING_AGENT_DIR` at call time, so a test only has to set
 * that variable ({@link useEnv}) before loading the entry and calling the handler.
 *
 * Tools are reached as the model reaches them: {@link runTool} calls the registered `execute` with
 * a `ctx` from {@link fakeCtx}, and {@link textOf} reads the model-facing text.
 */
import type { TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentToolResult, BeforeAgentStartEvent, ExtensionContext, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

export type Handler = (event: unknown, ctx: unknown) => unknown;

/** A registered tool as a test calls it: `execute` takes any arguments, as the host would pass them. */
export interface FakeTool {
  name: string;
  label: string;
  description: string;
  /** The parameter schema as registered (a JSON-schema object). */
  parameters: object;
  executionMode?: string;
  execute(toolCallId: string, params: never, signal: AbortSignal | undefined, onUpdate: never, ctx: never): Promise<AgentToolResult<unknown>>;
}

export interface FakePi {
  /** `[event, handler]` in registration order. */
  registered: [name: string, handler: Handler][];
  /** `registerTool` calls in order. */
  tools: FakeTool[];
  /** `appendEntry(customType, data)` calls in order. */
  entries: [customType: string, data: unknown][];
  /** Records the handler and returns an unsubscribe function, as `ExtensionAPI.on` does. */
  on(name: string, handler: Handler): () => void;
  /** The single handler registered for `name`; throws when there is not exactly one. */
  handler(name: string): Handler;
  /** Records the tool, as `ExtensionAPI.registerTool` does. */
  registerTool(tool: FakeTool): void;
  /** The single tool registered under `name`; throws when there is not exactly one. */
  tool(name: string): FakeTool;
  /** Records the entry, as `ExtensionAPI.appendEntry` does. */
  appendEntry(customType: string, data?: unknown): void;
}

export function fakePi(): FakePi {
  const registered: [string, Handler][] = [];
  const tools: FakeTool[] = [];
  const entries: [string, unknown][] = [];
  return {
    registered,
    tools,
    entries,
    registerTool(tool) {
      tools.push(tool);
    },
    tool(name) {
      const found = tools.filter((tool) => tool.name === name);
      if (found.length !== 1) throw new Error(`expected exactly one "${name}" tool, found ${found.length}`);
      return found[0]!;
    },
    appendEntry(customType, data) {
      entries.push([customType, data]);
    },
    on(name, handler) {
      registered.push([name, handler]);
      return () => {
        const i = registered.findIndex(([n, h]) => n === name && h === handler);
        if (i >= 0) registered.splice(i, 1);
      };
    },
    handler(name) {
      const handlers = registered.filter(([n]) => n === name).map(([, h]) => h);
      if (handlers.length !== 1) throw new Error(`expected exactly one "${name}" handler, found ${handlers.length}`);
      return handlers[0]!;
    },
  };
}

/** `before_agent_start` event as the host builds it: options normalized, every collection complete. */
export function hostEvent(cwd: string): BeforeAgentStartEvent {
  return {
    type: "before_agent_start",
    messageType: "user",
    prompt: "go",
    systemPrompt: "BASE PROMPT",
    systemPromptOptions: hostOptions(cwd),
  };
}

export function hostOptions(cwd: string): NormalizedBuildSystemPromptOptions {
  return {
    selectedTools: ["read", "bash"],
    hiddenTools: [],
    toolSnippets: { read: "Read files", bash: "Run shell commands" },
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "",
    sections: {},
    contextFiles: [],
    skills: [],
    cwd,
  };
}

/** A model as the scripted registry lists it: the two fields the host's thinking-level rule reads (`pi-ai` `getSupportedThinkingLevels`). */
export interface FakeModel {
  provider: string;
  id: string;
  reasoning: boolean;
  /** Maps pi levels to provider values; `null` marks a level unsupported, a missing `xhigh`/`max` means unsupported too. */
  thinkingLevelMap?: Record<string, string | null>;
}

/** One dialog as the host shows it: a `select` with its options, or an `input` with its placeholder. */
export interface FakeDialog {
  method: "select" | "input";
  title: string;
  options?: string[];
  placeholder?: string;
  /** The `AbortSignal` the bridge handed the dialog, when it handed one. */
  signal?: AbortSignal;
}

export interface FakeCtxOptions {
  hasUI?: boolean;
  cwd?: string;
  sessionDir?: string;
  /**
   * The parent's session file, as a child session's header records it. By default the session is then a
   * pi-web subagent's — the header plus the `pi-web:subagent` entry pi-web writes first. `forked: true`
   * is a user's fork of a session: the same header, and no marker.
   */
  parentSession?: string;
  forked?: boolean;
  /** What the user picks, per `ui.select` call in order; a dismissed dialog when the list runs out. */
  select?: (string | undefined)[];
  /** What the user types, per `ui.input` call in order; a dismissed dialog when the list runs out. */
  input?: (string | undefined)[];
  /** What `ctx.modelRegistry.getAvailable()` answers: the host's list of the models with working credentials. */
  models?: FakeModel[];
  /** A host too old to expose a model registry to extensions: `ctx.modelRegistry` is absent altogether. */
  noRegistry?: boolean;
}

export interface FakeCtx {
  /** Every `modelRegistry` call the tools made, by method name. */
  registryCalls: string[];
  /** The double, typed as the real context for handler calls. */
  ctx: ExtensionContext;
  /** Every `ctx.ui.notify(message, type)` in order. */
  notifications: [message: string, type: string | undefined][];
  /** Every dialog in order. */
  dialogs: FakeDialog[];
  /** Every `ctx.ui.setWidget(key, lines)` in order. */
  widgets: [key: string, lines: string[] | undefined][];
}

/** A context with `hasUI` (default true), `cwd`, the session directory the host reports (`""` = ephemeral) and scripted dialogs. */
export function fakeCtx(opts: FakeCtxOptions = {}): FakeCtx {
  const notifications: [string, string | undefined][] = [];
  const dialogs: FakeDialog[] = [];
  const widgets: [string, string[] | undefined][] = [];
  const picks = [...(opts.select ?? [])];
  const typed = [...(opts.input ?? [])];
  const registryCalls: string[] = [];
  const cwd = opts.cwd ?? process.cwd();
  const ctx = {
    hasUI: opts.hasUI ?? true,
    cwd,
    // Only credentialed models are "available"; `getAll` is there to prove a tool does not read it.
    ...(opts.noRegistry
      ? {}
      : {
          modelRegistry: {
            getAvailable: () => {
              registryCalls.push("getAvailable");
              return [...(opts.models ?? [])];
            },
            getAll: () => {
              registryCalls.push("getAll");
              return [...(opts.models ?? []), { provider: "openai", id: "gpt-never-credentialed", reasoning: true }];
            },
          },
        }),
    ui: {
      notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push([message, type]),
      select: async (title: string, options: string[], opts?: { signal?: AbortSignal }) => {
        dialogs.push({ method: "select", title, options: [...options], ...(opts?.signal ? { signal: opts.signal } : {}) });
        return picks.length > 0 ? picks.shift() : undefined;
      },
      input: async (title: string, placeholder?: string, opts?: { signal?: AbortSignal }) => {
        dialogs.push({ method: "input", title, placeholder, ...(opts?.signal ? { signal: opts.signal } : {}) });
        return typed.length > 0 ? typed.shift() : undefined;
      },
      setWidget: (key: string, lines: string[] | undefined) => void widgets.push([key, lines === undefined ? undefined : [...lines]]),
    },
    sessionManager: {
      getSessionDir: () => opts.sessionDir ?? "",
      // As the host's: `null` for a top-level session, the child's header when it has a parent.
      getHeader: () =>
        opts.parentSession
          ? { type: "session", version: 3, id: "child-session", timestamp: "2026-01-01T00:00:00.000Z", cwd, parentSession: opts.parentSession }
          : null,
      // What pi-web writes first into a subagent session; a fork has no such entry.
      getEntries: () =>
        opts.parentSession && !opts.forked
          ? [
              {
                type: "custom",
                id: "entry-1",
                parentId: null,
                timestamp: "2026-01-01T00:00:00.000Z",
                customType: "pi-web:subagent",
                data: { version: 1, parentSessionId: "parent-session", parentSessionPath: opts.parentSession, profile: "poteto-agent", task: "do it" },
              },
            ]
          : [],
    },
  };
  return { ctx: ctx as unknown as ExtensionContext, notifications, dialogs, widgets, registryCalls };
}

/** Call a registered tool the way the host does; `ctx` is a {@link fakeCtx} double. */
export async function runTool(pi: FakePi, name: string, params: unknown, ctx: unknown, signal?: AbortSignal): Promise<AgentToolResult<unknown>> {
  return pi.tool(name).execute("call-1", params as never, signal, undefined as never, ctx as never);
}

/** The model-facing text of a tool result. */
export function textOf(result: AgentToolResult<unknown>): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

/** A fresh temp directory standing in for the agent dir; removed after the test. */
export function tempAgentDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-agent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Set environment variables for one test (`undefined` unsets); the previous values are restored after it. */
export function useEnv(t: TestContext, vars: Record<string, string | undefined>): void {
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

/** Forward slashes, for comparing Windows paths with what the prompt carries. */
export function slashes(p: string): string {
  return p.replace(/\\/g, "/");
}
