import test from "node:test";
import assert from "node:assert/strict";
import { hasCachedCommit } from "../upstream/ensure.ts";
import { readLock } from "../upstream/lock.ts";
import { defaultCacheDir, LOCK_FILE } from "../upstream/paths.ts";
import { loadUpstreamFiles } from "../generator/upstream.ts";
import { COMMENT_SICKO_TEXT, POTETO_AGENT_TEXT } from "../generator/testing/fixture.ts";
import { COMMENT_SICKO_PATH } from "./comment-sicko.ts";
import { POTETO_AGENT_PATH } from "./poteto-agent.ts";
import { PROFILE_PATHS } from "./transform.ts";
import { driftReport } from "./testing/diff.ts";

/**
 * The conversion snapshots run on fixture literals; this keeps those literals honest. On a Bump
 * the bare cache holds the new Ref first, so this fails here with the changed lines of the
 * Upstream files — the hint to update the fixture literals, after which the snapshot tests show
 * what moved in the converted Profiles. Reads the bare cache only, never the network; skips on
 * a cold machine (run `npm run upstream:fetch` first; CI does).
 */
test("the fixture's Upstream agent files are byte-identical to the pinned Ref's agents/*.md, which holds exactly those two", (t) => {
  const lock = readLock(LOCK_FILE);
  const cacheDir = defaultCacheDir();
  if (!hasCachedCommit(cacheDir, lock.ref)) {
    t.skip(`bare cache ${cacheDir} does not hold ${lock.ref} yet; run "npm run upstream:fetch" first`);
    return;
  }
  const agents = loadUpstreamFiles(cacheDir, lock.ref, ["agents"]);
  assert.deepEqual(
    agents.map((f) => f.path).sort(),
    PROFILE_PATHS.slice(0, 2),
    "the pinned Upstream's agents/ is exactly the two conversion sources",
  );
  const text = Object.fromEntries(agents.map((f) => [f.path, f.bytes.toString("utf8")]));
  assert.equal(text[POTETO_AGENT_PATH], POTETO_AGENT_TEXT, driftReport(`Upstream ${POTETO_AGENT_PATH} vs fixture`, POTETO_AGENT_TEXT, text[POTETO_AGENT_PATH]));
  assert.equal(text[COMMENT_SICKO_PATH], COMMENT_SICKO_TEXT, driftReport(`Upstream ${COMMENT_SICKO_PATH} vs fixture`, COMMENT_SICKO_TEXT, text[COMMENT_SICKO_PATH]));
});
