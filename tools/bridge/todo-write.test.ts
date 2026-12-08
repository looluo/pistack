import test from "node:test";
import assert from "node:assert/strict";
import { todoWriteTool } from "./todo-write.ts";
import { fakeCtx, fakePi, runTool, textOf } from "./testing/fake-pi.ts";

/** A todolist as `arena` opens it (`SKILL.md:9`): one entry per phase — Frame, Fan out, Cross-judge — mid-run. */
const ARENA = [
  { content: "Frame", status: "completed" },
  { content: "Fan out", status: "in_progress" },
  { content: "Cross-judge", status: "pending" },
];

/** Call the tool as the host does, with a fresh `pi` (it records the session entries) and a scripted user. */
async function writeTodo(items: unknown, user: { hasUI?: boolean } = {}) {
  const pi = fakePi();
  pi.registerTool(todoWriteTool(pi));
  const ui = fakeCtx(user);
  const result = await runTool(pi, "todo_write", { items }, ui.ctx);
  return { pi, result, text: textOf(result), widgets: ui.widgets };
}

test("todo_write replaces the list: a pstack:todo entry in the session, a ticked list above the editor, one line back", async () => {
  const { pi, result, text, widgets } = await writeTodo(ARENA);

  assert.deepEqual(pi.entries, [["pstack:todo", ARENA]]);
  assert.deepEqual(widgets, [["pstack-todo", ["[x] Frame", "[>] Fan out", "[ ] Cross-judge"]]]);
  assert.equal(text, "Todo list: 3 items — 1 completed, 1 in progress, 1 pending");
  assert.deepEqual(result.details, { items: ARENA });
});

test("every call records a new entry and shows the latest list, so the session keeps the history and the widget the current state", async () => {
  const pi = fakePi();
  pi.registerTool(todoWriteTool(pi));
  const ui = fakeCtx();
  const later = [
    { content: "Frame", status: "completed" },
    { content: "Fan out", status: "completed" },
    { content: "Cross-judge", status: "in_progress" },
  ];

  await runTool(pi, "todo_write", { items: ARENA }, ui.ctx);
  await runTool(pi, "todo_write", { items: later }, ui.ctx);

  assert.deepEqual(ui.widgets, [
    ["pstack-todo", ["[x] Frame", "[>] Fan out", "[ ] Cross-judge"]],
    ["pstack-todo", ["[x] Frame", "[x] Fan out", "[>] Cross-judge"]],
  ]);
  assert.deepEqual(pi.entries, [
    ["pstack:todo", ARENA],
    ["pstack:todo", later],
  ]);
});

test("without a UI (print mode) the list is still recorded in the session, and no widget is touched", async () => {
  const { pi, widgets, text } = await writeTodo(ARENA, { hasUI: false });
  assert.deepEqual(pi.entries, [["pstack:todo", ARENA]]);
  assert.deepEqual(widgets, []);
  assert.equal(text, "Todo list: 3 items — 1 completed, 1 in progress, 1 pending");
});

test("an empty list clears the widget (setWidget(key, undefined)) and records the empty list in the session", async () => {
  const { pi, text, widgets } = await writeTodo([]);
  assert.deepEqual(pi.entries, [["pstack:todo", []]]);
  assert.deepEqual(widgets, [["pstack-todo", undefined]]);
  assert.equal(text, "Todo list cleared.");
});
