/**
 * Profile frontmatter, line by line.
 *
 * The host parses `~/.pi/agent/agents/*.md` with a YAML parser (pi-web `lib/subagents.ts`,
 * `parseProfileFile`) and reads only snake_case keys: `loadSkills` and `is_background` are
 * ignored, `mcp` is on only for `"on"`/`true`, `run_in_background` is the background switch.
 * Unrecognised keys are kept as they are when the host re-saves a file, which is what makes
 * {@link MARKER_KEY} work as the bridge's write/skip marker (ticket #6).
 *
 * pstack's agent files hold nothing but `key: plain scalar` lines, so the generator splits and
 * re-renders lines itself: zero dependencies, and the output is exactly what a snapshot pins.
 */
export interface FrontmatterEntry {
  key: string;
  value: string;
}

/** A Profile as the converter produces it: the frontmatter block (closing `---` included) and the body. */
export interface ProfileText {
  frontmatter: string;
  body: string;
}

export class ProfileError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ProfileError";
  }
}

/** The host's full built-in tool set (`DEFAULT_TOOLS`), spelled out rather than left to a preset. */
export const PROFILE_TOOLS = "read, bash, edit, write, grep, find, ls";

/** Keys the host reads are snake_case; a camelCase key from the Upstream would be silently ignored. */
const SNAKE_CASE = /^[a-z][a-z0-9_]*$/;

/**
 * Split `src` into frontmatter entries (in file order) and the body after the closing `---`.
 * Only `key: value` lines are understood — anything else fails loudly, because a YAML
 * construct we do not model would otherwise be passed through unread by the host.
 */
export function splitProfile(src: string, file: string): { entries: FrontmatterEntry[]; body: string } {
  if (!src.startsWith("---\n")) throw new ProfileError(`${file} has no frontmatter: it must start with a "---" line`);
  const close = src.indexOf("\n---\n", 4);
  if (close < 0) throw new ProfileError(`${file} has no closing "---" line`);
  const entries = src.slice(4, close).split("\n").map((line, i): FrontmatterEntry => {
    const colon = line.indexOf(": ");
    if (colon <= 0) throw new ProfileError(`${file}:${i + 2}: expected "key: value", got ${JSON.stringify(line)}`);
    return { key: line.slice(0, colon), value: line.slice(colon + 2) };
  });
  return { entries, body: src.slice(close + 5) };
}

/**
 * One `key: value` line per entry between `---` lines.
 *
 * Values go out as YAML plain scalars. The host's parser (`js-yaml`) turns a YAML error into
 * `data: null` — the Profile would silently lose every key — so a value YAML would read
 * differently (a `: ` mapping split, a ` #` comment, a leading indicator) is refused here.
 */
export function renderFrontmatter(entries: readonly FrontmatterEntry[]): string {
  return `---\n${entries.map((e) => `${e.key}: ${plainScalar(e)}`).join("\n")}\n---\n`;
}

function plainScalar({ key, value }: FrontmatterEntry): string {
  if (value === "" || /: | #/.test(value) || /^[\s@`*&!|>%\[\]{},"']/.test(value) || /^[-?:]\s/.test(value)) {
    throw new ProfileError(`${key}: ${JSON.stringify(value)} is not a plain YAML scalar the host would read back as-is; reword it (no ": ", no " #", no leading indicator)`);
  }
  return value;
}

export function profileText({ frontmatter, body }: ProfileText): string {
  return frontmatter + body;
}

/** Every key must be snake_case, or the host will not read it. */
export function assertSnakeCase(entries: readonly FrontmatterEntry[], file: string): void {
  for (const { key } of entries) {
    if (!SNAKE_CASE.test(key)) throw new ProfileError(`${file}: frontmatter key ${JSON.stringify(key)} is not snake_case; the host would ignore it — rename or drop it in the conversion rule`);
  }
}

/**
 * The cross-ticket marker (plan §7 "profile 自写", ticket #6): every generated Profile carries
 * `generated_by: pstack-bridge <packageVersion>`; the bridge copies the file verbatim and
 * compares this line to decide between write and skip.
 */
export const MARKER_KEY = "generated_by";

export function generatedBy(packageVersion: string): FrontmatterEntry {
  return { key: MARKER_KEY, value: `pstack-bridge ${packageVersion}` };
}

/**
 * Upstream keys the host would misread: `model:` holds a Cursor slug (the host throws
 * "Subagent model not found" on every spawn — the adapter passes `model` per call instead),
 * and `is_background` is not read at all, so `true` becomes `run_in_background: true`.
 * Every other key passes through, in order.
 */
export function cursorToPiKeys(entries: readonly FrontmatterEntry[], file: string): FrontmatterEntry[] {
  const out: FrontmatterEntry[] = [];
  for (const { key, value } of entries) {
    if (key === "model") continue;
    if (key === "is_background") {
      if (value === "true") out.push({ key: "run_in_background", value: "true" });
      continue;
    }
    out.push({ key, value });
  }
  assertSnakeCase(out, file);
  return out;
}
