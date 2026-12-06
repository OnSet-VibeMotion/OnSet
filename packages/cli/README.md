# @onset-vibemotion/cli

OnSet (片场) Agent-First CLI and MCP tool server for autonomous motion-graphics video production.

> Requires **Node.js >= 22**.

## Install & Quick Start

```bash
# Install globally
npm i -g @onset-vibemotion/cli

# Or run directly without global install
npx @onset-vibemotion/cli --version
```

Prepare local prerequisites (HyperFrames CLI & skills, headless browser, ffmpeg, etc.) once before creating projects:

```bash
onset setup --check --json
onset setup --json
```

Discover every available command and its exact JSON Schema in one call:

```bash
onset ops list --json
onset ops schema scene run-all --json
```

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

# QA, concat, audio mix, review & validate
onset concat scenes/ --out production/silent-master.mp4 --json
onset media frame-qc production/silent-master.mp4 --scenes scenes/ --out production/review/frame-qc.json --json
onset audio mix --json
onset review production/audio/candidate.mp4 --scenes scenes/ --out production/review --json
cp production/audio/candidate.mp4 .final.mp4.tmp && mv .final.mp4.tmp final.mp4
onset validate video final.mp4 --audio --check-frame-zero --json
```

This package bundles the full built-in `assets/` and the agent skill runbook at `skills/onset-cli/SKILL.md`.

## MCP Tool Server (`tools-mcp`)

Attach OnSet as a stdio MCP server in Claude Code, Codex, Antigravity, OpenCode, or other MCP-compatible agents:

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

- Repository: [OnSet-VibeMotion/OnSet](https://github.com/OnSet-VibeMotion/OnSet)
- Issues: [GitHub Issues](https://github.com/OnSet-VibeMotion/OnSet/issues)
- License: Apache-2.0
