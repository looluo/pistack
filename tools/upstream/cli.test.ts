import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from "./cli.ts";
import { LOCK_FILE } from "./paths.ts";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

function run(...args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
}

test("cli with no or unknown command prints usage and exits 2 without touching the Lock", () => {
  const before = readFileSync(LOCK_FILE, "utf8");
  for (const args of [[], ["bump"], ["bogus"]] as string[][]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" ") || "(no args)");
    assert.match(r.stderr, /usage:/);
  }
  assert.equal(readFileSync(LOCK_FILE, "utf8"), before);
});

test("main() is importable and returns the same codes", () => {
  assert.equal(main([]), 2);
  assert.equal(main(["bump"]), 2);
});
