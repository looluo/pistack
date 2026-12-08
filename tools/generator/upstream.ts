/**
 * Read Upstream files for the build tree — bytes and modes straight from the bare cache.
 *
 * Why not copy the checkout on disk? (1) `git archive` honours `core.autocrlf`, so a Windows
 * checkout with `autocrlf=true` carries CRLF where Ubuntu has LF; `cat-file` returns the
 * committed bytes on every OS. (2) The checkout can pick up files that are not in the Ref
 * (`watch-pr` runs `bun install` inside its skill dir). The Ref in the Lock is the only source.
 */
import { bareRepoPath, listTree, readBlobs } from "../upstream/git.ts";
import type { TreeFile } from "./tree.ts";

/** Directory of the Upstream tree that is pstack's root. */
export const UPSTREAM_DIR = "pstack";

/** What the build tree copies verbatim, relative to {@link UPSTREAM_DIR}. */
export const COPIED_PATHS: readonly string[] = ["skills", "docs/guide", "LICENSE"];

/**
 * Every blob under `paths` (repository-relative) at `ref`, as {@link TreeFile}s whose paths are
 * relative to `pstack/`. Refuses symlinks and submodules (see `listTree`).
 */
export function loadUpstreamFiles(cacheDir: string, ref: string, paths: readonly string[] = COPIED_PATHS): TreeFile[] {
  const bare = bareRepoPath(cacheDir);
  const entries = listTree(bare, ref, paths.map((p) => `${UPSTREAM_DIR}/${p}`));
  const blobs = readBlobs(bare, ref, entries.map((e) => e.path));
  return entries.map((e, i) => {
    const bytes = blobs[i];
    if (!bytes) throw new Error(`${e.path} is in the tree of ${ref} but has no blob`);
    return { path: e.path.slice(UPSTREAM_DIR.length + 1), mode: e.mode === "100755" ? 0o755 : 0o644, bytes };
  });
}
