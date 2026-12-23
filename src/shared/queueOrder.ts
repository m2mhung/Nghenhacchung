/** Moves one queued track to a new place; false when it is not queued or the place is not a number. */
export function moveQueuedTrack(queue: Array<{ id: string }>, trackId: unknown, toIndex: unknown): boolean {
  const from = queue.findIndex((track) => track.id === trackId);
  if (from === -1 || typeof toIndex !== 'number' || !Number.isFinite(toIndex)) return false;
  const [track] = queue.splice(from, 1);
  queue.splice(Math.max(0, Math.min(queue.length, Math.round(toIndex))), 0, track);
  return true;
}
