/**
 * CLI behind `npm run build`: produce the build tree from the Lock's Ref.
 *
 *   node tools/generator/cli.ts
 *
 * Reads `<repo>/upstream.lock.json`, the bare cache (`PISTACK_CACHE_DIR`) and the checkout
 * (`PISTACK_UPSTREAM_DIR`), and replaces `<repo>/build` (`PISTACK_BUILD_DIR`).
 * Exit codes: 0 ok, 1 failure.
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readLock } from "../upstream/lock.ts";
import { defaultBuildDir, defaultCacheDir, defaultCheckoutDir, LOCK_FILE } from "../upstream/paths.ts";
import { defaultBridgeDir } from "./bridge.ts";
import { BuildError, buildTree } from "./build.ts";
import { packageVersion } from "./manifest.ts";

/** Every location is injectable so tests can point the CLI at a fixture; defaults follow `paths.ts`. */
export interface CliOptions {
  lockPath?: string;
  cacheDir?: string;
  /** Default: the checkout of the Lock's Ref, `<PISTACK_UPSTREAM_DIR or .upstream>/<sha>`. */
  upstreamDir?: string;
  outDir?: string;
  /** Default: `tools/bridge/` of this repo, copied verbatim into the tree's `extensions/`. */
  bridgeDir?: string;
}

export function main(opts: CliOptions = {}): number {
  try {
    const lock = readLock(opts.lockPath ?? LOCK_FILE);
    const result = buildTree({
      upstreamDir: opts.upstreamDir ?? defaultCheckoutDir(lock.ref),
      lock,
      cacheDir: opts.cacheDir ?? defaultCacheDir(),
      outDir: opts.outDir ?? defaultBuildDir(),
      bridgeDir: opts.bridgeDir ?? defaultBridgeDir(),
    });
    const executables = Object.values(result.execBits).filter((mode) => mode === 0o755).length;
    console.log(
      `build: pistack ${packageVersion(lock)} -> ${join(result.outDir)} (${result.files} files, ${executables} executable)`,
    );
    return 0;
  } catch (err) {
    console.error(`build: ${(err as Error).message}`);
    if (!(err instanceof BuildError) && process.env.PISTACK_DEBUG) console.error(err);
    return 1;
  }
}

// Direct execution (`node tools/generator/cli.ts`), not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
