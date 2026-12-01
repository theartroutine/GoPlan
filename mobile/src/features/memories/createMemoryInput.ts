import { normalizeApiError } from '@/shared/api/errors';
import type { CreateMemoryInput, MemoryPhotoLimits, MemorySourceMode } from './types';

export const MEMORY_TITLE_MAX_LENGTH = 120;

export function buildMemoryInput(
  limits: MemoryPhotoLimits | null,
  title: string,
  mode: MemorySourceMode,
  selected: string[],
): CreateMemoryInput | null {
  const trimmed = title.trim();
  if (!limits || Array.from(trimmed).length > MEMORY_TITLE_MAX_LENGTH) return null;
  const photoIds = mode === 'auto' ? [] : [...new Set(selected)];
  if (mode === 'manual' && (photoIds.length < limits.min || photoIds.length > limits.max)) return null;
  return { title: trimmed, source_mode: mode, photo_ids: photoIds };
}

export function getMemoryCreationError(failure: unknown) {
  const error = normalizeApiError(failure);
  const quota = error.errorCode === 'MEMORY_RENDER_ALREADY_RUNNING'
    || error.errorCode === 'MEMORY_RENDER_TRIP_LIMIT_REACHED';
  return { ...error, quota };
}
