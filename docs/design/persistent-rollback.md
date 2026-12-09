# 设计调研：编辑器重启后的回滚

状态：用户决定先实施**方案 D**（2026-12-09）；方案 A、B 未决，不实施（对应 `docs/EXECUTION_PLAN.md` Phase 47）
日期：2026-12-09
基线：`main`，包含 v1.4.0 的已应用计划栈与计划持久化。

## 1. 问题

MCP 端的计划与已应用栈已经持久化（Phase 44 / v1.4.0），但插件端可回滚的状态只存在于编辑器进程内存中：`last_*` 字段、`applied_stack` 快照、EditorUndoRedo 的 history id 与 version。编辑器一重启，这些状态全部丢失。此时：

- MCP 的 `applied-stack.json` 仍列出这些计划；
- `rollback_scene_change` 发到插件，插件返回 `PLAN_NOT_APPLIED`（因为它的栈是空的），MCP 侧保持 `applied`；
- `accept_scene_change` 仍可成功（插件没有需要释放的状态），这是目前唯一的出口。

## 2. 现有回滚机制按操作分两类

| 类别 | 操作 | 应用方式 | 回滚依据（内存） | 守卫 |
|---|---|---|---|---|
| 场景类 | create/delete/rename/reparent/duplicate/reorder node、set property（visible/text/position/rotation/scale/size/color）、attach/detach script、instantiate scene、connect/disconnect signal、add/remove group、set unique name | EditorUndoRedo 修改**编辑中的场景树**；插件**不保存** `.tscn` | history id、version、current action、label | 场景 revision（场景路径 + 指纹哈希）+ UndoRedo 位置四元组 |
| 文件类 | script create/replace、resource replace、input action add/remove/replace、autoload add/remove | 原子写文件 / `ProjectSettings.save()` | 原始字节或原始 setting 值，以及应用后的 file revision | file revision（内容哈希） |
| 项目设置 | `project.setting.set`（3 个 allowlist key） | `ProjectSettings.save()` | 原始字节与值；**已有持久 recovery journal**（`.godot/godot-safe-change/project-settings-recovery.json`） | `project.godot` revision |

需要注意的事实：

1. **场景类修改在保存前只存在于编辑器内存。** 用户没保存就重启编辑器，修改本身就没了，计划在事实上已经“被撤销”，但 MCP 仍记为 `applied`。
2. **场景指纹只覆盖有限字段**：节点路径、名称、类型、脚本路径，以及 visible/position/rotation/scale/size/text/color。它不包含 group、signal 连接和 `unique_name_in_owner`。所以对 group、signal、unique name 类操作，revision 守卫检测不到它们被外部改动，只能靠操作本身的精确前置校验（插件的 remove_group、disconnect 等已经要求“精确匹配”）。
3. 文件类回滚本来就不依赖 UndoRedo，只依赖“原始内容 + 应用后 revision”。这些数据可以安全落盘，而且项目设置已经有现成的 journal 模式可以照抄。
4. Godot 4.5.1 与 4.7.2 都不会跨会话保存 EditorUndoRedo 历史，history id 与 version 都是会话内的值。因此场景类回滚**不可能**通过 UndoRedo 跨重启完成，只能另行合成反向操作。

## 3. 方案

### 方案 D：明确报告“会话已结束”（小）

- 插件为每次 apply 生成并返回 `editorSessionId`（启动时生成的随机 id），MCP 把它记在 StoredPlan 中。
- rollback 时，如果插件的会话 id 与计划记录的不同，插件返回新的稳定错误 `EDITOR_SESSION_ENDED`（details 里给出 `appliedSessionId`、`currentSessionId`），取代含糊的 `PLAN_NOT_APPLIED`；MCP 在错误消息中引导用户使用 `accept_scene_change`。
- `get_editor_context` / 能力资源中，按计划标注 `rollbackAvailable: false` 与原因。
- 不改变任何写入行为，只改善诊断信息和 Agent 的决策依据。
- 工作量：约 0.5–1 天，包括契约、插件、测试和一个 smoke 阶段（停止并重启 fixture 编辑器后 rollback 返回 `EDITOR_SESSION_ENDED`，accept 成功）。

### 方案 A：文件类操作的持久回滚 journal（中）

- 把 recovery journal 推广为 `.godot/godot-safe-change/applied-journal.json`。每次文件类 apply 成功后，原子写入一条记录：`planId`、`kind`、路径或 key、原始内容（或“原本不存在”）、应用后 revision、会话 id。记录顺序就是插件的栈顺序。
- 编辑器启动时读回 journal，重建 `applied_stack` 里的文件类条目。rollback 沿用现有代码路径：当前 file revision 必须等于记录的应用后 revision，才恢复原始字节或删除新建文件；回滚或 accept 后从 journal 删除该条记录。
- 与 change lock 的关系：journal 写入发生在已持有 change lock 的 apply/rollback 内部，不需要新的锁。与 project-setting recovery journal 的关系：两者并存，项目设置继续用原 journal。
- 体积：脚本与资源受现有上限约束（脚本内容 ≤ 现有 replace 上限），每条记录最多一份原文，栈最多 20 条。
- **限制（重要）**：LIFO 规则仍然成立。如果栈顶是场景类计划，重启后它不能回滚，而它下面的文件类计划也就无法回滚：accept 栈顶会连同所有更早的计划一起定稿。要让方案 A 在混合栈中有用，需要配套一个新语义，即“只放弃栈顶、不定稿更早计划”（例如 `release`：把栈顶标记为不可回滚并出栈，更早的计划保持 applied）。这会改变 accept 和 rollback 的语义边界，需要用户确认。
- 工作量：约 2–3 天，包括插件 journal、启动重建、MCP 契约、测试，以及重启编辑器的 smoke 阶段（smoke 目前没有重启主 fixture 编辑器的阶段，需要新增停止并重新拉起 Godot 的辅助函数）。

### 方案 B：场景类操作的反向操作合成（大）

- apply 时，为每个场景类操作在 journal 中记录**反向操作**：
  - create ↔ delete；
  - rename / reparent / reorder 记录原值；
  - set property 记录 before（plan diff 中已有 `before` 字段）；
  - add / remove group、connect / disconnect signal、set unique name 记录逆向参数；
  - **delete / duplicate / instantiate 需要序列化子树**（PackedScene 打包子树后存成 `.scn` 字节）。
- 重启后 rollback 的前提：
  1. 目标场景已打开；
  2. 当前场景 revision 等于记录的应用后 revision，这意味着用户保存过包含该修改的场景，且之后没有改动指纹覆盖的字段；
  3. 反向操作自身的精确前置校验通过。
- 满足后，通过 EditorUndoRedo 应用反向操作（因此反向操作本身也可撤销）。插件**仍不保存**场景，由用户决定是否保存，与现有行为一致。
- 风险：
  - 约 15 种操作都需要反向实现和测试；
  - 指纹不覆盖 group、signal、unique name，守卫强度不一；
  - 子树序列化与外部资源引用存在边界情况；
  - 用户未保存就重启时，修改已经丢失，此时应报告“修改不在场景中”，而不是执行反向操作。
- 工作量：约 5–8 天，可以按操作分批（先做 set property、create、rename，这三种最常用且反向确定）。

### 不采用：`.tscn` 字节快照

apply 前保存 `.tscn` 字节，重启后恢复。不采用的原因：apply 作用于内存中的场景树，可能包含用户尚未保存的其他编辑，磁盘字节并不等于 apply 前的状态；恢复字节还会覆盖用户在应用之后保存的无关修改。这违反“不撤销他人修改”的守卫原则。

## 4. 推荐

1. **先做 D**（低风险，立即改善 Agent 行为）：重启后 Agent 能得到明确的 `EDITOR_SESSION_ENDED`，并知道改用 accept，不会反复重试 rollback。
2. **A 与“仅放弃栈顶”的语义一起决策**。只有文件类修改占主导的工作流才值得做；如果日常主要是场景修改，A 的收益有限。
3. **B 暂缓**，除非实际使用中“重启后需要撤销场景修改”是高频需求。即使要做，也先只做 set property、create、rename 这三种。

## 5. 需要用户决定

- 是否实施，以及范围：只做 D / D + A（以及是否引入“仅放弃栈顶”的新语义）/ D + A + B 的首批。
- 如果选 A：journal 放在项目内的 `.godot/godot-safe-change/`（与 recovery journal 一致，随项目移动，不进版本控制），还是放在 MCP 状态目录。推荐前者，因为插件启动时无法访问 MCP 状态目录。

在用户决定之前，本阶段不修改任何实现。
