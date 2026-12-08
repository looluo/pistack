/**
 * Pipeline step #4a: find the Cursor names a skill uses, and put the Adapter line behind its H1.
 *
 * Upstream's `classify()` (generate-pstack-harness-trees.mjs `:69-85`) decides which skills get
 * the adaptation hint: it reads every `.md` file under `skills/<name>/` (SKILL.md, playbooks,
 * references), collects the {@link TERMS} keys any of them matches, and adds {@link ROUTE_KEY}
 * when a skill names another skill bare. {@link matchTerms} reproduces that rule so the same 23
 * of 60 skills are wrapped here as in the Upstream's own Claude Code tree; {@link injectAdapterLines}
 * does the insertion (`:128-134`).
 */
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
