<p align="center">
  <img src="public/icon.svg" alt="Godot Safe Change MCP" width="96">
</p>

<h1 align="center">Godot Safe Change MCP</h1>

<p align="center">
  让 Agent 以可预览、可确认、可回滚的方式参与 Godot 开发。
</p>

<p align="center">
  <a href="https://github.com/LJH-snow/godot-safe-change-mcp/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/LJH-snow/godot-safe-change-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/LJH-snow/godot-safe-change-mcp/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.22.2-339933.svg?logo=node.js&logoColor=white" alt="Node.js 22.22.2 or newer"></a>
  <a href="https://godotengine.org/"><img src="https://img.shields.io/badge/Godot-4.x-478CBF.svg?logo=godot-engine&logoColor=white" alt="Godot 4.x"></a>
  <a href="https://m8ven.ai/mcp/ljh-snow/godot-safe-change-mcp"><img src="https://m8ven.ai/badge/mcp/ljh-snow/godot-safe-change-mcp" alt="M8ven Score"></a>
</p>

<p align="center"><a href="README.md">English</a> · 简体中文</p>

让 AI 在 Godot 中修改场景。先看差异，再确认写入。用游戏内操作验证结果，需要时恢复原文件。

[![Orbit Courier 实机演示，发现拼写错误、审查、保存、点击验证、回滚](docs/assets/orbit-courier.gif)](examples/orbit/README.md)

**12 秒实机演示** · 游戏截图来自 Godot，操作说明和指针为后期标注。源码版功能，测试副本按预设规则确认两份计划。

[运行小游戏](examples/orbit/README.md) · [安装](#quick-start) · [工具与示例](docs/WORKBENCH.md) · [验证记录](docs/ORBIT_REPORT.md)

<details><summary>查看 Inspector 和基础变更流程</summary>

<p align="center">
  <img src="docs/assets/mcp-inspector-tools.jpg" alt="MCP Inspector showing Godot Safe Change MCP tools" width="100%">
</p>

<p align="center"><sub>真实本地 MCP Inspector 工具面板；Godot EditorPlugin 连接后，工具会读取当前场景和编辑器状态。</sub></p>

<p align="center">
  <img src="docs/assets/mcp-safe-change-demo.gif" alt="Godot Safe Change MCP context, search, preview, confirm, apply, and rollback workflow" width="100%">
</p>

<p align="center"><sub>真实 starter fixture 工作流：context → search → preview → confirm → apply → rollback。</sub></p>

</details>

## 为什么使用它

- **面向意图，而不是任意 RPC**：Agent 请求的是创建、移动、实例化、修改属性、运行和验证等受限操作。
- **每次写入都有证据**：Preview Diff、expected revision、用户确认、operation ID、Godot UndoRedo 和 rollback report 串成完整记录。
- **适合多窗口协作**：项目 Lease、heartbeat、TTL 接管和稳定的 PROJECT_BUSY 防止两个 MCP 进程互相覆盖。
- **真实 Godot 验证**：GitHub Actions 在 Godot 4.5.1 与 4.7.2 上运行同一套 EditorPlugin fixture smoke。

## 源码版新增能力（尚未发布）

使用配套的服务端和完整插件目录。`preview_scene_change` 现可通过 `operations` 将 2–10 项内存场景修改合为一个计划。保存和文件写入单独确认。在 Godot 面板查看变更树，使用 `preview_ui_menu` 生成纵向菜单、`verify_ui_layout` 检查布局、`analyze_change_impact` 查找引用候选。`file_checkpoints` 支持跨会话恢复磁盘文件。

可选的 `SafePlaytest` 调试 Autoload 支持输入、断言、截图及诊断修复预览。详见[审查、运行测试和恢复示例](docs/VERIFIED_WORKFLOW.md)。

[查看 Godot 面板状态演示（示例数据，8 秒）](docs/assets/review-dock.gif)

## Quick Start

### 环境要求

- Node.js 22.22.2 或更新版本
- Godot 4.x 编辑器；CI 当前验证 4.5.1 与 4.7.2
- 一个支持 MCP 的 Agent 客户端

### 1. 安装并启动 MCP Server

~~~bash
git clone https://github.com/LJH-snow/godot-safe-change-mcp.git
cd godot-safe-change-mcp
npm ci
npm run build
npm run dev
~~~

开发服务器提供：

- MCP endpoint：<code>http://127.0.0.1:3000/mcp</code>
- Inspector：<code>http://127.0.0.1:3000/mcp/inspector</code>
- Godot bridge：默认 <code>http://127.0.0.1:8765</code>

如需更换桥接地址，设置 <code>GODOT_BRIDGE_URL</code>：

~~~bash
GODOT_BRIDGE_URL=http://127.0.0.1:8765 npm run dev
~~~

### 2. 安装 Godot 插件

把本仓库的 <code>godot-plugin</code> 复制到目标项目：

~~~text
your-godot-project/addons/godot-safe-change-bridge/
~~~

打开 Godot 后，在 Project → Project Settings → Plugins 中启用 **Godot Safe Change Bridge**。插件只监听 loopback 地址 <code>127.0.0.1:8765</code>，不会向公网暴露编辑器。

### 3. 连接 MCP 客户端

在客户端添加 Streamable HTTP MCP Server：

~~~text
http://127.0.0.1:3000/mcp
~~~

也可以直接运行已构建的入口：

~~~bash
npm run build
node bin/mcp-server.mjs
~~~

## 使用 Inspector

Inspector 是 mcp-use 提供的本地 MCP 调试界面。执行 <code>npm ci</code> 或 <code>npm install</code> 时，<code>mcp-use</code> 会将锁定版本的 <code>@mcp-use/inspector</code> 安装到 <code>node_modules</code>；之后每次启动不会重复下载。

按以下步骤使用：

1. 启动 Godot 编辑器并启用 Godot Safe Change Bridge。
2. 在项目根目录运行 <code>npm run dev</code>；它会启动开发服务器并加载 Inspector。
3. 打开 <code>http://127.0.0.1:3000/mcp/inspector</code>，如果浏览器没有自动打开就手动访问。
4. 在 **Tools** 中先调用 <code>editor_context</code>，确认当前场景、完整节点树和连接状态。
5. 用 <code>search_project</code> 或 <code>find_references</code> 验证只读搜索。
6. 测试写入时严格执行 <code>preview_scene_change</code> → <code>confirm_scene_change</code> → <code>apply_scene_change</code> → <code>rollback_scene_change</code>。
7. 用 <code>operation_history</code>、<code>task_status</code> 和 <code>task_timeline</code> 查看审计、Lease 和恢复证据；用 <code>list_applied_plans</code> 查看仍在栈中的已应用计划，以及当前哪个计划可以回滚。

调试时可以禁止自动打开浏览器，或完全关闭 Inspector：

~~~bash
npm run dev -- --no-open
npm run dev -- --no-inspector
~~~

Inspector 只用于本地开发、手工验收和演示；CI 和生产入口不依赖它。默认只绑定 <code>127.0.0.1</code>，不要用公开地址运行开发 Inspector，也不要在工具表单中输入敏感凭据。

## 第一次尝试

连接成功后，可以从只读操作开始：

~~~text
读取当前 Godot 编辑器上下文和完整场景树。
搜索项目中所有与 Player 或 PackedScene 相关的节点、脚本和资源。
查找哪些场景或脚本引用了 res://scripts/player.gd。
~~~

一个完整的安全写入流程如下：

1. 调用 <code>preview_scene_change</code> 生成计划和 Diff。
2. 检查 target、NodePath、属性变化和 expected revision。
3. 调用 <code>confirm_scene_change</code> 明确确认。
4. 调用 <code>apply_scene_change</code>，由插件通过 Godot UndoRedo 执行。
5. 调用 <code>run_current_scene</code>、<code>verify_scene_state</code> 或 <code>verify_diagnostics</code> 收集证据。
6. 需要撤销时调用 <code>rollback_scene_change</code>；revision 不一致时系统会拒绝覆盖用户修改。
7. 变更验证通过后调用 <code>accept_scene_change</code> 定稿。

已应用的计划会入栈，多步修改（创建节点 → 设置属性 → 挂载脚本）可以逐个计划 apply，不必先撤销前一步。Rollback 按后进先出执行：只能撤销最近一次应用的计划，较新的计划撤销后较旧的计划才重新可撤销。<code>accept_scene_change</code> 会把指定计划及所有更早的已应用计划定稿，并释放编辑器中的回滚状态；更新的计划仍可撤销。每个项目最多保留 20 个已应用但未 accept 的计划。计划与已应用栈持久化在 MCP 状态目录（<code>GODOT_SAFE_CHANGE_STATE_DIR</code>，默认 <code>~/.godot-safe-change-mcp</code>），MCP 服务重启后已确认、已应用的计划仍然有效；但 rollback 仍需同一个编辑器会话，因为 Godot UndoRedo 历史保存在编辑器中。场景类操作只修改编辑器内存中的场景；<code>scene.save</code> 经同样的预览和确认把当前打开的场景写入它的 <code>.tscn</code>，回滚时只要文件自保存后未被改动，就恢复保存前的原始字节。编辑器重启后，对此前计划的 rollback 会返回 <code>EDITOR_SESSION_ENDED</code>，不会改动项目；此时可以用 <code>accept_scene_change</code> 定稿，或预览一个新计划来撤销它。过期的计划记录会自动清理：已 accept 或已回滚的计划保留 <code>GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS</code> 天（默认 7 天），未应用的预览和确认保留其 4 倍时间，已应用的计划及仍在已应用栈中的计划永不清理；设为 <code>0</code> 可关闭清理。

## 工作流

~~~mermaid
flowchart LR
    A[Agent / MCP Client] --> B[Godot Safe Change MCP]
    B --> C[Read context and search]
    C --> D[Preview + Diff]
    D --> E[User confirmation]
    E --> F[Task lease + revision guard]
    F --> G[Loopback EditorPlugin]
    G --> H[Godot UndoRedo / bounded file change]
    H --> I[Run scene and collect diagnostics]
    I --> J[Verify state or diagnostics]
    J --> K[Rollback or continue]
    K --> F
~~~

## 能力地图

| 领域 | 能力 | 说明 |
| --- | --- | --- |
| 连接与引用 | `project_doctor`, `project_dependencies`, `analyze_change_impact`, `preview_safe_rename` | 配置建议、字面引用与叶节点重命名预览 |
| 操作与恢复 | `preview_ui_menu`, `sync_editor_review`, `file_checkpoints`, `create_checkpoint`, `list_checkpoints`, `compare_checkpoint`, `preview_restore_checkpoint`, `delete_checkpoint` | 菜单、面板决策、文件恢复 |
| 视觉与试玩 | `verify_ui_layout`, `capture_editor_viewport`, `compare_screenshots`, `run_playtest`, `verify_feature` | 控件边界、输入、截图、帧耗时 |
| 修复与任务 | `diagnose_failure`, `preview_fix`, `run_repair_loop`, `plan_feature`, `list_tasks`, `generate_task_report` | 分步确认、重试限制、任务进度 |
| 项目理解 | <code>project_overview</code>、<code>search_project</code>、<code>find_references</code> | 搜索场景、节点、脚本、资源、信号、输入和反向引用；编辑器离线时使用本地只读索引。 |
| 编辑器上下文 | <code>editor_context</code> | 返回完整当前场景树（含节点分组）、选中节点安全属性、打开资源、运行状态和诊断。 |
| 场景结构 | create、delete、reparent、rename、duplicate、reorder、instantiate、connect/disconnect signal、add/remove group | 所有 NodePath、名称、父子关系、实例源路径、兄弟索引、signal/method 和分组名都经过边界校验；连接、断开和分组变更通过 Godot UndoRedo apply/rollback。 |
| 场景内容 | <code>scene.set_property</code>、<code>scene.attach_script</code>、<code>scene.detach_script</code>、<code>scene.set_unique_name</code> | 仅开放 visible、position、rotation_degrees、scale、size、text、color，以及项目内现有 GDScript 的挂载/卸载和场景唯一名 %Name 暴露。 |
| 文件/设置 | <code>scene.save</code>、resource reference、input action、script 创建与区间、autoload 注册、<code>project.setting.set</code> | 使用文件或 project.godot 完整字节 revision guard、独立磁盘读回、原子写入、按原始字节恢复，并在验证后支持受保护 rollback。 |
| 运行诊断 | <code>run_current_scene</code>、<code>run_scene</code> | 返回 run ID、状态、输出、warning、error、source、line 和 NodePath。 |
| 多步骤任务 | create/get/advance/pause/resume/cancel | 支持 verify_scene_state、verify_resource_state、verify_script_state、verify_diagnostics、诊断修复预览和 step-level operation ID。 |
| 变更栈 | <code>list_applied_plans</code>、<code>accept_scene_change</code>、<code>rollback_scene_change</code> | 每个项目最多 20 个入栈的已应用计划，后进先出 rollback，accept 定稿，计划跨 MCP 重启持久化。 |
| 并发恢复 | acquire/renew/release task lease、<code>task_status</code>、<code>task_timeline</code> | Lease 持有期间 heartbeat 续租；进程崩溃后按 TTL 接管，并保留审计时间线。 |

## 安全模型

### 写操作生命周期

~~~text
preview → confirm → lease/revision check → apply → verify → rollback (when needed)
~~~

### 明确禁止

- 任意 Agent 生成的 GDScript 执行
- shell、Python worker 或任意系统命令执行
- 任意 Godot RPC、方法名或对象反射
- 不受限制的文件系统写入
- 绕过 preview、confirm、revision、lease 或 rollback 的写入

这里记录的是受限实现和已有证据范围，不是完整的安全审计结论。

### 项目设置边界

`project.setting.set` 刻意不是通用 ProjectSettings setter，只允许三个 key：`application/run/main_scene`（必须是项目内已存在的 `res://` `.tscn`，或由 Godot `ResourceUID` registry 解析到该场景的 `uid://` 引用）、`display/window/size/viewport_width` 和 `display/window/size/viewport_height`（只能是 1..16384 的整数）。用户提供的主场景 path 或 uid 会按原始形式持久化，snapshot 也会原样返回。严格的 `settingKey`/`value` 对象会拒绝未知 key、额外字段、遍历路径、小数、非有限数值和不存在的场景。这是项目级生命周期：project.setting.set 的 preview、confirm、apply、rollback 不要求当前场景存在；`/v1/project-settings/read` 对未配置的 main scene 返回 `exists: false`、`value: null`。

revision 来自完整 `project.godot` 文件字节，并在 preview、confirm、apply、rollback 逐阶段检查。Godot 通过 `ProjectSettings.save()` 持久化，但桥接层另行从磁盘用 `ConfigFile` 读取并校验 typed value，内存中的 ProjectSettings 值不能单独视为成功读回。apply/rollback 都保存原始字节和尝试写入的字节；保存或读回失败时，通过临时文件加原子 rename 恢复原始字节，并再次核对字节和 revision。恢复失败会返回结构化的 `recoveryRequired: true` 和 `phase`（例如 `save`、`verify`、`rollback`、`rollback-verify`）；存在待恢复状态时，新的 project.setting.set apply 会被阻止，直到恢复完成。用户外部编辑会使 rollback 返回 <code>REVISION_CONFLICT</code>，保留当前文件，不覆盖用户内容。

### 并发行为

同一项目的短期 apply/rollback lease 和跨步骤 task lease 都存放在用户状态目录，不写入 Godot 项目。另一个窗口持有有效 lease 时，操作稳定返回 <code>PROJECT_BUSY</code>；owner 进程崩溃后，其他窗口只能在 TTL 到期后接管。

## 测试与 CI

本地质量门禁：

~~~bash
npm test
npm run typecheck
npm run build
npm run package:check
npm run release:check
git diff --check
~~~

本地有 Godot 编辑器时运行真实 bridge smoke：

~~~bash
GODOT_BIN=/path/to/Godot node tests/godot-runtime-smoke.mjs
~~~

GitHub Actions 对每个推送运行四个 job：

- <code>check</code>：Node.js typecheck、回归测试和 build
- <code>npm package boundary</code>：验证实际发布 tarball 不包含源码、测试和内部文档
- <code>Godot 4.5.1 runtime</code>：真实 EditorPlugin fixture smoke
- <code>Godot 4.7.2 runtime</code>：同一 fixture 的第二版本验证

Smoke 覆盖 search、context、场景属性/结构/实例化/脚本 apply-rollback、资源和输入设置、受限 project.setting.set 的持久化/读回/rollback 与外部编辑冲突保护、diagnostics、task lease、双 MCP 进程并发和 TTL 接管。项目设置证据还覆盖三个 key 的白名单、无当前场景时的项目级操作、未配置 main scene 的 snapshot、完整文件 revision 和恢复状态；这些内容不是完整的安全审计。

## 开发者入口

~~~bash
npm ci
npm run dev          # Inspector + MCP endpoint
npm run typecheck
npm test
npm run build
npm run package:check
npm run release:check
~~~

推荐先阅读：

- [贡献指南](CONTRIBUTING.md)
- [贡献任务清单](docs/CONTRIBUTOR_TASKS.md)
- [行为准则](CODE_OF_CONDUCT.md)
- [安全策略](SECURITY.md)
- [隐私政策](PRIVACY.md)
- [增长与社区采用计划](docs/GROWTH.md)
- [长期采用路线图](docs/ROADMAP.md)
- [Agent 示例](docs/EXAMPLES.md)
- [客户端配置](docs/CLIENTS.md)
- [验证证据索引](docs/SMOKE_EVIDENCE.md)
- [反馈指南](docs/FEEDBACK.md)
- [常见问题](docs/FAQ.md)
- [60 秒演示脚本](docs/DEMO.md)
- [社区发布文案](docs/ANNOUNCEMENTS.md)
- [Starter fixture](examples/starter/README.md)
- [更新记录](CHANGELOG.md)
- [发布清单](docs/RELEASE.md)
- [测试边界与 Godot 手工验收](tests/README.md)
- [完整产品计划](docs/PLAN.md)
- [Godot 插件说明](godot-plugin/README.md)
- [英文 README](README.md)

## License

[MIT](LICENSE)
