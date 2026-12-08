import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { readLock } from "../upstream/lock.ts";
import { defaultCacheDir, LOCK_FILE, REPO_ROOT } from "../upstream/paths.ts";
import { git } from "../upstream/testing/fixture.ts";
import type { Lock } from "../upstream/lock.ts";
import { EXEC_FILE, createGeneratorFixture, PLAIN_FILE } from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";
import { ADAPTER_PATH, ADAPTER_SOURCE } from "./manifest.ts";
import { injectAdapterLines } from "./inject.ts";
import { rewriteLinks } from "./links.ts";
import { loadUpstreamFiles, UPSTREAM_DIR } from "./upstream.ts";
import { UPSTREAM_GENERATOR_SCRIPT } from "./terms.ts";
import { bareRepoPath, listTree } from "../upstream/git.ts";
import { patchWorktreeAuditIn, WORKTREE_AUDIT_PATH } from "./patch-worktree-audit.ts";
import { runChecks } from "./checks.ts";
import type { TreeFile } from "./tree.ts";

/** One fixture per process: it costs ~3 s of git calls, and every test treats it as read-only. */
let shared: GeneratorFixture | undefined;
function fixture(): GeneratorFixture {
  shared ??= createGeneratorFixture();
  return shared;
}
test.after(() => {
  shared?.cleanup();
  shared = undefined;
});

const ADAPTER_BYTES = readFileSync(join(REPO_ROOT, ...ADAPTER_SOURCE.split("/")));

/** The tree as the pipeline hands it to the checks: copied files, the adapter, the adapter line, links rewritten. */
function tree(fx: GeneratorFixture, lock: Lock = fx.lock): TreeFile[] {
  const problems: string[] = [];
  const pstack = listTree(bareRepoPath(fx.cacheDir), lock.ref, [UPSTREAM_DIR]).map((e) => e.path.slice(UPSTREAM_DIR.length + 1));
  const withAdapter: TreeFile[] = [...loadUpstreamFiles(fx.cacheDir, lock.ref), { path: ADAPTER_PATH, mode: 0o644, bytes: ADAPTER_BYTES }];
  const rewritten = rewriteLinks(injectAdapterLines(withAdapter, { adapterRel: ADAPTER_PATH, problems }), {
    ref: lock.ref,
    repoUrl: "https://github.com/cursor/plugins",
    treePaths: pstack,
    problems,
  });
  assert.deepEqual(problems, [], "the fixture itself injects and rewrites cleanly");
  return rewritten;
}

function check(files: readonly TreeFile[], lock: Lock, cacheDir: string): string[] {
  const problems: string[] = [];
  runChecks({ files, lock, cacheDir, problems });
  return problems;
}

const edit = (files: readonly TreeFile[], path: string, change: (bytes: Buffer) => Buffer): TreeFile[] =>
  files.map((f) => (f.path === path ? { ...f, bytes: change(f.bytes) } : f));

test("runChecks is green on the tree the pipeline produces from the fixture", () => {
  const fx = fixture();
  assert.deepEqual(check(tree(fx), fx.lock, fx.cacheDir), []);
});

test("check 1 — TERMS parity: a key the Upstream's script has and TERMS lacks is red, and a cold cache says how to warm it", () => {
  const fx = fixture();
  const files = tree(fx);
  // A second "cache": a bare repo whose one commit holds the generator script with a 23rd term.
  const cacheDir = join(fx.root, "mutated-cache");
  const bare = bareRepoPath(cacheDir);
  const upstreamScript = readFileSync(join(fx.upstreamDir, "scripts", "generate-pstack-harness-trees.mjs"), "utf8");
  const gpt = '  { key: "gpt-", re: /\\bgpt-\\d/ },\n';
  assert.ok(upstreamScript.includes(gpt), "the fixture script has the gpt- entry");
  const mutated = join(fx.root, "mutated.mjs");
  writeFileSync(mutated, upstreamScript.replace(gpt, `${gpt}  { key: "new-tool", re: /new-tool/ },\n`));
  git(["init", "-q", "--bare", bare], fx.root);
  const oid = git(["--git-dir", bare, "hash-object", "-w", mutated], fx.root).trim();
  git(["--git-dir", bare, "update-index", "--add", "--cacheinfo", `100644,${oid},${UPSTREAM_GENERATOR_SCRIPT}`], fx.root);
  const treeOid = git(["--git-dir", bare, "write-tree"], fx.root).trim();
  const ref = git(["--git-dir", bare, "commit-tree", treeOid, "-m", "23 terms"], fx.root).trim();
  const problems = check(files, { ...fx.lock, ref }, cacheDir);
  assert.ok(
    problems.some((p) => p.includes("TERMS") && p.includes('"new-tool"') && p.includes("terms.ts")),
    problems.join("\n"),
  );
  // Cold cache: nothing to read the script from.
  const cold = join(fx.root, "cold-cache");
  mkdirSync(cold, { recursive: true });
  const coldProblems = check(files, fx.lock, cold);
  assert.ok(coldProblems.some((p) => p.includes("TERMS") && p.includes("npm run upstream:fetch")), coldProblems.join("\n"));
});

test("check 2 — coverage: a TERMS key a skill uses that the adapter does not spell is red, key and skills named", () => {
  const fx = fixture();
  const files = tree(fx);
  const withoutRow = edit(files, ADAPTER_PATH, (b) => Buffer.from(b.toString("utf8").replaceAll("`Task`", "`Agent`"), "utf8"));
  const problems = check(withoutRow, fx.lock, fx.cacheDir);
  assert.ok(problems.includes("pi-electron adapter has no row for `Task`, used by alpha"), problems.join("\n"));
  const noAdapter = check(
    files.filter((f) => f.path !== ADAPTER_PATH),
    fx.lock,
    fx.cacheDir,
  );
  assert.ok(noAdapter.some((p) => p.includes(ADAPTER_PATH) && p.includes("not in the build tree")), noAdapter.join("\n"));
});

test("check 3 — frontmatter: name must equal the folder, be lowercase hyphenated, at most 64 characters", () => {
  const fx = fixture();
  const files = tree(fx);
  const renamed = files.map((f) => (f.path === "skills/alpha/SKILL.md" ? { ...f, path: "skills/delta/SKILL.md" } : f));
  let problems = check(renamed, fx.lock, fx.cacheDir);
  assert.ok(problems.includes('skills/delta/SKILL.md has name "alpha", not its folder name delta'), problems.join("\n"));

  const upper = [...files, { path: "skills/Bad_Name/SKILL.md", mode: 0o644 as const, bytes: Buffer.from("---\nname: Bad_Name\n---\n\n# bad\n") }];
  problems = check(upper, fx.lock, fx.cacheDir);
  assert.ok(problems.includes("skills/Bad_Name is not lowercase words joined by hyphens, at most 64 characters"), problems.join("\n"));

  const long = "a".repeat(65);
  problems = check([...files, { path: `skills/${long}/SKILL.md`, mode: 0o644 as const, bytes: Buffer.from(`---\nname: ${long}\n---\n\n# long\n`) }], fx.lock, fx.cacheDir);
  assert.ok(problems.includes(`skills/${long} is not lowercase words joined by hyphens, at most 64 characters`), problems.join("\n"));
});

test("check 4 — no dangling relative link: a linked file deleted from the tree is red, with file and href", () => {
  const fx = fixture();
  const files = tree(fx);
  const problems = check(
    files.filter((f) => f.path !== "docs/guide/01-setup.md"),
    fx.lock,
    fx.cacheDir,
  );
  assert.ok(
    problems.some((p) => p.startsWith("docs/guide/README.md links to ./01-setup.md, which is not in the tree")),
    problems.join("\n"),
  );
});

test("check 5 — exec bits: a copied file whose mode differs from the Upstream's ls-tree mode is red; a dropped one too", () => {
  const fx = fixture();
  const files = tree(fx);
  const flipped = files.map((f) => (f.path === EXEC_FILE ? { ...f, mode: 0o644 as const } : f.path === PLAIN_FILE ? { ...f, mode: 0o755 as const } : f));
  const problems = check(flipped, fx.lock, fx.cacheDir);
  assert.ok(problems.includes(`${EXEC_FILE} is 100755 in the Upstream but 100644 in the build tree`), problems.join("\n"));
  assert.ok(problems.includes(`${PLAIN_FILE} is 100644 in the Upstream but 100755 in the build tree`), problems.join("\n"));
  const dropped = check(files.filter((f) => f.path !== WORKTREE_AUDIT_PATH), fx.lock, fx.cacheDir);
  assert.ok(dropped.some((p) => p.startsWith(`${WORKTREE_AUDIT_PATH} is in the Upstream but not in the build tree`)), dropped.join("\n"));
  // A generated file is never compared with the Upstream: it has no Upstream mode.
  assert.ok(!check(files, fx.lock, fx.cacheDir).some((p) => p.includes("agents/")), "generated files are outside check 5");
});

test("runChecks reports every failing check at once — parity, coverage, frontmatter, links, exec bits — without throwing", () => {
  const fx = fixture();
  const files = tree(fx);
  const broken = files
    .filter((f) => f.path !== "docs/guide/01-setup.md")
    .map((f) =>
      f.path === EXEC_FILE ? { ...f, mode: 0o644 as const } : f.path === ADAPTER_PATH ? { ...f, bytes: Buffer.from("# no rows\n") } : f,
    );
  const problems = check(broken, fx.lock, fx.cacheDir);
  const rank = (prefix: string) => problems.findIndex((p) => p.startsWith(prefix));
  assert.ok(rank("pi-electron adapter has no row for") >= 0, problems.join("\n"));
  assert.ok(rank("docs/guide/README.md links to") >= 0, problems.join("\n"));
  assert.ok(rank(`${EXEC_FILE} is 100755`) >= 0, problems.join("\n"));
  assert.ok(rank("pi-electron adapter has no row for") < rank("docs/guide/README.md links to"), "coverage before links");
  assert.ok(rank("docs/guide/README.md links to") < rank(`${EXEC_FILE} is 100755`), "links before exec bits");
  assert.equal(problems.length, new Set(problems).size, "no duplicate lines");
  assert.ok(!problems.some((p) => /package\.json|CHANGELOG|LICENSE/.test(p)), "generated files are not check targets");
});

/** The real tree at lock.ref passes all five checks once the pipeline's steps have run. Skips on a cold machine. */
test("the pinned Upstream: after the adapter, the adapter line, the link rewrite and the worktree-audit patch, all five checks are green", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const problems: string[] = [];
  const withAdapter: TreeFile[] = [...loadUpstreamFiles(cacheDir, lock.ref), { path: ADAPTER_PATH, mode: 0o644, bytes: ADAPTER_BYTES }];
  const files = rewriteLinks(patchWorktreeAuditIn(injectAdapterLines(withAdapter, { adapterRel: ADAPTER_PATH, problems })), {
    ref: lock.ref,
    repoUrl: "https://github.com/cursor/plugins",
    treePaths: listTree(bareRepoPath(cacheDir), lock.ref, [UPSTREAM_DIR]).map((e) => e.path.slice(UPSTREAM_DIR.length + 1)),
    problems,
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(check(files, lock, cacheDir), []);
});
