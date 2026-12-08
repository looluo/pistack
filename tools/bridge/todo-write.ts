/**
 * `todo_write` — the Bridge's counterpart of the todolist tool pstack skills open (plan §7 row 4,
 * adapter → Tools: "Call `todo_write` … It shows the list above the editor and records it in the
 * session"). Replace semantics, like Claude Code's `TodoWrite`: every call passes the whole list.
 *
 * The list is kept twice: as a `pstack:todo` entry in the session file (`pi.appendEntry`, sent to
 * no LLM) and, when the session has a UI, as the `pstack-todo` widget above the editor
 * (`ctx.ui.setWidget`). An empty list clears both. Public SDK API only (ADR 0004); `typebox` is the
 * one runtime import, host-provided.
 */
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Static } from "typebox";
import { Type } from "typebox";

export const TODO_WRITE_TOOL = "todo_write";
/** Session entry type of the recorded list. */
export const TODO_ENTRY_TYPE = "pstack:todo";
/** Widget key: the list above the editor. */
export const TODO_WIDGET_KEY = "pstack-todo";

export const TodoItemSchema = Type.Object({
  content: Type.String({ description: "One step, in a few words." }),
  status: Type.Enum(
    { pending: "pending", in_progress: "in_progress", completed: "completed" },
    { description: "`pending` until started, `in_progress` while being worked on, `completed` when done." },
  ),
});

export const TodoWriteParams = Type.Object({
  items: Type.Array(TodoItemSchema, { description: "The whole list. It replaces the previous one; [] clears it." }),
});

export type TodoStatus = Static<typeof TodoItemSchema>["status"];
export type TodoItem = Static<typeof TodoItemSchema>;

/** What the result keeps: the list as recorded. */
export interface TodoWriteDetails {
  items: TodoItem[];
}

export function todoWriteTool(pi: Pick<ExtensionAPI, "appendEntry">): ToolDefinition<typeof TodoWriteParams, TodoWriteDetails> {
  return {
    name: TODO_WRITE_TOOL,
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

    async execute(_toolCallId, params) {
      void pi;
      return { content: [{ type: "text", text: `TODO ${params.items.length}` }], details: { items: params.items } };
    },
  };
}
