import test from "node:test";
import assert from "node:assert/strict";
import { hasCachedCommit, readCachedPluginVersion } from "./ensure.ts";
import { readLock } from "./lock.ts";
import { defaultCacheDir, LOCK_FILE } from "./paths.ts";

/**
 * Plan §4: "测试断言 lock.version == 上游 pstack/plugin.json version".
 * Reads the bare cache only — never the network — so on a cold machine it skips
 * (run `npm run upstream:fetch` first; CI does).
 */
test("the Lock's version equals the cached Upstream's pstack/plugin.json version", (t) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  assert.equal(readCachedPluginVersion(cacheDir, lock.ref), lock.version);
});
