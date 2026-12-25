# 客户端路线图与同步原理

> 本文只存在于客户端发布分支 `lrss3-dev`，属于客户端专用内容。禁止合并、复制或 cherry-pick 到功能分支或提交给官方仓库的 PR。

## 1. 仓库定位

本仓库是 [graphif/project-graph](https://github.com/graphif/project-graph) 的客户端协作分支，基于官方代码同步维护。

- 官方仓库：本地优先的桌面节点图工具，核心是画布、节点、连接、布局与本地文件。
- 本仓库：在保留本地体验的基础上，补充**自建服务器账户、实时协作、画布助手与桌面 MCP**，并修复开发过程中遇到的稳定性问题。
- 配套服务端：位于独立的 `project-graph-server` 仓库（`https://github.com/2128cz/project-graph-myserver`），负责账号、房间、WebSocket 协作、附件、聊天、管理后台与客户端安装包下载。

客户端发布主线是 `lrss3-dev`；面向官方仓库的功能改动仍拆成独立功能分支维护，见 [BRANCHING.md](./BRANCHING.md)。

## 2. 相比官方的主要改动

### 2.1 功能一览

| 方向             | 当前能力                                                                                                                                                                                              | 主要代码位置                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 自建服务器账户   | 设置页可选择官方或自建服务器，配置 API 地址，注册/登录，会话使用系统凭据库持久化；协作接口统一使用登录令牌                                                                                            | `app/src/core/service/UserState.tsx`、`AuthClient.tsx`、`app/src/sub/SettingsWindow/account.tsx`        |
| 实时协作         | 创建/加入房间、房间号与密码、邀请码、公开房间、成员角色与编辑申请、聊天、视角邀请；协作光标、视口范围、移动与方向键预览；元素锁、本地自动保存、离线合并与冲突处理、只读保护、附件上传下载与完整性保护 | `app/src/core/service/collaboration/`、`app/src/sub/CollaborationWindow.tsx`、`CollabConflictPanel.tsx` |
| 协作协议与合并   | 以 `StageMapDoc` 作为可比较的舞台快照，使用 jsondiffpatch 做增量差异；基于版本号应用远端操作，断线重连或加入房间时执行核对、合并并保留锁冲突                                                          | `CollabProtocol.ts`、`stageMap.ts`、`stageMerge.ts`、`CollabTransport.ts`、`CollabRealtime.ts`          |
| 画布助手 CLI     | 命令行以助手账号注册/登录并加入协作房间，读取或编辑画布，支持批量创建思维导图、绘制笔迹以及协作操作 skill；依赖协作分支能力                                                                           | `app/src/cli/CanvasAssistantCli.ts`、`CanvasAssistantSession.ts`、`.agents/skills/canvas-assistant/`    |
| 桌面 MCP         | 桌面端提供 MCP 服务、工具桥接、布局引擎可读性与设置界面，便于外部智能工具读写画布                                                                                                                     | `feat/desktop-mcp` 分支合入内容及对应设置界面                                                           |
| 交互与稳定性修复 | 多选拖拽刚性移动与路径碰撞、拖拽位移与缩放解耦、快捷键提示上下文、SVG 附件晚到自动加载、分组框关联、活动资源页同步、旧工程升级、项目所有权与最近文件校验、Windows CLI / 所有权测试、ESLint 配置       | 已合入 `lrss3-dev` 的 `fix/*`、`chore/*` 分支                                                           |

### 2.2 代码阅读入口

| 路径                                  | 说明                                               |
| ------------------------------------- | -------------------------------------------------- |
| `app/src/core/service/collaboration/` | 协作房间状态、协议、增量同步、合并、附件与本地保存 |
| `app/src/core/service/UserState.tsx`  | 账户配置、服务器地址与登录会话                     |
| `app/src/cli/`                        | 画布助手 CLI 与自动化入口                          |
| `app/src/components/`                 | 界面组件与设置界面                                 |
| `app/src-tauri/`                      | 桌面窗口、文件与系统能力                           |
| `packages/project-graph-cli/`         | CLI 打包与命令实现                                 |

## 3. 路线图

路线图按当前已合入内容与近期工作整理；优先级会随问题和协作测试结果调整。

### 3.1 已完成

- **客户端基础修复**：分组框关联、活动资源页同步、所有权与最近文件、旧工程嵌套模型升级、Windows 所有权与 CLI 测试、ESLint 配置。
- **自建服务器账户**：可配置服务器地址、内置注册登录、系统凭据库存放会话。
- **协作核心**：房间与权限、增量同步、重连合并、元素锁、离线冲突处理、本地自动保存队列、附件同步与完整性保护、只读保护、实时预览与视口同步、聊天与编辑申请。
- **画布助手**：CLI 助手接口、协作房间操作与助手笔迹显示修正。
- **桌面 MCP**：桌面端 MCP 服务、工具桥接、布局可读性与设置界面。
- **操作体验**：多选拖拽不互相挤压、快速拖拽路径碰撞、缩放拖拽位移修正、快捷键提示扩展。

### 3.2 近期重点

- 合入并验证多端连线相关分支：`feat/mtu-edge-exclusion`（多端连线排除节点并生成凹包边界）、`feat/mtu-edge-add-nodes`（选中节点加入已有凸包）。
- 持续修复协作稳定性问题：服务未加载或关闭协作时的空值保护、房间生命周期与资源释放、大画布性能、重连与冲突提示。
- 完善本地保存/附件同步的边界情况与回归测试，保证只读成员、断线重连和关闭工程时行为一致。
- 持续整理根 README、路线图和分支规范，降低新成员加入成本。

### 3.3 中长期方向

- **协作完整度**：更完整的版本历史/恢复、房间管理、成员权限细节、附件清理与服务器备份恢复体验。
- **桌面智能能力**：丰富桌面 MCP 工具、助手批量操作与工作流 skill，让外部工具更稳定地读写画布。
- **质量与发布**：补充自动化回归测试，简化主线版本构建、上传下载列表与验证流程。
- **向上游回馈**：把与客户端专用内容无关的通用修复或独立功能，拆成基于 `master` 的最小 PR 提交给官方仓库；客户端专用内容只留在 `lrss3-dev`。

## 4. 如何开始开发

### 4.1 环境准备

- Node.js 26+
- pnpm 11.3.0（以根目录 `package.json` 的 `packageManager` 为准）
- Rust 工具链
- [Tauri 对应平台的系统依赖](https://v2.tauri.app/start/prerequisites/)
- Windows 打包安装包需要 NSIS 工具链（Tauri 会自动调用）

### 4.2 启动客户端

```bash
git clone https://github.com/2128cz/project-graph.git
cd project-graph
git switch lrss3-dev
pnpm install
pnpm dev
```

`pnpm dev` 启动桌面开发环境，由 Tauri 自动启动 Vite 并等待 `http://localhost:1420` 就绪。无需在另一个终端重复启动前端。

| 命令                                              | 用途                |
| ------------------------------------------------- | ------------------- |
| `pnpm dev`                                        | 启动桌面开发环境    |
| `pnpm --filter @graphif/project-graph dev`        | 仅启动前端开发服务  |
| `pnpm --filter @graphif/project-graph type-check` | TypeScript 类型检查 |
| `pnpm test`                                       | 运行测试            |
| `pnpm lint`                                       | 检查代码规范        |

首次运行测试或修改 Rust 所有权辅助程序后，先运行下面的命令准备本地辅助程序：

```bash
cargo test --manifest-path app/src-tauri/Cargo.toml --test project_ownership_helper
```

### 4.3 启动协作服务器（可选）

本地只使用画布功能时不需要服务端；调试协作、账户和下载列表时，另外启动 `project-graph-server`：

```bash
git clone https://github.com/2128cz/project-graph-myserver.git project-graph-server
cd project-graph-server/server
pnpm install
pnpm dev
```

默认 API 端口为 `3000`，协作端口为 `3100`；也可以在客户端 `设置 → 账户` 中选择自建服务器并填写 `http://127.0.0.1:3000`。服务端详细接口见其仓库的 `docs/api-contract.md` 与 `docs/server-phase2.md`。

### 4.4 功能分支开发

不要直接在 `master` 或 `lrss3-dev` 上开发业务功能。推荐使用独立 worktree，从 `master` 创建单一主题分支：

```bash
git fetch graphif
git switch master
git merge --ff-only graphif/master
git worktree add ../project-graph-worktrees/<topic> -b feat/<topic> master
cd ../project-graph-worktrees/<topic>
pnpm install --offline --frozen-lockfile
```

提交前至少运行 `type-check`，按改动范围运行测试和 lint。非主线功能/修复分支禁止运行 `build`、`build:ci`、`build:no-tauri`、`tauri build`。不要在功能分支中提交 `BRANCHING.md`、根 `README.md`、`CLIENT_ROADMAP.md`、版本号、发布配置、`.local-plans/`、环境文件或构建产物。新增文案时修改 `en.yml` / `zh_CN.yml`（必要时同步 `zh_TWC.yml`、`id.yml`），不要手改自动生成的 `zh_TW.yml`。

提交信息使用 Conventional Commits：英文类型前缀 + 中文描述，正文注明实际使用的 AI 工具与模型名称/版本。

### 4.5 主线发布流程

每次 `lrss3-dev` 完成一轮更新后，按以下顺序发布：

1. 更新 `app/src-tauri/tauri.conf.json` 的 `version`，自建服务器测试包使用短后缀 `-rem<递增序号>`，单独提交。
2. 推送 `lrss3-dev` 到 `github` 与 `gitea`。
3. 确认当前分支是 `lrss3-dev` 后构建安装包。
4. 上传安装包到自建服务器下载列表（管理员后台或 `PUT /api/admin/releases/<filename>?notes=...`），填写面向用户的更新说明。
5. 通过 `/api/public/info` 或下载页确认新版本出现。
6. 重启客户端，确认新版本可用。

版本号、安装包文件名和下载列表记录必须对应同一版本。

## 5. 同步原理

### 5.1 与官方仓库的同步与分支模型

本仓库把官方基线、功能开发和客户端发布拆成三层：

```text
graphif/master ──(ff-only)──> master
                                  ├── feat/*、fix/*（单一主题，可提官方 PR）
                                  │        │
                                  │        └──(--no-ff)──> lrss3-dev（客户端发布主线）
                                  │                              ├── 客户端专用文档与版本号
                                  │                              └── 构建、上传下载列表、重启客户端
```

- `master` 只跟踪官方上游，不直接开发；同步官方更新：

```bash
git fetch graphif
git switch master
git merge --ff-only graphif/master
```

- 功能分支从 `master` 创建，只包含一个主题，必要时合并 `master` 跟进官方代码；不要合并 `lrss3-dev`，这样分支既能单独合入 `lrss3-dev`，也能单独向上游提交 PR。
- `lrss3-dev` 通过 `git merge --no-ff feat/<topic>` 集成功能分支，也承接官方 `master` 更新；冲突在集成时解决，功能缺陷回到原功能分支修复后再合并，不在 `lrss3-dev` 上直接改业务代码。
- `feat/canvas-assistant` 依赖 `feat/collaboration` 新增的舞台映射与协作能力，合并或提 PR 时必须先处理 `feat/collaboration`。
- 客户端专用文件（`BRANCHING.md`、根 `README.md`、`CLIENT_ROADMAP.md`、客户端版本号与发布配置等）不要带入功能分支或官方 PR；`app/README.md` 仍作为上游项目介绍文档保留。

### 5.2 协作画布的同步原理

协作同步围绕“可比较的舞台快照 + 版本化增量操作 + 合并核对”工作：

1. **文档模型**：客户端把舞台序列化为 `StageMapDoc`（`objects: uuid → 对象`，`order: uuid[]`），对象内部引用用 `{ $u: uuid }` 表示，避免数组位置变化导致差异路径失效。
2. **本地变更**：本地每次 stage commit 生成前后快照差异，使用 jsondiffpatch 发送带版本号的增量 `op`；远端操作只应用在服务端确认的 `ackMap` 上，客户端同时维护已应用的 `appliedMap` 与当前版本 `version`，保证远端更新和本地编辑可以分开比较。
3. **远端更新与合并**：收到较新版本的远端增量时，先更新 `ackMap`；如果本地仍有未确认编辑，就用 base=`ackMap`、local、server 三方合并生成合并结果与冲突列表，被元素锁阻塞的对象不会覆盖本地锁状态，冲突由用户在面板中处理。
4. **重连与加入核对**：加入房间或重连时通过 `reconcile` 携带 `baseVersion` 与 `base` 快照核对差异，服务端合并后客户端应用结果并按版本顺序回放待处理远端操作；本地检查点与自动保存队列用于断线/刷新后的恢复，避免并发保存互相覆盖。
5. **实时状态**：光标、视口、拖拽与方向键移动预览使用节流消息广播，不进入持久化舞台；聊天、编辑申请、成员角色、房间设置、元素锁等通过协作 WebSocket 事件同步，附件上传/下载与本地保存队列配合保证画布与附件状态一致。
6. **权限与只读**：服务端按房间角色和编辑策略校验操作，只读成员或未通过的编辑申请不会写入舞台，客户端也会阻止本地只读编辑并恢复被远端删除的对象。

## 6. 相关文档

- [README.md](./README.md)：仓库简介、主要改动与快速开始
- [BRANCHING.md](./BRANCHING.md)：分支、提交、验证与发布规范
- [AGENTS.md](./AGENTS.md)：项目结构与开发约定
- [app/README.md](./app/README.md)：上游项目完整介绍与功能说明
