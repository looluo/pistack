import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildTree } from "../generator/build.ts";
import { createGeneratorFixture, EXPECTED_FILES, FIXTURE_VERSION } from "../generator/testing/fixture.ts";
import type { GeneratorFixture } from "../generator/testing/fixture.ts";
import { paths, scanTree } from "../generator/testing/scan.ts";
import { git } from "../upstream/testing/fixture.ts";
import { COMMENT_SICKO_PATH } from "./comment-sicko.ts";
import { POTETO_AGENT_PATH } from "./poteto-agent.ts";
import { ProfileError } from "./frontmatter.ts";
import { PSTACK_WORKER_PATH } from "./pstack-worker.ts";
import { transformProfiles } from "./transform.ts";

/** One fixture per process: it costs ~3 s of git calls, and every test treats it as read-only. */
let shared: GeneratorFixture | undefined;
function fixture(): GeneratorFixture {
  shared ??= createGeneratorFixture();
  return shared;
}
test.after(() => {
  shared?.cleanup();
  shared = undefined;
});

/** The three Profiles the build tree ships, and the marker line each carries (fixture version). */
const PROFILE_PATHS = [COMMENT_SICKO_PATH, POTETO_AGENT_PATH, PSTACK_WORKER_PATH];
const MARKER = `generated_by: pstack-bridge ${FIXTURE_VERSION}-pi.1`;

function read(outDir: string, rel: string): string {
  return readFileSync(join(outDir, ...rel.split("/"))).toString("utf8");
}

test("transformProfiles adds the three Profiles under agents/ — each 644, LF, marked with the build version — and leaves the copied files alone", () => {
  const fx = fixture();
  const outDir = join(fx.root, "build");
  const result = buildTree({ upstreamDir: fx.upstreamDir, lock: fx.lock, cacheDir: fx.cacheDir, outDir, bridgeDir: fx.bridgeDir, transform: transformProfiles });

  assert.deepEqual(paths(scanTree(outDir)), [...EXPECTED_FILES, ...PROFILE_PATHS].sort(), "copied files + the three Profiles, nothing else");
  assert.equal(result.files, EXPECTED_FILES.length + 3);
  for (const path of PROFILE_PATHS) assert.equal(result.execBits[path], 0o644, `${path} is 644`);

  for (const path of PROFILE_PATHS) {
    const text = read(outDir, path);
    assert.ok(text.startsWith("---\n"), `${path} opens with frontmatter`);
    assert.ok(text.includes(`\n${MARKER}\n`), `${path} carries the bridge marker`);
    assert.ok(!text.includes("\r"), `${path} is LF`);
  }
  assert.ok(read(outDir, POTETO_AGENT_PATH).includes("\nrun_in_background: true\n"));
  assert.ok(read(outDir, COMMENT_SICKO_PATH).includes("\nmcp: off\n"));
  assert.ok(read(outDir, PSTACK_WORKER_PATH).includes("\nrun_in_background: false\n"));
  assert.ok(!read(outDir, PSTACK_WORKER_PATH).includes("\ntools:"), "pstack-worker leaves tools to the host default");
});

/** A second bare cache whose Ref's `pstack/agents/` differs from the pinned shape. Built once per process, inside the fixture root so its cleanup covers it. */
let mutated: { cacheDir: string; withExtra: string; withoutSicko: string } | undefined;
function mutatedCache(fx: GeneratorFixture): { cacheDir: string; withExtra: string; withoutSicko: string } {
  mutated ??= buildMutatedCache(fx);
  return mutated;
}

function buildMutatedCache(fx: GeneratorFixture): { cacheDir: string; withExtra: string; withoutSicko: string } {
  const work = join(fx.root, "mutated-work");
  const cacheDir = join(fx.root, "mutated-cache");
  git(["clone", "-q", fx.bare, work], fx.root);
  // Two independent variants of the pinned tree, each on its own branch off main.
  git(["checkout", "-q", "-b", "missing"], work);
  git(["rm", "-q", "pstack/agents/comment-sicko.md"], work);
  git(["commit", "-q", "-m", "drop comment-sicko"], work);
  const withoutSicko = git(["rev-parse", "HEAD"], work).trim();
  git(["checkout", "-q", "main"], work);
  writeFileSync(join(work, "pstack", "agents", "extra.md"), "---\nname: extra\n---\n");
  git(["add", "-A"], work);
  git(["commit", "-q", "-m", "extra agent"], work);
  const withExtra = git(["rev-parse", "HEAD"], work).trim();
  const bare = join(cacheDir, "upstream.git");
  git(["init", "-q", "--bare", bare], fx.root);
  git(["push", "-q", bare, "main", `${withoutSicko}:refs/heads/missing`, `${withExtra}:refs/heads/extra`], work);
  return { cacheDir, withExtra, withoutSicko };
}

test("upstream drift: a file under agents/ with no conversion rule fails the build, named", () => {
  const fx = fixture();
  const { cacheDir, withExtra } = mutatedCache(fx);
  assert.throws(
    () => transformProfiles([], { lock: { ...fx.lock, ref: withExtra }, cacheDir }),
    (err: unknown) => err instanceof ProfileError && /agents\/extra\.md/.test(err.message) && /tools\/profiles/.test(err.message),
  );
});

test("upstream drift: a Profile source missing from the Ref fails the build, named with the fix", () => {
  const fx = fixture();
  const { cacheDir, withoutSicko } = mutatedCache(fx);
  assert.throws(
    () => transformProfiles([], { lock: { ...fx.lock, ref: withoutSicko }, cacheDir }),
    (err: unknown) => err instanceof ProfileError && /agents\/comment-sicko\.md/.test(err.message) && /upstream:bump/.test(err.message),
  );
});
