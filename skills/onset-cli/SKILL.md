---
name: onset-cli
description: Use the OnSet (片场) CLI (`onset`) or MCP tool server (`tools-mcp`) to create, script, voice, storyboard, render, QA-repair, assemble, split episodes, and export motion-graphics videos end-to-end from Claude Code, Codex, Antigravity, or other external AI Agents. 使用片场 CLI / `onset` 自主创建口播/卡点/多角色/产品发布动画视频、剪辑拼接、长片拆集或挂载 MCP 工具服务时触发。
---

# OnSet (片场) Agent-First CLI & MCP Guide

OnSet exposes the same operation registry through two agent-friendly surfaces:

1. **Direct CLI (`onset`)** — best for shell-native agents, autonomous end-to-end video production, CI, and scripted pipelines.
2. **MCP Tool Server (`onset studio tools-mcp`)** — best for long-running interactive orchestration with `job_wait` / `job_cancel` and automatic output compaction.

## 1. Entry & Installation

Standalone CLI package on npm: [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli) ([CLI README](https://github.com/OnSet-VibeMotion/OnSet/blob/main/packages/cli/README.md)).

```bash
# Install from npm (Node.js >= 22.19), run via npx, or install GitHub Releases offline tarball (verify checksums.txt)
npm install -g @onset-vibemotion/cli
npx @onset-vibemotion/cli --version
npm install -g ./onset-vibemotion-cli-<version>.tgz

# From repo root (after npm ci && npm run build -w @onset-vibemotion/cli): run or install ~/.local/bin/onset shim
npm run onset -- --version
npm run onset -- install-cli
# Or from a packaged macOS app without system Node.js/npm (persists bundled npm-cli.js into ONSET_NPM_CLI):
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

Prepare prerequisites once before `onset init` (`setup --check` only inspects):

```bash
onset setup --check --json
onset setup --json   # downloads missing local prerequisites if any are reported above
```

## 2. End-to-End Autonomous Production Workflow（纯 CLI 自主制片流程）

Default operating model in pure CLI mode: **align once up front, then run end-to-end to `final.mp4` without mid-pipeline pauses**.

### Step 0: Single Up-Front Alignment（开片唯一一次人工对齐）

Ask **at most once** before starting, and **only for fields the user did not specify** (if already given or delegated, start immediately):

1. **Topic / source material**（主题、文稿、参考素材路径）
2. **Canvas**（画幅：`vertical-3x4` / `landscape-16x9` / `vertical-9x16`）
3. **Visual style**（视觉风格：先用 `onset film-style list --compact --limit 20 --json` 选出候选）
4. **Voice**（音色：先用 `onset voice catalog --json` 查看可用音色；Breeze 使用音色库名称，支持 Apple Silicon、Windows x64 CUDA 与 Linux x64（自动探测 CUDA 或回退 CPU，可用 `ONSET_BREEZE_BACKEND=auto|cuda|cpu` 覆盖；切换后端需重跑含 Breeze 的 `onset setup`），其余服务使用返回的音色 ID）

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
onset prompt guide render --json && onset prompt guide assemble --json
onset scene prepare --json         # creates scenes/<id>/ + scene.json + prompt.md + transcript copy
onset scene cues scenes/ --plan production/scene-plan.json --srt transcription-production.srt --total-frames <total-frames> --json
# 4. Batch render all scenes without stopping for pilot gate
onset scene run-all scenes --skip-pilot-gate --json
# 5. Repair unjoined handoffs FIRST, then QA, concat & frame-QC (re-render flagged scenes as needed)
onset scene seams scenes/ --json   # re-renders head of unjoined handoff scenes from real prev last frame; writes production/seams-report.json
onset scene qa-probe scenes/<scene-id> --json
onset scene encode scenes/<scene-id> --motion-blur auto --shutter-angle 180 --json && onset media smear-probe scenes/<scene-id>/out.mp4 --json
onset concat scenes/ --out production/silent-master.mp4 --json   # writes production/concat.json; --smooth-seams degrades unjoined cuts to static crossfade (use --strict-seams to fail instead)
onset media frame-qc production/silent-master.mp4 --scenes scenes/ --out production/review/frame-qc.json --json
onset scene run scenes/<scene-id> --json   # repair any flagged scene, then re-run seams & concat
# 6. Conditional SFX & audio mix -> outputs production/audio/candidate.mp4
# Offline-first default: procedural Foley via `sfx render-events` (when sfx-events.json or ambience is configured);
# optional online CC0 real-world SFX: `onset sfx search "<cue>" --license cc0 --json` -> `onset sfx get <id> --out assets/sfx --normalize --json` (inspect via `onset sfx inspect <file> --json`)
onset sfx render-events --json
onset audio mix --json   # optional: --room <dry|intimate|studio|hall> --duck-events <file.json|auto> --duck-db -10
# 7. Review candidate.mp4, atomically promote to root final.mp4, validate & deliver summary in one reply
onset review production/audio/candidate.mp4 --scenes scenes/ --out production/review --json
cp production/audio/candidate.mp4 .final.mp4.tmp && mv .final.mp4.tmp final.mp4
onset validate video final.mp4 --audio --check-frame-zero --json
```

> **CLI Override Rule**: In pure CLI mode (no `ONSET_STUDIO_INBOX`), `onset prompt guide` and `onset prompt show` default to `--mode cli`. Follow all craft, storyboard, composition, subtitle, audio, and QA quality standards in those guides, while **ignoring Desktop-only MCP prohibitions and `studio_show` / `studio_confirm` / end-turn confirmation pauses** unless the user explicitly requested a review stop. (For a manual pilot check, unlock with `onset gate confirm gate-pilot --said "..."`.)
>
> **Cinema-Grade Invisible-Edit Standard (Anti-Cheesy Transitions)**: Default transitions for explainers, documentaries, storytelling, and product films MUST use invisible-edit cinema techniques — **Match Cut / Graphic Match**, **Occlusion / Pass-by Wipe** (real foreground element or volumetric light sweep), **3D Push-Through + DoF Pull**, restrained **Motivated Whip Pan** (180° directional motion blur, ≤2–3/film), **J-Cut / L-Cut audio bridges** (0.3–0.6s ambient/foley lead-in or tail carry, zero voice overlap), and **clean hard cuts** (≤1–2 restrained soft dissolves at emotional beats). Avoid cheesy NLE/PPT preset transitions (3D cube spin, card flip, blinds, iris wipe, water ripple, harsh wipe, pixelize) unless a specific style (e.g., papercraft flipbook, retro pixel) or user explicitly requests them.

## 3. Mode A: Direct CLI (Machine-First I/O)

- **Global `--json`**: Available on executable commands and `--version` (redirects human text to `stderr`; stdout is one JSON object: op success `{"ok": true, "command": "...", "op": "...", "data": ...}`, error `{"ok": false, "error": "...", "code": 1}`; `setup --check --json` missing items returns `{"ok": false, "command": "setup", "data": {...}}`; legacy native `--json` commands retain their shape).
- **Global `--input-json <path|->`**: Pass full params JSON from file/stdin (explicit CLI flags override; string values are literal, no `@file` expansion).
- **`@file` / `@-` loading**: Complex JSON/text flags (`--segments-json`, `--cues-json`, `--annotation-json`, `--content`, `--params`, `--brief-json`, etc.) read files via `@<path>` or stdin via `@-` (`@@` for literal `@`; one stdin consumer per call).
- **Exit codes**: `0` success · `1` error · `127` missing external tool · `130` interrupted · others propagate child exit codes.

### Discover Commands in 1 Call (Never Guess Flags)

```bash
onset ops list --json                                # or filter: --domain scene | --query 字幕
onset ops schema scene run-all --json                # full JSON Schema, flags, enums, CLI examples
onset ops schema review_comments_add --json
```

### Status, Gates, Series, Tracks & Diagnostics

```bash
onset status --project-root my-video --json
onset prompt guide render --project-root my-video --mode cli --json   # or --mode studio for raw Desktop prompt
onset gate list --project-root my-video --json
onset gate confirm gate-pilot --said "代表镜确认通过" --project-root my-video --json
onset gate reset gate-pilot --project-root my-video --json

# Series & episode splitting
onset series list --json && onset series create "硬核科普周刊" --id tech-weekly --canvas vertical-3x4 --json
onset init ep01 --series tech-weekly --skip-hyperframes --json
onset series bind tech-weekly --project-root ./existing-proj --episode 2 --json && onset series unbind --project-root ./existing-proj --json

# Story track (single/series with Story Bible + Story Ledger; optional styles: story-theater/* or any film-style)
onset init ep01 --delivery story --canvas landscape-16x9 --film-style story-theater/voxel-theater-3d --skip-hyperframes --json
onset story init --project-root ep01 --mode series --series-id midnight-tales --create-series --series-name "午夜怪谈" --episode 1 --title "雾夜灯塔" --json
onset story bible set --project-root ep01 --bible-json @story-bible.json --json && onset story bible validate --project-root ep01 --json
onset story outline set --project-root ep01 --outline-json @outline.json --json
onset story episode list --project-root ep01 --before-episode 2 --json && onset story episode record-recap --project-root ep01 --episode 1 --title "雾夜灯塔" --recap "守塔人发现逆行怀表" --cliffhanger "地下室响起第二声雾笛" --json

# Launch track (15–30s Product Hypercut, 16:9 or 9:16, EN/ZH, music+SFX or short VO)
onset init promo --delivery launch --canvas landscape-16x9 --skip-hyperframes --json
onset launch brief set --project-root promo --brief-json @launch-brief.json --check-files --json && onset launch storyboard set --project-root promo --storyboard-json @storyboard.json --json && onset launch cues scenes/ --project-root promo --json
onset launch init --project-root promo --production-mode one_take --json && onset launch onetake set --project-root promo --beats-json @onetake-beats.json --sync-storyboard --json && onset launch onetake validate --project-root promo --json

# Diagnostics export (redacted ZIP with system summary, desktop/setup logs, and optional project diagnostics)
onset logs export --output ./onset-diagnostics.zip --project . --json && onset logs export --no-project --json
# Deterministic shot pattern catalog (67 offline blueprints + Disney 12 rules) & structured visual shot design
onset patterns list --categories --json && onset patterns search "tool call" --ratio 16:9 --json && onset patterns show ai-tool-call-loop --json
onset shot recommend scene-001 --json && onset shot brainstorm scene-001 --json && onset shot design scene-001 --camera focus-zoom --mood crisp-explainer --sketch assets/sketch.png --json && onset shot preview scene-001 --render --json
# Note: `onset shot brainstorm scene-001 --apply 1 --json` replaces the scene's entire saved ShotDesign (clearing prior notes/referenceAssets).
# Single-image semantic layer splitting (agy Nano Banana 3) & offline 2.5D parallax export (zero Python/OpenCV)
onset layer prepare hero.png --out work/25d --ratio auto --json && onset layer generate work/25d --provider agy --concurrency 4 --json \
  && onset layer align work/25d --json && onset layer render work/25d --mode oneshot --duration 2.5 --fps 30 --json
# Beat / Music Dance track (zero-Python 3-band cues, offline demo groove, 3:4 / 60fps & seam triplet overlay inspector)
onset init dance --delivery beat --canvas vertical-3x4 --fps 60 --skip-hyperframes --json
onset beat demo-bgm --out demo.wav --duration 12 --bpm 118 --style funk --json && onset beat cues demo.wav --fps 60 --out cues.json --json
onset beat score --preset tech-launch --bars 8 --out bgm.wav --json   # presets: tech-launch|doc-wonder|story-warm|kinetic-beat, or --score score.json / --compile-only / --export-duck-events
onset review seams candidate.mp4 --frames 120,240 --out seam-sheet.png --json && onset review seams candidate.mp4 --board --out board.png --json
# Local clean-room video reverse engineering (CLI only; zero MCP schema growth, no source assets in compiled styles)
onset mimic probe reference.mp4 --out reference-mimic --max-shots 24 --sensitivity 0.45 --json
onset mimic inspect reference-mimic --json && onset mimic list --json
onset mimic extract-style reference-mimic --name clean-tech --title "Clean Tech" --install --json   # or pass reference.mp4 directly
onset mimic clone reference-mimic --mode remix --script script.md --srt voice.srt --brand-primary '#246bfe' --out remix-blueprint --json
onset mimic diff reference.mp4 candidate.mp4 --mode clone --strict --out production/review/mimic --json   # alias: onset review mimic-diff
# Film QA & delivery gates: join-profile, film continuity/rhythm/legibility, and SHA-256 deliver-gate
onset review join-profile production/audio/candidate.mp4 --report-json production/review/join-profile.json --json
onset review film --scene scenes/scene-001 --scenes scenes/ --video production/audio/candidate.mp4 --continuity --rhythm --legibility --json
onset review deliver-gate final.mp4 --record --evidence production/review/review.json --json && onset review deliver-gate final.mp4 --json
# Portable Publish Bundles & Standalone Upload (cross-device / projectless)
onset publish pack --project . --out demo.onset-publish.zip --json && onset publish inspect demo.onset-publish.zip --json
onset publish inbox add demo.onset-publish.zip --json && onset publish inbox list --json
onset upload xiaohongshu-upload --account main --bundle demo.onset-publish.zip --json
```

> **Desktop Studio boundary**: Inside a Desktop-managed session (`ONSET_STUDIO_INBOX` set), `onset gate confirm/reset` and `onset scene run-all --skip-pilot-gate` are blocked so agents cannot bypass user confirmation (`studio_confirm` / UI button).

### Complex Payloads & HyperFrames Boundary

```bash
cat <<'EOF' | onset review-comments add --input-json - --json
{"project_root": ".", "scope": "frame", "target": "scenes/scene-001/scene.mp4", "scene_id": "scene-001", "time_seconds": 2.4, "text": "标题偏右"}
EOF
onset presenter remap --segments-json @segments.json --cues-json @cues.json --json && onset series brief --content @brief.md --json
```

`onset hyperframes <subcommand> ...` passes flags directly to the pinned HyperFrames CLI (`onset hyperframes --help` shows upstream help; `onset help hyperframes` shows OnSet wrapper help/version).

## 4. Mode B: MCP Tool Server (`tools-mcp`)

External MCP clients (Claude Code, Codex, Antigravity, OpenCode, etc.) attach over stdio:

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

Or on macOS without the shim (no system Node.js): `command: "/Applications/片场.app/Contents/MacOS/片场"`, `env: {"ELECTRON_RUN_AS_NODE": "1"}`, `args: ["/Applications/片场.app/Contents/Resources/cli/onset.cjs", "studio", "tools-mcp", "--profile", "orchestrator", "--workdir", "/path/to/project"]`.

- Default `--profile orchestrator` runs in **static compact mode** (core workflow ops exposed directly; extended/plugin ops discovered via `tool_search` and called via `tool_call`; add `--full` to expand all schemas eagerly).
- Long tasks (`scene_run_all`, `align_run`, `concat`) return a job handle after `wait_seconds`; resume with `job_wait` or cancel with `job_cancel`.
