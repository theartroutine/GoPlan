import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { dependencies } from "@/package.json";
import { generateStaticParams, GET } from "./route";

const version = dependencies["tesseract-wasm"];

function getAsset(path: string) {
  return GET(new Request(`https://example.test/receipt-ocr/${path}`), {
    params: Promise.resolve({ asset: path.split("/") }),
  });
}

it("keeps the worker import and both relative WASM URLs on the pinned runtime version", async () => {
  const worker = await readFile("public/receipt-worker.js", "utf8");
  expect(worker).toContain(`from "/receipt-ocr/${version}/lib.js"`);
  expect(generateStaticParams().map(({ asset }) => asset.join("/")).sort()).toEqual([
    `${version}/lib.js`,
    `${version}/tesseract-core-fallback.wasm`,
    `${version}/tesseract-core.wasm`,
    "eng",
    "vie",
  ]);
});

it.each(generateStaticParams())("limits reuse of $asset to the same browser and cookies", async ({ asset }) => {
  const response = await getAsset(asset.join("/"));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("private, max-age=86400, must-revalidate");
  expect(response.headers.get("Vary")).toBe("Cookie");
});

it("rejects unlisted paths without applying the asset cache policy", async () => {
  const response = await getAsset("other/lib.js");
  expect(response.status).toBe(404);
  expect(response.headers.get("Cache-Control") ?? "").not.toContain("max-age=86400");
});
