import { afterEach, describe, expect, it, vi } from "vitest";
import { LatestThrottle } from "./CollabRealtime";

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
