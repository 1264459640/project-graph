import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendPenStrokes,
  buildEmojiStrokes,
  buildMindMap,
  computeCornerAnchor,
  computeStageBounds,
  type AssistantStrokeInput,
  type EmojiPreset,
  type MindMapSpec,
  type RGBAColor,
} from "@/core/service/canvasAssistant/assistantBuilders";
import type { StageMapDoc } from "@/core/service/collaboration/stageMap";
import {
  CanvasAssistantSession,
  deriveCollabBaseUrl,
  joinRoomHttp,
  normalizeBaseUrl,
  registerAssistantAccount,
  resolveRoomLookup,
  signInAssistantAccount,
  type AssistantSessionConfig,
  type RoomJoinResponse,
} from "./CanvasAssistantSession";

interface StoredSession {
  apiBaseUrl: string;
  collabBaseUrl: string;
  token: string;
  email?: string;
  userId?: string;
  name?: string;
}

interface ParsedArgs {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eqIndex = arg.indexOf("=");
    if (eqIndex >= 0) {
      flags[arg.slice(2, eqIndex)] = arg.slice(eqIndex + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return { positional, flags };
}

function flagString(flags: ParsedArgs["flags"], key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

function flagNumber(flags: ParsedArgs["flags"], key: string, fallback?: number): number | undefined {
  const raw = flagString(flags, key);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function flagBool(flags: ParsedArgs["flags"], key: string): boolean {
  return flags[key] === true || flags[key] === "true" || flags[key] === "1";
}

function sessionFilePath(): string {
  if (process.env.PG_ASSISTANT_SESSION_FILE) return process.env.PG_ASSISTANT_SESSION_FILE;
  return path.join(os.homedir(), ".project-graph-assistant", "session.json");
}

function loadSession(): StoredSession | null {
  try {
    const file = sessionFilePath();
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8")) as StoredSession;
  } catch {
    return null;
  }
}

function saveSession(session: StoredSession): void {
  const file = sessionFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(session, null, 2), { encoding: "utf8", mode: 0o600 });
}

function readJsonFile(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function resolveConfig(
  flags: ParsedArgs["flags"],
  requireRoom = true,
): AssistantSessionConfig & { lookup?: ReturnType<typeof resolveRoomLookup> } {
  const stored = loadSession();
  const apiBaseUrl = normalizeBaseUrl(flagString(flags, "api") ?? stored?.apiBaseUrl ?? "");
  const token = flagString(flags, "token") ?? stored?.token ?? process.env.PG_ASSISTANT_TOKEN ?? "";
  if (!apiBaseUrl) throw new Error("缺少服务器 API 地址，请传入 --api 或先执行 auth login/register");
  const collabBaseUrl = deriveCollabBaseUrl(apiBaseUrl, flagString(flags, "collab") ?? stored?.collabBaseUrl);
  if (!token) throw new Error("缺少助手登录 token，请先执行 auth login/register");
  const roomInput = flagString(flags, "room");
  if (requireRoom && !roomInput) throw new Error("缺少 --room <房间号|邀请码|roomId>");
  return {
    apiBaseUrl,
    collabBaseUrl,
    token,
    email: stored?.email,
    name: stored?.name,
    userId: stored?.userId,
    lookup: roomInput ? resolveRoomLookup(roomInput) : undefined,
  };
}

async function connectRoom(
  config: AssistantSessionConfig,
  flags: ParsedArgs["flags"],
): Promise<{ joined: RoomJoinResponse; session: CanvasAssistantSession }> {
  const lookup = resolveRoomLookup(flagString(flags, "room") ?? "");
  const joined = await joinRoomHttp(config, {
    ...lookup,
    inviteCode: flagString(flags, "invite-code") ?? lookup.inviteCode,
    password: flagString(flags, "password"),
  });
  const session = new CanvasAssistantSession(config);
  await session.connectAndJoin(joined);
  return { joined, session };
}

async function requestEditIfNeeded(
  session: CanvasAssistantSession,
  flags: ParsedArgs["flags"],
  always = false,
): Promise<{ requested: boolean; request?: unknown }> {
  if (session.isEditor) return { requested: false };
  if (!always && flagBool(flags, "no-request-edit")) return { requested: false };
  if (!always && !flagBool(flags, "request-edit")) return { requested: false };
  try {
    const result = await session.requestEditPermission(flagString(flags, "message") ?? "画布助手申请编辑权限");
    return { requested: true, request: result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("已提交申请") || message.includes("等待房主处理")) {
      return { requested: false, pending: true, request: { status: "pending", message } } as {
        requested: boolean;
        pending?: boolean;
        request?: unknown;
      };
    }
    throw error;
  }
}

function summarizeSession(session: CanvasAssistantSession) {
  const bounds = computeStageBounds(session.doc);
  return {
    roomId: session.roomId,
    roomCode: session.roomCode,
    title: session.title,
    version: session.version,
    role: session.you.role,
    sessionId: session.you.sessionId,
    userId: session.you.userId,
    objectCount: Object.keys(session.doc.objects).length,
    bounds,
    presences: session.presences.map((presence) => ({
      sessionId: presence.sessionId,
      userId: presence.userId,
      name: presence.name,
      role: presence.role,
    })),
    locks: session.locks.map((lock) => ({
      objectId: lock.objectId,
      userId: lock.userId,
      name: lock.name,
      expiresAt: lock.expiresAt,
    })),
  };
}

function normalizeStrokeInputs(raw: unknown): AssistantStrokeInput[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).strokes)
      ? ((raw as Record<string, unknown>).strokes as unknown[])
      : [];
  if (list.length === 0) throw new Error("没有可绘制的笔迹数据");
  return list.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`第 ${index + 1} 条笔迹格式错误`);
    const record = item as Record<string, unknown>;
    const points = record.points;
    if (!Array.isArray(points) || points.length < 2) throw new Error(`第 ${index + 1} 条笔迹至少需要两个点`);
    return {
      points: points as AssistantStrokeInput["points"],
      width: typeof record.width === "number" ? record.width : undefined,
      color: Array.isArray(record.color) ? (record.color as RGBAColor) : undefined,
    };
  });
}

function parseColorFlag(value: string | undefined): RGBAColor | undefined {
  if (!value) return undefined;
  const parts = value.split(",").map((item) => Number(item.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((item) => !Number.isFinite(item))) {
    throw new Error("颜色格式应为 r,g,b 或 r,g,b,a");
  }
  return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
}

function parseCenterFlag(value: string | undefined): [number, number] | undefined {
  if (!value) return undefined;
  const parts = value.split(",").map((item) => Number(item.trim()));
  if (parts.length !== 2 || parts.some((item) => !Number.isFinite(item))) {
    throw new Error("中心点格式应为 x,y");
  }
  return [parts[0], parts[1]];
}

function computeMindmapAnchor(doc: StageMapDoc, spec: MindMapSpec): [number, number] {
  if (spec.anchor) return spec.anchor;
  const bounds = computeStageBounds(doc);
  if (!bounds) return [0, 0];
  return [Math.round(bounds.maxX + 320), Math.round(bounds.minY)];
}

async function executeEmojiStep(
  session: CanvasAssistantSession,
  step: {
    preset?: EmojiPreset;
    center?: [number, number];
    corner?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
    size?: number;
    color?: RGBAColor;
    accentColor?: RGBAColor;
  },
) {
  const size = step.size ?? 180;
  let created: Array<{ uuid: string; pointCount: number }> = [];
  const result = await session.applyDocChange((doc) => {
    const cornerAnchor = computeCornerAnchor(doc, size, size, step.corner ?? "top-left");
    const center: [number, number] = step.center ?? [cornerAnchor[0] + size / 2, cornerAnchor[1] + size / 2];
    const strokes = buildEmojiStrokes({
      preset: step.preset ?? "smiley",
      center,
      size,
      color: step.color,
      accentColor: step.accentColor,
    });
    const appended = appendPenStrokes(doc, strokes);
    created = appended.strokes;
    return appended.nextDoc;
  });
  return { ...result, strokes: created };
}

async function executeMindmapStep(session: CanvasAssistantSession, spec: MindMapSpec) {
  let summary: ReturnType<typeof buildMindMap> | null = null;
  const result = await session.applyDocChange((doc) => {
    const anchored: MindMapSpec = { ...spec, anchor: computeMindmapAnchor(doc, spec) };
    const built = buildMindMap(doc, anchored);
    summary = built;
    return built.nextDoc;
  });
  const built = summary as ReturnType<typeof buildMindMap> | null;
  return {
    ...result,
    nodes: built?.nodes ?? [],
    edges: built?.edges ?? [],
    bounds: built?.bounds,
  };
}

async function runInteractiveCommands() {
  const rawArgv = process.argv.slice(2);
  const argv = rawArgv[0] === "--" ? rawArgv.slice(1) : rawArgv;
  const command = argv[0];
  const { flags } = parseArgs(argv.slice(1));

  if (!command || command === "help" || flagBool(flags, "help")) {
    console.log(
      [
        "Canvas Assistant CLI",
        "  auth register --api <url> --email <email> --password <password> --name <name> [--collab <url>]",
        "  auth login    --api <url> --email <email> --password <password> [--collab <url>]",
        "  join          --room <code|invite|id> [--request-edit] [--invite-code <code>] [--password <pwd>]",
        "  state         --room <code|invite|id>",
        "  wait          --room <...> [--other-online] [--require-editor] [--timeout <ms>]",
        "  draw          --room <...> (--file <json> | --preset smiley|tongue|smile [--corner top-left] [--center x,y]) [--size 180]",
        "  delete        --room <...> --ids <uuid,uuid,...>",
        "  mindmap       --room <...> --file <mindmap.json>",
        "  run           --room <...> --file <script.json> [--wait-other] [--require-editor] [--timeout <ms>]",
      ].join("\n"),
    );
    return;
  }

  if (command === "auth") {
    const action = argv[1];
    const apiBaseUrl = normalizeBaseUrl(flagString(flags, "api") ?? "");
    const email = flagString(flags, "email");
    const password = flagString(flags, "password");
    const name = flagString(flags, "name") ?? "画布助手";
    if (!apiBaseUrl || !email || !password) throw new Error("需要 --api --email --password");
    const auth =
      action === "register"
        ? await registerAssistantAccount(apiBaseUrl, email, password, name)
        : await signInAssistantAccount(apiBaseUrl, email, password);
    const collabBaseUrl = deriveCollabBaseUrl(apiBaseUrl, flagString(flags, "collab"));
    const stored: StoredSession = {
      apiBaseUrl,
      collabBaseUrl,
      token: auth.token,
      email,
      userId: auth.user?.id,
      name: auth.user?.name ?? name,
    };
    saveSession(stored);
    console.log(
      JSON.stringify({ ok: true, apiBaseUrl, collabBaseUrl, email, userId: stored.userId, name: stored.name }, null, 2),
    );
    return;
  }

  if (command === "join") {
    const config = resolveConfig(flags);
    const { session } = await connectRoom(config, flags);
    const edit = await requestEditIfNeeded(session, flags, true);
    console.log(JSON.stringify({ ...summarizeSession(session), editRequest: edit }, null, 2));
    await session.close();
    return;
  }

  if (command === "state") {
    const config = resolveConfig(flags);
    const { session } = await connectRoom(config, flags);
    console.log(JSON.stringify(summarizeSession(session), null, 2));
    await session.close();
    return;
  }

  if (command === "wait") {
    const config = resolveConfig(flags);
    const timeoutMs = flagNumber(flags, "timeout", 600_000) ?? 600_000;
    const { session } = await connectRoom(config, flags);
    if (flagBool(flags, "request-edit") && !session.isEditor) {
      await requestEditIfNeeded(session, flags, true);
    }
    if (flagBool(flags, "other-online")) await session.waitForOtherPresence(timeoutMs);
    if (flagBool(flags, "require-editor")) await session.waitForEditor(timeoutMs);
    console.log(JSON.stringify({ ...summarizeSession(session), waited: true }, null, 2));
    await session.close();
    return;
  }

  if (command === "draw") {
    const config = resolveConfig(flags);
    const { session } = await connectRoom(config, flags);
    try {
      if (!session.isEditor) throw new Error("当前助手权限为只读，需要房主先批准编辑权限");
      const file = flagString(flags, "file");
      if (file) {
        const strokes = normalizeStrokeInputs(readJsonFile(file));
        let created: Array<{ uuid: string; pointCount: number }> = [];
        const result = await session.applyDocChange((doc) => {
          const appended = appendPenStrokes(doc, strokes);
          created = appended.strokes;
          return appended.nextDoc;
        });
        console.log(JSON.stringify({ ...summarizeSession(session), result: { ...result, strokes: created } }, null, 2));
      } else {
        const result = await executeEmojiStep(session, {
          preset: (flagString(flags, "preset") as EmojiPreset | undefined) ?? "smiley",
          center: parseCenterFlag(flagString(flags, "center")),
          corner: (flagString(flags, "corner") as any) ?? "top-left",
          size: flagNumber(flags, "size", 180),
          color: parseColorFlag(flagString(flags, "color")),
          accentColor: parseColorFlag(flagString(flags, "accent-color")),
        });
        console.log(JSON.stringify({ ...summarizeSession(session), result }, null, 2));
      }
    } finally {
      await session.close();
    }
    return;
  }

  if (command === "delete") {
    const config = resolveConfig(flags);
    const ids = (flagString(flags, "ids") ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (ids.length === 0) throw new Error("delete 需要 --ids <uuid,uuid,...>");
    const { session } = await connectRoom(config, flags);
    try {
      if (!session.isEditor) throw new Error("当前助手权限为只读，需要房主先批准编辑权限");
      let deleted: string[] = [];
      const result = await session.applyDocChange((doc) => {
        const nextDoc = { objects: { ...doc.objects }, order: [...doc.order] };
        deleted = ids.filter((id) => id in nextDoc.objects);
        for (const id of deleted) delete nextDoc.objects[id];
        const removed = new Set(deleted);
        nextDoc.order = nextDoc.order.filter((id) => !removed.has(id));
        return nextDoc;
      });
      console.log(JSON.stringify({ ...summarizeSession(session), result: { ...result, deleted } }, null, 2));
    } finally {
      await session.close();
    }
    return;
  }

  if (command === "mindmap") {
    const config = resolveConfig(flags);
    const file = flagString(flags, "file");
    if (!file) throw new Error("mindmap 需要 --file <mindmap.json>");
    const raw = readJsonFile(file) as Record<string, unknown>;
    const spec: MindMapSpec =
      raw && typeof raw === "object" && "root" in raw ? (raw as unknown as MindMapSpec) : { root: raw as any };
    const { session } = await connectRoom(config, flags);
    try {
      if (!session.isEditor) throw new Error("当前助手权限为只读，需要房主先批准编辑权限");
      const result = await executeMindmapStep(session, spec);
      console.log(JSON.stringify({ ...summarizeSession(session), result }, null, 2));
    } finally {
      await session.close();
    }
    return;
  }

  if (command === "run") {
    const config = resolveConfig(flags);
    const file = flagString(flags, "file");
    if (!file) throw new Error("run 需要 --file <script.json>");
    const script = readJsonFile(file) as {
      waitForOthers?: boolean;
      requireEditor?: boolean;
      timeoutMs?: number;
      holdMs?: number;
      steps?: Array<Record<string, any>>;
    };
    const timeoutMs = flagNumber(flags, "timeout", script.timeoutMs ?? 600_000) ?? 600_000;
    const { session } = await connectRoom(config, flags);
    const outputs: unknown[] = [];
    try {
      const shouldWaitOthers = flagBool(flags, "wait-other") || script.waitForOthers === true;
      const shouldWaitEditor = flagBool(flags, "require-editor") || script.requireEditor === true;
      if (!session.isEditor) await requestEditIfNeeded(session, flags, true);
      if (shouldWaitOthers) {
        await session.waitForOtherPresence(timeoutMs);
        outputs.push({ step: "waitForOthers", presences: session.otherPresences.length });
      }
      if (shouldWaitEditor) {
        await session.waitForEditor(timeoutMs);
        outputs.push({ step: "waitForEditor", role: session.you.role });
      }
      if (!session.isEditor) throw new Error("助手当前为只读权限，无法编辑");
      for (const step of script.steps ?? []) {
        const type = String(step.type ?? "");
        if (type === "drawEmoji" || type === "draw") {
          const result = await executeEmojiStep(session, {
            preset: step.preset,
            center: step.center,
            corner: step.corner,
            size: step.size,
            color: step.color,
            accentColor: step.accentColor,
          });
          outputs.push({ step: type, ...result });
        } else if (type === "drawFile") {
          const raw = readJsonFile(String(step.file));
          const strokes = normalizeStrokeInputs(raw);
          let created: Array<{ uuid: string; pointCount: number }> = [];
          const result = await session.applyDocChange((doc) => {
            const appended = appendPenStrokes(doc, strokes);
            created = appended.strokes;
            return appended.nextDoc;
          });
          outputs.push({ step: type, ...result, strokes: created });
        } else if (type === "mindmap") {
          const spec: MindMapSpec =
            step.root !== undefined
              ? (step as MindMapSpec)
              : step.file
                ? ({
                    root: (readJsonFile(String(step.file)) as Record<string, unknown>).root,
                    anchor: (readJsonFile(String(step.file)) as Record<string, unknown>).anchor,
                  } as MindMapSpec)
                : (step.spec as MindMapSpec);
          if (!spec?.root) throw new Error("mindmap 步骤缺少 root/spec");
          const result = await executeMindmapStep(session, spec);
          outputs.push({ step: type, ...result });
        } else if (type === "chat") {
          await session.sendChat(String(step.text ?? ""));
          outputs.push({ step: type, text: step.text });
        } else if (type === "sleep") {
          await new Promise((resolve) => setTimeout(resolve, Number(step.ms ?? 1000)));
          outputs.push({ step: type, ms: Number(step.ms ?? 1000) });
        } else if (type === "leave") {
          outputs.push({ step: type });
          break;
        } else {
          throw new Error(`未知的脚本步骤类型：${type}`);
        }
      }
      const holdMs = flagNumber(flags, "hold", script.holdMs ?? 0) ?? 0;
      if (holdMs > 0) await new Promise((resolve) => setTimeout(resolve, holdMs));
      console.log(
        JSON.stringify(
          {
            ok: true,
            summary: summarizeSession(session),
            outputs,
          },
          null,
          2,
        ),
      );
    } finally {
      await session.close();
    }
    return;
  }

  throw new Error(`未知命令：${command}`);
}

runInteractiveCommands().catch((error) => {
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
