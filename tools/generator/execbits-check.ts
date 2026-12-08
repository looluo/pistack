/**
 * Exec-bit verification on disk — the POSIX half of red line 5 (plan §5, ticket #9).
 *
 *   node tools/generator/execbits-check.ts        `npm run check:execbits`
 *
 * `npm run build` takes every mode from `git ls-tree` at the Lock's Ref (`execBits`), and on
 * POSIX `writeTree` applies it with chmod. This re-plans the tree the same way, then reads the
 * modes back from disk and fails on any difference: a script that lost its bit could not run
 * from the build tree, and a file that gained one is not the tree git holds. It proves the
 * tree an artifact carries is the tree the generator described, before #10 pushes it as `dist`.
 *
 * Windows cannot store the bit (NTFS), so there the check is a no-op that says so and exits 0;
 * the modes exist only in the generator's map there, and `runChecks` compares that map with git.
 *
 * Only files in the map are compared. Anything else on disk (`node_modules` a script test
 * installed, a stray file) is not this check's business: `npm run build` owns the directory.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { CliOptions } from "./cli.ts";
import { planBuild } from "./cli.ts";
import { BuildProblems } from "./checks.ts";
import { BuildError } from "./error.ts";
import { defaultBuildDir } from "../upstream/paths.ts";
import { modeMap } from "./tree.ts";
import type { ExecMode } from "./tree.ts";

export interface ExecBitsResult {
  /** `posix`: every file in the map that is on disk was compared. `win32`: nothing was read. */
  platform: "posix" | "win32";
  /** Files compared against disk. */
  checked: number;
  /** One line per difference, tree-relative POSIX path first. */
  problems: string[];
}

export interface ExecBitsOptions {
  /** Default `process.platform`. `win32` makes the check a no-op: NTFS cannot store the bit. */
  platform?: NodeJS.Platform;
}

const git = (mode: ExecMode): "100755" | "100644" => (mode === 0o755 ? "100755" : "100644");

/** The mode of a file on disk, in git's vocabulary: any exec bit set is 100755. */
function diskMode(path: string): ExecMode {
  return (statSync(path).mode & 0o111) !== 0 ? 0o755 : 0o644;
}

/**
 * Compare the files of a build tree on disk with the modes the generator holds for them.
 * A file that is missing is a problem; a file on disk the map does not hold is ignored.
 */
export function checkExecBitsOnDisk(outDir: string, expected: Record<string, ExecMode>, opts: ExecBitsOptions = {}): ExecBitsResult {
  if ((opts.platform ?? process.platform) === "win32") return { platform: "win32", checked: 0, problems: [] };
  const problems: string[] = [];
  let checked = 0;
  for (const [path, mode] of Object.entries(expected)) {
    const abs = join(outDir, ...path.split("/"));
    let actual: ExecMode;
    try {
      actual = diskMode(abs);
    } catch {
      problems.push(`${path} is in the build tree but missing on disk`);
      continue;
    }
    checked++;
    if (actual !== mode) problems.push(`${path} is ${git(mode)} in the build tree but ${git(actual)} on disk`);
  }
  return { platform: "posix", checked, problems };
}

const WINDOWS_MESSAGE =
  "execbits: skipped on Windows — NTFS cannot store the exec bit; npm run build reports the modes and CI checks them on POSIX";

/** Exit codes: 0 ok (or no-op), 1 a mode differs, a file is missing, or the tree cannot be planned. */
export function main(opts: CliOptions = {}): number {
  if (process.platform === "win32") {
    console.log(WINDOWS_MESSAGE);
    return 0;
  }
  try {
    const expected = modeMap(planBuild(opts).files);
    const result = checkExecBitsOnDisk(opts.outDir ?? defaultBuildDir(), expected);
    for (const problem of result.problems) console.error(`execbits: FAIL ${problem}`);
    if (result.problems.length > 0) return 1;
    const executables = Object.values(expected).filter((mode) => mode === 0o755).length;
    console.log(`execbits: ${result.checked} files, ${executables} executable; on-disk modes match the build tree`);
    return 0;
  } catch (err) {
    if (err instanceof BuildProblems) {
      for (const problem of err.problems) console.error(`execbits: FAIL ${problem}`);
      return 1;
    }
    console.error(`execbits: ${(err as Error).message}`);
    if (!(err instanceof BuildError) && process.env.PISTACK_DEBUG) console.error(err);
    return 1;
  }
}

// Direct execution (`node tools/generator/execbits-check.ts`), not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
