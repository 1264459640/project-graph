---
name: canvas-assistant
description: 以画布助手身份读取或编辑 Project Graph 画布，包括通过独立助手账号加入协作房间、等待房主批准编辑、用 PenStroke 画笔绘制图形以及批量创建思维导图。
---

# 画布助手

用于让 Agent 通过命令接口操作 Project Graph 画布；支持本地 `.prg` 工程和独立加入协作房间。协作编辑必须遵守权限、锁和同步确认流程，不能覆盖他人正在编辑的内容。

## 接入方式

### 1. 协作房间（独立助手账号）

命令统一使用：

```bash
pnpm assistant -- <command> [options]
```

首次使用先注册或登录助手账号（token 只保存在本机 `~/.project-graph-assistant/session.json`，不要打印到日志或提交仓库）：

```bash
pnpm assistant -- auth register \
  --api http://192.168.0.36:3010 \
  --collab http://192.168.0.36:3100 \
  --email assistant@example.com \
  --password '<strong-password>' \
  --name 画布助手
# 或已注册账号
pnpm assistant -- auth login --api http://192.168.0.36:3010 --email assistant@example.com --password '<password>'
```

加入房间并申请编辑权限：

```bash
pnpm assistant -- join --room r-gzxph3 --request-edit
```

- 房间新成员在 `editPolicy=request` 时默认是 `viewer`；`join --request-edit` 会自动提交编辑申请。
- 房主在客户端协作窗口批准后，助手才变为 `editor`。
- 编辑前必须确认其他协作者已在线且助手已有编辑权限：

```bash
pnpm assistant -- wait --room r-gzxph3 --other-online --require-editor --timeout 600000
```

查看当前状态（含版本、角色、在线成员、锁、对象数量与范围）：

```bash
pnpm assistant -- state --room r-gzxph3
```

常用编辑命令：

```bash
# 画笔表情包（top-left / top-right / bottom-left / bottom-right，或用 --center x,y 指定位置）
pnpm assistant -- draw --room r-gzxph3 --preset tongue --corner top-left --size 180
pnpm assistant -- draw --room r-gzxph3 --preset tongue --center 0,0 --size 180

# 从 JSON 笔迹文件绘制
pnpm assistant -- draw --room r-gzxph3 --file strokes.json

# 根据树 JSON 创建思维导图
pnpm assistant -- mindmap --room r-gzxph3 --file mindmap.json

# 一条 WS 会话内按脚本执行（推荐用于需要等待用户在线/批处理的场景）
pnpm assistant -- run --room r-gzxph3 --file script.json --wait-other --require-editor
```

脚本示例 `script.json`：

```json
{
  "waitForOthers": true,
  "requireEditor": true,
  "timeoutMs": 600000,
  "holdMs": 5000,
  "steps": [
    { "type": "drawEmoji", "preset": "tongue", "corner": "top-left", "size": 180 },
    {
      "type": "mindmap",
      "root": {
        "id": "root",
        "text": "肿瘤早筛 AI 技术路线",
        "children": [
          {
            "id": "data",
            "text": "多组学数据采集",
            "children": [{ "id": "biomarker", "text": "生物标志物与影像组学" }]
          },
          { "id": "model", "text": "算法模型", "children": [{ "id": "fusion", "text": "多模态融合与可解释性" }] }
        ]
      },
      "anchor": [1400, -400],
      "extraEdges": [{ "from": "biomarker", "to": "model", "text": "特征输入" }]
    },
    { "type": "chat", "text": "助手已完成画笔图与思维导图" }
  ]
}
```

### 2. 本地文件工程（桌面 Open/Closed 模式）

已打开 `.prg` 文件时，既可用现有内置工具入口（`pnpm cli -- tool invoke ... --project <path>`），也可通过 AI 聊天使用内置工具。协作房间使用的独立助手 CLI 不依赖桌面工程路径，适合在另一个进程中同时在线编辑。

## 画图流程（PenStroke）

1. 坐标使用世界坐标；先读取 `state` 获取舞台 `bounds`，用 `computeCornerAnchor` 或 `draw --corner` 避开已有内容。画布内容跨度很大时角落可能落在当前视野外，可改用 `--center x,y` 放到目标区域附近。
2. `PenStroke` 由 `PenStrokeSegment { location, pressure }` 数组和 `color { r,g,b,a }` 构成；渲染线宽约为 `pressure * 5 * cameraScale`。`draw --width` / 每条笔画 `width` 会换算为 `pressure = width / 5`。
3. 默认墨色使用 `alpha = 0`（渲染时改用当前主题描边色），不要在未指定颜色时写死深色，否则深色主题下会几乎看不见；需要指定颜色时再显式传入 `rgba`。
4. 圆、弧、嘴等曲线要按弧长密集采样（建议间距 ≤ 线宽/3），渲染器会用相邻中点做二次曲线平滑；每条笔画至少两个点。
5. 预览/验证：`draw` 返回新增 `strokes` 的 `uuid` 和点数；如需回读，调用 `state` 或 `mindmap` 结果检查 `objectCount`/`bounds`。

表情包示例要点：一个闭合圆脸、左右眼小圆、下弧微笑、吐舌（红色椭圆+中线）、两颊腮红；可通过 `drawEmoji` 一次批量创建，只提交一次 `op`。

## 思维导图流程

1. 确定树结构：根节点 → 一级分支（4~5 个）→ 二级子节点；节点可带 `id`、`text`、`color`、`fontScaleLevel`、`edgeText`。
2. `mindmap` 会自动完成层级列布局：根节点在左，子节点依次向右展开，同层纵向排布；默认使用浅蓝/浅绿/浅黄层级底色。可通过 `anchor` 自定义左上角起点、`columnGap`/`rowGap` 调整间距。
3. 需要表达跨分支关系时，用 `extraEdges: [{ from, to, text }]` 引用节点 `id`，会在层级连线后追加 `LineEdge`。`additional` 边只能在节点 id 唯一时使用。
4. 先创建层级节点与主边，再添加交叉关系；结果返回 `nodes`、`edges`、`bounds`，可据此做二次编辑。

医学科技术路线示例分支：`中心主题 -> 临床需求/早筛场景 -> 数据采集与生物标志物 -> 算法与多模态模型 -> 诊断设备/筛查流程 -> 临床验证与真实世界研究 -> 伦理监管与落地`，每支再展开 1~2 个技术要点。

## 协作操作流程（必须遵守）

1. **等待用户**：先确认 `presences` 中存在其他在线会话（用户已进入房间），再开始任何写操作。
2. **权限**：确认 `you.role` 为 `editor` 或 `owner`；`viewer` 只能读取，需房主批准编辑申请。
3. **锁与冲突**：读取 `state.locks`，不要修改被其他会话锁定/选中的既有对象；新建对象优先使用空闲区域。发送 `op` 后等待服务器回包确认版本递增；遇到 `conflict` 自动基于最新 `serverVersion` 重试新对象批次，遇到 `locked` 应停止并提示用户释放选择。
4. **批量提交**：一次 `draw`/`mindmap` 调用内部只提交一个 `op`，减少同步次数；提交完成后检查返回的对象数量与版本。
5. **同步验证**：`run` 保持一条 WebSocket 连接；每步结束等待 `op` 确认，最终输出 `summary` 与步骤结果，可用 `state` 复核。

## 常见错误

- `缺少助手登录 token`：先执行 `pnpm assistant -- auth login`，或通过 `PG_ASSISTANT_TOKEN`/`--token` 提供。
- `当前助手权限为只读`：请房主在协作窗口批准编辑申请，再执行 `wait --require-editor`。
- `等待超时：其他协作者上线`：确认用户客户端已登录并加入正确房间（房间号/邀请码一致）。
- `协作编辑被拒绝：元素正被 X 编辑`：等待对方释放选择/锁后重试，不要强行覆盖。
- 笔迹不显示：确保每条笔画至少两个点，压力/线宽大于 0；默认墨色应保留 `alpha = 0` 跟随主题，固定颜色时注意与当前主题背景的对比度及当前缩放级别。
