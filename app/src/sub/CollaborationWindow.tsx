import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Project } from "@/core/Project";
import { listCollabRooms } from "@/core/service/collaboration/CollabApi";
import {
  prepareCollabServerBase,
  type CollaborationStatus,
  type CollabStateSnapshot,
  type CreateRoomProgress,
} from "@/core/service/collaboration/CollaborationService";
import type {
  ChatMessage,
  CollabPresence,
  CollabRole,
  EditPolicy,
  JoinRole,
  RoomSummary,
} from "@/core/service/collaboration/CollabProtocol";
import { joinCollaborationWithLocalWorkspace, onLeaveCollaboration } from "@/core/service/GlobalMenu";
import { UserState } from "@/core/service/UserState";
import { CollabConflictPanel } from "@/sub/CollabConflictPanel";
import { createSubWindow } from "@/core/subWindowOpen";
import { ComponentTab } from "@/core/Tab";
import { TabWorkspace } from "@/core/TabWorkspace";
import { activeResourceTabAtom, store, tabsAtom } from "@/state";
import { cn } from "@/utils/cn";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { useAtomValue } from "jotai";
import { Copy, DoorOpen, Eye, LogIn, Plus, RefreshCcw, Send, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

const COLLAB_WINDOW_TITLE = "协作";

function statusLabel(status: CollaborationStatus): string {
  switch (status) {
    case "idle":
      return "未加入房间";
    case "connecting":
      return "连接中";
    case "synced":
      return "已连接";
    case "disconnected":
      return "已断开";
    case "error":
      return "错误";
  }
}

function statusVariant(status: CollaborationStatus): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "synced":
      return "default";
    case "connecting":
      return "secondary";
    case "disconnected":
    case "error":
      return "destructive";
    default:
      return "outline";
  }
}

function roleLabel(role: CollabRole | null): string {
  switch (role) {
    case "owner":
      return "房主";
    case "editor":
      return "编辑";
    case "viewer":
      return "只读";
    default:
      return "—";
  }
}

function editPolicyLabel(policy: EditPolicy): string {
  switch (policy) {
    case "open":
      return "所有人可编辑";
    case "request":
      return "申请后编辑";
    case "invite":
      return "仅房主邀请";
  }
}

function emptyState(): CollabStateSnapshot {
  return {
    status: "idle",
    roomId: null,
    inviteCode: null,
    version: 0,
    role: null,
    members: [],
    presences: [],
    userId: null,
    sessionId: null,
    room: null,
    editRequests: [],
    conflicts: [],
    locks: [],
  };
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function askPassword(roomLabel: string): Promise<string | null> {
  const value = await Dialog.input("加入协作", `“${roomLabel}”需要房间密码`, { placeholder: "房间密码" });
  return value ? value : null;
}

function PresenceRow({
  presence,
  isSelf,
  indexAmongSameUser,
  canView,
  onInviteToView,
  onViewTheirs,
}: {
  presence: CollabPresence;
  isSelf: boolean;
  indexAmongSameUser: number;
  canView: boolean;
  onInviteToView?: () => void;
  onViewTheirs?: () => void;
}) {
  const deviceLabel = indexAmongSameUser > 0 ? ` #${indexAmongSameUser}` : "";
  return (
    <div className="flex items-start justify-between gap-2 rounded-md border px-2 py-1.5 text-sm">
      <div className="flex min-w-0 flex-1 gap-2">
        <span
          className="ring-background mt-1 size-3 shrink-0 rounded-full ring-2"
          style={{ backgroundColor: presence.color }}
          title={`协作颜色：${presence.color}`}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">
            {presence.name || presence.email}
            {deviceLabel}
            {isSelf ? <span className="text-muted-foreground ml-1 text-xs">(本端)</span> : null}
          </div>
          <div className="text-muted-foreground truncate text-xs">{presence.email}</div>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <Badge variant="outline">{roleLabel(presence.role)}</Badge>
        {canView && !isSelf && (
          <div className="flex gap-1">
            <Button size="icon" variant="ghost" className="size-6" title="邀请对方看我的视角" onClick={onInviteToView}>
              <Eye className="size-3.5" />
            </Button>
            <Button size="icon" variant="ghost" className="size-6" title="查看对方视角" onClick={onViewTheirs}>
              <Users className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

type RoomsScope = "public" | "joined" | "mine";

function RoomBrowser({
  onJoinRoom,
  disabled,
}: {
  onJoinRoom: (room: RoomSummary) => Promise<void>;
  disabled: boolean;
}) {
  const [scope, setScope] = useState<RoomsScope>("mine");
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const scopeRef = useRef<RoomsScope>(scope);
  const requestSeq = useRef(0);
  scopeRef.current = scope;

  const refresh = useCallback(async (target: RoomsScope, silent = false) => {
    const seq = ++requestSeq.current;
    if (!silent) setLoading(true);
    setError("");
    try {
      await prepareCollabServerBase();
      const session = await UserState.getSession();
      if (!session?.token) {
        if (seq === requestSeq.current) {
          setError("请先在「设置 → 账户」登录账号");
          setRooms([]);
        }
        return;
      }
      const nextRooms = await listCollabRooms(session.token, target);
      if (seq === requestSeq.current) setRooms(nextRooms);
    } catch (e) {
      if (seq === requestSeq.current) setError(errMsg(e));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(scope);
  }, [scope, refresh]);

  useEffect(() => {
    const refreshSilently = () => {
      if (document.visibilityState === "visible") void refresh(scopeRef.current, true);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshSilently();
    };
    window.addEventListener("focus", refreshSilently);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const timer = setInterval(refreshSilently, 15_000);
    return () => {
      window.removeEventListener("focus", refreshSilently);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearInterval(timer);
    };
  }, [refresh]);

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">发现画布</h3>
        <Button size="icon" variant="ghost" className="size-7" onClick={() => void refresh(scope)} title="刷新">
          <RefreshCcw className={cn("size-3.5", loading && "animate-spin")} />
        </Button>
      </div>
      <div className="flex gap-1">
        {(["public", "joined", "mine"] as RoomsScope[]).map((item) => (
          <Button
            key={item}
            size="sm"
            variant={scope === item ? "default" : "outline"}
            className="h-7 flex-1 px-1 text-xs"
            onClick={() => setScope(item)}
          >
            {item === "public" ? "公开" : item === "joined" ? "已加入" : "我的"}
          </Button>
        ))}
      </div>
      {error && <p className="text-destructive text-xs">{error}</p>}
      {loading ? (
        <p className="text-muted-foreground text-xs">加载中...</p>
      ) : rooms.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {scope === "public"
            ? "暂无公开画布（未公开的画布可在「我的」中查看）"
            : scope === "mine"
              ? "你还没有上传过画布"
              : "暂无加入过的画布"}
        </p>
      ) : (
        <div className="flex max-h-56 flex-col gap-1.5 overflow-auto">
          {rooms.map((room) => (
            <div key={room.roomId} className="rounded-md border px-2 py-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{room.title || "未命名画布"}</span>
                <Button
                  size="sm"
                  className="h-6 px-2 text-xs"
                  disabled={disabled}
                  onClick={() => void onJoinRoom(room)}
                >
                  加入
                </Button>
              </div>
              <div className="text-muted-foreground mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
                <span className="font-mono">#{room.roomCode}</span>
                {room.ownerName && <span>房主：{room.ownerName}</span>}
                <span>成员 {room.memberCount}</span>
                {room.onlineCount !== undefined && <span>在线 {room.onlineCount}</span>}
                {room.requiresPassword && <span>需要密码</span>}
                {room.editPolicy !== "open" && <span>{editPolicyLabel(room.editPolicy)}</span>}
                {!room.listed && <span>未公开</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

type Props = {
  project: Project;
  state: CollabStateSnapshot;
  chats: ChatMessage[];
  setState: (s: CollabStateSnapshot) => void;
};

function JoinPanel({ project }: { project: Project }) {
  const [roomInput, setRoomInput] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const handleJoinByCode = async () => {
    const code = roomInput.trim();
    if (!code) {
      toast.error("请输入房间号或邀请码");
      return;
    }
    setBusy(true);
    try {
      const looksLikeInvite = /^[A-Za-z0-9]{8}$/.test(code) && !/[-_]/.test(code);
      await joinCollaborationWithLocalWorkspace(
        {
          roomCode: looksLikeInvite ? undefined : code,
          inviteCode: looksLikeInvite ? code.toUpperCase() : undefined,
          password: password || undefined,
        },
        project,
      );
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const handleJoinRoom = async (room: RoomSummary) => {
    setBusy(true);
    try {
      let pwd: string | undefined;
      if (room.requiresPassword) {
        const input = await askPassword(room.title || room.roomCode);
        if (input === null) return;
        pwd = input;
      }
      await joinCollaborationWithLocalWorkspace(
        {
          roomId: room.roomId,
          password: pwd,
        },
        project,
      );
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">输入房间号加入</h3>
        <Input
          placeholder="房间号（也可填邀请码）"
          value={roomInput}
          onChange={(e) => setRoomInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void handleJoinByCode();
          }}
        />
        <Input
          type="password"
          placeholder="房间密码（如有）"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Button className="w-full" disabled={busy} onClick={() => void handleJoinByCode()}>
          <LogIn />
          加入协作
        </Button>
      </section>
      <Separator />
      <RoomBrowser onJoinRoom={handleJoinRoom} disabled={busy} />
    </div>
  );
}

function defaultCanvasTitle(project: Project): string {
  const uri = project.uri;
  if (uri.scheme === "file") {
    const name = uri.path.split("/").pop() ?? "";
    return name.replace(/\.prg$/i, "") || "未命名画布";
  }
  return "未命名画布";
}

function CreatePanel({ project }: { project: Project }) {
  const [title, setTitle] = useState(() => defaultCanvasTitle(project));
  const [roomCode, setRoomCode] = useState("");
  const [listed, setListed] = useState(false);
  const [inviteRequired, setInviteRequired] = useState(true);
  const [password, setPassword] = useState("");
  const [defaultRole, setDefaultRole] = useState<JoinRole>("viewer");
  const [editPolicy, setEditPolicy] = useState<EditPolicy>("request");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<CreateRoomProgress | null>(null);
  const createToastId = "collab-create-room-progress";

  const handleCreate = async () => {
    setBusy(true);
    setProgress({ progress: 0, message: "准备创建房间", status: "running" });
    toast.loading("准备创建房间...", { id: createToastId });
    try {
      await project.collaboration.createRoom(
        {
          title: title.trim() || defaultCanvasTitle(project),
          roomCode: roomCode.trim() || undefined,
          listed,
          inviteRequired,
          password: password ? password : null,
          defaultRole,
          editPolicy,
        },
        (next) => {
          setProgress(next);
          if (next.status === "running") {
            toast.loading(`${next.message}（${next.progress}%）`, { id: createToastId });
          } else {
            toast.dismiss(createToastId);
          }
        },
      );
      toast.dismiss(createToastId);
    } catch (e) {
      toast.dismiss(createToastId);
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1 text-sm font-semibold">
        <Plus className="size-4" />
        创建协作房间
      </h3>
      <p className="text-muted-foreground text-xs">
        将当前打开的画布上传到服务器并创建房间，其他人加入后即可一起协作。
      </p>
      <Input placeholder="房间名称（默认当前画布名）" value={title} onChange={(e) => setTitle(e.target.value)} />
      <Input
        placeholder="房间号（留空自动生成，3-32 位字母数字）"
        value={roomCode}
        onChange={(e) => setRoomCode(e.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
        在发现列表中公开可见
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={inviteRequired} onChange={(e) => setInviteRequired(e.target.checked)} />
        未公开时需要邀请码
      </label>
      <Input
        type="password"
        placeholder="房间密码（可选）"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground w-20 shrink-0">新成员角色</span>
        <select
          className="border-input bg-background h-7 flex-1 rounded-md border px-2 text-xs"
          value={defaultRole}
          onChange={(e) => setDefaultRole(e.target.value as JoinRole)}
        >
          <option value="viewer">只读</option>
          <option value="editor">可编辑</option>
        </select>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground w-20 shrink-0">编辑策略</span>
        <select
          className="border-input bg-background h-7 flex-1 rounded-md border px-2 text-xs"
          value={editPolicy}
          onChange={(e) => setEditPolicy(e.target.value as EditPolicy)}
        >
          <option value="open">所有人可编辑</option>
          <option value="request">需要申请编辑</option>
          <option value="invite">仅房主邀请</option>
        </select>
      </div>
      <Button className="w-full" disabled={busy} onClick={() => void handleCreate()}>
        <Plus />
        上传当前画布并创建房间
      </Button>
      {progress && (
        <div className="space-y-1 rounded-md border p-2 text-xs" role="status" aria-live="polite">
          <div className="flex items-center justify-between gap-2">
            <span className={cn("truncate", progress.status === "error" && "text-destructive")}>
              {progress.message}
            </span>
            <span className="text-muted-foreground shrink-0 tabular-nums">{progress.progress}%</span>
          </div>
          <div className="bg-muted h-1.5 overflow-hidden rounded-full">
            <div
              className={cn(
                "h-full rounded-full transition-all duration-300",
                progress.status === "error" ? "bg-destructive" : "bg-primary",
              )}
              style={{ width: `${progress.progress}%` }}
            />
          </div>
          {progress.status === "error" && (
            <div className="text-destructive">创建失败，请检查网络或服务器日志后重试。</div>
          )}
        </div>
      )}
    </section>
  );
}

function RoomSettingsForm({ project, room }: { project: Project; room: RoomSummary }) {
  const [title, setTitle] = useState(room.title);
  const [listed, setListed] = useState(room.listed);
  const [inviteRequired, setInviteRequired] = useState(room.inviteRequired);
  const [password, setPassword] = useState("");
  const [clearPassword, setClearPassword] = useState(false);
  const [defaultRole, setDefaultRole] = useState<JoinRole>(room.defaultRole);
  const [editPolicy, setEditPolicy] = useState<EditPolicy>(room.editPolicy);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await project.collaboration.updateRoomSettings({
        title: title.trim() || "未命名画布",
        listed,
        inviteRequired,
        password: clearPassword ? null : password ? password : undefined,
        defaultRole,
        editPolicy,
      });
      setPassword("");
      setClearPassword(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border p-2 text-xs">
      <Input className="h-8 text-xs" placeholder="画布标题" value={title} onChange={(e) => setTitle(e.target.value)} />
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={listed} onChange={(e) => setListed(e.target.checked)} />
        公开可见（可凭房间号加入）
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={inviteRequired} onChange={(e) => setInviteRequired(e.target.checked)} />
        未公开时需要邀请码
      </label>
      <Input
        type="password"
        className="h-8 text-xs"
        placeholder={room.requiresPassword ? "新密码（留空不修改）" : "设置房间密码（可选）"}
        value={password}
        disabled={clearPassword}
        onChange={(e) => setPassword(e.target.value)}
      />
      {room.requiresPassword && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={clearPassword} onChange={(e) => setClearPassword(e.target.checked)} />
          清除房间密码
        </label>
      )}
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground w-16 shrink-0">默认角色</span>
        <select
          className="border-input bg-background h-7 flex-1 rounded-md border px-1"
          value={defaultRole}
          onChange={(e) => setDefaultRole(e.target.value as JoinRole)}
        >
          <option value="viewer">只读</option>
          <option value="editor">可编辑</option>
        </select>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground w-16 shrink-0">编辑策略</span>
        <select
          className="border-input bg-background h-7 flex-1 rounded-md border px-1"
          value={editPolicy}
          onChange={(e) => setEditPolicy(e.target.value as EditPolicy)}
        >
          <option value="open">所有人可编辑</option>
          <option value="request">需要申请编辑</option>
          <option value="invite">仅房主邀请</option>
        </select>
      </div>
      <Button size="sm" className="w-full" disabled={busy} onClick={() => void save()}>
        保存设置
      </Button>
    </div>
  );
}

function ActivePanel({ project, state, chats }: Props) {
  const collaboration = project.collaboration;
  const room = state.room;
  const [editingSettings, setEditingSettings] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const isOwner = state.role === "owner";
  const myPendingRequest = state.editRequests.find((r) => r.status === "pending" && r.userId === state.userId);
  const pendingRequests = state.editRequests.filter((r) => r.status === "pending");

  const requestEdit = async () => {
    const message = await Dialog.input("申请编辑权限", "可以向房主说明申请理由（可留空）", {
      placeholder: "申请理由",
    });
    if (message === undefined) return;
    try {
      await collaboration.requestEdit(message.trim());
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const sendChat = () => {
    const text = chatInput.trim();
    if (!text) return;
    collaboration.sendChat(text);
    setChatInput("");
  };

  return (
    <>
      <section className="space-y-1.5 text-sm">
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">画布</span>
          <span className="max-w-[65%] truncate font-medium" title={room?.title}>
            {room?.title || "未命名画布"}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">房间号</span>
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs font-semibold">{room?.roomCode ?? "—"}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              disabled={!room?.roomCode}
              title="复制房间号"
              onClick={async () => {
                if (!room?.roomCode) return;
                await navigator.clipboard.writeText(room.roomCode);
                toast.success("房间号已复制");
              }}
            >
              <Copy className="size-3" />
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">邀请码</span>
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs font-semibold tracking-wider">{state.inviteCode ?? "—"}</span>
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              disabled={!state.inviteCode}
              title="复制邀请码"
              onClick={async () => {
                if (!state.inviteCode) return;
                await navigator.clipboard.writeText(state.inviteCode);
                toast.success("邀请码已复制");
              }}
            >
              <Copy className="size-3" />
            </Button>
          </div>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">版本 / 权限</span>
          <span className="text-xs">
            v{state.version} · {roleLabel(state.role)}
            {room ? ` · ${editPolicyLabel(room.editPolicy)}` : ""}
          </span>
        </div>
        <div className="flex flex-wrap gap-1 text-xs">
          {room?.listed && <Badge variant="secondary">公开</Badge>}
          {room?.requiresPassword && <Badge variant="secondary">需要密码</Badge>}
          {room?.inviteRequired && <Badge variant="secondary">需要邀请码</Badge>}
          {room?.description && <span className="text-muted-foreground">{room.description}</span>}
        </div>

        {isOwner && (
          <Button size="sm" variant="outline" className="w-full" onClick={() => setEditingSettings((v) => !v)}>
            {editingSettings ? "收起房间设置" : "编辑房间设置"}
          </Button>
        )}
        {isOwner && editingSettings && room && (
          <RoomSettingsForm key={`${room.updatedAt}-${room.roomCode}`} project={project} room={room} />
        )}

        {state.role === "viewer" && (
          <div className="space-y-1">
            {myPendingRequest ? (
              <p className="text-muted-foreground text-xs">已提交编辑权限申请，等待房主处理</p>
            ) : room?.editPolicy === "request" ? (
              <Button size="sm" className="w-full" onClick={() => void requestEdit()}>
                申请编辑权限
              </Button>
            ) : room?.editPolicy === "invite" ? (
              <p className="text-muted-foreground text-xs">当前画布仅房主可邀请成员编辑</p>
            ) : null}
          </div>
        )}
      </section>

      {isOwner && pendingRequests.length > 0 && (
        <>
          <Separator />
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">编辑权限申请 ({pendingRequests.length})</h3>
            {pendingRequests.map((request) => (
              <div key={request.id} className="space-y-1 rounded-md border p-2 text-xs">
                <div className="font-medium">{request.name || request.email}</div>
                {request.message && <div className="text-muted-foreground">{request.message}</div>}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="h-6 flex-1 text-xs"
                    onClick={() => {
                      void collaboration.resolveEditRequest(request.id, true).catch((e) => toast.error(errMsg(e)));
                    }}
                  >
                    批准
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 flex-1 text-xs"
                    onClick={() => {
                      void collaboration.resolveEditRequest(request.id, false).catch((e) => toast.error(errMsg(e)));
                    }}
                  >
                    拒绝
                  </Button>
                </div>
              </div>
            ))}
          </section>
        </>
      )}

      <Separator />

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">成员 ({state.members.length})</h3>
        <div className="flex max-h-32 flex-col gap-1 overflow-auto">
          {state.members.map((member) => (
            <div
              key={member.userId}
              className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{member.name || member.email}</div>
                <div className="text-muted-foreground truncate">{member.email}</div>
              </div>
              {isOwner && member.role !== "owner" ? (
                <select
                  className="border-input bg-background h-6 shrink-0 rounded-md border px-1 text-xs"
                  value={member.role}
                  onChange={(e) => {
                    const role = e.target.value as "editor" | "viewer";
                    void collaboration.setMemberRole(member.userId, role).catch((err) => toast.error(errMsg(err)));
                  }}
                >
                  <option value="editor">编辑</option>
                  <option value="viewer">只读</option>
                </select>
              ) : (
                <Badge variant="outline">{roleLabel(member.role)}</Badge>
              )}
            </div>
          ))}
        </div>
      </section>

      <Separator />

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">在线 ({state.presences.length})</h3>
          <span className="text-muted-foreground text-xs">点击眼睛邀请看你的视角</span>
        </div>
        <div className="flex max-h-48 flex-col gap-1.5 overflow-auto">
          {state.presences.length === 0 ? (
            <p className="text-muted-foreground text-xs">暂无在线连接</p>
          ) : (
            state.presences.map((presence) => {
              const sameUser = state.presences.filter((p) => p.userId === presence.userId);
              const indexAmongSameUser =
                sameUser.length > 1 ? sameUser.findIndex((p) => p.sessionId === presence.sessionId) + 1 : 0;
              return (
                <PresenceRow
                  key={presence.sessionId}
                  presence={presence}
                  isSelf={presence.sessionId === state.sessionId}
                  indexAmongSameUser={indexAmongSameUser}
                  canView
                  onInviteToView={() => collaboration.inviteToView(presence.sessionId)}
                  onViewTheirs={() => collaboration.acceptViewInvite(presence.sessionId)}
                />
              );
            })
          )}
        </div>
      </section>

      <Separator />

      <section className="flex min-h-0 flex-1 flex-col gap-2">
        <h3 className="text-sm font-semibold">聊天</h3>
        <div className="flex max-h-48 flex-col gap-1 overflow-auto rounded-md border p-2 text-xs">
          {chats.length === 0 ? (
            <p className="text-muted-foreground">暂无消息</p>
          ) : (
            chats.map((message) => {
              const mine = message.sessionId === state.sessionId || message.userId === state.userId;
              return (
                <div key={message.id} className={mine ? "text-right" : "text-left"}>
                  <span className="text-muted-foreground">{message.name || "成员"}：</span>
                  <span className="break-all">{message.text}</span>
                </div>
              );
            })
          )}
        </div>
        <div className="flex gap-1">
          <Input
            className="h-8 text-xs"
            placeholder="输入聊天消息..."
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") sendChat();
            }}
          />
          <Button size="icon" className="size-8 shrink-0" disabled={!chatInput.trim()} onClick={sendChat} title="发送">
            <Send className="size-3.5" />
          </Button>
        </div>
      </section>

      <Separator />

      <Button
        variant="destructive"
        onClick={() => {
          void onLeaveCollaboration();
        }}
      >
        <DoorOpen />
        离开协作
      </Button>
    </>
  );
}

export default function CollaborationWindow() {
  const tab = useAtomValue(activeResourceTabAtom);
  const project = tab instanceof Project ? tab : undefined;
  const [state, setState] = useState<CollabStateSnapshot>(emptyState());
  const [chats, setChats] = useState<ChatMessage[]>([]);
  const [mode, setMode] = useState<"join" | "create">("join");
  const [, setBindingVersion] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (!project) {
      setState(emptyState());
      setChats([]);
      return;
    }
    const onState = (snapshot: CollabStateSnapshot) => setState(snapshot);
    const onChats = (messages: ChatMessage[]) => setChats(messages);
    setState(project.collaboration.getState());
    setChats(project.collaboration.getChats());
    project.on("collab-state", onState);
    project.on("collab-chats", onChats);
    return () => {
      project.off("collab-state", onState);
      project.off("collab-chats", onChats);
    };
  }, [project]);

  if (!project) {
    return <div className="text-muted-foreground p-3 text-sm">请先打开一个工程</div>;
  }

  const active = project.collaboration.isActive;
  const binding = project.collaboration.getBoundRoom();
  const reconnectBinding = async () => {
    setReconnecting(true);
    try {
      await project.collaboration.reconnectBoundRoom();
      setState(project.collaboration.getState());
      setChats(project.collaboration.getChats());
      toast.success("已重新连接并合并离线修改");
    } catch (error) {
      toast.error(`重新连接失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setReconnecting(false);
    }
  };
  const serverStatusText = active
    ? state.status === "synced"
      ? "已连接"
      : statusLabel(state.status)
    : state.status === "idle"
      ? "未连接"
      : statusLabel(state.status);

  return (
    <div className="flex h-full flex-col gap-3 overflow-auto p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Users className="size-4" />
          <span className="font-semibold">协作</span>
        </div>
        <Badge variant={statusVariant(state.status)}>{serverStatusText}</Badge>
        {state.conflicts.length > 0 && <Badge variant="destructive">待处理冲突 {state.conflicts.length}</Badge>}
      </div>

      <div className="text-muted-foreground space-y-0.5 text-xs">
        <div>
          协作连接：
          <span className="text-foreground">
            {state.status === "connecting"
              ? "正在连接协作服务器..."
              : state.status === "synced"
                ? "已连接协作服务器，正在同步"
                : state.status === "disconnected"
                  ? "与协作服务器的连接已断开"
                  : state.status === "error"
                    ? "连接协作服务器出错"
                    : "尚未加入协作房间，创建或加入房间后会自动连接协作服务器"}
          </span>
        </div>
        <div>
          当前房间：
          <span className="text-foreground">
            {active ? `${state.room?.title || "未命名画布"}（房间号 ${state.room?.roomCode ?? "—"}）` : "未加入房间"}
          </span>
        </div>
      </div>

      {!active && binding && (
        <div className="space-y-1.5 rounded-md border border-blue-500/40 bg-blue-500/5 p-2 text-xs">
          <div className="font-medium">已绑定协作房间</div>
          <div className="text-muted-foreground">
            {binding.roomCode ? `房间号 ${binding.roomCode}` : `房间 ${binding.roomId.slice(0, 8)}`}
          </div>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              className="h-7 flex-1 text-xs"
              disabled={reconnecting}
              onClick={() => void reconnectBinding()}
            >
              {reconnecting ? "正在合并..." : "重新连接并合并"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              disabled={reconnecting}
              onClick={() => {
                project.metadata.collab = undefined;
                setBindingVersion((value) => value + 1);
                toast.success("已解除房间绑定，本地内容不受影响");
              }}
            >
              解除绑定
            </Button>
          </div>
        </div>
      )}

      {state.conflicts.length > 0 && (
        <CollabConflictPanel
          project={project}
          conflicts={state.conflicts}
          onResolved={() => setState(project.collaboration.getState())}
        />
      )}

      {!active ? (
        <>
          <div className="flex gap-2">
            <Button
              size="sm"
              className="flex-1"
              variant={mode === "join" ? "default" : "outline"}
              onClick={() => setMode("join")}
            >
              加入协作
            </Button>
            <Button
              size="sm"
              className="flex-1"
              variant={mode === "create" ? "default" : "outline"}
              onClick={() => setMode("create")}
            >
              创建房间
            </Button>
          </div>
          {mode === "join" ? <JoinPanel project={project} /> : <CreatePanel project={project} />}
        </>
      ) : (
        <ActivePanel project={project} state={state} chats={chats} setState={setState} />
      )}
    </div>
  );
}

function isCollaborationTab(tab: { title: string; closing: boolean }): boolean {
  return !tab.closing && tab.title === COLLAB_WINDOW_TITLE;
}

CollaborationWindow.open = () => {
  const existing = store.get(tabsAtom).find((tab) => isCollaborationTab(tab));
  if (existing) {
    TabWorkspace.focus(existing.id);
    return existing;
  }
  return createSubWindow("CollaborationWindow", {
    title: COLLAB_WINDOW_TITLE,
    icon: Users,
    contextTarget: "activeResourceTab",
    children: <CollaborationWindow />,
    rect: new Rectangle(new Vector(100, 100), new Vector(340, 620)),
  });
};

CollaborationWindow.closeAll = () => {
  for (const tab of store.get(tabsAtom)) {
    if (isCollaborationTab(tab) && tab instanceof ComponentTab) {
      void TabWorkspace.close(tab.id);
    }
  }
};
