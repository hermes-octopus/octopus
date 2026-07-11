import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parseLock, validateLock } from "../scripts/check_upstreams.mjs";

test("upstream checker parses and validates the committed lock without Python", async () => {
  const lock = parseLock(await readFile(new URL("../upstreams.lock.yaml", import.meta.url), "utf8"));

  assert.deepEqual(Object.keys(lock).sort(), ["hermes", "opencode", "openwork"]);
  assert.deepEqual(validateLock(lock), []);
});

test("upstream checker rejects incomplete or abbreviated lock records", () => {
  const invalid = parseLock(`upstreams:\n  hermes:\n    repository: "owner/repo"\n    commit: "abc"\n`);
  const errors = validateLock(invalid);

  assert.ok(errors.some((error) => error.includes("missing upstream section: opencode")));
  assert.ok(errors.some((error) => error.includes("hermes: missing version")));
  assert.ok(errors.some((error) => error.includes("40-character")));
});
