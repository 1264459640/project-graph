# 分支规范（客户端专用）

> 本文件、根目录 `README.md` 与 `CLIENT_ROADMAP.md` 只存在于客户端发布集成分支 `lrss3-dev`，属于客户端专用内容。禁止将它们合并、复制或 cherry-pick 到任何可能向官方仓库提交 PR 的功能分支。

## 目标

- 面向官方仓库 `graphif/project-graph` 的改动保持单一目的、最小范围，便于审查和合并。
- 不同功能、修复、测试修改分开存放在独立分支，不再把所有改动堆在发布分支上。
- 客户端发布分支只负责集成功能分支以及维护版本号、发布配置和客户端专用内容。

## 远端约定

| 远端      | 仓库                                           | 用途                                    |
| --------- | ---------------------------------------------- | --------------------------------------- |
| `graphif` | `https://github.com/graphif/project-graph.git` | 官方上游                                |
| `github`  | `https://github.com/2128cz/project-graph.git`  | 个人 fork，用于推送待提交 PR 的功能分支 |
| `gitea`   | 自建 Git 服务                                  | 自建托管与备份                          |

- `master` 是官方基线，只用于同步官方代码，不直接在上面开发。
- 同步官方更新：

```bash
git fetch graphif
git switch master
git merge --ff-only graphif/master
```

## 分支模型

### 功能分支

命名前缀：

- `feat/<topic>`：新功能
- `fix/<topic>`：问题修复
- `chore/<topic>`：工程配置、依赖、格式等维护
- `test/<topic>`：仅测试相关调整
- `docs/<topic>`：仅文档调整

规则：

- 功能分支默认基于 `master` 创建，只包含一个主题的改动。
- 一个分支内可以保留多个小提交，但不要混入无关功能或顺手重构。
- 功能分支不得包含客户端发布专用内容（见下方“禁止事项”）。
- 若功能确实依赖另一个未合并到官方的功能分支，必须在本文档登记依赖关系和合并顺序，并基于被依赖分支创建。

### 客户端发布分支 `lrss3-dev`

- 只用于集成已拆分好的功能分支，以及维护：
  - 客户端版本号（如 `app/src-tauri/tauri.conf.json`）；
  - 仅客户端使用的配置和脚本调整；
  - 根目录 `.gitignore` 中仅供本地使用的忽略项；
  - 本规范文档 `BRANCHING.md`、客户端专用的根 `README.md` 与 `CLIENT_ROADMAP.md`。
- 不再直接在 `lrss3-dev` 上开发业务功能；功能改动先进入功能分支，再合入 `lrss3-dev`。
- 禁止把 `lrss3-dev` 合并进功能分支，也禁止把 `lrss3-dev` 作为 PR 分支提交给官方仓库。

## 当前功能分支清单

| 分支                                 | 内容                                                                                                              | 依赖/合并顺序                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `fix/section-associations`           | 修复打开含分组框文件时的 `getAssociations` 报错                                                                   | 基于 `master`                                           |
| `fix/active-resource-page-sync`      | 打开或切换工程时同步活动资源页                                                                                    | 基于 `master`                                           |
| `fix/project-ownership-recent-files` | 修正项目所有权文案命名空间并校验失效最近文件                                                                      | 基于 `master`                                           |
| `fix/project-upgrader-nested-models` | 补齐旧工程升级的嵌套模型与多目标连线转换                                                                          | 基于 `master`                                           |
| `fix/windows-ownership-test`         | 修复 Windows 下所有权哈希测试断言                                                                                 | 基于 `master`                                           |
| `chore/eslint-config-fixes`          | 修复 ESLint 配置与既有格式问题                                                                                    | 基于 `master`                                           |
| `fix/cli-windows-tests`              | 修复 Windows 下 CLI 测试跳过、环境与启动问题                                                                      | 基于 `master`                                           |
| `fix/drag-collision`                 | 多选刚性移动、路径扫描碰撞与屏幕空间拖拽位移修正                                                                  | 基于 `master`                                           |
| `feat/self-hosted-server`            | 账户页支持配置自建服务器、内置注册登录并使用系统凭据库持久化会话                                                  | 基于 `master`                                           |
| `feat/collaboration`                 | 协作面板/服务、离线合并与冲突处理、元素锁、实时预览与视口同步、本地自动保存、只读保护、附件完整性、保存队列及文案 | 基于 `master`                                           |
| `feat/desktop-mcp`                   | 桌面端 MCP 服务、工具桥接、布局引擎可读性与设置界面                                                               | 基于 `master`                                           |
| `feat/keybind-hint`                  | 扩展快捷键提示的显示上下文与排序                                                                                  | 基于 `master`                                           |
| `feat/canvas-assistant`              | 画布助手 CLI 接口与协作操作 skill、助手笔迹显示修正                                                               | **基于 `feat/collaboration`**，需先合并或上游化协作分支 |
| `feat/mtu-edge-exclusion`            | 支持多端连线排除节点并生成凹包边界，以及右键菜单与快捷键                                                          | 基于 `master`                                           |
| `feat/mtu-edge-add-nodes`            | 支持将选中节点快速加入已有凸包                                                                                    | 基于 `master`                                           |

说明：

- 除 `feat/canvas-assistant` 外，其余功能分支相互独立，可单独合入 `lrss3-dev` 或单独向上游提交 PR。
- `feat/canvas-assistant` 依赖 `feat/collaboration` 中新增的舞台映射能力，合并/提 PR 时必须注明前置依赖，并先处理 `feat/collaboration`。
- `backup/lrss3-dev-before-branch-split` 与标签 `backup-lrss3-dev-before-branch-split` 是拆分前的临时备份，仅用于核对或回退，不推送，确认无误后可删除。

## 开发流程

### 1. 创建功能分支

推荐使用独立 worktree 开发，避免频繁切换主工作区和未提交改动：

```bash
git fetch graphif
git switch master
git merge --ff-only graphif/master
git worktree add ../project-graph-worktrees/<topic> -b feat/<topic> master
cd ../project-graph-worktrees/<topic>
```

如果当前不需要并行，也可以直接在现有工作区切换分支，但必须先确认没有会被带走的未提交改动。

### 2. 提交机制

- 每个主题一个分支，小步、频繁提交。
- 遵循 Conventional Commits：标题保留英文类型前缀，冒号后的描述使用中文。
- 提交正文注明实际使用的 AI 工具与模型名称、版本；无法确认版本时如实写明。
- 只提交本次主题相关文件，不纳入用户自己的未提交改动、本地计划（`.local-plans/`）、环境文件或临时产物。

### 3. 验证

- 提交前使用 `type-check` skill：

```bash
pnpm --filter @graphif/project-graph type-check
```

- 按改动范围运行相关测试与 lint。
- 功能/修复等非主线分支禁止运行 `build`、`build:ci`、`build:no-tauri`、`tauri build` 等构建命令，避免把无关构建产物或发布内容带入功能分支。
- 回到 `lrss3-dev` 主线进行版本发布时，允许并需要执行构建命令生成安装包；构建前确认当前分支为 `lrss3-dev`。

### 4. 合入客户端发布分支

```bash
git switch lrss3-dev
git merge --no-ff feat/<topic>
```

- 冲突在集成时解决；功能缺陷回到对应功能分支修复后再合并，不在 `lrss3-dev` 上直接改业务代码。
- 版本号递增遵循用户约定：每次发布相关提交递增补丁号，中版本由改动性质决定，大版本必须由用户本人决定。
- 自建服务器测试包版本号使用短后缀 `-rem<递增序号>`（例如 `4.3.8-rem7`），不再使用较长的 `-remoteTest...` 格式。
- 客户端发布专用提交只留在 `lrss3-dev`，不要反向 cherry-pick 到功能分支。

### 5. 主线更新后的版本发布

每次 `lrss3-dev` 完成一轮主线更新（功能或修复分支合入完成）后，必须发布一次客户端版本，不能只推送代码：

1. 更新 `app/src-tauri/tauri.conf.json` 中的 `version`，遵循版本号递增约定，并单独提交版本更新。
2. 将包含版本更新的 `lrss3-dev` 推送到 `github` 与 `gitea`。
3. 确认当前分支为 `lrss3-dev` 后，构建与 `version` 一致的安装包。
4. 将安装包上传到自建服务器下载列表（管理员后台「客户端下载」或 `PUT /api/admin/releases/<filename>?notes=<更新说明>`），并填写面向用户的更新说明。
5. 通过 `/api/public/info` 或客户端下载页确认新版本已出现在下载列表中。

版本号、安装包文件名和下载列表记录必须对应同一版本；未上传到下载列表时，不视为完成本轮主线发布。

### 6. 向上游提交 PR

1. 确认功能分支只包含目标主题改动，并检查范围内没有发布专用文件：

```bash
git log --oneline master..feat/<topic>
git diff --name-only master...feat/<topic>
```

2. 推送功能分支到个人 fork，并向 `graphif/project-graph` 的 `master` 创建 PR：

```bash
git push github feat/<topic>
```

3. PR 合并后，同步 `master` 并合并到 `lrss3-dev`，然后可删除已合并的功能分支。
4. 功能分支在提 PR 或合入 `lrss3-dev` 前不要合并 `lrss3-dev`；需要跟上官方更新时，合并 `master`。

## 禁止事项

- 禁止直接在 `master` 上开发或向官方分支 force push。
- 禁止把 `BRANCHING.md`、根 `README.md`、`CLIENT_ROADMAP.md`、`.local-plans/`、客户端发布版本号、仅发布使用的配置等带入功能分支或官方 PR。
- 禁止将 `lrss3-dev` 合并进功能分支，或把 `lrss3-dev` 整体提交给官方。
- 禁止在一个分支或一个提交中混合多个无关功能；拆分提交时按主题整理。
- 禁止手改 `app/src/locales/zh_TW.yml`；需要更新时执行 `pnpm --filter @graphif/project-graph sync-locales` 后提交生成结果。
- 禁止把无关的用户未提交改动纳入任何拆分提交或合并冲突处理。
