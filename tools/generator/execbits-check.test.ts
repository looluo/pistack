import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeLock } from "../upstream/lock.ts";
import { REPO_ROOT } from "../upstream/paths.ts";
import { main as build } from "./cli.ts";
import type { CliOptions } from "./cli.ts";
import { checkExecBitsOnDisk, main } from "./execbits-check.ts";
import { ADAPTER_SOURCE } from "./manifest.ts";
import { createGeneratorFixture } from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";
import { EXPECTED_FILES, EXEC_FILE, PLAIN_FILE } from "./testing/fixture.ts";
import { scanTree } from "./testing/scan.ts";
import type { ExecMode, TreeFile } from "./tree.ts";
import { writeTree } from "./tree.ts";

const posix = process.platform !== "win32";
const at = (outDir: string, rel: string) => join(outDir, ...rel.split("/"));

/** A build tree as the generator writes it: one script git holds as 100755, plain files around it. */
const EXEC = "skills/alpha/scripts/run.sh";
const PLAIN = "skills/alpha/scripts/lib.ts";
const NESTED = "docs/guide/01-setup.md";
const FILES: TreeFile[] = [
  { path: EXEC, mode: 0o755, bytes: Buffer.from("#!/usr/bin/env bash\necho alpha\n") },
  { path: PLAIN, mode: 0o644, bytes: Buffer.from("export const lib = 1;\n") },
  { path: NESTED, mode: 0o644, bytes: Buffer.from("# setup\n") },
];
const EXPECTED: Record<string, ExecMode> = { [EXEC]: 0o755, [PLAIN]: 0o644, [NESTED]: 0o644 };

/** A scratch directory holding that tree, written exactly as `npm run build` writes one. */
function tree(t: TestContext): string {
  const tmp = mkdtempSync(join(tmpdir(), "pistack-execbits-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const outDir = join(tmp, "build");
  writeTree(outDir, FILES);
  return outDir;
}

test("on POSIX a tree the generator wrote passes; a dropped bit, an added one and a missing file are each named", { skip: !posix }, (t) => {
  const outDir = tree(t);
  assert.deepEqual(checkExecBitsOnDisk(outDir, EXPECTED), { platform: "posix", checked: 3, problems: [] });

  chmodSync(at(outDir, EXEC), 0o644);
  assert.deepEqual(checkExecBitsOnDisk(outDir, EXPECTED).problems, [`${EXEC} is 100755 in the build tree but 100644 on disk`]);

  chmodSync(at(outDir, EXEC), 0o755);
  chmodSync(at(outDir, PLAIN), 0o755);
  assert.deepEqual(checkExecBitsOnDisk(outDir, EXPECTED).problems, [`${PLAIN} is 100644 in the build tree but 100755 on disk`]);

  chmodSync(at(outDir, PLAIN), 0o644);
  rmSync(at(outDir, NESTED));
  const missing = checkExecBitsOnDisk(outDir, EXPECTED);
  assert.deepEqual(missing.problems, [`${NESTED} is in the build tree but missing on disk`]);
  assert.equal(missing.checked, 2, "a missing file is not counted as compared");
});

test("made to read NTFS anyway, the check sees real modes: the script is 644 on disk — the reason it is a no-op on Windows", { skip: posix }, (t) => {
  const outDir = tree(t);
  assert.deepEqual(checkExecBitsOnDisk(outDir, EXPECTED, { platform: "linux" }), {
    platform: "posix",
    checked: 3,
    problems: [`${EXEC} is 100755 in the build tree but 100644 on disk`],
  });
});

test("on win32 the check is a no-op: nothing is read, so a missing tree and a dropped bit are not its business", () => {
  assert.deepEqual(checkExecBitsOnDisk(join(tmpdir(), "pistack-not-there"), EXPECTED, { platform: "win32" }), {
    platform: "win32",
    checked: 0,
    problems: [],
  });
});

test("only files in the map are compared: a stray executable on disk is not reported", (t) => {
  const outDir = tree(t);
  const before = checkExecBitsOnDisk(outDir, EXPECTED, { platform: "linux" });
  assert.equal(before.checked, 3);
  mkdirSync(at(outDir, "stray"));
  writeFileSync(at(outDir, "stray/tool.sh"), "#!/bin/sh\necho stray\n");
  chmodSync(at(outDir, "stray/tool.sh"), 0o755);
  assert.deepEqual(checkExecBitsOnDisk(outDir, EXPECTED, { platform: "linux" }), before);
});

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

/** A web URL for the Lock's repo, so links that leave the tree have somewhere to point (the fixture's is a local bare repo). */
const REPO = "https://github.com/example/upstream";

interface Built extends GeneratorFixture {
  lockPath: string;
  outDir: string;
}

/** The generator fixture with a readable Lock, its tree already on disk exactly as `npm run build` leaves it. */
function built(t: TestContext): Built {
  const fx = createGeneratorFixture();
  t.after(fx.cleanup);
  const lockPath = join(fx.root, "upstream.lock.json");
  writeLock(lockPath, { ...fx.lock, repo: REPO });
  const outDir = join(fx.root, "build");
  // The generator's own CLI, pipeline and all: that is the tree `main()` below re-plans.
  assert.equal(capture(() => build({ lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir, bridgeDir: fx.bridgeDir })).result, 0);
  return { ...fx, lockPath, outDir };
}

function options(b: Built, overrides: Partial<CliOptions> = {}): CliOptions {
  return {
    lockPath: b.lockPath,
    cacheDir: b.cacheDir,
    upstreamDir: b.upstreamDir,
    outDir: b.outDir,
    bridgeDir: b.bridgeDir,
    adapterPath: join(REPO_ROOT, ...ADAPTER_SOURCE.split("/")),
    ...overrides,
  };
}

test("main() on Windows says it is skipped and exits 0, reading neither the Lock nor the tree", { skip: posix }, () => {
  // Nothing of this exists: a check that read anything would fail here.
  const nowhere = (name: string) => join(tmpdir(), `pistack-nowhere-${name}`);
  const { result, out, err } = capture(() =>
    main({ lockPath: nowhere("lock.json"), cacheDir: nowhere("cache"), upstreamDir: nowhere("checkout"), outDir: nowhere("build"), adapterPath: nowhere("adapter.md"), bridgeDir: nowhere("bridge") }),
  );
  assert.equal(result, 0);
  assert.deepEqual(err, []);
  assert.equal(out.length, 1);
  assert.match(out[0]!, /^execbits: skipped on Windows/);
});

test("main() exits 0 for the tree the generator wrote, and 1 naming the file once a mode on disk differs", { skip: !posix }, (t) => {
  const b = built(t);
  const fresh = capture(() => main(options(b)));
  assert.equal(fresh.result, 0, fresh.err.join("\n"));
  assert.deepEqual(fresh.err, []);
  // Every file on disk — counted by an independent walk — was compared, and the two the fixture's
  // git holds as 100755 (run.sh, worktree-audit.sh) are the executables.
  const onDisk = scanTree(b.outDir).length;
  assert.deepEqual(fresh.out, [`execbits: ${onDisk} files, 2 executable; on-disk modes match the build tree`]);
  assert.ok(onDisk >= EXPECTED_FILES.length, `the fixture tree is on disk (${onDisk} files)`); // never a vacuous "0 files"

  const script = at(b.outDir, EXEC_FILE);
  chmodSync(script, 0o644);
  const dropped = capture(() => main(options(b)));
  assert.equal(dropped.result, 1);
  assert.deepEqual(dropped.out, []);
  assert.deepEqual(dropped.err, [`execbits: FAIL ${EXEC_FILE} is 100755 in the build tree but 100644 on disk`]);

  chmodSync(script, 0o755);
  chmodSync(at(b.outDir, PLAIN_FILE), 0o755);
  const added = capture(() => main(options(b)));
  assert.equal(added.result, 1);
  assert.deepEqual(added.err, [`execbits: FAIL ${PLAIN_FILE} is 100644 in the build tree but 100755 on disk`]);
});

test("main() fails with the fix named when the bare cache is missing, as `npm run build` does", { skip: !posix }, (t) => {
  const b = built(t);
  const emptyCache = join(b.root, "empty-cache");
  mkdirSync(emptyCache);
  const { result, err } = capture(() => main(options(b, { cacheDir: emptyCache })));
  assert.equal(result, 1);
  assert.equal(err.length, 1);
  assert.match(err[0]!, /^execbits: bare cache .+upstream\.git does not hold .+; run `npm run upstream:fetch` first$/);
});
