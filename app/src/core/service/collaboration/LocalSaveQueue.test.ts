// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { LocalSaveQueue } from "./CollabLocalWorkspace";

describe("LocalSaveQueue", () => {
  it("coalesces requests during a save into one trailing save with the latest state", async () => {
    let state = "initial";
    const savedStates: string[] = [];
    let releaseFirst!: () => void;
    const queue = new LocalSaveQueue({
      save: async () => {
        savedStates.push(state);
        if (savedStates.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
    });

    state = "first";
    const first = queue.request();
    state = "second";
    const second = queue.request();
    state = "third";
    const third = queue.request();
    expect(savedStates).toEqual(["first"]);

    releaseFirst();
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true]);
    expect(savedStates).toEqual(["first", "third"]);
  });

  it("waits for an ongoing save on flush and writes the latest state afterwards", async () => {
    let state = "initial";
    const savedStates: string[] = [];
    let releaseFirst!: () => void;
    const queue = new LocalSaveQueue({
      save: async () => {
        savedStates.push(state);
        if (savedStates.length === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
    });

    state = "first";
    const first = queue.request();
    state = "latest";
    const flushed = queue.flush();
    releaseFirst();
    await expect(first).resolves.toBe(true);
    await expect(flushed).resolves.toBe(true);
    expect(savedStates).toEqual(["first", "latest"]);
  });

  it("waits while an external save is busy instead of skipping", async () => {
    let busy = true;
    let waits = 0;
    const save = vi.fn(async () => {
      busy = false;
    });
    const queue = new LocalSaveQueue({
      save,
      isBusy: () => busy,
      wait: async () => {
        waits += 1;
        if (waits === 2) busy = false;
      },
    });

    await expect(queue.request()).resolves.toBe(true);
    expect(waits).toBe(2);
    expect(save).toHaveBeenCalledOnce();
  });

  it("reports failures and allows a retry", async () => {
    const errors: unknown[] = [];
    let shouldFail = true;
    const save = vi.fn(async () => {
      if (shouldFail) throw new Error("disk full");
    });
    const queue = new LocalSaveQueue({
      save,
      onError: (error) => errors.push(error),
    });

    await expect(queue.request()).resolves.toBe(false);
    expect(errors).toHaveLength(1);
    shouldFail = false;
    await expect(queue.request()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
