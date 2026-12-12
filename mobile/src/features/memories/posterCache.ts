export function memoryPosterGroup(tripId: string): string {
  return `trip-memory:${tripId}:`;
}

export function memoryPosterKey(tripId: string, memoryId: string): string {
  return `${memoryPosterGroup(tripId)}${memoryId}:poster`;
}
