/**
 * `agents/comment-sicko.md` → Pi Profile (plan §6).
 *
 * Frontmatter: keep `name` and `description`; add the host's full tool set, `load_skills: true`
 * (the `/why` step in the body names a skill) and `mcp: off` (a comment review needs no MCP
 * server — same as the host's built-ins). Body: verbatim.
 */
import { cursorToPiKeys, generatedBy, PROFILE_TOOLS, renderFrontmatter, splitProfile, type ProfileText } from "./frontmatter.ts";

export const COMMENT_SICKO_PATH = "agents/comment-sicko.md";

export function convertCommentSicko(src: string, packageVersion: string): ProfileText {
  const { entries, body } = splitProfile(src, COMMENT_SICKO_PATH);
  const frontmatter = renderFrontmatter([
    ...cursorToPiKeys(entries, COMMENT_SICKO_PATH),
    { key: "tools", value: PROFILE_TOOLS },
    { key: "load_skills", value: "true" },
    { key: "mcp", value: "off" },
    generatedBy(packageVersion),
  ]);
  return { frontmatter, body };
}
