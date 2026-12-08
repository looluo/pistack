import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readLock } from "../upstream/lock.ts";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import type { TreeFile } from "./tree.ts";
import { injectAdapterLines, matchTerms, ROUTE_KEY } from "./inject.ts";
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

/** The line, word for word as ticket #4 specifies it (upstream `:128-130` with the host swapped). */
const LINE =
  "In pi-agent-electron, read [the pi-agent-electron adapter](../../docs/harness/pi-electron.md) once per session before you follow this skill. " +
  "It maps the Cursor names in pstack skills to pi-agent-electron.";
const ADAPTER_REL = "docs/harness/pi-electron.md";

function skill(name: string, body: string, mode: 0o644 | 0o755 = 0o644): TreeFile {
  return { path: `skills/${name}/SKILL.md`, mode, bytes: Buffer.from(body, "utf8") };
}

const USES_TASK = "Delegate the rest to a `Task`.\n";

test("injectAdapterLines puts the adapter line right after the H1 of every skill that uses Cursor names — blank line, line, blank line", () => {
  const files = [
    skill("alpha", `---\nname: alpha\n---\n\n# alpha\n\n${USES_TASK}`),
    skill("beta", "---\nname: beta\n---\n\n# beta\n\nPlain.\n"),
    md("skills/alpha/playbooks/feature.md", `# feature\n\n${USES_TASK}`),
    md("docs/guide/README.md", `# guide\n\n${USES_TASK}`),
  ];
  const out = injectAdapterLines(files, { adapterRel: ADAPTER_REL, problems: [] });
  const byPath = new Map(out.map((f) => [f.path, f]));
  assert.equal(
    byPath.get("skills/alpha/SKILL.md")!.bytes.toString("utf8"),
    `---\nname: alpha\n---\n\n# alpha\n\n${LINE}\n\n${USES_TASK}`,
  );
  assert.equal(byPath.get("skills/beta/SKILL.md")!.bytes.toString("utf8"), "---\nname: beta\n---\n\n# beta\n\nPlain.\n", "a skill with no Cursor name is not wrapped");
  assert.equal(byPath.get("skills/alpha/playbooks/feature.md")!.bytes.toString("utf8"), `# feature\n\n${USES_TASK}`, "only SKILL.md is touched");
  assert.equal(byPath.get("docs/guide/README.md")!.bytes.toString("utf8"), `# guide\n\n${USES_TASK}`);
  assert.equal(byPath.get("skills/alpha/SKILL.md")!.mode, 0o644);
  assert.equal(files[0].bytes.toString("utf8"), `---\nname: alpha\n---\n\n# alpha\n\n${USES_TASK}`, "the input is not mutated");
});

test("the adapter line is one blank line under the H1 however many blank lines or none followed it, and lands even at end of file", () => {
  const three = `---\nname: a\n---\n\n# a\n\n\n\n${USES_TASK}`;
  const none = `---\nname: a\n---\n\n# a\n${USES_TASK}`;
  const eof = "---\nname: a\ndescription: Delegate the rest to a `Task`.\n---\n\n# a"; // the Cursor name is in the frontmatter
  const one = (body: string) => injectAdapterLines([skill("a", body)], { adapterRel: ADAPTER_REL, problems: [] })[0].bytes.toString("utf8");
  assert.equal(one(three), `---\nname: a\n---\n\n# a\n\n${LINE}\n\n${USES_TASK}`);
  assert.equal(one(none), `---\nname: a\n---\n\n# a\n\n${LINE}\n\n${USES_TASK}`);
  assert.equal(one(eof), `---\nname: a\ndescription: Delegate the rest to a \`Task\`.\n---\n\n# a\n\n${LINE}\n\n`);
  // A `# ` line inside the frontmatter is a YAML comment, not the H1.
  assert.equal(
    one(`---\n# a comment, not a heading\nname: a\n---\n\n# a\n\n${USES_TASK}`),
    `---\n# a comment, not a heading\nname: a\n---\n\n# a\n\n${LINE}\n\n${USES_TASK}`,
  );
});

test("a CRLF skill gets CRLF line endings around the adapter line", () => {
  const out = injectAdapterLines([skill("a", `---\r\nname: a\r\n---\r\n\r\n# a\r\n\r\n${USES_TASK.replace(/\n/g, "\r\n")}`)], {
    adapterRel: ADAPTER_REL,
    problems: [],
  })[0].bytes.toString("utf8");
  assert.equal(out, `---\r\nname: a\r\n---\r\n\r\n# a\r\n\r\n${LINE}\r\n\r\n${USES_TASK.replace(/\n/g, "\r\n")}`);
  assert.ok(!/(?<!\r)\n/.test(out), "no bare LF in a CRLF file");
});

test("a skill that uses Cursor names but has no H1 is reported by name and left alone", () => {
  const problems: string[] = [];
  const noH1 = skill("how", `---\nname: how\n---\n\n${USES_TASK}`);
  const onlyComment = skill("why", `---\nname: why\n# why\n---\n\n${USES_TASK}`);
  const out = injectAdapterLines([noH1, onlyComment], { adapterRel: ADAPTER_REL, problems });
  assert.deepEqual(problems, ["skills/how/SKILL.md uses Cursor names but has no H1", "skills/why/SKILL.md uses Cursor names but has no H1"]);
  assert.ok(out[0].bytes.equals(noH1.bytes) && out[1].bytes.equals(onlyComment.bytes));
});

test("the link is relative to the skill's own directory, so it resolves to the adapter inside the tree", () => {
  const out = injectAdapterLines([skill("a", `# a\n\n${USES_TASK}`)], { adapterRel: "docs/harness/other.md", problems: [] })[0].bytes.toString("utf8");
  assert.ok(out.includes("](../../docs/harness/other.md)"), "adapterRel is linked as ../../<adapterRel>");
  assert.ok(!out.includes("claude-code"), "nothing of the Claude Code tree leaks into the line");
});

test("the pinned Upstream: the 23 wrapped SKILL.md carry the line right under their H1, and every other byte of the tree is the Upstream's", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const upstream = loadUpstreamFiles(cacheDir, lock.ref);
  const problems: string[] = [];
  const out = injectAdapterLines(upstream, { adapterRel: ADAPTER_REL, problems });
  assert.deepEqual(problems, []);
  assert.equal(out.length, upstream.length);
  const changed: string[] = [];
  out.forEach((f, i) => {
    const was = upstream[i];
    assert.equal(f.path, was.path);
    assert.equal(f.mode, was.mode, `${f.path} keeps its mode`);
    if (f.bytes.equals(was.bytes)) return;
    changed.push(f.path);
    const lines = f.bytes.toString("utf8").split("\n");
    const h1 = lines.findIndex((l) => l.startsWith("# "));
    assert.equal(lines[h1 + 1], "", `${f.path}: a blank line under the H1`);
    assert.equal(lines[h1 + 2], LINE, `${f.path}: the adapter line`);
    assert.equal(lines[h1 + 3], "", `${f.path}: a blank line after it`);
    assert.equal(f.bytes.toString("utf8").replace(`${LINE}\n\n`, ""), was.bytes.toString("utf8"), `${f.path}: nothing else changed`);
  });
  assert.deepEqual(changed, WRAPPED.map((skill) => `skills/${skill}/SKILL.md`));
});
