---
name: onset-cli
description: Use the OnSet (片场) CLI or MCP tool server to initialize, inspect, render, validate, and export motion-graphics videos from Claude Code, Codex, Antigravity, or other external AI Agents.
---

# OnSet (片场) Agent-First CLI & MCP Guide

OnSet exposes the same operation registry through two agent-friendly surfaces:

1. **Direct CLI (`onset`)** — best for shell-native agents, CI, and scripted pipelines.
2. **MCP Tool Server (`onset studio tools-mcp`)** — best for long-running interactive orchestration with `job_wait` / `job_cancel` and automatic output compaction.

---

## 1. Entry & Installation

```bash
# From the repository root (after npm ci && npm run build -w @onset/cli)
npm run onset -- --version

# Install a user-level shim into ~/.local/bin/onset (checks PATH & refuses to clobber non-onset files)
npm run onset -- install-cli
# Or build a standalone offline tarball (bundles assets/ and SKILL.md, runs without the repo or Desktop app):
npm pack -w @onset/cli && npm i -g ./onset-cli-*.tgz
# Or from a packaged macOS app without requiring system Node.js/npm (persists the app's bundled Resources/npm/bin/npm-cli.js into ONSET_NPM_CLI for subsequent `onset setup` calls):
ELECTRON_RUN_AS_NODE=1 "/Applications/片场.app/Contents/MacOS/片场" \
  "/Applications/片场.app/Contents/Resources/cli/onset.cjs" install-cli
```

Prepare prerequisites once before `onset init` (either via the Desktop app setup page or `onset setup`; `setup --check` only inspects and does not download):

```bash
onset setup --check --json
```

---

## 2. Mode A: Direct CLI (Machine-First I/O)

### Core Conventions

- **Global `--json`**: Available on executable commands and `--version` (`init`, `setup --check`, `status`, `gate`, `ops`, `config`, `series`, `split`, `jianying`, `scene`, `review-comments`, etc.; `--help` and non-runnable group help output human help text — use `onset ops list --json` and `onset ops schema <cmd> --json` for machine-readable discovery).
  - Redirects human progress/status text to `stderr` so `stdout` is always a single valid JSON object:
    - Success: `{"ok": true, "command": "...", "op": "...", "data": ...}`
    - Failure (non-zero exit): `{"ok": false, "error": "...", "code": 1}`
  - Commands with pre-existing native `--json` (`film-style list/show/refs`, `usage`, `series info`, `split analyze/suggest`, `motion-effect`, `memory`) retain their native JSON payload shape for backward compatibility.
- **Global `--input-json <path|->`**: Pass the full parameter object as JSON from a file or stdin (`-`); explicit CLI flags override JSON fields. String values inside `--input-json` are treated literally (no `@file` expansion).
- **`@file` / `@-` parameter loading**: Complex JSON or long-text CLI flags (`--segments-json`, `--cues-json`, `--annotation-json`, `--element-json`, `--content`, `--params`, `--brief`, etc.) read file content when prefixed with `@<path>` (or `@-` for stdin; prefix with `@@` to pass a literal leading `@`). Only one stdin consumer (`-` or `@-`) may be active per invocation.
- **Exit codes**: `0` success · `1` general/param/validation error · `127` missing external tool · `130` interrupted · other codes propagate child exit codes.

### Discover Commands in 1 Call (Never Guess Flags)

```bash
# List all operations (optionally filter by --domain or --query)
onset ops list --json
onset ops list --domain scene --json
onset ops list --query 字幕 --json

# Inspect full JSON Schema, required flags, enums, @file support, and real CLI examples
onset ops schema scene run-all --json
onset ops schema review_comments_add --json
```

### Project Lifecycle, Status & Gates

```bash
# 1. Initialize a project (non-interactive requires --canvas, or inherit from --series)
onset init my-video --canvas vertical-3x4 --json

# 2. Inspect project canvas, flow progress, gates, and artifact readiness
onset status --project-root my-video --json

# 3. Read stage-specific production rules on demand (avoids loading 57 KB full prompt)
onset prompt guide --help
onset prompt guide render --project-root my-video --json

# 4. Manage review gates in pure CLI mode (e.g. unlocking gate-pilot)
onset gate list --project-root my-video --json
onset gate confirm gate-pilot --said "代表镜确认通过" --project-root my-video --json
onset gate reset gate-pilot --project-root my-video --json
```

> **Desktop Studio boundary**: Inside a Desktop-managed session (`ONSET_STUDIO_INBOX` set), `onset gate confirm/reset` is intentionally blocked so agents cannot bypass user-quote verification (`studio_confirm` / UI button).

### Series & High-Volume Query Guardrails

```bash
# Series lifecycle
onset series list --json
onset series create "硬核科普周刊" --id tech-weekly --canvas vertical-3x4 --json
onset init ep01 --series tech-weekly --skip-hyperframes --json
onset series bind tech-weekly --project-root ./existing-proj --episode 2 --json
onset series unbind --project-root ./existing-proj --json

# Keep large catalog outputs compact
onset film-style list --compact --limit 20 --json
```

### Passing Complex Payloads Without Shell Escaping

```bash
# Via --input-json from stdin
cat <<'EOF' | onset review-comments add --input-json - --json
{
  "project_root": ".",
  "scope": "frame",
  "target": "scenes/scene-001/scene.mp4",
  "scene_id": "scene-001",
  "time_seconds": 2.4,
  "text": "标题偏右"
}
EOF

# Via @file on complex parameters
onset presenter remap --segments-json @segments.json --cues-json @cues.json --json
onset series brief --content @brief.md --json
```

### HyperFrames Wrapper Boundary

`onset hyperframes <subcommand> ...` passes flags directly to the pinned HyperFrames CLI (`onset hyperframes --help` shows upstream help). To inspect OnSet's wrapper help and version info, run `onset help hyperframes`.

---

## 3. Mode B: MCP Tool Server (`tools-mcp`)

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

Or without installing the shim on macOS (without requiring system Node.js), set `command` to `"/Applications/片场.app/Contents/MacOS/片场"`, `env: {"ELECTRON_RUN_AS_NODE": "1"}`, and `args: ["/Applications/片场.app/Contents/Resources/cli/onset.cjs", "studio", "tools-mcp", "--profile", "orchestrator", "--workdir", "/path/to/project"]`.

- Default `--profile orchestrator` runs in **static compact mode**: core workflow tools are exposed directly, and extended/plugin tools are discovered via `tool_search` and executed via `tool_call`.
- Long tasks (`scene_run_all`, `align_run`, `concat`) return a job handle after `wait_seconds`; resume with `job_wait` or cancel with `job_cancel`.
- Add `--full` only if you need every tool schema expanded eagerly.
