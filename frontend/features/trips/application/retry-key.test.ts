import { describe, expect, it } from "vitest";

import { createRetryKey, isUnansweredWrite } from "./retry-key";

const answered = (status: number) => ({ isAxiosError: true, response: { status } });

describe("retry key", () => {
  it("keeps one key per payload until an attempt gets a definite answer", () => {
    const retryKey = createRetryKey();
    const first = retryKey.take("a");
    expect(retryKey.take("a")).toBe(first);

    retryKey.settle(answered(504));
    expect(retryKey.take("a")).toBe(first);
    retryKey.settle({ isAxiosError: true, code: "ECONNABORTED" });
    expect(retryKey.take("a")).toBe(first);

    retryKey.settle(answered(409));
    const second = retryKey.take("a");
    expect(second).not.toBe(first);

    retryKey.settle();
    expect(retryKey.take("a")).not.toBe(second);
  });

  it("starts a new key when the payload changes", () => {
    const retryKey = createRetryKey();
    const first = retryKey.take("a");
    expect(retryKey.take("b")).not.toBe(first);
  });

  it.each([
    [answered(500), true],
    [answered(503), true],
    [{ isAxiosError: true }, true],
    [new Error("unknown"), true],
    [answered(400), false],
    [answered(403), false],
    [answered(409), false],
    [answered(429), false],
  ])("treats %o as unanswered: %s", (error, expected) => {
    expect(isUnansweredWrite(error)).toBe(expected);
  });
});
