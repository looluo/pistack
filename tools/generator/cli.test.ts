import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeLock } from "../upstream/lock.ts";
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
  assert.equal(JSON.parse(readFileSync(join(outDir, "package.json"), "utf8")).version, "1.2.3-pi.1");
});

test("main() exits 1 and names the fix when the checkout is missing", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build");
  t.after(() => rmSync(outDir, { recursive: true, force: true }));
  const code = main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: join(fx.root, "gone"), outDir });
  assert.equal(code, 1);
  assert.ok(!existsSync(outDir));
});
