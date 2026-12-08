import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureUpstream, FetchError, hasCachedCommit, readCachedPluginVersion, readPluginVersion } from "./ensure.ts";
import type { UpstreamEvent } from "./ensure.ts";
import { tarballPath } from "./paths.ts";
import { cloneShallow, createUpstreamFixture, git } from "./testing/fixture.ts";
import type { UpstreamFixture } from "./testing/fixture.ts";

function fixture(t: TestContext): UpstreamFixture {
  const fx = createUpstreamFixture();
  t.after(fx.cleanup);
  return fx;
}

function pluginVersion(dir: string): string {
  return JSON.parse(readFileSync(join(dir, "pstack", "plugin.json"), "utf8")).version;
}

/**
 * A repository that shares no commit with any fixture: one commit of other content. Two fixtures
 * made within the same second share their commit SHAs — same trees, same author, timestamps to
 * the second — so on a fast machine "another fixture" is the same upstream, not another one.
 */
function unrelatedRepo(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-unrelated-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(["init", "-q", "-b", "main", dir], dir);
  writeFileSync(join(dir, "other.txt"), "not pstack\n");
  git(["add", "-A"], dir);
  git(["commit", "-q", "-m", "unrelated"], dir);
  return dir;
}

test("ensureUpstream fetches the Ref at depth 1 into the bare cache and checks it out as a plain tree", (t) => {
  const fx = fixture(t);
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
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
  assert.equal(readCachedPluginVersion(cacheDir, fx.first), "0.0.1", "version readable straight from the bare cache");
  assert.deepEqual(events.map((e) => e.type), ["fetch", "checkout"]);
});

test("readPluginVersion reads pstack/plugin.json from a checkout", (t) => {
  const fx = fixture(t);
  assert.equal(readPluginVersion(fx.work), "0.0.2");
  assert.throws(() => readPluginVersion(fx.root), /plugin\.json/);
});

test("second call with the same Ref is served from the checkout and needs no remote", (t) => {
  const fx = fixture(t);
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
  const lock = { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 };
  const offline = { seedDir: null, archiveDir: null } as const;
  ensureUpstream({ lock, cacheDir, checkoutDir, ...offline });

  rmSync(fx.bare, { recursive: true, force: true }); // the remote is gone; any fetch would now fail
  const events: UpstreamEvent[] = [];
  const again = ensureUpstream({ lock, cacheDir, checkoutDir, ...offline, onEvent: (e) => events.push(e) });

  assert.deepEqual(again, { checkoutDir, version: "0.0.1", source: "checkout" });
  assert.deepEqual(events.map((e) => e.type), ["checkout-hit"]);
});

test("with the checkout gone but the cache warm, the tree is rebuilt from the cache without a fetch", (t) => {
  const fx = fixture(t);
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
  const lock = { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 };
  const offline = { seedDir: null, archiveDir: null } as const;
  ensureUpstream({ lock, cacheDir, checkoutDir, ...offline });

  rmSync(fx.bare, { recursive: true, force: true });
  rmSync(checkoutDir, { recursive: true, force: true });
  const events: UpstreamEvent[] = [];
  const again = ensureUpstream({ lock, cacheDir, checkoutDir, ...offline, onEvent: (e) => events.push(e) });

  assert.deepEqual(again, { checkoutDir, version: "0.0.1", source: "cache" });
  assert.deepEqual(events.map((e) => e.type), ["cache-hit", "checkout"]);
  assert.ok(existsSync(join(checkoutDir, "scripts", "tool.sh")));
});

test("origin fetch is attempted `attempts` times before giving up, and nothing is left behind", (t) => {
  const fx = fixture(t);
  const events: UpstreamEvent[] = [];
  assert.throws(
    () =>
      ensureUpstream({
        lock: { repo: join(fx.root, "no-such-remote.git"), ref: fx.first, version: "0.0.1", piBuild: 1 },
        cacheDir: join(fx.root, "cache"),
        checkoutDir: join(fx.root, ".upstream", fx.first), // production shape
        seedDir: null,
        archiveDir: null,
        retry: { attempts: 3, delayMs: 5 },
        onEvent: (e) => events.push(e),
      }),
    (err: unknown) => err instanceof FetchError && err.attempts === 3 && /3 attempt/.test(err.message),
  );
  assert.deepEqual(events.map((e) => e.type), ["fetch", "fetch-failed", "fetch", "fetch-failed", "fetch", "fetch-failed"]);
  assert.ok(!existsSync(join(fx.root, ".upstream", fx.first)));
  assert.deepEqual(existsSync(join(fx.root, ".upstream")) ? readdirSync(join(fx.root, ".upstream")) : [], [], "no staging dirs left behind");
});

const UNREACHABLE = (fx: UpstreamFixture): string => join(fx.root, "no-such-remote.git");
const NO_RETRY = { attempts: 1, delayMs: 0 } as const;

test("offline: when origin is unreachable the Ref is seeded from the local reference clone", (t) => {
  const fx = fixture(t);
  const seed = join(fx.root, "seed");
  cloneShallow(fx, seed); // shallow, tip of main — the shape of D:/TEMP/cursor-plugins
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
  const events: UpstreamEvent[] = [];
  const result = ensureUpstream({
    lock: { repo: UNREACHABLE(fx), ref: fx.latest, version: "0.0.2", piBuild: 1 },
    cacheDir,
    checkoutDir,
    seedDir: seed,
    archiveDir: null,
    retry: NO_RETRY,
    onEvent: (e) => events.push(e),
  });

  assert.deepEqual(result, { checkoutDir, version: "0.0.2", source: "seed" });
  assert.deepEqual(events.map((e) => e.type), ["fetch", "fetch-failed", "fetch", "checkout"]);
  assert.equal(events[2]?.type === "fetch" ? events[2].from : undefined, "seed");
  assert.equal(pluginVersion(checkoutDir), "0.0.2");
  assert.ok(hasCachedCommit(cacheDir, fx.latest), "the seed fills the bare cache, so the next call is a cache hit");
});

test("a seed clone that lacks the Ref is skipped", (t) => {
  const fx = fixture(t);
  const seed = unrelatedRepo(t); // a different upstream: holds none of fx's commits, whatever the clock says
  const events: UpstreamEvent[] = [];
  assert.throws(
    () =>
      ensureUpstream({
        lock: { repo: UNREACHABLE(fx), ref: fx.first, version: "0.0.1", piBuild: 1 },
        cacheDir: join(fx.root, "cache"),
        checkoutDir: join(fx.root, ".upstream", fx.first), // production shape
        seedDir: seed,
        archiveDir: null,
        retry: NO_RETRY,
        onEvent: (e) => events.push(e),
      }),
    (err: unknown) => err instanceof FetchError && /no seed clone holding/.test(err.message),
  );
  assert.ok(!events.some((e) => e.type === "fetch" && e.from === "seed"));
});

test("offline: a GitHub-style archive/<sha>.tar.gz is extracted when neither origin nor a seed has the Ref", (t) => {
  const fx = fixture(t);
  const archiveDir = join(fx.root, "archive");
  mkdirSync(archiveDir);
  const file = tarballPath(archiveDir, fx.first);
  // GitHub nests the tree under `<repo>-<sha>/`; mirror that shape.
  git(["--git-dir", fx.bare, "archive", "--format=tar.gz", `--prefix=plugins-${fx.first.slice(0, 7)}/`, "-o", file, fx.first], fx.root);
  const cacheDir = join(fx.root, "cache");
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
  const events: UpstreamEvent[] = [];
  const result = ensureUpstream({
    lock: { repo: UNREACHABLE(fx), ref: fx.first, version: "0.0.1", piBuild: 1 },
    cacheDir,
    checkoutDir,
    seedDir: null,
    archiveDir,
    retry: NO_RETRY,
    onEvent: (e) => events.push(e),
  });

  assert.deepEqual(result, { checkoutDir, version: "0.0.1", source: "tarball" });
  assert.deepEqual(events.map((e) => e.type), ["fetch", "fetch-failed", "tarball", "checkout"]);
  assert.ok(existsSync(join(checkoutDir, "pstack", "skills", "demo", "SKILL.md")));
  assert.ok(existsSync(join(checkoutDir, "scripts", "tool.sh")));
  assert.ok(!readdirSync(checkoutDir).some((n) => n.startsWith("plugins-")), "nesting directory is stripped");
  assert.ok(!hasCachedCommit(cacheDir, fx.first), "a tarball cannot populate the bare cache");
});

test("offline: a flat <sha>.tar.gz is extracted as-is", (t) => {
  const fx = fixture(t);
  const archiveDir = join(fx.root, "archive");
  mkdirSync(archiveDir);
  git(["--git-dir", fx.bare, "archive", "--format=tar.gz", "-o", tarballPath(archiveDir, fx.latest), fx.latest], fx.root);
  const checkoutDir = join(fx.root, ".upstream", fx.first); // production shape: .upstream/<40-hex>
  const result = ensureUpstream({
    lock: { repo: UNREACHABLE(fx), ref: fx.latest, version: "0.0.2", piBuild: 1 },
    cacheDir: join(fx.root, "cache"),
    checkoutDir,
    seedDir: null,
    archiveDir,
    retry: NO_RETRY,
  });
  assert.deepEqual(result, { checkoutDir, version: "0.0.2", source: "tarball" });
});

test("when nothing can supply the Ref, the error says what was tried", (t) => {
  const fx = fixture(t);
  const archiveDir = join(fx.root, "archive");
  const lock = { repo: UNREACHABLE(fx), ref: fx.first, version: "0.0.1", piBuild: 1 };
  assert.throws(
    () =>
      ensureUpstream({
        lock,
        cacheDir: join(fx.root, "cache"),
        checkoutDir: join(fx.root, ".upstream", fx.first),
        seedDir: null,
        archiveDir,
        retry: { attempts: 2, delayMs: 0 },
      }),
    (err: unknown) =>
      err instanceof FetchError &&
      err.attempts === 2 &&
      /failed after 2 attempt/.test(err.message) &&
      /no seed clone/.test(err.message) &&
      new RegExp(`${fx.first}\\.tar\\.gz`).test(err.message),
  );
});

test("two Refs fetched into the same bare cache coexist, each depth 1", (t) => {
  const fx = fixture(t);
  const cacheDir = join(fx.root, "cache");
  const events: UpstreamEvent[] = [];
  const base = { cacheDir, seedDir: null, archiveDir: null, onEvent: (e: UpstreamEvent) => events.push(e) };
  ensureUpstream({ ...base, lock: { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 }, checkoutDir: join(fx.root, "a", fx.first) });
  ensureUpstream({ ...base, lock: { repo: fx.bare, ref: fx.latest, version: "0.0.2", piBuild: 1 }, checkoutDir: join(fx.root, "a", fx.latest) });

  assert.ok(hasCachedCommit(cacheDir, fx.first) && hasCachedCommit(cacheDir, fx.latest));
  assert.equal(readCachedPluginVersion(cacheDir, fx.first), "0.0.1");
  assert.equal(readCachedPluginVersion(cacheDir, fx.latest), "0.0.2");
  assert.deepEqual(events.map((e) => e.type), ["fetch", "checkout", "fetch", "checkout"]);
});
