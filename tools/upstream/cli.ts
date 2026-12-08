/**
 * CLI behind `npm run upstream:fetch` and `npm run upstream:bump -- <sha|latest>`.
 *
 *   node tools/upstream/cli.ts fetch
 *   node tools/upstream/cli.ts bump <sha|latest>
 *
 * Exit codes: 0 ok, 1 failure, 2 usage.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { bump } from "./bump.ts";
import { ensureUpstream } from "./ensure.ts";
import type { UpstreamEvent } from "./ensure.ts";
import { readLock } from "./lock.ts";
import { defaultCacheDir, defaultCheckoutDir, LOCK_FILE, REPO_ROOT } from "./paths.ts";

const USAGE = `usage:
  npm run upstream:fetch                  # cache + check out the Lock's Ref
  npm run upstream:bump -- <sha|latest>   # move the Lock to a new Ref and rebuild`;

function short(sha: string): string {
  return sha.slice(0, 7);
}

function progress(e: UpstreamEvent): void {
  switch (e.type) {
    case "fetch":
      console.log(`upstream: fetching ${short(e.ref)} from ${e.from === "origin" ? "origin" : `seed ${e.url}`} (attempt ${e.attempt}/${e.attempts})`);
      return;
    case "fetch-failed":
      console.error(`upstream: attempt ${e.attempt}/${e.attempts} failed: ${e.message.split("\n")[0]}`);
      return;
    case "cache-hit":
      console.log(`upstream: cache hit for ${short(e.ref)}, no download`);
      return;
    case "checkout-hit":
      console.log(`upstream: checkout hit at ${e.checkoutDir}, nothing to do`);
      return;
    case "tarball":
      console.log(`upstream: offline, using tarball ${e.file}`);
      return;
    case "checkout":
      console.log(`upstream: ${e.source === "cache" ? "checked out from cache" : "checked out"} ${short(e.ref)} -> ${e.checkoutDir}`);
  }
}

function fetchCmd(): number {
  const lock = readLock(LOCK_FILE);
  const result = ensureUpstream({ lock, cacheDir: defaultCacheDir(), onEvent: progress });
  console.log(`upstream: ${lock.ref} (pstack ${result.version}) ready at ${result.checkoutDir}`);
  return 0;
}

function runBuildIfPresent(): boolean {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { scripts?: Record<string, string> };
  if (!pkg.scripts?.build) return true;
  console.log("upstream: running build");
  const r = spawnSync("npm", ["run", "build"], { stdio: "inherit", shell: process.platform === "win32" });
  return r.status === 0;
}

function bumpCmd(args: string[]): number {
  const to = args.filter((a) => a !== "--")[0];
  if (!to) {
    console.error(USAGE);
    return 2;
  }
  const result = bump({ to, lockPath: LOCK_FILE, cacheDir: defaultCacheDir(), onEvent: progress });
  const { from, to: next } = result;
  if (!result.changed) {
    console.log(`upstream: Lock already at ${from.ref} (pstack ${from.version}, piBuild ${from.piBuild}); nothing to do`);
    return 0;
  }
  const where = result.resolved.name ? ` (${result.resolved.name})` : "";
  console.log(`upstream: bumped "${to}" -> ${next.ref}${where}`);
  console.log(`  ref:      ${short(from.ref)} -> ${short(next.ref)}`);
  console.log(`  version:  ${from.version} -> ${next.version}`);
  console.log(`  piBuild:  ${from.piBuild} -> ${next.piBuild}`);
  console.log(`  checkout: ${defaultCheckoutDir(next.ref)}`);
  if (!runBuildIfPresent()) {
    console.error("upstream: build failed after bump");
    return 1;
  }
  return 0;
}

export function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case "fetch":
        return fetchCmd();
      case "bump":
        return bumpCmd(rest);
      default:
        console.error(USAGE);
        return 2;
    }
  } catch (err) {
    console.error(`upstream: ${(err as Error).message}`);
    if (process.env.PISTACK_DEBUG) console.error(err);
    return 1;
  }
}

// Direct execution (`node tools/upstream/cli.ts …`), not when imported by a test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
