/**
 * Test fixture: a tiny stand-in for `cursor/plugins` with GitHub-like server settings.
 *
 *   work/          non-bare clone with two commits on `main`
 *   upstream.git/  bare repo (use its path as `repo`); HEAD -> main so `latest` resolves
 *
 * Each commit writes `pstack/plugin.json` with a known version, so tests can assert the
 * version read back by the tool against a literal they chose themselves.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export interface UpstreamFixture {
  /** temp root; remove with {@link cleanup} */
  root: string;
  /** bare repository path — pass as `repo` */
  bare: string;
  /** non-bare clone of {@link bare} (the tree as a contributor would have it) */
  work: string;
  /** SHA of the first commit */
  first: string;
  /** SHA of the tip of `main` */
  latest: string;
  versions: Record<string, string>;
  cleanup: () => void;
}

/** Run git with a fixed identity, no signing and no CRLF conversion; returns stdout. */
export function git(args: string[], cwd: string): string {
  const r = spawnSync(
    "git",
    ["-c", "user.name=pistack-test", "-c", "user.email=pistack@test.invalid", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args],
    { cwd, encoding: "utf8" },
  );
  if (r.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${r.status}): ${r.stderr}`);
  }
  return r.stdout;
}

export function writeUpstreamTree(dir: string, version: string, extraFile = "notes.md"): void {
  mkdirSync(join(dir, "pstack", "skills", "demo"), { recursive: true });
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(
    join(dir, "pstack", "plugin.json"),
    JSON.stringify({ name: "pstack", version, description: "fixture" }, null, 2) + "\n",
  );
  writeFileSync(join(dir, "pstack", "skills", "demo", "SKILL.md"), `---\nname: demo\n---\n\n# demo ${version}\n`);
  writeFileSync(join(dir, "scripts", "tool.sh"), "#!/usr/bin/env bash\necho " + version + "\n");
  writeFileSync(join(dir, "README.md"), `# fixture ${version}\n\n${extraFile}\n`);
}

function commitAll(work: string, message: string): string {
  git(["add", "-A"], work);
  git(["update-index", "--chmod=+x", "scripts/tool.sh"], work);
  git(["commit", "-q", "-m", message], work);
  return git(["rev-parse", "HEAD"], work).trim();
}

export function createUpstreamFixture(): UpstreamFixture {
  // "a.b" is deliberate: with backslash paths, `\a` is one of the escape runs MSYS GNU tar
  // decodes in `-C`, so every Windows test goes through the path shape that bit in production.
  const tmp = mkdtempSync(join(tmpdir(), "pistack-fixture-"));
  const root = join(tmp, "a.b");
  mkdirSync(root, { recursive: true });
  const work = join(root, "work");
  const bare = join(root, "upstream.git");
  mkdirSync(work, { recursive: true });
  git(["init", "-q", "-b", "main", work], root);
  writeUpstreamTree(work, "0.0.1");
  const first = commitAll(work, "first");
  writeUpstreamTree(work, "0.0.2", "second commit");
  const latest = commitAll(work, "second");
  git(["init", "-q", "--bare", "-b", "main", bare], root);
  // GitHub allows fetch-by-SHA of any reachable commit; mirror that so non-tip SHAs are fetchable.
  git(["config", "uploadpack.allowReachableSHA1InWant", "true"], bare);
  git(["push", "-q", bare, "main"], work);
  return {
    root,
    bare,
    work,
    first,
    latest,
    versions: { [first]: "0.0.1", [latest]: "0.0.2" },
    cleanup: () => rmSync(tmp, { recursive: true, force: true }),
  };
}

/** A shallow clone of {@link fx.bare}, like the reference clone `D:/TEMP/cursor-plugins`. */
export function cloneShallow(fx: UpstreamFixture, dir: string, depth = 1): void {
  git(["clone", "-q", "--depth", String(depth), pathToFileURL(fx.bare).href, dir], fx.root);
}
