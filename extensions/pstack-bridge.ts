/**
 * pstack-bridge — the single Pi extension bridging pi-agent-electron and vendored pstack skills.
 * Public SDK API only; runtime imports are host-provided peers (`typebox`, `@earendil-works/pi-ai`).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolResult, BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI, ExtensionContext, ExtensionToolContext, NormalizedBuildSystemPromptOptions, ToolCallEvent, ToolDefinition, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import { Type } from "typebox";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";

// ---- Where things live -------------------------------------------------------------------------------------

/** `sections` key the host wraps as `<pstack>…</pstack>` (it accepts `^[a-z][a-z0-9_-]*$`). */
export const PSTACK_SECTION = "pstack";
/** The vendored upstream, under the package root: `skills/` and `docs/` — what the adapter's `<pstack>` means. */
export const PSTACK_REL = "vendor/pstack";
/** The adapter, under the package root. */
export const ADAPTER_REL = "docs/harness/pi-electron.md";
export const WORKER_REL = "vendor/pstack/skills/poteto-mode/worker.md";
export const PROFILE_REV_KEY = "pistack_profile_rev";
/** The script that turns the built-ins on, under the package root. */
export const ENABLE_BUILTINS_REL = "scripts/enable-builtins.mjs";
/** File `setup-pstack` writes (`<agentDir>/pstack-models.md`): the adapter's counterpart of `pstack-models.mdc`. */
export const MODELS_FILE = "pstack-models.md";
/** The host's subagent settings, relative to the agent dir; `builtInEnabled` lives there. */
export const SUBAGENT_SETTINGS_REL = "agents/settings.json";
/** The three Profiles the package ships in `<packageRoot>/agents/`. */
export const PROFILE_FILES = ["poteto-agent.md", "comment-sicko.md", "pstack-worker.md"] as const;
/** Hard upper bound (seconds) enforced on subagent `wait_timeout` tool arguments so waits stay inside KV cache TTL. */
export const MAX_WAIT_TIMEOUT_SECONDS = 240;
/** Subagent profiles that must run in the background during interactive UI sessions. */
export const BACKGROUND_SUBAGENT_TYPES = new Set(["poteto-agent", "pstack-worker", "comment-sicko", "explore"]);
/** Main-thread context token watermarks that emit a one-time, KV-cache-safe offload reminder via `tool_result`. */
export const CONTEXT_OFFLOAD_THRESHOLDS = [120_000, 200_000] as const;
/** Maximum per-session `tool_result` nudges for bash file-inspection/inline-python-edit anti-patterns. */
export const MAX_BASH_ANTIPATTERN_NUDGES = 2;
const WAIT_TIMEOUT_TOOLS = new Set(["get_subagent_result", "Agent"]);
const PANEL_ROLES = new Set(["arena runners", "arena cross-judge pool", "interrogate reviewers"]);
export const PSTACK_CORE_SKILLS = [
  "tdd",
  "architect",
  "no-comments",
  "no-prose",
  "unslop",
  "technical-writing",
  "interrogate",
  "arena",
  "swarm",
  "why",
  "how",
  "teach",
  "recall",
  "reflect",
  "reframe",
  "sharpen",
  "blast-radius",
  "figure-it-out",
  "show-me-your-work",
  "typescript-best-practices",
] as const;

/** The package root from the entry module's URL: the entry is `<packageRoot>/extensions/pstack-bridge.ts`. */
export function packageRootFromModuleUrl(url: string): string {
  return dirname(dirname(fileURLToPath(url)));
}

/**
 * The agent dir by the host's own rule (`getAgentDir()`): `PI_CODING_AGENT_DIR` — set by
 * `--agent-dir` — else `~/.pi/agent`; `~` is expanded, and on Windows a Git-Bash drive path
 * (`/d/scratch`) and a `file://` URL are accepted, as the host accepts them. No SDK accessor
 * exists, so read the variable, and per call: the host sets it after modules load.
 */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const fromEnv = env.PI_CODING_AGENT_DIR;
  if (!fromEnv) return join(home, ".pi", "agent");
  if (fromEnv === "~") return home;
  if (fromEnv.startsWith("~/") || (process.platform === "win32" && fromEnv.startsWith("~\\"))) return join(home, fromEnv.slice(2));
  const drive = process.platform === "win32" ? /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(fromEnv) : null;
  if (drive) return `${drive[1]!.toUpperCase()}:\\${drive[2]?.replaceAll("/", "\\") ?? ""}`;
  if (/^file:\/\//.test(fromEnv)) return fileURLToPath(fromEnv);
  return fromEnv;
}

/**
 * The cwd's default sessions directory, `<agentDir>/sessions/--<cwd>--`, with the host's slug rule:
 * drop the leading separator, then `/`, `\` and `:` become `-` (`D:\proj` → `--D--proj--`).
 * Only for a session that reports no directory; creates nothing.
 */
export function defaultSessionDir(cwd: string, agentDir: string): string {
  const slug = resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
  return join(resolve(agentDir), "sessions", `--${slug}--`);
}

/** Forward slashes on every platform, as the model should copy a path. */
export function toSlashPath(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Self-closing tag. Only `"` needs escaping; `&` and `<` stay literal so the model copies the path verbatim. */
function tag(name: string, path: string): string {
  return `<${name} path="${toSlashPath(path).replaceAll('"', "&quot;")}"/>`;
}

// ---- System-prompt injection --------------------------------------------------------------------------------

export interface InjectionInput {
  agentDir: string;
  /** The package root: `packageRootFromModuleUrl(import.meta.url)` of the entry. */
  packageRoot: string;
  /** Directory this session's files go to — `ctx.sessionManager.getSessionDir()` when it has one. */
  sessionDir: string;
  /** Whether the host's `Agent` tool is on (`<agentDir>/agents/settings.json`). */
  builtInEnabled: boolean;
  isSubagent?: boolean;
  availableModels?: readonly Model<Api>[];
  /** Active parent session model as `<provider>/<modelId>`, when known. */
  currentModelId?: string;
}

export interface StaleModelEntry {
  role: string;
  entry: string;
  reason: "missing-model" | "unsupported-level";
}

export interface SameVendorChannelEntry {
  role: string;
  entry: string;
  vendor: string;
  provider: string;
  preferredProvider: string;
}

const LEGACY_INHERIT_COMMENT_RE = /\(omit Task `?model`? and spawn `?generalPurpose`?\)/g;
const UPDATED_INHERIT_COMMENT = "(omit Agent `model`; keep `poteto-agent` for poteto-mode delegates)";

export function rewriteLegacyInheritComment(content: string): string {
  return content.replace(LEGACY_INHERIT_COMMENT_RE, UPDATED_INHERIT_COMMENT);
}

/**
 * Clamp `wait_timeout` in place on `get_subagent_result` / `Agent` tool calls to {@link MAX_WAIT_TIMEOUT_SECONDS}.
 * Returns `true` when an out-of-range timeout was clamped.
 */
export function clampSubagentWaitTimeout(event: Pick<ToolCallEvent, "toolName" | "input">): boolean {
  if (!WAIT_TIMEOUT_TOOLS.has(event.toolName)) return false;
  if (typeof event.input !== "object" || event.input === null) return false;
  const input = event.input as Record<string, unknown>;
  if (typeof input.wait_timeout === "number" && input.wait_timeout > MAX_WAIT_TIMEOUT_SECONDS) {
    input.wait_timeout = MAX_WAIT_TIMEOUT_SECONDS;
    return true;
  }
  return false;
}

/**
 * Enforce `run_in_background: true` in place on interactive UI `Agent` calls for known pstack/review subagent types.
 * Leaves headless/print runs (`hasUI === false`) untouched so non-UI runs do not wait on UI push notifications.
 */
export function enforceBackgroundSubagent(event: Pick<ToolCallEvent, "toolName" | "input">, hasUI: boolean): boolean {
  if (!hasUI || event.toolName !== "Agent") return false;
  if (typeof event.input !== "object" || event.input === null) return false;
  const input = event.input as Record<string, unknown>;
  const subagentType = typeof input.subagent_type === "string" ? input.subagent_type.trim() : "";
  if (!BACKGROUND_SUBAGENT_TYPES.has(subagentType)) return false;
  if (input.run_in_background === true) return false;
  input.run_in_background = true;
  return true;
}

export type BashFileAntipattern = "inline-python-edit" | "shell-file-inspect";

const LEADING_CD_RE = /^\s*cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)\s*/;
const SHELL_INSPECT_START_RE = /^(?:sed\s+-n\b|grep\b|rg\b|cat\b|head\b|tail\b|ls\b|find\b)/;
const NON_INSPECT_CMD_RE = /\b(?:git|gh|go\s+(?:test|vet|build|run|mod|env|fmt)|gofmt|npm|npx|node|python3?|pytest|cargo|make|docker|rm|mv|cp|mkdir|touch)\b/;
const INLINE_PYTHON_RE = /\bpython3?\b[\s\S]*(?:<<|\s-c\b)/;
const PYTHON_FILE_WRITE_RE = /\.write(?:_text)?\s*\(/;
const PYTHON_IMAGE_OR_DATA_RE = /\b(?:PIL|Image|ImageDraw|contact[_-]?sheet|matplotlib|openpyxl|pandas|xlsx)\b/i;

/**
 * Detect high-signal bash file-inspection or inline-python file-editing anti-patterns on a completed `bash` tool result.
 * Pure read/search shell invocations and inline python heredoc edits should use native `read`/`edit`/`write`/`grep`/`find`
 * (or `ffgrep`/`fffind`) with absolute paths, including inside manual git worktrees.
 */
export function detectBashFileAntipattern(
  event: Pick<ToolResultEvent, "toolName" | "input" | "isError" | "parentToolCallId">,
): BashFileAntipattern | undefined {
  if (event.toolName !== "bash" || event.isError || event.parentToolCallId !== undefined) return undefined;
  const command = typeof event.input?.command === "string" ? event.input.command : "";
  if (!command.trim()) return undefined;
  if (INLINE_PYTHON_RE.test(command) && PYTHON_FILE_WRITE_RE.test(command) && !PYTHON_IMAGE_OR_DATA_RE.test(command)) {
    return "inline-python-edit";
  }
  const stripped = command.replace(LEADING_CD_RE, "");
  if (SHELL_INSPECT_START_RE.test(stripped) && !stripped.includes(">") && !NON_INSPECT_CMD_RE.test(stripped)) {
    return "shell-file-inspect";
  }
  return undefined;
}

export function formatBashAntipatternNudge(kind: BashFileAntipattern): string {
  if (kind === "inline-python-edit") {
    return "[pistack] Avoid inline `python` scripts to edit source/test/doc files — use `edit` or `write` directly with absolute paths (works inside git worktrees too).";
  }
  return "[pistack] Avoid shelling out to `bash` (`sed`, `grep`, `cat`, `head`, `tail`, `ls`) for routine file inspection — use `ffgrep`/`fffind`, or built-in `read`/`grep`/`find` with absolute paths (works inside git worktrees too), and batch read-only calls in parallel.";
}

/**
 * Evaluate main-thread context usage against {@link CONTEXT_OFFLOAD_THRESHOLDS}.
 * Automatically resets the watermark back to `0` after compaction drops tokens below the first threshold.
 */
export function checkContextOffloadNudge(
  tokens: number | null | undefined,
  watermarkIndex: number,
): { nudge?: string; nextWatermark: number } {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return { nextWatermark: watermarkIndex };
  if (tokens < CONTEXT_OFFLOAD_THRESHOLDS[0]) return { nextWatermark: 0 };
  let matched = -1;
  for (let i = 0; i < CONTEXT_OFFLOAD_THRESHOLDS.length; i++) {
    if (tokens >= CONTEXT_OFFLOAD_THRESHOLDS[i]!) matched = i;
  }
  if (matched < watermarkIndex) return { nextWatermark: watermarkIndex };
  const k = Math.round(tokens / 1000);
  return {
    nextWatermark: matched + 1,
    nudge:
      `[pistack] Main-thread context is ~${k}k tokens. Offload upcoming bulk edits, multi-run probes, or long test/E2E suites to a fresh background subagent ` +
      "(pass the manual worktree's absolute path in the brief when applicable) to avoid high per-turn prompt costs.",
  };
}

const VENDOR_LEAF_PATTERNS: readonly [RegExp, string][] = [
  [/^claude(?:[-_]|$)/, "anthropic"],
  [/^gemini(?:[-_]|$)/, "google"],
  [/^(?:gpt|o1|o3|o4|codex|chatgpt)(?:[-_]|$)/, "openai"],
  [/^(?:glm|chatglm)(?:[-_]|$)/, "zhipu"],
  [/^deepseek(?:[-_]|$)/, "deepseek"],
  [/^qwen(?:[-_.]|\d|$)/, "alibaba"],
  [/^(?:kimi|moonshot)(?:[-_]|$)/, "moonshot"],
  [/^minimax(?:[-_]|$)/, "minimax"],
  [/^grok(?:[-_]|$)/, "xai"],
  [/^llama(?:[-_.]|\d|$)/, "meta"],
  [/^(?:mistral|mixtral|codestral)(?:[-_]|$)/, "mistral"],
];

function stripThinkingSuffix(modelSpec: string): string {
  const trimmed = modelSpec.trim();
  const lastSlash = trimmed.lastIndexOf("/");
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon > lastSlash) {
    const suffix = trimmed.slice(lastColon + 1).toLowerCase();
    if (THINKING_LADDER.includes(suffix)) return trimmed.slice(0, lastColon);
  }
  return trimmed;
}

/**
 * Infer the underlying model vendor (e.g. `zhipu`, `anthropic`, `google`) from `<provider>/<modelId>[:<thinking>]`,
 * distinguishing the model's origin from the API gateway/channel (`magpie/zhipu/glm-5.4` and `zai-coding-cn/glm-5.4`
 * both resolve to `zhipu`).
 */
export function inferModelVendor(modelSpec: string): string {
  const key = stripThinkingSuffix(modelSpec);
  const parts = key.split("/").filter(Boolean);
  const leaf = (parts[parts.length - 1] ?? key).toLowerCase();
  for (const [pattern, vendor] of VENDOR_LEAF_PATTERNS) {
    if (pattern.test(leaf)) return vendor;
  }
  if (parts.length >= 3) return parts[1]!.toLowerCase();
  return (parts[0] ?? key).toLowerCase();
}

function splitProvider(modelSpec: string): string | undefined {
  const key = stripThinkingSuffix(modelSpec);
  const slash = key.indexOf("/");
  return slash > 0 ? key.slice(0, slash) : undefined;
}

/**
 * Find panel/review entries in `pstack-models.md` that route the same underlying model vendor through an alternate
 * provider channel (relative to `currentModelId` or an earlier entry on the same panel line).
 */
export function findSameVendorChannelEntries(modelsContent: string, currentModelId?: string): SameVendorChannelEntry[] {
  const parentProvider = currentModelId ? splitProvider(currentModelId) : undefined;
  const parentVendor = currentModelId && parentProvider ? inferModelVendor(currentModelId) : undefined;
  const flagged: SameVendorChannelEntry[] = [];
  for (const rawLine of modelsContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const role = line.slice(0, colon).trim();
    if (!PANEL_ROLES.has(role)) continue;
    const value = line.slice(colon + 1).trim();
    if (!value) continue;
    const seenVendorProvider = new Map<string, string>();
    if (parentVendor && parentProvider) seenVendorProvider.set(parentVendor, parentProvider);
    for (const part of value.split(",")) {
      const entry = part.trim();
      if (!entry || entry === "inherit-parent" || entry === "auto") continue;
      const provider = splitProvider(entry);
      if (!provider) continue;
      const vendor = inferModelVendor(entry);
      const preferredProvider = seenVendorProvider.get(vendor);
      if (preferredProvider === undefined) {
        seenVendorProvider.set(vendor, provider);
      } else if (preferredProvider !== provider) {
        flagged.push({ role, entry, vendor, provider, preferredProvider });
      }
    }
  }
  return flagged;
}

function formatSameVendorSummary(entries: readonly SameVendorChannelEntry[]): string {
  return entries.map((item) => `${item.role}: ${item.entry} (${item.vendor} via ${item.provider} vs ${item.preferredProvider})`).join("; ");
}

export function findStaleModelEntries(modelsContent: string, available: readonly Model<Api>[]): StaleModelEntry[] {
  const levelsById = new Map<string, string[]>();
  for (const model of available) {
    levelsById.set(`${model.provider}/${model.id}`, getSupportedThinkingLevels(model));
  }
  const stale: StaleModelEntry[] = [];
  for (const rawLine of modelsContent.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const role = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!value) continue;
    for (const part of value.split(",")) {
      const entry = part.trim();
      if (!entry || entry === "inherit-parent" || entry === "auto") continue;
      if (levelsById.has(entry)) continue;
      const lastColon = entry.lastIndexOf(":");
      if (lastColon > 0) {
        const modelKey = entry.slice(0, lastColon);
        const level = entry.slice(lastColon + 1);
        const supported = levelsById.get(modelKey);
        if (supported !== undefined) {
          if (!supported.includes(level)) stale.push({ role, entry, reason: "unsupported-level" });
          continue;
        }
      }
      stale.push({ role, entry, reason: "missing-model" });
    }
  }
  return stale;
}

function formatStaleModelsSummary(stale: readonly StaleModelEntry[]): string {
  return stale.map((item) => `${item.entry} (${item.reason})`).join(", ");
}

/** What the prompt says while the `Agent` tool is missing, so no skill waits for a delegate that cannot run. */
export function disabledPromptLine(packageRoot: string, agentDir: string): string {
  const script = toSlashPath(join(packageRoot, ENABLE_BUILTINS_REL));
  const settings = toSlashPath(join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/")));
  return (
    "pstack: the Agent tool (subagents) is unavailable because Pi's built-in subagents are disabled. Do not call Agent; " +
    `run delegated steps in the main thread. To enable it, the user runs \`node "${script}"\` (it merge-writes "builtInEnabled": true ` +
    `into ${settings}; the tool appears in the next session).`
  );
}

/** What the user sees: the tool is off, and the command that turns it on. */
export function disabledWarning(packageRoot: string): string {
  return (
    "pistack: the Agent tool is off — Pi's built-in subagents are disabled, so pstack skills cannot delegate. " +
    `To enable: run \`node "${toSlashPath(join(packageRoot, ENABLE_BUILTINS_REL))}"\` in a shell, then start a new session.`
  );
}

function readModelsFile(agentDir: string): string | undefined {
  const models = join(agentDir, MODELS_FILE);
  if (!existsSync(models)) return undefined;
  const content = readFileSync(models, "utf8").trim();
  return content ? rewriteLegacyInheritComment(content) : undefined;
}

export function buildInjectionBlocks(input: InjectionInput): string[] {
  const blocks: string[] = [
    "pstack is installed as a Pi package, and its skills are written for Cursor: `Task`, `AskQuestion`, subagent fields, model slugs and paths. " +
      `Before you follow a skill under ${tag("pstack-root", join(input.packageRoot, PSTACK_REL))}, read ${tag("pstack-adapter", join(input.packageRoot, ADAPTER_REL))} ` +
      'once per session and map each Cursor name with its tables; where a skill says "the Claude Code adapter", it means that file.',
    `For pstack skills (${PSTACK_CORE_SKILLS.join(", ")}, and the 24 principle-* skills), always read <pstack-root>/skills/<name>/SKILL.md rather than ~/.pi/agent/skills/ or ~/.agents/skills/ (except project-local verify-* skills).`,
  ];
  if (input.isSubagent) {
    const workerPath = join(input.packageRoot, WORKER_REL);
    if (existsSync(workerPath)) {
      const workerContent = readFileSync(workerPath, "utf8").trim();
      if (workerContent) blocks.push(`<pstack-worker-rules>\n${workerContent}\n</pstack-worker-rules>`);
    }
    blocks.push(
      "<pstack-subagent-cheatsheet>\n" +
        "- worker.md is already inlined above; skip reading worker.md and read <pstack-adapter> only if you need a specific mapping table.\n" +
        "- Agent, ask_question, todo_write, and pstack_models are unavailable or forbidden in subagents; decide autonomously and report your choices.\n" +
        "- Prefer `ffgrep`/`fffind` (`pi-fff`), or built-in `grep`/`find`/`read`/`edit`/`write` (all accept absolute paths, including inside git worktrees), over `bash` (`rg`, `grep`, `find`, `ls`, `cat`, `sed`) or inline `python - <<` file-edit scripts; batch independent read-only calls in parallel.\n" +
        "- Never `read` >4 screenshots/images individually: when inspecting >4 images (`.png`/`.jpg`/`.webp`), first stitch them with `python` (Pillow) into <=3 labeled contact sheets and read those instead.\n" +
        "- On native Windows Git Bash, run `python` instead of `python3`.\n" +
        "</pstack-subagent-cheatsheet>",
    );
  } else {
    blocks.push(
      `After Agent(run_in_background: true), end your turn immediately to wait for pi-web:subagent-notification (zero-cost push). ` +
        `Treat get_subagent_result as a fallback only (status check, missed push, or headless runs); ` +
        `wait_timeout is hard-capped at ${MAX_WAIT_TIMEOUT_SECONDS}s (never wait >${MAX_WAIT_TIMEOUT_SECONDS}s, and never poll with bash sleep loops). ` +
        `If a wait times out, inspect status/progress or stop_subagent instead of chaining repeated long waits.`,
    );
    blocks.push(
      "<pstack-runtime-hygiene>\n" +
        "- Search & edits: override generic bash file-op hints — prefer `ffgrep`/`fffind` (`pi-fff`), or built-in `grep`/`find`/`read`/`edit`/`write` (all accept absolute paths, including inside git worktrees), over `bash` (`rg`, `grep`, `find`, `ls`, `cat`, `head`, `tail`, `sed`) or inline `python - <<` file-edit scripts; batch independent read-only calls in parallel instead of serial single-tool turns.\n" +
        "- Background & test sequencing: always spawn `Agent` subagents (`poteto-agent`, `pstack-worker`, `comment-sicko`, `explore`) with `run_in_background: true` (interactive UI enforces background execution); do non-conflicting prep in parallel or end your turn immediately for zero-cost push. Avoid running slow (>60s) full unit/E2E suites right before a mutating review (`comment-sicko` or fix round) that will force a full rerun — run fast targeted checks before review and the full suite once on the final diff.\n" +
        "- Context budget: once an initial phase completes and main-thread context exceeds ~120k tokens, offload upcoming bulk edits, multi-run probes, or long test/E2E suites to a fresh background subagent (pass the manual worktree's absolute path in the brief when applicable) instead of grinding 50+ turns at 200k–300k context.\n" +
        "- Subagent kickoffs: omit `Read .../worker.md before anything else.` when spawning `poteto-agent`, `pstack-worker`, or `comment-sicko` (already inlined by this bridge); keep that first line only for built-in `explore`.\n" +
        "- Screenshots: never `read` (or ask a subagent to `read`) >4 screenshots/images one by one; stitch >4 images with `python` (Pillow) into <=3 labeled contact sheets first.\n" +
        "- Audit scope: skip `show-me-your-work` decision logs and two-pass transcript audits on routine interactive PRs; reserve them for explicit `/skill:show-me-your-work`, high-risk changes, or long/unattended runs (`autonomous-run`, `autopilot-full`, `hillclimb`).\n" +
        "</pstack-runtime-hygiene>",
    );
  }
  const modelsContent = readModelsFile(input.agentDir);
  if (modelsContent) {
    blocks.push(`<pstack-models>\n${modelsContent}\n</pstack-models>`);
    if (!input.isSubagent && input.availableModels && input.availableModels.length > 0) {
      const stale = findStaleModelEntries(modelsContent, input.availableModels);
      if (stale.length > 0) {
        blocks.push(`<pstack-models-warning>Stale entries in ${MODELS_FILE}: ${formatStaleModelsSummary(stale)}. Run /skill:setup-pstack to refresh.</pstack-models-warning>`);
      }
    }
    if (!input.isSubagent) {
      const sameVendorChannels = findSameVendorChannelEntries(modelsContent, input.currentModelId);
      if (sameVendorChannels.length > 0) {
        blocks.push(
          `<pstack-models-channel-warning>Same-vendor alternate-provider panel entries in ${MODELS_FILE}: ${formatSameVendorSummary(sameVendorChannels)}. ` +
            "Alternate channels for the same model vendor add no cross-vendor diversity and may hit low-throughput endpoints; omit `model` (inherit the parent channel) for same-vendor reviews when no other vendor is available, and run /skill:setup-pstack to clean up panel roles.</pstack-models-channel-warning>",
        );
      }
    }
  }
  blocks.push(tag("pstack-session-dir", input.sessionDir));
  if (!input.isSubagent && !input.builtInEnabled) blocks.push(disabledPromptLine(input.packageRoot, input.agentDir));
  return blocks;
}

/**
 * Put `blocks` into `event.systemPromptOptions.sections[PSTACK_SECTION]`, replacing that section's
 * previous content. Returns nothing while the prompt is still built from its sections. Once an
 * earlier handler has replaced the whole prompt, the SDK sends that text and none of the sections,
 * so the result then carries it with the section appended, for the handler to return.
 */
export function applyBeforeAgentStart(event: Pick<BeforeAgentStartEvent, "systemPromptOptions">, blocks: readonly string[]): BeforeAgentStartEventResult | undefined {
  if (blocks.length === 0) return undefined;
  const options: NormalizedBuildSystemPromptOptions = event.systemPromptOptions;
  const content = blocks.join("\n");
  options.sections[PSTACK_SECTION] = content;
  if (options.forceSystemPrompt === undefined) return undefined;
  return { systemPrompt: `${options.forceSystemPrompt}\n\n<${PSTACK_SECTION}>\n${content}\n</${PSTACK_SECTION}>` };
}

/** `true` only when `<agentDir>/agents/settings.json` says `"builtInEnabled": true`; missing or unparsable means off. */
export function readBuiltInEnabled(agentDir: string): boolean {
  const file = join(agentDir, ...SUBAGENT_SETTINGS_REL.split("/"));
  if (!existsSync(file)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  return typeof parsed === "object" && parsed !== null && (parsed as { builtInEnabled?: unknown }).builtInEnabled === true;
}

/** With built-ins off and a UI that shows notifications, tell the user how to enable them. Returns whether one was shown. */
export function notifyIfDisabled(ctx: Pick<ExtensionContext, "hasUI" | "ui">, builtInEnabled: boolean, packageRoot: string): boolean {
  if (builtInEnabled || !ctx.hasUI) return false;
  ctx.ui.notify(disabledWarning(packageRoot), "warning");
  return true;
}

// ---- Profile self-write ---------------------------------------------------------------------------------------

export interface EnsureProfilesOptions {
  agentDir: string;
  /** `<packageRoot>/agents` of the package the bridge was loaded from. */
  sourcesDir: string;
}

export interface EnsureProfilesResult {
  written: string[];
  upgraded: string[];
  kept: string[];
  missing: string[];
}

const LEGACY_V1_EXTENSIONS = "pstack-bridge";

function splitProfile(text: string): { frontmatter: Record<string, string>; body: string } | undefined {
  const normalized = text.replace(/^\uFEFF/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!match) return undefined;
  const frontmatter: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    if (key) frontmatter[key] = value;
  }
  return { frontmatter, body: normalized.slice(match[0].length).trim() };
}

export function parseProfileRev(text: string): number | undefined {
  const raw = splitProfile(text)?.frontmatter[PROFILE_REV_KEY];
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  return Number(raw);
}

function isLegacyShippedProfile(
  target: { frontmatter: Record<string, string>; body: string },
  source: { frontmatter: Record<string, string>; body: string } | undefined,
): boolean {
  return target.frontmatter.extensions === LEGACY_V1_EXTENSIONS || (source !== undefined && target.body === source.body);
}

export function shouldUpgradeProfile(sourceText: string, targetText: string): boolean {
  const sourceRev = parseProfileRev(sourceText);
  if (sourceRev === undefined) return false;
  const target = splitProfile(targetText);
  if (!target || target.frontmatter.model) return false;
  const targetRev = parseProfileRev(targetText);
  if (targetRev !== undefined) return targetRev < sourceRev;
  return isLegacyShippedProfile(target, splitProfile(sourceText));
}

function writeFileAtomic(target: string, content: string): void {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, target);
  } catch (err) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

export function ensureProfiles(opts: EnsureProfilesOptions): EnsureProfilesResult {
  const agentsDir = join(opts.agentDir, "agents");
  const result: EnsureProfilesResult = { written: [], upgraded: [], kept: [], missing: [] };
  for (const name of PROFILE_FILES) {
    const source = join(opts.sourcesDir, name);
    if (!existsSync(source)) {
      result.missing.push(name);
      continue;
    }
    const sourceText = readFileSync(source, "utf8");
    const target = join(agentsDir, name);
    if (existsSync(target)) {
      const targetText = readFileSync(target, "utf8");
      if (shouldUpgradeProfile(sourceText, targetText)) {
        writeFileAtomic(target, sourceText);
        result.upgraded.push(name);
      } else {
        result.kept.push(name);
      }
      continue;
    }
    mkdirSync(agentsDir, { recursive: true });
    writeFileAtomic(target, sourceText);
    result.written.push(name);
  }
  return result;
}

// ---- ask_question ----------------------------------------------------------------------------------------------

const QuestionSchema = Type.Object({
  question: Type.String({ description: "The question, in full, as the user reads it." }),
  header: Type.Optional(Type.String({ description: "Short title for the dialog; defaults to the question." })),
  options: Type.Array(Type.String(), { description: "The choices, in the order shown. Use a skill's exact labels." }),
  multi: Type.Optional(Type.Boolean({ description: "Allow several choices: the user replies with option numbers such as 1,3,4. Cursor's allow_multiple." })),
});

const AskQuestionParams = Type.Object({
  questions: Type.Array(QuestionSchema, { description: "Questions for the user, in the order asked. One is best; four at most." }),
});

type Question = Static<typeof QuestionSchema>;

/** What a multi-choice reply names. */
export interface MultiSelection {
  /** The options picked, by 1-based number, in option order, each once. */
  selected: number[];
  /** What the user typed that names no option — out of range or not a number — as typed. */
  rejected: string[];
}

/**
 * Read the reply to a multi-choice question as option numbers: `"1,3,4"` with five options picks
 * the 1st, 3rd and 4th. Tolerant on purpose — a person types this into a one-line box: commas
 * (ASCII, full-width `，` or `、`), semicolons and spaces all separate, and the order of typing does not matter.
 */
export function parseMultiSelection(input: string, n: number): MultiSelection {
  const selected = new Set<number>();
  const rejected: string[] = [];
  for (const token of input.split(/[\s,，、;；]+/)) {
    if (token === "") continue;
    const number = Number(token);
    if (/^\d+$/.test(token) && number >= 1 && number <= n) selected.add(number);
    else rejected.push(token);
  }
  return { selected: [...selected].sort((a, b) => a - b), rejected };
}

/** What the result keeps for renderers and scripts; `content` carries the compact text. */
export interface AskQuestionDetails {
  /** `invalid` is the model's mistake (`isError`); `no-ui` and `subagent` mean no dialog was tried; `cancelled` means one went unanswered. */
  outcome: "answered" | "cancelled" | "invalid" | "no-ui" | "subagent";
  answers: QuestionAnswer[];
}

export interface QuestionAnswer {
  /** 1-based position in the call. */
  index: number;
  question: string;
  header?: string;
  multi: boolean;
  status: "answered" | "cancelled" | "not asked";
  /** The option chosen (`multi` false). */
  answer?: string;
  /** The options chosen, in option order (`multi` true). */
  answers?: string[];
  /** What the user typed that named no option (`multi` true). */
  rejected?: string[];
}

/** A question as the dialogs put it: a title (`header`, else the question), its options and `multi` decided. */
interface AskedQuestion {
  index: number;
  label: string;
  options: string[];
  multi: boolean;
  /** What every {@link QuestionAnswer} about this question starts with. */
  base: { index: number; question: string; header?: string; multi: boolean };
}

/** Cursor's name for the multi flag, next to ours; `prepareArguments` folds it in before validation. */
const MULTI_KEYS = ["multi", "allow_multiple"] as const;

/** One question in our schema, whatever Cursor spelling it came in: `allow_multiple` → `multi`, `{ label }` options → strings. */
function foldQuestion(question: unknown): unknown {
  if (typeof question !== "object" || question === null) return question;
  const out = { ...(question as Record<string, unknown>) };
  for (const key of MULTI_KEYS) {
    if (typeof out[key] === "boolean") {
      out.multi = out[key];
      break;
    }
  }
  for (const key of MULTI_KEYS) if (key !== "multi") delete out[key];
  if (Array.isArray(out.options)) {
    out.options = out.options.map((option) => {
      if (typeof option !== "object" || option === null) return option;
      const { label, value } = option as { label?: unknown; value?: unknown };
      return typeof label === "string" ? label : typeof value === "string" ? value : option;
    });
  }
  return out;
}

function toAsked(questions: readonly Question[]): AskedQuestion[] {
  return (questions as readonly unknown[]).map(foldQuestion).map((folded, i) => {
    const q = folded as Question;
    const multi = q.multi === true;
    return {
      index: i + 1,
      label: q.header?.trim() || q.question,
      options: q.options,
      multi,
      base: { index: i + 1, question: q.question, ...(q.header === undefined ? {} : { header: q.header }), multi },
    };
  });
}

/** The answer to one question, as the model reads it: one line, the label first. */
function answerLine(question: AskedQuestion, answer: QuestionAnswer): string {
  let value: string;
  if (answer.status === "answered" && answer.multi) {
    value = answer.answers!.length > 0 ? answer.answers!.join("; ") : "(none)";
    if (answer.rejected!.length > 0) value += ` (not counted, no such option: ${answer.rejected!.join(", ")})`;
  } else if (answer.status === "answered") {
    value = answer.answer!;
  } else {
    value = answer.status === "cancelled" ? "cancelled" : "not asked (cancelled)";
  }
  return `${question.index}. ${question.label}: ${value}`;
}

const CANCELLED_GUIDANCE = "Nobody answered: the dialog was dismissed or the run was stopped. Do not answer for the user: ask again, or go on without the answer.";

/** `Answers:`, then one line per question, and a line of guidance when one was dismissed. */
function formatAnswers(asked: readonly AskedQuestion[], answers: readonly QuestionAnswer[]): string {
  const lines = answers.map((answer) => answerLine(asked[answer.index - 1]!, answer));
  if (answers.some((answer) => answer.status !== "answered")) lines.push(CANCELLED_GUIDANCE);
  return ["Answers:", ...lines].join("\n");
}

/** The title of a multi-choice dialog: the question, the numbered options, and how to answer — the one place every UI shows. */
function multiTitle(question: AskedQuestion): string {
  const example = question.options.length >= 3 ? "1,3" : question.options.length === 2 ? "1,2" : "1";
  return [question.label, ...question.options.map((option, i) => `${i + 1}. ${option}`), "", `Reply with numbers separated by commas (e.g. ${example}).`].join("\n");
}

function multiPlaceholder(question: AskedQuestion): string {
  return `${question.options.map((option, i) => `${i + 1}. ${option}`).join(" · ")} — reply with numbers separated by commas`;
}

/** What one dialog came back with: an answer, or nothing when the user dismissed it. */
type Reply = { cancelled: true } | { cancelled: false; answer: QuestionAnswer };

type Dialogs = Pick<ExtensionToolContext, "ui">;
type RunSignal = AbortSignal | undefined;

const dialogOptions = (signal: RunSignal) => (signal ? { signal } : undefined);

async function askSingle(ctx: Dialogs, question: AskedQuestion, signal: RunSignal): Promise<Reply> {
  const choice = await ctx.ui.select(question.label, question.options, dialogOptions(signal));
  return choice === undefined ? { cancelled: true } : { cancelled: false, answer: { ...question.base, status: "answered", answer: choice } };
}

async function askMulti(ctx: Dialogs, question: AskedQuestion, signal: RunSignal): Promise<Reply> {
  const typed = await ctx.ui.input(multiTitle(question), multiPlaceholder(question), dialogOptions(signal));
  if (typed === undefined) return { cancelled: true };
  const { selected, rejected } = parseMultiSelection(typed, question.options.length);
  return { cancelled: false, answer: { ...question.base, status: "answered", answers: selected.map((n) => question.options[n - 1]!), rejected } };
}

/** What a subagent gets instead of a dialog — poteto-mode's `worker.md`: never show a person a question. */
export const SUBAGENT_FALLBACK = "You are a subagent; do not ask a human. Decide, act, and report what you chose and why.";

/** The entry pi-web writes first into every subagent session, and reads back to tell a subagent from a fork. */
export const SUBAGENT_MARKER = "pi-web:subagent";

/**
 * Whether this session belongs to a subagent — nobody is at the keyboard. The header alone does not
 * say: a child names its parent there, but so does a user's fork of a session. pi-web marks its
 * subagent sessions with a `pi-web:subagent` entry and never forks those, so a session is a
 * subagent's when its header names a parent *and* that marker is among its entries.
 */
export function isSubagentSession(session: Pick<ExtensionContext, "sessionManager">): boolean {
  const manager = session.sessionManager as Partial<ExtensionContext["sessionManager"]> | undefined;
  if (!manager?.getHeader?.()?.parentSession) return false;
  const entries = manager.getEntries?.();
  return Array.isArray(entries) && entries.some((entry) => entry.type === "custom" && entry.customType === SUBAGENT_MARKER);
}

const NO_UI_GUIDANCE =
  "ask_question: this session has no dialog UI, so nothing was shown to the user. " +
  "Ask the questions below in plain text in your reply, then end your turn and wait for the user's answer. Do not answer them yourself.";

/** The questions laid out for the model to paste into its reply. */
function noUiText(asked: readonly AskedQuestion[]): string {
  const lines = asked.flatMap((question) => [
    `${question.index}. ${question.label}${question.label === question.base.question ? "" : `: ${question.base.question}`}${question.multi ? " (any number of them)" : ""}`,
    ...question.options.map((option) => `   - ${option}`),
  ]);
  return [NO_UI_GUIDANCE, "", ...lines].join("\n");
}

function textResult(text: string, details: AskQuestionDetails): AgentToolResult<AskQuestionDetails> {
  return { content: [{ type: "text", text }], details };
}

/** Why the call cannot be put to anyone at all, or `undefined` when it can. Checked before any dialog opens. */
function invalidCall(asked: readonly AskedQuestion[]): string | undefined {
  if (asked.length === 0) return "ask_question needs at least one question with options; pass { questions: [{ question, options, multi? }] }.";
  const bare = asked.find((question) => question.options.length === 0);
  if (bare) return `ask_question: question ${bare.index} ("${bare.label}") has no options; give it at least two to choose from.`;
  return undefined;
}

const askQuestionTool: ToolDefinition<typeof AskQuestionParams, AskQuestionDetails> = {
  name: "ask_question",
  label: "Ask question",
  description:
    "Ask the user multiple-choice questions and get the answers back. Each question opens a dialog: a single-choice list, " +
    "or with `multi: true` one text reply naming several options by number. Pass one to four questions, with the exact " +
    "option labels a skill gives. Inside a subagent nobody can answer, so the tool replies with text telling you to decide " +
    "yourself; in a session without dialogs it tells you to ask in plain text.",
  promptSnippet: "Ask the user a multiple-choice question (Cursor's AskQuestion) and get the answer back.",
  promptGuidelines: [
    "When a pstack skill says AskQuestion, call ask_question with the skill's own option labels; several questions go in one call.",
    "ask_question reaches no person from a subagent or a session without dialogs: follow the text it returns instead of waiting.",
  ],
  parameters: AskQuestionParams,
  prepareArguments(args) {
    if (typeof args !== "object" || args === null || !Array.isArray((args as { questions?: unknown }).questions)) return args as Static<typeof AskQuestionParams>;
    return { ...args, questions: (args as { questions: unknown[] }).questions.map(foldQuestion) } as Static<typeof AskQuestionParams>;
  },
  executionMode: "sequential", // one dialog at a time

  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const asked = toAsked(params.questions);
    const problem = invalidCall(asked);
    if (problem) return { content: [{ type: "text", text: problem }], details: { outcome: "invalid", answers: [] }, isError: true };

    // Under the host a child session does have a UI, so this is the tool's check to make, not the model's.
    if (isSubagentSession(ctx)) return textResult(SUBAGENT_FALLBACK, { outcome: "subagent", answers: [] });

    // Print and JSON mode: no dialog is possible, so the model asks in its reply and yields the turn.
    if (!ctx.hasUI) return textResult(noUiText(asked), { outcome: "no-ui", answers: [] });

    const answers: QuestionAnswer[] = [];
    // One dismissal ends the batch: the user is done answering.
    const stopHere = (i: number) =>
      answers.push({ ...asked[i]!.base, status: "cancelled" }, ...asked.slice(i + 1).map((rest) => ({ ...rest.base, status: "not asked" as const })));
    for (const [i, question] of asked.entries()) {
      // A stopped run must not open a dialog nobody could close (an open one is closed through the signal).
      if (signal?.aborted) {
        stopHere(i);
        break;
      }
      const reply = question.multi ? await askMulti(ctx, question, signal) : await askSingle(ctx, question, signal);
      if (reply.cancelled) {
        stopHere(i);
        break;
      }
      answers.push(reply.answer);
    }
    const outcome = answers.some((answer) => answer.status !== "answered") ? "cancelled" : "answered";
    return textResult(formatAnswers(asked, answers), { outcome, answers });
  },
};

// ---- pstack_models ----------------------------------------------------------------------------------------------

export const PSTACK_MODELS_TOOL = "pstack_models";

/**
 * pstack's budgets (upstream `setup-pstack/SKILL.md:34-38`), each naming the effort a role with an
 * `xhigh` default lands at: `large` keeps it, `medium` lowers it one step, `small` two, on the ladder
 * `xhigh` > `high` > `medium` > `low`. No role runs above `xhigh`.
 */
export const BUDGET_TIERS = { large: "xhigh", medium: "high", small: "medium" } as const;
export type BudgetTier = keyof typeof BUDGET_TIERS;

/**
 * pi's thinking levels in ascending order of cost, the order `getSupportedThinkingLevels` lists them in.
 * `max` sits above pstack's ceiling, so a budget never selects it; it is here so a model's `max` ranks above its `xhigh`.
 */
export const THINKING_LADDER: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The level a model runs at under a budget: the highest level in `levels`, the host's list for that
 * model, that is at or below the budget's level. Downward on purpose: the host clamps a level a model
 * lacks upward, to the next level it has (pi-ai `clampThinkingLevel`), which would spend above the
 * budget. `off` is never the answer, nor is a tier pstack has no budget for: those give `undefined`,
 * reported by the caller as a role that needs a choice.
 */
export function clampTier(levels: readonly string[], tier: string): string | undefined {
  const target = Object.hasOwn(BUDGET_TIERS, tier) ? BUDGET_TIERS[tier as BudgetTier] : undefined;
  if (target === undefined) return undefined;
  const ceiling = THINKING_LADDER.indexOf(target);
  let best: string | undefined;
  let bestRank = 0; // below the lowest real level; `off` ranks 0 and never qualifies
  for (const level of levels) {
    const rank = THINKING_LADDER.indexOf(level);
    // Unknown to pi, `off`, or above the budget: not a candidate.
    if (rank <= 0 || rank > ceiling) continue;
    if (rank >= bestRank) {
      best = level;
      bestRank = rank;
    }
  }
  return best;
}

/** One model as the answer lists it. */
export interface ModelReport {
  /** `provider/modelId`: what the `Agent` tool's `model` takes, before any `:<thinking>` suffix. */
  id: string;
  /** Underlying model vendor (e.g. `anthropic`, `google`, `zhipu`), independent of proxy/channel provider. */
  vendor: string;
  /** The levels the host lets this model run at, low to high, pi-ai's list verbatim. */
  thinkingLevels: string[];
  /** For each budget, the level the model runs at ({@link clampTier}); `null` when it has none that low. */
  tiers: Record<BudgetTier, string | null>;
}

/** The whole answer, before it is serialized. */
export interface PstackModelsReport {
  budgetTiers: typeof BUDGET_TIERS;
  models: ModelReport[];
}

/** `models` of the answer: one entry per `provider/modelId`, repeats dropped, sorted by id in code-unit order. */
export function describeModels(available: readonly Model<Api>[]): ModelReport[] {
  const seen = new Set<string>();
  const report: ModelReport[] = [];
  for (const model of available) {
    const id = `${model.provider}/${model.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const thinkingLevels = getSupportedThinkingLevels(model);
    report.push({
      id,
      vendor: inferModelVendor(id),
      thinkingLevels,
      tiers: { large: clampTier(thinkingLevels, "large") ?? null, medium: clampTier(thinkingLevels, "medium") ?? null, small: clampTier(thinkingLevels, "small") ?? null },
    });
  }
  return report.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const PstackModelsParams = Type.Object({});

type PstackModelsDetails = { outcome: "listed"; report: PstackModelsReport } | { outcome: "unavailable"; reason: string };

const NO_REGISTRY =
  "this host exposes no model registry to extensions (ctx.modelRegistry is missing), so the available models cannot be " +
  "listed here. Ask the user which <provider>/<modelId> to use; `pi --list-models` names them, but not their thinking levels.";

function modelsError(reason: string): AgentToolResult<PstackModelsDetails> {
  return { content: [{ type: "text", text: `pstack_models: ${reason}` }], details: { outcome: "unavailable", reason }, isError: true };
}

const pstackModelsTool: ToolDefinition<typeof PstackModelsParams, PstackModelsDetails> = {
  name: PSTACK_MODELS_TOOL,
  label: "pstack models",
  description:
    "List the models this session can give a subagent, with each model's underlying vendor, supported thinking levels, and the level pstack " +
    "would use for it under each budget (large, medium, small). Read-only, no arguments. Returns compact JSON: " +
    '{ budgetTiers, models: [{ id: "provider/modelId", vendor, thinkingLevels, tiers: { large, medium, small } }] }. ' +
    "Only models whose provider has working credentials appear. Use it only during /skill:setup-pstack or when " +
    "<pstack-models> in the system prompt is missing or reports stale model ids; in normal runs read <pstack-models> directly.",
  promptSnippet: "List the models available for subagents with their vendors and thinking levels (for /skill:setup-pstack or stale model errors).",
  promptGuidelines: [
    "Call pstack_models only during /skill:setup-pstack or when <pstack-models> is missing or reports stale entries; never call it in normal runs when <pstack-models> is already in the system prompt, and never shell out to `pi --list-models`.",
    "Write a model into a pstack role line as `<id>:<level>`, taking the level from that model's `tiers` for the chosen budget, so it never exceeds the budget or the model.",
    "Use each model's `vendor` (not just its provider prefix) to choose cross-vendor panels; do not treat two providers serving the same model vendor as cross-vendor diversity.",
  ],
  parameters: PstackModelsParams,

  async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
    // An old host, or a stand-in: no registry to ask. Reported, so the skill falls back to asking the user.
    const registry = ctx.modelRegistry;
    if (typeof registry?.getAvailable !== "function") return modelsError(NO_REGISTRY);
    let available: unknown;
    try {
      available = registry.getAvailable();
    } catch (err) {
      return modelsError(`the host's model registry failed: ${(err as Error).message}`);
    }
    if (!Array.isArray(available)) return modelsError(`the host's model registry returned no model list (${typeof available}).`);
    const report: PstackModelsReport = { budgetTiers: BUDGET_TIERS, models: describeModels(available as Model<Api>[]) };
    return { content: [{ type: "text", text: JSON.stringify(report) }], details: { outcome: "listed", report } };
  },
};

// ---- todo_write -------------------------------------------------------------------------------------------------

export const TODO_ENTRY_TYPE = "pstack:todo";
export const TODO_WIDGET_KEY = "pstack-todo";
export const TODO_SUBAGENT_FALLBACK = "Subagents do not own the session todolist; proceed directly with your task.";

const TodoItemSchema = Type.Object({
  content: Type.String({ description: "One step, in a few words." }),
  status: Type.Enum({ pending: "pending", in_progress: "in_progress", completed: "completed" }, { description: "`pending` until started, `in_progress` while being worked on, `completed` when done." }),
});

const TodoWriteParams = Type.Object({
  items: Type.Array(TodoItemSchema, { description: "The whole list. It replaces the previous one; [] clears it." }),
});

type TodoStatus = Static<typeof TodoItemSchema>["status"];
type TodoItem = Static<typeof TodoItemSchema>;

const MARK: Record<TodoStatus, string> = { completed: "x", in_progress: ">", pending: " " };

/** The widget's lines: `[x] done`, `[>] in_progress`, `[ ] pending`, one per item, in order. */
function todoLines(items: readonly TodoItem[]): string[] {
  return items.map((item) => `[${MARK[item.status]}] ${item.content}`);
}

/** One line for the model: how many, and of what status. */
function confirmation(items: readonly TodoItem[]): string {
  if (items.length === 0) return "Todo list cleared.";
  const count = (status: TodoStatus) => items.filter((item) => item.status === status).length;
  return `Todo list: ${items.length} item${items.length === 1 ? "" : "s"} — ${count("completed")} completed, ${count("in_progress")} in progress, ${count("pending")} pending`;
}

/** The todolist tool. Replace semantics, like Claude Code's `TodoWrite`: every call passes the whole list. */
export function todoWriteTool(pi: Pick<ExtensionAPI, "appendEntry">): ToolDefinition<typeof TodoWriteParams, { items: TodoItem[] }> {
  return {
    name: "todo_write",
    label: "Todo",
    description:
      "Replace the session's todo list with the full list given: `{ content, status }` per item, status `pending`, " +
      "`in_progress` or `completed`. Use it for multi-step work — one entry per step, exactly one `in_progress`, items " +
      "marked `completed` as you go — and pass the whole list on every update. The list is shown to the user and recorded " +
      "in the session. An empty list clears it.",
    promptSnippet: "Track multi-step work in a todo list the user sees (a todolist).",
    promptGuidelines: ["When a pstack skill says to open a todolist, call todo_write with one entry per phase, then pass the full list again as each phase starts and ends."],
    parameters: TodoWriteParams,
    executionMode: "sequential", // each call replaces the list

    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      if (isSubagentSession(ctx)) {
        return { content: [{ type: "text", text: TODO_SUBAGENT_FALLBACK }], details: { items: [] } };
      }
      const items = params.items;
      pi.appendEntry(TODO_ENTRY_TYPE, items);
      if (ctx.hasUI) ctx.ui.setWidget(TODO_WIDGET_KEY, items.length > 0 ? todoLines(items) : undefined);
      return { content: [{ type: "text", text: confirmation(items) }], details: { items } };
    },
  };
}

// ---- The entry ---------------------------------------------------------------------------------------------------

function safeAvailableModels(ctx: Pick<ExtensionContext, "modelRegistry">): readonly Model<Api>[] | undefined {
  const registry = ctx.modelRegistry;
  if (typeof registry?.getAvailable !== "function") return undefined;
  try {
    const available = registry.getAvailable();
    return Array.isArray(available) ? (available as Model<Api>[]) : undefined;
  } catch {
    return undefined;
  }
}

function safeContextTokens(ctx: Pick<ExtensionContext, "getContextUsage">): number | undefined {
  if (typeof ctx.getContextUsage !== "function") return undefined;
  try {
    const tokens = ctx.getContextUsage()?.tokens;
    return typeof tokens === "number" ? tokens : undefined;
  } catch {
    return undefined;
  }
}

export default function pstackBridge(pi: ExtensionAPI): void {
  const packageRoot = packageRootFromModuleUrl(import.meta.url);
  const sourcesDir = join(packageRoot, "agents");
  let warnedBuiltIns = false;
  let warnedStaleModels = false;
  let lastSessionId: string | undefined;
  let bashNudgeCount = 0;
  let nextContextWatermark = 0;

  function syncSessionCounters(ctx: Pick<ExtensionContext, "sessionManager">): void {
    const id = typeof ctx.sessionManager?.getHeader === "function" ? ctx.sessionManager.getHeader()?.id : undefined;
    if (id !== undefined && id !== lastSessionId) {
      lastSessionId = id;
      bashNudgeCount = 0;
      nextContextWatermark = 0;
    }
  }

  pi.on("before_agent_start", (event, ctx) => {
    syncSessionCounters(ctx);
    const agentDir = resolveAgentDir();
    const isSubagent = isSubagentSession(ctx);
    if (!isSubagent) ensureProfiles({ agentDir, sourcesDir });
    const builtInEnabled = readBuiltInEnabled(agentDir);
    const sessionDir = ctx.sessionManager.getSessionDir() || defaultSessionDir(ctx.cwd, agentDir);
    const availableModels = isSubagent ? undefined : safeAvailableModels(ctx);
    const currentModelId = !isSubagent && ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
    const prompt = applyBeforeAgentStart(
      event,
      buildInjectionBlocks({ agentDir, packageRoot, sessionDir, builtInEnabled, isSubagent, availableModels, currentModelId }),
    );
    if (!isSubagent) {
      if (!warnedBuiltIns) warnedBuiltIns = notifyIfDisabled(ctx, builtInEnabled, packageRoot);
      if (!warnedStaleModels && availableModels && availableModels.length > 0 && ctx.hasUI) {
        const modelsContent = readModelsFile(agentDir);
        const stale = modelsContent ? findStaleModelEntries(modelsContent, availableModels) : [];
        if (stale.length > 0) {
          ctx.ui.notify(
            `pistack: ${MODELS_FILE} has stale entries (${formatStaleModelsSummary(stale)}). Run /skill:setup-pstack to refresh.`,
            "warning",
          );
          warnedStaleModels = true;
        }
      }
    }
    return prompt;
  });

  pi.on("tool_call", (event, ctx) => {
    clampSubagentWaitTimeout(event);
    enforceBackgroundSubagent(event, ctx.hasUI === true);
  });

  pi.on("tool_result", (event, ctx): ToolResultEventResult | undefined => {
    if (event.parentToolCallId !== undefined) return undefined;
    syncSessionCounters(ctx);
    const nudges: string[] = [];

    if (bashNudgeCount < MAX_BASH_ANTIPATTERN_NUDGES) {
      const anti = detectBashFileAntipattern(event);
      if (anti !== undefined) {
        bashNudgeCount++;
        nudges.push(formatBashAntipatternNudge(anti));
      }
    }

    if (!isSubagentSession(ctx) && readBuiltInEnabled(resolveAgentDir())) {
      const check = checkContextOffloadNudge(safeContextTokens(ctx), nextContextWatermark);
      nextContextWatermark = check.nextWatermark;
      if (check.nudge !== undefined) nudges.push(check.nudge);
    }

    if (nudges.length === 0) return undefined;
    return {
      content: [...event.content, { type: "text", text: `\n\n${nudges.join("\n")}` }],
      ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
    };
  });

  pi.registerTool(askQuestionTool);
  pi.registerTool(pstackModelsTool);
  pi.registerTool(todoWriteTool(pi));
}
