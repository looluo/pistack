/**
 * `agents/poteto-agent.md` → Pi Profile (plan §6, ADR 0003).
 *
 * Frontmatter: keep `name` and `description`; drop the Cursor `model:` slug; `is_background: true`
 * becomes `run_in_background: true`; add the host's full tool set, `load_skills: true` (so the
 * pstack skill catalog is advertised to the delegate), `mcp: on`, `prompt_mode: append` and the
 * bridge marker.
 *
 * Body: everything stays except the Cursor fallback chain for locating `poteto-mode/SKILL.md`.
 * Cursor's chain (search `~/.cursor/plugins/`, pick the highest `plugin.json` version, "your
 * catalog hides this skill") becomes the Pi chain: the parent's absolute path → the
 * `poteto-mode` entry in the delegate's own skill catalog → `~/.pi/agent/git/**` (where
 * `pi install git:` puts packages; plan §2 #11). Under `load_skills: true` the catalog shows the
 * skill, so that claim goes.
 */
import { cursorToPiKeys, generatedBy, ProfileError, renderFrontmatter, splitProfile, type ProfileText } from "./frontmatter.ts";

export const POTETO_AGENT_PATH = "agents/poteto-agent.md";

/** The host's full built-in tool set, spelled out rather than left to a preset. */
export const PROFILE_TOOLS = "read, bash, edit, write, grep, find, ls";

/** The Cursor fallback chain in the Upstream body runs from here (inclusive) … */
const CURSOR_CHAIN_START = "With no path, before any other work, search `~/.cursor/plugins/`";
/** … to here (inclusive). Everything between is replaced by {@link PI_FALLBACK}. */
const CURSOR_CHAIN_END = "If no such file exists, stop and tell your parent.";

/**
 * The Pi fallback chain. "The location it lists" is the catalog entry's path, which the host
 * renders per skill (`formatSkillsForPrompt`) — no Cursor manifest to compare versions by.
 */
export const PI_FALLBACK =
  "With no path, before any other work, take the `poteto-mode` entry in your own skill catalog and read the `SKILL.md` at the location it lists. " +
  "If the catalog has no such entry, search `~/.pi/agent/git/**/skills/poteto-mode/SKILL.md`. If no such file exists, stop and tell your parent.";

export function convertPotetoAgent(src: string, packageVersion: string): ProfileText {
  const { entries, body } = splitProfile(src, POTETO_AGENT_PATH);
  const frontmatter = renderFrontmatter([
    ...cursorToPiKeys(entries, POTETO_AGENT_PATH),
    { key: "tools", value: PROFILE_TOOLS },
    { key: "load_skills", value: "true" },
    { key: "mcp", value: "on" },
    { key: "prompt_mode", value: "append" },
    generatedBy(packageVersion),
  ]);
  return { frontmatter, body: replaceCursorChain(body) };
}

function replaceCursorChain(body: string): string {
  const start = body.indexOf(CURSOR_CHAIN_START);
  const end = start < 0 ? -1 : body.indexOf(CURSOR_CHAIN_END, start);
  if (start < 0 || end < 0) {
    throw new ProfileError(
      `${POTETO_AGENT_PATH}: the Cursor fallback chain ("${CURSOR_CHAIN_START}" … "${CURSOR_CHAIN_END}") is no longer in the body; ` +
        "re-read the Upstream file and update the rule in tools/profiles/poteto-agent.ts (plan §6)",
    );
  }
  const out = body.slice(0, start) + PI_FALLBACK + body.slice(end + CURSOR_CHAIN_END.length);
  const leftover = out.match(/\S*\.cursor[-/]\S*/);
  if (leftover) throw new ProfileError(`${POTETO_AGENT_PATH}: a Cursor path (${leftover[0]}) survived the conversion; update the rule in tools/profiles/poteto-agent.ts`);
  return out;
}
