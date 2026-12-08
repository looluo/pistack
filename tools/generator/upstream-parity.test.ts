import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { bareRepoPath, listTree } from "../upstream/git.ts";
import { readLock } from "../upstream/lock.ts";
import { defaultCacheDir, LOCK_FILE, REPO_ROOT } from "../upstream/paths.ts";
import { git } from "../upstream/testing/fixture.ts";
import { UPSTREAM_FIXTURE_FILES } from "./testing/fixture.ts";

/**
 * `tools/generator/testing/upstream/` holds copies of Upstream blobs the generator fixture
 * commits into its tree (the generator script, `worktree-audit.sh`). This keeps each copy equal
 * to the pinned Ref's blob, by git blob id — so on a Bump that changes one, this fails first and
 * names it, before the snapshot tests that depend on it do. Reads the bare cache only; skips on
 * a cold machine (run `npm run upstream:fetch` first; CI does).
 */
test("the fixture's Upstream files are the pinned Ref's blobs, byte for byte", (t: TestContext) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const oids = new Map(listTree(bareRepoPath(cacheDir), lock.ref, UPSTREAM_FIXTURE_FILES.map(([path]) => path)).map((e) => [e.path, e]));
  assert.equal(oids.size, UPSTREAM_FIXTURE_FILES.length, "each fixture file exists in the pinned Ref");
  for (const [path, name] of UPSTREAM_FIXTURE_FILES) {
    const file = fileURLToPath(new URL(`./testing/upstream/${name}`, import.meta.url));
    const have = git(["hash-object", "--no-filters", file], REPO_ROOT).trim();
    const want = oids.get(path);
    assert.ok(want, `${path} is in the Ref`);
    assert.equal(have, want.oid, `${name} differs from the pinned Ref's ${path} (mode ${want.mode}): refresh the copy under tools/generator/testing/upstream/`);
  }
});
