import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readLock } from "../upstream/lock.ts";
import { bareRepoPath, readBlobs } from "../upstream/git.ts";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import { extractTermsKeysFromScript, TERMS, UPSTREAM_GENERATOR_SCRIPT } from "./terms.ts";

/**
 * A stand-in for the Upstream generator script, in its exact shape: the `TERMS` array literal
 * holds one `{ key, re }` object per line, keys are double-quoted with `\"` escapes, regexes
 * carry backslashes and their own quotes, and the literal closes with `];` at column 0.
 */
function fixtureScript(keys: string[]): string {
  return [
    "#!/usr/bin/env node",
    'import { readFileSync } from "node:fs";',
    "const LINK = /\\]\\(([^)\\s]+)\\)/g;",
    "const TERMS = [",
    ...keys.map((key) => `  { key: ${JSON.stringify(key)}, re: /x|\\by/ },`),
    "];",
    'const ROUTE_KEY = "Run another pstack skill";',
    "",
  ].join("\n");
}

test("extractTermsKeysFromScript reads the key of every TERMS entry out of the generator script text", () => {
  const script = [
    "#!/usr/bin/env node",
    'import { readFileSync } from "node:fs";',
    "const LINK = /\\]\\(([^)\\s]+)\\)/g;",
    "const TERMS = [",
    "  { key: \"`Task`\", re: /`Task`|\\bTask (tool|subagent|call)/ },",
    "  { key: \"`AskQuestion`\", re: /AskQuestion/ },",
    "  { key: \"`environment: \\\"cloud\\\"`\", re: /environment: \"(cloud|local)\"/ },",
    "  { key: \"pstack-models.mdc\", re: /pstack-models\\.mdc/ },",
    "];",
    'const ROUTE_KEY = "Run another pstack skill";',
    "",
  ].join("\n");
  assert.deepEqual(extractTermsKeysFromScript(script), [
    "`Task`",
    "`AskQuestion`",
    '`environment: "cloud"`',
    "pstack-models.mdc",
  ]);
});

test("extractTermsKeysFromScript returns as many keys as the script holds, 23 included, in order", () => {
  const keys = [...TERMS.map((t) => t.key), "a-23rd-key"];
  assert.equal(keys.length, 23);
  assert.deepEqual(extractTermsKeysFromScript(fixtureScript(keys)), keys);
  assert.deepEqual(extractTermsKeysFromScript(fixtureScript([])), []);
  // The parity assertion itself (see the cache test below) goes red on that 23rd Upstream term.
  assert.throws(
    () => assert.deepEqual(TERMS.map((t) => t.key), extractTermsKeysFromScript(fixtureScript(keys))),
    /strictly deep-equal/,
  );
  // Order is the script's, not sorted: the adapter check reports keys in the Upstream's order.
  assert.deepEqual(extractTermsKeysFromScript(fixtureScript(["b", "a"])), ["b", "a"]);
});

test("extractTermsKeysFromScript does not read a key: from before the literal or a quoted string in a regex", () => {
  const script = [
    'const OTHER = [{ key: "not-a-term", re: /x/ }];',
    "const TERMS = [",
    '  { key: "z-", re: /key: "nope"|\\]/ },',
    '  { key: "a-", re: /x/ },',
    "];",
    'const AFTER = [{ key: "also-not-a-term" }];',
  ].join("\n");
  assert.deepEqual(extractTermsKeysFromScript(script), ["z-", "a-"]);
});

test("extractTermsKeysFromScript fails loudly when the script has no TERMS array literal", () => {
  assert.throws(() => extractTermsKeysFromScript("const OTHER = [];\n"), /no `const TERMS = \[`/);
  assert.throws(() => extractTermsKeysFromScript("const TERMS = [\n  { key: \"a\", re: /x/ },\n"), /unterminated/);
  assert.throws(() => extractTermsKeysFromScript("const TERMS = [\n  { re: /x/ },\n];\n"), /entry without a key.*line 2/);
  assert.throws(() => extractTermsKeysFromScript(""), /no `const TERMS = \[`/);
});

test("TERMS holds 22 entries, each a key with a regex, and the keys are unique", () => {
  assert.equal(TERMS.length, 22);
  for (const term of TERMS) {
    assert.equal(typeof term.key, "string");
    assert.ok(term.key.length > 0);
    assert.ok(term.re instanceof RegExp);
  }
  assert.equal(new Set(TERMS.map((t) => t.key)).size, TERMS.length);
  // A sample from the spec (upstream-pstack.md §2), not a copy of the implementation's shape.
  assert.equal(TERMS[0].key, "`Task`");
  assert.equal(TERMS[21].key, "Cursor-only features");
  assert.ok(TERMS[2].re.test("Open a TodoList"), "todolist regex is case-insensitive");
  assert.ok(!TERMS[2].re.test("todowrite"));
});

/**
 * Plan §5 / ticket #3: "TERMS 与上游逐项相等". The expected keys come from the Upstream's own
 * script at the Lock's Ref in the bare cache — never from this repo — so a 23rd key added
 * Upstream turns this red until TERMS is bumped. Reads the cache only: on a cold machine it
 * skips (run `npm run upstream:fetch` first; CI does).
 */
test("TERMS keys equal, one for one and in order, the TERMS array in the Upstream generator script at lock.ref", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const [script] = readBlobs(bareRepoPath(cacheDir), lock.ref, [UPSTREAM_GENERATOR_SCRIPT]);
  if (!script) {
    t.skip(`${lock.ref} has no ${UPSTREAM_GENERATOR_SCRIPT} in the bare cache; run "npm run upstream:fetch" first`);
    return;
  }
  const upstream = extractTermsKeysFromScript(script.toString("utf8"));
  assert.equal(upstream.length, TERMS.length, `upstream has ${upstream.length} TERMS, pistack has ${TERMS.length}`);
  assert.deepEqual(TERMS.map((term) => term.key), upstream);
});
