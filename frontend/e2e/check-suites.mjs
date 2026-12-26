import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

// Select checks publishes this exact matrix for GitHub Actions.
const matrix = { suite: ["desktop", "phone"], part: ["recovery", "trip", "1/4", "2/4", "3/4", "4/4"] };
if (process.argv.includes("--matrix")) {
  console.log(`browser_matrix=${JSON.stringify(matrix)}`);
  process.exit(0);
}

function list(...args) {
  const output = execFileSync("python", ["../backend/e2e/run.py", "--list", ...args], {
    encoding: "utf8",
  });
  const tests = output.split("\n").map((line) => line.trim()).filter((line) => line.startsWith("["));
  assert.equal(tests.length, Number(output.match(/^Total: (\d+) tests? /m)?.[1]), "Incomplete test list");
  return tests;
}

const all = list();
for (const project of ["contracts", "desktop", "phone"]) {
  assert(all.some((test) => test.startsWith(`[${project}]`)), `Missing project: ${project}`);
}
const combined = [];
for (const suite of matrix.suite) {
  for (const part of matrix.part) {
    const tests = list("--suite", suite, "--part", part);
    assert(tests.length, `Empty partition: ${suite} ${part}`);
    assert(tests.every((test) => suite === "desktop"
      ? /^\[(contracts|desktop)\]/.test(test)
      : test.startsWith("[phone]")));
    console.log(`${suite} ${part}: ${tests.length} tests`);
    combined.push(...tests);
  }
}
assert.equal(new Set(combined).size, combined.length, "Duplicate test in CI suites");
assert.deepEqual(combined.sort(), all.sort(), "CI suites must cover the full Playwright run");
console.log(`Verified ${all.length} tests across all CI partitions.`);
