import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeLock } from "../upstream/lock.ts";
import { REPO_ROOT } from "../upstream/paths.ts";
import { FIXTURE_VERSION, SKILL_TEXT } from "./testing/fixture.ts";
import { paths, scanTree } from "./testing/scan.ts";
import { main } from "./cli.ts";
import { createGeneratorFixture } from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";
import { adapterLine } from "./inject.ts";
import { ADAPTER_PATH, ADAPTER_SOURCE } from "./manifest.ts";
import { WORKTREE_AUDIT_PATH } from "./patch-worktree-audit.ts";

/** A web URL for the Lock's repo, so links that leave the tree have somewhere to point (tests use a local bare repo). */
const REPO = "https://github.com/example/upstream";
const ADAPTER_BYTES = readFileSync(join(REPO_ROOT, ...ADAPTER_SOURCE.split("/")));

function fixture(t: TestContext): GeneratorFixture & { lockPath: string } {
  const fx = createGeneratorFixture();
  t.after(fx.cleanup);
  const lockPath = join(fx.root, "upstream.lock.json");
  writeLock(lockPath, { ...fx.lock, repo: REPO });
  return { ...fx, lockPath };
}

function capture<T>(fn: () => T): { out: string[]; err: string[]; result: T } {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...args: unknown[]) => void out.push(args.join(" "));
  console.error = (...args: unknown[]) => void err.push(args.join(" "));
  try {
    return { out, err, result: fn() };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const read = (outDir: string, rel: string) => readFileSync(join(outDir, ...rel.split("/")));

test("main() runs the whole pipeline: adapter copied byte for byte, adapter line under the H1, links to the pinned Ref, script patched, checks green, exit 0", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const { result: code, out } = capture(() => main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir }));
  assert.equal(code, 0);

  // The Adapter is the source file, byte for byte, at docs/harness/pi-electron.md.
  assert.ok(read(outDir, ADAPTER_PATH).equals(ADAPTER_BYTES));
  // The profiles step rides along: three Profiles under agents/, each marked with the build version.
  for (const name of ["poteto-agent", "comment-sicko", "pstack-worker"]) {
    const profile = read(outDir, `agents/${name}.md`).toString("utf8");
    assert.match(profile, /^---\nname: /, `${name}.md is a Profile`);
    assert.ok(profile.includes(`\ngenerated_by: pstack-bridge ${FIXTURE_VERSION}-pi.1\n`), `${name}.md carries the bridge marker`);
  }
  // Injection: alpha uses a Cursor name and gets the line right under its H1; beta does not and is untouched.
  assert.equal(
    read(outDir, "skills/alpha/SKILL.md").toString("utf8"),
    `---\nname: alpha\n---\n\n# alpha\n\n${adapterLine(ADAPTER_PATH)}\n\nBody. Delegate the rest to a \`Task\`.\n`,
  );
  assert.equal(read(outDir, "skills/beta/SKILL.md").toString("utf8"), "---\nname: beta\n---\n\n# beta\n");
  // Links: the in-tree one stays relative; README.md, which the tree leaves out, points at the Lock's Ref.
  assert.equal(
    read(outDir, "docs/guide/README.md").toString("utf8"),
    `# guide\n\nStart with [page 1](./01-setup.md); the [README](${REPO}/blob/${fx.lock.ref}/pstack/README.md) has the rest.\n`,
  );
  // The script: no Cursor path, Pi's sessions dir, its exec bit kept.
  const script = read(outDir, WORKTREE_AUDIT_PATH).toString("utf8");
  assert.ok(!script.includes(".cursor/projects"));
  assert.ok(script.includes('\ntranscripts="$agent_dir/sessions/--$slug--"\n'));
  assert.ok(script.includes("rg -0 -l -e") && script.includes("xargs -0 stat"));
  assert.notEqual(script, readFileSync(join(fx.upstreamDir, "pstack", ...WORKTREE_AUDIT_PATH.split("/")), "utf8"), "the script was patched, not copied");

  // The summary names what was done.
  assert.equal(out.length, 2, out.join("\n"));
  // 14 files come from the fixture's Upstream (EXPECTED_FILES minus the 4 generated), plus the adapter and 3 Profiles.
  assert.match(out[0], new RegExp(`^build: pistack ${FIXTURE_VERSION}-pi.1 -> .+ \\(18 files, 2 executable\\)$`));
  assert.equal(
    out[1],
    `build: 2 skills, 1 SKILL.md with the adapter line; 1 link points at ${REPO}/blob/${fx.lock.ref.slice(0, 7)}/pstack/…; worktree-audit.sh reads Pi sessions`,
  );
});

test("main() prints every problem and exits 1 without writing a tree when a check is red", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  // An adapter without the row for the one Cursor name the fixture's skill uses.
  const adapterPath = join(fx.root, "adapter-without-row.md");
  writeFileSync(adapterPath, ADAPTER_BYTES.toString("utf8").replaceAll("`Task`", "`Agent`"));
  const { result: code, err } = capture(() => main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir, adapterPath }));
  assert.equal(code, 1);
  assert.deepEqual(err, ["build: FAIL pi-electron adapter has no row for `Task`, used by alpha"]);
  assert.ok(!existsSync(outDir), "nothing is written on failure");
});

test("main() fails with the fix named when the Adapter source is missing", (t) => {
  const fx = fixture(t);
  const { result: code, err } = capture(() =>
    main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir: join(fx.root, "build"), adapterPath: join(fx.root, "gone.md") }),
  );
  assert.equal(code, 1);
  assert.equal(err.length, 1);
  assert.match(err[0], /^build: cannot read the Adapter .+gone\.md/);
});

test("main() exits 1 and names the fix when the checkout is missing", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const { result: code, err } = capture(() => main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: join(fx.root, "gone"), outDir }));
  assert.equal(code, 1);
  assert.deepEqual(err, [`build: ${join(fx.root, "gone")} is not an Upstream checkout; run \`npm run upstream:fetch\` first`]);
  assert.ok(!existsSync(outDir));
});

test("the whole tree is exactly the copied files plus the adapter and the three Profiles — nothing else was added or dropped", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  assert.equal(main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir }), 0);
  const written = paths(scanTree(outDir));
  assert.deepEqual(written.filter((p) => p.startsWith("docs/guide/")), ["docs/guide/01-setup.md", "docs/guide/02-poteto-mode.md", "docs/guide/README.md", "docs/guide/images/pic.jpg"]);
  assert.deepEqual(written.filter((p) => !p.startsWith("docs/guide/")), [
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "agents/comment-sicko.md",
    "agents/poteto-agent.md",
    "agents/pstack-worker.md",
    ADAPTER_PATH,
    "extensions/pstack-bridge.ts",
    "package.json",
    "skills/alpha/SKILL.md",
    "skills/alpha/scripts/lib.ts",
    "skills/alpha/scripts/run.sh",
    "skills/beta/SKILL.md",
    WORKTREE_AUDIT_PATH,
  ]);
});
