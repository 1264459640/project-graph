import { createStore } from "@/utils/store";
import type { Store } from "@tauri-apps/plugin-store";
import type { MergeConflict } from "./CollabProtocol";
import type { StageMapDoc } from "./stageMap";

export interface CollabCheckpoint {
  baseVersion: number;
  baseMap: StageMapDoc;
  localMap: StageMapDoc;
  conflicts: MergeConflict[];
  baseTags?: string[];
  baseReferences?: { sections: Record<string, string[]>; files: string[] };
  updatedAt: number;
}

let store: Store | null = null;

async function ensureStore(): Promise<Store> {
  if (!store) store = await createStore("collab-checkpoints.json");
  return store;
}

function checkpointKey(userId: string, serverBase: string, roomId: string): string {
  return `${userId}:${serverBase}:${roomId}`;
}

export namespace CollabCheckpointStore {
  export async function load(userId: string, serverBase: string, roomId: string): Promise<CollabCheckpoint | null> {
    const s = await ensureStore();
    const value = await s.get<CollabCheckpoint>(checkpointKey(userId, serverBase, roomId));
    if (!value || typeof value !== "object") return null;
    if (!value.baseMap || !value.localMap || typeof value.baseVersion !== "number") return null;
    return value;
  }

  export async function save(
    userId: string,
    serverBase: string,
    roomId: string,
    checkpoint: CollabCheckpoint,
  ): Promise<void> {
    if (!userId || !roomId) return;
    const s = await ensureStore();
    await s.set(checkpointKey(userId, serverBase, roomId), checkpoint);
  }

  export async function remove(userId: string, serverBase: string, roomId: string): Promise<void> {
    const s = await ensureStore();
    await s.delete(checkpointKey(userId, serverBase, roomId));
  }
}
