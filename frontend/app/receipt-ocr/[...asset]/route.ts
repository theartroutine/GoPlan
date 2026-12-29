import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import { dependencies } from "@/package.json";

// lib.js resolves both WASM variants relative to its own URL.
const version = dependencies["tesseract-wasm"];

// Build only these pinned package assets. No user files, model CDN or runtime downloads.
const assets = new Map([
  [`${version}/lib.js`, "tesseract-wasm/dist/lib.js"],
  [`${version}/tesseract-core.wasm`, "tesseract-wasm/dist/tesseract-core.wasm"],
  [`${version}/tesseract-core-fallback.wasm`, "tesseract-wasm/dist/tesseract-core-fallback.wasm"],
  ["eng", "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"],
  ["vie", "@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz"],
]);

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [...assets.keys()].map((asset) => ({ asset: asset.split("/") }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ asset: string[] }> }) {
  const { asset } = await params;
  const path = assets.get(asset.join("/"));
  if (!path) return new Response(null, { status: 404 });
  const bytes = await readFile(join(process.cwd(), "node_modules", path));
  const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
  return new Response(new Uint8Array(path.endsWith(".gz") ? gunzipSync(bytes) : bytes), {
    headers: {
      "Content-Type": type,
      // Bound freshness for the unversioned models and recheck access when cookies change.
      "Cache-Control": "private, max-age=86400, must-revalidate",
      Vary: "Cookie",
    },
  });
}
