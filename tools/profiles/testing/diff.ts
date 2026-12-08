/**
 * Test-only: a readable failure message for snapshot assertions on Profile files.
 *
 * `assert.equal(actual, expected, changedLines(expected, actual))` turns a failed snapshot into
 * the lines that differ (`-` expected, `+` actual), which is the "upstream drifted" hint ticket
 * #5 asks for: a Bump that changes an agent file shows up as the exact frontmatter/body lines
 * that moved, not as two escaped strings.
 */

/** Lines only in `expected` (prefixed `-`) then lines only in `actual` (prefixed `+`), each in order. */
export function changedLines(expected: string, actual: string): string {
  const a = expected.split("\n");
  const b = actual.split("\n");
  const removed = a.filter((line) => !b.includes(line)).map((line) => `- ${line}`);
  const added = b.filter((line) => !a.includes(line)).map((line) => `+ ${line}`);
  return [...removed, ...added].join("\n");
}

/** `changedLines` with a one-line header naming the file and the convention. */
export function driftReport(file: string, expected: string, actual: string): string {
  return `${file} differs from the committed snapshot (- expected, + actual):\n${changedLines(expected, actual)}`;
}
