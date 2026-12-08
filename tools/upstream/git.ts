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
export function remoteHeadBranch(repo: string): string | null {
  const out = runGit(["ls-remote", "--symref", repo, "HEAD"]);
  for (const line of out.split("\n")) {
    const m = /^ref: (\S+)\s+HEAD$/.exec(line.trim());
    if (m) return m[1];
  }
  return null;
}

/** Write `git archive <ref>` (plain tar) to `tarFile`. */
export function archiveToTar(bare: string, ref: string, tarFile: string): void {
  inBare(bare, ["archive", "--format=tar", "-o", tarFile, ref]);
}
