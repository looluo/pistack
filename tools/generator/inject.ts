/**
 * Pipeline steps #4a: copy the Adapter into the tree, find the Cursor names each skill uses,
 * and put the Adapter line behind the H1 of every skill that uses one.
 *
 * Upstream's `classify()` (generate-pstack-harness-trees.mjs `:69-85`) decides which skills get
 * the adaptation hint: it reads every `.md` file under `skills/<name>/` (SKILL.md, playbooks,
 * references), collects the {@link TERMS} keys any of them matches, and adds {@link ROUTE_KEY}
 * when a skill names another skill bare. {@link matchTerms} reproduces that rule so the same 23
 * of 60 skills are wrapped here as in the Upstream's own Claude Code tree; {@link injectAdapterLines}
 * does the insertion (`:128-134`).
 */
import { BuildError } from "./error.ts";
import { ADAPTER_PATH, ADAPTER_SOURCE } from "./manifest.ts";
import { TERMS } from "./terms.ts";
import type { TreeFile } from "./tree.ts";

/**
 * Not a TERMS entry but a key all the same (upstream `ROUTE_KEY`): a skill that sends the reader
 * to another skill as `` `/name` `` or "the **name** skill" without linking it on that line needs
 * the adapter's "Run another pstack skill" row. Six of the 23 wrapped skills hit no TERMS regex.
 */
export const ROUTE_KEY = "Run another pstack skill";

/** skill directory name → the keys it uses (TERMS keys in TERMS order, then {@link ROUTE_KEY}); every skill has an entry. */
export type SkillTerms = ReadonlyMap<string, readonly string[]>;

const SKILL_MD = /^skills\/([^/]+)\/(.+)$/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Does `text`, on some line, name another skill as `` `/name` `` or "the **name** skill" without a
 * link to that skill (`(../name/`) on the same line? Upstream `:72-80`.
 */
function routesBare(text: string, others: readonly string[]): boolean {
  if (others.length === 0) return false;
  const names = others.map(escapeRegExp).join("|");
  const route = new RegExp(`the \\*\\*(?<bold>${names})\\*\\* skill|\`/(?<command>${names})\``, "g");
  return text.split("\n").some((line) =>
    [...line.matchAll(route)].some(({ groups }) => !line.includes(`(../${groups?.bold ?? groups?.command ?? ""}/`)),
  );
}

/**
 * Which Cursor names each skill uses — the Upstream's own rule over the build tree's files:
 *
 *   skills  directories under skills/ that hold a SKILL.md
 *   terms   every TERMS regex tested against every .md file of the skill (not .ts, not images)
 *   route   {@link ROUTE_KEY} when a skill names another skill bare (see {@link routesBare})
 *
 * Skills are returned sorted by name, each with an entry — an empty list for a skill that uses
 * no Cursor name. Feeds the Adapter line ({@link injectAdapterLines}) and the coverage check.
 */
export function matchTerms(files: readonly TreeFile[]): SkillTerms {
  const skills: string[] = [];
  const docs = new Map<string, string[]>();
  for (const f of files) {
    const m = SKILL_MD.exec(f.path);
    if (!m) continue;
    const [, skill, rel] = m;
    if (rel === "SKILL.md") skills.push(skill);
    if (!rel.endsWith(".md")) continue;
    const list = docs.get(skill);
    if (list) list.push(f.bytes.toString("utf8"));
    else docs.set(skill, [f.bytes.toString("utf8")]);
  }
  skills.sort();
  const out = new Map<string, string[]>();
  for (const skill of skills) {
    const texts = docs.get(skill) ?? [];
    const others = skills.filter((name) => name !== skill);
    const used = new Set<string>();
    for (const text of texts) {
      for (const term of TERMS) if (term.re.test(text)) used.add(term.key);
      if (routesBare(text, others)) used.add(ROUTE_KEY);
    }
    const keys = TERMS.map((term) => term.key).filter((key) => used.has(key));
    if (used.has(ROUTE_KEY)) keys.push(ROUTE_KEY);
    out.set(skill, keys);
  }
  return out;
}

/** Options for {@link injectAdapterLines}. */
export interface InjectOptions {
  /** Tree-internal POSIX path of the Adapter, e.g. `docs/harness/pi-electron.md`; a skill links it as `../../<adapterRel>`. */
  adapterRel: string;
  /** Receives one line per skill that uses Cursor names but has no H1 to put the line under (upstream `:91`). */
  problems: string[];
}

/** The adaptation hint, worded as the Upstream words it for Claude Code (`:128-130`), for pi-agent-electron. */
export function adapterLine(adapterRel: string): string {
  return `In pi-agent-electron, read [the pi-agent-electron adapter](../../${adapterRel}) once per session before you follow this skill. ` +
    "It maps the Cursor names in pstack skills to pi-agent-electron.";
}

/** A frontmatter block: `---`, any lines, `---`. What follows is the body the model reads. */
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;
/** The first H1 of a body: a `# ` line and the blank lines (LF or CRLF) that follow it, or the end of the file. */
const H1 = /^(# [^\n]*?)(\r?\n(?:\r?\n)*|$)/m;

/** Byte offset where the body of a SKILL.md starts: after its frontmatter, or 0 without one (a `# ` line inside the frontmatter is a YAML comment, not an H1). */
function bodyStart(text: string): number {
  return FRONTMATTER.exec(text)?.[0].length ?? 0;
}

/**
 * Put {@link adapterLine} directly after the H1 of every `skills/<name>/SKILL.md` that uses a
 * Cursor name ({@link matchTerms}): H1, blank line, the line, blank line, then whatever followed
 * the H1 — with the file's own line endings. However many blank lines followed the H1, exactly
 * one separates it from the line and the line from the body (upstream `:134`).
 *
 * A skill that uses Cursor names but has no H1 cannot carry the line: it is reported through
 * `problems` and left as it is. Every other file — other skills, playbooks, scripts — is
 * returned untouched. The input is never mutated.
 */
export function injectAdapterLines(files: readonly TreeFile[], opts: InjectOptions): TreeFile[] {
  const terms = matchTerms(files);
  const line = opts.adapterRel;
  return files.map((f) => {
    const skill = SKILL_MD.exec(f.path)?.[1];
    if (!skill || !f.path.endsWith("/SKILL.md") || terms.get(skill)?.length === 0) return f;
    const text = f.bytes.toString("utf8");
    const start = bodyStart(text);
    const m = H1.exec(text.slice(start));
    if (!m) {
      opts.problems.push(`skills/${skill}/SKILL.md uses Cursor names but has no H1`);
      return f;
    }
    const h1 = m[1];
    const eol = m[2].startsWith("\r\n") ? "\r\n" : "\n";
    const at = start + m.index;
    const injected = `${h1}${eol}${eol}${adapterLine(line)}${eol}${eol}`;
    return { ...f, bytes: Buffer.from(text.slice(0, at) + injected + text.slice(at + m[0].length), "utf8") };
  });
}

/**
 * The Adapter itself: `docs/adapter/pi-electron.md` as authored in this repository, copied byte
 * for byte to {@link ADAPTER_PATH} in the tree. It goes in before the line that links to it,
 * so that link resolves inside the tree and is never rewritten or flagged.
 */
export function addAdapter(files: readonly TreeFile[], bytes: Buffer): TreeFile[] {
  if (files.some((f) => f.path === ADAPTER_PATH)) {
    throw new BuildError(`${ADAPTER_PATH} is already in the tree: the Adapter is copied from ${ADAPTER_SOURCE} once, by the first pipeline step`);
  }
  return [...files, { path: ADAPTER_PATH, mode: 0o644, bytes }];
}
