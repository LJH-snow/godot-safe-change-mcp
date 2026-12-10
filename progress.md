# 进度记录

## 2026-10-03 verify_script_state

- 新增只读 verify_script_state task step，补齐场景、资源、脚本三类验证闭环。
- TypeScript 回归已通过 115/115，真实 Godot task smoke 已加入，待推送后确认双版本 CI。

## 2026-10-03 long-term adoption roadmap

- 新增 docs/ROADMAP.md，覆盖 30/90/180/365 天的采用、反馈、贡献和信任门槛。
- 将 Star 定位为真实采用结果，明确首次成功时间、真实反馈、贡献者和双版本 CI 证据等可验证指标。

## 2026-10-03 release feedback guide

- 新增 docs/FEEDBACK.md 和 release-feedback issue template，帮助真实用户提供可复现、脱敏的安装与 starter 结果。
- README/FAQ 增加反馈入口；没有代用户创建 issue 或发布社区内容。

## 2026-10-03 smoke evidence map

- 新增 docs/SMOKE_EVIDENCE.md，把主要能力映射到可复制的测试、真实 Godot smoke、starter 多进程恢复和发布边界检查。
- README 增加验证证据入口；外部社区发布仍按用户要求暂停。

## 2026-10-03 starter multi-process smoke

- 新增 tests/starter-multiprocess-smoke.mjs，使用真实 starter 项目验证两个 MCP 进程的 PROJECT_BUSY、TTL 接管和恢复后的 verify_resource_state task。
- 接入双版本 Godot runtime；push commit a80a77a 的 run 37100629893 四项全部通过。

## 2026-10-03 starter copy guide

- 扩展 examples/starter/README.md，补充 macOS/Linux、Windows PowerShell 的插件复制命令、文件核对、插件启用和首次 editor_context 检查。
- 连接客户端统一指向 docs/CLIENTS.md；社区发布仍按用户要求暂停。

## 2026-10-03 client configuration guide

- 新增 docs/CLIENTS.md，覆盖 Claude Code、Codex CLI、Cursor 和通用 Streamable HTTP 的最小配置。
- 明确 MCP endpoint 与 Godot bridge 的 loopback 边界，提供 editor_context → search → preview → confirm/apply → verify/rollback 首次验证顺序。
- 社区发布仍按用户要求暂停；文档资产先用于内部 onboarding 和未来真实反馈。

## 2026-10-03 verify_resource_state

- 新增只读 verify_resource_state task step：校验 res:// 资源 revision、有限 contains 和 matchCounts，不新增写能力。
- 失败结果只记录资源路径、revision、断言和 mismatch evidence；成功结果不返回资源全文。
- TypeScript 回归已通过 108/108；push commit fe266df 的 run 37097926747 已通过 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 全部验证。

## 2026-10-03 scene.disconnect_signal

- 新增 scene.disconnect_signal：只允许断开当前场景中精确匹配的 source/signal/target/method tuple，缺失连接、非法路径和方法不匹配均拒绝。
- Godot 插件通过 UndoRedo 记录 disconnect/connect inverse callbacks，应用和 rollback 保持既有 revision/history 守卫。
- TypeScript 回归已通过 106/106；push commit e19d1e3 的 run 37096577872 已通过 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 全部验证。

## 2026-10-03 release artifact verification

- 新增 docs/releases/v1.1.0.json，固定已发布版本的 tag、精确 commit 256c11dbc19b4be7106a036e3946c97220c0bb92、四项全绿 CI run 37037985489、starter 和 GIF 资产。
- 新增 npm run release:check，并接入 prepublishOnly 与 GitHub Actions package job；边界测试覆盖 tag/CI URL、expected head 和缺失 onboarding 资产。
- 修正双语 README 的 CI 徽章指向默认 main；社区发布仍按用户要求暂停。

## 2026-10-03 contributor task board

- 新增 docs/CONTRIBUTOR_TASKS.md，拆分 good first issue、starter 文档、disconnect_signal、verify_resource_state、双进程 smoke 和 Release 校验任务。
- 社区发布继续暂停；任务清单先作为内部路线和未来外部贡献入口。

## 2026-10-03 onboarding FAQ

- 新增 docs/FAQ.md，覆盖 Inspector 下载/使用、Godot bridge、EDITOR_UNAVAILABLE、PROJECT_BUSY、REVISION_CONFLICT、rollback、CI smoke 和 npm 安装。
- README 加入 FAQ 入口；社区发布仍按用户要求暂缓。

## 2026-10-03 community trust documents

- 新增 CODE_OF_CONDUCT.md 和 SECURITY.md，并在双语 README 加入入口。
- 明确贡献讨论、隐私信息、漏洞披露和项目安全边界，等待默认分支合并后对外生效。

## 2026-10-03 community launch kit

- 新增 docs/ANNOUNCEMENTS.md，提供中英文发布文案、Godot/MCP/Reddit/博客/X 渠道适配和反馈问题模板。
- 所有文案统一指向 v1.1.0、starter、GIF 和 issue 标签；不自动代用户发布外部消息。

## 2026-10-03 real workflow demo

- 在临时 Godot 4.7.2 starter 项目中实际操作 Inspector，录制 context → search → preview → confirm → apply → rollback 六帧。
- 生成 docs/assets/mcp-safe-change-demo.gif（1000×573、12 秒），并加入双语 README；未修改用户项目。

## 2026-10-03 community feedback labels

- GitHub 仓库新增 starter、release-feedback、growth、godot-4.5.1 和 godot-4.7.2 标签；默认的 good first issue/help wanted/documentation 标签已存在。
- 公开 Issue 内容仍保留为用户确认后再创建，避免替用户伪造反馈或制造空 Issue。

## 2026-10-03 v1.1.0 GitHub Release

- 已创建 GitHub Release v1.1.0，固定到 npm 线上包对应的 commit 256c11dbc19b4be7106a036e3946c97220c0bb92。
- Release 地址：https://github.com/LJH-snow/godot-safe-change-mcp/releases/tag/v1.1.0；包含安装命令、能力摘要和四项 CI 验证证据。

## 2026-10-03 starter fixture CI validation

- GitHub Actions Godot 4.5.1/4.7.2 job 新增 starter fixture headless editor load，确保公开示例可启动。
- 等待本次 CI 验证通过后，下一步是录制实际演示素材和完成 npm 2FA 发布。

## 2026-10-03 demo storyboard

- 新增 docs/DEMO.md，固定 60 秒演示的录制环境、时间线、旁白和安全检查。
- 下一步需要在安装 Godot 的环境实际录制 GIF/视频并附到 GitHub Release；当前 npm 1.1.0 发布仍等待 2FA。

## 2026-10-03 starter fixture

- 新增 examples/starter 最小 Godot 项目和 ui/hud.tscn，覆盖搜索、实例化、属性修改和 rollback 的首次体验。
- README 和增长路线加入 starter 入口；下一步可录制 60 秒演示并发布第一个 npm/GitHub Release。

## 2026-10-03 Agent onboarding examples

- 新增 docs/EXAMPLES.md，提供可复制的搜索、preview/confirm/apply/rollback、场景实例化/信号、任务 Lease 和 PROJECT_BUSY 恢复流程。
- README 中加入示例入口；增长 Phase B 的首次成功路径已有可复现文本，下一步是 starter fixture 和短演示素材。

## 2026-10-02 signal connection preview

- 新增 `scene.connect_signal` preview/apply/rollback：读取 Godot 当前场景的 signal、method 和已有 connection 快照，校验源/目标 NodePath、信号、目标方法和重复连接。
- Godot UndoRedo 记录连接/断开，单测和真实双版本 smoke 覆盖 apply、rollback、非法输入和重复连接；等待最终 CI 验证。

## 2026-10-02 Node2D transform properties

- 扩展 scene.set_property 支持 Node2D 的 rotation_degrees 和 scale，保持有限数值、完整对象字段和节点类型校验。
- 应用层测试和真实 Godot smoke 已加入 apply/rollback 覆盖；GitHub Actions run 37014939854 的双版本 runtime 已通过。

## 2026-10-02 instantiate existing scene

- 新增 `scene.instantiate_scene`，preview 校验项目内 `.tscn`、父节点、自引用和名称冲突，并绑定源场景文件 revision。
- 通过 Godot PackedScene.instantiate() 和 UndoRedo 管理实例根节点，smoke 已覆盖实例子树和 rollback；GitHub Actions run `37005980067` 的 check、package boundary、Godot 4.5.1 和 4.7.2 全部通过。

## 2026-10-02 detach existing script

- 新增 `scene.detach_script`，只允许移除当前场景节点已有的项目内 `.gd` 脚本；preview 返回原脚本路径和 diff。
- 通过 Godot UndoRedo 清除并恢复原 Script 资源，补充 scriptless 拒绝、重复 rollback 和真实桥接 apply/rollback smoke；GitHub Actions run `37005980067` 已验证双版本通过。

## 2026-09-30 safe change hardening

- `scene.set_property` 已按属性绑定严格契约：visible、position、size、text、color 分别校验类型、exact keys、finite 数值和范围；路径校验拒绝绝对路径、空段、反斜杠和 traversal。
- `scene.attach_script`、`resource.replace_reference`、`project.input_action.add_key` 和 `script.replace_range` 均完成 preview → confirm → apply → rollback，并保留 scene/file/project-settings revision guard。
- Godot 插件增加独立的第二道请求校验、active-plan guard、场景 fingerprint 属性/脚本状态和 UndoRedo history/version/action/label rollback guard；直接 loopback 非法请求由插件返回稳定错误码。
- fixture/runtime smoke 已覆盖五种属性、scriptless attach、资源引用、输入动作、脚本替换、用户修改后的 revision conflict 和重复 rollback。
- 验证基线为 `npm test` 65/65、typecheck、build、`git diff --check` 和本地 Godot 4.7.2 smoke；远程 Godot 4.5.1/4.7.2 CI 矩阵 run `36802723876` 全绿。

## 2026-09-30 Godot CI smoke

- 新增 tests/godot-runtime-smoke.mjs，临时复制 fixture/plugin 并通过 MCP 验证完整 Godot workflow。
- GitHub Actions 新增 godot-runtime job，固定下载 Godot 4.7.2 Linux editor，运行 headless smoke。
- 本地 Godot 4.7.2 smoke 已通过；远程 Actions 尚未在本轮执行。

## 2026-09-30 safe scene property

- 新增 scene.set_property，严格限制 visible、position、size、text、color 与对应节点类型。
- 真实 MCP + Godot 4.7.2 smoke 已覆盖五种属性 apply/rollback；非法类型、缺字段、越界数值和非法 NodePath 由契约层拒绝。

## 2026-09-30 attach existing script

- 新增 scene.attach_script，只允许现有 res:// .gd 脚本和当前场景节点。
- 通过 Godot UndoRedo 设置/恢复 script 属性；真实 Godot smoke 已覆盖 apply/rollback。
- Scriptless 节点的真实 attach → rollback 已验证恢复为无脚本；远程 GitHub Actions 首次运行仍待确认。

## 2026-09-30 resource preview

- 新增 resource.replace_reference preview，读取受限 tscn/tres/res 文件，校验明确 from/to 引用并返回文件 revision 与匹配数量。
- GDScript resources/read 只读路由已解析通过；资源 apply/rollback 已通过受限原子替换、file revision guard 和真实 smoke。

## 2026-09-30 resource apply verification

- resource.replace_reference 已支持 revision guard、临时文件原子替换和原始内容 rollback。
- Godot 4.7.2 smoke 已验证 resource apply 后内容变化、rollback 后恢复。

## 2026-09-30 task timeline

- TaskState 增加 task step operationId 和 timeline 事件，覆盖 running、succeeded、failed 以及 pause/resume/cancel 状态事件。
- 重启恢复测试保持通过，task_status 可同时返回 lease owner、expiresAt、recoverable 和 timeline。

## 2026-09-30 task lease heartbeat

- TaskCoordinator 为显式和多步骤任务 lease 启动 TTL/3 heartbeat，自动调用 lease store renew 并持久化新的 expiresAt。
- heartbeat 停止、续租失败和任务释放不会留下活动定时器；timeline 增加 lease_acquired、lease_renewed、lease_renew_failed、lease_released、lease_reclaimed 事件。
- 自动化回归通过：60/60 tests、typecheck、build。

## 2026-10-01 task lease recovery

- Heartbeat 续租失败自动将 active task 转为 paused，保留 recoverable=true，并记录 lease_renew_failed/paused 错误证据。
- 修复同一 coordinator 持有的过期 lease 无法接管问题；reclaim 事件现在包含 previousOwnerId、ownerId 和 lease_expired、lease_missing 或 lease_replaced 原因。
- lease 仍有效的 transient renew failure 可由原 owner resume；成功续租后记录 lease_recovered，并保留原 TTL heartbeat 周期。
- 步骤执行期间 lease 失败时，后续步骤成功/失败处理保留 paused 状态；短 TTL 不会被 advance_task 重置为默认 heartbeat TTL。
- 本地目标回归通过：63/63 tests；typecheck/build 正在进行本轮最终验证。

## 2026-10-01 interrupted task step recovery

- 进程重启接管后，遗留 running step 的旧 operationId 会产生 `step_interrupted` timeline 事件，再以新 ID 重试。
- 同一 coordinator 并发推进同一 task 时稳定返回 `PROJECT_BUSY`，避免把仍在执行的步骤误判为 crash recovery。
- `task_timeline` 可按旧 operationId 查询 running/interrupted 证据；定向回归通过。

## 2026-09-30 task timeline query

- 新增只读 `task_timeline` MCP 工具，支持 `stepId`、`operationId`、`eventTypes`、ISO `from/to` 和 `limit` 过滤。
- 返回任务状态、过滤后事件、总数、返回数和截断标记；回归测试覆盖 lease 事件和时间范围。

## 2026-10-01 task operation timeline filter

- `task_timeline` 增加精确 `operationId` 过滤，可只取某一步的一次执行尝试及其 running/succeeded/failed 证据。
- 回归测试用同一 task 的两个 step 验证 operationId 不会混合事件。

## 2026-09-30 input action persistence

- 新增只读 `/v1/input-actions/read`，返回 action 是否存在、deadzone、受限 key event 摘要和 `project.godot` revision。
- `project.input_action.add_key` preview 读取并锁定 project settings revision，拒绝重复 physical key；apply 通过 `ProjectSettings.save()` 持久化，rollback 在 revision 未变化时恢复原 action 设置。
- TypeScript 契约、HTTP bridge、Fake bridge 和真实 Godot 4.7.2 smoke 均覆盖 apply/rollback；当前 `npm test` 57/57、typecheck、build 通过。

## 2026-10-01 input action removal

- 新增受限 `project.input_action.remove_key`，只允许安全 action 名和 1..10000 的 physical keycode；缺失或重复匹配按键会拒绝。
- Preview 锁定 `project.godot` revision；apply 从现有事件数组删除唯一 InputEventKey，rollback 恢复完整原始 action 和 deadzone。
- 自动化与真实 Godot 4.7.2 smoke 覆盖 add/remove apply/rollback。

## 2026-09-30 Linux CI hardening

- 复盘远程 run `36704166909`：Linux Godot 运行场景子进程时缺少 X11 display，导致 diagnostics warning 未返回。
- smoke 显式使用 Godot `--display-driver headless` 与 `--audio-driver Dummy`；GitHub Actions 安装 `xvfb` 并通过 `xvfb-run` 启动 smoke。
- 本地 Godot 4.7.2 smoke 已通过；修复后的远程 Actions run `36741526625` 已通过。

## 2026-09-30 Linux CI verification

- GitHub Actions run `36741526625` 的 `check` 与 `godot-runtime` 均成功。
- Godot runtime smoke 覆盖 search、context、scene/property/script/resource/input apply/rollback、diagnostics 和 operation history。
- smoke 进程组清理、硬超时和 artifact 日志均已验证，远程 runner 不再被孤儿 Godot 进程长期占用。

## 2026-10-01 Godot version matrix

- CI 扩展为 Godot 4.5.1 与 4.7.2 双版本 smoke；artifact 名称包含版本和 run ID。
- 修正 job 级 `GODOT_DIR` 不支持 `runner` context 的 workflow parse failure。
- 远程 run `36802723876` 中 check、Godot 4.5.1 和 Godot 4.7.2 全部成功。

## 2026-09-30 project lease

- 新增 FileProjectLeaseStore 和 InMemoryProjectLeaseStore，使用状态目录独占文件实现跨进程租约。
- ChangeCoordinator 的 apply/rollback 自动获取 30 秒短租约；已有 leaseId 会验证 owner/过期时间。
- 并发 owner 返回 PROJECT_BUSY，过期租约可回收；任务编排和当前 57 个测试全部通过。
- 新增 acquire_task_lease、renew_task_lease、release_task_lease、task_status；显式 lease 可跨多个 task 步骤保持并续租。
- task advance 在没有显式 lease 时使用操作级短租约，避免进程崩溃后阻塞任务恢复。

## 2026-09-30 run_scene implementation

- 新增 `run_scene` MCP 工具和 `RunSceneInput` 契约，仅接受不含遍历的 `res://` `.tscn` 路径。
- HTTP bridge 新增 `/v1/run/scene` 并复用 run/status 轮询；ChangeCoordinator 为指定场景运行生成审计记录和诊断关联。
- Godot 插件使用 `EditorInterface.play_custom_scene`，拒绝不存在场景、并发运行和不安全路径。
- 多步骤任务新增 `run_scene` 步骤，持久化 scenePath/timeoutMs，并兼容旧任务 JSON。
- 自动化回归已通过：当前 57/57 tests、typecheck、build。
- 真实 MCP + Godot 4.7.2 验收通过：`run_scene` 返回 stopped、res://main.tscn、custom scene requested 与 fixture 输出；非法遍历路径被工具层拒绝；任务中的 run_scene 步骤返回 completed/succeeded。

## 2026-09-30 multi-step task verification

- 新增受限多步骤任务编排：active/paused/completed/failed/cancelled 状态机，步骤只允许 apply_plan、rollback_plan、run_current_scene 和 run_scene。
- 任务状态以 JSON 持久化到项目内 .godot-safe-change/tasks/，重启后 get_task 可恢复；崩溃遗留的 running 步骤可重试。
- 支持 pause/resume/cancel 与失败重试（每步最多 3 次）；所有步骤复用既有 confirm、expected revision、UndoRedo 与审计守卫。
- 新增 create/get/advance/pause/resume/cancel 六个 MCP 工具；当前 npm test 57/57、typecheck、build 通过。
- 真实 MCP + Godot 4.7.2 验收通过：apply 步骤经真实 UndoRedo 应用（revision 1865036137 变化），run 步骤返回 stopped 与 fixture 输出；暂停后 advance 被拒绝 TASK_INVALID_STATUS，恢复后继续；取消后剩余步骤标记 cancelled；重启 MCP 服务器后 get_task 从磁盘恢复任务状态。

## 2026-09-30 persistent audit

- 新增 FileOperationAuditStore，按项目根哈希写入用户状态目录 JSONL，不修改 Godot 项目文件。
- 每个 operation 写入 running 和完成事件，重启后按 operationId 恢复最新状态。
- 生产入口已注入文件 store；测试默认使用内存 store，新增跨实例恢复和 interrupted running 测试。

## 2026-09-30 script apply verification

- script.replace_range 已支持受限 .gd 路径、1-based 行范围、expectedFileRevision 和 before/after diff。
- Godot 插件使用临时文件和 DirAccess.rename_absolute 原子替换；rollback 恢复原始内容并返回 fileRevision。
- 真实 MCP + Godot 4.7.2 验证通过：文件 apply 后内容变化，rollback 后恢复原文；无任意 GDScript、shell 或不受限文件写入。

## 2026-09-30 script preview

- 增加受限 script.replace_range 操作，只允许 res:// 下的 .gd 文件和 1-based 行范围。
- Godot EditorPlugin 新增只读 /v1/scripts/read，返回内容和文件 revision；MCP preview 返回 before/after 行级 diff。
- 真实 Godot 4.7.2 + MCP 验证通过：diagnostic_scene.gd preview 返回 expectedFileRevision 356683845，未产生文件写入。
- 原子 apply、revision-guarded rollback 留在下一轮，避免在未完成写入验证前扩大风险。

## 2026-09-30 diagnostic repair verification

- 诊断条目支持 source、line、NodePath、最近 mutation operationId 和受限 repairHint。
- 新增 preview_diagnostic_repair，只接受明确的 scene.create_node hint，不猜测、不直接执行修复。
- 真实 MCP + Godot 4.7.2 验证通过：warning 关联到 res://diagnostic_scene.gd:7 和 NodePath .，并生成 RepairMarker preview；operation_history 同时返回完整生命周期。

## 2026-09-30 operation audit

- 为 preview、confirm、apply、rollback、run 增加内存审计记录和 UUID operation ID。
- 审计记录保存输入、输出、项目根、planId、状态、时间戳和稳定错误信息。
- 新增只读 operation_history MCP 工具，支持按项目查询最近操作和验证证据。
- 自动化回归通过：20/20 tests、typecheck、build；诊断到节点/脚本行的关联仍是下一阶段。

## 2026-09-30 search/context verification

- 中断前已存在并保留 project-index 实现，覆盖场景、节点、脚本、资源、signal、input、截断和符号链接安全。
- 完成 GDScript EditorPlugin 场景树索引、选中节点安全属性和 /v1/search 路由。
- 真实 MCP + Godot 4.7.2 验证通过：node Main、script diagnostic、scene main、resource theme 均返回结果。
- editor_context 返回 connected、完整节点数量和属性结构；未增加任意脚本执行或写文件能力。

## 2026-09-30 rollback verification

- 新增 rollback_scene_change、回滚契约、revision 守卫和结构化 rollback report。
- Godot 4.7.2 runtime 首次暴露 EditorUndoRedoManager 没有 undo 方法；随后改为 get_object_history_id + get_history_undo_redo 后通过真实回滚。
- 真实 MCP 验收通过：apply revision 3568054998，rollback revision 恢复到 1865036137，返回 rolled_back。
- rollback 仍保持 planId 和 applied revision 守卫，不允许撤销用户后续修改。

## 2026-09-29 runtime verification

- 找到本机 Steam 安装的 Godot 4.7.2.stable.steam.ed1daf0bf，并用 headless Editor 加载插件。
- 真实 Godot context 路由返回 connected；scene.create_node 经 EditorUndoRedoManager 应用成功，revision 从 1865036137 变为 4061296536。
- 真实 MCP 端到端调用顺序通过：editor_context → preview_scene_change → confirm_scene_change → apply_scene_change → run_current_scene。
- run_current_scene 返回 stopped，输出包含 fixture scene started，errors 为空。
- 修复 MCP 项目根路径的 realpath 规范化；/tmp 输入现在可连接 macOS 上的 /private/tmp Godot 项目。
- headless dummy renderer 的 texture_2d_get 警告不影响链路结果，已记录为环境限制。

## 2026-09-29

- 已阅读 `README.md` 和 `docs/PLAN.md`，确认目标是第一条安全、可验证的 Godot 开发垂直链路。
- 已加载 cook、planning-with-files、TDD、TypeScript、API/interface、mcp-use 和 Context7 相关规范。
- 已用 Context7 查询当前 `mcp-use` 与 Godot 4.5 文档。
- 已完成项目结构和依赖基线盘点。
- 已确认当前环境没有可执行的 Godot CLI；真实插件链路需在具备 Godot 4.x 的环境验收。
- 已确认现有桥接、插件和变更契约仍是占位/草案，尚未形成安全写操作闭环。
- 基线 `npm run typecheck` 通过；一次依赖检索正则失败，已改用简单模式继续。
- 已新增 Node 原生测试配置和第一组垂直链路测试；npm test 红灯，失败点集中在预期的缺失契约与实现。
- 已实现领域契约、ChangeCoordinator 和 HttpGodotBridge；应用层与 HTTP 桥接测试已转绿。
- 当前唯一失败是插件安全边界测试，因为 plugin.gd 仍然是占位实现。
- 已实现 GDScript TCPServer 路由、EditorInterface 上下文、EditorUndoRedoManager 应用和当前场景运行诊断入口；插件边界测试已转绿。
- 已接入 MCP 工具、结构化输出和运行状态轮询；mcp-use 类型检查通过。
- 已先写运行轮询红灯，再实现启动后查询 run/status；npm test 当前通过：7 个测试全部通过。
- 已运行 build 并启动 127.0.0.1:3100 的开发服务器；npx mcp-use client 因 EALLOWSCRIPTS 无法自动安装可选客户端。
- 已改用公开 MCP HTTP 端点验证 initialize、tools/list、resources/list、resources/read 和 editor_context 的 EDITOR_UNAVAILABLE 错误路径。
- 已补齐能力资源、README、插件说明、测试边界、Godot fixture 和 UTF-8 安全的字节缓冲解析。
- 最终回归通过：npm test 7/7、npm run typecheck、npm run build；真实 MCP HTTP 端点也验证了工具/资源清单和 EDITOR_UNAVAILABLE 错误路径。
- 当前完成边界：本机没有 Godot 4.x CLI，尚未实际加载 EditorPlugin、执行 UndoRedo 或运行 fixture；这些步骤已写入 tests/README.md，需在安装 Godot 的环境验收。

## 2026-10-01 task-level scene verification

- 已确认真实 Godot task smoke 已覆盖显式 lease、apply_plan、run_current_scene 和 operationId timeline。
- 新增目标：提供只读 verify_scene_state task step，核对节点存在和受限属性值，为任务“完成”增加实际结果断言。
- 已先写 success、missing-node、property-mismatch、unsafe NodePath 和不支持属性测试；红灯定位到缺失的 step kind、error code 和 error details。
- 已实现只读 context 验收、1e-5 浮点容差和结构化 expected/actual mismatch 证据；72 项自动化测试和 Godot 4.7.2 task smoke 已通过。
- Godot task smoke 现覆盖 lease-held `apply_plan → run_current_scene → verify_scene_state`，确认通过后完成并写入 operationId-filtered timeline。
- 最终本地检查通过：`npm test` 72/72、`npm run typecheck`、`npm run build` 和 `git diff --check`。

## 2026-10-01 task-level diagnostics verification

- 新增测试覆盖 warning threshold pass、failed run/diagnostics mismatch 和前序 runStepId 约束。
- 首轮 `npm test` 红灯定位为任务 union 缺少 `verify_diagnostics`，符合预期。
- 已完成 diagnostics schema、唯一前序 runStepId 验证、阈值比较和结构化失败证据；75 项单测、typecheck、build、diff-check 与真实 Godot 4.7.2 四步 task smoke 全部通过。

## 2026-10-01 task-level diagnostic repair preview

- 已实现 task-level repair preview：从前序 run 的诊断和诊断内/step-level 有限 `scene.create_node` repairHint 生成 plan，记录 runId 与 diagnostic，预览后暂停。
- 用户必须显式确认 plan；`apply_diagnostic_repair` 只应用任务内预览，随后可重跑并验证 diagnostics。未执行任意 GDScript 或 shell。
- 本地 79 项测试、typecheck、build、diff-check 和 Godot 4.7.2 repair workflow smoke 均通过；推送后等待双版本 CI。

## 2026-10-01 task-store concurrency regression

- GitHub Actions run `36821699283` failed `heartbeats an explicit task lease and records lease timeline events` with `ENOENT` renaming the shared task temp file.
- Added a deterministic 32-writer `FileTaskStore.save` regression; it reproduced the same `ENOENT` locally.
- Replaced the shared temp path with per-save UUID paths and serialized same-target saves; 80 tests, typecheck/build, diff-check and Godot 4.7.2 runtime smoke all pass.

## 2026-10-01 release package boundary

- Added `npm run package:check` and a CI package job. It builds, packs and validates the tarball metadata, bundled MCP entry and Godot plugin files in a temporary consumer.
- Local npm `EALLOWSCRIPTS` is handled by a tarball extraction fallback; GitHub Actions uses the real consumer install path.
- CI run `36835756490` exposed npm pack JSON polluted by the package prepare log; package smoke now parses the trailing JSON manifest.
- Package smoke now also rejects source, test, agent and planning files from the publish tarball; docs/RELEASE.md records the release gates.

## 2026-10-03 task-level script verification

- verify_script_state 已落地：项目内脚本路径、可选脚本 revision、最多 10 条 contains 和 matchCounts 断言；返回有限 observed/expected 证据，不回传脚本全文，mismatch 记录到任务 timeline。
- 本地回归通过：115 项测试、typecheck、build 和 git diff --check。
- push run 37113741094 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 30 按完成定义收尾。

## 2026-10-03 scene group management

- 已先写 scene.add_group / scene.remove_group 的 preview、apply、rollback 与重复/缺失/非法组名红灯测试。
- 已实现分组管理：context 校验、TS 与插件双端组名守卫、UndoRedo add/remove 互逆恢复；editor_context 节点快照带只读 groups 字段。
- 本地 118 项测试、typecheck、build 通过；真实 Godot smoke 覆盖 add→context 验证→rollback 与直接桥接拒绝用例，待双版本 CI 验证后收尾。
- push run 37133027593 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 31 按完成定义收尾，经 PR #18 合入 main。

## 2026-10-03 project autoload management

- 已先写 project.autoload.add / project.autoload.remove 的 preview、apply、rollback 与重复/缺失/非法名称/不安全脚本路径红灯测试。
- 已实现 autoload 管理：新只读 /v1/autoloads/read 快照路由，TS 与插件双端校验，ProjectSettings revision guard，保存失败恢复原始设置，rollback 恢复注册前状态；preview 校验目标脚本存在。
- 本地 121 项测试、typecheck、build 通过；真实 Godot smoke 覆盖 add→快照验证→重复拒绝→rollback 与直接桥接拒绝用例，待双版本 CI 验证后收尾。
- push run 37134255473 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 32 按完成定义收尾，经 PR #20 合入 main。

## 2026-10-03 scene node reorder

- 已先写 scene.reorder_node 的 preview diff、apply/rollback 生命周期与根节点/缺失/同索引/越界红灯测试。
- 已实现排序操作：context 推导兄弟顺序并校验目标索引，插件通过 UndoRedo move_child 正反向恢复，拒绝场景根与无变化排序。
- 本地 123 项测试、typecheck 通过；真实 Godot smoke 覆盖排序→context 验证→rollback 与同索引拒绝，待双版本 CI 验证后收尾。
- push run 37135337867 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 33 按完成定义收尾，经 PR #22 以 merge commit 合入 main（无 squash 冲突）。

## 2026-10-04 scene unique name management

- 已先写 scene.set_unique_name 的 preview、apply、rollback 与根节点/缺失/无变化/同名占用红灯测试。
- 已实现唯一名管理：布尔开关操作，context 推导 previous 并校验同名占用，editor_context 节点快照带只读 uniqueNameInOwner，插件通过 UndoRedo 属性正反向恢复并独立重验占用。
- 本地 126 项测试、typecheck 通过；真实 Godot smoke 覆盖启用→context 验证→rollback 与无变化拒绝，待双版本 CI 验证后收尾。
- push run 37136333892 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 34 按完成定义收尾，经 PR #24 以 merge commit 合入 main。

## 2026-10-04 first-run dogfood (offline, no Godot editor)

- 按 CLIENTS.md 全新 clone → npm ci → build → dev -- --no-open 全流程计时：clone 3s、安装+构建 8s（本机有 npm 缓存，真实新用户更慢）、端点 200。
- 发现 1：本机 8765 被无关 Python 服务占用时，桥接返回 HTML，用户看到费解的 JSON 解析错误。已修复：非 JSON 响应返回可操作的 EDITOR_UNAVAILABLE 提示（端口占用或插件未启用）。
- 发现 2：插件桥接端口硬编码 8765，端口冲突无逃生门。已修复：插件读取可选 godot_safe_change/bridge_port 设置（默认 8765），服务端 GODOT_BRIDGE_URL 配对，CLIENTS.md 新增排障章节。
- 发现 3：.env.example 中 GODOT_BRIDGE_URL 仍标注 "Reserved for the future"，与现状不符，已更正。
- 离线验证：search_project、find_references 经本地只读索引正常工作；project_overview 依赖编辑器 context，离线返回 EDITOR_UNAVAILABLE（文案已随本次修复变得可操作）。

## 2026-10-04 script file creation

- 已先写 script.create_file 的 preview/apply/rollback 与已存在/遍历路径/非 .gd/空内容/超长内容红灯测试。
- 已实现脚本创建：res:// .gd 路径与内容双端校验，原子写入复用 _atomic_replace_script，回滚在内容哈希未变时删除创建的文件（用户修改后拒绝删除），coordinator file-revision 重读分支覆盖 create。
- 本地 129 项测试、typecheck 通过；真实 Godot smoke 覆盖创建→读取验证→重复拒绝→rollback 删除，待双版本 CI 验证后收尾。
- push run 37138962606 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四个 job 全部通过；Phase 35 按完成定义收尾，经 PR #27 以 merge commit 合入 main。

## 2026-10-04 create_node type expansion

- safeNodeTypeSchema 与插件 ALLOWED_NODE_TYPES 同步扩展九种游戏常用类型，未知类仍被 schema 拒绝。
- TypeScript 回归逐类型断言创建预览；真实 Godot smoke 覆盖 Sprite2D/Timer 的创建→context 类型验证→rollback。
- commit `ab4277e` 的 PR #29 通过 CI run `37139694855` 的 check、package boundary、Godot 4.5.1 和 Godot 4.7.2 四项 job，并以 merge commit `7b9fabe` 合入 main；Phase 36 按完成定义收尾。

## 2026-10-04 bounded project.setting.set

- 新增严格 `project.setting.set`：只允许 `application/run/main_scene`、`display/window/size/viewport_width`、`display/window/size/viewport_height`；禁止任意 ProjectSettings key、Variant、额外字段和 no-op。
- 这是项目级 lifecycle，当前场景可以不存在；未配置 main scene 的 `/v1/project-settings/read` snapshot 固定为 `exists=false`、`value=null`。main scene 写入必须指向存在的项目内 `res://` `.tscn`；viewport 必须是 1..16384 的整数。TypeScript/Zod 和 Godot 插件分别校验 key、类型、路径和范围。
- `/v1/project-settings/read` typed snapshot 的 revision 来自完整 project.godot 字节；插件另用 `ConfigFile` 从磁盘读取 typed value，在 `ProjectSettings.save()` 后独立验证读回。apply/rollback 保存原始和尝试字节，失败时用临时文件和原子替换按字节恢复。
- 保存、读回或 rollback 恢复无法验证时，结构化错误返回 `recoveryRequired` 和 `phase`；待恢复状态会阻止新的 project-setting apply。外部编辑会使 rollback 返回 `REVISION_CONFLICT`，并保留用户当前字节，不覆盖外部内容。
- 本节记录受限实现和已有证据范围，不表示完成了完整安全审计。
- 本地和远程检查结果沿用本节原有记录；本次文档更新不新增或推断任何 CI 结果。
- PR #30 已以 merge commit `c8fad0d993af5e288a11bb24d916ec107c173f4d` 合入 `main`，随后 PR #31 以 merge commit `e3524220656dfd612fbc2726937b9768322d7936` 合入最终收尾记录；PR #32 修正了该记录的最终 tip 表述，Phase 37 按完成定义收尾。

## 2026-10-04 project.setting.set persistence hardening

- project-level settings lifecycle 已与当前编辑场景解耦；无场景 fixture 现在真实执行 read → preview → confirmation → apply → independent bytes/revision readback → rollback。
- no-scene fixture 移到主 fixture 的同级临时目录，并对 macOS `/var`/`/private/var` 路径差异统一使用 Godot 返回的 canonical project root；主 scene smoke 的 direct bridge 请求也使用 canonical root。
- 未配置 `application/run/main_scene` 真实返回 `exists=false,value=null`，首次设置 `res://instance_source.tscn` 后回滚恢复原始 bytes 和 absent semantics；viewport bytes 与独立 Node SHA-256 revision 也已断言。
- 增加缺省 viewport key 等于内建默认值的 coordinator no-op 回归测试；当前本地 `npm test` 为 145 项全通过。
- coordinator 现在即使 bridge 的 `recoveryRequired` 错误缺少 `currentRevision` 也会保留 applied-plan ownership；rollback retry 会重新读取 setting revision 后再发送 guarded recovery 请求，并有回归覆盖。
- 本地 `typecheck`、`build`、`package:check`、`release:check`、smoke syntax、`git diff --check` 全通过；本机 Godot 4.7.2 全量 runtime smoke 通过。
- feature branch CI run `37274338265` 的 `check`、`npm package boundary`、Godot 4.5.1 runtime 和 Godot 4.7.2 runtime 全部成功；PR #34 已以 merge commit `076be0e3a12f8510bd6a8c82b8ad5e993e5c1eac` 合入 protected `main`。
- 证据收尾 PR #35 的 CI run `37276309244` 通过四项 required jobs，并以 merge commit `826befbaeaf97a878c21ec89577b9e647f95a22e` 合入 `main`。
- recovery ownership 修复 commit `d89bd6791c1f88991bf311dd3bdc19ff9a8a8aea` 的 PR #36 通过 CI run `37283430277` 的四项 required jobs，并以 merge commit `0efb95d476489eff94b9a48345443a2995877c1d` 合入 protected `main`；该修复覆盖缺少 `currentRevision` 时保留 applied-plan ownership、rollback retry 刷新 revision，以及外部编辑 `REVISION_CONFLICT` 的原样传播。
- 本地 `main` 已同步到 `origin/main` 的 `0efb95d`，working tree clean。
- 本阶段仍是受限实现与验证记录，不表示完成了完整安全审计；filesystem TOCTOU、跨进程 recovery journal、跨平台 rename durability 和真实 save-failure injection 仍作为限制保留。

## 2026-10-05 persistent recovery journal 与完整深度扫描

- pending 的 project.setting.set recovery 现在镜像到 `res://.godot/godot-safe-change/project-settings-recovery.json`；插件启动时扫描 journal：文件仍等于 captured applied bytes 时按原子的字节恢复路径还原原始 bytes 并清除 journal；文件已是原始 bytes 时仅清除 journal；文件与两者都不同（外部编辑）时以 `phase=external-edit` 采纳为 pending recovery，保留用户字节并继续阻断新的 project-setting apply。
- `/v1/context` 暴露只读 `projectSettingRecovery` 状态（pending/settingKey/phase），新增 bridge 路由 `POST /v1/project-settings/recovery` 只读报告状态，`action=scan` 时重跑启动扫描；editor context contract 相应增加 optional 字段。
- journal 恢复只在当前 bytes 与 captured applied snapshot 完全一致时写回 captured original bytes，不会覆盖任何外部编辑；journal 位于项目 `.godot` 缓存目录内，随项目隔离、clean 完成即删除；这是单项目内的崩溃恢复，不是跨编辑器锁。
- runtime smoke 新增 journal 阶段：启动自动恢复（journal 清除、snapshot 回到 640）、外部编辑采纳（bytes 逐字节保持、context 报 pending、经 MCP 工具的新 apply 被 `OPERATION_REJECTED` 阻断）。
- 本地验证：145 项测试、typecheck、build、package:check、release:check、smoke syntax、`git diff --check` 全通过；本机 Godot 4.7.2 全量 runtime smoke（含 journal 阶段）通过。
- Mimosa 深度扫描完成：scan id `scan-2026-10-05T11-42-28.713Z-2ac030a7df9a`，seal `sha256:1780c3cf932d5b45820d72b993268e8fead51d1cc8145c043c56ef54c4e91ce1`，0 findings、116 个依赖包 0 告警；证据边界为 static-only，不替代 runtime smoke，也不等同于完整安全审计。
- 仍保留的限制：filesystem check-then-rename TOCTOU、跨平台 rename durability、无生产 save-failure injection；journal 为进程崩溃恢复，非跨编辑器并发锁。
- 持久化 recovery journal 的 PR #38 通过 CI run `37307739752` 的四项 required jobs（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime），并以 merge commit `4e5b02185bc09f3c1cfcac78e57501000bee239e` 合入 protected `main`；本地 `main` 已同步到该 tip，working tree clean。
- v1.2.0 已正式发布：tag `v1.2.0` 指向 release commit `33a1bd68174e129cbd3514935c84299bff8577df`（CI run `37309602680` 四项 required jobs 全绿）；GitHub Release 已创建；npm registry `latest` 现为 `1.2.0`，tarball shasum `b0f0aebfaee952afb3fa938ac9e5d7207efa6354`，与发布前人工核验的包边界一致（16 个文件，无源码/测试/文档/CI 泄漏）。

## 2026-10-05 uid:// main scene 支持

- `project.setting.set` 的 `application/run/main_scene` 现在接受 `uid://` 场景引用：TypeScript 契约增加 path|uid 联合（uid 形如 `uid://<identifier>`），coordinator 对 uid 输入跳过本地 readResource 存在性检查（TS 侧无法解析），由插件用 `ResourceUID.text_to_id/has_id/get_id_path` 权威解析并要求解析结果是存在的项目内 `.tscn`。
- 快照按原样回读 persisted path 或 uid；写入保持用户提供的原始形式；这同时修复了 Godot 4.4+ 项目把 main scene 存成 uid 时 typed snapshot 契约校验失败的问题。
- fixture `instance_source.tscn` 固定 uid `uid://cl4wq1e801cq5`；新增 vertical-link 回归（uid 生命周期、persisted uid 快照 no-op、malformed uid 契约拒绝），本地 147 项测试通过。
- runtime smoke 新增 uid 阶段：uid apply 持久化 `run/main_scene="uid://cl4wq1e801cq5"`、snapshot 原样回读、rollback 恢复原始 bytes；未注册 uid 在插件侧 apply 被稳定拒绝为 `VALIDATION_FAILED` 且文件不变。本机 Godot 4.7.2 全量 smoke 通过。
- 其余键值约束、三键 allowlist、revision/lease/recovery 语义不变；本条目仍不构成完整安全审计。
- PR #43（head `c10d8c5532216d29219283345fceb0648abf2a98`）的 CI run `37317993227` 四项 required checks 全部通过，并以 merge commit `810229c1006bc02fbe494511e98a1a8b791f5868` 合入 protected `main`；本地 `main` 已同步且 working tree clean。uid 支持后续随 v1.3.0 正式发布（见下条目）。

## 2026-10-05 v1.3.0 发布

- 发布 PR #45（head `ebe4fa74f4745c862ca682efb6ff844ae0b4c9fa`）CI run `37335844387` 四项 required checks 全绿，以 merge commit `b232e80` 合入 protected `main`；版本 bump 到 1.3.0、CHANGELOG 日期化、uid 条目从 Unreleased 移入 1.3.0，并附 provisional manifest 保证发布分支测试全绿。
- tag `v1.3.0` 打在 release head `32f8c8633803799d87fe6852a4e6ed7909dc8e5d`；GitHub Release 已创建：https://github.com/LJH-snow/godot-safe-change-mcp/releases/tag/v1.3.0。
- manifest 定稿 PR #46 以 merge commit `1d536b7` 合入：`docs/releases/v1.3.0.json` 指向发布 run `37335844387`；`npm run release:check` 通过。
- npm 发布由用户完成交互式 OTP 认证后成功：`+ godot-safe-change-mcp@1.3.0`；registry 核验 `dist-tags.latest = 1.3.0`，tarball shasum `cc37668ff71304f20d7ab74eebc78187ce7f0dfb`，与发布终端输出一致；包边界仍为 16 个文件，无源码/测试/内部文档泄漏。
- 发布前 Mimosa 深度扫描重跑完成（scan id `scan-2026-10-05T15-07-24.744Z-9c70ca31ca85`，seal `sha256:d05e7b7a8351c5f3427583b225e748f5ddab3df284ec29337670d97843429798`，0 findings、116 依赖包 0 告警）；static-only 边界不变，不宣称完整安全审计。

## 2026-10-06 真实权限驱动的 save/rollback 失败注入

- runtime smoke 以目录权限真实注入两类此前只有状态机/fake 覆盖的失败：apply 期间项目目录只读使 `ProjectSettings.save()` 失败（`OPERATION_REJECTED` + `phase=save` + `recoveryRequired=false`，文件字节不变、无 pending recovery、权限恢复后同一 plan 重试成功）；rollback 期间目录只读使临时文件恢复失败（`phase=rollback` + `recoveryRequired=true`，pending recovery 镜像到 journal，applied 值可读，权限恢复后 retry 完成并恢复原始 bytes）。
- 实证发现：Godot 4.7.2 的 `ProjectSettings.save()` 以重建文件方式写入——只读文件（0o444）拦不住持久化，只有只读目录（0o555）能阻断 save 与恢复写入；journal 位于 `.godot` 子目录，权限独立于项目根，真实 rollback 失败时仍能成功写入。win32 跳过注入阶段。
- 本地验证：`npm test` 147 项通过、typecheck、build、package:check、release:check、smoke syntax、`git diff --check` 全部通过；本机 Godot 4.7.2 全量 runtime smoke（含两个注入阶段）通过。
- PR #48 CI run `37341355376` 四项 required checks 全部通过（Godot 4.5.1 runtime 同时通过，证明目录权限注入在双版本行为一致），并以 merge commit `bfeee45d000153225586c12fb1ae67286d9ccf05` 合入 protected `main`。

## 2026-10-06 跨编辑器变更串行化与 pre-mutation journal 采纳

- 插件为所有 apply/rollback 增加建议性项目变更锁（`.godot/godot-safe-change/change-owner.lock` 原子目录创建 + owner.json + 30 秒 TTL）：第二个活跃编辑器收到 `PROJECT_BUSY` 与 owner 详情；过期锁移除并接管；锁不可用时警告并退回 revision guards。
- 无内存变更状态的编辑器在 mutation 前重扫 recovery journal：另一编辑器崩溃遗留的 pending recovery 会被先采纳并阻断 mutation，不再覆盖恢复目标状态；这补上了“编辑器 B 不知道编辑器 A 有 pending recovery”的真实缺口。
- pending recovery 对其他 apply 的拒绝改为 `PROJECT_BUSY` + `phase`（不再携带 `recoveryRequired`），coordinator 不再把从未写入的计划误标为 applied/recoveryRequired；runtime smoke 的 journal 阻断断言同步更新。
- runtime smoke 新增三阶段（活跃外部锁拒绝、过期锁接管、干净编辑器 pre-scan 采纳 external-edit journal 后恢复-清理-重新 apply/rollback）；本机 Godot 4.7.2 全量 smoke 通过，147 项测试与全部本地门禁通过。
- 保留边界：change lock 是建议性串行化（TTL 内崩溃接管），不是分布式锁；rollback 所有权仍按编辑器本地 applied state 与 revision guard 约束；本条目不构成完整安全审计。
- PR #50 CI run `37418881780` 四项 required checks 全部通过，并以 merge commit `98a1c7bd4863a67b32b01b2c4ed4b47458eb4944` 合入 protected `main`；本地 `main` 已同步，working tree clean。

## 2026-10-06 诊断修复闭环：apply 步骤串联 rerun 与阈值验证

- `apply_diagnostic_repair` 步骤新增可选 `rerunDiagnostics` 策略：确认后的修复计划应用成功后，在同一步骤内重跑原 run 步骤引用的场景（run_scene 复用其 scenePath）并按 maxErrors/maxWarnings 阈值验证 rerun 诊断；`rerun.passed`、`rerunRunId`、计数与阈值进入 step result 证据。诊断→修复预览→确认→应用→重跑→验证的闭环现在可以由一个 apply 步骤完成。
- 重试语义保持可恢复：阈值验证失败按既有 retry budget 重试；重试时对同一 planId 的 `PLAN_ALREADY_APPLIED` 视为 apply 已成功，只重跑与重新验证，不重复应用修复计划。
- 新增两个 TaskCoordinator 回归；smoke 的 repair 任务 apply step 启用该策略并在真实 Godot 4.7.2 链路上验证（通过真实桥接重跑 main.tscn）。149 项测试、typecheck、build、package:check、release:check、`git diff --check` 全部通过。
- 确认门控、revision guard、project lease 与审计路径全部复用，未扩大写入面；本条目不构成完整安全审计。
- 保留边界：verify 阶段读回不匹配与部分写入状态仍无真实注入；journal 持久化要求 `.godot` 子目录可写；本条目不构成完整安全审计。

## 2026-12-09 已应用计划栈、accept 与计划持久化

- 修复多步开发的核心阻塞：此前一个计划 apply 后，同项目其他计划必须等它 rollback 才能 apply，且没有“接受”出口。现在已应用计划按项目入栈（最多 20 个），rollback 后进先出，`accept_scene_change` 定稿指定计划及更早计划并释放插件回滚状态。
- 计划与已应用栈从进程内存迁移到 `FileChangePlanStore`（MCP 状态目录、原子写入、加载校验），MCP 重启后已确认/已应用计划不丢失。
- 插件以快照/恢复既有 `last_*` 字段实现栈，未改动任何单个操作的 apply/rollback 代码路径；新增 `POST /v1/changes/accept` 只释放内存状态，不修改场景或文件。
- 本地验证：157 项测试、typecheck、build；本机 Godot 4.7.2 全量 runtime smoke（含两个新阶段）通过。
- 保留边界：rollback 仍需同一编辑器会话；计划文件不自动清理；不构成完整安全审计。
- PR #54 CI run `48185080617` 四项 required checks 全部通过（含本地未跑的 Godot 4.5.1 runtime），并以 merge commit `7f1023f77c0be8f28bb17d898a7f4813a3e1f305` 合入 protected `main`；本地 `main` 已同步。

## 2026-12-09 v1.4.0 发布

- 按 `docs/EXECUTION_PLAN.md` 自主执行：Phase 0 合并 #56（FAQ 1.3.0，merge commit `89ca063`）与 #57（执行计划，merge commit `e7bb552`）。
- 发布 PR #58：server 版本改为从 `package.json` 导入、`plugin.cfg` 对齐 1.4.0、新增版本一致性测试，CHANGELOG 日期化；CI run `48306935269` 四项全绿，merge commit `66d08b7`。tag `v1.4.0` → release head `96cebfd`；GitHub Release：https://github.com/LJH-snow/godot-safe-change-mcp/releases/tag/v1.4.0。manifest 定稿 PR #59（merge commit `2375351`）。
- 直接对 release head dispatch 的 run `48306712882` 因 manifest 尚未存在而在 check job 失败（与 v1.3.0 的 provisional 流程一致），最终 manifest 指向 #58 的全绿 run。
- 用户完成 npm OTP 发布；registry `latest = 1.4.0`，shasum `a54fc6f9b8015a26d948f369069cec0379334c78`，16 个文件；`gitHead` 为 `cf84327`（仅多不进包的 docs 文件）。FAQ 安装版本更新为 1.4.0。
- 本机注意：Node 26 下 `npm run package:check` 的嵌套 `npm install` 偶发静默失败，直接 `node scripts/package-smoke.mjs` 与发布时的 `prepublishOnly` 均通过；CI 包边界 job 为准。

## 2026-12-09 Phase 46 计划文件保留与清理

- `FileChangePlanStore` 此前为每次 preview 写一个计划文件且从不删除；现在按状态与 mtime 清理：accepted/rolled_back 默认 7 天，preview/confirmed 28 天，applied 与已应用栈内 id 永不删除，损坏记录与残留临时文件一并清理。
- 清理由 preview 后的节流触发（每项目每进程 10 分钟一次），失败不影响 preview；`GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS=0` 关闭。
- 本地验证：165 项测试（新增 6 项）、typecheck、build、package smoke、release:check、`git diff --check` 通过；插件未改动，runtime smoke 交由 CI 两个 Godot 版本覆盖。
- 保留边界：清理基于文件 mtime 的建议性策略，删除前复核 mtime 但不是跨进程锁；不构成完整安全审计。
- PR #61 CI run `48310511987` 四项 required checks 全部通过，并以 merge commit `661edfcf13d47afc62e2c6613a712f24fdf32662` 合入 protected `main`。

## 2026-12-09 Phase 47 编辑器重启后回滚设计调研

- 新增 `docs/design/persistent-rollback.md`：编辑器重启后插件内存中的 `last_*`、栈快照与 UndoRedo 位置全部丢失，rollback 只能返回 `PLAN_NOT_APPLIED`，accept 是唯一出口。
- 推荐：先做 D（插件会话 id + `EDITOR_SESSION_ENDED`，约 0.5–1 天）；A（文件类持久 journal，约 2–3 天）需同时决定“仅放弃栈顶”的新语义，否则混合栈中价值有限；B（场景类反向操作，约 5–8 天）暂缓。
- 按执行计划在此停下，等待用户决策。

## 2026-12-09 Phase 47 方案 D：EDITOR_SESSION_ENDED

- 用户选择先做方案 D。插件为每个编辑器进程生成 `editorSessionId` 并在 context 与 apply report 中返回；MCP 记录应用计划时的会话，编辑器重启后 rollback 直接返回 `EDITOR_SESSION_ENDED`（含应用与当前会话 id），不再出现含糊的 `REVISION_CONFLICT` / `PLAN_NOT_APPLIED`，并引导 `accept_scene_change`。
- 兼容：旧插件不返回会话 id 时 MCP 不发送该字段（旧插件会拒绝未知 rollback 字段）；pending project-setting recovery 由 journal 跨重启保留，不受会话检查影响。
- 本地验证：167 项测试（新增 2 项）、typecheck、build、package smoke、release:check、`git diff --check`；本机 Godot 4.7.2 全量 runtime smoke 通过，新增阶段真实重启 fixture 编辑器。
- 保留边界：重启后仍不能 rollback（方案 A/B 未实施）；会话 id 只用于诊断与拒绝，不是认证凭据；不构成完整安全审计。
- PR #63 CI run `48321421971` 四项 required checks 全部通过（含 Godot 4.5.1 上的真实重启阶段），并以 merge commit `a337c7ba5f51796b3bb880cd9d70c871f0068617` 合入 protected `main`。执行计划 Phase 0–47 全部结束。

## 2026-12-09 v1.5.0 发布与分支清理

- 清理已合并分支：远程 21 个已合并分支全部删除（GitHub TLS 间歇失败的分支重试后删除），远程仅剩 `main`；本地删除 20 个已合并分支，保留含未合并提交的本地 `fix/project-setting-hardening`。
- 发布 PR #65：版本 bump 到 1.5.0（package、lock、plugin.cfg），CHANGELOG 把计划保留清理与 `EDITOR_SESSION_ENDED` 移入 `1.5.0 - 2026-12-09`；CI run `48324324214` 四项全绿，merge commit `44e0fd6`。tag `v1.5.0` → release head `0bfe307`；GitHub Release：https://github.com/LJH-snow/godot-safe-change-mcp/releases/tag/v1.5.0。manifest 定稿 PR #66（merge commit `e991451`）。
- 用户在同步后的 `main` 上完成 npm OTP 发布；registry `latest = 1.5.0`，shasum `1bb08f8c1d4aec3db077519b7702e9ae191ca86e`，16 个文件，`gitHead` 为 `main` 的 `e991451`。FAQ 安装版本更新为 1.5.0。

## 2026-12-09 第二轮执行计划与 Phase 49

- 用户要求继续完善；`docs/EXECUTION_PLAN.md` 追加第 7 节第二轮：Phase 49（package smoke 环境隔离）、Phase 50（只读 `list_applied_plans`）、Phase 51（coordinator 文件 revision 分派等价整理），并列出需要用户决策的候选（场景保存、多操作计划、重启回滚方案 A/B、本地 `fix/project-setting-hardening` 分支）。
- Phase 49 定位此前本机“静默失败”的根因：外层 `npm run -s` 把 `npm_config_allow_scripts` 与 `npm_config_loglevel=silent` 传给嵌套 `npm install`，`EALLOWSCRIPTS` 的错误文本被吞掉导致回退分支失效。嵌套 npm 改用剔除这些继承变量的环境后，三种调用方式均通过。
- PR #68 CI run `48337301698` 四项 required checks 全部通过，并以 merge commit `242d5b4` 合入 protected `main`。

## 2026-12-09 Phase 50 list_applied_plans

- 新增只读工具 `list_applied_plans`：Agent 可以在 MCP 或编辑器重启后直接看到已应用计划栈、哪个计划现在能回滚，以及其他计划被什么阻挡（`not_latest`、`editor_session_ended`、`editor_unavailable`），不再靠试错。
- 本地验证：169 项测试（新增 2 项）、typecheck、build、package smoke（`npm run -s package:check`）、release:check、`git diff --check`；本机 Godot 4.7.2 全量 smoke 通过（计划栈阶段与重启阶段新增断言）。
- PR #69 CI run `48338168337` 四项 required checks 全部通过，并以 merge commit `0423577` 合入 protected `main`。

## 2026-12-09 Phase 51 文件 revision 分派整理

- apply 与 rollback 各自重复的“文件类操作 kind 列表 + 快照读取嵌套条件”收敛为 `readFileRevisionSnapshot`，行为不变；169 项测试不改断言通过。
- PR #70 CI run `48338813172` 四项 required checks 全部通过，并以 merge commit `952b734` 合入 protected `main`。第二轮 Phase 49–51 全部完成；`list_applied_plans` 与 package smoke 修复属于 Unreleased，尚未发布到 npm。

## 2026-12-09 Phase 52 scene.save

- 用户同意新增 `scene.save`。场景类修改此前只在编辑器内存中，不手动保存就会丢；现在可以经预览与确认把当前打开的场景保存到它的 `.tscn`，回滚恢复保存前的原始字节（文件自保存后未被改动时），不碰内存场景。
- 实现复用插件 resource 类的字节恢复路径与 MCP 的 `readFileRevisionSnapshot`（Phase 51 整理后只需改一处）。
- 真实 Godot 4.7.2 实测：保存后的 `.tscn` 节点行带 `unique_id` 属性，smoke 断言按节点名与类型匹配；回滚后文件与原始字节完全一致，headless 编辑器未因磁盘写回而重载场景。
- 本地验证：172 项测试（新增 3 项）、typecheck、build、package smoke、release:check、`git diff --check`；本机 Godot 4.7.2 全量 smoke 通过。
- PR #72 CI run `48342233690` 四项 required checks 全部通过（scene save 阶段在两个 Godot 版本上均通过），并以 merge commit `4e49b60` 合入 protected `main`。

## 2026-12-10 v1.6.0 发布

- 发布 PR #73：版本 bump 到 1.6.0（package、lock、plugin.cfg），CHANGELOG 把 `scene.save`、`list_applied_plans` 与 package smoke 修复移入 `1.6.0`；CI run `48343150994` 四项全绿，merge commit `f639ccf`。tag `v1.6.0` → release head `93b0a33`；GitHub Release：https://github.com/LJH-snow/godot-safe-change-mcp/releases/tag/v1.6.0。manifest 定稿 PR #74（merge commit `826a788`）。
- 用户在同步后的 `main` 上完成 npm OTP 发布；registry `latest = 1.6.0`，shasum `6f6b028b442b7da52ba267c8503848622e007a8c`，16 个文件，`gitHead` 为 `main` 的 `826a788`。FAQ 安装版本更新为 1.6.0。CHANGELOG 中 1.6.0 日期保留为 release head 准备当天的 2026-12-09。
