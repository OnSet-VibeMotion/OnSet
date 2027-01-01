<p align="right"><a href="./README.md">简体中文</a> | English</p>

<p align="center"><img src="docs/showcase/showcase.en.jpg" alt="Nine films made with OnSet" width="100%"></p>

# OnSet

<p align="center"><img src="apps/desktop/build/icon.png" alt="OnSet app icon" width="96" height="96"></p>

**Talk with an agent, and turn an idea into a video.**

OnSet (片场, "film set") now ships in two forms sharing the same TypeScript engine and deterministic operation registry:

- **Desktop App (OnSet Studio, macOS & Windows)**: Say what you want in a chat, and an agent works like a film crew—writing the script, recording the voice-over, timing the subtitles, planning the shots, rendering the motion-graphics scenes in parallel, cutting them together, making covers, and getting the film ready to publish, stopping to ask you whenever a decision is yours. Hand it an article or narration script, or start from nothing; it also supports beat-synced films with no voice-over, in vertical or landscape.
- **Standalone CLI ([`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli), Node.js 22.19+)**: Published on npm for terminal users, CI pipelines, and external AI agents (Claude Code, Codex, Antigravity, OpenCode, Grok, etc.). It exposes an Agent-First CLI (global `--json` / `--input-json` / `@file`, one-call `ops list/schema` introspection), autonomous end-to-end CLI production (`prompt guide --mode cli` + `scene run-all --skip-pilot-gate`), and a stdio MCP tool server (`onset studio tools-mcp`). See the [CLI README](packages/cli/README.md) and the [Agent Skill runbook](skills/onset-cli/SKILL.md).

Inside the desktop app, an AI orchestrator of your choice does the production: Codex, Claude Code, Qoder (China or international edition), CodeBuddy, OpenCode, MiniMax Code, Antigravity CLI, xAI Grok, or the built-in Producer ("制作人"). You tell it what you want in the chat and make the calls at each checkpoint. Project prompts, publishing templates, and skills ship inside both the desktop app and the standalone CLI. The HyperFrames skills are installed into the project at a pinned official release, so a project is self-contained: copy the directory to another machine with OnSet Studio or `@onset-vibemotion/cli` installed and carry on.

## Install

### Desktop app (OnSet Studio)

[Download the latest release](https://github.com/OnSet-VibeMotion/OnSet/releases/latest). GitHub Releases provides these installers, with `checksums.txt` for verification:

- macOS: download `OnSet-<version>-arm64.dmg` for Apple Silicon or `OnSet-<version>-x64.dmg` for Intel, then drag OnSet into Applications.
- Windows x64 (experimental): run `OnSet-<version>-windows-x64-setup.exe`. The Windows port is incomplete; tool downloads and parts of the production workflow still need adaptation. The installer is unsigned.

The new macOS release workflow requires code signing and Apple notarization. For older unsigned installers, you may need to go to System Settings → Privacy & Security and click "Open Anyway" on first launch.

Desktop requirements:

- macOS (Apple Silicon or Intel) or Windows x64
- At least one logged-in CLI among Codex, Claude Code, Qoder (China or international edition), CodeBuddy, OpenCode, MiniMax Code (`mcode`), Antigravity CLI (`agy`), and xAI Grok (`grok`) — or use the built-in Producer ("制作人") with a custom model service
- Voice defaults to the local Breeze TTS 2 on Apple Silicon (offline, no account; the setup page downloads its ~4.6 GB model once). Intel Macs default to MiniMax, which needs an account. Either can be changed in Settings

You do not need to install Node.js, Python, FFmpeg, Git, or Homebrew. The Chromium used for rendering and the runtime both ship with the client. Everything else is downloaded with one click on the first launch, from "Assemble your crew" on the home page. It comes in four groups (picture, editing, voice, subtitles), takes a few minutes, and is shared by every project afterwards. An existing FFmpeg on the machine is used as is.

If GitHub is slow, enter a proxy under "Network" on the setup page; a retry resumes where it stopped. Multi-GB resources such as the beat-analysis environment and the film-style library are listed under "Might need later" and can be installed when you need them.

Nothing else in the client downloads from the network. If creating a project, switching styles, or rendering finds something missing, it points you back to the setup page instead of stalling halfway.

The client reads `PATH` from your login shell even when launched from Finder or the Dock, so orchestrators installed through Homebrew, asdf, or nvm need no extra setup.

### Standalone CLI (`@onset-vibemotion/cli`)

The standalone CLI is published on npm ([`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)) via GitHub Actions OIDC Trusted Publishing with SLSA provenance. Four ways to install or run it:

```bash
# 1. Install globally from npm (requires Node.js 22.19+)
npm install -g @onset-vibemotion/cli

# 2. Run on demand without global install (requires Node.js 22.19+; does not add `onset` to PATH—prefix later commands with `npx @onset-vibemotion/cli`)
npx @onset-vibemotion/cli --version

# 3. Install the offline tarball from GitHub Releases (verify with checksums.txt; bundles assets/ and SKILL.md)
npm install -g ./onset-vibemotion-cli-<version>.tgz

# 4. Install a user-level shim (~/.local/bin/onset) from an installed macOS desktop app (no system Node.js/npm needed)
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

Prepare local prerequisites once before creating projects or rendering (HyperFrames CLI & skills, headless browser, ffmpeg, voice/alignment tools; automatically reused if you already ran "Assemble your crew" in OnSet Studio, except the headless browser—standalone CLI does not use the desktop app's bundled Chromium and downloads `chrome-headless-shell`, ~390 MB, unless a cache exists). If using `npx` without global install, replace `onset` below with `npx @onset-vibemotion/cli`:

```bash
onset setup --check --json
onset setup --json
```

See [External AI Agents (CLI & MCP)](#external-ai-agents-cli--mcp), [`packages/cli/README.md`](packages/cli/README.md), and [`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md) for the full CLI command reference and autonomous workflow.

## Create a project

On the home page, type what you want to make or drop an article into the input box. This creates a project and starts production. You can also open an existing project from File → Open Project Folder…

You pick the canvas once when creating the project, and it stays fixed after that:

| Canvas | Size | Use |
|---|---|---|
| Vertical 3:4 | 1080×1440, 30fps | Default; knowledge and tech explainers |
| Vertical 9:16 | 1080×1920, 30fps | Full-screen vertical platforms such as Douyin |
| Landscape 16:9 | 1920×1080, 30fps | Bilibili, YouTube, and other landscape platforms |

The landscape safe area avoids the player controls and progress bar at the bottom. The vertical one avoids Douyin's right-side action rail.

The narration mode is also chosen at creation:

- Single narrator (the default).
- Multi-role dialogue: also writes a cast roster and a character-pack directory. See "Multi-role narration" below.
- Two optional formats: solo song explainers and beat-synced reels without narration.
- Story track (`--delivery story`, single episode or serialized via `series`): adds a structured Story Bible (world, characters, recurring locations, props), cross-episode Story Ledger (recaps, character state transitions, open/resolved foreshadowing, cliffhangers), anti-PPT cinematic storyboarding prompts, and `onset story ...` CLI/MCP operations; pairs out of the box with offline `story-theater` styles (`story-theater/voxel-theater-3d`, `story-theater/clay-stopmotion-3d`, `story-theater/noir-comic-2d`, `story-theater/watercolor-storybook-2d`), offline `stickman` styles (`stickman/minimal-handdrawn`, `stickman/colorful-handdrawn`, `stickman/retro-tv-crt`, `stickman/survival-drama`, `stickman/character-explainer`, `stickman/live-sketch`), or any other registered film-style plugin.
- Launch track (`--delivery launch`, 16:9 or 9:16, EN/ZH): creates 15–30s Product Launch / Brand Promo Films ("Product Hypercut") with a Brand & Product Fact Verification Gate (`launch-brief.json` auditing official logo, hex palette, offline typography, real UI screenshots, and source-backed claims), a 5-act hypercut storyboard (`Hook → Contrast → Real UI Reveal & Live Demo → Proof Montage → Brand Lockup & CTA`), support for pure music + SFX silent-narration or punchy short voiceover, and `onset launch ...` CLI/MCP operations.

The orchestrator, renderer (and the model each one uses), voice and alignment tools, concurrency and memory are chosen in the client's Settings (the gear at the top right, or ⌘,). Global settings apply to every project; a project that needs something different sets it in the "This project" column, which writes the project's `onset.conf`, and "Follow global" undoes that. Values resolve in this order: environment variables > project `.env` > project `onset.conf` > global settings > built-in defaults.

If you would rather not install an AI CLI, pick "制作人" (Producer, the orchestrator bundled with the app) and set up a model service under "制作人的模型服务" in Settings: a protocol (OpenAI-compatible or Anthropic), a base URL, an API key and a model name. DeepSeek, Kimi, Zhipu GLM, Alibaba Bailian, MiniMax, Anthropic, OpenAI and OpenRouter have presets that fill in the address and a recommended model; for a relay, a company gateway or a local server, enter its address. You can save several services and pick one to use. Keys are stored only in an owner-readable file in your user data directory. Visual QC and the final review need to look at screenshots, so each service says whether its model can see images (presets set this; the recommended DeepSeek and Zhipu GLM models read text only). When it cannot, Settings marks it and the chat warns you before you start; the Producer then switches the screen to the images and asks you to look instead of pretending it did. The Producer can both orchestrate and render individual scenes using the configured custom model service. Choose it as the scene renderer; the default model follows the active service, with an optional renderer model override. External tools such as Claude Code and Codex remain available. The first-run guide checks for one, and "Start production" stays disabled while the configured renderer is missing.

The bar under the chat input can also pick a different orchestrator and renderer, and their models, for one session without touching any file. Model lists come from the tools themselves (codex, both qoder editions, codebuddy and opencode list what your account and providers offer; claude offers the fable / opus / sonnet / haiku aliases); pick "Other…" to type a model that is not listed, or leave "Default" to use the tool's own default. Next to the model sit the options that tool supports: reasoning effort and fast mode for Claude Code and Codex (fast mode needs an account that has it; Codex's effort levels depend on the model), reasoning effort and context window for Qoder, reasoning effort for CodeBuddy, the model's reasoning variant for OpenCode (pick a model first), and thinking level for the built-in Producer. Settings keep one set each for the orchestrator, the renderer and the polish/check tool; the chat bar can change them for one session. Leave them unset to use the tool's own defaults.

Voice options:

- MiniMax and Alibaba Bailian.
- Edge read-aloud: no credentials, good for previews.
- ElevenLabs and Tencent Cloud.
- MLX: local and offline, Apple Silicon only.
- Breeze TTS 2: local and offline on Apple Silicon (mlx-audio), Windows x64 (NVIDIA CUDA), and Linux x64 (automatic NVIDIA CUDA detection with automatic CPU fallback; override with `ONSET_BREEZE_BACKEND=auto|cuda|cpu`). The model and the speech it generates are for research and non-commercial use only; commercial use needs written authorization from RESONIA, Inc.

Credentials always go through each tool's own login. The project `.env` may not store an API key, token, secret, or password.

The subtitle timeline comes from known-text forced alignment. On Apple Silicon this uses mlx-audio's Qwen3-ForcedAligner; elsewhere it uses FunASR.

All built-in speech providers run through OnSet tools. The agent supplies text, a voice and delivery settings; OnSet handles provider arguments, local models, audio conversion and cancellation. Each take produces a 48 kHz stereo WAV and keeps source audio, timestamps and settings separately. New takes use new filenames to preserve approved audio.

With Breeze, the voice comes from the voice library on the workbench's Voice page: a reference clip plus its exact transcript, stored in a user-level folder and shared by all projects. Every film is cloned from it, so an account keeps one voice across films. A new voice can be recorded from the microphone, designed from a one-line description (the local Breeze generates takes to pick from), or uploaded. Breeze can also direct the tone paragraph by paragraph while keeping the same voice, and the script can carry vocal events such as `<|[笑]>` and `<|[叹气]>`. Only clone your own voice or one you are authorized to use; the Breeze model and the speech it generates fall under the BreezeBlue Research and Non-Commercial License noted above.

## The workspace

The chat is the main entry point. The client starts the orchestrator in the project directory, shows its output live, and resumes the same CLI session across turns. "Start production" runs the whole production from the beginning; you then keep refining in the same session. You can also open a new conversation for a local change.

- **The client never edits project files itself.** Changes come only from an orchestrator turn, or from buttons such as render, concatenate, validate, review, and confirm beat grid.
- **Every turn can be reverted.** The project is snapshotted at the start and end of each turn, and the files the turn changed are listed afterwards. You can view each file before and after, or revert the whole turn.
  - If a file changed again after that turn, the revert is refused as a whole; there is no partial revert.
  - Media files and files over 2 MB are listed but not reverted; re-render them when needed.
- **One writer at a time.** While a turn runs, render, concatenate, and similar buttons answer "project busy", and the other way round. Messages sent during a turn are queued and merged into the next turn.
- **Sessions survive restarts.** Sessions, events, and snapshots live under the project's `production/studio/`. When a CLI session can no longer be resumed (for example, it expired), a new one starts with the conversation so far.

The preview is on the left and the chat on the right.

- The top bar shows the four numbered steps in production order: script, scenes, film, publish. You can switch between them with ⌘1–⌘4 from the View menu.
- Composition, style, review, memory, and files are listed in small type on the right.
- The orchestrator switches the view itself when it wants you to look at a page.
- Text, script paragraphs, scenes, and files can be right-clicked → "Quote in chat".
- In the input box, `@` completes files and scenes, and `/` completes common commands.
- While the window is in the background, a system notification fires when a turn or render finishes, and the Dock icon shows how many jobs are running.

The orchestrator and the renderers use the production tools through onset's tool service (MCP). Voice alignment, deriving scene durations from the storyboard, rendering, concatenation, validation, and review are all deterministic tool calls. Calculations that fail silently when wrong, such as frame numbers and timelines, are never left to the model.

## Production flow

1. **Final script.** The orchestrator writes the narration script from the article and puts it on the script page for you to review. The final script marks:
   - places where display and reading differ, as `<display|reading>`, for example `<2025年|二零二五年>`
   - protected phrases, as `@{phrase-id}…@{/phrase-id}`
2. **Voice-over and subtitles.** After the voice-over, the aligner's per-character output is matched back to the final script. This writes the subtitles and the phrase timeline. A protected phrase that does not line up is reported with the script's line and column. Deliberate phrase-boundary fixes go into `production/phrase-adjust.json`, each with a reason.
3. **Storyboard.** The plan `production/scene-plan.json` says only which subtitle or phrase each scene starts at, and which side of a pause it cuts on. The whole-frame ranges are derived by code. The plan can also declare:
   - a film-wide palette
   - chapters
   - scene handoffs: a device (carry, shape match, push through, color flood, pan, settle back to the base color) plus one sentence describing the frame at the cut

   Both sides of a cut receive the same agreement. The review compares the frames either side of each cut and fails the film if they do not connect.
4. **Rendering.** Scenes render concurrently, longest first. Each scene gets its own local data: canvas, safe area, and subtitles and phrases converted to scene-local frames. The built-in `scene-kit` skill provides a frame-driven subtitle component and helpers.
5. **Concatenation, music, review, covers, and publishing.**

A scene with a valid output and unchanged inputs is skipped. When an output passes validation, an input fingerprint is stored in the scene's `.onset-render.json`. It digests each input separately:

- the assembled render prompt, `scene.json`, and `prompt.md`
- the subtitles and character packs
- the renderer
- the skill contents and the version

A scene whose inputs changed is marked Stale, with the changed items named, and is only overwritten when you explicitly re-render. Every render attempt keeps a record: duration, outcome, and token usage when it can be read. Before a re-run, the previous output and logs are archived into `attempts/`.

### Visual direction

Projects no longer preset or lock a visual style. The tools guarantee the canvas, frame rate, and render determinism. Palette, typography, layout, materials, and motion are decided by the model from the film's content and each scene, so scenes may use different visual languages. The project's `frame.md` records only technical facts about the canvas: size and frame rate, safe areas, default burned-in caption styling, and loudness targets.

### Film style (optional)

To render the whole film in one style, pick one from a style source. The registered sources are [lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar) by LemoLab (66 styles, with a [gallery](https://lemomo-ai.github.io/lemo-opuscar/)) and [anidoodle](https://github.com/alexgreensh/anidoodle) by Alex Greenshpun (32 hand-drawn looks painted entirely in code, such as pencil and watercolour, sumi-e, ukiyo-e woodblock, embroidery and scratchboard; [gallery](https://github.com/alexgreensh/anidoodle/blob/main/skills/anidoodle/assets/styles.jpg)) and [huashu-art-motion](https://github.com/alchaincyf/huashu-art-motion) by Huashu (26 looks from art history, such as Van Gogh, Monet, Klimt, Egyptian tomb painting, Dunhuang murals, Bauhaus and pop art, every frame drawn in code; [overview](https://github.com/alchaincyf/huashu-art-motion/blob/main/assets/%E5%85%A8%E9%A3%8E%E6%A0%BC%E6%80%BB%E8%A7%88.jpg)). More sources can be added later.

- You can pick directly on the home page, in the new-project dialog, and on the Style page (grouped by source, with posters and search), and switch or remove it there too.
- If you have not picked one, the orchestrator suggests two or three at the script-review checkpoint, based on the subject.
- A single scene can name a different style. When neighbouring scenes use different styles, the storyboard must say how the picture changes over at the cut.

The chosen style is installed into the project's `.agents/skills/onset-film-style/` as three files:

- `STYLE.md`: the style's invariants
- `SKILL.md`: how to use it and where the technique references are
- `onset-film-style.json`: source and version

Renderers must follow `STYLE.md`, while content still comes from each scene's own copy. Switching or removing a style makes rendered scenes Stale. Only the picture is taken from the style; music is still chosen from licensed material.

### Skills

When a project is created, the HyperFrames official skills at pinned release 0.10.85 are copied from the local cache into the project's `.agents/skills/`. They sit next to the built-in skills:

- `text-to-lottie`: Lottie layers such as logo reveals, icons, loaders, SVG strokes, and vector effects
- `algorithmic-art`: algorithmic and generative visuals
- `scene-kit`

Skills are installed per project rather than in HOME so that projects never overwrite each other.

The upstream installer, `hyperframes skills`, clones the repository's default branch and has no way to request a tag or commit. In testing, `hyperframes@0.8.1` and `0.8.14` installed byte-identical skills, both equal to that day's `main`. So OnSet shallow-clones by tag itself and verifies the commit and the skill count. It then records the version, commit, and a per-skill content digest in `.agents/skills/hyperframes-upstream.json`.

## Multi-role narration

In a multi-role dialogue project, the presence of `cast.yaml` (the roster) and the `cast/` directory is what turns the mode on.

A character pack is a directory under `cast/<id>/`:

- `character.yaml` is the single source of truth: voice, rig joints, poses, and optional multi-view and turnaround paths.
- One `rig.svg` skeleton, or one per view.
- `dna.md` holds the persona for the orchestrator and does not affect rendering.

Per-speaker voice-overs are rebuilt into one timeline by the tools and then cut into beats per scene. The working rules are the appendix at the end of the production prompt ("附：多角色叙事作业规程").

## Render memory

Render memory lets a project understand you better over time and makes the next render better than this one. It is on by default; `MEMORY=off` turns it off. Memory is stored as plain text in a user-level directory (default `~/.local/share/onset/memory`), never in any tool's private memory.

| Layer | Content | Source |
|---|---|---|
| Episode | One render attempt or one piece of feedback: the frozen scene input, which memories were recalled, each check's result | Written automatically on every render |
| Lesson | A checkable constraint with positive and negative examples, naming the checker that judges it | Drafted from recurring failures when you confirm the film on the film page ("Looks good") or in the chat. Takes effect only after passing an exam |
| Preference | A long-term inclination ("from now on…", "I don't like…") | What you say in the chat is recorded and applied at once. Ones the orchestrator inferred, repeated asks, and reverted turns need your confirmation |

Before each scene starts, the few most relevant entries are recalled by scene features (Chinese text, canvas, cast, beat sync, handoff device…) and keywords. They are injected into the prompt's fixed "memory" section, with at most 3 lessons.

New lessons start on trial and are used only in exams. The trial group must score strictly higher than the control group. It also must not fail, on any renderer, any question the control group got right.

Different models make different mistakes. A lesson can be scoped to a renderer or a model, and effect statistics are kept per renderer/model.

The memory page explains what it does in three steps. Render records, effect comparison, exams, and snapshot rollback live under "Advanced".

## Safety mode

Orchestrators and renderers are confined to the project workspace. They are allowed:

- file edits and the production tools
- read-only inspection and text processing
- copy and move within the workspace
- `curl` for fonts and licensed assets
- `python3` / `node` for scripts
- the current alignment tool command (speech synthesis runs through OnSet tools)

`.env` cannot be read. `sh` / `bash`, `rm`, permission changes, and install commands are not on the list.

A command outside the allowlist is not simply refused. A card appears above the chat asking you, and you can:

- allow it once
- always allow it (recorded in this project's `production/studio/permissions.json`)
- never ask again
- deny it

"Never ask again" turns on Auto-approve in Settings: later requests are allowed without a card, and the chat keeps a line saying what was auto-approved. Auto-approve can be on globally or for one project, and can be turned off in Settings at any time. Tool sandboxes (such as codex's workspace-write) still apply.

Every orchestrator asks this way:

- claude and qoder (both editions) go through an approval service.
- codebuddy, opencode, codex, MiniMax Code, Antigravity CLI, and Grok switch to a two-way protocol (`codebuddy --acp`, `opencode acp`, `codex app-server`, `mcode acp`, `agy acp`, `grok --permission-mode default agent`). MiniMax Code reports no token counts over ACP, so its orchestrator turns are recorded with usage unknown.

opencode and codebuddy end the turn after a denial. The chat says so, and you can tell it to try another way.

To permanently allow more commands, list them in the project config's `ORCHESTRATOR_ALLOW_COMMANDS` as comma-separated command prefixes, such as `uv run, pnpm, magick`. Allowing an interpreter means scripts can do anything. Safety mode guards against mistakes and out-of-bounds commands, so do not hand untrusted input to the orchestrator.

## Usage

Token usage is recorded for every render and every chat turn. Failed, retried, and cancelled calls are counted too.

- The scene timeline shows the project's running total; hover it for the render and orchestration split.
- The scene toolbar shows each scene's total.

Accounting is uniform across tools: input includes cache hits, and output includes reasoning tokens. Numbers from different tools can therefore be compared and added.

## Checks and validation

A successful render is not a correct picture. Text buried under graphics, Chinese fonts silently falling back to boxes, and animation freezing halfway all still exit 0. So every step has machine checks:

- **Scene output**: canvas, frame rate, duration, no audio track, and a full decode to count frames. A scan of the HTML/JS/CSS the render actually loads catches anything that makes a frame differ between two renders or silently swaps a font. Any hit fails the scene without retries:
  - reading the clock, `Math.random()`, `requestAnimationFrame`
  - infinite loops and network access during rendering
  - online fonts
  - `@font-face` rules pointing at missing files or using `font-display: swap`
- **Concatenation**: no scaling or retiming. A resolution or frame-rate mismatch fails and asks for a re-render; only codec and pixel format are normalized.
- **Reading time**: whether each readable element stays long enough to read, appears no earlier than its narration, and follows the narration order. The thresholds come from Netflix's Simplified Chinese subtitle guidelines.
- **Subtitles**: an energy envelope independently decides when there is sound, catching global offsets and uncovered speech.
- **Whole-film review**: audio and video lengths, total frames against the sum of the scenes, and frames at every cut, with per-scene contact sheets. It also measures integrated loudness and true peak, as hints only. The review page shows the problem count, frames, loudness, and true peak.

## Platform covers

Besides the film, the deliverables include a cover per platform. Each cover is composed on its own; none is a frame grab, and none is a rescale of another.

| Platform | Cover ratio | Recommended size |
|---|---|---|
| Douyin | Landscape 4:3 + portrait 3:4 (both required) | 1440×1080, 1080×1440 |
| Xiaohongshu | Portrait 3:4 (1:1 and 4:3 also accepted) | 1080×1440 |
| WeChat Channels | Portrait 3:4 (16:9 also accepted) | 1080×1440 |
| Bilibili | Landscape 16:10, title inside the centered 1600×1080 safe area | 1920×1200 |
| Zhihu | Landscape 16:10 | 1920×1200 |

The publish page is laid out as status → copyable title / description / topics → registered covers → remaining manual checks.

Publish validation checks that each cover's ratio is accepted, that its measured size matches the declared one, and that the short side is at least 1080. When the status is ready, every target platform's covers must be present. The specs come from research in 2026-10; most official help pages require login, and the Zhihu entry rests on a single source.

## Optional: solo song explainers

Song mode writes lyrics and a style from the article and generates candidates. Alignment and the storyboard start only after you have listened and picked one. The first version does not mix songs with multi-role or narration.

You can generate through an API or on a web page yourself. In web mode, the orchestrator gives you two copyable texts, the lyrics and the style, and pauses. Once you have generated the song on the web, drop the MP3/WAV into the chat. An uploaded file is not a selection; you still listen and confirm.

| Platform | Local environment variable / requirement |
|---|---|
| Web (manual) | No API key |
| Mureka | `MUREKA_API_KEY`; default `mureka-9.5`; API credit is separate from web membership |
| Google Lyria | `GEMINI_API_KEY`; default `lyria-3.5`; needs the matching Gemini API access and billing |
| Bailian | `DASHSCOPE_API_KEY`; a Beijing-region pay-as-you-go key with Fun-Music invite access; Token Plan does not cover it |
| ElevenLabs | `ELEVENLABS_API_KEY`; Music API access and paid credit |
| fal | `FAL_KEY`; hosted `fal-ai/ace-step`, no deployment |
| MiniMax | `mmx` login; some accounts get 410 from the music API, which is closed to new users |
| Self-hosted ACE-Step | `ACESTEP_API_KEY` if the service requires it; needs an existing service |

Keys are set only on your machine, never in YAML or the project `.env`. In safety mode, pass the variable names explicitly through `ONSET_PASSTHROUGH_ENV`.

Lyrics alignment uses [Xingyu](https://github.com/wangjiqing/xingyu-lyrics-aligner), pinned at v0.6.1. It needs a separate Python 3.11–3.13 environment, with `python` in `song.yaml` set to that environment's absolute Python path.

A successful alignment does not mean the sung words are right. Check the core facts and terms by hand, and spot-check line starts against a ≤200 ms error target. Scenes cover the full audio from zero, with no retiming and no extra BGM.

## Optional: beat-synced reels without narration (in progress)

On-screen text, no voice-over, and every cut lands on a downbeat. The beat page walks you through six steps:

1. story and copy
2. import music
3. analyze beats
4. listen and confirm
5. storyboard
6. make scenes

The beat-analysis environment (beat-this + torch, about 1 GB) is installed once under "Beat sync" on the setup page and shared by all beat projects.

The beat page draws:

- the waveform
- a tick for every beat
- downbeats and bar numbers
- the storyboard's scene bars

Playback adds clicks. If the downbeats are shifted as a whole or the meter is wrong, change "beats per bar / which beat is the downbeat" on the page and hear the result at once.

A draft grid never takes effect directly; you move on only after listening and confirming. The storyboard describes scenes in bars only, and cut frames come from a single formula: downbeat seconds × fps, rounded.

Beat analysis uses [beat-this](https://github.com/CPJKU/beat_this) (ISMIR 2024; code and weights are MIT). It gives both beats and downbeats and runs on a CPU, with no dependency on madmom.

## Writing a plugin

To add a step to the production flow (for example, automatic publishing), write an `onset-station.json` as described in [docs/plugin-authoring.md](docs/plugin-authoring.md) (Chinese) and install it under "我的插件" in the client's settings. A plugin is installed once for this computer and applies to every project; the kinds of video and styles it brings can be picked when creating a project.

## External AI Agents (CLI & MCP)

Outside the desktop app, external AI agents (Claude Code, Codex, Antigravity, OpenCode, Grok, etc.) and automation scripts can use the standalone CLI ([`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)) or attach the stdio MCP tool server to run the full workflow from project creation through rendering, QA, and delivery.

- npm package: [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)
- CLI guide: [`packages/cli/README.md`](packages/cli/README.md)
- Agent Skill runbook (bundled in both the repo and the npm package): [`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md)

### Mode 1: Agent-First CLI (`onset`)

#### Core commands

| Command | Purpose |
|---|---|
| `onset --help` / `onset --version` | Top-level help, exit codes, and version |
| `onset setup [--check] [--only ...] --json` | Check or download local prerequisites (HyperFrames CLI & skills, browser, ffmpeg, voice/align tools, style libraries) |
| `onset ops list --json` / `onset ops schema <cmd> --json` | Discover all 160+ operations and exact JSON Schemas (flags, enums, CLI examples) in one call |
| `onset init` / `onset status` / `onset config get\|set` | Initialize a project, inspect canvas/progress/gates, and read or update resolved settings |
| `onset film-style` / `onset voice` / `onset align` / `onset audio` | Pick a film style, synthesize voice-over, run forced alignment, compute timing reports, and mix audio |
| `onset prompt show` / `onset prompt guide <stage>` | Print the assembled production prompt or read stage rules (`--mode cli\|studio`; pure CLI defaults to `--mode cli`) |
| `onset scene prepare\|cues\|run\|run-all\|seams\|qa-probe` | Create scene folders, compute frame ranges, batch-render (`--skip-pilot-gate` for autonomous CLI), repair handoff seams, and run QA probes |
| `onset gate list\|confirm\|reset` | Inspect, confirm, or reset review gates in pure CLI mode (blocked inside Desktop-managed sessions) |
| `onset concat` / `onset media frame-qc` / `onset review` / `onset validate video` | Concatenate scenes, run frame-level QC, review the candidate film, and validate final delivery |
| `onset split` / `onset series` | Zero-rerender episode splitting and cross-episode series management |
| `onset logs export [--output <zip>] [--project <dir>] [--no-project] --json` | Export a redacted diagnostic logs ZIP bundle (system summary, desktop/setup logs, and optional project diagnostics) |
| `onset install-cli` | Install a user-level shim (`~/.local/bin/onset`) from a repo build or an installed desktop app |

#### Autonomous production & `onset-cli` Skill integration

Equip your external AI agent (Claude Code, Codex, Antigravity, Grok, etc.) with [`skills/onset-cli/SKILL.md`](skills/onset-cli/SKILL.md) (also shipped inside the `@onset-vibemotion/cli` npm package). In pure CLI mode, the agent aligns once up front (topic, canvas, visual style, voice) and runs end-to-end to `final.mp4` without mid-pipeline pauses:

```bash
# Install (choose one): npm / npx / GitHub Releases offline .tgz / source build
npm install -g @onset-vibemotion/cli
# npx @onset-vibemotion/cli --version
# npm install -g ./onset-vibemotion-cli-<version>.tgz
# npm ci && npm run build -w @onset-vibemotion/cli && npm run onset -- install-cli

# Inspect or download prerequisites once (installing/building the CLI does not auto-download them)
onset setup --check --json
onset setup --json

# Introspect commands and exact JSON Schemas in one call
onset ops list --domain scene --json
onset ops schema scene run-all --json

# Initialize a project (add --skip-hyperframes if offline), check status, and read stage craft rules
onset init my-video --canvas vertical-3x4 --json
onset status --project-root my-video --json
onset prompt guide render --project-root my-video --mode cli --json

# After scripting, alignment, storyboarding, and generating `my-video/scenes/<scene-id>/scene.json` via `onset scene prepare` and `onset scene cues`,
# run batch rendering from inside the project directory so `my-video/onset.conf` is loaded (`--skip-pilot-gate` bypasses the pilot gate; or confirm manually via `onset gate confirm`)
(cd my-video && onset scene run-all scenes --skip-pilot-gate --json)
(cd my-video && onset scene seams scenes/ --json && onset concat scenes/ --out production/silent-master.mp4 --json)
onset gate list --project-root my-video --json
onset gate confirm gate-pilot --said "Pilot scene approved" --project-root my-video --json

# Pass complex JSON/text payloads via --input-json <file|-> or @<filepath> (use @@ for a literal leading @)
onset presenter remap --segments-json @segments.json --cues-json @cues.json --json
```

### Mode 2: MCP tool server (stdio)

Configure `onset` as a stdio MCP server in any MCP-compatible client (default static compact mode: core tools exposed directly plus `tool_search` / `tool_call` and `job_wait`):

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

## Development

Building from source needs Node.js 22.19+:

```bash
npm ci
npx tsc --noEmit -p packages/engine          # type-check the engine, onset, and the client
npx tsc --noEmit -p packages/cli
npm run typecheck -w onset-desktop
npx vitest run --root packages/engine        # unit and integration tests (cases needing ffmpeg or rsvg-convert skip without them)
npx vitest run --root packages/cli
npm run build -w @onset-vibemotion/cli       # onset → packages/cli/dist/onset.cjs
npm run onset -- --version                   # run the onset CLI via its official bin entry
npm run desktop                              # build and launch the client
npm run test:e2e -w onset-desktop            # client end-to-end tests (Playwright, Electron mode, no windows pop up)
npm run dist -w onset-desktop                # build an unpacked app for the host OS (apps/desktop/release/)
```

`onset` (`packages/cli`, published as [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)) shares the same engine and operation registry with the desktop client: it serves both as the desktop app's background runner and MCP tool server (`onset studio tools-mcp`), and as a standalone Agent-First CLI via npm, `packages/cli/bin/onset.mjs`, and `onset install-cli`.

After changing the canvas table or the `frame.md` template, run `npm run generate -w @onset/engine` and commit the generated `assets/presets`. Development conventions are in `AGENTS.md` and `packages/engine/CONVENTIONS.md`.

Push a `v<version>` tag or publish its GitHub Release to sync the version into both `onset-desktop` and `@onset-vibemotion/cli`, build macOS arm64 / x64 DMGs, the Windows x64 installer, and the standalone CLI `.tgz`, upload all assets and SHA-256 `checksums.txt` once both platforms succeed, and publish `@onset-vibemotion/cli` to npm automatically via OIDC Trusted Publishing with SLSA provenance (`next` dist-tag for prereleases containing `-`, `latest` for stable releases; skipped if the version already exists). Reruns replace the assets on the same Release.

Before releasing for macOS, configure the signing certificate and notarization Secrets described in [macOS signing and notarization](docs/macos-signing.md) (Chinese). Manual Release workflow runs (`workflow_dispatch`) also sign, notarize, and smoke-test the standalone CLI tarball, uploading Actions artifacts only without publishing a Release or running `npm publish`.

OnSet is licensed under the [Apache License 2.0](./LICENSE). HyperFrames is an independent Apache-2.0 project, used at a pinned release when a project is created.

The `references/` of the built-in `text-to-lottie` skill are trimmed from [diffusionstudio/lottie](https://github.com/diffusionstudio/lottie) (MIT). The copyright notice and the record of what was kept, dropped, and changed live in `LICENSE` and `ATTRIBUTION.md` under `assets/shared/.agents/skills/text-to-lottie/`.
