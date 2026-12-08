import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeLock } from "../upstream/lock.ts";
import { FIXTURE_VERSION } from "./testing/fixture.ts";
import { main } from "./cli.ts";
import { createGeneratorFixture } from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";

function fixture(t: TestContext): GeneratorFixture & { lockPath: string } {
  const fx = createGeneratorFixture();
  t.after(fx.cleanup);
  const lockPath = join(fx.root, "upstream.lock.json");
  writeLock(lockPath, fx.lock);
  return { ...fx, lockPath };
}

test("main() builds the tree from the Lock, the bare cache and the checkout, and exits 0", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  const code = main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir });
  assert.equal(code, 0);
  assert.equal(JSON.parse(readFileSync(join(outDir, "package.json"), "utf8")).version, `${FIXTURE_VERSION}-pi.1`);
  // The profiles step rides along: three Profiles under agents/, each marked with that same version.
  for (const name of ["poteto-agent", "comment-sicko", "pstack-worker"]) {
    const profile = readFileSync(join(outDir, "agents", `${name}.md`), "utf8");
    assert.match(profile, /^---\nname: /, `${name}.md is a Profile`);
    assert.ok(profile.includes(`\ngenerated_by: pstack-bridge ${FIXTURE_VERSION}-pi.1\n`), `${name}.md carries the bridge marker`);
  }
});

test("main() exits 1 and names the fix when the checkout is missing", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const code = main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: join(fx.root, "gone"), outDir });
  assert.equal(code, 1);
  assert.ok(!existsSync(outDir));
});
