import test from "node:test";
import assert from "node:assert/strict";
import { COMMENT_SICKO_TEXT } from "../generator/testing/fixture.ts";
import { convertCommentSicko } from "./comment-sicko.ts";
import { driftReport } from "./testing/diff.ts";

/** The build-tree manifest version a Profile is marked with (the bridge, #6, reads it back). */
const VERSION = "1.2.3-pi.1";

/** Expected frontmatter, written here from plan §6 — never from the converter's output. */
const EXPECTED_FRONTMATTER = [
  "---",
  "name: comment-sicko",
  "description: A deranged comment-hater that savors deletion and condemns workaround code.",
  "tools: read, bash, edit, write, grep, find, ls",
  "load_skills: true",
  "mcp: off",
  `generated_by: pstack-bridge ${VERSION}`,
  "---",
  "",
].join("\n");

test("convertCommentSicko keeps name and description, adds tools, load_skills and mcp: off, and the generated_by marker", () => {
  const { frontmatter } = convertCommentSicko(COMMENT_SICKO_TEXT, VERSION);
  assert.equal(frontmatter, EXPECTED_FRONTMATTER, driftReport("agents/comment-sicko.md frontmatter", EXPECTED_FRONTMATTER, frontmatter));
});

test("every key is snake_case; no model, no is_background, no run_in_background (the Upstream has none)", () => {
  const { frontmatter } = convertCommentSicko(COMMENT_SICKO_TEXT, VERSION);
  const keys = frontmatter.split("\n").slice(1, -2).map((line) => line.slice(0, line.indexOf(":")));
  for (const key of keys) assert.match(key, /^[a-z][a-z0-9_]*$/, `${key} is snake_case`);
  for (const absent of ["model", "is_background", "run_in_background", "prompt_mode"]) assert.ok(!keys.includes(absent), `no ${absent}`);
});

test("the body is the Upstream text after its four frontmatter lines, verbatim", () => {
  const { body } = convertCommentSicko(COMMENT_SICKO_TEXT, VERSION);
  const upstreamBody = COMMENT_SICKO_TEXT.split("\n").slice(4).join("\n");
  assert.equal(body, upstreamBody, driftReport("agents/comment-sicko.md body", upstreamBody, body));
  assert.ok(body.startsWith("\n# Comment Sicko\n"), "persona heading kept");
  assert.ok(body.endsWith("Report only. Name touched files, deletion count, `MUST KILL` flags with one line each, and skips.\n"), "last line and its single trailing newline kept");
});
