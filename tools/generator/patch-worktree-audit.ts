/**
 * Pipeline step #4d: `skills/poteto-mode/scripts/worktree-audit.sh` reads chat transcripts to
 * date the last chat that operated in each worktree. Upstream points it at Cursor's
 * `~/.cursor/projects/<slug>/agent-transcripts/` (`:72-74`, read at `:115-116`); here it reads
 * Pi's sessions dir for the main worktree instead.
 *
 * Pi (session-manager.js `getDefaultSessionDirPath`): `<agent dir>/sessions/--<slug>--/`, where
 * the agent dir is `$PI_CODING_AGENT_DIR`, else `~/.pi/agent`, and `<slug>` is the workspace
 * path with one leading separator dropped and every `/`, `\` and `:` changed to `-` —
 * `C:\x\y` → `--C--x-y--`. A `.` stays. The script only ever searches that one directory; chats
 * opened in a linked worktree keep their sessions under that worktree's own slug.
 *
 * The read of that dir (`:115-116`) is rewritten too: `rg -0` and `xargs -0`, so the path
 * reaches `stat` verbatim. With the Upstream's `rg -l | xargs stat`, ripgrep on Windows prints
 * `…/--<slug>--\\<file>.jsonl`, `xargs` takes the backslash for an escape, `stat` finds nothing,
 * and LAST_CHAT is "-" for every worktree there.
 *
 * Every line is matched byte for byte. When the Upstream moves one, the build fails and names
 * the line rather than shipping a script that silently reads the wrong directory.
 */
import type { TreeFile } from "./tree.ts";

export const WORKTREE_AUDIT_PATH = "skills/poteto-mode/scripts/worktree-audit.sh";

export class PatchError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PatchError";
  }
}

/** The Cursor lines as the pinned Ref holds them (`:72-74`). */
const CURSOR_LINES: readonly string[] = [
  "# Transcripts dir: ~/.cursor/projects/<slugified-repo-path>/agent-transcripts.",
  "slug=$(printf '%s' \"$main_wt\" | sed 's#^/##; s#/#-#g')",
  "transcripts=\"$HOME/.cursor/projects/$slug/agent-transcripts\"",
];

/**
 * Their replacement. sed strips one leading `/`, then one leading `\`, and rewrites `/`, `\`, `:`
 * one character at a time: a backslash inside a bracket expression is not portable across sed
 * implementations, an escaped one outside it is.
 */
const PI_LINES: readonly string[] = [
  "# Sessions dir (pi-agent-electron): ${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/sessions/--<slug>--/,",
  "# where <slug> is the repo path with its leading separator dropped and \"/\", \"\\\" and \":\" changed to \"-\".",
  "agent_dir=\"${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}\"",
  "slug=$(printf '%s' \"$main_wt\" | sed 's#^/##; s#^\\\\##; s#/#-#g; s#\\\\#-#g; s#:#-#g')",
  "transcripts=\"$agent_dir/sessions/--$slug--\"",
];

/** The read of the dir as the pinned Ref holds it (`:115-116`), and its NUL-separated form. */
const CURSOR_READ: readonly string[] = [
  "\t\tf=$(rg -l -e \"${wt}/\" -e \"${wt}\\\"\" \"$transcripts\" 2>/dev/null \\",
  "\t\t\t| xargs stat \"${stat_fmt[@]}\" 2>/dev/null | sort -rn | head -1)",
];
const PI_READ: readonly string[] = [
  "\t\tf=$(rg -0 -l -e \"${wt}/\" -e \"${wt}\\\"\" \"$transcripts\" 2>/dev/null \\",
  "\t\t\t| xargs -0 stat \"${stat_fmt[@]}\" 2>/dev/null | sort -rn | head -1)",
];

const DRIFT = "the Upstream moved it; update tools/generator/patch-worktree-audit.ts to the new shape";

function occurrences(lines: readonly string[], line: string): number[] {
  return lines.flatMap((l, i) => (l === line ? [i] : []));
}

/** Index of the single occurrence of `line`, or a {@link PatchError} naming the script and the line. */
function once(lines: readonly string[], line: string, what: string): number {
  const hits = occurrences(lines, line);
  if (hits.length !== 1) {
    throw new PatchError(`${WORKTREE_AUDIT_PATH}: ${what}: the line ${JSON.stringify(line)} occurs ${hits.length} times, expected 1 — ${DRIFT}`);
  }
  return hits[0];
}

/** Replace `old` — consecutive lines, each exactly once — with `replacement`. */
function swap(lines: string[], old: readonly string[], replacement: readonly string[], what: string): void {
  const at = old.map((line) => once(lines, line, what));
  if (at.some((n, i) => n !== at[0] + i)) {
    throw new PatchError(`${WORKTREE_AUDIT_PATH}: ${what}: the lines are no longer consecutive (lines ${at.map((n) => n + 1).join(", ")}) — ${DRIFT}`);
  }
  lines.splice(at[0], old.length, ...replacement);
}

/**
 * Replace the Cursor transcripts-dir lines with the Pi sessions-dir lines, and the read of that
 * dir with its NUL-separated form. Throws {@link PatchError} naming the script when a line is
 * missing, changed or duplicated, when a block is no longer consecutive, or when a Cursor path
 * survives elsewhere in the script.
 */
export function patchWorktreeAudit(bytes: Buffer): Buffer {
  const path = WORKTREE_AUDIT_PATH;
  const lines = bytes.toString("utf8").split("\n");
  swap(lines, CURSOR_LINES, PI_LINES, "transcripts dir");
  swap(lines, CURSOR_READ, PI_READ, "read of the transcripts dir");
  const left = lines.flatMap((line, i) => (line.includes(".cursor/projects") ? [i + 1] : []));
  if (left.length > 0) {
    throw new PatchError(`${path}: still names .cursor/projects after the patch (line ${left.join(", ")}) — ${DRIFT}`);
  }
  return Buffer.from(lines.join("\n"), "utf8");
}

/** Apply {@link patchWorktreeAudit} to the script in the tree, keeping its mode; every other file passes through. */
export function patchWorktreeAuditIn(files: readonly TreeFile[]): TreeFile[] {
  if (!files.some((f) => f.path === WORKTREE_AUDIT_PATH)) {
    throw new PatchError(
      `${WORKTREE_AUDIT_PATH} is not in the Upstream tree: it moved or was renamed. Re-pin with \`npm run upstream:bump -- <sha>\` and update tools/generator/patch-worktree-audit.ts`,
    );
  }
  return files.map((f) => (f.path === WORKTREE_AUDIT_PATH ? { ...f, bytes: patchWorktreeAudit(f.bytes) } : f));
}
