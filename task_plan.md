# Godot Safe Change MCP 垂直链路计划

## 目标

在保持 TypeScript MCP Server + GDScript Godot EditorPlugin 分层、禁止任意 GDScript/shell/Python 的前提下，打通并加固第一条可验证链路：

> 读取编辑器上下文 → 本地桥接 → 生成并预览受限场景/节点变更 → 经 Godot UndoRedo 应用 → 运行当前场景 → 返回诊断结果

## 验收标准

- MCP Server 能通过本地桥接读取项目、当前场景、选中节点、运行状态和诊断信息。
- Agent 可以为一个明确的场景/节点操作生成稳定的、可审查的预览计划。
- 未确认或 revision 过期时不能应用变更。
- 已确认的场景/节点变更只能由 GDScript EditorPlugin 通过 Godot `UndoRedo` 应用。
- MCP Server 能请求运行当前场景，并返回结构化运行状态、输出、错误和警告。
- 桥接断开、输入越界、revision 冲突和 Godot 操作失败均返回稳定错误码。
- `npm run typecheck`、`npm run build` 和新增的自动化契约/应用测试通过。
- 至少有一个可运行的 Godot fixture 或明确的手工验收脚本，证明预览 → 确认 → UndoRedo 应用 → 运行诊断链路。

## 范围与非目标

- 本阶段只支持一个最小场景/节点变更类型，优先“在当前场景根节点下创建一个受允许类型的子节点并设置有限属性”。
- 不提供任意文件写入、任意 GDScript 执行、shell 执行、Python worker、任意 Godot RPC 或不受限的对象反射。
- 不扩展到批量变更、资源导入、脚本修改、项目设置修改或复杂任务持久化。

## 实施阶段

### Phase 1 — 契约和现状基线

状态：`complete`

- [x] 检查现有 MCP 入口、领域契约、桥接适配器、工具、资源和插件代码。
- [x] 确定 HTTP 本地桥接协议、请求/响应 envelope、错误码和 revision 语义。
- [x] 补契约测试和 fake bridge 测试，证明关键行为当前失败并完成回归。

### Phase 2 — 只读编辑器上下文

状态：`complete`

- [x] GDScript EditorPlugin 启动受限本地 HTTP 服务并返回上下文。
- [x] TypeScript bridge adapter 连接、超时、解析和错误映射。
- [x] MCP 暴露上下文查询工具/资源。

### Phase 3 — 变更预览与确认

状态：`complete`

- [x] 定义受限节点创建、属性、脚本、资源、输入动作和脚本范围操作，以及稳定计划 ID、expected revision 和 diff。
- [x] MCP 生成 preview，不产生副作用。
- [x] MCP 单独确认计划，拒绝过期或不匹配的确认。

### Phase 4 — UndoRedo 应用与运行诊断

状态：`complete`

- [x] 插件只接受受限领域操作，并通过 `UndoRedo` 提交场景变更。
- [x] MCP 请求运行当前场景或指定场景并收集状态、输出、错误和警告。
- [x] 返回 change report、scene/file revision 和诊断证据。

### Phase 5 — 集成验证和文档

状态：`complete`

- [x] 补齐 Godot fixture、真实 runtime smoke 和手工验收入口。
- [x] 运行 typecheck、build、57 项自动化测试、diff 检查和真实 Godot smoke。
- [x] 更新 README、插件安全边界、进度记录和测试边界。

## 决策记录

- 本地桥接首版采用 `127.0.0.1` HTTP；MCP Server 不直接操作 Godot 内部对象。
- 协议保持语言无关；TypeScript 负责 MCP/编排，GDScript 负责编辑器状态、UndoRedo 和运行控制。
- 写操作采用 `preview` 与 `apply` 分离，apply 必须携带用户确认和 `expectedRevision`。

## 错误记录

| 错误 | 尝试 | 处理 |
|---|---:|---|
| 测试补丁首次 JavaScript 字符串未转义 | 1 | 改用原始补丁字符串；本次失败没有写入文件。 |
| npm test 首次运行缺少待实现契约 | 1 | 红灯符合预期；补充领域类型、协调器和 HTTP 桥接实现。 |
| godot-bridge 重写补丁同时删除和新增同一路径 | 1 | 拆成独立的删除与新增补丁。 |
| 计划更新补丁上下文不匹配 | 1 | 拆成多个最小补丁，按当前文件内容更新。 |
| npm test 当前唯一失败是插件仍为占位实现 | 1 | 保留该红灯作为 GDScript 插件实现的验收驱动。 |
| 插件边界测试正则转义导致 TypeScript 解析失败 | 1 | 修正正则为普通路径匹配；测试随后全绿。 |
| mcp-use 资源检索正则未闭合 | 1 | 改用直接读取声明文件；不影响实现。 |
| 运行测试首次只返回 running 状态 | 1 | 先补红灯，再加入 run/status 轮询直到终态或超时。 |
| npx mcp-use client 安装可选客户端被 EALLOWSCRIPTS 拦截 | 1 | 不放宽脚本权限；改用公开 MCP HTTP 端点发送标准 JSON-RPC 验证。 |
| 直接 JSON-RPC 探测命令两次因 shell/JavaScript 字符串截断未发送 | 2 | 改用分开的 heredoc 单请求；随后 initialize、tools/list、resources/list 和 resources/read 均成功。 |
| GDScript 字节缓冲补丁重复声明同一路径 | 1 | 合并为单个文件更新后成功应用。 |
| Godot headless 首次使用 quit-after 30 导致编辑器在 30 帧后退出 | 1 | 改用 quit-after 0 保持编辑器运行；真实链路随后通过。 |
| 内联 MCP SSE 测试解析器把换行转义成字面量 | 1 | 改用按 data 行匹配的解析；端到端工具调用通过。 |
| fixture 场景首次运行没有退出条件 | 1 | 增加 0.5 秒后退出，确保能验证 stopped 和诊断结果。 |
| 技能路径误拼为 `.../skills/r0/...` | 1 | 根据技能根路径修正为 `.../skills/xdt-agents/...`；不重复使用错误路径。 |
| `mcp-apps-builder` 的 Cindy 根路径不存在 | 1 | 使用项目内 `.agents/skills/mcp-apps-builder/SKILL.md`；该项目技能提供本仓库专用约束。 |
| `apply_patch` 首次补丁缺少空行前缀 | 1 | 修正补丁格式后重新提交；本次失败没有写入文件。 |
| `rg` 依赖声明检索正则未闭合 | 1 | 改用不含括号的简单模式；基线 typecheck 仍已通过。 |
| `verify_scene_state` 红灯导致 task kind、错误码和结构化 details 的 TypeScript 检查失败 | 1 | 符合预期；在实现中添加对应契约和失败证据类型。 |
| `expectedProperties.default([])` 让 Zod 推断的 task 输入类型变成必填 | 1 | task step 输入改为 optional，持久化 TaskStepState 保留空数组默认值；非法 assertion 用 schema safeParse 验证。 |
| TaskCoordinator 多段补丁因错误处理上下文不匹配而失败 | 1 | 重读文件当前状态后拆为更小补丁应用。 |
| scene verification 文档补丁把任务阶段行定位到错误文件 | 1 | 该行在 task_plan.md；按实际文档位置拆分更新。 |
| `verify_diagnostics` 测试红灯因 task union 尚未包含新 step kind | 1 | 符合预期；新增诊断验收契约并实现前序 run step 校验。 |
| 重复 run stepId 未被诊断引用校验发现 | 1 | 要求 runStepId 唯一匹配一个前序 run step，并在执行时再次检查持久化 task state。 |
| TaskCoordinator repair 方法补丁部分落盘形成重复定义 | 1 | 检查当前 diff 后移除重复实现，只保留一组唯一引用校验方法。 |
| task repair smoke 大补丁的后续上下文未匹配 | 1 | 重读当前 fixture 流程后确认补丁已有部分写入，只保留已落盘测试并补齐缺项。 |
| task repair preview 首次未接受 step 级 repairHint | 1 | 仅允许 schema 验证的 scene.create_node hint；缺少 hint 时显式失败。 |
| GitHub CI heartbeat test exposed ENOENT while renaming a shared task temp file | 1 | Reproduced with parallel FileTaskStore saves; serialized same-target writes and added unique temp paths. |
| Local npm package consumer was blocked by EALLOWSCRIPTS | 1 | Package smoke uses real npm install when permitted and tarball extraction with source dependency resolution as a safe local fallback. |
| GitHub package job failed because npm prepare logs preceded pack JSON | 1 | Parse the final JSON array from npm pack output while retaining real install in CI and local fallback behavior. |
| Package manifest parser selected a nested files array | 1 | Match the outer manifest prefix instead of the last array start. |

## 本轮状态

- Phase 1：契约、错误码、fake bridge 和回归测试已完成。
- Phase 2：TypeScript HTTP bridge、MCP 上下文工具和 GDScript context 路由已实现并通过 Godot 4.7.2 runtime 验证。
- Phase 3：受限节点、属性、脚本、资源、输入动作和脚本范围操作的 preview、confirm、expected revision 和 apply 状态机已完成。
- Phase 4：UndoRedo 应用、文件/项目设置 revision guard、场景运行和诊断轮询已完成。
- Phase 5：自动化、MCP HTTP 端点、文档和 Godot fixture 已完成；当前 57/57 测试通过，本地真实端到端验收通过。
- 远程 GitHub Actions 的 Xvfb 修复后首次运行仍待确认；本轮不自动 commit/push。

## Phase 6 — 受限回滚

状态：complete

- [x] 为已应用计划生成可验证的 rollback 输入和报告。
- [x] 只有 planId 已应用且当前 revision 未变化时，才允许插件调用 Godot UndoRedo.undo。
- [x] 增加 MCP rollback 工具、fake bridge/HTTP/fixture 测试和文档。

## Phase 7 — 搜索与场景上下文

状态：complete

- [x] 增加只读 project index，搜索场景、节点、脚本、资源、signal 和 input。
- [x] 增加 MCP search_project 工具和 editor bridge 搜索路由。
- [x] 返回完整当前场景树、选中节点和有限安全属性。
- [x] 通过 Godot 4.7.2 runtime 验证 node、script、scene、resource 搜索。

## Phase 8 — 诊断关联与操作审计

状态：complete

- [x] 将诊断关联到节点路径、脚本行和最近变更。
- [x] 为 preview、confirm、apply、rollback、run 生成 operation ID 和审计记录。
- [x] 支持查询最近操作及其验证证据。

## Phase 9 — 安全脚本修改

状态：complete

- [x] 增加只读 script.replace_range preview、文件 revision 和行级 diff。
- [x] 通过临时文件和原子替换 apply 脚本修改。
- [x] 为脚本修改增加 revision 守卫、回滚报告和真实 Godot fixture 验收。

## Phase 10 — 持久化任务审计

状态：complete

- [x] 使用用户状态目录的 JSONL 事件文件持久化 operation audit，不写入 Godot 项目。
- [x] 跨 coordinator/store 实例恢复最新操作状态。
- [x] 保留重启前未完成的 running 操作，供后续任务恢复与异常提示使用。

## Phase 11 — 多窗口项目租约

状态：complete

- [x] 通过独占文件创建实现跨进程项目 lease。
- [x] apply/rollback 自动获取短租约，支持显式 leaseId 校验和过期回收。
- [x] 并发 owner、过期 lease 和任务恢复测试通过。
- [x] 支持 acquire_task_lease、renew_task_lease、release_task_lease 和 task_status。
- [x] 任务步骤可复用显式 leaseId，lease owner、expiresAt 和 recoverable 状态持久化可见。
- [x] 显式任务 lease 在持有期间按 TTL/3 自动 heartbeat 续租，并记录 acquire、renew、release、reclaim timeline 事件。
- [x] heartbeat 续租失败自动暂停任务并保留可恢复状态；接管事件记录 previousOwnerId、ownerId 和到期/丢失/替换原因。
- [x] 原 owner 在 lease 仍有效时可恢复同一 lease 并记录 lease_recovered；本地缓存 lease 到期时也会正确回收。

## Phase 11 — 多步骤开发任务

状态：complete

- [x] 增加受限任务状态机：active/paused/completed/failed/cancelled，步骤支持 apply_plan、rollback_plan、run_current_scene、run_scene、verify_scene_state、verify_diagnostics 和确认门控的 diagnostic-repair preview/apply。
- [x] 任务状态以 JSON 文件持久化到 `<projectRoot>/.godot-safe-change/tasks/`，重启后可查询与继续；崩溃遗留的 running 步骤可重试。
- [x] 支持 pause/resume/cancel 和失败重试（每步最多 3 次），所有步骤复用既有 preview/confirm/apply/rollback/run 守卫与审计。
- [x] 新增 create/get/advance/pause/resume/cancel 六个 MCP 工具与契约测试。
- [x] 每个 task step 生成 operationId，并持久化 running/succeeded/failed timeline 事件。
- [x] 只读 `task_timeline` 支持按 stepId、operationId、事件类型和时间范围筛选执行证据。
- [x] 重启接管时把遗留 running operation 标为 step_interrupted，再以新 operationId 重试；同一 coordinator 并发 advance 返回 PROJECT_BUSY。
- [x] 真实 MCP + Godot 4.7.2 验收通过：UndoRedo apply、fixture 运行诊断、pause/resume/cancel 状态机与重启后磁盘恢复。

## Phase 12 — 运行指定场景

状态：complete

- [x] 新增 `run_scene` 契约、MCP 工具、ChangeCoordinator 用例和 `/v1/run/scene` HTTP bridge 路由。
- [x] 通过 `EditorInterface.play_custom_scene` 运行经过 `res://`、`.tscn` 和路径遍历校验的指定场景。
- [x] 任务步骤支持 `run_scene`，并保存 scenePath 与 timeoutMs；旧任务状态可由 schema 默认字段恢复。
- [x] 自动化测试 57/57、typecheck、build 已通过。
- [x] 真实 MCP + Godot 4.7.2 验收通过：`run_scene` 返回 stopped、指定 scenePath 和 fixture 输出；非法路径在工具层拒绝；任务中的 run_scene 步骤完成。

## Phase 13 — Godot headless CI

状态：complete

- [x] 增加固定 Godot 4.7.2 的 GitHub Actions runtime job 和临时 fixture smoke harness。
- [x] smoke 覆盖 search、context、scene apply/rollback、script apply/rollback、diagnostics 和 operation history。
- [x] smoke 额外覆盖输入动作的 ProjectSettings 持久化 apply/rollback；Linux runtime 使用 `xvfb-run` 为运行中的场景子进程提供显示服务。
- [x] 在远程 GitHub Actions run `36741526625` 确认 Linux headless fixture、Godot smoke 和日志 artifact 均通过。
- [x] Godot 4.5.1/4.7.2 Linux smoke 与独立日志 artifact 均通过；远程 Actions run `36802723876` 的 check 和两个 Godot runtime jobs 全绿。

## Phase 14 — 更多安全 Godot 操作

状态：complete

- [x] 增加受限 scene.set_property，覆盖 visible、position、rotation_degrees、scale、size、text、color，并通过 UndoRedo apply/rollback smoke。
- [x] 增加输入动作按键添加/移除的 preview/apply/rollback，使用 project.godot revision guard、重复/歧义键校验和回滚验证。
- [x] 增加资源引用 snapshot/preview diff、revision guard、原子 apply 和 rollback。
- [x] 增加挂载已有脚本的 preview/apply/rollback。
- [x] 增加 scene.instantiate_scene：校验项目内 `.tscn`、父节点和名称冲突，绑定源场景 revision，并通过 UndoRedo apply/rollback。
- [x] 增加 scene.connect_signal preview/apply/rollback：读取当前场景 signal/method/connection 快照，拒绝无信号、无方法、重复连接和不安全 NodePath，并通过 Godot UndoRedo 连接/断开。

## Phase 15 — task-level scene verification

状态：`complete`

- [x] 新增只读 `verify_scene_state` task step，验证一个安全 NodePath 是否存在，并可断言有限白名单属性。
- [x] 成功结果保存 revision、实际节点属性和 task step operationId 作为证据。
- [x] 验证失败时 task step 标记 failed，返回稳定错误码与结构化 mismatch 证据。
- [x] 增加契约/TaskCoordinator 单元测试和真实 Godot smoke；确认不执行脚本、不写项目。

## Phase 16 — task-level diagnostics verification

状态：`complete`

- [x] 新增 `verify_diagnostics` step，显式引用前序 run_current_scene/run_scene 结果。
- [x] 按 maxErrors/maxWarnings 和 stopped 状态验证运行结果，返回 counts、runId 和诊断证据。
- [x] 无前序 run、失败状态或阈值超限时让 task step 失败并记录 TASK_VERIFICATION_FAILED。
- [x] 增加单元测试、真实 Godot MCP smoke 和文档，并确认不执行脚本、不写项目。

## Phase 17 — task-level diagnostic repair preview

状态：`complete`

- [x] 从前序 run 的诊断和诊断内或 task step 提供的 allowlisted repairHint 生成受限预览计划，并在 task timeline 关联 run ID、diagnostic 和 plan。
- [x] 预览后暂停任务等待审查；apply step 只能引用本任务的修复预览且不能代替用户确认。
- [x] 用户通过既有 confirm 工具确认后，任务可应用修复、重跑并重新验证 diagnostics。
- [x] 增加单测和真实 Godot task smoke，确认没有任意代码执行或未确认写入。

## Phase 18 — concurrent task-store persistence

状态：`complete`

- [x] Reproduce concurrent heartbeat/state saves for one task and preserve last-write ordering.
- [x] Serialize same-target atomic saves and use unique temporary paths with cleanup.
- [x] Verify the full test suite, typecheck/build and Godot runtime smoke before pushing.

## Phase 19 — release package boundary

状态：`complete`

- [x] 增加 `npm run package:check`，验证 tarball 元数据、发布入口、MCP bundle 和 Godot 插件文件。
- [x] package smoke 拒绝 tests、src、.agents 和计划/进度文件进入发布 tarball。
- [x] 将 package boundary check 接入 GitHub Actions 和 `prepublishOnly`。
- [x] 本地 package smoke、完整测试、typecheck、build 和 Godot runtime smoke 通过。

## Phase 20 — 社区采用与项目增长

状态：`in_progress`

- [x] 记录 2026-10-03 GitHub baseline、参考项目差异和可验证增长指标。
- [x] 增加 CONTRIBUTING、bug/feature issue template 和长期增长路线。
- [x] 增加 5 个可复制的 Agent 示例，覆盖首次搜索、写入闭环、场景实例化/信号、任务 Lease 和冲突恢复。
- [x] 增加 examples/starter 最小 Godot 项目，提供可复制的首条安全变更体验。
- [x] 在双版本 Godot CI 中打开并验证 examples/starter 项目。
- [x] 增加 60 秒 demo storyboard，固定录制步骤、旁白和发布前检查。
- [x] 增加 FAQ，集中说明 Inspector、Godot bridge、错误码、rollback 和 npm 安装。
- [x] 录制真实 starter fixture GIF，覆盖 context、search、preview、confirm、apply 和 rollback。
- [x] 准备中英文社区发布文案和反馈问题，发布前先由用户选择渠道并确认发送。
- [x] 为外部反馈和新贡献者准备 GitHub 标签：starter、release-feedback、growth 和 Godot 版本标签。
- [x] 增加 Code of Conduct 和 Security policy，降低外部贡献和安全反馈的信任门槛。
- [x] 增加带验收标准的贡献任务清单，覆盖文档、starter、Godot 操作、task verification 和 release 校验。
- [x] 创建第一个 GitHub Release/tag，并保留四项 CI 证据和安装说明。
- [x] 提供可复制的 starter fixture、5 个示例请求和 60 秒演示素材。
- [ ] 获取至少 3 个外部安装/测试反馈和 1 个外部 issue 或 PR，并根据反馈迭代。

## Phase 21 — 发布资产一致性

状态：complete

- [x] 增加 docs/releases/v1.1.0.json，记录发布 tag、精确 commit、四项 CI job、starter 和 demo 资产。
- [x] 增加 npm run release:check，拒绝 package/lockfile、tag、CI URL、CI job、README 链接和发布资产不一致。
- [x] 将发布校验接入 prepublishOnly 与 npm package boundary CI job，并覆盖 tag、head、CI URL 和缺失资产边界测试。

## Phase 23 — 只读资源任务验证

状态：complete

- [x] 增加 verify_resource_state step，限制为项目内资源路径、可选资源 revision、contains 和 matchCounts 断言。
- [x] 返回有限 observed/expected 证据，不回传任意资源全文；记录 step operationId 与 timeline mismatch。
- [x] 增加 TypeScript task 回归和 Godot runtime smoke；push run 37097926747 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 全部通过。

## Phase 22 — 安全断开场景信号

状态：complete

- [x] 增加 scene.disconnect_signal 契约、精确连接预览和缺失连接拒绝。
- [x] 通过 Godot UndoRedo 实现 apply/rollback，并保持 preview、confirm、revision 和 history 守卫。
- [x] 增加 TypeScript 回归和真实 Godot smoke；push run 37096577872 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 全部通过。

## Phase 24 — 客户端首次连接文档

状态：complete

- [x] 增加 Claude Code、Codex CLI、Cursor 和通用 Streamable HTTP 的最小配置示例。
- [x] 明确 MCP endpoint 与 Godot bridge 的 loopback 边界，并给出只读到安全写入的首次验证顺序。

## Phase 25 — Starter 跨平台复制指引

状态：complete

- [x] 为 macOS、Linux 和 Windows PowerShell 提供插件复制命令与目标文件核对。
- [x] 补充 Godot 插件启用、客户端配置入口和首次 editor_context 验证步骤。

## Phase 26 — Starter 多进程恢复 smoke

状态：complete

- [x] 新增 starter 专用双 MCP 进程 smoke，验证 PROJECT_BUSY、TTL 接管和恢复后的只读任务执行。
- [x] 接入 Godot 4.5.1/4.7.2 runtime job，并保证临时 Godot、MCP 进程和目录在失败时清理。
- [x] push run 37100629893 的四个 job 全部通过。

## Phase 27 — 可链接验证证据索引

状态：complete

- [x] 增加 docs/SMOKE_EVIDENCE.md，把主要能力映射到单元测试、真实 Godot smoke、starter 并发 smoke 和发布边界检查。
- [x] 将证据索引加入双语 README，并明确四项 CI job、日志 artifact 和安全边界解释。

## Phase 28 — 真实反馈收集入口

状态：complete

- [x] 增加 docs/FEEDBACK.md，规定环境、复现、证据和隐私信息的最小反馈格式。
- [x] 增加 release-feedback GitHub Issue template；不自动创建 issue、不代用户发布社区反馈。
- [x] 在双语 README 和 FAQ 中提供反馈入口。

## Phase 29 — 长期采用路线图

状态：complete

- [x] 增加 docs/ROADMAP.md，按 30/90/180/365 天拆分默认分支、反馈、贡献和信任目标。
- [x] 将 Star 目标降级为结果指标，改用首次成功时间、真实反馈、贡献者和 CI 证据作为主要门槛。
- [x] 在路线图中保留社区发布授权、安全边界和不绕过用户确认的约束。

## Phase 30 — 只读脚本任务验证

状态：complete

- [x] 增加 verify_script_state step，限制为项目内脚本路径、可选脚本 revision、contains 和 matchCounts 断言。
- [x] 返回有限 observed/expected 证据，不回传脚本全文；记录 step operationId 与 timeline mismatch。
- [x] 增加 TypeScript task 回归和真实 Godot task smoke；push run 37113741094 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 31 — 场景分组管理

状态：complete

- [x] 增加 scene.add_group / scene.remove_group preview/apply/rollback：组名边界校验、重复与缺失成员拒绝、expected revision 守卫。
- [x] editor_context 节点快照新增只读 groups 字段，Agent 可以查看节点现有分组。
- [x] 插件双重校验与 UndoRedo 正反向方法；TypeScript 回归、直接桥接拒绝用例与真实 Godot smoke 场景全部通过；push run 37133027593 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 32 — 项目自动加载管理

状态：complete

- [x] 增加 project.autoload.add / project.autoload.remove preview/apply/rollback：单例名与脚本路径双端校验、重复与缺失拒绝、project.godot revision 守卫。
- [x] 新增只读 /v1/autoloads/read 快照路由；preview 校验目标脚本存在，插件保存失败时恢复原始设置。
- [x] TypeScript 回归、直接桥接拒绝用例与真实 Godot smoke 场景全部通过；push run 37134255473 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 33 — 场景节点排序

状态：complete

- [x] 增加 scene.reorder_node preview/apply/rollback：安全 NodePath、兄弟索引范围与无变化拒绝、expected revision 守卫。
- [x] 插件通过 Godot UndoRedo move_child 正反向恢复兄弟顺序，拒绝场景根排序。
- [x] TypeScript 回归与真实 Godot smoke 场景（排序 → context 验证 → rollback）全部通过；push run 37135337867 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 34 — 场景唯一名管理

状态：complete

- [x] 增加 scene.set_unique_name preview/apply/rollback：布尔开关、场景根拒绝、无变化拒绝、同名唯一名占用拒绝、expected revision 守卫。
- [x] editor_context 节点快照新增只读 uniqueNameInOwner 字段；插件通过 UndoRedo 属性正反向恢复并独立校验同名占用。
- [x] TypeScript 回归与真实 Godot smoke 场景（启用 → context 验证 → rollback）全部通过；push run 37136333892 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 35 — 脚本文件创建

状态：complete

- [x] 增加 script.create_file preview/apply/rollback：res:// .gd 路径与内容双端校验（非空、≤100000 字符）、已存在拒绝、原子写入。
- [x] 回滚在内容哈希未变时删除创建的文件，用户修改后拒绝删除；补齐 coordinator file-revision 重读分支。
- [x] TypeScript 回归与真实 Godot smoke 场景（创建 → 读取验证 → 重复拒绝 → rollback 删除）全部通过；push run 37138962606 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过。

## Phase 36 — create_node 类型扩展

状态：complete

- [x] safeNodeTypeSchema 与插件 ALLOWED_NODE_TYPES 同步扩展九种游戏常用类型：Sprite2D、Marker2D、Camera2D、Timer、AudioStreamPlayer、CharacterBody2D、StaticBody2D、Area2D、CollisionShape2D。
- [x] TypeScript 回归覆盖逐类型创建预览与未知类拒绝；真实 Godot smoke 覆盖 Sprite2D/Timer 的创建→context 类型验证→rollback。
- [x] commit `ab4277e` 的 PR #29 通过 CI run `37139694855`：check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime 全部成功，并以 merge commit `7b9fabe` 合入 main。

## Phase 37 — 受限 project.setting.set

状态：complete

- [x] 定义严格的 `project.setting.set` 契约，只允许 `application/run/main_scene`、`display/window/size/viewport_width` 和 `display/window/size/viewport_height`；scene path 必须是存在的项目内 `res://` `.tscn`，viewport 必须是 1..16384 的整数。
- [x] 将 settings lifecycle 定义为项目级操作：preview、confirm、apply、rollback 不依赖当前场景；未配置 main scene 的 typed snapshot 返回 `exists=false`、`value=null`。
- [x] 增加 `/v1/project-settings/read`、typed snapshot、完整 `project.godot` 字节 revision guard、`ConfigFile` 独立磁盘读回、ProjectSettings.save() persistence/readback 和 guarded rollback；插件对 key、类型、范围、no-op、save failure 和外部编辑独立校验。
- [x] apply/rollback 保存原始和尝试写入的 project.godot 字节；保存、读回或恢复验证失败时使用临时文件和原子替换按字节恢复，并以结构化 `recoveryRequired`/`phase` 表示恢复状态；待恢复状态阻止新的 project-setting apply。
- [x] 外部编辑冲突返回 `REVISION_CONFLICT` 并保留用户当前字节；恢复逻辑不会覆盖与捕获 applied bytes 不一致的文件。
- [x] TypeScript、HTTP、task、plugin-boundary 和 runtime smoke 覆盖已写入；本地 139 项测试、typecheck、build、package:check 和 smoke syntax 通过。
- [x] 修正 Godot JSON integral number 的跨层类型边界：插件接受有限整数值并在保存、读回和 rollback 前统一为 Godot integer；commit `9cc4018`。
- [x] PR #30 的 CI run `37190573762`（重复验证 run `37190575982`）中 check、npm package boundary、Godot 4.5.1 runtime 和 Godot 4.7.2 runtime 全部成功。
- [x] 本阶段记录的是受限实现和已有证据范围，不表示完成了完整安全审计。
- [x] PR #30 已以 merge commit `c8fad0d993af5e288a11bb24d916ec107c173f4d` 合入 `main`；本地 `main` 与 `origin/main` 一致且 working tree clean。

## Phase 38 — project.setting.set 持久化与无场景生命周期加固

状态：complete

- [x] 将 project-level preview、confirm、apply、rollback 与当前编辑场景解耦；scene operation 仍保留当前场景前置条件。
- [x] 增加 no-scene runtime fixture 和未配置 main scene fixture；缺失或空 main scene 稳定返回 `exists=false`、`value=null`。
- [x] 增加受限 `ConfigFile` 磁盘读取层、完整 `project.godot` bytes/SHA-256 revision、保存后独立读回，以及原始/尝试 bytes 的 byte-preserving recovery path。
- [x] 为保存、读回、补偿和 rollback recovery 保留结构化 `recoveryRequired`/`phase` 状态；pending recovery 保持 applied plan ownership，并阻止新的 project-setting mutation 覆盖待恢复状态。
- [x] 增加缺省 viewport 内建默认值 no-op 测试、HTTP malformed/wrong-key 测试、外部编辑冲突、rollback retry、no-scene bytes/revision 和 absent-main-scene 真实 smoke 断言。
- [x] 本地验证：145 项测试通过；`npm run typecheck`、`npm run build`、`npm run package:check`、`npm run release:check`、smoke syntax 和 `git diff --check` 通过；本机 Godot 4.7.2 全量 smoke 通过。
- [x] feature branch CI run `37274338265` 的 `check`、`npm package boundary`、Godot 4.5.1 runtime 和 Godot 4.7.2 runtime 全部成功；PR #34 已以 merge commit `076be0e3a12f8510bd6a8c82b8ad5e993e5c1eac` 合入 protected `main`。
- [x] 补充 coordinator 对缺少 `currentRevision` 的 recoveryRequired 错误的兼容处理，并增加 apply recovery ownership/retry 回归测试；rollback retry 会先重新读取 project-setting revision。
- [x] 保留插件侧外部编辑 `REVISION_CONFLICT`，避免把用户修改包装成可继续覆盖的 pending recovery；增加 recovery/restore conflict 分支回归覆盖。
- [x] PR #35 证据收尾 CI run `37276309244` 通过并以 merge commit `826befbaeaf97a878c21ec89577b9e647f95a22e` 合入；PR #36 recovery-state 修复 CI run `37283430277` 四项 required jobs 全部通过，并以 merge commit `0efb95d476489eff94b9a48345443a2995877c1d` 合入 protected `main`。
- [x] 最终同步核对：本地 `main` 与 `origin/main` 一致，当前 tip 为 `0efb95d`，working tree clean。
- [x] 保留并在最终报告中说明未完全解决的边界：filesystem check-then-rename TOCTOU、跨进程 recovery journal、跨平台 rename durability，以及未注入生产故障开关的真实 save-failure runtime 路径。

## Phase 39 — 持久化 recovery journal 与完整深度扫描

状态：complete

- [x] pending 的 project-setting recovery 镜像到 `res://.godot/godot-safe-change/project-settings-recovery.json`（original/applied bytes、revisions、phase、planId），clean 完成即删除。
- [x] 插件启动扫描 journal：applied bytes 匹配时原子还原原始 bytes 并清 journal；已是原始 bytes 时仅清 journal；外部编辑以 `phase=external-edit` 采纳为 pending recovery，不覆盖用户字节。
- [x] `/v1/context` 暴露只读 `projectSettingRecovery` 状态；新增 `POST /v1/project-settings/recovery`（只读 + `action=scan`）。
- [x] editor context contract 增加可选 `projectSettingRecovery` 字段；TypeScript 145 项测试通过。
- [x] runtime smoke 新增 journal 阶段：启动自动恢复、外部编辑采纳（bytes 逐字节保持）、pending recovery 经 MCP 工具阻断新 apply；本机 Godot 4.7.2 全量 smoke 通过。
- [x] Mimosa 深度扫描完成：0 findings、116 依赖包 0 告警（scan id `scan-2026-10-05T11-42-28.713Z-2ac030a7df9a`）；证据边界 static-only，不宣称完整安全审计。
- [x] PR #38 CI run `37307739752` 四项 required jobs 全部通过，并以 merge commit `4e5b02185bc09f3c1cfcac78e57501000bee239e` 合入 protected `main`；本地 `main` 同步一致，working tree clean。
- [x] 剩余边界如实保留：filesystem TOCTOU、跨平台 rename durability、无生产 save-failure injection；journal 为单项目崩溃恢复，非跨编辑器锁。

## Phase 40 — uid:// main scene 引用

状态：complete

- [x] TypeScript main-scene operation/diff/snapshot 契约接受 `res://*.tscn` 或 `uid://<identifier>`；malformed uid 仍在契约层拒绝，persisted path/uid 按原始形式返回。
- [x] Godot 插件通过 `ResourceUID.text_to_id`、`has_id` 和 `get_id_path` 权威解析 uid，并要求解析结果是项目内、存在的 `.tscn`；未知 uid 在 apply 阶段返回 `VALIDATION_FAILED`，不改变 `project.godot`。
- [x] fixture 固定合法 UID；vertical-link 覆盖 uid 生命周期、persisted uid no-op 和 malformed uid；runtime smoke 覆盖 uid preview/confirm/apply、独立 snapshot、带引号的 project.godot 持久化、rollback 原始 bytes 恢复和未知 uid 拒绝。
- [x] README、插件文档、capabilities、operation matrix、测试边界、实施计划、CHANGELOG 和本阶段证据已同步；uid 功能属于 Unreleased，未回写已经发布的 npm `1.2.0`。
- [x] feature branch PR #43 的 CI run `37317993227` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `810229c1006bc02fbe494511e98a1a8b791f5868` 合入 protected `main`。
- [x] 最终同步核对：本地 `main` 与 `origin/main` 一致，当前 tip 为 `810229c`，uid feature branch 已按合并流程完成交付。
- [x] 仍保留边界：uid 解析依赖 Godot ResourceUID registry 已完成资源扫描；本阶段证据与 CI 不构成完整安全审计。
- [x] uid 功能随 v1.3.0 正式发布：PR #45 CI run `37335844387` 四项 checks 全绿并合入（merge commit `b232e80`）；tag `v1.3.0` 指向 `32f8c8633803799d87fe6852a4e6ed7909dc8e5d`；manifest 定稿 PR #46（merge commit `1d536b7`）；用户完成 npm OTP 认证后发布成功，registry `latest = 1.3.0`，shasum `cc37668ff71304f20d7ab74eebc78187ce7f0dfb`。

## Phase 41 — 真实权限驱动的 save/rollback 失败注入

状态：complete

- [x] runtime smoke 新增目录权限注入阶段：apply 期间目录只读使 `ProjectSettings.save()` 真实失败，插件返回 `OPERATION_REJECTED` + `"phase": "save"` + `"recoveryRequired": false`，文件字节不变、无 pending recovery，权限恢复后同一 plan 重新 apply/rollback 成功。
- [x] rollback 期间目录只读使临时文件恢复真实失败，插件返回 `"phase": "rollback"` + `"recoveryRequired": true`，pending recovery 镜像到 `.godot/godot-safe-change/` journal（子目录权限独立于项目根），applied 值仍可读；权限恢复后 rollback retry 完成并恢复原始 bytes、清除 recovery 状态与 journal。
- [x] 实证发现：Godot 4.7.2 的 `ProjectSettings.save()` 以重建文件方式写入，只读文件不能阻止持久化，只读目录才能；注入因此走 POSIX 目录权限，win32 跳过该阶段。
- [x] 保留边界：verify 阶段读回不匹配与部分写入状态仍只有状态机测试覆盖（无真实注入能令 save 成功而读回不匹配）；journal 持久化要求 `.godot` 子目录可写。
- [x] feature branch PR #48 CI run `37341355376` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `bfeee45d000153225586c12fb1ae67286d9ccf05` 合入 protected `main`；双版本 runtime 通过证明目录权限注入在 Godot 4.5.1 与 4.7.2 行为一致。

## Phase 42 — 跨编辑器变更串行化与 pre-mutation journal 采纳

状态：complete

- [x] 插件为所有 apply/rollback 增加建议性项目变更锁：`.godot/godot-safe-change/change-owner.lock` 原子目录创建 + owner.json（owner 进程、purpose、30 秒 TTL）；第二个活跃编辑器收到 `PROJECT_BUSY` 与 owner 详情；过期锁被移除并接管；锁因文件系统原因不可用时警告并退回 revision guards（锁是串行化建议，不是正确性机制）。
- [x] 无内存变更状态的编辑器在 mutation 前重扫 recovery journal：另一编辑器崩溃遗留的 pending recovery（含 external-edit 采纳）会被先采纳并阻断 mutation（`PROJECT_BUSY` + `phase`），不再覆盖恢复目标状态。
- [x] pending recovery 对其他 apply 的拒绝改为 `PROJECT_BUSY` + `phase`（不再携带 `recoveryRequired`），coordinator 不再把从未写入的计划误标为 applied/recoveryRequired；runtime smoke 的 journal 阻断断言同步更新。
- [x] runtime smoke 新增三阶段：活跃外部锁拒绝（字节不变 + owner 详情 + 移除后重试成功）、过期锁接管（apply 成功且锁释放）、干净编辑器 pre-scan 采纳 external-edit journal（阻断 → 恢复用户字节 → scan 清理 → 新 plan apply/rollback）。本机 Godot 4.7.2 全量 smoke 通过；147 项测试、typecheck、build、package:check、release:check、`git diff --check` 通过。
- [x] 保留边界：change lock 是建议性串行化（TTL 内崩溃接管），不是分布式锁；rollback 所有权仍按编辑器本地 applied state 与 revision guard 约束；本阶段不构成完整安全审计。
- [x] feature branch PR #50 CI run `37418881780` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `98a1c7bd4863a67b32b01b2c4ed4b47458eb4944` 合入 protected `main`。

## Phase 43 — 诊断修复闭环：apply 步骤串联 rerun 与阈值验证

状态：complete

- [x] `apply_diagnostic_repair` 步骤接受可选 `rerunDiagnostics` 策略（maxErrors/maxWarnings/timeoutMs）：确认后的修复计划应用成功后，在同一步骤内重跑原 run 步骤引用的场景（run_scene 复用 scenePath）并校验阈值，`rerun.passed`/`rerunRunId`/计数与阈值进入 step result 证据。
- [x] 重试语义：阈值验证失败后步骤按既有 retry budget 重试；重试时对同一 planId 的 `PLAN_ALREADY_APPLIED` 视为 apply 已成功（不重复应用），只重跑与重新验证；对不同 plan 的该错误照常抛出。
- [x] 新增两个 TaskCoordinator 回归（闭环成功证据、验证失败 + 重试不重复应用）；smoke 的 repair 任务 apply step 加 `rerunDiagnostics: { maxErrors: 0, maxWarnings: 100 }` 并断言 rerun 证据；本机 Godot 4.7.2 全量 smoke 通过。
- [x] 本地验证：149 项测试、typecheck、build、package:check、release:check、`git diff --check` 通过；确认门控、revision guard、project lease 与审计路径全部复用，未扩大写入面。
- [x] feature branch PR #52 CI run `37420679890` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `4d36e71a2aca3512de9a343cbd77b871bc45ad3c` 合入 protected `main`。

## Phase 44 — 已应用计划栈、accept 与计划持久化

状态：complete

- [x] 移除“同一项目同时只能有一个已应用计划”的限制：已应用计划按项目入栈（最多 20 个可回滚计划），rollback 在 MCP server 与插件两侧都严格后进先出；乱序 rollback 返回 `OPERATION_REJECTED` + `latestAppliedPlanId`，插件侧返回 `PLAN_NOT_APPLIED`，均不改变编辑器状态。
- [x] 新增 `accept_scene_change` 工具与插件 `POST /v1/changes/accept`：定稿指定计划及所有更早的已应用计划并释放编辑器回滚状态，更新的计划仍可回滚；accepted 计划拒绝 rollback；pending project-setting recovery 的计划不能 accept，且会以 `PROJECT_BUSY` 阻断新的 apply 入栈。
- [x] 插件以 `APPLIED_STATE_FIELDS` 快照/恢复既有 `last_*` 状态实现栈：新 apply 前快照旧顶部，失败时原样恢复，rollback 成功后弹出上一层；既有各操作的 apply/rollback 实现与 revision、UndoRedo history、change lock、recovery journal 守卫不变。
- [x] 新增 `FileChangePlanStore`：计划与已应用栈原子写入 MCP 状态目录（`GODOT_SAFE_CHANGE_STATE_DIR`），加载时重新校验；planId 文件名白名单，损坏或越界记录视为 `PLAN_NOT_FOUND`；MCP 重启后已确认/已应用计划仍可 apply/rollback。
- [x] 测试：新增 `tests/applied-plan-stack.test.ts`（8 项：LIFO、accept 语义、accept 前置条件、栈上限、重启持久化、重启后 planId 去重、不安全/损坏记录、项目作用域），改写旧的单计划断言，补充 recovery 阻断入栈断言；157 项测试通过。
- [x] runtime smoke 新增两阶段：场景创建 → 属性 → 脚本三层混合栈的乱序拒绝（MCP 与直连插件）与 LIFO 回滚到原始 revision；accept 旧计划后新计划仍可回滚、accepted 计划拒绝回滚、清理后 revision 回到基线。本机 Godot 4.7.2 全量 smoke 通过。
- [x] 保留边界：rollback 仍依赖同一编辑器会话中的 UndoRedo 与内存快照（编辑器重启后只能 accept，不能 rollback）；计划文件不做自动清理；本阶段不构成完整安全审计。
- [x] feature branch PR #54 CI run `48185080617` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `7f1023f77c0be8f28bb17d898a7f4813a3e1f305` 合入 protected `main`。

## Phase 45 — v1.4.0 发布与版本号对齐

状态：complete

- [x] MCP server 版本改为从 `package.json` 导入（构建时内联），不再报写死的 `1.0.0`；`godot-plugin/plugin.cfg` 版本从 `0.1.0` 对齐为 `1.4.0`；新增 `tests/version-consistency.test.ts` 保证 package.json、package-lock.json、plugin.cfg 三处版本一致且入口不再含版本字面量。
- [x] `npm version 1.4.0 --no-git-tag-version`；CHANGELOG 把 Phase 41–44 条目从 Unreleased 移入 `1.4.0 - 2026-12-09`，补版本对齐条目。
- [x] 发布 PR #58（release head `96cebfdf9b08ca8c545e23ceeaba13eecac50cd5` + provisional manifest）CI run `48306935269` 四项 required checks 全部通过，以 merge commit `66d08b72e6e46b3aaba220c3b93ed3979e9fe300` 合入 protected `main`；tag `v1.4.0` 指向 release head，GitHub Release 已创建；manifest 定稿 PR #59（merge commit `2375351`）把 `ciRunUrl` 指向 run `48306935269`。
- [x] 用户完成 npm OTP 发布：`+ godot-safe-change-mcp@1.4.0`，`prepublishOnly` 门禁（typecheck、159 项测试、package smoke、release check）在发布过程中通过；registry `latest = 1.4.0`，shasum `a54fc6f9b8015a26d948f369069cec0379334c78`，16 个文件；registry `gitHead` 为 manifest 分支 `cf84327`，与 release head 仅差不进包的 `docs/` 文件。FAQ 安装版本同步为 `1.4.0`。

## Phase 46 — 持久化计划的保留与清理

状态：complete

- [x] `ChangePlanStore` 新增 `prune(projectRoot, { retentionDays, now })`，File 与 InMemory 两种实现：accepted/rolled_back 超过 `GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS`（默认 7 天）删除，preview/confirmed 保留 4 倍时间（给暂停中的 task 留余地），`applied` 状态与 `applied-stack.json` 内的 id 永不删除；无法解析的 `*.json` 按 7 天清理，残留 `.*.tmp` 超过 1 小时清理，非安全文件名与其他文件不碰；删除前复核 mtime，避免删掉并发刚保存的记录。
- [x] `ChangeCoordinator` 在 preview 保存后 fire-and-forget 触发 `prunePlansIfDue`，同一项目每进程每 10 分钟最多一次；清理失败只 `console.warn`，不影响 preview；环境变量非整数回退默认值，`0` 关闭清理；构造函数新增可选 `ChangeCoordinatorOptions`（保留天数、间隔、时钟）。
- [x] 新增 `tests/plan-retention.test.ts`（6 项：按状态与年龄清理及保护规则、关闭与目录缺失、InMemory 规则一致、节流、失败与关闭不影响 preview、环境变量解析）；165 项测试、typecheck、build、package smoke、release:check、`git diff --check` 通过。未改插件与桥接，不新增 MCP 工具或对外契约。
- [x] 文档：README 三语计划栈段落补充保留规则，`.env.example` 新增 `GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS=7`，CHANGELOG Unreleased 新增条目。
- [x] feature branch PR #61 CI run `48310511987` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过，并以 merge commit `661edfcf13d47afc62e2c6613a712f24fdf32662` 合入 protected `main`。

## Phase 47 — 编辑器重启后回滚：设计调研与方案 D

状态：complete

- [x] 设计文档 `docs/design/persistent-rollback.md`：梳理场景类（EditorUndoRedo、插件不保存场景、指纹不含 group/signal/unique name）、文件类（内存原文 + file revision）、项目设置（已有 recovery journal）三类回滚依据；评估方案 D（`EDITOR_SESSION_ENDED` 明确报告）、A（文件类持久 journal，需配套“仅放弃栈顶”语义）、B（场景类反向操作合成），否决 `.tscn` 字节快照。
- [x] 用户决定先做方案 D（2026-12-09）。A、B 保持未决，不实施。
- [x] 插件：每个编辑器进程启动时生成随机 `editorSessionId`（16 字节 hex），在 `/v1/context` 与每个 apply report 中返回；rollback 请求可选携带 `editorSessionId`（安全字符校验），当它指向已结束会话且本编辑器不持有该计划时返回 `EDITOR_SESSION_ENDED`（409，含 appliedSessionId/currentSessionId），不改动项目。
- [x] MCP：新增错误码 `EDITOR_SESSION_ENDED`；StoredPlan 记录 `appliedEditorSessionId`；rollback 在 revision 检查前比对会话，会话已结束时直接报错并引导 `accept_scene_change`，不调用插件；pending project-setting recovery（由 journal 跨重启保留）不受影响；旧插件未返回会话 id 时不发送该字段，保持原行为。
- [x] 测试：applied-plan-stack 新增 2 项（重启后 `EDITOR_SESSION_ENDED` 且不调用插件 rollback、accept 仍定稿、新会话正常 apply/rollback；无会话 id 的旧插件路径不发送字段）；167 项测试通过。runtime smoke 新增重启阶段：真实停止并重启 fixture 编辑器，验证会话 id 变化、未保存的场景修改消失、MCP rollback 返回 `EDITOR_SESSION_ENDED`、直连插件 rollback 返回 409 且 revision 不变、accept 成功；本机 Godot 4.7.2 全量 smoke 通过。
- [x] feature branch PR #63 CI run `48321421971` 四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过——重启阶段在两个 Godot 版本上均通过——并以 merge commit `a337c7ba5f51796b3bb880cd9d70c871f0068617` 合入 protected `main`。方案 A、B 未实施，留待后续决策。

## Phase 48 — v1.5.0 发布

状态：complete

- [x] `npm version 1.5.0 --no-git-tag-version`，`plugin.cfg` 同步为 `1.5.0`；CHANGELOG 把计划保留清理（Phase 46）与 `EDITOR_SESSION_ENDED`（Phase 47 方案 D）从 Unreleased 移入 `1.5.0 - 2026-12-09`。
- [x] 发布 PR #65（release head `0bfe30742d1c785e15c88693b2015f0c89cb3a80` + provisional manifest）CI run `48324324214` 四项 required checks 全部通过，以 merge commit `44e0fd63aceb4570958af4ba23bd95670f79fefe` 合入 protected `main`；tag `v1.5.0` 指向 release head，GitHub Release 已创建；manifest 定稿 PR #66（merge commit `e991451`）把 `ciRunUrl` 指向 run `48324324214`。dispatch 到 release head 的 run `48324005235` 因 manifest 尚不存在而在 check job 失败，与 v1.4.0 流程一致。
- [x] 用户在同步后的 `main` 上完成 npm OTP 发布：`+ godot-safe-change-mcp@1.5.0`，`prepublishOnly` 门禁（typecheck、167 项测试、package smoke、release check）通过；registry `latest = 1.5.0`，shasum `1bb08f8c1d4aec3db077519b7702e9ae191ca86e`，16 个文件，`gitHead` `e991451`（与 release head 仅差不进包的 manifest）。FAQ 安装版本同步为 `1.5.0`。

## Phase 49 — 本地 package smoke 不受外层 npm 配置影响

状态：complete

- [x] 根因：`npm run -s package:check` 时外层 npm 以 `npm_config_allow_scripts`（来自用户全局 npmrc）与 `npm_config_loglevel=silent` 环境变量影响嵌套 `npm install`，触发 `EALLOWSCRIPTS` 且错误文本被静默，脚本的文本匹配回退失效；CI 无此配置不受影响。
- [x] 修复：`scripts/package-smoke.mjs` 的嵌套 `npm pack` / `npm install` 使用剔除小写 `npm_config_*`、`npm_package_*`、`npm_lifecycle_*` 的环境（保留 CI 显式设置的大写 `NPM_CONFIG_*`），保留 `EALLOWSCRIPTS` 回退。
- [x] 本机 Node 26.4.0 / npm 11.17.0：`npm run -s package:check`、`npm run package:check`、`node scripts/package-smoke.mjs` 三种方式均通过。
- [x] feature branch PR #68 CI run `48337301698` 四项 required checks 全部通过，并以 merge commit `242d5b4e3fa65f2ce3a35a2036d7c92e6ed916c8` 合入 protected `main`。

## Phase 50 — 只读工具 list_applied_plans

状态：complete

- [x] `ChangeCoordinator.listAppliedPlans` 与工具 `list_applied_plans`（readOnly、idempotent）：按栈顺序（最旧在前）返回 planId、reason、operationKind、appliedRevision、appliedEditorSessionId、recoveryRequired、sessionEnded、rollbackAvailable、blockedReason（`not_latest` / `editor_session_ended` / `editor_unavailable`），以及 editorConnection、currentEditorSessionId、maxAppliedPlans、latestPlanId、missingPlanIds。编辑器离线时照常返回；不取 project lease，不新增插件路由。
- [x] 登记到能力资源与 tool-contracts 测试；README 三语、`docs/CLIENTS.md`、`SKILLS/godot-safe-change/SKILL.md`、CHANGELOG Unreleased 更新。
- [x] 测试：applied-plan-stack 新增 2 项（顺序与栈顶判定、空栈、回滚后更新；会话结束、编辑器离线、recovery、损坏记录）；169 项测试通过。runtime smoke 在计划栈阶段与编辑器重启阶段断言列表、`rollbackAvailable` 与 `blockedReason`；本机 Godot 4.7.2 全量 smoke 通过。
- [x] feature branch PR #69 CI run `48338168337` 四项 required checks 全部通过，并以 merge commit `042357781439c003843082ab846eaca0d4ab71fd` 合入 protected `main`。

## Phase 51 — coordinator 文件 revision 分派整理（行为不变）

状态：complete

- [x] apply 前置检查（`assertPlanRevision`）与 rollback 中“是否为文件类操作”的十种 kind 列表和按 kind 选择快照读取的嵌套条件，收敛为共享的 `readFileRevisionSnapshot`：对无文件 revision 的操作返回 null 且不读取，原有的 `VALIDATION_FAILED` 消息与检查顺序保持不变。新增文件类操作只需改一处。
- [x] 等价重构：测试不改断言即通过（169 项），typecheck 通过；runtime smoke 由 CI 两个 Godot 版本覆盖。
- [x] feature branch PR #70 CI run `48338813172` 四项 required checks（含两个 Godot 版本的 runtime smoke）全部通过，并以 merge commit `952b734f257cb0559663becf31a05951d76f1112` 合入 protected `main`。

## Phase 52 — 受限场景保存 scene.save

状态：complete

- [x] 用户同意新增 `scene.save` 写操作类型（2026-12-09）；执行计划第 8 节记录范围与边界。
- [x] 契约：`{ kind: "scene.save", scenePath }`（项目内 `.tscn`，必须等于当前打开的场景），diff `scene.save`；preview 以场景 revision 与 `.tscn` 文件 revision 为守卫；`readFileRevisionSnapshot` 增加 `scene.save`。
- [x] 插件：校验字段与路径，apply 保留原始字节后调用 `EditorInterface.save_scene()`，失败且文件变化时恢复原字节；应用状态复用 resource 类，rollback 走现有“文件 revision 守卫 + 原子写回原字节”路径，不碰内存场景，外部修改时拒绝且不覆盖。
- [x] 测试：vertical-link 新增 3 项（预览守卫；非当前场景、非 `.tscn`、越界路径拒绝；外部修改阻止回滚、正常回滚）；172 项测试通过。runtime smoke 新增 scene save 阶段（保存后文件含新节点、非当前场景被拒、外部修改阻止回滚且保留、回滚后字节完全一致且内存节点仍在、回滚节点回到基线 revision）；本机 Godot 4.7.2 全量 smoke 通过。
- [x] 文档：README 三语（能力表与计划栈段落）、`godot-plugin/README.md`、`tests/README.md`、`SKILL.md`、能力资源 writePolicy、CHANGELOG Unreleased。
- [x] feature branch PR #72 CI run `48342233690` 四项 required checks 全部通过（scene save 阶段在 Godot 4.5.1 与 4.7.2 上均通过），并以 merge commit `4e49b60d2709f522103797c46b2673fa87741f78` 合入 protected `main`；随 1.6.0 发布（Phase 53）。

## Phase 53 — v1.6.0 发布

状态：complete

- [x] `npm version 1.6.0 --no-git-tag-version`，`plugin.cfg` 同步为 `1.6.0`；CHANGELOG 把 `scene.save`（Phase 52）、`list_applied_plans`（Phase 50）从 Unreleased 移入 `1.6.0 - 2026-12-09`，并补 package smoke 修复（Phase 49）条目。
- [x] 发布 PR #73（release head `93b0a335c7c5f093eca93ee5ca65b740e46d034a` + provisional manifest）CI run `48343150994` 四项 required checks 全部通过，以 merge commit `f639ccf21fda73448851114ebaab1f543cd8b2b1` 合入 protected `main`；tag `v1.6.0` 指向 release head，GitHub Release 已创建；manifest 定稿 PR #74（merge commit `826a788`）把 `ciRunUrl` 指向 run `48343150994`。dispatch 到 release head 的 run `48342903478` 因 manifest 尚不存在而在 check job 失败，与既有流程一致。
- [x] 用户在同步后的 `main` 上完成 npm OTP 发布：`+ godot-safe-change-mcp@1.6.0`，`prepublishOnly` 门禁（typecheck、172 项测试、package smoke、release check）通过；registry `latest = 1.6.0`，shasum `6f6b028b442b7da52ba267c8503848622e007a8c`，16 个文件，`gitHead` `826a788`（与 release head 仅差不进包的 manifest）。FAQ 安装版本同步为 `1.6.0`。

## 完成定义

只有在验收标准全部满足、自动化检查通过，并且真实或 fixture Godot 链路有可复现证据后，才将所有阶段标记为 `complete`。
