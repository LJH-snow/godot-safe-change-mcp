<p align="center">
  <img src="public/icon.svg" alt="Godot Safe Change MCP" width="96">
</p>

<h1 align="center">Godot Safe Change MCP</h1>

<p align="center">
  Reviewable, confirmable, and rollback-safe Godot changes for AI agents.
</p>

<p align="center">
  <a href="https://github.com/LJH-snow/godot-safe-change-mcp/actions/workflows/ci.yml?query=branch%3Amain"><img src="https://github.com/LJH-snow/godot-safe-change-mcp/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/LJH-snow/godot-safe-change-mcp/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License"></a>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%3E%3D22.22.2-339933.svg?logo=node.js&logoColor=white" alt="Node.js 22.22.2 or newer"></a>
  <a href="https://godotengine.org/"><img src="https://img.shields.io/badge/Godot-4.x-478CBF.svg?logo=godot-engine&logoColor=white" alt="Godot 4.x"></a>
  <a href="https://m8ven.ai/mcp/ljh-snow/godot-safe-change-mcp"><img src="https://m8ven.ai/badge/mcp/ljh-snow/godot-safe-change-mcp" alt="M8ven Score"></a>
</p>

<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

Let your AI agent edit a Godot scene. Review the diff, approve the write, test the result in-game and restore the original file if needed.

[![Orbit Courier — a failed assertion, a reviewed repair, a real button click and a rollback](docs/assets/orbit-courier.gif)](examples/orbit/README.md)

**12 seconds in Orbit Courier** · Captured Godot frames with annotated steps and cursor. The source demo approves two known plans in a disposable project.

[Play the demo](examples/orbit/README.md) · [Install](#quick-start) · [Tool guide](docs/WORKBENCH.md) · [Test report](docs/ORBIT_REPORT.md)

<details><summary>Inspect the server and the basic change workflow</summary>

<p align="center">
  <img src="docs/assets/mcp-inspector-tools.jpg" alt="MCP Inspector showing Godot Safe Change MCP tools" width="100%">
</p>

<p align="center"><sub>A real local MCP Inspector view of the server tools.</sub></p>

<p align="center">
  <img src="docs/assets/mcp-safe-change-demo.gif" alt="Godot Safe Change MCP context, search, preview, confirm, apply, and rollback workflow" width="100%">
</p>

<p align="center"><sub>A real starter fixture workflow: context → search → preview → confirm → apply → rollback.</sub></p>

</details>

## Why this project

- **Intent-level tools, not arbitrary RPC**: create, move, instantiate, edit, run, and verify bounded Godot operations.
- **Evidence for every write**: preview diff, expected revision, explicit confirmation, operation ID, UndoRedo report, and rollback evidence.
- **Safe multi-window work**: project leases, heartbeat renewal, TTL takeover, and stable PROJECT_BUSY responses.
- **Real Godot verification**: GitHub Actions runs the same EditorPlugin fixture against Godot 4.5.1 and 4.7.2.

## Unreleased source features

Use a matching server and the entire plugin folder. Pass `operations` to `preview_scene_change` to review 2–10 ordered in-memory edits as one plan. Keep saves and file writes separate. Inspect the tree in Godot, preview vertical menus with `preview_ui_menu`, check bounds with `verify_ui_layout`, find literal references with `analyze_change_impact`, and recover saved files across sessions with `file_checkpoints`.

The optional `SafePlaytest` debug autoload adds input replay, assertions, screenshots and diagnostic repair previews. See [plugin setup](godot-plugin/README.md) and [workflow examples](docs/VERIFIED_WORKFLOW.md).

[Watch the 8-second Godot dock demo with sample data](docs/assets/review-dock.gif)

## Quick Start

### Requirements

- Node.js 22.22.2 or newer
- A Godot 4.x editor; CI currently verifies 4.5.1 and 4.7.2
- An MCP-capable agent client

### 1. Install and start the MCP server

~~~bash
git clone https://github.com/LJH-snow/godot-safe-change-mcp.git
cd godot-safe-change-mcp
npm ci
npm run build
npm run dev
~~~

The development server exposes:

- MCP endpoint: <code>http://127.0.0.1:3000/mcp</code>
- Inspector: <code>http://127.0.0.1:3000/mcp/inspector</code>
- Godot bridge: <code>http://127.0.0.1:8765</code> by default

Override the bridge with <code>GODOT_BRIDGE_URL</code> when needed.

### 2. Install the Godot plugin

Copy <code>godot-plugin</code> into the target project:

~~~text
your-godot-project/addons/godot-safe-change-bridge/
~~~

Enable **Godot Safe Change Bridge** in Project → Project Settings → Plugins. The plugin listens only on loopback at <code>127.0.0.1:8765</code>.

### 3. Connect an MCP client

Add this Streamable HTTP server to the client:

~~~text
http://127.0.0.1:3000/mcp
~~~

Or run the built entry point directly:

~~~bash
npm run build
node bin/mcp-server.mjs
~~~

## Using the Inspector

The Inspector is the local MCP debugging UI provided by mcp-use. Running <code>npm ci</code> or <code>npm install</code> installs the locked <code>@mcp-use/inspector</code> package into <code>node_modules</code>; starting the server does not download it again on every run.

Use it as follows:

1. Start Godot and enable Godot Safe Change Bridge.
2. Run <code>npm run dev</code> from the project root; this starts the development server and loads the Inspector.
3. Open <code>http://127.0.0.1:3000/mcp/inspector</code> if the browser does not open automatically.
4. In **Tools**, call <code>editor_context</code> first and check the current scene, full node tree, and connection state.
5. Use <code>search_project</code> or <code>find_references</code> to verify read-only project intelligence.
6. For writes, keep the lifecycle explicit: <code>preview_scene_change</code> → <code>confirm_scene_change</code> → <code>apply_scene_change</code> → <code>rollback_scene_change</code>.
7. Use <code>operation_history</code>, <code>task_status</code>, and <code>task_timeline</code> to inspect audit, lease, and recovery evidence, and <code>list_applied_plans</code> to see which applied plans are still on the stack and which one can be rolled back now.

To debug without opening a browser, or to disable the UI entirely:

~~~bash
npm run dev -- --no-open
npm run dev -- --no-inspector
~~~

The Inspector is for local development, manual acceptance, and demos; CI and the production entry point do not depend on it. The development server binds to <code>127.0.0.1</code> by default. Do not expose the development Inspector publicly or enter sensitive credentials into tool forms.

## First workflow

Start with read-only requests:

~~~text
Read the current Godot editor context and complete scene tree.
Search the project for Player or PackedScene nodes, scripts, and resources.
Find which scenes or scripts reference res://scripts/player.gd.
~~~

For a write, keep the states separate:

1. Call <code>preview_scene_change</code> and inspect the diff.
2. Check the target, NodePath, property changes, and expected revision.
3. Call <code>confirm_scene_change</code> explicitly.
4. Call <code>apply_scene_change</code>; the plugin performs the real UndoRedo action.
5. Run the scene or verify scene state and diagnostics.
6. Call <code>rollback_scene_change</code> only while the revision and history guards remain valid.
7. Once the change is verified, call <code>accept_scene_change</code> to finalize it.

Applied plans stack, so a multi-step change (create a node, then set its properties, then attach a script) can be applied plan by plan without rolling back earlier steps. Rollback is last-in, first-out: only the latest applied plan can be undone, and older plans become rollbackable again as newer ones are rolled back. <code>accept_scene_change</code> finalizes a plan together with every older applied plan and releases their editor rollback state; newer plans stay rollbackable. At most 20 plans can be applied and not yet accepted per project. Plans and the applied stack persist in the MCP state directory (<code>GODOT_SAFE_CHANGE_STATE_DIR</code>, default <code>~/.godot-safe-change-mcp</code>), so confirmed and applied plans survive an MCP server restart; rollback still requires the same editor session, because Godot UndoRedo history lives in the editor. Scene operations change the editor's in-memory scene only; <code>scene.save</code> persists the open scene to its <code>.tscn</code> through the same preview and confirmation, and rolling it back restores the file's previous bytes while the file is unchanged since the save. After an editor restart, rolling back an earlier plan returns <code>EDITOR_SESSION_ENDED</code> instead of touching the project; accept the plan with <code>accept_scene_change</code>, or preview a new plan that reverts it. Expired plan records are pruned automatically: accepted and rolled-back plans after <code>GODOT_SAFE_CHANGE_PLAN_RETENTION_DAYS</code> days (default 7), unapplied previews and confirmations after four times that, and applied plans or anything still on the applied stack never; set it to <code>0</code> to keep every plan.

## Workflow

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

## Capability map

| Area | Tools and operations | What it covers |
| --- | --- | --- |
| Setup and references | `project_doctor`, `project_dependencies`, `analyze_change_impact`, `preview_safe_rename` | Setup advice, literal references and leaf rename preview |
| Review and recovery | `preview_ui_menu`, `sync_editor_review`, `file_checkpoints`, `create_checkpoint`, `list_checkpoints`, `compare_checkpoint`, `preview_restore_checkpoint`, `delete_checkpoint` | Menus, dock decisions and file restoration |
| Visual checks and replay | `verify_ui_layout`, `capture_editor_viewport`, `compare_screenshots`, `run_playtest`, `verify_feature` | Control bounds, input, screenshots and frame time |
| Repairs and tasks | `diagnose_failure`, `preview_fix`, `run_repair_loop`, `plan_feature`, `list_tasks`, `generate_task_report` | Separate confirmations, retry limits and task progress |
| Project intelligence | <code>project_overview</code>, <code>search_project</code>, <code>find_references</code> | Scenes, nodes, scripts, resources, signals, input actions, and reverse references. |
| Editor context | <code>editor_context</code> | Full current scene tree with node groups, selected-node properties, open resources, run state, and diagnostics. |
| Scene structure | create, delete, reparent, rename, duplicate, reorder, instantiate, connect/disconnect signal, add/remove group | Safe NodePaths, ownership, names, parent relationships, instance source paths, sibling indices, signal/method validation, and group membership checks; connections, disconnections, and group changes use Godot UndoRedo apply/rollback. |
| Scene content | <code>scene.set_property</code>, <code>scene.attach_script</code>, <code>scene.detach_script</code>, <code>scene.set_unique_name</code> | Allowlisted visible, position, rotation_degrees, scale, size, text, and color properties, project-local GDScript attachment/detachment, and scene-unique %Name exposure. |
| Files and settings | <code>scene.save</code>, resource references, input actions, script creation and ranges, autoload registration, <code>project.setting.set</code> | File or project-settings revision guards, full-byte revisions, independent disk readback, atomic writes, byte-preserving recovery, and guarded rollback. |
| Runtime evidence | <code>run_current_scene</code>, <code>run_scene</code> | Run IDs, terminal state, output, warnings, errors, source, line, and NodePath evidence. |
| Multi-step work | create/get/advance/pause/resume/cancel | Scene/resource/script verification steps, diagnostics repair preview, and step-level operation IDs. |
| Change stack | <code>list_applied_plans</code>, <code>accept_scene_change</code>, <code>rollback_scene_change</code> | Up to 20 stacked applied plans per project, last-in-first-out rollback, accept to finalize, and plan persistence across MCP restarts. |
| Recovery | task leases, <code>task_status</code>, <code>task_timeline</code> | Heartbeats, TTL takeover, owner visibility, and auditable recovery events. |

## Safety model

~~~text
preview → confirm → lease/revision check → apply → verify → rollback (when needed)
~~~

The server never executes agent-generated GDScript, shell commands, Python workers, arbitrary Godot RPC, or unrestricted filesystem writes. The plugin independently validates the project root, safe paths, operation allowlists, active-plan identity, and UndoRedo history. The documented checks are a bounded implementation/evidence description, not a claim of a complete security audit.

`project.setting.set` is deliberately narrower than a general ProjectSettings setter. It accepts exactly three keys: `application/run/main_scene` (an existing project-local `res://` `.tscn`, or a `uid://` reference that Godot's `ResourceUID` registry resolves to one), `display/window/size/viewport_width`, and `display/window/size/viewport_height` (the viewport values must be integers from 1 through 16384). A supplied main-scene path or uid is persisted in the same form and snapshots report that form verbatim. The strict `settingKey`/`value` payload rejects unknown keys, extra fields, traversal, non-integers, non-finite values, and missing scenes. This is a project-level lifecycle: preview, confirmation, apply, and rollback can run without a current scene. The `/v1/project-settings/read` snapshot reports an unconfigured main scene as `exists: false` and `value: null`.

The revision is derived from the complete `project.godot` bytes and is checked at preview, confirmation, apply, and rollback. Godot persists the setting with `ProjectSettings.save()`, while the bridge independently reads `project.godot` from disk with `ConfigFile` and verifies the typed persisted value before reporting success. Recovery captures both original and attempted bytes; if save or readback fails, it uses a temporary file plus atomic rename to restore the original bytes and verifies the bytes and revision. Structured failures expose `recoveryRequired: true` with a `phase` such as `save`, `verify`, `rollback`, or `rollback-verify`; pending recovery blocks a new project-setting apply until it is resolved. Rollback refuses to overwrite an external edit and returns `REVISION_CONFLICT`, preserving the edited file.

Short apply/rollback leases and long-lived task leases live in the user state directory, not inside the Godot project. A live lease held by another MCP process returns PROJECT_BUSY; a crashed owner can be replaced only after TTL expiry.

## Tests and CI

Run local quality gates:

~~~bash
npm test
npm run typecheck
npm run build
npm run package:check
npm run release:check
git diff --check
~~~

Run the real bridge smoke when a local Godot editor is available:

~~~bash
GODOT_BIN=/path/to/Godot node tests/godot-runtime-smoke.mjs
~~~

Every push runs four GitHub Actions jobs:

- <code>check</code>: Node.js typecheck, regression tests, and build
- <code>npm package boundary</code>: verifies the actual release tarball
- <code>Godot 4.5.1 runtime</code>: real EditorPlugin fixture smoke
- <code>Godot 4.7.2 runtime</code>: the same fixture on the second supported version

The smoke covers search, context, scene/property/structure/instance/script apply-rollback, resources, input settings, bounded project.setting.set persistence/readback/rollback and external-edit conflict protection, diagnostics, task leases, two-process contention, and TTL takeover. The project-setting evidence covers the three-key allowlist, project-level operation without a current scene, unconfigured main-scene snapshots, full-file revisions, and recovery behavior; it is not a complete security audit.

## Developer commands

~~~bash
npm ci
npm run dev
npm run typecheck
npm test
npm run build
npm run package:check
npm run release:check
~~~

More detail:

- [Contributing](CONTRIBUTING.md)
- [Contributor task board](docs/CONTRIBUTOR_TASKS.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Privacy policy](PRIVACY.md)
- [Growth and adoption plan](docs/GROWTH.md)
- [Long-term adoption roadmap](docs/ROADMAP.md)
- [Agent examples](docs/EXAMPLES.md)
- [Client configuration](docs/CLIENTS.md)
- [Verification evidence map](docs/SMOKE_EVIDENCE.md)
- [Feedback guide](docs/FEEDBACK.md)
- [FAQ](docs/FAQ.md)
- [60-second demo storyboard](docs/DEMO.md)
- [Community launch kit](docs/ANNOUNCEMENTS.md)
- [Starter fixture](examples/starter/README.md)
- [Changelog](CHANGELOG.md)
- [Release checklist](docs/RELEASE.md)
- [Test boundaries and Godot acceptance](tests/README.md)
- [Product plan](docs/PLAN.md)
- [Godot plugin guide](godot-plugin/README.md)
- [简体中文 README](README.zh-CN.md)

## License

[MIT](LICENSE)
