# @onset-vibemotion/cli

OnSet (片场) standalone Agent-First CLI and MCP tool server for autonomous motion-graphics video production — sharing the same engine and operation registry as the [OnSet Studio desktop app](https://github.com/OnSet-VibeMotion/OnSet/releases/latest).

> Requires **Node.js >= 22.19** (or reuse the bundled runtime inside the macOS OnSet Studio desktop app).

## Install & Quick Start

```bash
# Install globally from npm
npm install -g @onset-vibemotion/cli

# Or run on demand without global install (prefix later commands with `npx @onset-vibemotion/cli`)
npx @onset-vibemotion/cli --version

# Or install the offline tarball from GitHub Releases (verify with checksums.txt)
npm install -g ./onset-vibemotion-cli-<version>.tgz

# Or reuse the packaged macOS desktop app runtime (no system Node.js/npm needed)
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

Prepare local prerequisites (HyperFrames CLI & skills, headless browser, ffmpeg, voice/alignment tools) once before creating projects:

```bash
onset setup --check --json
onset setup --json
```

Discover every available command and its exact JSON Schema in one call:

```bash
onset --help
onset ops list --json
onset ops schema scene run-all --json
```

## Core Commands

| Command | Purpose |
|---|---|
| `onset --help` / `onset --version` | Top-level help, exit codes, and version |
| `onset setup [--check] [--only ...] --json` | Check or download local prerequisites |
| `onset ops list --json` / `onset ops schema <cmd> --json` | One-call command catalog and exact JSON Schema introspection |
| `onset init` / `onset status` / `onset config get\|set` | Initialize a project, inspect progress/gates, and read or set resolved config |
| `onset film-style` / `onset voice` / `onset align` / `onset audio` | Pick a film style, synthesize voice-over, align subtitles, compute timing reports, and mix audio |
| `onset prompt show` / `onset prompt guide <stage>` | Print full prompt or stage craft rules (`--mode cli\|studio`; pure CLI defaults to `--mode cli`) |
| `onset scene prepare\|cues\|run\|run-all\|seams\|qa-probe` | Prepare scenes, compute cues, batch-render (`--skip-pilot-gate` in pure CLI), repair handoff seams, and run QA probes |
| `onset gate list\|confirm\|reset` | Manage review gates in pure CLI mode (blocked inside Desktop Studio sessions) |
| `onset concat` / `onset media frame-qc` / `onset review` / `onset validate video` | Concatenate scenes, run frame QC, review candidate film, and validate final delivery |
| `onset split` / `onset series` | Zero-rerender episode splitting and cross-episode series management |
| `onset logs export [--output <zip>] [--project <dir>] [--no-project] --json` | Export a redacted diagnostic logs ZIP bundle (system summary, desktop/setup logs, and optional project diagnostics) |
| `onset studio tools-mcp` | Start the stdio MCP tool server (`--profile orchestrator\|renderer`) |

## Autonomous CLI Production

In pure CLI mode (outside the Desktop app), `onset` supports end-to-end automated video creation from script to final MP4:

```bash
onset init my-video --canvas vertical-3x4 --json && cd my-video
onset film-style list --compact --limit 20 --json
onset film-style use <style-key> --json

# Script -> TTS -> Forced Alignment -> Timing Report
onset align text --script production/script-final.md --out production/audio/tts-text.txt --json
onset voice synthesize --text-file production/audio/tts-text.txt --voice "<voice>" --output production/audio/voice.wav --json
onset align run --publish --json
# Build & check root transcription-production.srt from production/audio/voice.srt, then generate timing-report.json:
onset audio timing-report --closing-hold-frames 15 --max-closing-hold-frames 30 --json

# Stage craft rules, scene setup, cues & batch render
onset prompt guide render --json
onset scene prepare --json
onset scene cues scenes/ --plan production/scene-plan.json --srt transcription-production.srt --total-frames <total-frames> --json
onset scene run-all scenes --skip-pilot-gate --json

# Seam repair, QA, concat, audio mix, review & validate
onset scene seams scenes/ --json
onset concat scenes/ --out production/silent-master.mp4 --json
onset media frame-qc production/silent-master.mp4 --scenes scenes/ --out production/review/frame-qc.json --json
onset audio mix --json
onset review production/audio/candidate.mp4 --scenes scenes/ --out production/review --json
cp production/audio/candidate.mp4 .final.mp4.tmp && mv .final.mp4.tmp final.mp4
onset validate video final.mp4 --audio --check-frame-zero --json
```

This package bundles the full built-in `assets/` and the `onset-cli` Agent Skill runbook at `skills/onset-cli/SKILL.md` (for Claude Code, Codex, Antigravity, OpenCode, Grok, and other external AI agents).

## MCP Tool Server (`tools-mcp`)

Attach OnSet as a stdio MCP server in Claude Code, Codex, Antigravity, OpenCode, Grok, or other MCP-compatible agents:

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

## Links & License

- npm Package: [`@onset-vibemotion/cli`](https://www.npmjs.com/package/@onset-vibemotion/cli)
- Repository: [OnSet-VibeMotion/OnSet](https://github.com/OnSet-VibeMotion/OnSet)
- Releases & Desktop App: [GitHub Releases](https://github.com/OnSet-VibeMotion/OnSet/releases/latest)
- Agent Skill Runbook: [skills/onset-cli/SKILL.md](https://github.com/OnSet-VibeMotion/OnSet/blob/main/skills/onset-cli/SKILL.md)
- Issues: [GitHub Issues](https://github.com/OnSet-VibeMotion/OnSet/issues)
- License: Apache-2.0
