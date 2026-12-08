/**
 * Bump — move the Lock to a new Ref and regenerate. The Lock is the only entry point for this.
 *
 *   bump({ to: "<sha>" })   full SHA, no lookup
 *   bump({ to: "latest" })  default-branch tip, via `git ls-remote`
 *   bump({ to: "ecaecf2a"}) unique SHA prefix (or a branch / tag name)
 *
 * Same Ref → nothing is written, fetched or checked out. New Ref → fetch + checkout, then
 * `ref`, `version` (from the new `pstack/plugin.json`) and `piBuild + 1` are written.
 */
import { join } from "node:path";
import { ensureUpstream } from "./ensure.ts";
import type { EnsureOptions, UpstreamEvent } from "./ensure.ts";
import { bareRepoPath, resolveInCache, resolveTarget } from "./git.ts";
import type { ResolvedTarget } from "./git.ts";
import { readLock, writeLock } from "./lock.ts";
import type { Lock } from "./lock.ts";
import { defaultCacheDir, defaultUpstreamRoot } from "./paths.ts";

export interface BumpOptions {
  /** `latest`, a full or short SHA, or a branch / tag name. */
  to: string;
  lockPath: string;
  /** Default: `PISTACK_CACHE_DIR` or `~/.cache/pistack`. */
  cacheDir?: string;
  /** Root under which the new Ref is checked out (`<upstreamDir>/<sha>`). Default: `PISTACK_UPSTREAM_DIR` or `<repo>/.upstream`. */
  upstreamDir?: string;
  repo?: string;
  seedDir?: EnsureOptions["seedDir"];
  archiveDir?: EnsureOptions["archiveDir"];
  retry?: EnsureOptions["retry"];
  onEvent?: (event: UpstreamEvent) => void;
}

export interface BumpResult {
  changed: boolean;
  from: Lock;
  /** The Lock as written (`from` when unchanged). */
  to: Lock;
  resolved: ResolvedTarget;
}

export function bump(opts: BumpOptions): BumpResult {
  const from = readLock(opts.lockPath);
  const repo = opts.repo ?? from.repo;
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const resolved = resolve(repo, opts.to, cacheDir);
  if (resolved.sha === from.ref) {
    return { changed: false, from, to: from, resolved };
  }

  const { seedDir, archiveDir, retry, onEvent } = opts;
  const ensured = ensureUpstream({
    lock: { ...from, ref: resolved.sha },
    cacheDir,
    checkoutDir: join(opts.upstreamDir ?? defaultUpstreamRoot(), resolved.sha),
    repo,
    seedDir,
    archiveDir,
    retry,
    onEvent,
  });
  const next: Lock = { ...from, ref: resolved.sha, version: ensured.version, piBuild: from.piBuild + 1 };
  writeLock(opts.lockPath, next);
  return { changed: true, from, to: next, resolved };
}

/** `ls-remote` first; a short SHA it cannot see may still sit in the bare cache. */
function resolve(repo: string, to: string, cacheDir: string): ResolvedTarget {
  try {
    return resolveTarget(repo, to);
  } catch (err) {
    const prefix = to.trim().toLowerCase();
    if (!/^[0-9a-f]{4,39}$/.test(prefix)) throw err;
    const sha = resolveInCache(bareRepoPath(cacheDir), prefix);
    if (!sha) throw err;
    return { sha, name: null, matched: "prefix" };
  }
}
