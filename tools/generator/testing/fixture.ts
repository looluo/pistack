/**
 * Test fixture: a tiny stand-in for the pinned Upstream, in the shape production uses.
 *
 *   <root>/work/                 non-bare clone where the tree is authored
 *   <root>/upstream.git/         bare "origin" (the fixture's `repo`)
 *   <root>/cache/upstream.git/   bare cache, as `upstream:fetch` fills it  (pass <root>/cache as `cacheDir`)
 *   <root>/.upstream/<sha>/      checkout materialized by ensureUpstream   (pass as `upstreamDir`)
 *   <root>/bridge/               stand-in for the repo's tools/bridge/          (pass as `bridgeDir`)
 *
 * The tree carries one 100755 file next to a 100644 one, a binary file with NUL bytes, a text
 * file with CRLF line endings, and every top-level entry the generator must leave out.
 * Tests assert against the literals below, not against what the generator produced.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureUpstream, readCachedPluginVersion } from "../../upstream/ensure.ts";
import type { Lock } from "../../upstream/lock.ts";
import { git } from "../../upstream/testing/fixture.ts";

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
  /** stand-in for the repo's `tools/bridge/`: two modules, a test next to them, a `testing/` helper */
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
export const SKILL_TEXT = "---\nname: alpha\n---\n\n# alpha\n\nBody.\n";
export const BINARY_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x00, 0x0a]);
export const CRLF_BYTES = Buffer.from("# poteto-mode\r\n\r\nline one\r\nline two\r\n");

/** Everything the build tree must contain for this fixture, in the generator's sort order. */
export const EXPECTED_FILES = [
  "CHANGELOG.md",
  "LICENSE",
  "README.md",
  CRLF_FILE,
  "docs/guide/README.md",
  BINARY_FILE,
  "extensions/helper.ts",
  "extensions/pstack-bridge.ts",
  "package.json",
  "skills/alpha/SKILL.md",
  PLAIN_FILE,
  EXEC_FILE,
  "skills/beta/SKILL.md",
];

/** The stand-in bridge (tools/bridge/ in the repo): an entry importing a sibling by explicit `.ts` path, a test, a helper. */
export const BRIDGE_ENTRY_TEXT = 'import { helper } from "./helper.ts";\nexport default function (pi) { helper(pi); }\n';
export const BRIDGE_HELPER_TEXT = "export function helper(pi) {}\n";
/** Not shipped: tests, and the test-only helpers under testing/. */
export const BRIDGE_NOT_SHIPPED = ["helper.test.ts", "testing/util.ts"];

/** Top-level Upstream entries that must never reach the build tree. */
export const EXCLUDED = [
  "pstack/automations/benny/notify.md",
  "pstack/assets/logo.png",
  "pstack/.cursor-plugin/plugin.json",
  "pstack/plugin.json",
  "pstack/docs/harness/claude-code.md",
  "pstack/agents/poteto-agent.md",
  "scripts/tool.sh",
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
  write(work, "pstack/agents/poteto-agent.md", "---\nname: poteto-agent\n---\n");
  write(work, "pstack/assets/logo.png", BINARY_BYTES);
  write(work, "pstack/automations/benny/notify.md", "# benny\n");
  write(work, "pstack/docs/guide/README.md", "# guide\n");
  write(work, `pstack/${CRLF_FILE}`, CRLF_BYTES);
  write(work, `pstack/${BINARY_FILE}`, BINARY_BYTES);
  write(work, "pstack/docs/harness/claude-code.md", "# claude-code adapter\n");
  write(work, "pstack/skills/alpha/SKILL.md", SKILL_TEXT);
  write(work, `pstack/${EXEC_FILE}`, "#!/usr/bin/env bash\necho alpha\n");
  write(work, `pstack/${PLAIN_FILE}`, "export const lib = 1;\n");
  write(work, "pstack/skills/beta/SKILL.md", "---\nname: beta\n---\n\n# beta\n");
  write(work, "scripts/tool.sh", "#!/usr/bin/env bash\necho tool\n"); // 755, but outside pstack/
}

export function createGeneratorFixture(): GeneratorFixture {
  const tmp = mkdtempSync(join(tmpdir(), "pistack-gen-"));
  const root = join(tmp, "a.b");
  const work = join(root, "work");
  mkdirSync(work, { recursive: true });
  git(["init", "-q", "-b", "main", work], root);
  authorTree(work);
  git(["add", "-A"], work);
  git(["update-index", "--chmod=+x", `pstack/${EXEC_FILE}`, "scripts/tool.sh"], work);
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

  return { root, work, bare, cacheDir, upstreamDir, bridgeDir, lock, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}
