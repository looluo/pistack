/**
 * Default locations and their environment overrides.
 *
 *   PISTACK_CACHE_DIR     replaces ~/.cache/pistack            (holds the bare repo upstream.git)
 *   PISTACK_UPSTREAM_DIR  replaces <repo>/.upstream            (holds one checkout per Ref)
 *   PISTACK_SEED_DIR      replaces D:/TEMP/cursor-plugins      (offline seed clone); "" disables
 *   PISTACK_ARCHIVE_DIR   replaces <repo>/archive              (offline tarballs); "" disables
 *   PISTACK_BUILD_DIR     replaces <repo>/build                (the build tree `npm run build` writes)
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Root of the pistack repository (the directory that holds package.json and upstream.lock.json). */
export const REPO_ROOT: string = fileURLToPath(new URL("../../", import.meta.url));

export const LOCK_FILE: string = join(REPO_ROOT, "upstream.lock.json");

function override(name: string, fallback: string | null): string | null {
  const v = process.env[name];
  if (v === undefined) return fallback;
  if (v.trim() === "") return null;
  return resolve(v);
}

export function defaultCacheDir(): string {
  return override("PISTACK_CACHE_DIR", join(homedir(), ".cache", "pistack"))!;
}

export function defaultUpstreamRoot(): string {
  return override("PISTACK_UPSTREAM_DIR", join(REPO_ROOT, ".upstream"))!;
}

export function defaultCheckoutDir(ref: string): string {
  return join(defaultUpstreamRoot(), ref);
}

/** Where `npm run build` writes the build tree (`PISTACK_BUILD_DIR` overrides `<repo>/build`). */
export function defaultBuildDir(): string {
  return override("PISTACK_BUILD_DIR", join(REPO_ROOT, "build"))!;
}

/** Reference clone used as an offline seed when it exists on this machine. */
export const DEFAULT_SEED_DIR = "D:/TEMP/cursor-plugins";

export function defaultSeedDir(): string | null {
  const dir = override("PISTACK_SEED_DIR", DEFAULT_SEED_DIR);
  return dir && existsSync(join(dir, ".git")) ? dir : null;
}

export function defaultArchiveDir(): string | null {
  return override("PISTACK_ARCHIVE_DIR", join(REPO_ROOT, "archive"));
}

export function tarballPath(archiveDir: string, ref: string): string {
  return join(archiveDir, `${ref}.tar.gz`);
}
