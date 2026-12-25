import { afterEach, describe, expect, it, vi } from "vitest";
import { LatestThrottle, MAX_MOVE_PREVIEW_ITEMS, normalizeMovePreviewItems } from "./CollabRealtime";

afterEach(() => {
  vi.useRealTimers();
});

describe("LatestThrottle", () => {
  it("sends the first value immediately and coalesces trailing values", () => {
    vi.useFakeTimers();
    let now = 0;
    const sent: number[] = [];
    const throttle = new LatestThrottle<number>(
      33,
      (value) => sent.push(value),
      () => now,
    );

    throttle.push(1);
    expect(sent).toEqual([1]);

    now = 10;
    throttle.push(2);
    now = 20;
    throttle.push(3);
    throttle.push(4);
    expect(sent).toEqual([1]);

    now = 43;
    vi.advanceTimersByTime(23);
    expect(sent).toEqual([1, 4]);

    now = 50;
    throttle.push(5);
    expect(sent).toEqual([1, 4]);
    now = 76;
    vi.advanceTimersByTime(26);
    expect(sent).toEqual([1, 4, 5]);
  });

  it("flushes the latest pending value and cancel drops it", () => {
    vi.useFakeTimers();
    let now = 100;
    const sent: string[] = [];
    const throttle = new LatestThrottle<string>(
      33,
      (value) => sent.push(value),
      () => now,
    );

    throttle.push("a");
    expect(sent).toEqual(["a"]);
    now = 120;
    throttle.push("b");
    throttle.flush();
    expect(sent).toEqual(["a", "b"]);

    now = 130;
    throttle.push("c");
    throttle.cancel();
    now = 200;
    vi.advanceTimersByTime(100);
    expect(sent).toEqual(["a", "b"]);
  });
});

describe("normalizeMovePreviewItems", () => {
  it("drops invalid and duplicate items and rounds coordinates", () => {
    const result = normalizeMovePreviewItems([
      { uuid: "a", x: 1.234, y: -2.345, width: 10.555, height: 20.001 },
      { uuid: "a", x: 99, y: 99, width: 1, height: 1 },
      { uuid: "b", x: Number.NaN, y: 0, width: 1, height: 1 },
      { uuid: "c", x: 0, y: 0, width: 0, height: 10 },
      { uuid: "d", x: 0, y: 0, width: 10, height: -1 },
      { uuid: " e ", x: 0, y: 0, width: 5, height: 6 },
    ]);
    expect(result).toEqual([
      { uuid: "a", x: 1.23, y: -2.35, width: 10.56, height: 20 },
      { uuid: "e", x: 0, y: 0, width: 5, height: 6 },
    ]);
  });

  it("caps the number of preview items", () => {
    const items = Array.from({ length: MAX_MOVE_PREVIEW_ITEMS + 5 }, (_, index) => ({
      uuid: `node-${index}`,
      x: index,
      y: index,
      width: 10,
      height: 10,
    }));
    const result = normalizeMovePreviewItems(items);
    expect(result).toHaveLength(MAX_MOVE_PREVIEW_ITEMS);
    expect(result.at(-1)?.uuid).toBe(`node-${MAX_MOVE_PREVIEW_ITEMS - 1}`);
  });
});
