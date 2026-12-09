# 执行计划：v1.4.0 发布与计划栈后续

更新日期：2026-12-09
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
