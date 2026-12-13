import { readReceipt } from "@/features/trips/domain/receipt";
import { bff } from "@/shared/http/bff-client";

// Check encoded dimensions before asking the browser to decode a camera image.
export function checkReceiptHeader(view: DataView, type: string) {
  function valid(width: number, height: number) {
    return width > 0 && height > 0 && Math.max(width, height) <= 8192 && width * height <= 20000000;
  }
  if (view.byteLength < 24) return false;
  if (type === "image/png") {
    return view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(12) === 0x49484452 && valid(view.getUint32(16), view.getUint32(20));
  }
  if (type !== "image/jpeg" || view.getUint16(0) !== 0xffd8) return false;
  let i = 2;
  while (i + 9 <= view.byteLength && view.getUint8(i) === 0xff) {
    const marker = view.getUint8(i + 1);
    if (marker === 0xff) { i++; continue; }
    if (marker >= 0xc0 && marker <= 0xc2) return valid(view.getUint16(i + 7), view.getUint16(i + 5));
    const size = view.getUint16(i + 2);
    if (size < 2 || marker === 0xda) break;
    i += size + 2;
  }
  return false;
}

export async function drawReceipt(file: File, canvas: HTMLCanvasElement, signal: AbortSignal) {
  if (file.size > 10 * 1024 * 1024 ||
    !checkReceiptHeader(new DataView(await file.slice(0, 512 * 1024).arrayBuffer()), file.type)) {
    throw new Error("Invalid receipt");
  }
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
}

function recognize(canvas: HTMLCanvasElement, vietnamese: boolean, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    signal.throwIfAborted();
    const image = canvas.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height);
    if (!image) throw new Error("No pixels");
    const worker = new Worker("/receipt-worker.js", { type: "module" });
    const stop = () => {
      worker.terminate();
      signal.removeEventListener("abort", cancel);
    };
    const cancel = () => { stop(); reject(new Error("Scan stopped")); };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = cancel;
    worker.onmessage = ({ data }) => {
      stop();
      if (typeof data === "string" && data.trim()) resolve(data);
      else reject(new Error("Unreadable receipt"));
    };
    worker.postMessage({ image, vietnamese }, [image.data.buffer]);
  });
}

export async function scanReceipt(
  tripId: string, canvas: HTMLCanvasElement, currency: string, vietnamese: boolean, retry: boolean, signal: AbortSignal,
) {
  const start = performance.now();
  const deadline = AbortSignal.timeout(30000);
  let outcome = "failed";
  try {
    const text = await recognize(canvas, vietnamese, AbortSignal.any([signal, deadline]));
    const result = readReceipt(text, currency);
    outcome = result.title && result.amount ? "read" : "uncertain";
    return result;
  } finally {
    if (signal.aborted) outcome = "cancelled";
    else if (deadline.aborted) outcome = "timeout";
    // A missing metric must not interrupt review or trigger another scan.
    void bff.post(`/api/trips/${tripId}/receipt-scans`, {
      outcome, retry, latency_ms: Math.min(60000, Math.round(performance.now() - start)),
    }, { suppressThrottleToast: true }).catch(() => {});
  }
}
