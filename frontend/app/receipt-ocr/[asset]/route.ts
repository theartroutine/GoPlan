import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

// Build only these pinned package assets. No user files, model CDN or runtime downloads.
const assets = new Map([
  ["lib.js", "tesseract-wasm/dist/lib.js"],
  ["tesseract-core.wasm", "tesseract-wasm/dist/tesseract-core.wasm"],
  ["tesseract-core-fallback.wasm", "tesseract-wasm/dist/tesseract-core-fallback.wasm"],
  ["eng", "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"],
  ["vie", "@tesseract.js-data/vie/4.0.0_best_int/vie.traineddata.gz"],
]);

export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return [...assets.keys()].map((asset) => ({ asset }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ asset: string }> }) {
  const { asset } = await params;
  const path = assets.get(asset);
  if (!path) return new Response(null, { status: 404 });
  const bytes = await readFile(join(process.cwd(), "node_modules", path));
  const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream";
  return new Response(new Uint8Array(path.endsWith(".gz") ? gunzipSync(bytes) : bytes), {
    headers: { "Content-Type": type },
  });
}
