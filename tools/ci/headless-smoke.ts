/**
 * `npm run smoke:headless` — the bridge's headless smoke (#6, tools/bridge/testing/headless-smoke.ts)
 * against build/, run the way CI does: everything it touches stays inside `<repo>/.tmp-agent`
 * (gitignored) — the agent dir the bridge writes Profiles into, and HOME / USERPROFILE, so that
 * nothing the SDK resolves from the home directory lands in the real one. Exit 0 means the build
 * tree loads under the real SDK with no extension errors and the bridge injects its section.
 *
 *   node tools/ci/headless-smoke.ts [<build dir>]        default: build
 *
 * Ambient `PI_*` variables (an enclosing pi session names its own agent dir and session file)
 * are not passed on, so a local run sees what a CI runner sees. Exit codes: the smoke's — 0 ok,
 * 1 a check failed or build/ is missing (`npm run build` first).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { REPO_ROOT } from "../upstream/paths.ts";

function main(argv: readonly string[]): number {
  const scratch = join(REPO_ROOT, ".tmp-agent");
  const home = join(scratch, "home");
  mkdirSync(home, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PI_")));
  const r = spawnSync(
    process.execPath,
    ["--disable-warning=ExperimentalWarning", join(REPO_ROOT, "tools", "bridge", "testing", "headless-smoke.ts"), argv[0] ?? "build"],
    { stdio: "inherit", env: { ...env, PI_CODING_AGENT_DIR: scratch, HOME: home, USERPROFILE: home } },
  );
  return r.status ?? 1;
}

// Direct execution (`node tools/ci/headless-smoke.ts`), not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
