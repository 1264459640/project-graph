export const COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE = 500;

export function chunkCollabObjectIds(objectIds: string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < objectIds.length; i += COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE) {
    const chunk = objectIds.slice(i, i + COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE);
    if (chunk.length > 0) chunks.push(chunk);
  }
  return chunks;
}
