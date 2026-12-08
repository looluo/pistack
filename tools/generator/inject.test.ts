import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readLock } from "../upstream/lock.ts";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import type { TreeFile } from "./tree.ts";
import { matchTerms, ROUTE_KEY } from "./inject.ts";
import { loadUpstreamFiles } from "./upstream.ts";

function md(path: string, body: string): TreeFile {
  return { path, mode: 0o644, bytes: Buffer.from(body, "utf8") };
}

const OTHER_SKILL = md("skills/interrogate/SKILL.md", "---\nname: interrogate\n---\n\n# interrogate\n");

test("matchTerms lists, per skill, the TERMS keys its .md files use — in TERMS order, from every .md under the skill, not SKILL.md alone", () => {
  const files = [
    md("skills/alpha/SKILL.md", "---\nname: alpha\n---\n\n# alpha\n\nSpawn a `Task` and open a TodoList.\n"),
    md("skills/alpha/playbooks/feature.md", "Ask the user with AskQuestion.\n"),
    md("skills/alpha/scripts/tool.ts", "export const Task = `AskQuestion`;\n"), // not .md
    md("skills/beta/SKILL.md", "---\nname: beta\n---\n\n# beta\n\nPlain.\n"),
    md("docs/guide/README.md", "Uses `Task` too, but is not a skill.\n"),
  ];
  assert.deepEqual([...matchTerms(files)], [
    ["alpha", ["`Task`", "`AskQuestion`", "todolist"]],
    ["beta", []],
  ]);
});

test("a skill that names another skill bare — \"the **name** skill\" or `/name` — without a `(../name/` link on that line routes (the Upstream's ROUTE_KEY)", () => {
  // architect is one of the six real skills wrapped for routing alone (upstream-pstack.md §2).
  const bare = md("skills/architect/SKILL.md", "---\nname: architect\n---\n\n# architect\n\nThen run `/interrogate` on it.\n");
  const bold = md("skills/architect/SKILL.md", "---\nname: architect\n---\n\n# architect\n\nThen apply the **interrogate** skill to it.\n");
  const linked = md("skills/architect/SKILL.md", "---\nname: architect\n---\n\n# architect\n\nThen run [the **interrogate** skill](../interrogate/SKILL.md) on it.\n");
  const linkedElsewhere = md("skills/architect/SKILL.md", "---\nname: architect\n---\n\n# architect\n\nSee [interrogate](../interrogate/SKILL.md).\n\nThen run `/interrogate`.\n");
  const self = md("skills/architect/SKILL.md", "---\nname: architect\n---\n\n# architect\n\nRun `/architect` again.\n");
  assert.deepEqual(matchTerms([bare, OTHER_SKILL]).get("architect"), [ROUTE_KEY]);
  assert.deepEqual(matchTerms([bold, OTHER_SKILL]).get("architect"), [ROUTE_KEY]);
  assert.deepEqual(matchTerms([linked, OTHER_SKILL]).get("architect"), [], "a link to the skill on the same line is not a bare route");
  assert.deepEqual(matchTerms([linkedElsewhere, OTHER_SKILL]).get("architect"), [ROUTE_KEY], "the link must be on the line that names the skill");
  assert.deepEqual(matchTerms([self, OTHER_SKILL]).get("architect"), [], "naming itself is not a route");
  assert.equal(ROUTE_KEY, "Run another pstack skill", "the key the adapter must spell, as in the Upstream");
});

/**
 * The real tree at lock.ref: 23 of the 60 skills use Cursor names or route to another skill —
 * the list upstream-pstack.md §2 records from the Upstream's own generator. Reads the bare cache
 * only; skips on a cold machine (run `npm run upstream:fetch` first; CI does).
 */
const WRAPPED = [
  "architect",
  "arena",
  "automate-me",
  "create-formal-verification-skill",
  "create-verification-skill",
  "figure-it-out",
  "how",
  "interrogate",
  "maintain-formal-verification-skill",
  "maintain-verification-skill",
  "make-bot-ui",
  "no-comments",
  "no-prose",
  "poteto-help",
  "poteto-mode",
  "principle-type-system-discipline",
  "recall",
  "reflect",
  "setup-pstack",
  "show-me-your-work",
  "swarm",
  "teach",
  "technical-writing",
];

test("the pinned Upstream: exactly the 23 skills the Upstream generator wraps use Cursor names, out of 60", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const terms = matchTerms(loadUpstreamFiles(cacheDir, lock.ref));
  const skills = [...terms.keys()];
  assert.equal(skills.length, 60);
  assert.deepEqual(
    skills.filter((skill) => terms.get(skill)!.length > 0),
    WRAPPED,
  );
  // Keys the Upstream's own skills use (upstream-pstack.md §7): `readonly: true` only in `how`,
  // `environment: "cloud"` only in `swarm`, `comment-sicko` only in `no-comments`; architect routes alone.
  assert.deepEqual(terms.get("how"), ["`Task`", "generalPurpose", "`readonly: true`"]);
  assert.deepEqual(terms.get("no-comments"), ["`Task`", "comment-sicko", ROUTE_KEY]);
  assert.deepEqual(terms.get("architect"), [ROUTE_KEY]);
  assert.deepEqual(terms.get("swarm"), [
    "`Task`",
    "todolist",
    "generalPurpose",
    '`environment: "cloud"`',
    "cloud_base_branch",
    "`run_in_background: true`",
    "claude-",
    "inherit-parent",
    "pstack-models.mdc",
    ".cursor/rules/",
    ROUTE_KEY,
  ]);
  const users = (key: string) => skills.filter((skill) => terms.get(skill)!.includes(key));
  assert.deepEqual(users("`readonly: true`"), ["how"]);
  assert.deepEqual(users('`environment: "cloud"`'), ["swarm"]);
  assert.deepEqual(users("comment-sicko"), ["no-comments"]);
  assert.deepEqual(users("grok-"), [], "gpt- and grok- are in TERMS but no skill uses them");
});
