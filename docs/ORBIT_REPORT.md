# Orbit Courier verification · 2026-12-14

Local macOS / Apple M1. Both versions ran the editor plugin, a real MCP server and a debug game process. These are local runs. Remote CI results require a separate workflow run.

| Check | Godot 4.5.1 official | Godot 4.7.2 Steam |
| --- | --- | --- |
| Rendered editor runtime fixture, saves, multi-operation rollback and checkpoint recovery | Pass | Pass |
| Starter multi-process lease takeover | Pass | Pass |
| Referenced rename blocked and unreferenced leaf previewed | Pass | Pass |
| Intentional `Lauch` failure, repair, separate save and replay | Pass | Pass |
| Button press observed and `IN ORBIT` asserted | Pass | Pass |
| Original scene bytes and editor revision restored | Pass | Pass |
| Six logical sizes, Mission and Launch bounds | Pass | Pass |
| MCP repair loop, two confirmations and reverse rollback | Pass | Pass |

Replay `tests/orbit-smoke.mjs` checks 1280×720, 1920×1080, 2560×1440, 3440×1440, 1080×1920 and 2340×1080. A 12-frame sample exercises telemetry. The test does not grade device performance. The README GIF uses four 4.7.2 game captures with explanatory overlays. Each test uses a temporary project and state directory.

## Reproduce / 复现

```sh
npm ci
npm test
npm run typecheck
export GODOT_BIN=/path/to/Godot
GODOT_RENDERED_SMOKE=1 node tests/godot-runtime-smoke.mjs
node tests/starter-multiprocess-smoke.mjs
GODOT_RENDERED_SMOKE=1 ORBIT_OUTPUT=dist/orbit npm run demo
python3 scripts/render-orbit.py dist/orbit
npm run candidate
```

`npm run candidate` exports the staged Git index to a temporary directory. It installs the lockfile, typechecks, runs tests and validates the existing v1.6.0 release record. It then stamps the temporary package, lock and plugin with `1.7.0-rc.1`, builds the package, checks the exact file list and imports the installed bundle. With `GODOT_BIN` set it also replays Orbit against the packaged server and plugin. The tested tarball and SHA-256 are copied to `dist/`. No release tag, CI run or publication is implied.

两版引擎均在本机完成渲染、场景回滚、跨进程恢复和小游戏验证。候选构建从 Git 暂存区导出，未暂存的内容不会进入构建。正式发布前仍需使用真实发布提交及 CI 结果生成对应的发布记录。
