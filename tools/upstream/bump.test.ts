import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bump } from "./bump.ts";
import type { BumpOptions } from "./bump.ts";
import { FetchError } from "./ensure.ts";
import { createUpstreamFixture } from "./testing/fixture.ts";
import type { UpstreamFixture } from "./testing/fixture.ts";

interface Setup {
  fx: UpstreamFixture;
  /** Lock on disk at `fx.latest` (version 0.0.2, piBuild 1) unless overridden via `lock`. */
  lockPath: string;
  cacheDir: string;
  upstreamDir: string;
  opts: Omit<BumpOptions, "to">;
}

/** A Lock file on disk plus isolated cache/checkout dirs, offline, no retry delay. */
function setup(t: TestContext, lock: Record<string, unknown> = {}): Setup {
  const fx = createUpstreamFixture();
  t.after(fx.cleanup);
  const dir = mkdtempSync(join(tmpdir(), "pistack-bump-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cacheDir = join(dir, "cache");
  const upstreamDir = join(dir, "upstream");
  const lockPath = join(dir, "upstream.lock.json");
  const opts = { lockPath, cacheDir, upstreamDir, seedDir: null, archiveDir: null, retry: { attempts: 1, delayMs: 0 } };
  writeLockRaw(lockPath, { repo: fx.bare, ref: fx.latest, version: "0.0.2", piBuild: 1, ...lock });
  return { fx, lockPath, cacheDir, upstreamDir, opts };
}

/** Lock on disk at `fx.latest` (version 0.0.2, piBuild 1) unless overridden via `lock`. */
function writeLockRaw(path: string, lock: Record<string, unknown>): void {
  writeFileSync(path, JSON.stringify(lock, null, 2) + "\n");
}

test("bump to the current Ref (given short) is a no-op: Lock bytes unchanged, no fetch, no checkout", (t) => {
  const { fx, lockPath, cacheDir, upstreamDir, opts } = setup(t);
  const before = readFileSync(lockPath, "utf8");

  const result = bump({ to: fx.latest.slice(0, 8), ...opts });

  assert.equal(result.changed, false);
  assert.deepEqual(result.to, { repo: fx.bare, ref: fx.latest, version: "0.0.2", piBuild: 1 });
  assert.deepEqual(result.resolved, { sha: fx.latest, name: "refs/heads/main", matched: "prefix" });
  assert.equal(readFileSync(lockPath, "utf8"), before);
  assert.ok(!existsSync(cacheDir), "same Ref: the cache is not even opened");
  assert.ok(!existsSync(upstreamDir));
});

test("bump to a new full SHA writes Ref, version from plugin.json and piBuild +1, keeping unknown keys", (t) => {
  const s = setup(t);
  const { fx, lockPath, upstreamDir, opts } = s;
  writeLockRaw(lockPath, { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1, note: "keep me" });

  const result = bump({ to: fx.latest, ...opts });

  assert.equal(result.changed, true);
  assert.equal(result.resolved.matched, "sha");
  assert.deepEqual(result.from, { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1, note: "keep me" });
  assert.deepEqual(result.to, { repo: fx.bare, ref: fx.latest, version: "0.0.2", piBuild: 2, note: "keep me" });
  assert.equal(
    readFileSync(lockPath, "utf8"),
    [
      "{",
      `  "repo": ${JSON.stringify(fx.bare)},`,
      `  "ref": "${fx.latest}",`,
      '  "version": "0.0.2",',
      '  "piBuild": 2,',
      '  "note": "keep me"',
      "}",
      "",
    ].join("\n"),
  );
  // the new Ref is checked out under <upstreamDir>/<sha>/ for the generator, and cached
  assert.ok(existsSync(join(upstreamDir, fx.latest, "pstack", "plugin.json")));
  assert.ok(!existsSync(join(upstreamDir, fx.first)), "the old Ref is not re-fetched");
});

test("bump latest resolves the remote's default-branch tip with git ls-remote", (t) => {
  const { fx, opts } = setup(t);
  writeLockRaw(opts.lockPath, { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 });

  const result = bump({ to: "latest", ...opts });

  assert.equal(result.changed, true);
  assert.deepEqual(result.resolved, { sha: fx.latest, name: "refs/heads/main", matched: "ref" });
  assert.equal(result.to.version, "0.0.2");
  assert.equal(result.to.piBuild, 2);
});

test("bump to a branch name resolves through refs/heads/<name>", (t) => {
  const { fx, opts } = setup(t);
  writeLockRaw(opts.lockPath, { repo: fx.bare, ref: fx.first, version: "0.0.1", piBuild: 1 });
  const result = bump({ to: "main", ...opts });
  assert.equal(result.to.ref, fx.latest);
  assert.equal(result.resolved.matched, "ref");
});

test("bump to an unknown target fails before touching the Lock", (t) => {
  const { lockPath, opts } = setup(t);
  const before = readFileSync(lockPath, "utf8");
  assert.throws(() => bump({ to: "deadbeef", ...opts }), /deadbeef/);
  assert.equal(readFileSync(lockPath, "utf8"), before);
});

test("bump to a SHA the remote does not have fails and leaves the Lock untouched", (t) => {
  const { lockPath, opts } = setup(t);
  const before = readFileSync(lockPath, "utf8");
  assert.throws(() => bump({ to: `${"0".repeat(39)}1`, ...opts }), FetchError);
  assert.equal(readFileSync(lockPath, "utf8"), before);
});

test("a short SHA that is not a ref tip resolves through the bare cache once the cache holds it", (t) => {
  const { fx, opts } = setup(t); // Lock at fx.latest (the only ref tip)
  const first = bump({ to: fx.first, ...opts }); // full SHA: cache now holds the non-tip commit
  assert.equal(first.changed, true);

  const before = readFileSync(opts.lockPath, "utf8");
  const back = bump({ to: fx.first.slice(0, 8), ...opts }); // short, non-tip: ls-remote cannot see it

  assert.equal(back.changed, false);
  assert.deepEqual(back.resolved, { sha: fx.first, name: null, matched: "prefix" });
  assert.equal(readFileSync(opts.lockPath, "utf8"), before);
});
