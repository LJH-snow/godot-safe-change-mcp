# 设计：一个计划包含多个场景操作

状态：用户已确认（2026-12-11），四个决策点均采用推荐方案，实施见 `docs/EXECUTION_PLAN.md` 第 9 节
日期：2026-12-11
基线：`main` @ `cfdae5e`（v1.6.0）

## 1. 问题

现在每个计划恰好包含一个操作。常见的场景搭建是“建节点 → 设 2–3 个属性 → 挂脚本 → 加 group”，需要 5 个计划，也就要做 5 次 preview、5 次 confirm 和 5 次 apply。用户要逐个确认，Agent 要逐个轮询，这 5 个计划还各占已应用栈（上限 20）的一格。

`docs/PLAN.md` §4 把“批量变更”列为高风险，§6 写明“刻意未开放批量操作”。所以本设计改变的是一条明确的产品约束，需要用户批准。

## 2. 现状中已经为多操作留好的部分

- `changePlanSchema.operations` 和 `diff` 本来就是数组（`.min(1)`），apply 报告里已有 `operationCount`。
- 插件 `_dispatch_apply_change` 遇到 `operations.size() != 1` 会返回 `UNSAFE_OPERATION`。所以旧插件收到多操作计划时会安全拒绝，不会只执行一部分。
- 场景类回滚只依赖 UndoRedo 位置四元组（history id、version、current action、label），以及场景 revision 守卫。
- MCP 侧的 rollback、accept、已应用栈和持久化都以计划为单位，与计划里有几个操作无关。

## 3. 目标与非目标

目标：
- 一次 preview 返回 N 个操作的完整 diff，确认一次，应用一次，回滚一次。
- 全有或全无：apply 中途失败时，已执行的操作全部撤销，计划保持 `confirmed`。
- 不放宽任何现有守卫：路径、节点类型、属性 allowlist、revision、lease、change lock 都按每个操作照旧校验。

非目标（v1 不做）：
- 文件类操作进批量计划：`script.*`、`resource.replace_reference`、`project.input_action.*`、`project.autoload.*`、`project.setting.set`。插件对它们各只有一组 `last_*` 回滚槽位，回滚机制也各不相同（字节恢复、ProjectSettings、journal），混在一个计划里就要做跨机制的组合回滚。
- `scene.save` 进批量计划（见决策点 D1）。
- 跨场景批量；批量计划只作用于当前打开的场景。
- `task` 多步工作流不变，它仍是“每一步一个计划”。

## 4. 方案

### 4.1 契约

- `preview_scene_change` 的输入新增 `operations`（2–10 个），与 `operation` 二选一，两个都给或都不给时返回 `VALIDATION_FAILED`。单操作的调用方式完全不变。
- 允许进批量计划的操作共 15 种场景类：`scene.create_node`、`delete_node`、`rename_node`、`reparent_node`、`duplicate_node`、`reorder_node`、`instantiate_scene`、`set_property`、`attach_script`、`detach_script`、`connect_signal`、`disconnect_signal`、`add_group`、`remove_group`、`set_unique_name`。其他种类返回 `UNSAFE_OPERATION`，details 中给出 `operationIndex` 和 `kind`。
- 计划仍是 `schemaVersion: "0.2"`。`operations[i]` 与 `diff[i]` 一一对应；diff 的 `summary` 加 `#i/N` 前缀。
- planId 指纹改为对整个 `operations` 数组做哈希。单操作计划的指纹保持原来的 `operation` 字段，所以已持久化的单操作计划和 planId 都不受影响。
- 一个批量计划在已应用栈上只占一格。

### 4.2 Preview：在 MCP 端模拟场景树，不在编辑器里试跑

后面的操作常常引用前面的操作新建的节点，比如先 create `Enemy`，再 set `Enemy` 的 position。所以 preview 不能对每个操作都拿同一份 editor context 去校验。

做法：取一次 editor context，深拷贝它的 `currentScene.nodes`，然后按顺序处理每个操作：
1. 用现有的单操作校验逻辑，对**模拟后的节点表**校验第 i 个操作，生成 diff；
2. 把第 i 个操作的效果写进模拟节点表。

各操作对模拟表的效果：

| 操作 | 模拟效果 |
|---|---|
| create_node | 新增节点（type 已知，properties 为空，标记 `createdInPlan: i`） |
| delete_node | 删除整棵子树 |
| rename / reparent | 改写该节点及子孙的 path |
| duplicate_node | 复制源子树（源子树在 context 中已知） |
| reorder_node | 不影响 path，只记录兄弟顺序 |
| set_property | 更新 `properties[property]` |
| attach / detach_script | 更新脚本路径 |
| add / remove_group、set_unique_name | 更新 `groups` 和 `uniqueNameInOwner` |
| connect / disconnect_signal | 场景 signal 快照只读取一次，模拟连接集合的增删 |
| instantiate_scene | 只新增实例根节点，并标记 `opaqueChildren` |

两条边界规则：
- **实例化场景的子节点在 preview 时是未知的。** 如果后续操作引用了 `opaqueChildren` 节点下面的路径，返回 `VALIDATION_FAILED`，提示把这一步拆成单独的计划。
- **对本计划新建的节点做 `set_property` 时，`before` 未知**（MCP 端不知道 Godot 各类型的默认值）。这类 diff 允许 `before` 缺省，同时带上 `createdInPlan: true`；`summary` 写明“对第 k 步新建的节点设置”。这一点只放宽了 diff 的 schema，不影响应用时的校验。

明确拒绝的替代做法：让插件在编辑器里真实执行一遍再撤销，以此生成 diff。这会让 preview 修改编辑器状态，触发场景脏标记和信号，违反“preview 只读”的原则。

### 4.3 Apply：插件逐个提交，失败时补偿撤销

插件新增 `_apply_scene_batch`：
1. 照旧检查请求、change lock、`expectedRevision`、`last_applied_plan_id`。只检查一次，针对的是批量前的状态。
2. 逐个调用**现有的**单操作 applier。每个 applier 自己校验实时状态，并提交一个 UndoRedo action。每提交一个，就记录 `(version, action, label)`。
3. 第 k 个操作失败时，从第 k-1 个到第 1 个逆序 `undo()`。每次 undo 前，核对当前 action 和 version 与记录相符；不符就停下，返回 `ROLLBACK_FAILED`，并列出已撤销和未撤销的操作序号。然后返回原错误，details 加上 `operationIndex`；MCP 侧计划保持 `confirmed`。
4. 全部成功后，写入一组回滚状态：`last_applied_kind = "scene_batch"`，外加 N 个 UndoRedo 位置的列表，以及最终 revision。报告中 `operationCount = N`，`undoLabel` 取最后一个操作的标签。

为什么不合并成一个 UndoRedo action：现有 applier 都自己 `create_action/commit_action`，而且后面的操作要等前面的操作执行完才能校验实时状态。要合并，就得重写 15 个 applier，改成“注册 do/undo 但先不执行”的形式；或者借用 `MERGE_ALL`，但它按 action 名字合并，语义不可靠。逐个提交加补偿撤销能复用全部已验证过的代码。代价是 Godot 的“历史”面板里会出现 N 条记录，而不是 1 条。

### 4.4 Rollback

- MCP 侧不变：仍要求是栈顶、会话 id 一致、场景 revision 等于 appliedRevision。
- 插件 `scene_batch` 分支：先用第 N 个位置做现有的四元组校验，然后逆序 undo N 次，每次 undo 前都核对对应的位置记录。中途不符时停止，返回 `ROLLBACK_FAILED`，details 中给出 `undoneOperations`。插件保留剩余的回滚状态，所以重试 rollback 会从停下的位置继续。
- 用户在编辑器里手动按 Ctrl+Z 撤销了一部分时：场景 revision 或 UndoRedo 位置对不上，rollback 返回 `REVISION_CONFLICT`。这和现在单操作计划的行为一致。

### 4.5 兼容性

- 插件在 editor context 中新增 `capabilities.maxOperationsPerPlan`（值为 10）。旧插件没有这个字段，MCP 收到批量 preview 时直接返回 `VALIDATION_FAILED`，提示升级插件，不会等到 apply 才失败。
- 旧 MCP 配新插件：旧 MCP 只会发送单操作计划，不受影响。
- 已持久化的单操作计划：读取和回滚都不变。

## 5. 风险

| 风险 | 缓解 |
|---|---|
| 模拟树与真实树不一致，preview 通过而 apply 失败 | apply 时每个操作仍对实时状态校验，全有或全无；这种情况只会让 apply 失败，不会写入一半 |
| 补偿撤销中途失败（用户恰好在这时操作编辑器） | 有 change lock；每次 undo 前核对位置；失败时报告精确的进度，不再继续执行 undo |
| 一次确认的影响范围变大，用户看漏 | 上限 10 个；diff 每条带 `#i/N`；能力资源和 SKILL 文档要求 Agent 按操作列出摘要 |
| 场景指纹不覆盖 group、signal、unique name | 与单操作时相同，仍靠每个操作的精确前置校验 |

## 6. 实施拆分（确认后进入 EXECUTION_PLAN）

1. **契约与模拟器**：`operations` 输入、指纹、diff 的 `createdInPlan`，以及 `src/application/scene-simulation.ts`（纯函数，单测覆盖每种操作的模拟效果和两条边界规则）。
2. **Preview 改造**：把单操作校验逻辑抽成“对节点表校验”的形式，单操作和批量共用。用现有的全部 preview 测试做回归。
3. **插件**：`_apply_scene_batch`、补偿撤销、`scene_batch` 回滚分支、`capabilities.maxOperationsPerPlan`。
4. **测试**：vertical-link 用例（成功、第 k 步失败的补偿、rollback、旧插件拒绝），以及 smoke 阶段“exercise batch plan”（create、set_property ×2、attach_script、add_group；apply 后 rollback，回滚后场景 revision 回到初始值）。
5. **文档与发布**：README ×3、SKILL、CLIENTS、CHANGELOG，并修改 `docs/PLAN.md` 中“未开放批量操作”的表述；作为 1.7.0 发布。

预估 3–4 天的工作量，其中第 2 步的重构风险最高。

## 7. 用户决策（2026-12-11 已确认）

结论：D1 只做场景类；D2 上限 10；D3 扩展 `preview_scene_change`；D4 同意修改 `docs/PLAN.md` 并开始实施。以下保留原始选项。


- **D1 范围**：v1 只做场景类（**推荐**），还是允许 `scene.save` 作为最后一个操作？允许的话，回滚要先恢复 `.tscn` 字节，再 undo N 次，两种机制组合在一起，失败路径会多一倍。
- **D2 上限**：每个计划最多 10 个操作（**推荐**）。也可以是 5 或 20。
- **D3 API 形态**：扩展 `preview_scene_change` 加 `operations`（**推荐**，确认、应用、回滚工具都不用改），还是新增 `preview_scene_batch` 工具？
- **D4 产品约束**：同意修改 `docs/PLAN.md` 中“刻意未开放批量操作”的表述，改为“只开放场景类批量操作，上限为 N，全有或全无”。
