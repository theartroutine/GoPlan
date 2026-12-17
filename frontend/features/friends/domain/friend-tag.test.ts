import { describe, expect, it } from "vitest";

import { normalizeFriendTag } from "./friend-tag";

describe("normalizeFriendTag", () => {
  it.each([
    ["minh#ABC123", "minh#ABC123"],
    ["  Minh # abc123  ", "minh#ABC123"],
    ["MINH#abc123", "minh#ABC123"],
    ["abc#000000", "abc#000000"],
    [`${"a".repeat(24)}#ZZZZZZ`, `${"a".repeat(24)}#ZZZZZZ`],
    ["\tsam#Tag123\n", "sam#TAG123"],
    // Python's str.strip() also removes U+001C and U+0085.
    ["\u001csam#TAG123\u0085", "sam#TAG123"],
  ])("accepts %j as %j", (input, expected) => {
    expect(normalizeFriendTag(input)).toBe(expected);
  });

  it.each([
    "",
    "mi",
    "minh",
    "minh#",
    "minh#AB",
    "minh#ABC12",
    "minh#ABC1234",
    "mi#ABC123",
    `${"a".repeat(25)}#ABC123`,
    "minh1#ABC123",
    "min h#ABC123",
    "minh#ABC 12",
    "minh#AB-123",
    "minh##ABC123",
    "minh#ABC#123",
    "#ABC123",
    "mính#ABC123",
    // Python's str.strip() keeps a byte-order mark, so the API rejects it.
    "\ufeffminh#ABC123",
  ])("rejects %j", (input) => {
    expect(normalizeFriendTag(input)).toBeNull();
  });

  it("strips long whitespace runs in linear time", () => {
    const padding = " ".repeat(200_000);
    const started = performance.now();
    expect(normalizeFriendTag(`${padding}minh#ABC123${padding}`)).toBe("minh#ABC123");
    expect(normalizeFriendTag(`minh${padding}x#ABC123`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
