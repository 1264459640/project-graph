import { Dialog } from "@/components/ui/dialog";
import { Project, ProjectState } from "@/core/Project";
import { TabWorkspace } from "@/core/TabWorkspace";
import { toast } from "sonner";

export type CloseProjectTabOutcome = "closed" | "cancelled";

export async function closeProjectTabWithConfirmation(
  project: Project,
  options: { focusBeforePrompt?: boolean } = {},
): Promise<CloseProjectTabOutcome> {
  if (project.closing) return "closed";

  if (project.projectState === ProjectState.Stashed) {
    toast("文件还没有保存，但已经暂存，在“最近打开的文件”中可恢复文件");
  } else if (project.projectState === ProjectState.Unsaved) {
    if (options.focusBeforePrompt !== false) TabWorkspace.focus(project.id);
    const response = await Dialog.buttons("是否保存更改？", decodeURI(project.uri.toString()), [
      { id: "cancel", label: "取消", variant: "ghost" },
      { id: "discard", label: "不保存", variant: "destructive" },
      { id: "save", label: "保存" },
    ]);
    if (response === "cancel") return "cancelled";
    if (response === "save") {
      try {
        await project.save();
      } catch (error) {
        if (error instanceof Error && error.message === "未选择路径") return "cancelled";
        throw error;
      }
    }
  }

  await TabWorkspace.close(project.id);
  return "closed";
}
