/**
 * Make the Upstream tree at the Lock's Ref available on disk, by any of:
 *
 *   checkout  the checkout already exists → nothing else happens
 *   cache     the bare cache already holds the commit → `git archive`, no network
 *   origin    `git fetch --depth 1 origin <sha>` (3 attempts, 3 s apart)
 *   seed      offline: fetch from the local reference clone (PISTACK_SEED_DIR)
 *   tarball   offline: extract `archive/<sha>.tar.gz` (PISTACK_ARCHIVE_DIR)
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { archiveToTar, bareRepoPath, fetchRef, hasCommit, hasCommitIn, openBareRepo, readBlob } from "./git.ts";
import type { Lock } from "./lock.ts";
import { defaultArchiveDir, defaultCheckoutDir, defaultSeedDir, tarballPath } from "./paths.ts";

export type UpstreamSource = "checkout" | "cache" | "origin" | "seed" | "tarball";
export type FetchSource = "origin" | "seed";

export type UpstreamEvent =
  | { type: "checkout-hit"; checkoutDir: string }
  | { type: "cache-hit"; ref: string }
  | { type: "fetch"; from: FetchSource; url: string; ref: string; attempt: number; attempts: number }
  | { type: "fetch-failed"; from: FetchSource; attempt: number; attempts: number; message: string }
  | { type: "tarball"; file: string }
  | { type: "checkout"; ref: string; checkoutDir: string; source: UpstreamSource };

export interface RetryOptions {
  /** Total number of fetch attempts. */
  attempts: number;
  /** Pause between attempts. */
  delayMs: number;
}

export const DEFAULT_RETRY: RetryOptions = { attempts: 3, delayMs: 3000 };

export interface EnsureOptions {
  lock: Lock;
  /** Directory that holds (or will hold) the bare cache `upstream.git`. */
  cacheDir: string;
  /** Where this Ref's tree is materialized. Default: `<PISTACK_UPSTREAM_DIR or .upstream>/<ref>`. */
  checkoutDir?: string;
  /** Overrides `lock.repo` (tests point this at a fixture). */
  repo?: string;
  /** Seed clone for the offline fallback. Default: `PISTACK_SEED_DIR` or `D:/TEMP/cursor-plugins` when present. `null` disables. */
  seedDir?: string | null;
  /** Directory holding `<sha>.tar.gz` fallbacks. Default: `PISTACK_ARCHIVE_DIR` or `<repo>/archive`. `null` disables. */
  archiveDir?: string | null;
  /** Fetch retry policy for the origin. Default: 3 attempts, 3 s apart. */
  retry?: RetryOptions;
  /** Progress callback; the CLI prints these. */
  onEvent?: (event: UpstreamEvent) => void;
}

export interface EnsureResult {
  checkoutDir: string;
  /** `version` from the checkout's `pstack/plugin.json`. */
  version: string;
  source: UpstreamSource;
}

export class FetchError extends Error {
  readonly attempts: number;
  constructor(message: string, attempts: number, options?: ErrorOptions) {
    super(message, options);
    this.name = "FetchError";
    this.attempts = attempts;
  }
}

const PLUGIN_JSON = "pstack/plugin.json"; // git tree path: always POSIX

/** `version` of `pstack/plugin.json` inside a checkout. */
export function readPluginVersion(checkoutDir: string): string {
  const file = join(checkoutDir, PLUGIN_JSON);  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ${file}: ${(err as Error).message}`, { cause: err });
  }
  const version = (raw as { version?: unknown }).version;
  if (typeof version !== "string" || version === "") {
    throw new Error(`${file} has no "version" string`);
  }
  return version;
}

/** `version` of `pstack/plugin.json` straight from the bare cache — no checkout needed. */
export function readCachedPluginVersion(cacheDir: string, ref: string): string {
  const raw = JSON.parse(readBlob(bareRepoPath(cacheDir), ref, PLUGIN_JSON)) as { version?: unknown };
  if (typeof raw.version !== "string" || raw.version === "") {
    throw new Error(`pstack/plugin.json at ${ref} has no "version" string`);
  }
  return raw.version;
}

/** Does the bare cache already hold the commit `ref`? Local only. */
export function hasCachedCommit(cacheDir: string, ref: string): boolean {
  return hasCommit(bareRepoPath(cacheDir), ref);
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function toPosix(path: string): string {
  return path.replaceAll("\\", "/");
}

function fetchWithRetry(
  bare: string,
  from: FetchSource,
  url: string,
  ref: string,
  retry: RetryOptions,
  emit: (e: UpstreamEvent) => void,
): void {
  let last: unknown;
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    emit({ type: "fetch", from, url, ref, attempt, attempts: retry.attempts });
    try {
      fetchRef(bare, from === "origin" ? "origin" : url, ref);
      return;
    } catch (err) {
      last = err;
      emit({ type: "fetch-failed", from, attempt, attempts: retry.attempts, message: (err as Error).message });
      if (attempt < retry.attempts) sleep(retry.delayMs);
    }
  }
  throw new FetchError(`fetching ${ref} from ${url} failed after ${retry.attempts} attempt(s)`, retry.attempts, {
    cause: last,
  });
}

/** Extract `tarFile` (tar or tar.gz) into `staging`; returns the directory that holds the tree root. */
function extractTar(tarFile: string, staging: string): string {
  // Portability: GNU tar reads `D:\x` as `host:path` and decodes `\a`/`\01`-style runs in
  // backslash paths passed to -C (Git Bash), while bsdtar wants no `host:` either. A relative
  // operand + an absolute forward-slash -C satisfies both tars on Windows and Linux.
  const r = spawnSync("tar", ["-xf", basename(tarFile), "-C", toPosix(resolve(staging))], {
    cwd: toPosix(resolve(dirname(tarFile))),
    encoding: "utf8",
  });
  if (r.error || r.status !== 0) {
    throw new Error(`tar failed for ${tarFile}: ${r.error?.message ?? r.stderr.trim()}`);
  }
  const entries = readdirSync(staging);
  // GitHub-style `archive/<sha>.tar.gz` nests everything under `<repo>-<sha>/`.
  if (entries.length === 1 && isDirectory(join(staging, entries[0]))) {
    return join(staging, entries[0]);
  }
  return staging;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Extract `tarFile` next to `checkoutDir` and move the tree into place atomically. */
function extractInto(tarFile: string, checkoutDir: string): void {
  mkdirSync(dirname(checkoutDir), { recursive: true });
  const staging = mkdtempSync(join(dirname(checkoutDir), `.${basename(checkoutDir)}.staging-`));
  try {
    const root = extractTar(tarFile, staging);
    if (existsSync(checkoutDir)) rmSync(checkoutDir, RM_OPTIONS);
    renameWithRetry(root, checkoutDir);
  } finally {
    rmSync(staging, RM_OPTIONS);
  }
}

// Windows: a virus scanner or the search indexer may still hold a handle on a freshly
// extracted tree for a moment, which makes renaming its directory fail with EPERM/EBUSY.
const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 30;
const RENAME_DELAY_MS = 100;
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!RENAME_RETRY_CODES.has(code ?? "") || attempt >= RENAME_ATTEMPTS) throw err;
      sleep(RENAME_DELAY_MS);
    }
  }
}

function materializeFromCache(bare: string, ref: string, checkoutDir: string): void {
  const tarFile = join(tmpdir(), `pistack-${ref}-${process.pid}.tar`);
  try {
    archiveToTar(bare, ref, tarFile);
    extractInto(tarFile, checkoutDir);
  } finally {
    rmSync(tarFile, RM_OPTIONS);
  }
}

function fallback(
  opts: EnsureOptions,
  bare: string,
  checkoutDir: string,
  emit: (e: UpstreamEvent) => void,
  originError: Error,
): Exclude<UpstreamSource, "cache" | "checkout" | "origin"> {
  const ref = opts.lock.ref;
  const seedDir = opts.seedDir === undefined ? defaultSeedDir() : opts.seedDir;
  if (seedDir && hasCommitIn(seedDir, ref)) {
    emit({ type: "fetch", from: "seed", url: seedDir, ref, attempt: 1, attempts: 1 });
    try {
      fetchRef(bare, seedDir, ref);
      return "seed";
    } catch (err) {
      emit({ type: "fetch-failed", from: "seed", attempt: 1, attempts: 1, message: (err as Error).message });
    }
  }
  const archiveDir = opts.archiveDir === undefined ? defaultArchiveDir() : opts.archiveDir;
  const file = archiveDir ? tarballPath(archiveDir, ref) : null;
  if (file && existsSync(file)) {
    emit({ type: "tarball", file });
    extractInto(file, checkoutDir);
    return "tarball";
  }
  throw new FetchError(
    `${originError.message}; no seed clone${seedDir ? ` holding ${ref}` : ""} and no tarball${file ? ` at ${file}` : ""}`,
    (originError as FetchError).attempts ?? 0,
    { cause: originError },
  );
}

/**
 * Ensure the Upstream at `lock.ref` is checked out. Idempotent: with the checkout present
 * nothing else is touched; with only the bare cache present no network is touched.
 */
export function ensureUpstream(opts: EnsureOptions): EnsureResult {
  const { lock, cacheDir } = opts;
  const repo = opts.repo ?? lock.repo;
  const checkoutDir = opts.checkoutDir ?? defaultCheckoutDir(lock.ref);
  const emit = opts.onEvent ?? (() => {});
  const ref = lock.ref;

  if (existsSync(join(checkoutDir, PLUGIN_JSON))) {
    emit({ type: "checkout-hit", checkoutDir });
    return { checkoutDir, version: readPluginVersion(checkoutDir), source: "checkout" };
  }

  const bare = bareRepoPath(cacheDir);
  let source: UpstreamSource = "cache";
  if (hasCommit(bare, ref)) {
    emit({ type: "cache-hit", ref });
  } else {
    openBareRepo(bare, repo);
    try {
      fetchWithRetry(bare, "origin", repo, ref, opts.retry ?? DEFAULT_RETRY, emit);
      source = "origin";
    } catch (err) {
      source = fallback(opts, bare, checkoutDir, emit, err as Error);
      if (source === "tarball") {
        emit({ type: "checkout", ref, checkoutDir, source });
        return { checkoutDir, version: readPluginVersion(checkoutDir), source };
      }
    }
  }
  materializeFromCache(bare, ref, checkoutDir);
  emit({ type: "checkout", ref, checkoutDir, source });
  return { checkoutDir, version: readPluginVersion(checkoutDir), source };
}
