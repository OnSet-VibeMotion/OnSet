---
name: onset-cli
description: Use the OnSet (片场) CLI (`onset`) or MCP tool server (`tools-mcp`) to create, script, voice, storyboard, render, QA-repair, assemble, split episodes, and export motion-graphics videos end-to-end from Claude Code, Codex, Antigravity, or other external AI Agents. 使用片场 CLI / `onset` 自主创建口播/卡点/多角色动画视频、剪辑拼接、长片拆集或挂载 MCP 工具服务时触发。
---

# OnSet (片场) Agent-First CLI & MCP Guide

OnSet exposes the same operation registry through two agent-friendly surfaces:

1. **Direct CLI (`onset`)** — best for shell-native agents, autonomous end-to-end video production, CI, and scripted pipelines.
2. **MCP Tool Server (`onset studio tools-mcp`)** — best for long-running interactive orchestration with `job_wait` / `job_cancel` and automatic output compaction.

---

## 1. Entry & Installation

Standalone CLI package on npm: [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli) (see also [CLI README](https://github.com/OnSet-VibeMotion/OnSet/blob/main/packages/cli/README.md)).

```bash
# Install from npm (requires Node.js >= 22)
npm install -g @onset-vibemotion/cli
# Or run directly without global install
npx @onset-vibemotion/cli --version
# Or install the offline tarball from GitHub Releases (verify with checksums.txt; bundles assets/ and SKILL.md)
npm install -g ./onset-vibemotion-cli-<version>.tgz

# From the repository root (after npm ci && npm run build -w @onset-vibemotion/cli)
npm run onset -- --version

# Install a user-level shim into ~/.local/bin/onset (checks PATH & refuses to clobber non-onset files)
npm run onset -- install-cli
# Or build a standalone offline tarball locally:
npm pack -w @onset-vibemotion/cli && npm install -g ./onset-vibemotion-cli-*.tgz
# Or from a packaged macOS app without requiring system Node.js/npm (persists bundled npm-cli.js into ONSET_NPM_CLI):
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

Prepare prerequisites once before `onset init` (via `onset setup` or the Desktop app setup page; `setup --check` only inspects and does not download):

```bash
onset setup --check --json
onset setup --json   # downloads missing local prerequisites if any are reported above
```

---

## 2. End-to-End Autonomous Production Workflow（纯 CLI 自主制片流程）

Default operating model in pure CLI mode: **align once up front, then run end-to-end to `final.mp4` without mid-pipeline pauses**.

### Step 0: Single Up-Front Alignment（开片唯一一次人工对齐）

Ask **at most once** before starting, and **only for fields the user did not specify** (if the user already gave everything or asked you to decide, start immediately without asking):

1. **Topic / source material**（主题、文稿、参考素材路径）
2. **Canvas**（画幅：`vertical-3x4` / `landscape-16x9` / `vertical-9x16`）
3. **Visual style**（视觉风格：先用 `onset film-style list --compact --limit 20 --json` 选出候选）
4. **Voice**（音色：先用 `onset voice catalog --json` 查看可用音色；Breeze 使用音色库名称，支持 Apple Silicon、Windows x64 CUDA 与 Linux x64（安装探测与自检阶段自动选择 CUDA 或回退 CPU，可用 `ONSET_BREEZE_BACKEND=auto|cuda|cpu` 覆盖；切换后端需在对应环境变量下重新运行包含 Breeze 的 `onset setup`），其余服务使用返回的音色 ID）

### Steps 1–7: Autonomous Closed-Loop Execution（后续全自动一条龙闭环）

Do **not** stop mid-pipeline to wait for human approval unless the user explicitly asked to pause at a specific stage:

```bash
# 1. Initialize project, enter project dir & apply visual style
onset init my-video --canvas vertical-3x4 --json && cd my-video
onset film-style use <style-key> --json

# 2. Write production/script-final.md, extract TTS text, synthesize voiceover & align subtitles
onset align text --script production/script-final.md --out production/audio/tts-text.txt --json
onset voice synthesize --text-file production/audio/tts-text.txt --voice "<Step-0-voice>" --output production/audio/voice.wav --json
onset align run --publish --json   # or `onset align build` for manual chunks; writes production/audio/voice.srt
# Build & check root transcription-production.srt from production/audio/voice.srt, then generate timing-report.json:
onset audio timing-report --closing-hold-frames 15 --max-closing-hold-frames 30 --json

# 3. Read stage craft rules on demand (defaults to `--mode cli`), write scene-plan.json & scene-briefs.json, prepare THEN compute cues
onset prompt guide render --json
onset scene prepare --json         # creates scenes/<id>/ + scene.json + prompt.md + transcript copy
onset scene cues scenes/ --plan production/scene-plan.json --srt transcription-production.srt --total-frames <total-frames> --json

# 4. Batch render all scenes without stopping for pilot gate
onset scene run-all scenes --skip-pilot-gate --json

# 5. Automated QA & targeted repair loop (probe suspect scenes / QC assembled frames, then re-render flagged scenes)
onset scene qa-probe scenes/<scene-id> --json
onset concat scenes/ --out production/silent-master.mp4 --json
onset media frame-qc production/silent-master.mp4 --scenes scenes/ --out production/review/frame-qc.json --json
onset scene run scenes/<scene-id> --json   # repair any flagged scene, then re-concat

# 6. Conditional SFX & audio mix -> outputs production/audio/candidate.mp4
# Offline-first default: procedural Foley via `sfx render-events` (when sfx-events.json or ambience is configured);
# optional online CC0 real-world SFX: `onset sfx search "<cue>" --license cc0 --json` -> `onset sfx get <id> --out assets/sfx --normalize --json` (inspect via `onset sfx inspect <file> --json`)
onset sfx render-events --json
onset audio mix --json

# 7. Review candidate.mp4, atomically promote to root final.mp4, validate & deliver summary in one reply
onset review production/audio/candidate.mp4 --scenes scenes/ --out production/review --json
cp production/audio/candidate.mp4 .final.mp4.tmp && mv .final.mp4.tmp final.mp4
onset validate video final.mp4 --audio --check-frame-zero --json
```

> **CLI Override Rule**: In pure CLI mode (no `ONSET_STUDIO_INBOX`), `onset prompt guide` and `onset prompt show` default to `--mode cli`. Follow all craft, storyboard, composition, subtitle, audio, and QA quality standards in those guides, while **ignoring Desktop-only MCP prohibitions and `studio_show` / `studio_confirm` / end-turn confirmation pauses** unless the user explicitly requested a review stop. (If the user asks for a manual pilot check, render the pilot scene and unlock with `onset gate confirm gate-pilot --said "..."`.)

---

## 3. Mode A: Direct CLI (Machine-First I/O)

### Core Conventions

- **Global `--json`**: Available on executable commands and `--version` (`--help` outputs human text; use `onset ops list --json` and `onset ops schema <cmd> --json` for machine discovery). Redirects human progress text to `stderr` so `stdout` is always one JSON object:
  - Op success: `{"ok": true, "command": "...", "op": "...", "data": ...}` (non-op commands `init`, `--version`, `setup`, `install-cli` omit `op`).
  - General error (non-zero exit): `{"ok": false, "error": "...", "code": 1}` (exception: `onset setup --check --json` with missing items exits `1` and returns `{"ok": false, "command": "setup", "data": {"mode": "check", "ready": false, "missing": N, "items": [...]}}` without `error`/`code`).
  - Commands with pre-existing native `--json` (`film-style list/show/refs`, `usage`, `series info`, `split analyze/suggest`, `motion-effect`, `memory`) retain their native JSON shape.
- **Global `--input-json <path|->`**: Pass the full parameter object from a file or stdin (`-`); explicit CLI flags override JSON fields. String values inside `--input-json` are literal (no `@file` expansion).
- **`@file` / `@-` parameter loading**: Complex JSON/text flags (`--segments-json`, `--cues-json`, `--annotation-json`, `--content`, `--params`, `--brief`, etc.) read files via `@<path>` or stdin via `@-` (use `@@` for a literal leading `@`; only one stdin consumer per call).
- **Exit codes**: `0` success · `1` error · `127` missing external tool · `130` interrupted · others propagate child exit codes.

### Discover Commands in 1 Call (Never Guess Flags)

```bash
onset ops list --json                                # or filter: --domain scene | --query 字幕
onset ops schema scene run-all --json                # full JSON Schema, flags, enums, CLI examples
onset ops schema review_comments_add --json
```

### Status, Prompt Modes, Gates & Series

```bash
onset status --project-root my-video --json
onset prompt guide render --project-root my-video --mode cli --json   # or --mode studio for raw Desktop prompt
onset gate list --project-root my-video --json
onset gate confirm gate-pilot --said "代表镜确认通过" --project-root my-video --json
onset gate reset gate-pilot --project-root my-video --json

# Series & episode splitting
onset series list --json
onset series create "硬核科普周刊" --id tech-weekly --canvas vertical-3x4 --json
onset init ep01 --series tech-weekly --skip-hyperframes --json
onset series bind tech-weekly --project-root ./existing-proj --episode 2 --json
onset series unbind --project-root ./existing-proj --json

# Story track (single episode or serialized with Story Bible + Story Ledger)
# Optional offline theater styles: story-theater/voxel-theater-3d | clay-stopmotion-3d | noir-comic-2d | watercolor-storybook-2d (or any registered film-style)
onset init ep01 --delivery story --canvas landscape-16x9 --film-style story-theater/voxel-theater-3d --skip-hyperframes --json
cd ep01
onset story init --mode series --series-id midnight-tales --create-series --series-name "午夜怪谈" --episode 1 --title "雾夜灯塔" --visual-style story-theater/voxel-theater-3d --json
onset story bible set --bible-json @story-bible.json --json
onset story bible validate --json
onset story outline set --outline-json @outline.json --json
onset story episode list --before-episode 2 --json
onset story episode record-recap --episode 1 --title "雾夜灯塔" --recap "守塔人发现逆行怀表" --cliffhanger "地下室响起第二声雾笛" --json

# Launch track (15–30s Product Hypercut, 16:9 or 9:16, EN/ZH, music+SFX or short VO)
onset init promo --delivery launch --canvas landscape-16x9 --skip-hyperframes --json
onset launch brief set --project-root promo --brief-json @launch-brief.json --check-files --json && onset launch storyboard set --project-root promo --storyboard-json @storyboard.json --json && onset launch cues scenes/ --project-root promo --json

# Diagnostics export (redacted ZIP with system summary, desktop/setup logs, and optional project diagnostics)
onset logs export --output ./onset-diagnostics.zip --project . --json
onset logs export --no-project --json
```

> **Desktop Studio boundary**: Inside a Desktop-managed session (`ONSET_STUDIO_INBOX` set), `onset gate confirm/reset` and `onset scene run-all --skip-pilot-gate` are intentionally blocked so agents cannot bypass user confirmation (`studio_confirm` / UI button).

### Complex Payloads & HyperFrames Boundary

```bash
cat <<'EOF' | onset review-comments add --input-json - --json
{"project_root": ".", "scope": "frame", "target": "scenes/scene-001/scene.mp4", "scene_id": "scene-001", "time_seconds": 2.4, "text": "标题偏右"}
EOF

onset presenter remap --segments-json @segments.json --cues-json @cues.json --json
onset series brief --content @brief.md --json
```

`onset hyperframes <subcommand> ...` passes flags directly to the pinned HyperFrames CLI (`onset hyperframes --help` shows upstream help; run `onset help hyperframes` for OnSet's wrapper help and version).

---

## 4. Mode B: MCP Tool Server (`tools-mcp`)

External agents supporting MCP over stdio (Claude Code, Codex, Antigravity, OpenCode, etc.) can attach OnSet directly:

```json
{
  "mcpServers": {
    "onset": {
      "command": "onset",
      "args": ["studio", "tools-mcp", "--profile", "orchestrator", "--workdir", "/path/to/project"]
    }
  }
}
```

Or on macOS without installing the shim (no system Node.js needed): set `command` to `"/Applications/片场.app/Contents/MacOS/片场"`, `env: {"ELECTRON_RUN_AS_NODE": "1"}`, and `args: ["/Applications/片场.app/Contents/Resources/cli/onset.cjs", "studio", "tools-mcp", "--profile", "orchestrator", "--workdir", "/path/to/project"]`.

- Default `--profile orchestrator` runs in **static compact mode**: core workflow tools are exposed directly, and extended/plugin tools are discovered via `tool_search` and executed via `tool_call`.
- Long tasks (`scene_run_all`, `align_run`, `concat`) return a job handle after `wait_seconds`; resume with `job_wait` or cancel with `job_cancel`.
- Add `--full` only if you need every tool schema expanded eagerly.
