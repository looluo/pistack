/**
 * The build tree as an in-memory model: files with tree-internal POSIX paths and git modes.
 *
 * The generator loads upstream files into this shape, transforms them in memory (adapter
 * injection, link rewrites, profile conversion — tickets #3–#5) and writes the result once.
 * Paths are always POSIX here; `node:path` is used only to turn them into host paths at the
 * edge (`join(outDir, ...path.split("/"))`), so no host separator can leak into the tree.
 */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** git blob modes. 755 / 644 only: umask bits are not part of a tree. */
export type ExecMode = 0o755 | 0o644;

export interface TreeFile {
  /** POSIX path relative to the package root. */
  path: string;
  mode: ExecMode;
  bytes: Buffer;
}

/** Sort by path in UTF-16 code-unit order — identical on every OS, unlike `localeCompare`. */
export function sortByPath<T extends { path: string }>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** `{ "<posix path>": 0o755 | 0o644 }` for every file, in sorted order (so JSON of it is stable). */
export function modeMap(files: readonly TreeFile[]): Record<string, ExecMode> {
  const map: Record<string, ExecMode> = {};
  for (const f of sortByPath(files)) map[f.path] = f.mode;
  return map;
}

export function text(path: string, body: string, mode: ExecMode = 0o644): TreeFile {
  return { path, mode, bytes: Buffer.from(body, "utf8") };
}

// Windows: a virus scanner may hold a handle on a freshly written tree for a moment (#1).
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 } as const;

/**
 * Replace `outDir` with exactly `files` (sorted), and on POSIX give each file its git mode.
 * NTFS cannot store the exec bit, so on Windows the modes live only in {@link modeMap}.
 */
export function writeTree(outDir: string, files: readonly TreeFile[]): void {
  rmSync(outDir, RM_OPTIONS);
  for (const f of sortByPath(files)) {
    const abs = join(outDir, ...f.path.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.bytes);
    if (process.platform !== "win32") chmodSync(abs, f.mode);
  }
}
