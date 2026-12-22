// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { URI } from "vscode-uri";
import { isSameLocalCanvas } from "./CollabLocalWorkspace";
import type { JoinRoomResponse } from "./CollabProtocol";

function fakeProject(scheme: "file" | "draft", pathValue: string, binding?: { roomId: string; roomCode?: string }) {
  return {
    uri: scheme === "file" ? URI.file(pathValue) : URI.parse(`draft:${pathValue}`),
    metadata: { version: "2.7.0", ...(binding ? { collab: { ...binding, boundAt: 1 } } : {}) },
    title: pathValue,
  } as never;
}

const joined = {
  roomId: "0976888d-f481-4b0c-84ee-461fc661f547",
  roomCode: "r-gzxph3",
  title: "介绍",
  stage: { objects: {}, order: [] },
} as unknown as JoinRoomResponse;

describe("collaboration local workspace matching", () => {
  it("recognizes the same local canvas by room binding or filename", () => {
    expect(isSameLocalCanvas(fakeProject("file", "/tmp/介绍.prg"), joined)).toBe(true);
    expect(isSameLocalCanvas(fakeProject("file", "/tmp/other.prg", { roomId: joined.roomId }), joined)).toBe(true);
    expect(
      isSameLocalCanvas(fakeProject("file", "/tmp/other.prg", { roomId: "other", roomCode: "R-GZXPH3" }), joined),
    ).toBe(true);
    expect(isSameLocalCanvas(fakeProject("file", "/tmp/other.prg"), joined)).toBe(false);
    expect(isSameLocalCanvas(fakeProject("draft", "1"), joined)).toBe(false);
    expect(isSameLocalCanvas(undefined, joined)).toBe(false);
  });
});
