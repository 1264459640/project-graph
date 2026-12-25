<div align="center">

# Project Graph 客户端协作分支

**基于官方 Project Graph，补充自建服务器协作、桌面智能工具与客户端增强。**

[官方仓库](https://github.com/graphif/project-graph) · [本仓库](https://github.com/2128cz/project-graph) · [协作服务端](https://github.com/2128cz/project-graph-myserver) · [路线图与同步原理](./CLIENT_ROADMAP.md)

</div>

## 这个仓库做了什么

Project Graph 官方版本是一款本地优先的桌面节点图工具，用于头脑风暴、知识整理与项目规划。本仓库在保持本地画布体验的基础上，聚焦**协作开发**，让团队可以围绕同一张画布一起整理内容。

相比官方版本，本仓库主要增加了：

- **自建协作服务器账户**：在客户端设置中选择自建服务器，支持注册、登录与会话持久化。
- **实时协作编辑**：创建/加入房间、房间密码与邀请码、只读成员与编辑申请、成员角色、聊天、协作光标、视口范围、节点拖拽与方向键移动预览。
- **可靠的同步与保存**：基于版本号的增量同步、断线重连合并、离线冲突处理、协作撤销/重做、元素锁、本地自动保存队列、附件上传下载与完整性保护、只读保护。
- **画布助手 CLI**：以助手账号加入协作房间，读取或编辑画布，支持批量创建思维导图与绘制笔迹，并提供协作操作 skill。
- **桌面 MCP 服务**：向外部智能工具提供 MCP 工具桥接、布局可读性能力与设置界面。
- **交互与稳定性改进**：多选拖拽刚性移动与路径碰撞、拖拽缩放修正、快捷键提示上下文、SVG 附件晚到加载、分组框关联、旧工程升级与跨平台测试修复等。

配套服务端 `project-graph-server` 独立维护，负责账号、房间、WebSocket 同步、附件、聊天、管理后台以及客户端安装包下载列表。详细的能力清单、代码入口和后续计划见 [CLIENT_ROADMAP.md](./CLIENT_ROADMAP.md)。

## 路线图摘要

- **已完成**：自建服务器账户、协作房间与权限、增量同步与冲突合并、协作实时预览、画布助手 CLI、桌面 MCP、拖拽与快捷键体验修复。
- **近期重点**：多端连线排除与凸包加入分支的合入验证，协作稳定性、重连与本地保存边界、大画布性能。
- **中长期**：协作版本历史与恢复、房间/附件管理、桌面 MCP 与助手工作流深化、自动化发布，以及把通用能力拆成最小 PR 回馈官方仓库。

完整路线图、分支同步模型与协作同步原理见 [CLIENT_ROADMAP.md](./CLIENT_ROADMAP.md)。

## 如何开始开发

需要 Node.js 26+、pnpm 11.3.0、Rust 工具链，以及 [Tauri 对应平台的系统依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
git clone https://github.com/2128cz/project-graph.git
cd project-graph
git switch lrss3-dev
pnpm install
pnpm dev
```

`pnpm dev` 会启动桌面开发环境，由 Tauri 自动启动 Vite 并等待 `http://localhost:1420` 就绪。

| 命令                                              | 用途                |
| ------------------------------------------------- | ------------------- |
| `pnpm dev`                                        | 启动桌面开发环境    |
| `pnpm --filter @graphif/project-graph dev`        | 仅启动前端开发服务  |
| `pnpm --filter @graphif/project-graph type-check` | TypeScript 类型检查 |
| `pnpm test`                                       | 运行测试            |
| `pnpm lint`                                       | 检查代码规范        |

> 调试协作功能时，可另外克隆并启动 `project-graph-server`，在客户端 `设置 → 账户` 中把服务器地址指向本地服务端或自建服务器。

### 开发分支约定

- `master` 只跟踪官方上游，不直接开发；`lrss3-dev` 是客户端集成与发布主线，不直接在上面开发业务功能。
- 新功能或修复从 `master` 创建单一主题的功能分支，通过独立 worktree 开发，完成后用 `git merge --no-ff` 合入 `lrss3-dev`；合适的通用改动可单独向官方仓库提交 PR。
- 提交使用 Conventional Commits（英文类型前缀 + 中文描述），正文注明实际使用的 AI 工具与模型。
- 非主线分支只运行 `type-check`、测试和 lint，不运行构建；客户端版本更新、打包、上传下载列表与发布流程由 `lrss3-dev` 负责。

完整分支规范见 [BRANCHING.md](./BRANCHING.md)，环境检查、服务端启动、发布流程与协作同步架构见 [CLIENT_ROADMAP.md](./CLIENT_ROADMAP.md)。

## 上游项目文档

官方版本的功能介绍、界面演示与更多使用说明保留在 [app/README.md](./app/README.md)。上游仓库为 [graphif/project-graph](https://github.com/graphif/project-graph)。

## 许可证

桌面应用使用 [GPL-3.0](/app/LICENSE)。工作区内各复用包的许可证请查看对应目录中的 `LICENSE`。
