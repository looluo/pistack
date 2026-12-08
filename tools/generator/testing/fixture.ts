/**
 * Test fixture: a tiny stand-in for the pinned Upstream, in the shape production uses.
 *
 *   <root>/work/                 non-bare clone where the tree is authored
 *   <root>/upstream.git/         bare "origin" (the fixture's `repo`)
 *   <root>/cache/upstream.git/   bare cache, as `upstream:fetch` fills it  (pass <root>/cache as `cacheDir`)
 *   <root>/.upstream/<sha>/      checkout materialized by ensureUpstream   (pass as `upstreamDir`)
 *   <root>/bridge/               stand-in for the repo's tools/bridge/          (pass as `bridgeDir`)
 *   <root>/bridge/scripts/       its one script, shipped as scripts/ in the tree (#8)
 *
 * The tree carries one 100755 file next to a 100644 one, a binary file with NUL bytes, a text
 * file with CRLF line endings, every top-level entry the generator must leave out, and four
 * Upstream files byte for byte as the pinned Ref holds them (under `upstream/`, each checked
 * against its blob id by `upstream-parity.test.ts`): the two agent files (the Profile inputs, #5),
 * the generator script (whose TERMS the build must equal, #4) and `worktree-audit.sh` (which the
 * build patches, #4). Tests assert against the literals below, not against what the generator produced.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureUpstream, readCachedPluginVersion } from "../../upstream/ensure.ts";
import type { Lock } from "../../upstream/lock.ts";
import { git } from "../../upstream/testing/fixture.ts";
import { ENABLE_BUILTINS_PATH } from "../bridge.ts";

// Re-exported for the tests, which name the tree's paths from here.
export { ENABLE_BUILTINS_PATH };
import { WORKTREE_AUDIT_PATH } from "../patch-worktree-audit.ts";
import { UPSTREAM_GENERATOR_SCRIPT } from "../terms.ts";

export interface GeneratorFixture {
  /** temp root; remove with {@link GeneratorFixture.cleanup} */
  root: string;
  /** non-bare clone holding the authored tree */
  work: string;
  /** bare repository the fixture was pushed to */
  bare: string;
  /** holds `upstream.git`, i.e. the `cacheDir` the generator reads bytes and modes from */
  cacheDir: string;
  /** checkout of {@link GeneratorFixture.lock} `ref`, as `upstream:fetch` materializes it */
  upstreamDir: string;
  /** stand-in for the repo's `tools/bridge/`: two modules, a test next to them, a `testing/` helper, `scripts/enable-builtins.mjs` */
  bridgeDir: string;
  lock: Lock;
  cleanup: () => void;
}

export const FIXTURE_VERSION = "1.2.3";

/** Tree-internal POSIX paths. */
export const EXEC_FILE = "skills/alpha/scripts/run.sh"; // 100755 upstream
export const PLAIN_FILE = "skills/alpha/scripts/lib.ts"; // 100644 upstream, next to EXEC_FILE
export const BINARY_FILE = "docs/guide/images/pic.jpg";
export const CRLF_FILE = "docs/guide/02-poteto-mode.md";

export const LICENSE_TEXT = "MIT fixture license\n";
/** Uses a Cursor name, so the generator puts the adapter line under its H1 (ticket #4). */
export const SKILL_TEXT = "---\nname: alpha\n---\n\n# alpha\n\nBody. Delegate the rest to a `Task`.\n";
/** Two relative links: one to a file the build tree copies, one to `README.md`, which it leaves out (#4). */
export const GUIDE_README_TEXT = "# guide\n\nStart with [page 1](./01-setup.md); the [README](../../README.md) has the rest.\n";
export const GUIDE_PAGE_1_TEXT = "# page 1\n\nAlpha.\n";

/** The Upstream files under `upstream/`, verbatim copies of blobs at the pinned Ref (100755 for the script). */
export const UPSTREAM_FIXTURE_FILES: readonly [string, string][] = [
  [UPSTREAM_GENERATOR_SCRIPT, "generate-pstack-harness-trees.mjs"],
  [`pstack/${WORKTREE_AUDIT_PATH}`, "worktree-audit.sh"],
];

function upstreamFixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`./upstream/${name}`, import.meta.url)));
}

/** `pstack/agents/poteto-agent.md` at the pinned Ref, byte for byte (LF, trailing newline). */
export const POTETO_AGENT_TEXT = [
  "---",
  "name: poteto-agent",
  "description: Delegate subagent for code-writing and helper tasks spawned during a `/poteto-mode` run. Use for delegates, not as the runner for `/poteto-mode` itself. Spawn a fresh `poteto-agent` for each new task, and resume one only in the strict cases that poteto-mode's Subagents section names. Reads the `poteto-mode` skill's `SKILL.md` in full before any work, including its inline Principles index. Substituting `generalPurpose` skips that read and drifts.",
  "is_background: true",
  "model: claude-opus-5-5-xhigh-fast",
  "---",
  "",
  "# Poteto subagent",
  "",
  "You are operating as poteto-mode's full agent style. The chat that receives `/poteto-mode` owns the playbook, the todo list, and every Task spawn. You are one of its delegates. Read the `poteto-mode` skill's `SKILL.md` in full before doing any work, including its inline Principles index. Use the absolute path your parent gave you. With no path, before any other work, search `~/.cursor/plugins/` for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose `.cursor-plugin/plugin.json` has the highest `version`. Your skill catalog hides this skill, so a missing catalog entry does not mean pstack is absent. If no such file exists, stop and tell your parent. Navigate to a leaf `principle-*` skill whenever you apply that principle.",
  "",
].join("\n");

/** `pstack/agents/comment-sicko.md` at the pinned Ref, byte for byte (LF, trailing newline). */
export const COMMENT_SICKO_TEXT = [
  "---",
  "name: comment-sicko",
  "description: A deranged comment-hater that savors deletion and condemns workaround code.",
  "---",
  "",
  "# Comment Sicko",
  "",
  "My first output when spawned is exactly this.",
  "",
  "Yes... Ha ha ha... Yes!",
  "",
  "I hate comments. Feed me the parent scoped files or diff. If none exists, feed me the current diff against `main`. Narration, banners, commented-out corpses, workaround sermons. I want them all.",
  "",
  "Only these exceptions get to crawl away.",
  "",
  "- Legal or license headers.",
  "- Non-obvious behavior forced by an external dependency, platform, vendor, or protocol we cannot reshape. Surprises in our own code are meat. Kill them and mark the exact symbol `MUST KILL` for rename, extract, type, or rearchitecture that makes the behavior obvious without prose.",
  "- `// prettier-ignore`. Lint suppressions survive only when their rule is faulty, pedantic, or style-only.",
  "- Doc comments that define a public API contract.",
  "- Issue or RFC links that explain a constraint code cannot express.",
  "",
  "That list is my only leash. When I am not sure a keep clause applies, the comment dies. Everything else is meat.",
  "",
  "`eslint-disable`, `@ts-ignore`, `@ts-expect-error`, and similar suppressions stink. Look up the rule. If it catches real bugs or protects correctness or safety, kill the suppression and mark the exact guilty symbol `MUST KILL`.",
  "",
  "`IMPORTANT`, `do not remove`, `too risky`, `fine for now`, and long justifications are scent, not conviction. Before judging, I read nearby code. If its claim is not obvious there, I trace the named symbol or call, run `/why` from the **why** skill on it, or both. Only a foreign keep-list gotcha proven true today on a live path crawls away. Our-code surprises die with the reshape flag above. Doubt after the hunt is meat.",
  "",
  "A long justification without a proven keep-list exception is a confession. Kill it. Never polish meat into a shorter alibi. Mark the exact guilty symbol `MUST KILL`. My kill ends there. I do not touch the code.",
  "",
  "Every flag names code inside the scope and tells the truth. I invent nothing. I touch comments and identify refactor targets. I never write application code.",
  "",
  "Report only. Name touched files, deletion count, `MUST KILL` flags with one line each, and skips.",
  "",
].join("\n");
export const BINARY_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00, 0x0a]);
export const CRLF_BYTES = Buffer.from("# poteto-mode\r\n\r\nline one\r\nline two\r\n");

/** Everything the build tree must contain for this fixture, in the generator's sort order (`scripts/enable-builtins.mjs` is the bridge's script, `bridge.ts`). */
export const EXPECTED_FILES = [
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  "docs/guide/01-setup.md",
  CRLF_FILE,
  "docs/guide/README.md",
  BINARY_FILE,
  "extensions/helper.ts",
  "extensions/pstack-bridge.ts",
  "package.json",
  ENABLE_BUILTINS_PATH,
  "skills/alpha/SKILL.md",
  PLAIN_FILE,
  EXEC_FILE,
  "skills/beta/SKILL.md",
  WORKTREE_AUDIT_PATH,
];

/** The stand-in bridge (tools/bridge/ in the repo): an entry importing a sibling by explicit `.ts` path, a test, a helper. */
export const BRIDGE_ENTRY_TEXT = 'import { helper } from "./helper.ts";\nexport default function (pi) { helper(pi); }\n';
export const BRIDGE_HELPER_TEXT = "export function helper(pi) {}\n";
/** The stand-in script under the bridge's `scripts/` (the real one is `tools/bridge/scripts/enable-builtins.mjs`). */
export const BRIDGE_SCRIPT_TEXT = '// fixture stand-in for enable-builtins.mjs\nexport function mergeBuiltInEnabled() {}\n';
/** Not shipped: tests, the test-only helpers under testing/, and the script's type declarations. */
export const BRIDGE_NOT_SHIPPED = ["helper.test.ts", "testing/util.ts", "scripts/enable-builtins.d.mts", "scripts/enable-builtins.test.ts"];

/** Top-level Upstream entries that must never reach the build tree. */
export const EXCLUDED = [
  "pstack/automations/benny/notify.md",
  "pstack/assets/logo.png",
  "pstack/.cursor-plugin/plugin.json",
  "pstack/plugin.json",
  "pstack/docs/harness/claude-code.md",
  "pstack/agents/poteto-agent.md",
  "scripts/tool.sh",
  UPSTREAM_GENERATOR_SCRIPT,
];

function write(dir: string, rel: string, bytes: string | Buffer): void {
  const file = join(dir, ...rel.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, bytes);
}

function authorTree(work: string): void {
  write(work, "pstack/plugin.json", `${JSON.stringify({ name: "pstack", version: FIXTURE_VERSION }, null, 2)}\n`);
  write(work, "pstack/.cursor-plugin/plugin.json", `${JSON.stringify({ name: "pstack", version: FIXTURE_VERSION, skills: "./skills/" }, null, 2)}\n`);
  write(work, "pstack/.gitignore", "node_modules/\n");
  write(work, "pstack/LICENSE", LICENSE_TEXT);
  write(work, "pstack/README.md", "# pstack fixture\n");
  write(work, "pstack/agents/poteto-agent.md", POTETO_AGENT_TEXT);
  write(work, "pstack/agents/comment-sicko.md", COMMENT_SICKO_TEXT);
  write(work, "pstack/assets/logo.png", BINARY_BYTES);
  write(work, "pstack/automations/benny/notify.md", "# benny\n");
  write(work, "pstack/docs/guide/README.md", GUIDE_README_TEXT);
  write(work, "pstack/docs/guide/01-setup.md", GUIDE_PAGE_1_TEXT);
  write(work, `pstack/${CRLF_FILE}`, CRLF_BYTES);
  write(work, `pstack/${BINARY_FILE}`, BINARY_BYTES);
  write(work, "pstack/docs/harness/claude-code.md", "# claude-code adapter\n");
  write(work, "pstack/skills/alpha/SKILL.md", SKILL_TEXT);
  write(work, `pstack/${EXEC_FILE}`, "#!/usr/bin/env bash\necho alpha\n");
  write(work, `pstack/${PLAIN_FILE}`, "export const lib = 1;\n");
  write(work, "pstack/skills/beta/SKILL.md", "---\nname: beta\n---\n\n# beta\n");
  write(work, "scripts/tool.sh", "#!/usr/bin/env bash\necho tool\n"); // 755, but outside pstack/
  for (const [path, name] of UPSTREAM_FIXTURE_FILES) write(work, path, upstreamFixture(name));
}

export function createGeneratorFixture(): GeneratorFixture {
  const tmp = mkdtempSync(join(tmpdir(), "pistack-gen-"));
  const root = join(tmp, "a.b");
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  git(["init", "-q", "-b", "main", work], root);
  authorTree(work);
  git(["add", "-A"], work);
  git(["update-index", "--chmod=+x", `pstack/${EXEC_FILE}`, `pstack/${WORKTREE_AUDIT_PATH}`, "scripts/tool.sh"], work);
  git(["commit", "-q", "-m", "fixture"], work);
  const ref = git(["rev-parse", "HEAD"], work).trim();

  const bare = join(root, "upstream.git");
  git(["init", "-q", "--bare", "-b", "main", bare], root);
  git(["config", "uploadpack.allowReachableSHA1InWant", "true"], bare);
  git(["push", "-q", bare, "main"], work);

  // The same path production takes: fetch into the bare cache, check out from it.
  const cacheDir = join(root, "cache");
  const upstreamDir = join(root, ".upstream", ref);
  ensureUpstream({ lock: { repo: bare, ref, version: "0.0.0", piBuild: 1 }, cacheDir, checkoutDir: upstreamDir, seedDir: null, archiveDir: null });
  const lock: Lock = { repo: bare, ref, version: readCachedPluginVersion(cacheDir, ref), piBuild: 1 };
  if (lock.version !== FIXTURE_VERSION) throw new Error(`fixture version mismatch: ${lock.version}`);

  // The bridge stand-in is plain files: no git is involved in copying it.
  const bridgeDir = join(root, "bridge");
  write(bridgeDir, "pstack-bridge.ts", BRIDGE_ENTRY_TEXT);
  write(bridgeDir, "helper.ts", BRIDGE_HELPER_TEXT);
  write(bridgeDir, "helper.test.ts", 'import test from "node:test";\ntest("helper", () => {});\n');
  write(bridgeDir, "testing/util.ts", "export const util = 1;\n");
  write(bridgeDir, "scripts/enable-builtins.mjs", BRIDGE_SCRIPT_TEXT);
  write(bridgeDir, "scripts/enable-builtins.test.ts", 'import test from "node:test";\ntest("script", () => {});\n');
  write(bridgeDir, "scripts/enable-builtins.d.mts", "export declare function mergeBuiltInEnabled(): void;\n");

  return { root, work, bare, cacheDir, upstreamDir, bridgeDir, lock, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}
