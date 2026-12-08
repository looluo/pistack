/**
 * Thin wrappers over the git CLI. Everything here is read-only or writes only inside the
 * bare cache; nothing mutates the Upstream, the seed clone or the repository.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export class GitError extends Error {
  readonly args: string[];
  readonly status: number | null;
  readonly stderr: string;
  constructor(args: string[], status: number | null, stderr: string) {
    super(`git ${args.join(" ")} failed (${status ?? "no status"}): ${stderr.trim()}`);
    this.name = "GitError";
    this.args = args;
    this.status = status;
    this.stderr = stderr;
  }
}

export interface GitRun {
  ok: boolean;
  status: number | null;
  stdout: string;
  stderr: string;
}

const BASE_ENV: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };

/** Run git, returning stdout. Throws {@link GitError} on non-zero exit. */
export function runGit(args: string[], cwd?: string): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: BASE_ENV, windowsHide: true });
  if (r.error) {
    throw new GitError(args, null, r.error.message);
  }
  if (r.status !== 0) {
    throw new GitError(args, r.status, r.stderr);
  }
  return r.stdout;
}

/** Run git without throwing; callers inspect `ok`. */
export function probeGit(args: string[], cwd?: string): GitRun {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: BASE_ENV, windowsHide: true });
  return { ok: !r.error && r.status === 0, status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** Name of the bare cache repository inside the cache directory. */
export const BARE_REPO = "upstream.git";

export function bareRepoPath(cacheDir: string): string {
  return join(cacheDir, BARE_REPO);
}

function inBare(bare: string, args: string[]): string {
  return runGit(["--git-dir", bare, ...args]);
}

/** Create the bare cache repository if it does not exist yet and point `origin` at `repo`. */
export function openBareRepo(bare: string, repo: string): void {
  runGit(["init", "--quiet", "--bare", bare]);
  inBare(bare, ["config", "remote.origin.url", repo]);
}

/** Does the bare cache already hold the commit `ref`? Local only — never touches the network. */
export function hasCommit(bare: string, ref: string): boolean {
  return probeGit(["--git-dir", bare, "cat-file", "-e", `${ref}^{commit}`]).ok;
}

/** Does a git repository (bare or not, shallow or not) hold the commit `ref`? */
export function hasCommitIn(repoDir: string, ref: string): boolean {
  return probeGit(["cat-file", "-e", `${ref}^{commit}`], repoDir).ok;
}

/** `git show <ref>:<path>` without text conversion — the bytes as committed. */
export function readBlob(bare: string, ref: string, path: string): string {
  return inBare(bare, ["cat-file", "blob", `${ref}:${path}`]);
}

export type GitTreeMode = "100644" | "100755";

export interface GitTreeEntry {
  mode: GitTreeMode;
  oid: string;
  /** Path from the repository root, POSIX. */
  path: string;
}

const TREE_MODES: readonly string[] = ["100644", "100755"];

/**
 * `git ls-tree -r -z <ref> -- <prefixes>`: every blob under `prefixes`, with the mode git holds
 * for it. Modes are the only exec-bit source that survives a Windows checkout (README, #1).
 * Symlinks (`120000`) and submodules (`160000`) are refused: pstack has none.
 */
export function listTree(bare: string, ref: string, prefixes: string[]): GitTreeEntry[] {
  const args = ["--git-dir", bare, "ls-tree", "-r", "-z", ref, "--", ...prefixes];
  const r = spawnSync("git", args, { encoding: "buffer", env: BASE_ENV, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new GitError(args, null, r.error.message);
  if (r.status !== 0) throw new GitError(args, r.status, r.stderr.toString("utf8"));
  const entries: GitTreeEntry[] = [];
  for (const record of r.stdout.toString("utf8").split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    if (type !== "blob" || !TREE_MODES.includes(mode ?? "")) {
      throw new GitError(args, null, `unsupported tree entry ${mode} ${type} at ${path}`);
    }
    entries.push({ mode: mode as GitTreeMode, oid: oid ?? "", path });
  }
  return entries;
}

/**
 * `git cat-file --batch`: the committed bytes of many blobs in one git process, in request order.
 * `null` where a path has no blob at `ref`. Unlike `git archive` this never applies
 * `core.autocrlf` or `.gitattributes`, so Windows and Ubuntu read the same bytes.
 */
export function readBlobs(bare: string, ref: string, paths: string[]): (Buffer | null)[] {
  if (paths.length === 0) return [];
  const args = ["--git-dir", bare, "cat-file", "--batch"];
  const input = Buffer.from(paths.map((p) => `${ref}:${p}\n`).join(""), "utf8");
  // Size hint: the real tree is ~6 MB; leave room for growth before failing loudly.
  const maxBuffer = 1024 * 1024 * 1024;
  const r = spawnSync("git", args, { input, env: BASE_ENV, windowsHide: true, maxBuffer });
  if (r.error) throw new GitError(args, null, r.error.message);
  if (r.status !== 0) throw new GitError(args, r.status, r.stderr?.toString("utf8") ?? "");
  const out = r.stdout;
  const blobs: (Buffer | null)[] = [];
  let pos = 0;
  for (let i = 0; i < paths.length; i++) {
    const eol = out.indexOf(0x0a, pos);
    if (eol < 0) throw new GitError(args, null, `cat-file --batch: truncated after ${i} blob(s)`);
    const header = out.subarray(pos, eol).toString("utf8").split(" ");
    pos = eol + 1;
    if (header[header.length - 1] === "missing") {
      blobs.push(null);
      continue;
    }
    const size = Number(header[2]);
    if (!Number.isSafeInteger(size) || size < 0) throw new GitError(args, null, `cat-file --batch: bad header for ${paths[i]}`);
    blobs.push(Buffer.from(out.subarray(pos, pos + size)));
    pos += size + 1; // content followed by LF
  }
  return blobs;
}

export function isShallow(bare: string): boolean {
  return inBare(bare, ["rev-parse", "--is-shallow-repository"]).trim() === "true";
}

/**
 * `git fetch --depth 1 origin <sha>` — the incremental fetch GitHub permits for a full SHA.
 * The commit is also stored under `refs/pistack/<sha>` so a later `gc` cannot prune it.
 */
export function fetchRef(bare: string, remote: string, ref: string): void {
  inBare(bare, ["fetch", "--depth", "1", "--no-tags", remote, `+${ref}:refs/pistack/${ref}`]);
}

export interface RemoteRef {
  sha: string;
  ref: string;
}

export function lsRemote(repo: string, extra: string[] = []): RemoteRef[] {
  const out = runGit(["ls-remote", ...extra, repo]);
  const refs: RemoteRef[] = [];
  for (const line of out.split("\n")) {
    const m = /^([0-9a-f]{40})\t(\S+)$/.exec(line.trim());
    if (m) refs.push({ sha: m[1], ref: m[2] });
  }
  return refs;
}

/** Default branch of `repo` as `refs/heads/<name>`, from `ls-remote --symref HEAD`. */
function remoteHead(repo: string): { sha: string | null; name: string | null } {
  const out = runGit(["ls-remote", "--symref", repo, "HEAD"]);
  let sha: string | null = null;
  let name: string | null = null;
  for (const line of out.split("\n")) {
    const sym = /^ref: (\S+)\s+HEAD$/.exec(line.trim());
    if (sym) name = sym[1];
    const m = /^([0-9a-f]{40})\s+HEAD$/.exec(line.trim());
    if (m) sha = m[1];
  }
  return { sha, name };
}

export type MatchKind = "sha" | "ref" | "prefix";

export interface ResolvedTarget {
  /** Full 40-hex SHA. */
  sha: string;
  /** The remote ref that produced it (`refs/heads/main` for `latest`), if any. */
  name: string | null;
  /** How `to` was read: already a full SHA, a ref name / `latest`, or a unique SHA prefix. */
  matched: MatchKind;
}

export class ResolveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ResolveError";
  }
}

/**
 * Turn `<sha|latest|branch|tag|short-sha>` into a full SHA.
 * A full SHA costs nothing; everything else is one `git ls-remote` round-trip.
 */
export function resolveTarget(repo: string, to: string): ResolvedTarget {
  const want = to.trim();
  if (/^[0-9a-f]{40}$/i.test(want)) {
    return { sha: want.toLowerCase(), name: null, matched: "sha" };
  }
  if (want === "latest") {
    const head = remoteHead(repo);
    if (!head.sha) {
      throw new ResolveError(`cannot resolve "latest": ${repo} has no commit at HEAD`);
    }
    return { sha: head.sha, name: head.name, matched: "ref" };
  }
  const refs = lsRemote(repo);
  const byName = refs.filter((r) => r.ref === want || r.ref === `refs/heads/${want}` || r.ref === `refs/tags/${want}`);
  if (byName.length > 0) {
    return { sha: byName[0].sha, name: byName[0].ref, matched: "ref" };
  }
  if (/^[0-9a-f]{4,39}$/i.test(want)) {
    const shas = [...new Set(refs.filter((r) => r.sha.startsWith(want.toLowerCase())).map((r) => r.sha))];
    if (shas.length === 1) {
      // Prefer a named branch over the anonymous HEAD entry when both point at the commit.
      const named = refs.filter((r) => r.sha === shas[0] && r.ref !== "HEAD");
      return { sha: shas[0], name: named[0]?.ref ?? null, matched: "prefix" };
    }
    if (shas.length > 1) {
      throw new ResolveError(`"${want}" is ambiguous on ${repo}: ${shas.join(", ")}`);
    }
  }
  throw new ResolveError(
    `"${want}" is not a ref tip or commit prefix on ${repo}` +
      (/^[0-9a-f]{4,39}$/i.test(want)
        ? `; a short SHA only resolves to a branch or tag tip, use the full 40-char SHA for other commits`
        : ""),
  );
}

/**
 * Resolve a short SHA against the bare cache (`git rev-parse --verify`): the offline / non-tip
 * complement to {@link resolveTarget}, which only sees ref tips. Null when absent or ambiguous.
 */
export function resolveInCache(bare: string, prefix: string): string | null {
  const r = probeGit(["--git-dir", bare, "rev-parse", "--verify", "--quiet", `${prefix}^{commit}`]);
  const out = r.stdout.trim().toLowerCase();
  return r.ok && /^[0-9a-f]{40}$/.test(out) ? out : null;
}

/** Write `git archive <ref>` (plain tar) to `tarFile`. */
export function archiveToTar(bare: string, ref: string, tarFile: string): void {
  inBare(bare, ["archive", "--format=tar", "-o", tarFile, ref]);
}
