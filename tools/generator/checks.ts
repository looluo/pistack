/**
 * The red lines of the build — every one of them turns the build red when it fails (plan §5).
 *
 *   1  TERMS parity      TERMS equal, one for one and in order, the `TERMS` array in the
 *                        Upstream's generator script at the Lock's Ref (read from the bare cache)
 *   2  coverage          every Cursor name a skill uses — {@link TERMS} key or {@link ROUTE_KEY} —
 *                        appears literally in the Adapter (upstream `:99-102`)
 *   3  frontmatter       each skill's `name` is its folder name, lowercase hyphenated, ≤ 64 chars
 *                        (upstream `:92-97`)
 *   4  links             no relative link resolves inside pstack to a file absent from the tree
 *                        (upstream `:156-164`), see `links.ts`
 *   5  exec bits         every copied file is still in the tree with the mode `git ls-tree`
 *                        holds for it at the Ref (the only exec-bit source that survives Windows)
 *
 * `runChecks` never throws for a failing check: it pushes one line per failure into
 * `problems`, so the caller prints them all and exits 1 once. A cache it cannot read is one
 * more problem, with the command that warms it.
 */
import { bareRepoPath, listTree, readBlobs } from "../upstream/git.ts";
import type { GitTreeEntry } from "../upstream/git.ts";
import type { Lock } from "../upstream/lock.ts";
import { BuildError } from "./error.ts";
import { ROUTE_KEY, matchTerms } from "./inject.ts";
import { findDanglingLinks } from "./links.ts";
import { ADAPTER_PATH } from "./manifest.ts";
import { extractTermsKeysFromScript, TERMS, UPSTREAM_GENERATOR_SCRIPT } from "./terms.ts";
import { COPIED_PATHS, UPSTREAM_DIR } from "./upstream.ts";
import type { TreeFile } from "./tree.ts";

export interface CheckOptions {
  /** The build tree as it is about to be written. */
  files: readonly TreeFile[];
  lock: Lock;
  /** Directory holding the bare cache `upstream.git` — the authority for TERMS and exec bits. */
  cacheDir: string;
  /** Every failure is pushed here, one line each; the caller prints them and exits non-zero. */
  problems: string[];
}

/** Upstream `:53`: a skill folder is lowercase words joined by hyphens. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_NAME = 64;
/** Frontmatter of a SKILL.md: `---`, any lines, `---` — LF or CRLF. */
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Thrown by the pipeline when `problems` is not empty after the checks; the CLI prints each line. */
export class BuildProblems extends BuildError {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`${problems.length} problem(s)`);
    this.name = "BuildProblems";
    this.problems = problems;
  }
}

/** Every blob under `pstack/` at `ref`, or the reason the bare cache could not be read. */
function upstreamTree(bare: string, ref: string): { entries: GitTreeEntry[] } | { error: string } {
  try {
    return { entries: listTree(bare, ref, [UPSTREAM_DIR]) };
  } catch (err) {
    return { error: (err as Error).message.split("\n")[0] };
  }
}

function rel(entry: GitTreeEntry): string {
  return entry.path.slice(UPSTREAM_DIR.length + 1);
}

/** 1. TERMS equal the Upstream generator script's, one for one and in order. */
function checkTermsParity(bare: string, lock: Lock, problems: string[]): void {
  let script: Buffer | null;
  try {
    [script] = readBlobs(bare, lock.ref, [UPSTREAM_GENERATOR_SCRIPT]);
  } catch (err) {
    problems.push(`TERMS parity: cannot read the bare cache (${(err as Error).message.split("\n")[0]}); run \`npm run upstream:fetch\` first`);
    return;
  }
  if (!script) {
    problems.push(
      `TERMS parity: ${UPSTREAM_GENERATOR_SCRIPT} is not in the bare cache at ${lock.ref}; run \`npm run upstream:fetch\` — or, if the Upstream moved the script, re-pin with \`npm run upstream:bump -- <sha>\` and update tools/generator/terms.ts`,
    );
    return;
  }
  let upstream: string[];
  try {
    upstream = extractTermsKeysFromScript(script.toString("utf8"));
  } catch (err) {
    problems.push(`TERMS parity: ${UPSTREAM_GENERATOR_SCRIPT} at ${lock.ref.slice(0, 7)}: ${(err as Error).message}`);
    return;
  }
  const ours = TERMS.map((term) => term.key);
  if (ours.length === upstream.length && ours.every((key, i) => key === upstream[i])) return;
  const onlyUpstream = upstream.filter((key) => !ours.includes(key));
  const onlyOurs = ours.filter((key) => !upstream.includes(key));
  const order = onlyUpstream.length + onlyOurs.length === 0 ? " They are the same keys in a different order." : "";
  problems.push(
    `TERMS differ from the Upstream's script at ${lock.ref.slice(0, 7)}: the script has ${JSON.stringify(onlyUpstream)} which tools/generator/terms.ts lacks, ` +
      `terms.ts has ${JSON.stringify(onlyOurs)} which the script lacks.${order} Match the script's order and give the adapter a row for each new key`,
  );
}

/** 2. Every Cursor name a skill uses appears literally in the Adapter. */
function checkAdapterCoverage(files: readonly TreeFile[], problems: string[]): void {
  const adapter = files.find((f) => f.path === ADAPTER_PATH);
  if (!adapter) {
    problems.push(`pi-electron adapter (${ADAPTER_PATH}) is not in the build tree: the generator copies it there from docs/adapter/pi-electron.md`);
    return;
  }
  const text = adapter.bytes.toString("utf8");
  const users = new Map<string, string[]>();
  for (const [skill, keys] of matchTerms(files)) {
    for (const key of keys) users.set(key, [...(users.get(key) ?? []), skill]);
  }
  for (const key of [...TERMS.map((term) => term.key), ROUTE_KEY]) {
    const using = users.get(key);
    if (using && !text.includes(key)) problems.push(`pi-electron adapter has no row for ${key}, used by ${using.join(", ")}`);
  }
}

/** 3. A skill's frontmatter `name` is its folder name; the folder name is well-formed. */
function checkSkillFrontmatter(files: readonly TreeFile[], problems: string[]): void {
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const skill of matchTerms(files).keys()) {
    const path = `skills/${skill}/SKILL.md`;
    const text = byPath.get(path)?.bytes.toString("utf8") ?? "";
    const frontmatter = FRONTMATTER.exec(text)?.[1] ?? "";
    const name = frontmatter.match(/^name:(.*)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (name !== skill) problems.push(`${path} has name ${JSON.stringify(name ?? "")}, not its folder name ${skill}`);
    if (!SKILL_NAME.test(skill) || skill.length > MAX_SKILL_NAME) {
      problems.push(`skills/${skill} is not lowercase words joined by hyphens, at most ${MAX_SKILL_NAME} characters`);
    }
  }
}

/** 4. No relative link resolves inside pstack to a path absent from the tree. */
function checkDanglingLinks(files: readonly TreeFile[], upstream: ReturnType<typeof upstreamTree>, problems: string[]): void {
  const pstack = "entries" in upstream ? upstream.entries.map(rel) : [];
  problems.push(...findDanglingLinks(files, pstack));
}

/** 5. Every copied Upstream file is still in the tree with the mode git holds for it. */
function checkExecBits(files: readonly TreeFile[], upstream: ReturnType<typeof upstreamTree>, problems: string[]): void {
  if (!("entries" in upstream)) return; // `runChecks` already named the cache and the command
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const entry of upstream.entries) {
    const path = rel(entry);
    if (!COPIED_PATHS.some((dir) => path === dir || path.startsWith(`${dir}/`))) continue;
    const file = byPath.get(path);
    if (!file) {
      problems.push(`${path} is in the Upstream but not in the build tree: a pipeline step dropped it`);
      continue;
    }
    if (file.mode !== (entry.mode === "100755" ? 0o755 : 0o644)) {
      problems.push(`${path} is ${entry.mode} in the Upstream but ${file.mode === 0o755 ? "100755" : "100644"} in the build tree`);
    }
  }
}

/** Run the five checks over the build tree; each failure becomes one line in `problems`. */
export function runChecks(opts: CheckOptions): void {
  const { files, lock, cacheDir, problems } = opts;
  const bare = bareRepoPath(cacheDir);
  const upstream = upstreamTree(bare, lock.ref);
  if ("error" in upstream) problems.push(`cannot list the Upstream tree in the bare cache (${upstream.error}); run \`npm run upstream:fetch\` first`);
  checkTermsParity(bare, lock, problems);
  checkAdapterCoverage(files, problems);
  checkSkillFrontmatter(files, problems);
  checkDanglingLinks(files, upstream, problems);
  checkExecBits(files, upstream, problems);
}
