import { describe, expect, it } from "vitest";
import { chunkCollabObjectIds, COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE } from "./CollabLimits";

describe("collaboration lock batching", () => {
  it("keeps every lock message at or below the server limit", () => {
    for (const count of [0, 1, 500, 501, 756, 1200]) {
      const ids = Array.from({ length: count }, (_, index) => `node-${index}`);
      const chunks = chunkCollabObjectIds(ids);
      expect(chunks.flat()).toEqual(ids);
      for (const chunk of chunks) {
        expect(chunk.length).toBeGreaterThan(0);
        expect(chunk.length).toBeLessThanOrEqual(COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE);
      }
      if (count === 0) expect(chunks).toEqual([]);
      if (count > 0) expect(chunks).toHaveLength(Math.ceil(count / COLLAB_MAX_LOCK_OBJECTS_PER_MESSAGE));
    }
  });
});
