import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LockError, readLock, writeLock } from "./lock.ts";

// Spec source: plan header + ticket #1 (Ref, version, piBuild 1).
const PINNED = {
  repo: "https://github.com/cursor/plugins",
  ref: "ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8",
  version: "0.15.51",
  piBuild: 1,
};

function tempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(join(tmpdir(), "pistack-lock-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("readLock parses a well-formed Lock", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "upstream.lock.json");
  writeFileSync(file, JSON.stringify(PINNED));
  assert.deepEqual(readLock(file), PINNED);
});

test("the committed Lock pins pstack ecaecf2a @ 0.15.51, piBuild 1", () => {
  const lock = readLock(new URL("../../upstream.lock.json", import.meta.url));
  assert.deepEqual(lock, PINNED);
});

test("readLock normalises an uppercase Ref to lowercase", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "upstream.lock.json");
  writeFileSync(file, JSON.stringify({ ...PINNED, ref: PINNED.ref.toUpperCase() }));
  assert.equal(readLock(file).ref, PINNED.ref);
});

test("readLock rejects malformed Locks with a message naming the field", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "upstream.lock.json");
  const cases: Array<[string, unknown, RegExp]> = [
    ["not json", "{ not json", /not valid JSON/],
    ["array", [], /JSON object/],
    ["missing keys", {}, /"repo"/],
    ["empty repo", { ...PINNED, repo: "" }, /"repo"/],
    ["short ref", { ...PINNED, ref: "ecaecf2a" }, /"ref"/],
    ["non-string ref", { ...PINNED, ref: 42 }, /"ref"/],
    ["non-hex ref", { ...PINNED, ref: "z".repeat(40) }, /"ref"/],
    ["empty version", { ...PINNED, version: "" }, /"version"/],
    ["numeric version", { ...PINNED, version: 0.15 }, /"version"/],
    ["piBuild as string", { ...PINNED, piBuild: "1" }, /"piBuild"/],
    ["piBuild zero", { ...PINNED, piBuild: 0 }, /"piBuild"/],
    ["piBuild fractional", { ...PINNED, piBuild: 1.5 }, /"piBuild"/],
  ];
  for (const [name, raw, expected] of cases) {
    writeFileSync(file, typeof raw === "string" ? raw : JSON.stringify(raw));
    assert.throws(() => readLock(file), (err: unknown) => err instanceof LockError && expected.test(err.message), name);
  }
});

test("readLock rejects a missing file", (t) => {
  const dir = tempDir(t);
  assert.throws(() => readLock(join(dir, "nope.json")), LockError);
});

test("writeLock writes canonical 2-space JSON with a trailing newline and round-trips", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "upstream.lock.json");
  writeLock(file, PINNED);
  assert.equal(readFileSync(file, "utf8"), [
    "{",
    '  "repo": "https://github.com/cursor/plugins",',
    '  "ref": "ecaecf2a4bcdf75d2e0ebfcd3a20dcdbcb2320a8",',
    '  "version": "0.15.51",',
    '  "piBuild": 1',
    "}",
    "",
  ].join("\n"));
  assert.deepEqual(readLock(file), PINNED);
});

test("writeLock refuses to write a malformed Lock", (t) => {
  const dir = tempDir(t);
  const file = join(dir, "upstream.lock.json");
  assert.throws(() => writeLock(file, { ...PINNED, piBuild: Number.NaN }), /"piBuild"/);
  assert.throws(() => readFileSync(file));
});
