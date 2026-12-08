/**
 * TERMS — the Cursor names the Upstream's harness generator looks for in pstack skills, and the
 * adapter (`docs/adapter/pi-electron.md`) maps to pi-agent-electron names.
 *
 * Copied verbatim, in order, from `scripts/generate-pstack-harness-trees.mjs` at the Lock's Ref
 * (`:28-51`). The contract that comes with it (upstream `:99-102`, plan §5): every key a skill
 * matches must appear literally in the adapter, and this list must equal the Upstream's one for
 * one — `terms.test.ts` reads the script from the bare cache and compares. After a Bump that adds
 * a key Upstream, add it here in the same position and give the adapter a row for it.
 *
 * Matching is #4's job (adapter injection into the 23 SKILL.md files that hit a term); this
 * module only holds the data and the reader the parity test needs.
 */

/** A Cursor name to look for, and the regex that recognises it in a skill's text. */
export interface Term {
  /** The name as the adapter must spell it, backticks and quotes included. */
  key: string;
  /** Matched against every `.md` file of a skill (`re.test(text)`, no `g` flag: stateless). */
  re: RegExp;
}

export const TERMS: readonly Term[] = [
  { key: "`Task`", re: /`Task`|\bTask (tool|subagent|call)/ },
  { key: "`AskQuestion`", re: /AskQuestion/ },
  { key: "todolist", re: /\btodo ?list\b/i },
  { key: "generalPurpose", re: /generalPurpose/ },
  { key: "poteto-agent", re: /poteto-agent/ },
  { key: "comment-sicko", re: /comment-sicko/ },
  { key: "`readonly: true`", re: /readonly: (true|false)|readonly\/Ask/ },
  { key: "`environment: \"cloud\"`", re: /environment: "(cloud|local)"/ },
  { key: "cloud_base_branch", re: /cloud_base_branch/ },
  { key: "`run_in_background: true`", re: /run_in_background/ },
  { key: "`resume`", re: /`resume`/ },
  { key: "`file_attachments`", re: /file_attachments/ },
  { key: "claude-", re: /\bclaude-[a-z]+-\d/ },
  { key: "grok-", re: /\bgrok-\d/ },
  { key: "gpt-", re: /\bgpt-\d/ },
  { key: "inherit-parent", re: /inherit-parent/ },
  { key: "pstack-models.mdc", re: /pstack-models\.mdc/ },
  { key: ".cursor/skills/", re: /\.cursor\/skills/ },
  { key: "~/.cursor/plugins/", re: /\.cursor\/plugins|\.cursor-plugin/ },
  { key: ".cursor/rules/", re: /\.cursor\/rules|always-applied rule/ },
  { key: "agent-transcripts", re: /agent-transcripts|\.cursor\/projects/ },
  { key: "Cursor-only features", re: /Bugbot|Cursor [Aa]utomation|cursor\.(sh|com)\/automations|[Cc]loud [Aa]gent|built-in PR tool/ },
];

/** Repository path, at the Lock's Ref, of the Upstream generator script that defines `TERMS`. */
export const UPSTREAM_GENERATOR_SCRIPT = "scripts/generate-pstack-harness-trees.mjs";

const TERMS_OPEN = "const TERMS = [";

/**
 * The `key` of every entry of the `TERMS` array literal in the Upstream generator script, in the
 * script's order. Reads the text only — nothing is imported or executed. Used by the parity test
 * and by `upstream:bump`, so a term added or renamed Upstream shows up as a diff of this list.
 *
 * Follows the literal entry by entry (`{ key: "…", re: /…/ },`), skipping string and regex
 * bodies, so a `key:` inside a regex is never read as one. Throws when the literal is missing,
 * unterminated, or an entry does not start with a `key` string.
 */
export function extractTermsKeysFromScript(source: string): string[] {
  const open = source.indexOf(TERMS_OPEN);
  if (open < 0) throw new Error("no `const TERMS = [` in the script");
  const scanner = new Scanner(source, open + TERMS_OPEN.length);
  return scanner.terms();
}

/** Minimal reader over the characters of one array literal. Offsets are reported from the literal's start. */
class Scanner {
  private readonly src: string;
  private readonly base: number;
  private pos: number;

  constructor(src: string, start: number) {
    this.src = src;
    this.base = start;
    this.pos = start;
  }

  /** `{ key, re }` objects until `]`; the array must then close with `];`. */
  terms(): string[] {
    const keys: string[] = [];
    for (;;) {
      this.space();
      const ch = this.peek();
      if (ch === undefined) throw new Error("`const TERMS = [` is unterminated: no `];` closes it");
      if (ch === "]") break;
      keys.push(this.entry());
      this.space();
      if (this.peek() === ",") this.pos++;
    }
    this.expect("]");
    this.space();
    this.expect(";");
    return keys;
  }

  /** One `{ key: "…", re: /…/ }`; `re` may be absent (the key alone is what the adapter check needs). */
  private entry(): string {
    this.space();
    if (this.peek() !== "{") throw this.fail("expected a `{ key, re }` entry");
    this.pos++;
    this.space();
    if (!this.startsWith("key")) throw this.fail("TERMS entry without a key: expected `key:`");
    this.pos += 3;
    this.expect(":");
    this.space();
    const key = this.string();
    this.space();
    if (this.peek() === ",") {
      this.pos++;
      this.space();
      if (this.startsWith("re")) {
        this.pos += 2;
        this.expect(":");
        this.space();
        this.regex();
        this.space();
      }
    }
    this.expect("}");
    return key;
  }

  /** A `"…"` or `'…'` literal, with `\x` escapes; returns its value. */
  private string(): string {
    const quote = this.peek();
    if (quote !== '"' && quote !== "'") throw this.fail("expected a quoted key");
    this.pos++;
    let out = "";
    for (;;) {
      const ch = this.peek();
      if (ch === undefined || ch === "\n") throw this.fail("unterminated key string");
      this.pos++;
      if (ch === quote) return out;
      if (ch !== "\\") {
        out += ch;
        continue;
      }
      const escaped = this.peek();
      if (escaped === undefined) throw this.fail("unterminated key string");
      this.pos++;
      out += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped === "r" ? "\r" : escaped;
    }
  }

  /** A `/…/flags` literal. `\/` is an escaped slash; `[…]` may hold bare slashes. */
  private regex(): void {
    if (this.peek() !== "/") throw this.fail("expected a regex for `re`");
    this.pos++;
    let inClass = false;
    for (;;) {
      const ch = this.peek();
      if (ch === undefined || ch === "\n") throw this.fail("unterminated regex");
      this.pos++;
      if (ch === "\\") this.pos++;
      else if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) break;
    }
    while (/[a-z]/i.test(this.peek() ?? "")) this.pos++;
  }

  /** Whitespace and `//` comments, which a later Upstream edit may add. */
  private space(): void {
    for (;;) {
      while (/\s/.test(this.peek() ?? "")) this.pos++;
      if (!this.startsWith("//")) return;
      const eol = this.src.indexOf("\n", this.pos);
      if (eol < 0) {
        this.pos = this.src.length;
        return;
      }
      this.pos = eol;
    }
  }

  private peek(): string | undefined {
    return this.src[this.pos];
  }

  private startsWith(text: string): boolean {
    return this.src.startsWith(text, this.pos);
  }

  private expect(ch: string): void {
    if (this.peek() !== ch) throw this.fail(`expected \`${ch}\``);
    this.pos++;
  }

  private fail(what: string): Error {
    const line = this.src.slice(this.base, this.pos).split("\n").length;
    return new Error(`${what} (TERMS literal line ${line})`);
  }
}
