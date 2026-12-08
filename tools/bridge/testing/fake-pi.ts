/**
 * Test doubles for the bridge entry: a `pi` that records `on(name, handler)`, a `ctx` with the
 * fields the handlers read, and an agent dir in a temp folder — never the real `~/.pi/agent`.
 *
 * The entry reads the agent dir from `PI_CODING_AGENT_DIR` at call time, so a test only has to set
 * that variable ({@link useEnv}) before loading the entry and calling the handler.
 */
import type { TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BeforeAgentStartEvent, ExtensionContext, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";

export type Handler = (event: unknown, ctx: unknown) => unknown;

export interface FakePi {
  /** `[event, handler]` in registration order. */
  registered: [name: string, handler: Handler][];
  /** Records the handler and returns an unsubscribe function, as `ExtensionAPI.on` does. */
  on(name: string, handler: Handler): () => void;
  /** The single handler registered for `name`; throws when there is not exactly one. */
  handler(name: string): Handler;
}

export function fakePi(): FakePi {
  const registered: [string, Handler][] = [];
  return {
    registered,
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

export interface FakeCtx {
  /** The double, typed as the real context for handler calls. */
  ctx: ExtensionContext;
  /** Every `ctx.ui.notify(message, type)` in order. */
  notifications: [message: string, type: string | undefined][];
}

/** A context with `hasUI` (default true), `cwd` and the session directory the host reports (`""` = ephemeral). */
export function fakeCtx(opts: { hasUI?: boolean; cwd?: string; sessionDir?: string } = {}): FakeCtx {
  const notifications: [string, string | undefined][] = [];
  const ctx = {
    hasUI: opts.hasUI ?? true,
    cwd: opts.cwd ?? process.cwd(),
    ui: { notify: (message: string, type?: "info" | "warning" | "error") => void notifications.push([message, type]) },
    sessionManager: { getSessionDir: () => opts.sessionDir ?? "" },
  };
  return { ctx: ctx as unknown as ExtensionContext, notifications };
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
