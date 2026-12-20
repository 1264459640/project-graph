import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DESKTOP_MCP_DEFAULT_URL, createDesktopMcpClientConfig } from "@/core/DesktopMcpClientConfig";
import { getDesktopMcpStatus, type DesktopMcpStatus } from "@/core/DesktopMcpRuntime";
import { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  createDesktopMcpToolList,
  customDesktopMcpToolCatalog,
} from "@/core/service/dataManageService/aiEngine/DesktopMcpToolCatalog";
import { createSubWindow } from "@/core/subWindowOpen";
import { activeResourceTabAtom } from "@/state";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { isTauri } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useAtomValue } from "jotai";
import { Copy, Plug, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function copyToClipboard(value: string, successMessage: string) {
  if (isTauri()) {
    await writeText(value);
  } else {
    await navigator.clipboard.writeText(value);
  }
  toast.success(successMessage);
}

function InfoCard({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="bg-muted/40 rounded-lg border px-3 py-2">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="mt-1 truncate text-sm font-medium" title={value}>
        {value}
      </div>
      {detail && <div className="text-muted-foreground mt-0.5 truncate text-xs">{detail}</div>}
    </div>
  );
}

export default function MCPSettingsWindow() {
  const activeTab = useAtomValue(activeResourceTabAtom);
  const project = activeTab instanceof Project ? activeTab : undefined;
  const [enabled, setEnabled] = Settings.use("aiDesktopMcpEnabled");
  const [status, setStatus] = useState<DesktopMcpStatus>();
  const [statusLoading, setStatusLoading] = useState(true);
  const tools = useMemo(() => createDesktopMcpToolList(), []);
  const customToolCount = customDesktopMcpToolCatalog.length;
  const builtInToolCount = tools.length - customToolCount;
  const url = status?.url ?? DESKTOP_MCP_DEFAULT_URL;
  const clientConfig = useMemo(() => createDesktopMcpClientConfig(url), [url]);

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      setStatus(await getDesktopMcpStatus());
    } catch (error) {
      toast.error(`读取桌面 MCP 状态失败：${getErrorMessage(error)}`);
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const statusBadge = !enabled
    ? { label: "已停用", variant: "secondary" as const }
    : statusLoading && !status
      ? { label: "检查中", variant: "outline" as const }
      : status?.running
        ? { label: "运行中", variant: "default" as const }
        : { label: "不可用", variant: "destructive" as const };

  return (
    <div className="flex h-full flex-col gap-5 overflow-y-auto p-4">
      <section className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Plug className="size-4 shrink-0" />
              Project Graph MCP
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">
              让外部 AI 客户端直接读取和操作当前打开的工程，无需传入工程路径。
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              disabled={statusLoading}
              onClick={() => void refreshStatus()}
              title="刷新状态"
            >
              <RefreshCw className={statusLoading ? "size-3.5 animate-spin" : "size-3.5"} />
            </Button>
          </div>
        </div>

        {status?.error && (
          <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border p-2 text-xs">
            {status.error}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0">
            <div className="text-sm font-medium">启用桌面 MCP</div>
            <div className="text-muted-foreground mt-0.5 text-xs">
              关闭后不再响应外部 MCP 请求；重新启用后立即恢复，无需重启应用。
            </div>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="启用桌面 MCP" />
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <InfoCard
            label="当前工程"
            value={project ? project.title : "未打开工程"}
            detail={project ? (project.isDraft ? "临时草稿" : "当前聚焦工程") : "打开工程后即可操作画布"}
          />
          <InfoCard
            label="可用工具"
            value={`${tools.length} 个`}
            detail={`${builtInToolCount} 个内置 + ${customToolCount} 个专用`}
          />
          <InfoCard label="传输方式" value="Streamable HTTP" detail="MCP 协议 2025-03-26" />
          <InfoCard label="访问范围" value="仅本机回环" detail="不监听局域网或公网地址" />
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">连接地址</h3>
            <p className="text-muted-foreground text-xs">在 MCP 客户端中填写该 Streamable HTTP 地址。</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await copyToClipboard(url, "MCP 地址已复制");
            }}
          >
            <Copy />
            复制地址
          </Button>
        </div>
        <div className="bg-muted rounded-md border px-3 py-2 font-mono text-xs select-all">{url}</div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">MCP 客户端配置</h3>
            <p className="text-muted-foreground text-xs">复制后粘贴到支持 Streamable HTTP 的 MCP 客户端配置中。</p>
          </div>
          <Button
            size="sm"
            onClick={async () => {
              await copyToClipboard(clientConfig, "MCP 客户端配置已复制");
            }}
          >
            <Copy />
            复制 JSON
          </Button>
        </div>
        <pre className="bg-muted max-h-56 overflow-auto rounded-md border p-3 font-mono text-xs select-text">
          {clientConfig}
        </pre>
      </section>

      <div className="text-muted-foreground rounded-md border border-dashed p-2 text-xs">
        MCP 服务随 Project Graph 自动启动和退出，仅接受本机回环连接；切换工程后，外部客户端始终操作当前聚焦的工程。
      </div>
    </div>
  );
}

MCPSettingsWindow.open = () => {
  createSubWindow("MCPSettingsWindow", {
    title: "MCP 设置",
    children: <MCPSettingsWindow />,
    rect: new Rectangle(new Vector(100, 60), new Vector(620, 720)),
  });
};
