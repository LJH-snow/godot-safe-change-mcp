# Orbit Courier · 轨道信使

[![Orbit Courier gameplay and rollback](../../docs/assets/orbit-courier.gif)](../../docs/WORKBENCH.md)

## Play / 直接玩

Open this folder in Godot 4 and run `main.tscn`. The demo intentionally spells **Launch** as **Lauch**. Click it, then press Space or click when the white ship reaches the gold beacon. Deliver three signals in a row to win. A miss resets the counter. The game runs without MCP.

在 Godot 4 中打开本目录，运行 `main.tscn`。按钮故意少写了一个 n，点击 **Lauch** 进入轨道。白色飞船经过金色信标时按空格或点击，连续命中三次获胜。失误会清空计数。单独玩无需安装插件。

## Replay the README / 复现首页演示

From the repository root, with Node.js 22.22.2+ and a local Godot editor, run the following in a shell with ports 8765 and 3214 available. On macOS point `GODOT_BIN` at the executable inside the app bundle.

在仓库根目录运行以下命令，将路径替换为本机 Godot 可执行文件。保证 8765 和 3214 端口空闲。需要 Node.js 22.22.2 或更新版本。

```sh
npm ci
export GODOT_BIN=/path/to/Godot
npm run demo
GODOT_RENDERED_SMOKE=1 ORBIT_OUTPUT=dist/orbit npm run demo
```

The first run is headless. The second needs a graphical desktop. Each starts an isolated editor and MCP server, sets up the plugin and debug autoload in a temporary copy, verifies the intentional failure, reviews the text change and save separately, clicks the repaired button, checks the mission and restores the original bytes. The graphical run also checks six logical viewport sizes and saves four PNGs. Regenerate the animation with `python3 scripts/render-orbit.py dist/orbit` and Pillow installed.

首次为无窗口测试，第二次需要图形桌面。每次在临时副本中自动配置插件和调试 Autoload，启动独立编辑器和 MCP 服务端。测试验证预期失败，分别确认文本修复与保存，点击修正后的按钮，核实任务状态，并按逆序回滚核对原文件。图形模式另测六种逻辑视口并导出四张 PNG。安装 Pillow 后，运行 `python3 scripts/render-orbit.py dist/orbit` 可重新生成动图。

For your own project, use the [guided client workflow / 手动审批指南](../../docs/WORKBENCH.md). The test harness approves fixture changes automatically. Keep that policy confined to disposable test data.
