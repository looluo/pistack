import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureProfiles } from "../bridge/profiles.ts";
import { writeLock } from "../upstream/lock.ts";
import { FIXTURE_VERSION } from "./testing/fixture.ts";
import { main } from "./cli.ts";
import { createGeneratorFixture } from "./testing/fixture.ts";
import type { GeneratorFixture } from "./testing/fixture.ts";
import { paths, scanTree } from "./testing/scan.ts";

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

test("main() ships the real bridge: every non-test tools/bridge/*.ts byte-identical under extensions/, each ./x.ts import resolving in the tree", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build-real");
  assert.equal(main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir }), 0);

  // Independent walk of the source: top-level .ts files that are not tests (testing/ helpers are not modules).
  const bridgeDir = fileURLToPath(new URL("../bridge/", import.meta.url));
  const modules = readdirSync(bridgeDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts"))
    .map((e) => e.name)
    .sort();
  assert.ok(modules.includes("pstack-bridge.ts"), "the entry the manifest names");
  assert.deepEqual(paths(scanTree(join(outDir, "extensions"))), modules);
  for (const name of modules) {
    const source = readFileSync(join(bridgeDir, name));
    assert.ok(readFileSync(join(outDir, "extensions", name)).equals(source), `${name} copied verbatim`);
    for (const match of source.toString("utf8").matchAll(/from "(\.\/[^"]+)"/g)) {
      assert.ok(existsSync(join(outDir, "extensions", match[1]!)), `${name}: import ${match[1]} resolves inside extensions/`);
    }
  }
  for (const name of readdirSync(bridgeDir)) {
    if (name.endsWith(".test.ts") || name === "testing") assert.ok(!existsSync(join(outDir, "extensions", name)), `${name} is not shipped`);
  }
});

test("the Profiles main() emits satisfy the bridge's self-write contract: written once, then a user's edits are kept", (t) => {
  const fx = fixture(t);
  const outDir = join(fx.root, "build-profiles");
  assert.equal(main({ lockPath: fx.lockPath, cacheDir: fx.cacheDir, upstreamDir: fx.upstreamDir, outDir }), 0);
  const agentDir = mkdtempSync(join(tmpdir(), "pistack-cli-agent-"));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  const sourcesDir = join(outDir, "agents");
  const three = ["poteto-agent.md", "comment-sicko.md", "pstack-worker.md"];

  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), { written: three, kept: [], missing: [] }, "generator and bridge agree on the marker");
  for (const name of three) assert.ok(readFileSync(join(agentDir, "agents", name)).equals(readFileSync(join(sourcesDir, name))), `${name} byte-identical`);

  const mine = join(agentDir, "agents", "pstack-worker.md");
  const edited = `${readFileSync(mine, "utf8")}Edited by the user.\n`;
  writeFileSync(mine, edited);
  assert.deepEqual(ensureProfiles({ agentDir, sourcesDir }), { written: [], kept: three, missing: [] }, "same version: untouched");
  assert.equal(readFileSync(mine, "utf8"), edited);
});
