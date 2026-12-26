import {
  preprocessImageFile,
  type PreprocessResult,
  type PreprocessTarget,
} from "@/shared/lib/image-preprocess";

import {
  TRIP_PHOTO_MAX_FILE_BYTES,
  TRIP_PHOTO_MAX_FILES,
  TRIP_PHOTO_MAX_TOTAL_UPLOAD_BYTES,
  totalTripPhotoFileBytes,
} from "@/features/trips/domain/photo-constraints";
import { validateTripPhotoFiles } from "@/features/trips/domain/photo-errors";

/** Mirrors backend TRIP_PHOTO_MEDIUM_MAX_EDGE — the largest variant the server keeps. */
export const TRIP_PHOTO_PREPROCESS_TARGET: PreprocessTarget = {
  maxEdgePx: 2560,
  maxBytes: TRIP_PHOTO_MAX_FILE_BYTES,
};

export const PHOTO_UNREADABLE_MESSAGE =
  "Could not read this photo. Convert it to JPEG and try again.";
const PHOTO_UNSUPPORTED_MESSAGE =
  "Use JPEG, PNG, WebP, or HEIC photos. SVG and other formats are not supported.";

export type PrepareTripPhotosResult =
  | { ok: true; files: File[] }
  | { ok: false; message: string };

type PreprocessFn = (file: File, target: PreprocessTarget) => Promise<PreprocessResult>;

/**
 * Normalize selected files (HEIC decode, downscale, WebP re-encode) one at a
 * time to bound memory, then run the existing count/total-size validation on
 * the processed output.
 */
export async function prepareTripPhotoFiles(
  files: File[],
  preprocess: PreprocessFn = preprocessImageFile,
  signal?: AbortSignal,
): Promise<PrepareTripPhotosResult> {
  if (files.length > TRIP_PHOTO_MAX_FILES) {
    return { ok: false, message: "Upload up to 20 photos at a time." };
  }
  const processed: File[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const result = await preprocess(file, TRIP_PHOTO_PREPROCESS_TARGET);
    if (!result.ok) {
      return {
        ok: false,
        message:
          result.code === "UNSUPPORTED" ? PHOTO_UNSUPPORTED_MESSAGE : PHOTO_UNREADABLE_MESSAGE,
      };
    }
    processed.push(result.file);
    if (totalTripPhotoFileBytes(processed) > TRIP_PHOTO_MAX_TOTAL_UPLOAD_BYTES) break;
  }

  const validation = validateTripPhotoFiles(processed);
  if (!validation.ok) return validation;
  return { ok: true, files: processed };
}

function samePhotoBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  // Compare four bytes at a time without copying either buffer, then check the trailing bytes.
  const wordCount = Math.floor(a.byteLength / Uint32Array.BYTES_PER_ELEMENT);
  const wordsA = new Uint32Array(a, 0, wordCount);
  const wordsB = new Uint32Array(b, 0, wordCount);
  for (let i = 0; i < wordCount; i++) {
    if (wordsA[i] !== wordsB[i]) return false;
  }

  const bytesA = new Uint8Array(a);
  const bytesB = new Uint8Array(b);
  for (let i = wordsA.byteLength; i < bytesA.length; i++) {
    if (bytesA[i] !== bytesB[i]) return false;
  }
  return true;
}

// Compare only same-size prepared files. Camera filenames and timestamps can repeat,
// while re-encoding the same selection can change its name and lastModified.
async function alreadyStaged(files: File[], candidate: File, signal: AbortSignal) {
  let bytes: ArrayBuffer | undefined;
  for (const file of files) {
    if (file.size !== candidate.size) continue;
    signal.throwIfAborted();
    bytes ??= await candidate.arrayBuffer();
    if (samePhotoBytes(bytes, await file.arrayBuffer())) return true;
  }
  return false;
}

export async function mergeTripPhotoFiles(
  current: File[],
  prepared: File[],
  replaceIndex: number | undefined,
  signal: AbortSignal,
): Promise<PrepareTripPhotosResult> {
  const next = current.filter((_, index) => index !== replaceIndex);
  const retained = next.length;
  for (const file of prepared) {
    if (await alreadyStaged(next, file, signal)) continue;
    if (replaceIndex === undefined) next.push(file);
    else next.splice(replaceIndex, 0, file);
  }
  if (next.length === retained) {
    return { ok: false, message: "This photo is already in your selection." };
  }
  const validation = validateTripPhotoFiles(next);
  return validation.ok ? { ok: true, files: next } : validation;
}
