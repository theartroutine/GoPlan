import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

function list(...args) {
  const output = execFileSync("python", ["../backend/e2e/run.py", "--list", ...args], {
    encoding: "utf8",
  });
  const tests = output.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("["));
  assert.equal(tests.length, Number(output.match(/^Total: (\d+) tests? /m)?.[1]), "Incomplete test list");
  return tests;
}

const all = list();
const desktop = list("--suite", "desktop");
const phone = list("--suite", "phone");
const combined = [...desktop, ...phone];
assert.equal(new Set(combined).size, combined.length, "Duplicate test in CI suites");
assert.deepEqual(combined.sort(), all.sort(), "CI suites must cover the full Playwright run");
assert(desktop.some((test) => test.startsWith("[contracts]")));
assert(desktop.some((test) => test.startsWith("[desktop]")));
assert(desktop.every((test) => /^\[(contracts|desktop)\]/.test(test)));
assert(phone.length && phone.every((test) => test.startsWith("[phone]")));
console.log(`Verified ${all.length} tests across desktop + contracts (${desktop.length}) and phone (${phone.length}).`);
