/**
 * The Upstream's own script tests, as CI runs them (ticket #9).
 *
 *   node tools/ci/upstream-tests.ts [<build dir>]        `npm run test:upstream`
 *
 * Upstream's CI runs `node --test` over every test file under
 * `pstack/skills/<skill>/scripts/test/` with `fast-check` installed, and with Java and Lean
 * wherever the runner has them. pistack installs none of that: statechart is a documented
 * known gap (plan §9). So each of those test files is classified once, below — it runs where
 * it needs nothing but Node, or it is left out with the reason. A file that is not classified
 * fails this command, so a Bump that brings in a new test file cannot silently skip it; so
 * does a classified file that is gone, so the lists cannot go stale.
 *
 * Not Node's at all: the `.test.ts` files under `build/skills/poteto-mode/scripts/watch-pr/`
 * import `bun:test` and need `bun install` first. The CI job runs `bun test watch-pr` there.
 *
 * Exit codes: 0 every test that ran passed, 1 otherwise, 2 an unclassified or missing file.
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defaultBuildDir } from "../upstream/paths.ts";

/** Paths are relative to `<build>/skills/`, POSIX. */
const STATECHART = "statechart/scripts/test";

/** Needs nothing but Node. */
const RUN: readonly string[] = [
  `${STATECHART}/chart.test.ts`,
  `${STATECHART}/lean-deps.test.ts`,
  `${STATECHART}/lean-steps.test.ts`,
  `${STATECHART}/lean-view.test.ts`,
  `${STATECHART}/messages.test.ts`,
];

/**
 * Needs nothing but Node, but passes only on POSIX; on Windows it is skipped with the reason.
 * `pipeline.test.ts`: "each lean pass imports only lean/ir.ts" compares an import path that
 * `path.relative` spells with backslashes on Windows.
 */
const RUN_ON_POSIX: Readonly<Record<string, string>> = {
  [`${STATECHART}/pipeline.test.ts`]: "one assertion compares an import path that Windows spells with backslashes",
};

/** Never run here, and what it needs that CI does not install. */
const LEFT_OUT: Readonly<Record<string, string>> = {
  [`${STATECHART}/cli.test.ts`]: "Java + tla2tools.jar (mise, or TLA2TOOLS and JAVA); never skips",
  [`${STATECHART}/corpus.test.ts`]: "TLC (TLA2TOOLS); every test skips without it",
  [`${STATECHART}/plain-tlc.test.ts`]: "TLC (TLA2TOOLS); every test skips without it",
  [`${STATECHART}/tlc-out.test.ts`]: "TLC (TLA2TOOLS); every test skips without it",
  [`${STATECHART}/config-fuzz.test.ts`]: "fast-check to import, TLC to run; skips without TLC",
  [`${STATECHART}/differential.test.ts`]: "fast-check to import, TLC to run; skips without TLC",
  [`${STATECHART}/lean-cli.test.ts`]: "Lean 4.34.1",
  [`${STATECHART}/lean-live.test.ts`]: "Lean 4.34.1 (LEAN_SYSROOT); every test skips without it",
  [`${STATECHART}/lean-attribute.test.ts`]: "fast-check, the statechart package's devDependency; passes with nothing else",
  [`${STATECHART}/lean-render.test.ts`]: "fast-check, and `npm install` of pele, mermaid and jsdom into ~/.cache on first run",
  [`${STATECHART}/render.test.ts`]: "`npm install` of pele, mermaid and jsdom into ~/.cache on first run (network)",
};

const posix = process.platform !== "win32";

/** Every `.test.ts` file under `<build>/skills/<skill>/scripts/test/`, relative to `<build>/skills/`, sorted. */
function upstreamTestFiles(buildDir: string): string[] {
  const skills = join(buildDir, "skills");
  const files: string[] = [];
  for (const skill of readdirSync(skills, { withFileTypes: true })) {
    if (!skill.isDirectory()) continue;
    const dir = join(skills, skill.name, "scripts", "test");
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue; // this skill has no scripts/test
    }
    for (const entry of entries) {
      if (entry.endsWith(".test.ts")) files.push(`${skill.name}/scripts/test/${entry}`);
    }
  }
  return files.sort();
}

interface Plan {
  /** Handed to `node --test`, in order. */
  run: string[];
  /** Classified as POSIX-only, and this is Windows: [file, why]. */
  skippedHere: [string, string][];
  /** Classified as needing something CI does not install: [file, what]. */
  leftOut: [string, string][];
  /** In the tree, in no list. */
  unclassified: string[];
  /** In a list, not in the tree. */
  missing: string[];
}

function classify(files: readonly string[]): Plan {
  const known = new Set([...RUN, ...Object.keys(RUN_ON_POSIX), ...Object.keys(LEFT_OUT)]);
  const present = new Set(files);
  const run: string[] = [];
  const skippedHere: [string, string][] = [];
  for (const file of RUN) if (present.has(file)) run.push(file);
  for (const [file, reason] of Object.entries(RUN_ON_POSIX)) {
    if (!present.has(file)) continue;
    if (posix) run.push(file);
    else skippedHere.push([file, reason]);
  }
  return {
    run,
    skippedHere,
    leftOut: Object.entries(LEFT_OUT).filter(([file]) => present.has(file)),
    unclassified: files.filter((file) => !known.has(file)),
    missing: [...known].filter((file) => !present.has(file)).sort(),
  };
}

function main(argv: readonly string[]): number {
  const buildDir = argv[0] ?? defaultBuildDir();
  const plan = classify(upstreamTestFiles(buildDir));
  for (const file of plan.unclassified) {
    console.error(`upstream-tests: ${file} is in ${buildDir} but not classified in tools/ci/upstream-tests.ts — run it, or list it under LEFT_OUT with what it needs`);
  }
  for (const file of plan.missing) {
    console.error(`upstream-tests: ${file} is classified but not in ${buildDir} — a Bump moved or removed it; drop it from tools/ci/upstream-tests.ts`);
  }
  if (plan.unclassified.length > 0 || plan.missing.length > 0) return 2;

  for (const [file, reason] of plan.skippedHere) console.log(`upstream-tests: skipped on Windows: ${file} — ${reason}`);
  for (const [file, reason] of plan.leftOut) console.log(`upstream-tests: left out: ${file} — ${reason}`);
  console.log(`upstream-tests: node --test, ${plan.run.length} file(s) under ${buildDir}/skills/`);
  if (plan.run.length === 0) return 1;

  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--test", ...plan.run.map((file) => join(buildDir, "skills", ...file.split("/")))], {
    stdio: "inherit",
  });
  return r.status ?? 1;
}

// Direct execution (`node tools/ci/upstream-tests.ts`), not when imported.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
