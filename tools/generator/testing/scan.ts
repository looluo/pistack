/**
 * Test-only scanner: an independent, sorted walk of a directory on disk, so tests observe the
 * build tree the way a user (or `git add -A`) would — not through the generator's own model.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface ScannedFile {
  /** POSIX path relative to the scanned root. */
  path: string;
  bytes: Buffer;
  /** `statSync` mode on disk (meaningful for the exec bit only on POSIX). */
  diskMode: number;
}

/** Every file under `dir`, depth-first, each directory listing sorted by byte order; paths POSIX. */
export function scanTree(dir: string, rel = ""): ScannedFile[] {
  const out: ScannedFile[] = [];
  const abs = rel ? join(dir, ...rel.split("/")) : dir;
  const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...scanTree(dir, path));
    } else {
      out.push({ path, bytes: readFileSync(join(abs, entry.name)), diskMode: statSync(join(abs, entry.name)).mode });
    }
  }
  return out;
}

export function paths(files: ScannedFile[]): string[] {
  return files.map((f) => f.path);
}
