import test from "node:test";
import assert from "node:assert/strict";
import { ASK_QUESTION_TOOL, askQuestionTool, parseMultiSelection } from "./ask-question.ts";
import { fakeCtx, fakePi, runTool, textOf } from "./testing/fake-pi.ts";
import type { FakeCtxOptions } from "./testing/fake-pi.ts";

/** The budget question `setup-pstack` asks (`SKILL.md:32`): one question, exactly three labelled options. */
const BUDGET = {
  question: "Which reasoning budget should pstack use?",
  header: "Budget",
  options: ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"],
};

/** The line the model gets when nobody answered a dialog that was opened. */
const NOBODY_ANSWERED =
  "Nobody answered: the dialog was dismissed or the run was stopped. Do not answer for the user: ask again, or go on without the answer.";

/** Call the tool as the host does, with a fresh `pi` and a scripted user; the dialogs and widgets come back with the result. */
async function ask(params: unknown, user: FakeCtxOptions, signal?: AbortSignal) {
  const pi = fakePi();
  pi.registerTool(askQuestionTool);
  const ui = fakeCtx(user);
  const result = await runTool(pi, ASK_QUESTION_TOOL, params, ui.ctx, signal);
  return { result, text: textOf(result), dialogs: ui.dialogs, widgets: ui.widgets, notifications: ui.notifications };
}

test("parseMultiSelection reads a multi-choice reply as option numbers: 1,3,4 names the 1st, 3rd and 4th option", () => {
  assert.deepEqual(parseMultiSelection("1,3,4", 5), { selected: [1, 3, 4], rejected: [] });
});

test("a single number picks one option", () => {
  assert.deepEqual(parseMultiSelection("2", 3), { selected: [2], rejected: [] });
});

test("spaces and a full-width comma (，) are separators too, and the picks come back in option order however they were typed", () => {
  assert.deepEqual(parseMultiSelection(" 3， 1 ", 3), { selected: [1, 3], rejected: [] });
});

test("a number typed twice is one pick", () => {
  assert.deepEqual(parseMultiSelection("1,1,2", 3), { selected: [1, 2], rejected: [] });
});

test("an empty reply picks nothing — not cancelled, just none", () => {
  assert.deepEqual(parseMultiSelection("", 4), { selected: [], rejected: [] });
  assert.deepEqual(parseMultiSelection(" , ", 4), { selected: [], rejected: [] });
});

test("a number with no such option is reported, not thrown, and the valid picks still count", () => {
  assert.deepEqual(parseMultiSelection("9", 3), { selected: [], rejected: ["9"] });
  assert.deepEqual(parseMultiSelection("1,abc,0", 3), { selected: [1], rejected: ["abc", "0"] });
});

test("a single-choice question opens one select dialog with the exact options, and the choice comes back to the model", async () => {
  const { result, text, dialogs } = await ask({ questions: [BUDGET] }, { select: ["medium — high reasoning"] });

  assert.deepEqual(dialogs, [{ method: "select", title: "Budget", options: ["large — xhigh reasoning", "medium — high reasoning", "small — medium reasoning"] }]);
  assert.equal(text, "Answers:\n1. Budget: medium — high reasoning");
  assert.deepEqual(result.details, {
    outcome: "answered",
    answers: [{ index: 1, question: BUDGET.question, header: "Budget", multi: false, status: "answered", answer: "medium — high reasoning" }],
  });
});

test("a multi-choice question opens one input dialog whose title and placeholder number the options, and the numbers typed come back as those options", async () => {
  const areas = { question: "Which areas matter most?", header: "Areas", multi: true, options: ["Setup and config", "Daily workflow", "Code review", "CI and releases"] };
  const { result, text, dialogs } = await ask({ questions: [areas] }, { input: ["1,3"] });

  assert.deepEqual(dialogs, [
    {
      method: "input",
      title: "Areas\n1. Setup and config\n2. Daily workflow\n3. Code review\n4. CI and releases\n\nReply with numbers separated by commas (e.g. 1,3).",
      placeholder: "1. Setup and config · 2. Daily workflow · 3. Code review · 4. CI and releases — reply with numbers separated by commas",
    },
  ]);
  assert.equal(text, "Answers:\n1. Areas: Setup and config; Code review");
  assert.deepEqual(result.details, {
    outcome: "answered",
    answers: [
      { index: 1, question: areas.question, header: "Areas", multi: true, status: "answered", answers: ["Setup and config", "Code review"], rejected: [] },
    ],
  });
});

test("in a multi-choice reply a number with no such option is reported next to the picks, and an empty reply means none", async () => {
  const areas = { question: "Which areas matter most?", options: ["Setup and config", "Code review", "CI and releases"], multi: true };
  const mistyped = await ask({ questions: [areas] }, { input: ["2,9"] });
  assert.equal(mistyped.text, "Answers:\n1. Which areas matter most?: Code review (not counted, no such option: 9)");

  const none = await ask({ questions: [areas] }, { input: [""] });
  assert.equal(none.text, "Answers:\n1. Which areas matter most?: (none)");
  assert.deepEqual(none.result.details, {
    outcome: "answered", // an empty reply is an answer — the dialog was not dismissed
    answers: [{ index: 1, question: areas.question, multi: true, status: "answered", answers: [], rejected: [] }],
  });
});

test("two questions open two dialogs in order, and both answers come back numbered", async () => {
  const areas = { question: "Which areas matter most?", header: "Areas", multi: true, options: ["Setup and config", "Code review", "CI and releases"] };
  const { text, dialogs } = await ask({ questions: [BUDGET, areas] }, { select: ["small — medium reasoning"], input: ["3"] });

  assert.deepEqual(
    dialogs.map((dialog) => [dialog.method, dialog.title.split("\n")[0]]),
    [
      ["select", "Budget"],
      ["input", "Areas"],
    ],
  );
  assert.equal(text, "Answers:\n1. Budget: small — medium reasoning\n2. Areas: CI and releases");
});

test("inside a subagent (header names a parent, and pi-web's pi-web:subagent entry is there) no dialog opens, even with a UI: the tool answers with text telling the agent to decide itself", async () => {
  const { result, text, dialogs, widgets, notifications } = await ask(
    { questions: [BUDGET] },
    { parentSession: "D:/sessions/--proj--/2026-01-01T00-00-00_parent.jsonl", select: ["small — medium reasoning"] },
  );

  assert.equal(text, "You are a subagent; do not ask a human. Decide, act, and report what you chose and why.");
  assert.deepEqual(dialogs, [], "no select, no input");
  assert.deepEqual(widgets, []);
  assert.deepEqual(notifications, []);
  assert.deepEqual(result.details, { outcome: "subagent", answers: [] });
  assert.equal(result.isError, undefined, "not an error: an instruction");
});

test("a forked session is not a subagent, though its header names a parent too (pi's /fork, pi-web's sidebar Fork): there the dialog opens", async () => {
  const { text, dialogs } = await ask({ questions: [BUDGET] }, { parentSession: "D:/sessions/--proj--/2026-01-01T00-00-00_source.jsonl", forked: true, select: ["large — xhigh reasoning"] });

  assert.deepEqual(dialogs, [{ method: "select", title: "Budget", options: BUDGET.options }]);
  assert.equal(text, "Answers:\n1. Budget: large — xhigh reasoning");
});

test("in a session without dialogs (hasUI false: print or JSON mode) nothing opens: the tool hands the questions back as plain text and tells the model to ask and wait", async () => {
  const areas = { question: "Which areas matter most?", header: "Areas", multi: true, options: ["Setup and config", "Code review"] };
  const { result, text, dialogs, widgets, notifications } = await ask(
    { questions: [BUDGET, areas] },
    { hasUI: false, select: ["large — xhigh reasoning"], input: ["1"] },
  );

  assert.deepEqual(dialogs, [], "no select, no input — scripted answers go unused");
  assert.deepEqual(widgets, []);
  assert.deepEqual(notifications, []);
  assert.equal(
    text,
    [
      "ask_question: this session has no dialog UI, so nothing was shown to the user. Ask the questions below in plain text in your reply, " +
        "then end your turn and wait for the user's answer. Do not answer them yourself.",
      "",
      "1. Budget: Which reasoning budget should pstack use?",
      "   - large — xhigh reasoning",
      "   - medium — high reasoning",
      "   - small — medium reasoning",
      "2. Areas: Which areas matter most? (any number of them)",
      "   - Setup and config",
      "   - Code review",
    ].join("\n"),
  );
  assert.deepEqual(result.details, { outcome: "no-ui", answers: [] });
});

test("a dismissed dialog (select answers undefined) is reported as cancelled, and the questions after it are not asked", async () => {
  const scope = { question: "Scope?", options: ["repo", "package"] };
  const style = { question: "Style?", options: ["a", "b"] };
  const { result, text, dialogs } = await ask({ questions: [BUDGET, scope, style] }, {}); // nothing scripted: every dialog is dismissed

  assert.deepEqual(dialogs, [{ method: "select", title: "Budget", options: BUDGET.options }], "only the first dialog opened");
  assert.equal(
    text,
    [
      "Answers:",
      "1. Budget: cancelled",
      "2. Scope?: not asked (cancelled)",
      "3. Style?: not asked (cancelled)",
      NOBODY_ANSWERED,
    ].join("\n"),
  );
  assert.deepEqual(result.details, {
    outcome: "cancelled",
    answers: [
      { index: 1, question: BUDGET.question, header: "Budget", multi: false, status: "cancelled" },
      { index: 2, question: "Scope?", multi: false, status: "not asked" },
      { index: 3, question: "Style?", multi: false, status: "not asked" },
    ],
  });
});

test("a dismissed multi-choice dialog is cancelled too, not an empty selection", async () => {
  const areas = { question: "Which areas matter most?", multi: true, options: ["a", "b"] };
  const { text, dialogs } = await ask({ questions: [areas] }, {});
  assert.deepEqual(dialogs, [{ method: "input", title: "Which areas matter most?\n1. a\n2. b\n\nReply with numbers separated by commas (e.g. 1,2).", placeholder: "1. a · 2. b — reply with numbers separated by commas" }]);
  assert.equal(text, `Answers:\n1. Which areas matter most?: cancelled\n${NOBODY_ANSWERED}`);
});

test("a call whose run was already stopped opens no dialog, and reports the questions cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  const { text, dialogs } = await ask(
    { questions: [BUDGET, { question: "Scope?", options: ["repo", "package"] }] },
    { select: ["large — xhigh reasoning"] },
    controller.signal,
  );

  assert.deepEqual(dialogs, [], "an already-aborted signal never reaches a dialog: nobody could close it");
  assert.equal(text, ["Answers:", "1. Budget: cancelled", "2. Scope?: not asked (cancelled)", NOBODY_ANSWERED].join("\n"));
});

test("each open dialog gets the call's AbortSignal, so Stop closes it instead of leaving it hanging", async () => {
  const controller = new AbortController();
  const { dialogs } = await ask(
    { questions: [BUDGET, { question: "Areas?", options: ["a", "b"], multi: true }] },
    { select: ["small — medium reasoning"], input: ["1"] },
    controller.signal,
  );
  assert.deepEqual(
    dialogs.map((dialog) => [dialog.method, dialog.signal]),
    [
      ["select", controller.signal],
      ["input", controller.signal],
    ],
  );
});

test("Cursor's spellings work as they are: allow_multiple or multiSelect means multi, and options given as { label } objects are their labels", async () => {
  const cursor = { question: "Which areas matter most?", options: [{ label: "Setup and config" }, { label: "Code review" }], allow_multiple: true };
  const { text, dialogs } = await ask({ questions: [cursor] }, { input: ["2"] });

  assert.deepEqual(dialogs, [
    {
      method: "input",
      title: "Which areas matter most?\n1. Setup and config\n2. Code review\n\nReply with numbers separated by commas (e.g. 1,2).",
      placeholder: "1. Setup and config · 2. Code review — reply with numbers separated by commas",
    },
  ]);
  assert.equal(text, "Answers:\n1. Which areas matter most?: Code review");

  const camel = await ask({ questions: [{ ...cursor, multiSelect: true, allow_multiple: undefined }] }, { input: ["1,2"] });
  assert.equal(camel.dialogs[0]!.method, "input");
  assert.equal(camel.text, "Answers:\n1. Which areas matter most?: Setup and config; Code review");
});

test("prepareArguments folds the Cursor spellings before validation, so { label } options pass the schema", () => {
  const fold = askQuestionTool.prepareArguments!;
  assert.deepEqual(
    fold({ questions: [{ question: "Q", options: [{ label: "a" }, { label: "b" }], multiSelect: true }] }),
    { questions: [{ question: "Q", options: ["a", "b"], multi: true }] },
  );
  assert.deepEqual(fold({ questions: [{ question: "Q", header: "H", options: ["a"] }] }), { questions: [{ question: "Q", header: "H", options: ["a"] }] });
});

test("a call with no questions, or a question with nothing to choose from, is an error the model can fix — and no dialog opens", async () => {
  const empty = await ask({ questions: [] }, {});
  assert.equal(empty.result.isError, true);
  assert.equal(empty.text, "ask_question needs at least one question with options; pass { questions: [{ question, options, multi? }] }.");
  assert.deepEqual(empty.dialogs, []);

  const bare = await ask({ questions: [BUDGET, { question: "Which?", options: [] }] }, { select: ["large — xhigh reasoning"] });
  assert.equal(bare.result.isError, true);
  assert.equal(bare.text, 'ask_question: question 2 ("Which?") has no options; give it at least two to choose from.');
  assert.deepEqual(bare.dialogs, [], "checked before the first dialog, not after it");
});
