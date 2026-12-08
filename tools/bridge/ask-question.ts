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
 *   - a subagent (`ctx.sessionManager.getHeader()?.parentSession`): poteto-mode's `worker.md:7`
 *     forbids asking a person, yet under pi-web a child session does have a UI, so the tool — not
 *     the model — has to refuse;
 *   - no UI (`ctx.hasUI === false`, print / JSON mode): the model asks in plain text and waits.
 *
 * A dismissed dialog (Esc) is reported as `cancelled`, and the questions after it are not asked.
 * Public SDK API only (ADR 0004). `typebox` is the one runtime import; the host provides it.
 */
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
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
  outcome: "answered" | "cancelled" | "no-ui" | "subagent";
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
  executionMode: "sequential", // one dialog at a time

  async execute(_toolCallId, params) {
    return { content: [{ type: "text", text: `TODO ${params.questions.length}` }], details: { outcome: "answered", answers: [] } };
  },
};
