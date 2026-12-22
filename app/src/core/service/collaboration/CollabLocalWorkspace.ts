import type { Project } from "@/core/Project";
import { createStore } from "@/utils/store";
import { appCacheDir, appDataDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, writeFile } from "@tauri-apps/plugin-fs";
import type { Store } from "@tauri-apps/plugin-store";
import { URI } from "vscode-uri";
import type { JoinRoomResponse } from "./CollabProtocol";

let workspaceStore: Store | null = null;

async function ensureWorkspaceStore(): Promise<Store> {
  if (!workspaceStore) workspaceStore = await createStore("collab-workspaces.json");
  return workspaceStore;
}

export type LocalSaveQueueOptions = {
  save: () => Promise<void>;
  isBusy?: () => boolean;
  wait?: () => Promise<void>;
  onError?: (error: unknown) => void;
};

export class LocalSaveQueue {
  private active: Promise<boolean> | null = null;
  private rerunRequested = false;

  constructor(private readonly options: LocalSaveQueueOptions) {}

  request(): Promise<boolean> {
    if (this.active) {
      this.rerunRequested = true;
      return this.active;
    }
    const active = this.drain();
    this.active = active;
    return active;
  }

  flush(): Promise<boolean> {
    return this.request();
  }

  private async drain(): Promise<boolean> {
    let result: boolean;
    try {
      do {
        this.rerunRequested = false;
        result = await this.saveOnce();
      } while (this.rerunRequested);
      return result;
    } finally {
      this.active = null;
    }
  }

  private async saveOnce(): Promise<boolean> {
    try {
      while (this.options.isBusy?.()) {
        await (this.options.wait?.() ?? defaultWait());
      }
      await this.options.save();
      return true;
    } catch (error) {
      this.options.onError?.(error);
      return false;
    }
  }
}

function defaultWait(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

function sanitizeFileName(input: string, fallback = "协作画布"): string {
  const cleaned = input
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[.\s]+$/g, "")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function timestamp(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}_${String(now.getHours()).padStart(2, "0")}-${String(now.getMinutes()).padStart(2, "0")}-${String(now.getSeconds()).padStart(2, "0")}`;
}

function localBaseName(project: Project): string {
  if (project.uri.scheme === "file") {
    const name = project.uri.fsPath.split(/[\\/]/).pop() ?? "";
    return sanitizeFileName(name.replace(/\.prg$/i, ""), "未命名画布");
  }
  if (project.uri.scheme === "draft") return "草稿";
  return sanitizeFileName(project.title, "画布");
}

export function isSameLocalCanvas(project: Project | undefined | null, joined: JoinRoomResponse): project is Project {
  if (!project || project.uri.scheme !== "file") return false;
  const binding = project.metadata.collab;
  if (binding?.roomId === joined.roomId) return true;
  if (binding?.roomCode && joined.roomCode && binding.roomCode.toLowerCase() === joined.roomCode.toLowerCase()) {
    return true;
  }
  const fileName = (project.uri.fsPath.split(/[\\/]/).pop() ?? "").replace(/\.prg$/i, "").trim();
  const roomTitle = joined.title.trim();
  return fileName.length > 0 && roomTitle.length > 0 && fileName.toLowerCase() === roomTitle.toLowerCase();
}

export namespace CollabLocalWorkspace {
  export async function getLocalFilePath(roomId: string): Promise<string | null> {
    const store = await ensureWorkspaceStore();
    const mapping = await store.get<Record<string, string>>("files");
    const value = mapping?.[roomId];
    return typeof value === "string" && value.trim() ? value : null;
  }

  export async function setLocalFilePath(roomId: string, filePath: string): Promise<void> {
    const store = await ensureWorkspaceStore();
    const mapping = (await store.get<Record<string, string>>("files")) ?? {};
    mapping[roomId] = filePath;
    await store.set("files", mapping);
    await store.save();
  }

  export async function buildLocalFileUri(joined: JoinRoomResponse): Promise<URI> {
    const roomKey = sanitizeFileName(joined.roomCode || joined.roomId, joined.roomId.slice(0, 8));
    const title = sanitizeFileName(joined.title || joined.roomCode || "协作画布");
    const dir = await join(await appDataDir(), "collaboration", roomKey);
    if (!(await exists(dir))) await mkdir(dir, { recursive: true });
    const filePath = await join(dir, `${title}.prg`);
    return URI.file(filePath);
  }

  export async function backupProjectToLocal(project: Project, reason: string): Promise<string> {
    const backupDir = await join(await appCacheDir(), "manual-backup-v2");
    if (!(await exists(backupDir))) await mkdir(backupDir, { recursive: true });
    const filePath = await join(
      backupDir,
      `${localBaseName(project)}-${timestamp()}-${sanitizeFileName(reason, "backup")}.prg`,
    );
    const content = await project.getFileContent({ includeThumbnail: false });
    await writeFile(filePath, content);
    return filePath;
  }
}
