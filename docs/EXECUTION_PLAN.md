# 执行计划：v1.4.0 发布与计划栈后续（第二轮见第 7 节）

更新日期：2026-12-09（第二轮追加于同日，v1.5.0 发布之后）
适用基线：`main` @ `4b92f9e`（Phase 41–44 已合并，npm `latest = 1.3.0`）

本文件是 Agent 自主执行的依据。用户说“按 EXECUTION_PLAN 执行”后，Agent 按阶段顺序推进，除下文“必须停下的情况”外不再逐步确认。每个阶段开始时在 `task_plan.md` 追加对应 Phase（状态 `in_progress`），结束时写回证据并标记 `complete`，`progress.md` 同步追加当日条目。

## 1. 自主执行规则

### 可以直接做

- 从最新 `main` 创建分支（`feat/*`、`fix/*`、`chore/*`、`docs/*`），提交、推送、开 PR。
- 等待 CI；四项 required checks（check、npm package boundary、Godot 4.5.1 runtime、Godot 4.7.2 runtime）全部通过后，用 `gh pr merge <n> --merge` 合并（保持 merge commit 历史）。
- CI 失败时读日志、修复、重推；同一个 PR 最多自行修复 2 轮。
- 合并后开 `docs/record-*-evidence` PR 写回 PR 号、CI run、merge commit，CI 通过后同样合并。
- Phase 45 中创建 tag `v1.4.0`、推送该 tag、创建 GitHub Release。

### 每个 PR 合并前必须通过的本地门禁

~~~bash
npm test
npm run typecheck
npm run build
npm run package:check
npm run release:check
git diff --check
GODOT_BIN="$HOME/Library/Application Support/Steam/steamapps/common/Godot Engine/Godot.app/Contents/MacOS/Godot" \
  node tests/godot-runtime-smoke.mjs   # 只有改动 plugin.gd、桥接或 smoke 时必须跑
~~~

纯文档 PR 只需要 `git diff --check`，并等 CI 通过。

### 必须停下的情况（等用户）

1. **`npm publish`**：需要用户交互式 OTP，由用户在会话里运行 `! npm publish`。
2. 同一个 PR 修了 2 轮 CI 仍失败，或本机 Godot smoke 出现无法解释的失败。
3. 需要扩大写入面：新的写操作类型、放宽 allowlist、绕过 preview/confirm/revision/lease/rollback 守卫，或任何任意 GDScript/shell/Python/RPC 执行。
4. 本文件标注为“需要用户决策”的节点（Phase 47 设计结论）。
5. 发现与本计划矛盾的仓库现状（例如 `main` 上出现不认识的改动），且无法从 git 历史判断意图。

### 不碰

- `artifacts/`（未跟踪的用户目录），以及任何不在本阶段范围内的未提交改动。
- 已发布的 `docs/releases/v1.*.json` 历史 manifest。

## 2. Phase 0：收尾 ✅ `89ca063`（#56）/ `e7bb552`（#57）

- 合并 PR #56（FAQ 安装版本改为 1.3.0）：它的 CI run `48288038218` 四项已通过，合并后无需单独写证据。
- 把本文件以 `docs/execution-plan` 分支单独提 PR，CI 通过后合并。后续每个阶段完成时，在本文件对应小节标题后追加 `✅ <merge commit>`。

## 3. Phase 45：发布 v1.4.0 ✅ `66d08b7`（#58，tag `v1.4.0`，npm `1.4.0`）

**目标**：把 Phase 41–44（跨编辑器变更锁、诊断修复闭环、已应用计划栈与 accept、计划持久化）发布到 npm，并修正版本号漂移。

分支：`chore/release-v1.4.0`。参照 v1.3.0 的流程：PR #45 → #46 → #47。

### 3.1 版本号一致性（同一个 PR 内完成）

- `index.ts`：`MCPServer` 的 `version` 现在写死为 `"1.0.0"`，改为从 `package.json` 读取（`createRequire` 或 JSON import，保证 build 后的 `.mcp-use/build` 能正常运行；`npm run package:check` 会实际安装 tarball 来验证）。
- `godot-plugin/plugin.cfg`：`version="0.1.0"` 改为 `1.4.0`，以后插件版本与 npm 版本保持一致。
- 新增测试 `tests/version-consistency.test.ts`：断言 `package.json`、`package-lock.json` 根版本、`plugin.cfg` 的 `version` 三者一致，并断言 `index.ts` 中不再出现版本字面量。
- 插件版本号只用于显示，不参与桥接握手；本阶段不新增版本协商逻辑。

### 3.2 版本与 CHANGELOG

- `npm version 1.4.0 --no-git-tag-version`，同时更新 `package-lock.json`。
- `CHANGELOG.md`：
  - 删除 Unreleased 下的 `- Nothing yet.`；
  - 把 Unreleased 的四条移入 `## 1.4.0 - <发布日期>`，补一条“server/plugin 版本号与 package 对齐”；
  - Unreleased 下重新放一行 `- Nothing yet.`。
- README 三个语言版本和 `docs/FAQ.md` 里如有写死的安装版本号，同步改为 `1.4.0`。

### 3.3 Release manifest 与 tag（沿用 v1.3.0 做法）

1. 先单独推送版本 bump 提交（release head），等它的 CI run 四项全绿。
2. 新增 `docs/releases/v1.4.0.json`：`commit` 为 release head 的 SHA，`ciRunUrl` 指向第 1 步的 run，`ciJobs` 和 `artifacts` 与 v1.3.0 相同。
3. `npm run release:check -- --head <release head SHA>` 通过后，推送 manifest 提交，开 PR `chore(release): v1.4.0`，CI 通过后合并。
4. `git tag v1.4.0 <release head SHA>`，`git push origin v1.4.0`，然后 `gh release create v1.4.0`，正文取自 CHANGELOG 1.4.0 段落。
5. 如果最终 CI run 与 manifest 记录的不一致，开 `docs/record-v1-4-0-release-manifest` PR 定稿 manifest（对应 v1.3.0 的 PR #46）。

### 3.4 npm 发布（停下等用户）

- 先确认 worktree 干净（`artifacts/` 未跟踪不影响 `npm pack`，以 `npm run package:check` 输出的文件列表为准），`git rev-parse HEAD` 位于已打 tag 的发布内容上。
- 请用户运行 `! npm publish`，完成 OTP。
- 发布后用 `npm view godot-safe-change-mcp version dist-tags dist.shasum --json` 核验：`latest = 1.4.0`，shasum 与发布输出一致。

### 3.5 证据

开 `docs/record-npm-v1-4-0-publish` PR，更新以下文件：

- `docs/SMOKE_EVIDENCE.md`：在 Phase 41–44 的条目中注明它们随 `1.4.0` 发布，写明 tag、release commit、CI run 和 shasum。
- `task_plan.md`：Phase 45 标为 complete。
- `progress.md`：追加 `## <日期> v1.4.0 发布` 条目。

## 4. Phase 46：计划文件保留与清理 ✅ `661edfc`（#61）

**问题**：`FileChangePlanStore` 会在 `<stateDir>/plans-<projectKey>/` 下为每个 preview 写一个 JSON 文件，这些文件从不删除，长期使用会无限增长。

分支：`feat/plan-retention`。

### 设计

- `ChangePlanStore` 接口新增 `prune(projectRoot, options): Promise<{ removedPlanIds: string[] }>`；`InMemoryChangePlanStore` 也实现，便于测试。
- 清理规则（判断依据为文件 mtime，plan 本身没有时间戳字段）：
  - `accepted`、`rolled_back`：超过 `GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS`（默认 7 天）删除；
  - `preview`、`confirmed`：超过保留期的 4 倍（默认 28 天）删除，给暂停中的 task 留足时间；
  - `applied`，以及 `applied-stack.json` 里的任何 id：**永不删除**；
  - 无法解析或不符合 schema 的 `*.json`：按 `accepted` 的期限删除；
  - 残留的 `.*.tmp` 临时文件：超过 1 小时删除；
  - 非 `isSafePlanId` 文件名和其他文件：不碰。
- 触发时机：`ChangeCoordinator` 在 preview 成功保存后，对同一项目每个进程最多每 10 分钟触发一次清理，fire-and-forget。清理失败只写 audit/日志，不影响 preview 返回。
- 环境变量非法（非正整数）时回退默认值；`0` 表示关闭清理。
- 不新增 MCP 工具，也不改变任何对外契约。

### 测试

在新文件 `tests/plan-retention.test.ts` 中用临时目录和 `utimes` 构造各种 mtime，覆盖：

- 各状态的保留期；
- 栈内 id 与 `applied` 状态永不删除；
- 损坏文件和 tmp 文件会被清理；
- 不安全文件名不碰；
- 节流（10 分钟内不重复清理）；
- 环境变量解析；
- 清理之后，被保留的计划仍可正常 load、apply、rollback。

### 文档与收尾

- README 三语环境变量表、CHANGELOG Unreleased、`task_plan.md`、`progress.md`。
- 本地门禁（不改插件，Godot smoke 可选，CI 会跑）→ PR → 合并 → 证据 PR。

## 5. Phase 47：编辑器重启后的回滚（设计调研，需要用户决策）📝 设计见 `docs/design/persistent-rollback.md`；方案 D ✅ `a337c7b`（#63），A/B 未决

**问题**：插件的回滚依赖同一编辑器会话中的 UndoRedo 与内存里的 `last_*` 快照。编辑器重启后，已应用的计划只能 accept，不能 rollback。

本阶段**只产出设计文档，不改实现**：

- 写 `docs/design/persistent-rollback.md`，逐个操作类型列出回滚所需的数据，以及能否用“写前快照”替代 UndoRedo：
  - 场景节点增删改：需要保存场景文件快照，回滚即恢复 `.tscn` 字节并 reload；
  - 脚本替换：已有文件 revision，可以恢复原始字节；
  - 项目设置：已有 recovery journal，可复用。
- 评估要点：快照存放位置（`.godot/godot-safe-change/` 还是 MCP 状态目录）、体积上限、与 change lock / recovery journal 的交互、外部编辑检测（沿用 revision guard），以及 Godot 4.5.1 与 4.7.2 的差异。
- 给出推荐方案与工作量估计，开 docs PR，**合并后停下，等用户决定是否实施**。

## 6. 每阶段完成定义

- 本地门禁全部通过，并在 `progress.md` 写明测试数量。
- PR 的 CI 四项全绿，已用 merge commit 合入 `main`。
- 证据 PR 已合并：`task_plan.md` 对应 Phase 为 `complete`，`docs/SMOKE_EVIDENCE.md` 记录 PR 号、run、merge commit（纯文档阶段可只更新 `task_plan.md` 和 `progress.md`）。
- 本地 `main` 已同步到最新的 `origin/main`。

## 7. 第二轮（v1.5.0 之后，用户说“你可以继续完善了”）

基线：`main` @ `d8b9b30`，npm `latest = 1.5.0`。自主执行规则（第 1 节）不变；本轮只做不扩大写入面的改进。

### Phase 49：本地 package smoke 不受外层 npm 配置影响 ✅ `242d5b4`（#68）

- **根因**：`npm run -s package:check` 时，外层 npm 把用户全局 npmrc 的 `allow-scripts` 以 `npm_config_allow_scripts` 环境变量传给 `scripts/package-smoke.mjs` 里嵌套的 `npm install`，触发 `EALLOWSCRIPTS`；`-s` 又以 `npm_config_loglevel=silent` 传下去，错误文本被吞掉，脚本按文本识别 `EALLOWSCRIPTS` 的回退分支因此失效，表现为“静默失败”。CI 没有这项配置，所以不受影响。
- **修复**：嵌套的 `npm pack` / `npm install` 使用剔除了 `npm_config_*`、`npm_package_*`、`npm_lifecycle_*` 的环境，使消费者安装只取决于 npmrc 文件，与外层是否经过 `npm run`、是否带 `-s` 无关；保留现有 `EALLOWSCRIPTS` 回退。
- **验证**：本机 `npm run -s package:check`、`npm run package:check`、`node scripts/package-smoke.mjs` 均通过；CI 包边界 job 通过。

### Phase 50：只读工具 `list_applied_plans` ✅ `0423577`（#69）

- **问题**：已应用计划栈只存在于 MCP 状态目录，Agent 无法查询。MCP 或编辑器重启后，Agent 不知道哪些计划仍处于 applied、顺序如何、哪个可以回滚，只能靠试错（例如收到 `EDITOR_SESSION_ENDED` 才知道会话已变）。
- **做法**：新增只读工具 `list_applied_plans({ projectRoot })`，按栈顺序（最旧在前）返回每个计划的 `planId`、`reason`、操作 `kind`、`appliedRevision`、`appliedEditorSessionId`、`recoveryRequired`，以及：
  - `rollbackAvailable`：仅栈顶，且（无会话 id，或会话与当前编辑器一致，或处于 recovery）时为 true；
  - `blockedReason`：`not_latest`、`editor_session_ended`、`editor_unavailable` 之一，或 null。
  编辑器不可用时仍返回列表（会话判断标为 `editor_unavailable`），不报错。
- 工具注解：readOnly、idempotent、非 destructive；登记到能力资源与 tool-contracts 测试；不新增插件路由。
- **测试**：单元测试覆盖顺序、栈顶判定、会话结束、编辑器离线、recovery、空栈；runtime smoke 在计划栈阶段断言列表与 `rollbackAvailable`。

### Phase 51：coordinator 文件 revision 分派整理（行为不变）✅ `952b734`（#70）

- `rollbackChangeCore` 中“是否属于文件类操作”和“按操作读取快照”是两段长条件链，新增文件类操作时容易漏改。把它们收敛为一个按 `kind` 返回快照读取函数的映射，apply 与 rollback 共用。
- 只做等价重构：现有 167+ 项测试和 runtime smoke 不改断言即可通过。若改动会触及行为，则放弃本阶段并在 `progress.md` 说明。

### 需要用户决策的候选（本轮不做）

- 场景保存工具（例如 `save_scene`）：会让插件写 `.tscn`，属于新的写操作类型。
- 一个计划包含多个操作（批量预览/应用）：改变“一个计划恰好一个操作”的契约与原子性语义。
- 编辑器重启后回滚的方案 A / B（见 `docs/design/persistent-rollback.md`）。
- 本地分支 `fix/project-setting-hardening`：本地有一个未合入 `main` 的提交（`f2f31e7`），保留待确认。

## 8. 第三轮：`scene.save`（用户 2026-12-09 同意）

基线：`main` @ `475a9fe`。用户同意新增 `scene.save` 这一写操作类型；自主执行规则（第 1 节）不变，范围仅限本节。

### Phase 52：受限场景保存 `scene.save` ✅ `4e49b60`（#72），随 `1.6.0` 发布（#73，tag `v1.6.0`）

- **问题**：插件从不保存场景，场景类修改只在编辑器内存里，用户不手动保存就会丢失（编辑器重启 smoke 已实测）。`docs/PLAN.md` 的目标场景明确包含“……并保存”。
- **契约**：`{ kind: "scene.save", scenePath }`，`scenePath` 必须是项目内 `.tscn` 且等于当前打开的场景；照常 preview → confirm → apply，受场景 revision 与 `.tscn` 文件 revision 双重守卫。
- **apply**：插件读取并保留原始字节，调用 `EditorInterface.save_scene()`；保存失败且文件已变化时按原字节恢复。应用状态复用 resource 类（`last_resource_*`），因此 rollback 走现有的“文件 revision 守卫 + 原子写回原字节”路径，不碰内存场景；文件自保存后被外部修改时拒绝回滚、不覆盖。
- **MCP**：新增操作与 diff 契约、preview 分支；`readFileRevisionSnapshot` 增加 `scene.save`（Phase 51 的整理让这里只改一处）；保存进入已应用计划栈，`list_applied_plans` 可见。
- **测试**：单元测试覆盖预览守卫、非当前场景/非 `.tscn`/越界路径拒绝、文件被外部修改时拒绝回滚、正常回滚。runtime smoke 新增阶段：创建节点 → 保存后文件含该节点 → 非当前场景被拒 → 外部修改阻止回滚且不被覆盖 → 回滚后字节与原文件完全一致、内存节点仍在 → 回滚节点回到基线 revision。
- **发布**：合并后发布 `1.6.0`（包含 `list_applied_plans`、package smoke 修复与 `scene.save`），流程同 1.5.0，`npm publish` 时停下等用户 OTP。
- **保留边界**：只保存当前打开的场景；`EditorInterface.save_scene()` 由 Godot 执行保存，图形界面编辑器在回滚写回文件后可能提示“文件已在磁盘上更改”；不提供“另存为”或保存其他场景。

## 9. 第四轮：多操作场景计划（用户 2026-12-11 确认）

基线：`main` @ `cfdae5e`（v1.6.0）。设计见 `docs/design/multi-operation-plans.md`。用户确认了以下四点：只做场景类操作、每个计划最多 10 个操作、扩展 `preview_scene_change` 的 `operations` 输入、修改 `docs/PLAN.md` 中“未开放批量操作”的约束。自主执行规则（第 1 节）不变，范围只限本节。

### Phase 54：契约与场景模拟器

- `preview_scene_change` 新增 `operations`（2–10 个），与 `operation` 二选一。
- 只允许 15 种场景类操作，其余种类返回 `UNSAFE_OPERATION`，details 带 `operationIndex`。
- 批量计划的 planId 指纹对整个数组做哈希；单操作计划保持原来的指纹。
- 新增 `src/application/scene-simulation.ts`，是纯函数，单测覆盖每种操作的模拟效果，以及实例子节点不透明、本计划新建节点的 `before` 未知这两条边界规则。

### Phase 55：Preview 改造

- 把单操作校验逻辑改为“对节点表校验”，单操作和批量共用；批量按顺序校验并推进模拟表。
- `set_property` 的 diff 对本计划新建的节点允许缺省 `before`，并标注 `createdInPlan`。
- 编辑器 context 缺少 `capabilities.maxOperationsPerPlan` 时，拒绝批量 preview，提示升级插件。
- 现有全部 preview 测试不改断言即可通过。

### Phase 56：插件批量应用与回滚

- 插件新增 `_apply_scene_batch`：逐个调用现有 applier，记录每个 UndoRedo 位置；第 k 步失败时逆序补偿撤销。
- 新增 `scene_batch` 回滚分支：逆序 undo N 次，每次 undo 前核对位置；中途停下时保留剩余状态，可以重试。
- context 新增 `capabilities.maxOperationsPerPlan = 10`。

### Phase 57：测试与 smoke

- vertical-link 覆盖：批量成功、第 k 步失败的补偿、rollback、旧插件拒绝、上限、不允许的种类。
- runtime smoke 新增“exercise batch plan”阶段：依次 create、set_property ×2、attach_script、add_group，再 apply 和 rollback，最后检查 revision 回到初始值，以及第 k 步失败时场景不变。

### Phase 58：文档与发布 1.7.0

- 更新 README ×3、SKILL、CLIENTS、CHANGELOG、能力资源，以及 `docs/PLAN.md` 的约束表述。
- 发布流程同 1.6.0，执行 `npm publish` 时停下，等用户输入 OTP。
