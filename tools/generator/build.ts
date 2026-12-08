/**
 * Generator — turn the pinned Upstream into the build tree: a Pi package root (plan §3, §5).
 *
 *   load     bytes + modes of skills/, docs/guide/, LICENSE from the bare cache at `lock.ref`
 *   transform  in-place rewrites of the loaded files (adapter injection, link rewrites, profiles: #3–#5)
 *   emit     manifest, CHANGELOG, README, the bridge modules (tools/bridge/ → extensions/),
 *            which may import at run time only the host-provided packages the manifest names as peers,
 *            and the bridge's script (tools/bridge/scripts/enable-builtins.mjs → scripts/);
 *            write everything sorted to `outDir`
 *
 * `buildTree` is a pure function of (Lock, bare cache, bridge sources): no timestamps, no host paths in the
 * output, POSIX paths inside the tree — two runs, or a run on Windows and one on Ubuntu,
 * produce identical bytes. Exec bits come from git tree modes; on Windows they are only
 * reported (`execBits`), on POSIX they are also applied with chmod.
 *
 * {@link planTree} is everything but the writing: the same tree in memory, for a check that
 * must not touch disk (`execbits-check.ts`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Lock } from "../upstream/lock.ts";
import { bareRepoPath, hasCommit } from "../upstream/git.ts";
import { assertBridgeImportsDeclared, bridgeFiles, bridgeScriptFile, defaultBridgeDir } from "./bridge.ts";
import { BuildError } from "./error.ts";
import {
  CHANGELOG_PATH,
  PEER_DEPENDENCIES,
  README_PATH,
  renderChangelog,
  renderManifest,
  renderReadme,
} from "./manifest.ts";
import { loadUpstreamFiles } from "./upstream.ts";
import { modeMap, sortByPath, text, writeTree } from "./tree.ts";
import type { ExecMode, TreeFile } from "./tree.ts";

export { BuildError } from "./error.ts";

/** What a transform step can rely on besides the files themselves. */
export interface BuildContext {
  lock: Lock;
  /** Holds `upstream.git`; `loadUpstreamFiles(cacheDir, lock.ref, […])` reads more Upstream blobs. */
  cacheDir: string;
}

/**
 * A pipeline step (#3 adapter injection, #4 link rewrite, #5 profiles): return the new file list.
 * Add a step by composing it into the `transform` passed to {@link buildTree}; the CLI wires
 * the production steps in `cli.ts`.
 */
export type Transform = (files: TreeFile[], ctx: BuildContext) => TreeFile[];

export interface PlanTreeOptions {
  /**
   * Checkout of `lock.ref` as `npm run upstream:fetch` materializes it. Not read for bytes
   * (see `upstream.ts`); it must exist so that a forgotten fetch fails here, with the fix named.
   */
  upstreamDir: string;
  lock: Lock;
  /** Directory holding the bare cache `upstream.git` — the authority for bytes and modes. */
  cacheDir: string;
  /** The Bridge's sources (`tools/bridge/` in this repo): its modules copied verbatim into `extensions/`, its `scripts/enable-builtins.mjs` into `scripts/`. Default: `defaultBridgeDir()`. */
  bridgeDir?: string;
  /** Pipeline steps applied to the copied Upstream files, in order. Default: copy verbatim. */
  transform?: Transform;
}

export interface BuildTreeOptions extends PlanTreeOptions {
  /** Build tree root. Recreated from scratch; must be empty, new, or a previous build tree. */
  outDir: string;
}

export interface BuildTreeResult {
  outDir: string;
  /** Number of files written. */
  files: number;
  /** Exec bit per tree-relative POSIX path, from git tree modes. */
  execBits: Record<string, ExecMode>;
}

const PLUGIN_JSON = "pstack/plugin.json";

function assertCheckout(upstreamDir: string): void {
  if (!existsSync(join(upstreamDir, PLUGIN_JSON))) {
    throw new BuildError(`${upstreamDir} is not an Upstream checkout; run \`npm run upstream:fetch\` first`);
  }
}

function assertCache(bare: string, ref: string): void {
  if (!hasCommit(bare, ref)) {
    throw new BuildError(
      `bare cache ${bare} does not hold ${ref}: bytes and exec bits are read from git; run \`npm run upstream:fetch\` first`,
    );
  }
}

/**
 * Only ever wipe a directory this generator owns: new, empty, or a previous build tree.
 * A build tree has `package.json` named pistack with a `pi` manifest; the source repo has the
 * same name, so the Lock's presence vetoes it.
 */
function assertOutDir(outDir: string): void {
  let entries: string[];
  try {
    entries = existsSync(outDir) ? readdirSync(outDir) : [];
  } catch (err) {
    throw new BuildError(`cannot use ${outDir} as the build tree root: ${(err as Error).message}`, { cause: err });
  }
  if (entries.length === 0) return;
  let isBuildTree = false;
  try {
    const pkg = JSON.parse(readFileSync(join(outDir, "package.json"), "utf8")) as { name?: unknown; pi?: unknown };
    isBuildTree = pkg.name === "pistack" && typeof pkg.pi === "object" && pkg.pi !== null && !existsSync(join(outDir, "upstream.lock.json"));
  } catch {
    isBuildTree = false;
  }
  if (!isBuildTree) {
    throw new BuildError(`${outDir} is not empty and not a previous pistack build tree; refusing to overwrite it`);
  }
}

/** The text files pistack authors itself, rendered from the Lock, as opposed to copies of the Upstream. */
export function generatedFiles(lock: Lock): TreeFile[] {
  return [
    text(CHANGELOG_PATH, renderChangelog(lock)),
    text(README_PATH, renderReadme()),
    text("package.json", renderManifest(lock)),
  ];
}

/**
 * The build tree in memory, sorted, every path unique: the copied Upstream files through the
 * pipeline steps, the generated text files, and the bridge modules. Throws a {@link BuildError}
 * naming the fix when the checkout or the bare cache is missing. Writes nothing.
 */
export function planTree(opts: PlanTreeOptions): TreeFile[] {
  const { lock, cacheDir } = opts;
  assertCheckout(opts.upstreamDir);
  const bare = bareRepoPath(cacheDir);
  assertCache(bare, lock.ref);
  const bridge = bridgeFiles(opts.bridgeDir ?? defaultBridgeDir());
  assertBridgeImportsDeclared(bridge, PEER_DEPENDENCIES);
  const script = bridgeScriptFile(opts.bridgeDir ?? defaultBridgeDir());

  const copied = loadUpstreamFiles(cacheDir, lock.ref);
  const ctx: BuildContext = { lock, cacheDir };
  const transformed = opts.transform ? opts.transform(copied, ctx) : copied;
  const files = sortByPath([...transformed, ...generatedFiles(lock), ...bridge, script]);
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.path)) throw new BuildError(`duplicate path in build tree: ${f.path}`);
    seen.add(f.path);
  }
  return files;
}

export function buildTree(opts: BuildTreeOptions): BuildTreeResult {
  assertOutDir(opts.outDir);
  const files = planTree(opts);
  writeTree(opts.outDir, files);
  return { outDir: opts.outDir, files: files.length, execBits: modeMap(files) };
}
