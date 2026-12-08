/**
 * Pipeline step #4c: relative links in the build tree's `.md` files.
 *
 * The Upstream's generator (`:138-146`, `:156-164`) copies a subset of `pstack/` into a tree and
 * then has two kinds of relative link to deal with:
 *
 *   inside the tree   left alone — the reader follows it locally
 *   inside pstack/    the tree leaves the target out (README.md, the Claude Code adapter,
 *   but not the tree   Cursor's automation pack), so the link is pointed at the pinned Ref:
 *                     `https://github.com/cursor/plugins/<blob|tree>/<ref>/pstack/<path>`
 *   leaving pstack/   left alone (another repository's file); not pistack's to judge
 *
 * {@link rewriteLinks} does the rewriting; {@link findDanglingLinks} is the red line: any
 * relative link that still resolves inside pstack but has no file in the tree. What exists in
 * pstack comes from `git ls-tree` at the Lock's Ref, never from a checkout or the network.
 */
import { posix } from "node:path";
import type { TreeFile } from "./tree.ts";

/** The Upstream's `LINK` (`:18`): the target of a `](…)`, up to the first whitespace or `)`. */
const LINK = /\]\(([^)\s]+)\)/g;
/** `https:`, `mailto:`, `data:` … — not relative (upstream `resolve()`). */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A set of tree paths, asked as "is this path in it, as a file or as a directory?" */
class TreeIndex {
  private readonly files = new Set<string>();
  private readonly dirs = new Set<string>();

  constructor(paths: Iterable<string>) {
    for (const path of paths) {
      this.files.add(path);
      for (let dir = posix.dirname(path); dir !== "." && dir !== "/"; dir = posix.dirname(dir)) this.dirs.add(dir);
    }
  }

  hasFile(path: string): boolean {
    return this.files.has(path);
  }

  hasDir(path: string): boolean {
    return this.dirs.has(path);
  }

  has(path: string): boolean {
    return this.hasFile(path) || this.hasDir(path);
  }
}

/**
 * The pstack-relative POSIX path a relative link in `file` points at — fragment and query
 * dropped, directories without their trailing slash — or null when the link is not relative to
 * the tree at all: an absolute or protocol-relative URL, `mailto:`, or a bare `#fragment`.
 */
function resolve(file: string, href: string): string | null {
  const path = href.replace(/[#?].*/, "");
  if (path === "" || SCHEME.test(path) || path.startsWith("//")) return null;
  // posix.join keeps a trailing slash ("x/../../automations/benny/" stays "automations/benny/"); upstream strips it too.
  return posix.join(posix.dirname(file), path).replace(/\/$/, "");
}

function escapes(target: string): boolean {
  return target.split("/")[0] === "..";
}

/** `#frag` or `?query` of an href, or "" (upstream: `href.slice(href.search(/[#?]|$/))`). */
function suffixOf(href: string): string {
  return href.slice(href.search(/[#?]|$/));
}

export interface RewriteOptions {
  /** The Lock's Ref — the commit every rewritten link points at (never a branch). */
  ref: string;
  /** Web base of the Upstream repository, {@link webRepoUrl} of the Lock's `repo`; null when that is not a web URL. */
  repoUrl: string | null;
  /** Every blob path under the Upstream's `pstack/` at `ref`: what "inside pstack" means, and file vs directory. */
  treePaths: Iterable<string>;
  /** Receives a link that needed a rewrite but had no `repoUrl` to point at. */
  problems: string[];
}

/**
 * Rewrite, in every `.md` file of `files`, each relative link whose target is inside pstack at
 * the Ref but not in the build tree: a file to `<repoUrl>/blob/<ref>/pstack/<path>`, a
 * directory to `<repoUrl>/tree/<ref>/pstack/<path>`, fragment and query kept. Links to the
 * build tree, absolute URLs, and links that leave `pstack/` stay as they are, and so does a
 * link to a path that exists nowhere — {@link findDanglingLinks} reports that one. Only `.md`
 * files are read: the real tree has `](` in `.ts`, `.tla` and `.jpg` files. The input is never
 * mutated; modes are kept.
 */
export function rewriteLinks(files: readonly TreeFile[], opts: RewriteOptions): TreeFile[] {
  const tree = new TreeIndex(files.map((f) => f.path));
  const pstack = new TreeIndex(opts.treePaths);
  return files.map((f) => {
    if (!f.path.endsWith(".md")) return f;
    const text = f.bytes.toString("utf8");
    const out = text.replace(LINK, (link, href: string) => {
      const target = resolve(f.path, href);
      if (target === null || tree.has(target) || escapes(target)) return link;
      const kind = pstack.hasFile(target) ? "blob" : pstack.hasDir(target) ? "tree" : null;
      if (kind === null) return link;
      if (opts.repoUrl === null) {
        opts.problems.push(`${f.path} links to ${href}, which is not in the build tree, and the Lock's repo is not a web URL to point it at`);
        return link;
      }
      return `](${opts.repoUrl}/${kind}/${opts.ref}/pstack/${target}${suffixOf(href)})`;
    });
    return out === text ? f : { ...f, bytes: Buffer.from(out, "utf8") };
  });
}

/**
 * Every relative link in the `.md` files of `files` that resolves inside pstack but has no file
 * or directory in the tree, as `<file> links to <href>, which is not in the tree (…)`. The
 * parenthetical says whether the target exists in the Upstream at the Ref (`treePaths`) — so a
 * rewrite or a copy is missing — or in neither place, which is the Upstream's own broken link.
 */
export function findDanglingLinks(files: readonly TreeFile[], treePaths: Iterable<string>): string[] {
  const tree = new TreeIndex(files.map((f) => f.path));
  const pstack = new TreeIndex(treePaths);
  const dangling: string[] = [];
  for (const f of files) {
    if (!f.path.endsWith(".md")) continue;
    for (const [, href] of f.bytes.toString("utf8").matchAll(LINK)) {
      const target = resolve(f.path, href);
      if (target === null || escapes(target) || tree.has(target)) continue;
      const where = pstack.has(target) ? `pstack/${target} exists in the Upstream: rewrite it or copy it` : "it is in neither the build tree nor the Upstream";
      dangling.push(`${f.path} links to ${href}, which is not in the tree (${where})`);
    }
  }
  return dangling;
}

/** The Lock's `repo` as a web base for links — `https://github.com/cursor/plugins`, no `.git`, no trailing slash — or null when it is not an http(s) URL. */
export function webRepoUrl(repo: string): string | null {
  if (!/^https?:\/\//i.test(repo)) return null;
  return repo.replace(/\/+$/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
}
