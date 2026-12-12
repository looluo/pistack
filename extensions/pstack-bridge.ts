/**
 * pstack-bridge — the Bridge: the one Pi extension that closes the gaps between the host
 * (pi-agent-electron) and the vendored pstack skills. The package manifest loads it from the
 * pistack root; it has no siblings. Public SDK API only: the SDK is imported for types, and the
 * one runtime import is the host-provided `typebox` (declared a `"*"` peer of the package).
 *
 * Every agent run (`before_agent_start`, each turn; the host rebuilds `systemPromptOptions` from its
 * base, so nothing accumulates). Subagent sessions too, because each shipped Profile names this
 * extension under `extensions:`; the host loads no extension in a child otherwise:
 *   1. Profiles — copy the three the package ships into `<agentDir>/agents/` when missing.
 *      An existing file is the user's: never touched.
 *   2. Prompt — one `<pstack>` section: the adapter hint (pstack skills use Cursor names), the
 *      model file `setup-pstack` wrote, the session dir, the vendored pstack root, and, while the
 *      host's built-in subagents are off, the line saying `Agent` is unavailable.
 *      It goes into `systemPromptOptions.sections`. When an extension loaded earlier has already
 *      replaced the whole prompt, the handler returns that prompt with the section appended.
 *   3. Notify — tell the user how to turn the built-ins on, once per session, when there is a UI.
 *
 * Tools:
 *   ask_question  Cursor's AskQuestion: one dialog per question (`ctx.ui.select`; several
 *                 choices through one `ctx.ui.input` answered by option numbers); text instead
 *                 inside a subagent or in a session without a UI.
 *   todo_write    the todolist, replaced whole on every call: a `pstack:todo` session entry and
 *                 the `pstack-todo` widget above the editor.
 *   pstack_models  read-only: the models the host can give a subagent, each with its thinking
 *                 levels and the level pstack would use under each budget. `setup-pstack`
 *                 detects with it: `pi --list-models` says only whether a model reasons, and the
 *                 host clamps a missing level upward, which would spend above the budget.
 *
 * Turning the built-ins on is a shell step, `scripts/enable-builtins.mjs` at the package root:
 * it merge-writes `"builtInEnabled": true` into `<agentDir>/agents/settings.json`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolResult, BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI, ExtensionContext, ExtensionToolContext, NormalizedBuildSystemPromptOptions, ToolDefinition } from "@earendil-works/pi-coding-agent";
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
/** The script that turns the built-ins on, under the package root. */
export const ENABLE_BUILTINS_REL = "scripts/enable-builtins.mjs";
/** File `setup-pstack` writes (`<agentDir>/pstack-models.md`): the adapter's counterpart of `pstack-models.mdc`. */
export const MODELS_FILE = "pstack-models.md";
/** The host's subagent settings, relative to the agent dir; `builtInEnabled` lives there. */
export const SUBAGENT_SETTINGS_REL = "agents/settings.json";
/** The three Profiles the package ships in `<packageRoot>/agents/`. */
export const PROFILE_FILES = ["poteto-agent.md", "comment-sicko.md", "pstack-worker.md"] as const;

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

/**
 * The blocks, in prompt order: the adapter hint with the pstack root, the model file (omitted
 * silently when missing), the session dir, and the unavailable line while the built-ins are off.
 */
export function buildInjectionBlocks(input: InjectionInput): string[] {
  const blocks: string[] = [
    "pstack is installed as a Pi package, and its skills are written for Cursor: `Task`, `AskQuestion`, subagent fields, model slugs and paths. " +
      `Before you follow a skill under ${tag("pstack-root", join(input.packageRoot, PSTACK_REL))}, read ${tag("pstack-adapter", join(input.packageRoot, ADAPTER_REL))} ` +
      'once per session and map each Cursor name with its tables; where a skill says "the Claude Code adapter", it means that file.',
  ];
  const models = join(input.agentDir, MODELS_FILE);
  if (existsSync(models)) {
    const content = readFileSync(models, "utf8").trim();
    if (content) blocks.push(`<pstack-models>\n${content}\n</pstack-models>`);
  }
  blocks.push(tag("pstack-session-dir", input.sessionDir));
  if (!input.builtInEnabled) blocks.push(disabledPromptLine(input.packageRoot, input.agentDir));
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
  /** Missing a moment ago: copied in. */
  written: string[];
  /** Already there: left alone, user edits included. */
  kept: string[];
  /** Not shipped by this package: neither written nor kept. */
  missing: string[];
}

/**
 * Copy each shipped Profile into `<agentDir>/agents/` unless it is already there. The host has no
 * API to register Profiles and re-reads that folder at every `Agent` call, so this is how pstack's
 * three get in. A file that exists is never overwritten: it is the user's from the moment it lands,
 * so a new default from a package update needs the old file deleted first.
 */
export function ensureProfiles(opts: EnsureProfilesOptions): EnsureProfilesResult {
  const agentsDir = join(opts.agentDir, "agents");
  const result: EnsureProfilesResult = { written: [], kept: [], missing: [] };
  for (const name of PROFILE_FILES) {
    const source = join(opts.sourcesDir, name);
    if (!existsSync(source)) {
      result.missing.push(name);
      continue;
    }
    const target = join(agentsDir, name);
    if (existsSync(target)) {
      result.kept.push(name);
      continue;
    }
    mkdirSync(agentsDir, { recursive: true });
    copyFileSync(source, target);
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
  if (!session.sessionManager.getHeader()?.parentSession) return false;
  return session.sessionManager.getEntries().some((entry) => entry.type === "custom" && entry.customType === SUBAGENT_MARKER);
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
    report.push({ id, thinkingLevels, tiers: { large: clampTier(thinkingLevels, "large") ?? null, medium: clampTier(thinkingLevels, "medium") ?? null, small: clampTier(thinkingLevels, "small") ?? null } });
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
    "List the models this session can give a subagent, with the thinking levels each one supports and the level pstack " +
    "would use for it under each budget (large, medium, small). Read-only, no arguments. Returns compact JSON: " +
    '{ budgetTiers, models: [{ id: "provider/modelId", thinkingLevels, tiers: { large, medium, small } }] }. ' +
    "Only models whose provider has working credentials appear. Use it for setup-pstack's Detect step and whenever a " +
    "pstack skill needs a model id with a thinking level; `pi --list-models` does not say which levels a model has.",
  promptSnippet: "List the models available for subagents with their thinking levels (pstack's setup-pstack uses it).",
  promptGuidelines: [
    "When a pstack skill asks for the available models or their thinking levels (setup-pstack step 1), call pstack_models; never shell out to `pi --list-models`.",
    "Write a model into a pstack role line as `<id>:<level>`, taking the level from that model's `tiers` for the chosen budget, so it never exceeds the budget or the model.",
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
      const items = params.items;
      pi.appendEntry(TODO_ENTRY_TYPE, items);
      // `undefined` clears the widget: an empty list must not leave the last one on screen.
      if (ctx.hasUI) ctx.ui.setWidget(TODO_WIDGET_KEY, items.length > 0 ? todoLines(items) : undefined);
      return { content: [{ type: "text", text: confirmation(items) }], details: { items } };
    },
  };
}

// ---- The entry ---------------------------------------------------------------------------------------------------

export default function pstackBridge(pi: ExtensionAPI): void {
  const packageRoot = packageRootFromModuleUrl(import.meta.url);
  const sourcesDir = join(packageRoot, "agents");
  let warnedBuiltIns = false;

  pi.on("before_agent_start", (event, ctx) => {
    const agentDir = resolveAgentDir();
    ensureProfiles({ agentDir, sourcesDir });
    const builtInEnabled = readBuiltInEnabled(agentDir);
    // `""` when the session is not persisted: fall back to the cwd's default directory.
    const sessionDir = ctx.sessionManager.getSessionDir() || defaultSessionDir(ctx.cwd, agentDir);
    const prompt = applyBeforeAgentStart(event, buildInjectionBlocks({ agentDir, packageRoot, sessionDir, builtInEnabled }));
    if (!warnedBuiltIns) warnedBuiltIns = notifyIfDisabled(ctx, builtInEnabled, packageRoot);
    return prompt;
  });

  pi.registerTool(askQuestionTool);
  pi.registerTool(pstackModelsTool);
  pi.registerTool(todoWriteTool(pi));
}
