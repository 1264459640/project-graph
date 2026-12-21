import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { DESKTOP_MCP_DEFAULT_URL, createDesktopMcpClientConfig } from "@/core/DesktopMcpClientConfig";
import {
  getDesktopMcpStatus,
  getDesktopMcpStatusErrorKey,
  setDesktopMcpEnabled,
  type DesktopMcpStatus,
} from "@/core/DesktopMcpRuntime";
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
import i18next from "i18next";
import { useAtomValue } from "jotai";
import { Copy, Plug, RefreshCw, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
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
  const { t } = useTranslation("mcpSettings");
  const activeTab = useAtomValue(activeResourceTabAtom);
  const project = activeTab instanceof Project ? activeTab : undefined;
  const [enabled, setEnabled] = Settings.use("aiDesktopMcpEnabled");
  const [status, setStatus] = useState<DesktopMcpStatus>();
  const [statusLoading, setStatusLoading] = useState(true);
  const [actionPending, setActionPending] = useState(false);
  const tools = useMemo(() => createDesktopMcpToolList(), []);
  const customToolCount = customDesktopMcpToolCatalog.length;
  const builtInToolCount = tools.length - customToolCount;
  const url = status?.url ?? DESKTOP_MCP_DEFAULT_URL;
  const clientConfig = useMemo(() => createDesktopMcpClientConfig(url), [url]);
  const statusErrorKey = getDesktopMcpStatusErrorKey(status);
  const statusError = statusErrorKey ? t(statusErrorKey) : undefined;

  const refreshStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      setStatus(await getDesktopMcpStatus());
    } catch (error) {
      toast.error(t("statusError", { error: getErrorMessage(error) }));
    } finally {
      setStatusLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const applyEnabled = useCallback(
    async (nextEnabled: boolean) => {
      setActionPending(true);
      try {
        const nextStatus = await setDesktopMcpEnabled(nextEnabled);
        if (nextStatus) setStatus(nextStatus);
        setEnabled(nextEnabled);
      } catch (error) {
        toast.error(t("actionError", { error: getErrorMessage(error) }));
      } finally {
        setActionPending(false);
      }
    },
    [setEnabled, t],
  );

  const statusBadge = !enabled
    ? { label: t("status.disabled"), variant: "secondary" as const }
    : statusLoading && !status
      ? { label: t("status.checking"), variant: "outline" as const }
      : status?.running
        ? { label: t("status.running"), variant: "default" as const }
        : { label: t("status.unavailable"), variant: "destructive" as const };

  return (
    <div className="flex h-full flex-col gap-5 overflow-y-auto p-4">
      <section className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Plug className="size-4 shrink-0" />
              {t("title")}
            </h2>
            <p className="text-muted-foreground mt-1 text-xs">{t("description")}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
            <Button
              size="icon"
              variant="ghost"
              className="size-7"
              disabled={statusLoading || actionPending}
              onClick={() => void refreshStatus()}
              title={t("refreshStatus")}
            >
              <RefreshCw className={statusLoading ? "size-3.5 animate-spin" : "size-3.5"} />
            </Button>
          </div>
        </div>

        {(statusError || (enabled && status && !status.running && !statusLoading)) && (
          <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-md border p-2 text-xs">
            <div>{statusError ?? t("retryHint")}</div>
            {enabled && !status?.running && !statusLoading && (
              <Button
                className="mt-2"
                size="sm"
                variant="outline"
                disabled={actionPending}
                onClick={() => void applyEnabled(true)}
              >
                <RotateCcw />
                {t("retryStart")}
              </Button>
            )}
          </div>
        )}

        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0">
            <div className="text-sm font-medium">{t("toggle.title")}</div>
            <div className="text-muted-foreground mt-0.5 text-xs">{t("toggle.description")}</div>
          </div>
          <Switch
            checked={enabled}
            disabled={actionPending || statusLoading}
            onCheckedChange={(nextEnabled) => void applyEnabled(nextEnabled)}
            aria-label={t("toggle.ariaLabel")}
          />
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <InfoCard
            label={t("info.currentProject")}
            value={project ? project.title : t("info.noProject")}
            detail={
              project ? (project.isDraft ? t("info.draft") : t("info.focusedProject")) : t("info.openProjectHint")
            }
          />
          <InfoCard
            label={t("info.tools")}
            value={t("info.toolCount", { count: tools.length })}
            detail={t("info.toolBreakdown", {
              builtIn: builtInToolCount,
              custom: customToolCount,
            })}
          />
          <InfoCard label={t("info.transport")} value={t("info.transportValue")} detail={t("info.protocol")} />
          <InfoCard label={t("info.scope")} value={t("info.scopeValue")} detail={t("info.scopeDetail")} />
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t("connection.title")}</h3>
            <p className="text-muted-foreground text-xs">{t("connection.description")}</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              await copyToClipboard(url, t("connection.addressCopied"));
            }}
          >
            <Copy />
            {t("connection.copyAddress")}
          </Button>
        </div>
        <div className="bg-muted rounded-md border px-3 py-2 font-mono text-xs select-all">{url}</div>
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">{t("clientConfig.title")}</h3>
            <p className="text-muted-foreground text-xs">{t("clientConfig.description")}</p>
          </div>
          <Button
            size="sm"
            onClick={async () => {
              await copyToClipboard(clientConfig, t("clientConfig.copied"));
            }}
          >
            <Copy />
            {t("clientConfig.copyJson")}
          </Button>
        </div>
        <pre className="bg-muted max-h-56 overflow-auto rounded-md border p-3 font-mono text-xs select-text">
          {clientConfig}
        </pre>
      </section>

      <div className="text-muted-foreground rounded-md border border-dashed p-2 text-xs">{t("footer")}</div>
    </div>
  );
}

MCPSettingsWindow.open = () => {
  createSubWindow("MCPSettingsWindow", {
    title: i18next.t("windowTitle", { ns: "mcpSettings" }),
    children: <MCPSettingsWindow />,
    rect: new Rectangle(new Vector(100, 60), new Vector(620, 720)),
  });
};
