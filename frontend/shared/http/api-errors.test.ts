import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";

import {
  extractApiErrorDetail,
  extractApiErrorMessage,
  extractAxiosErrorDetail,
} from "@/shared/http/api-errors";

function axiosErrorWith(data: unknown, status = 400): AxiosError {
  const config = { headers: new AxiosHeaders() };
  const response: AxiosResponse = { data, status, statusText: "", headers: {}, config };
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", config, null, response);
}

describe("extractApiErrorDetail", () => {
  it.each([
    ["a non-empty detail", { detail: "Trip is locked." }, "Trip is locked."],
    ["a whitespace-only detail as is", { detail: "  " }, "  "],
  ])("returns %s", (_label, data, expected) => {
    expect(extractApiErrorDetail(data)).toBe(expected);
  });

  it.each([
    ["an empty detail", { detail: "" }],
    ["a non-string detail", { detail: ["Trip is locked."] }],
    ["field errors without detail", { name: ["This field is required."] }],
    ["non_field_errors without detail", { non_field_errors: ["Bad request."] }],
    ["an array body", [{ detail: "Trip is locked." }]],
    ["a string body", "Trip is locked."],
    ["null", null],
  ])("returns null for %s", (_label, data) => {
    expect(extractApiErrorDetail(data)).toBeNull();
  });

  it("differs from extractApiErrorMessage, which trims and falls back to fields", () => {
    const data = { detail: "  ", name: ["This field is required."] };
    expect(extractApiErrorDetail(data)).toBe("  ");
    expect(extractApiErrorMessage(data)).toBe("name: This field is required.");
  });
});

describe("extractAxiosErrorDetail", () => {
  const fallback = "Could not save.";

  it("returns the detail of an Axios error response", () => {
    expect(extractAxiosErrorDetail(axiosErrorWith({ detail: "Name is taken." }), fallback)).toBe(
      "Name is taken.",
    );
  });

  it("accepts a plain object marked as an Axios error", () => {
    const error = { isAxiosError: true, response: { status: 409, data: { detail: "Locked." } } };
    expect(extractAxiosErrorDetail(error, fallback)).toBe("Locked.");
  });

  it.each([
    ["an empty detail", axiosErrorWith({ detail: "" })],
    ["field errors only", axiosErrorWith({ name: ["This field is required."] })],
    ["a missing response", new AxiosError("Network Error", "ERR_NETWORK")],
    ["a non-Axios error with response data", { response: { data: { detail: "Locked." } } }],
    ["a plain Error", new Error("Locked.")],
    ["undefined", undefined],
  ])("uses the fallback for %s", (_label, error) => {
    expect(extractAxiosErrorDetail(error, fallback)).toBe(fallback);
  });
});
