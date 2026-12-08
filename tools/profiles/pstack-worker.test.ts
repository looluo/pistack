import test from "node:test";
import assert from "node:assert/strict";
import { PSTACK_WORKER_PATH, renderPstackWorker } from "./pstack-worker.ts";
import { driftReport } from "./testing/diff.ts";

/** The build-tree manifest version a Profile is marked with (the bridge, #6, reads it back). */
const VERSION = "1.2.3-pi.1";

/**
 * Expected file, written here from the ticket (ADR 0003): `tools` omitted so the host's default
 * set applies, `load_skills: true` and `mcp: on` so workers keep what `general-purpose` lacks,
 * `run_in_background: false`, a short generic prompt.
 */
const EXPECTED = [
  "---",
  "name: pstack-worker",
  "description: General-purpose pstack worker for the Agent tool. It keeps the session's MCP servers and the pstack skill catalog. Use it whenever a pstack skill dispatches a subagent with `generalPurpose` or names no `subagent_type`.",
  "load_skills: true",
  "mcp: on",
  "run_in_background: false",
  `generated_by: pstack-bridge ${VERSION}`,
  "---",
  "",
  "You are a pstack worker: a general-purpose delegate that a pstack skill spawned through the Agent tool. Work autonomously on the delegated task. Your skill catalog lists the pstack skills with their locations; read the `SKILL.md` of each skill the task names and follow it as the task requires. Keep the final answer concise and include important files, decisions, and remaining risks.",
  "",
].join("\n");

test("renderPstackWorker fills the template: the pstack-worker Profile that takes generalPurpose and unstated dispatches", () => {
  const text = renderPstackWorker(VERSION);
  assert.equal(text, EXPECTED, driftReport(PSTACK_WORKER_PATH, EXPECTED, text));
});

test("every key is snake_case, tools is omitted (host default set), no placeholder is left behind, no CR in the output", () => {
  const text = renderPstackWorker(VERSION);
  const lines = text.split("\n");
  const keys = lines.slice(1, lines.indexOf("---", 1)).map((line) => line.slice(0, line.indexOf(":")));
  for (const key of keys) assert.match(key, /^[a-z][a-z0-9_]*$/, `${key} is snake_case`);
  assert.ok(!keys.includes("tools"), "tools omitted");
  assert.ok(!text.includes("{{"), "no template placeholder left");
  assert.ok(!text.includes("\r"), "LF only, whatever the checkout's line endings");
});

test("the version reaches the file only through the generated_by marker", () => {
  const other = renderPstackWorker("9.9.9-pi.3");
  const expectedOther = EXPECTED.replace(`generated_by: pstack-bridge ${VERSION}`, "generated_by: pstack-bridge 9.9.9-pi.3");
  assert.equal(other, expectedOther, driftReport(PSTACK_WORKER_PATH, expectedOther, other));
});
