/**
 * `ask_question` — the Bridge's counterpart of Cursor's `AskQuestion` (plan §7 row 3, adapter → Tools).
 *
 * Cursor's dialog takes several questions and may allow several answers. Pi's public UI has a
 * single-choice `ctx.ui.select` and a one-line `ctx.ui.input` (`types.d.ts` `:90-94`), so:
 *
 *   one choice     `ctx.ui.select(header ?? question, options)`, one dialog per question
 *   several        one `ctx.ui.input` whose title and placeholder number the options; the reply
 *                  `1,3,4` is read by {@link parseMultiSelection}
 *
 * Two sessions get no dialog and text instead:
 *   - a subagent (`isSubagentSession`: the header's `parentSession` plus pi-web's `pi-web:subagent`
 *     entry — a fork has the former without being one): poteto-mode's `worker.md:7` forbids asking a
 *     person, yet under pi-web a child session does have a UI, so the tool — not the model — has to
 *     refuse;
 *   - no UI (`ctx.hasUI === false`, print / JSON mode): the model asks in plain text and waits.
 *
 * A dismissed dialog (Esc) or a stopped run is reported as `cancelled`, and the questions after it
 * are not asked. Public SDK API only (ADR 0004). `typebox` is the one runtime import; the host
 * provides it.
 */
import type { AgentToolResult, ExtensionContext, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import { Type } from "typebox";

export const ASK_QUESTION_TOOL = "ask_question";

const QuestionSchema = Type.Object({
  question: Type.String({ description: "The question, in full, as the user reads it." }),
  header: Type.Optional(Type.String({ description: "Short title for the dialog; defaults to the question." })),
  options: Type.Array(Type.String(), { description: "The choices, in the order shown. Use a skill's exact labels." }),
  multi: Type.Optional(
    Type.Boolean({ description: "Allow several choices: the user replies with option numbers such as 1,3,4. Cursor's allow_multiple." }),
  ),
});

export const AskQuestionParams = Type.Object({
  questions: Type.Array(QuestionSchema, { description: "Questions for the user, in the order asked. One is best; four at most." }),
});

export type Question = Static<typeof QuestionSchema>;

/** What a multi-choice reply names. */
export interface MultiSelection {
  /** The options picked, by 1-based number, in option order, each once. */
  selected: number[];
  /** What the user typed that names no option — out of range or not a number — as typed. */
  rejected: string[];
}

/**
 * Read the reply to a multi-choice question as option numbers: `"1,3,4"` with five options picks the
 * 1st, 3rd and 4th. Tolerant on purpose — a person types this into a one-line box: commas (ASCII,
 * full-width `，` or `、`), semicolons and spaces all separate, and the order of typing does not matter.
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

/** A question as the dialogs put it: a title (`header`, else the question) and `multi` decided. */
interface AskedQuestion {
  index: number;
  label: string;
  options: string[];
  multi: boolean;
  /** What every {@link QuestionAnswer} about this question starts with. */
  base: { index: number; question: string; header?: string; multi: boolean };
}

/** Cursor's names for the multi flag, read in this order; ours comes first. */
const MULTI_KEYS = ["multi", "allow_multiple", "allowMultiple", "multiSelect", "multi_select"] as const;

function optionLabel(option: unknown): unknown {
  if (typeof option !== "object" || option === null) return option;
  const { label, value } = option as { label?: unknown; value?: unknown };
  return typeof label === "string" ? label : typeof value === "string" ? value : option;
}

/** One question in our schema, whatever Cursor spelling it came in. */
function foldQuestion(question: unknown): unknown {
  if (typeof question !== "object" || question === null) return question;
  const out = { ...(question as Record<string, unknown>) };
  for (const key of MULTI_KEYS) {
    if (typeof out[key] === "boolean") {
      out.multi = out[key];
      break;
    }
  }
  for (const key of MULTI_KEYS) if (key !== "multi") delete out[key]; // one spelling in, ours out
  if (Array.isArray(out.options)) out.options = out.options.map(optionLabel);
  return out;
}

/**
 * The call in our schema, from Cursor's spellings of it: `allow_multiple` / `multiSelect` → `multi`,
 * and `options` given as `{ label }` (or `{ value }`) objects → those strings. Anything else is left
 * for the schema to reject. Idempotent: {@link askQuestionTool} runs it before validation
 * (`prepareArguments`, so `{ label }` options validate) and again in `execute` (extra properties pass
 * validation, so an alias would otherwise be silently ignored).
 */
function foldCursorSpellings(input: unknown): unknown {
  if (typeof input !== "object" || input === null || !Array.isArray((input as { questions?: unknown }).questions)) return input;
  return { ...input, questions: (input as { questions: unknown[] }).questions.map(foldQuestion) };
}

function toAsked(questions: readonly Question[]): AskedQuestion[] {
  return (questions as readonly unknown[]).map(foldQuestion).map((folded, i) => {
    const q = folded as Question;
    return {
      index: i + 1,
      label: q.header?.trim() || q.question,
      options: q.options,
      multi: q.multi === true,
      base: { index: i + 1, question: q.question, ...(q.header === undefined ? {} : { header: q.header }), multi: q.multi === true },
    };
  });
}

/** The answer to one question, as the model reads it: one line per question, its label first. */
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

const CANCELLED_GUIDANCE =
  "Nobody answered: the dialog was dismissed or the run was stopped. Do not answer for the user: ask again, or go on without the answer.";

/** `Answers:`, then one line per question — put to the user, or skipped after a dismissal — and a line of guidance when one was dismissed. */
function formatAnswers(asked: readonly AskedQuestion[], answers: readonly QuestionAnswer[]): string {
  const lines = answers.map((answer) => answerLine(asked[answer.index - 1]!, answer));
  if (answers.some((answer) => answer.status !== "answered")) lines.push(CANCELLED_GUIDANCE);
  return ["Answers:", ...lines].join("\n");
}

/** `1. a`, `2. b`, …: how a multi-choice dialog numbers its options. */
function numbered(options: readonly string[]): string[] {
  return options.map((option, i) => `${i + 1}. ${option}`);
}

const MULTI_HINT = "Reply with numbers separated by commas";

/**
 * The title of a multi-choice dialog: the question, then the numbered options, then how to answer.
 * It carries the list because that is the one place every UI shows — pi-web renders the title
 * `pre-wrap`, and the TUI's input dialog shows no placeholder at all.
 */
function multiTitle(question: AskedQuestion): string {
  const example = question.options.length >= 3 ? "1,3" : question.options.length === 2 ? "1,2" : "1";
  return [question.label, ...numbered(question.options), "", `${MULTI_HINT} (e.g. ${example}).`].join("\n");
}

/** The placeholder, for the UIs that show one: the same numbered list on a single line (pi-web's input is one line), then the hint. */
function multiPlaceholder(question: AskedQuestion): string {
  return `${numbered(question.options).join(" · ")} — ${MULTI_HINT.toLowerCase()}`;
}

/** What one dialog came back with: an answer, or nothing when the user dismissed it. */
type Reply = { cancelled: true } | { cancelled: false; answer: QuestionAnswer };

/** What the dialog helpers need of the context: its `ui`. */
type Dialogs = Pick<ExtensionToolContext, "ui">;

/** The call's abort signal, when the host passed one: an open dialog is closed through it when the run stops. */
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

/**
 * What a subagent gets instead of a dialog — poteto-mode's `worker.md:7`, addressed to the model:
 * "Never call a tool that shows a person a question. Make any choice you can undo, then say what you
 * chose and why."
 */
export const SUBAGENT_FALLBACK = "You are a subagent; do not ask a human. Decide, act, and report what you chose and why.";

/**
 * The entry pi-web writes first into every subagent session (`lib/subagents.ts` `SUBAGENT_META_TYPE`),
 * and reads back to tell a subagent from a fork. Session data, not a private API (ADR 0004).
 */
export const SUBAGENT_MARKER = "pi-web:subagent";

/**
 * Whether this session belongs to a subagent — nobody is at the keyboard, so nobody could answer.
 *
 * The header alone does not say: a child names its parent there (`parentSession`), but so does a
 * user's fork of a session (pi's `/fork`, pi-web's sidebar Fork) and a side chat. pi-web marks its
 * subagent sessions with a `pi-web:subagent` entry and never forks those, so a session is a
 * subagent's when its header names a parent *and* that marker is among its entries. The header is
 * read first: a top-level session never touches its entries.
 */
export function isSubagentSession(session: Pick<ExtensionContext, "sessionManager">): boolean {
  if (!session.sessionManager.getHeader()?.parentSession) return false;
  return session.sessionManager.getEntries().some((entry) => entry.type === "custom" && entry.customType === SUBAGENT_MARKER);
}

const NO_UI_GUIDANCE =
  "ask_question: this session has no dialog UI, so nothing was shown to the user. " +
  "Ask the questions below in plain text in your reply, then end your turn and wait for the user's answer. Do not answer them yourself.";

/** The questions laid out for the model to paste into its reply: `label: question` (when they differ), then the options. */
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

export const askQuestionTool: ToolDefinition<typeof AskQuestionParams, AskQuestionDetails> = {
  name: ASK_QUESTION_TOOL,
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
    return foldCursorSpellings(args) as Static<typeof AskQuestionParams>;
  },
  executionMode: "sequential", // one dialog at a time

  async execute(_toolCallId, params, signal, _onUpdate, ctx) {
    const asked = toAsked(params.questions);
    const problem = invalidCall(asked);
    if (problem) return { content: [{ type: "text", text: problem }], details: { outcome: "invalid", answers: [] }, isError: true };

    // Under pi-web a child session does have a UI, so this is the tool's check to make, not the model's.
    if (isSubagentSession(ctx)) return textResult(SUBAGENT_FALLBACK, { outcome: "subagent", answers: [] });

    // Print and JSON mode: no dialog is possible, so the model asks in its reply and yields the turn.
    if (!ctx.hasUI) return textResult(noUiText(asked), { outcome: "no-ui", answers: [] });

    const answers: QuestionAnswer[] = [];
    // One dismissal ends the batch: the user is done answering.
    const stopHere = (i: number) =>
      answers.push(
        { ...asked[i]!.base, status: "cancelled" },
        ...asked.slice(i + 1).map((rest) => ({ ...rest.base, status: "not asked" as const })),
      );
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
