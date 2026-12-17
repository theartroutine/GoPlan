// Mirrors Django `TripMemoryVideoUpdateSerializer.title` (CharField, max_length=120).
// Django counts code points, so emoji and accented text count as one character each.
export const MEMORY_TITLE_MAX_LENGTH = 120;

export function memoryTitleLength(title: string): number {
  return Array.from(title.trim()).length;
}

export function getMemoryTitleError(title: string): string | null {
  const length = memoryTitleLength(title);
  if (length === 0) return "Enter a title.";
  if (length > MEMORY_TITLE_MAX_LENGTH) {
    return `Use ${MEMORY_TITLE_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}
