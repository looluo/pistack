import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ensureUpstream, readPluginVersion } from "./ensure.ts";
import type { UpstreamEvent } from "./ensure.ts";
import { createUpstreamFixture, git } from "./testing/fixture.ts";
import type { UpstreamFixture } from "./testing/fixture.ts";

function fixture(t: TestContext): UpstreamFixture {
  const fx = createUpstreamFixture();
  t.after(fx.cleanup);
  return fx;
}

function pluginVersion(dir: string): string {
  return JSON.parse(readFileSync(join(dir, "pstack", "plugin.json"), "utf8")).version;
}

test("ensureUpstream fetches the Ref at depth 1 into the bare cache and checks it out as a plain tree", (t) => {
  const fx = fixture(t);
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, "checkout");
  const events: UpstreamEvent[] = [];
  const result = ensureUpstream({
    lock: { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 },
    cacheDir,
    checkoutDir,
    seedDir: null,
    archiveDir: null,
    onEvent: (e) => events.push(e),
  });

  assert.deepEqual(result, { checkoutDir, version: "0.0.1", source: "origin" });
  assert.equal(pluginVersion(checkoutDir), "0.0.1");
  assert.ok(existsSync(join(checkoutDir, "pstack", "skills", "demo", "SKILL.md")));
  assert.ok(existsSync(join(checkoutDir, "scripts", "tool.sh")));
  assert.ok(!existsSync(join(checkoutDir, ".git")), "checkout is a plain tree, not a git repo");

  const bare = join(cacheDir, "upstream.git");
  assert.equal(git(["--git-dir", bare, "cat-file", "-t", fx.first], fx.root).trim(), "commit");
  assert.equal(git(["--git-dir", bare, "rev-parse", "--is-shallow-repository"], fx.root).trim(), "true");
  assert.match(git(["--git-dir", bare, "ls-tree", fx.first, "scripts/tool.sh"], fx.root), /^100755/, "exec bit lives in git, not on disk");
  assert.deepEqual(events.map((e) => e.type), ["fetch", "checkout"]);
});

test("readPluginVersion reads pstack/plugin.json from a checkout", (t) => {
  const fx = fixture(t);
  assert.equal(readPluginVersion(fx.work), "0.0.2");
  assert.throws(() => readPluginVersion(fx.root), /plugin\.json/);
});
