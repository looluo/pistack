/**
 * CLI behind `npm run build`: produce the build tree from the Lock's Ref.
 *
 *   node tools/generator/cli.ts
 *
 * Reads `<repo>/upstream.lock.json`, the bare cache (`PISTACK_CACHE_DIR`) and the checkout
 * (`PISTACK_UPSTREAM_DIR`), and replaces `<repo>/build` (`PISTACK_BUILD_DIR`).
 *
 * Pipeline steps, composed in {@link pipeline} into `buildTree`'s `transform` (each is a pure
 * function of the files plus the Lock and the bare cache):
 *   #4  addAdapter             docs/adapter/pi-electron.md → docs/harness/pi-electron.md, byte for byte
 *   #5  transformProfiles      agents/{poteto-agent,comment-sicko,pstack-worker}.md
 *   #4  injectAdapterLines     the adapter line under the H1 of every skill that uses a Cursor name
 *   #4  rewriteLinks           relative links that leave the tree point at the Lock's Ref
 *   #4  patchWorktreeAuditIn   worktree-audit.sh reads Pi's sessions dir
 *   #4  runChecks              the five red lines — TERMS parity, coverage, frontmatter, links, exec bits
 * and, after the transform, `buildTree`'s own emit step (which the checks therefore never see):
 *   #6  bridge modules         tools/bridge/*.ts → extensions/ (`bridgeDir`, not a Transform)
 *   #8  the bridge's script    tools/bridge/scripts/enable-builtins.mjs → scripts/ (mode 644)
 *
 * A step that cannot do its job reports into `problems`; after the checks, one problem fails
 * the build before anything is written, and every problem is printed.
 *
 * Exit codes: 0 ok, 1 failure.
 *
 * {@link planBuild} is the same plan without the writing; `execbits-check.ts` reads disk against it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { transformProfiles } from "../profiles/transform.ts";
import { bareRepoPath, listTree } from "../upstream/git.ts";
import { readLock } from "../upstream/lock.ts";
import type { Lock } from "../upstream/lock.ts";
import { defaultBuildDir, defaultCacheDir, defaultCheckoutDir, LOCK_FILE, REPO_ROOT } from "../upstream/paths.ts";
import { defaultBridgeDir } from "./bridge.ts";
import { buildTree, planTree } from "./build.ts";
import type { BuildContext, PlanTreeOptions, Transform } from "./build.ts";
import { BuildProblems, runChecks } from "./checks.ts";
import { BuildError } from "./error.ts";
import { addAdapter, adapterLine, injectAdapterLines } from "./inject.ts";
import { rewriteLinks, webRepoUrl } from "./links.ts";
import { ADAPTER_PATH, ADAPTER_SOURCE, packageVersion } from "./manifest.ts";
import { patchWorktreeAuditIn } from "./patch-worktree-audit.ts";
import type { TreeFile } from "./tree.ts";
import { UPSTREAM_DIR } from "./upstream.ts";

/** Every location is injectable so tests can point the CLI at a fixture; defaults follow `paths.ts`. */
export interface CliOptions {
  lockPath?: string;
  cacheDir?: string;
  /** Default: the checkout of the Lock's Ref, `<PISTACK_UPSTREAM_DIR or .upstream>/<sha>`. */
  upstreamDir?: string;
  outDir?: string;
  /** The Adapter source the build copies; default `<repo>/docs/adapter/pi-electron.md`. */
  adapterPath?: string;
  /** Default: `tools/bridge/` of this repo, copied verbatim into the tree's `extensions/`. */
  bridgeDir?: string;
}

/** The Adapter's bytes exactly as committed — whatever their line endings — or a {@link BuildError} naming the file. */
export function readAdapter(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (err) {
    throw new BuildError(`cannot read the Adapter at ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** The Lock and the Adapter as the CLI reads them: explicit paths, else the repo's own. */
function readInputs(opts: CliOptions): { lock: Lock; adapter: Buffer } {
  return {
    lock: readLock(opts.lockPath ?? LOCK_FILE),
    adapter: readAdapter(opts.adapterPath ?? join(REPO_ROOT, ...ADAPTER_SOURCE.split("/"))),
  };
}

/** The locations that depend on the Ref: explicit, else where `paths.ts` puts them. */
function locations(opts: CliOptions, lock: Lock): Pick<PlanTreeOptions, "cacheDir" | "upstreamDir" | "bridgeDir"> {
  return {
    cacheDir: opts.cacheDir ?? defaultCacheDir(),
    upstreamDir: opts.upstreamDir ?? defaultCheckoutDir(lock.ref),
    bridgeDir: opts.bridgeDir ?? defaultBridgeDir(),
  };
}

/** Every blob under the Upstream's `pstack/` at `ref`, pstack-relative: what a relative link may resolve to. */
function upstreamTreePaths(cacheDir: string, ref: string): string[] {
  return listTree(bareRepoPath(cacheDir), ref, [UPSTREAM_DIR]).map((entry) => entry.path.slice(UPSTREAM_DIR.length + 1));
}

export interface PipelineOptions {
  lock: Lock;
  /** The Adapter as read from {@link ADAPTER_SOURCE}. */
  adapter: Buffer;
  /** Every step's and check's failures land here; one line each. */
  problems: string[];
}

/**
 * The production pipeline as one `Transform`. Nothing is mutated in place; when `problems` is
 * not empty after the checks a {@link BuildProblems} is thrown, so `buildTree` writes nothing.
 */
export function pipeline(opts: PipelineOptions): Transform {
  const { lock, problems } = opts;
  return (copied: TreeFile[], ctx: BuildContext): TreeFile[] => {
    let files = addAdapter(copied, opts.adapter);
    files = transformProfiles(files, ctx);
    files = injectAdapterLines(files, { adapterRel: ADAPTER_PATH, problems });
    files = rewriteLinks(files, {
      ref: lock.ref,
      repoUrl: webRepoUrl(lock.repo),
      treePaths: upstreamTreePaths(ctx.cacheDir, lock.ref),
      problems,
    });
    files = patchWorktreeAuditIn(files);
    runChecks({ files, lock, cacheDir: ctx.cacheDir, problems });
    if (problems.length > 0) throw new BuildProblems(problems);
    return files;
  };
}

/** One line on what the pipeline did, counted on the final tree. */
export function summary(files: readonly TreeFile[], lock: Lock): string {
  const skills = files.filter((f) => /^skills\/[^/]+\/SKILL\.md$/.test(f.path));
  const line = adapterLine(ADAPTER_PATH);
  const wrapped = skills.filter((f) => f.bytes.toString("utf8").includes(line)).length;
  const pinned = new RegExp(`/(?:blob|tree)/${lock.ref}/pstack/`, "g");
  const links = files.filter((f) => f.path.endsWith(".md")).reduce((n, f) => n + (f.bytes.toString("utf8").match(pinned)?.length ?? 0), 0);
  const base = webRepoUrl(lock.repo) ?? "the Upstream";
  const plural = links === 1 ? "1 link points" : `${links} links point`;
  return `build: ${skills.length} skills, ${wrapped} SKILL.md with the adapter line; ${plural} at ${base}/blob/${lock.ref.slice(0, 7)}/pstack/…; worktree-audit.sh reads Pi sessions`;
}

/** The build tree as `npm run build` writes it, in memory — nothing on disk is touched or read. */
export interface PlannedBuild {
  lock: Lock;
  /** Sorted, unique, final: what {@link buildTree} would write and whose {@link modeMap} it would report. */
  files: TreeFile[];
}

/**
 * Plan the build tree exactly as {@link main} builds it, without writing. `execbits-check.ts`
 * compares the modes of this plan with what is on disk; a check that re-wrote the tree first
 * would only ever agree with itself.
 */
export function planBuild(opts: CliOptions): PlannedBuild {
  const { lock, adapter } = readInputs(opts);
  const step = pipeline({ lock, adapter, problems: [] });
  return { lock, files: planTree({ ...locations(opts, lock), lock, transform: step }) };
}

export function main(opts: CliOptions = {}): number {
  try {
    const { lock, adapter } = readInputs(opts);
    const problems: string[] = [];
    const step = pipeline({ lock, adapter, problems });
    let built: TreeFile[] = [];
    const result = buildTree({
      ...locations(opts, lock),
      lock,
      outDir: opts.outDir ?? defaultBuildDir(),
      transform: (files, ctx) => (built = step(files, ctx)),
    });
    const executables = Object.values(result.execBits).filter((mode) => mode === 0o755).length;
    console.log(`build: pistack ${packageVersion(lock)} -> ${join(result.outDir)} (${result.files} files, ${executables} executable)`);
    console.log(summary(built, lock));
    return 0;
  } catch (err) {
    if (err instanceof BuildProblems) {
      for (const problem of err.problems) console.error(`build: FAIL ${problem}`);
      return 1;
    }
    console.error(`build: ${(err as Error).message}`);
    if (!(err instanceof BuildError) && process.env.PISTACK_DEBUG) console.error(err);
    return 1;
  }
}

// Direct execution (`node tools/generator/cli.ts`), not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
