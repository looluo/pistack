import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { readLock } from "../upstream/lock.ts";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { bareRepoPath, listTree } from "../upstream/git.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import { loadUpstreamFiles, UPSTREAM_DIR } from "./upstream.ts";
import { findDanglingLinks, rewriteLinks, webRepoUrl } from "./links.ts";
import type { TreeFile } from "./tree.ts";

/** The Lock's Ref and the web base the Upstream's generator links to (upstream `:17`). */
const REF = "ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8";
const BASE = "https://github.com/cursor/plugins";

function md(path: string, body: string): TreeFile {
  return { path, mode: 0o644, bytes: Buffer.from(body, "utf8") };
}

const BLOB = `${BASE}/blob/${REF}/pstack/`;
const TREE = `${BASE}/tree/${REF}/pstack/`;

const HELP = [
  "# poteto-help",
  "",
  "[guide 1](../../docs/guide/01-setup.md) is a file in the tree.",
  "[the README](../../README.md) is a file outside it.",
  "[playbooks](../../skills/poteto-mode/playbooks/) is a directory in the tree.",
  "[automations](../../automations/benny/) is a directory outside it.",
  "[with anchor](../../README.md#install) and [with query](../../README.md?tab=readme-ov-file).",
  "[mail](mailto:a@b.c) and [site](https://example.com/x) and [protocol-relative](//example.com/x).",
  "[escaping](../../../../elsewhere/README.md) leaves pstack.",
  "[typo](../../docs/guide/nope.md) exists nowhere.",
  "[fragment](#only-anchor), [this dir](./) and [itself](./SKILL.md).",
  "",
].join("\n");

/** A build tree with the link shapes that matter; the paths are real pstack paths. */
function buildTree(): TreeFile[] {
  return [
    md("skills/poteto-help/SKILL.md", HELP),
    md("docs/guide/01-setup.md", "# setup\n\n[README](../../README.md)\n"),
    md("skills/poteto-mode/playbooks/feature.md", "# feature\n\n[README](../../../README.md)\n"),
    // Not .md: `](` in code is not a link (the real tree has six such in .ts/.tla/.jpg files).
    { path: "skills/poteto-mode/scripts/watch-pr/render.ts", mode: 0o644, bytes: Buffer.from("const a = `](${url})`;\n") },
  ];
}

/** Everything under pstack/ at the Ref: the build tree plus what it leaves out. */
const PSTACK: string[] = [
  ...buildTree().map((f) => f.path),
  "README.md",
  "automations/benny/README.md",
  "automations/benny/FOR_AGENTS.md",
  "docs/harness/claude-code.md",
  "plugin.json",
];

function rewrite(files: TreeFile[], treePaths: Iterable<string> = PSTACK, repoUrl: string | null = BASE): { files: TreeFile[]; problems: string[] } {
  const problems: string[] = [];
  return { files: rewriteLinks(files, { ref: REF, repoUrl, treePaths, problems }), problems };
}

const text = (files: TreeFile[], path: string) => files.find((f) => f.path === path)!.bytes.toString("utf8");

test("rewriteLinks points a relative link that leaves the build tree but stays inside pstack at the pinned Ref: files to blob, directories to tree", () => {
  const input = buildTree();
  const { files, problems } = rewrite(input);
  assert.deepEqual(problems, []);
  const lines = text(files, "skills/poteto-help/SKILL.md").split("\n");
  assert.equal(lines[2], "[guide 1](../../docs/guide/01-setup.md) is a file in the tree.", "in-tree file: kept");
  assert.equal(lines[3], `[the README](${BLOB}README.md) is a file outside it.`);
  assert.equal(lines[4], "[playbooks](../../skills/poteto-mode/playbooks/) is a directory in the tree.", "in-tree directory: kept");
  assert.equal(lines[5], `[automations](${TREE}automations/benny) is a directory outside it.`);
  assert.equal(lines[6], `[with anchor](${BLOB}README.md#install) and [with query](${BLOB}README.md?tab=readme-ov-file).`);
  assert.equal(lines[7], "[mail](mailto:a@b.c) and [site](https://example.com/x) and [protocol-relative](//example.com/x).", "absolute URLs are not touched");
  assert.equal(lines[8], "[escaping](../../../../elsewhere/README.md) leaves pstack.", "a link that leaves pstack/ is not touched");
  assert.equal(lines[9], "[typo](../../docs/guide/nope.md) exists nowhere.", "a link to a path that exists nowhere is left for findDanglingLinks");
  assert.equal(lines[10], "[fragment](#only-anchor), [this dir](./) and [itself](./SKILL.md).");
  assert.equal(lines[11], "", "no trailing content added");
  assert.equal(text(files, "docs/guide/01-setup.md"), `# setup\n\n[README](${BLOB}README.md)\n`);
  assert.equal(text(files, "skills/poteto-mode/playbooks/feature.md"), `# feature\n\n[README](${BLOB}README.md)\n`, "resolved from the file's own directory");
  assert.equal(text(files, "skills/poteto-mode/scripts/watch-pr/render.ts"), "const a = `](${url})`;\n", "only .md files are rewritten");
  assert.equal(text(input, "skills/poteto-help/SKILL.md"), HELP, "the input is not mutated");
  assert.deepEqual(files.map((f) => f.mode), [0o644, 0o644, 0o644, 0o644]);
});

test("the rewrite needs a web URL for the Upstream: with none, a link it would rewrite is reported, not guessed", () => {
  const { files, problems } = rewrite(buildTree(), PSTACK, null);
  assert.deepEqual(problems, [
    "skills/poteto-help/SKILL.md links to ../../README.md, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
    "skills/poteto-help/SKILL.md links to ../../automations/benny/, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
    "skills/poteto-help/SKILL.md links to ../../README.md#install, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
    "skills/poteto-help/SKILL.md links to ../../README.md?tab=readme-ov-file, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
    "docs/guide/01-setup.md links to ../../README.md, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
    "skills/poteto-mode/playbooks/feature.md links to ../../../README.md, which is not in the build tree, and the Lock's repo is not a web URL to point it at",
  ]);
  assert.equal(text(files, "skills/poteto-help/SKILL.md"), HELP, "nothing is rewritten without a URL");
});

test("findDanglingLinks reports every relative link that resolves inside pstack but is absent from the tree — file and href — and nothing else", () => {
  assert.deepEqual(findDanglingLinks(buildTree(), PSTACK), [
    "skills/poteto-help/SKILL.md links to ../../README.md, which is not in the tree (pstack/README.md exists in the Upstream: rewrite it or copy it)",
    "skills/poteto-help/SKILL.md links to ../../automations/benny/, which is not in the tree (pstack/automations/benny exists in the Upstream: rewrite it or copy it)",
    "skills/poteto-help/SKILL.md links to ../../README.md#install, which is not in the tree (pstack/README.md exists in the Upstream: rewrite it or copy it)",
    "skills/poteto-help/SKILL.md links to ../../README.md?tab=readme-ov-file, which is not in the tree (pstack/README.md exists in the Upstream: rewrite it or copy it)",
    "skills/poteto-help/SKILL.md links to ../../docs/guide/nope.md, which is not in the tree (it is in neither the build tree nor the Upstream)",
    "docs/guide/01-setup.md links to ../../README.md, which is not in the tree (pstack/README.md exists in the Upstream: rewrite it or copy it)",
    "skills/poteto-mode/playbooks/feature.md links to ../../../README.md, which is not in the tree (pstack/README.md exists in the Upstream: rewrite it or copy it)",
  ]);
  const { files } = rewrite(buildTree());
  assert.deepEqual(findDanglingLinks(files, PSTACK), [
    "skills/poteto-help/SKILL.md links to ../../docs/guide/nope.md, which is not in the tree (it is in neither the build tree nor the Upstream)",
  ]);
});

test("webRepoUrl is the Lock's repo as a web base — no .git, no trailing slash — or null when it is not an http(s) URL", () => {
  assert.equal(webRepoUrl("https://github.com/cursor/plugins"), BASE);
  assert.equal(webRepoUrl("https://github.com/cursor/plugins/"), BASE);
  assert.equal(webRepoUrl("https://github.com/cursor/plugins.git"), BASE);
  assert.equal(webRepoUrl("https://github.com/cursor/plugins.git/"), BASE);
  assert.equal(webRepoUrl("D:/somewhere/upstream.git"), null);
  assert.equal(webRepoUrl("git@github.com:cursor/plugins"), null);
});

/**
 * The real tree at lock.ref: six relative links leave the build tree (the Upstream's Claude Code
 * adapter, its README, the Cursor-only automation pack) and are pointed at the pinned Ref; the
 * other 209 stay; nothing dangles. Reads the bare cache only; skips on a cold machine.
 */
test("the pinned Upstream: 6 links rewritten to the pinned Ref, the rest byte-identical, no dangling link", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const upstream = loadUpstreamFiles(cacheDir, lock.ref);
  const pstack = listTree(bareRepoPath(cacheDir), lock.ref, [UPSTREAM_DIR]).map((e) => e.path.slice(UPSTREAM_DIR.length + 1));
  assert.equal(pstack.length, 643, "every blob under pstack/ at the Ref");
  const { files, problems } = rewrite(upstream, pstack);
  assert.deepEqual(problems, []);
  const changed: string[] = [];
  files.forEach((f, i) => {
    if (f.bytes.equals(upstream[i].bytes)) return;
    changed.push(f.path);
    assert.ok(f.path.endsWith(".md"));
  });
  assert.deepEqual(changed, ["docs/guide/01-setup.md", "docs/guide/05-build-and-clean.md", "docs/guide/07-overnight.md", "skills/poteto-help/SKILL.md"]);
  /** `path` is the Upstream's text with exactly these hrefs swapped — nothing else in it changed. */
  const expect = (path: string, swaps: readonly [string, string][]) => {
    let want = text(upstream, path);
    for (const [from, to] of swaps) {
      assert.ok(want.includes(from), `${path} really has ${from}`);
      want = want.replaceAll(from, to);
    }
    assert.equal(text(files, path), want, path);
  };
  expect("docs/guide/01-setup.md", [["](../harness/claude-code.md)", `](${BLOB}docs/harness/claude-code.md)`]]);
  expect("docs/guide/05-build-and-clean.md", [["](../../agents/comment-sicko.md)", `](${BLOB}agents/comment-sicko.md)`]]);
  expect("docs/guide/07-overnight.md", [
    ["](../../automations/benny/README.md)", `](${BLOB}automations/benny/README.md)`],
    ["](../../automations/benny/FOR_AGENTS.md)", `](${BLOB}automations/benny/FOR_AGENTS.md)`],
  ]);
  expect("skills/poteto-help/SKILL.md", [
    ["](../../README.md)", `](${BLOB}README.md)`],
    ["](../../docs/harness/claude-code.md)", `](${BLOB}docs/harness/claude-code.md)`],
  ]);
  // Six links now point at the Ref — never at a branch.
  const atRef = files.map((f) => f.bytes.toString("utf8").match(/\/(?:blob|tree)\/[0-9a-f]{40}\/pstack\//g) ?? []).flat();
  assert.deepEqual(atRef, Array.from({ length: 6 }, () => `/blob/${REF}/pstack/`));
  assert.deepEqual(findDanglingLinks(files, pstack), []);
  // Once #5's Profiles are in the tree, the guide's link to comment-sicko resolves inside it and stays relative.
  const withProfiles = [...upstream, md("agents/comment-sicko.md", "---\nname: comment-sicko\n---\n")];
  assert.ok(text(rewrite(withProfiles, pstack).files, "docs/guide/05-build-and-clean.md").includes("](../../agents/comment-sicko.md)"));
});
