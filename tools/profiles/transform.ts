/**
 * Pipeline step #5: the three Profiles under `agents/` of the build tree (plan §3, §6).
 *
 *   agents/poteto-agent.md    converted from the Upstream file   ({@link convertPotetoAgent})
 *   agents/comment-sicko.md   converted from the Upstream file   ({@link convertCommentSicko})
 *   agents/pstack-worker.md   pistack's template                ({@link pstackWorkerFile})
 *
 * The two sources are read from the bare cache at the Lock's Ref — the same authority as the
 * copied skills — not from the checkout. Every file is 644: pistack authors their bytes. Each
 * carries the bridge marker (`generated_by: pstack-bridge <version>`), see `frontmatter.ts`.
 *
 * Upstream drift fails the build instead of degrading quietly: an agent file without a
 * conversion rule, or a source that moved, is named in the error (ticket acceptance: "提示").
 */
import type { BuildContext } from "../generator/build.ts";
import { packageVersion } from "../generator/manifest.ts";
import { text, type TreeFile } from "../generator/tree.ts";
import { loadUpstreamFiles } from "../generator/upstream.ts";
import { COMMENT_SICKO_PATH, convertCommentSicko } from "./comment-sicko.ts";
import { ProfileError, profileText } from "./frontmatter.ts";
import { convertPotetoAgent, POTETO_AGENT_PATH } from "./poteto-agent.ts";
import { PSTACK_WORKER_PATH, pstackWorkerFile } from "./pstack-worker.ts";

/** Directory of the Upstream tree that holds the agent files. */
const AGENTS_DIR = "agents";

/** The Upstream files this step converts; every other blob under `agents/` is drift. */
const SOURCES: readonly string[] = [COMMENT_SICKO_PATH, POTETO_AGENT_PATH];

/** The three Profiles in the build tree, sorted. */
export const PROFILE_PATHS: readonly string[] = [COMMENT_SICKO_PATH, POTETO_AGENT_PATH, PSTACK_WORKER_PATH];

function source(path: string, ctx: BuildContext, byPath: Map<string, TreeFile>): string {
  const file = byPath.get(path);
  if (!file) {
    throw new ProfileError(
      `${path} is not in the Upstream tree at ${ctx.lock.ref.slice(0, 7)}: it moved or was renamed. ` +
        "Re-pin with `npm run upstream:bump -- <sha>` and update the conversion rules under tools/profiles",
    );
  }
  return file.bytes.toString("utf8");
}

export function transformProfiles(files: TreeFile[], ctx: BuildContext): TreeFile[] {
  const version = packageVersion(ctx.lock);
  const agents = loadUpstreamFiles(ctx.cacheDir, ctx.lock.ref, [AGENTS_DIR]);
  const byPath = new Map(agents.map((f) => [f.path, f]));
  for (const { path } of agents) {
    if (!SOURCES.includes(path)) {
      throw new ProfileError(`${path} is in the Upstream's agents/ but has no conversion rule; add one under tools/profiles (plan §6) and a row to the adapter`);
    }
  }
  return [
    ...files,
    text(COMMENT_SICKO_PATH, profileText(convertCommentSicko(source(COMMENT_SICKO_PATH, ctx, byPath), version))),
    text(POTETO_AGENT_PATH, profileText(convertPotetoAgent(source(POTETO_AGENT_PATH, ctx, byPath), version))),
    pstackWorkerFile(version),
  ];
}
