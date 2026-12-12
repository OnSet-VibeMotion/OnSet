# Deterministic Shot Pattern Catalog Guide

Before building a new scene composition from scratch, search OnSet's built-in **67-pattern deterministic catalog** by narrative or visual intent. Every pattern provides bilingual metadata, quantitative `motionTokens`, mapped `disneyPrinciples`, safe-area `layoutSpec`, and a verified offline HTML/SVG/Canvas blueprint snippet using `window.ONSET_SCENE`, `SceneKit`, and `motion-kit`.

## Quick Discovery Commands

### Direct CLI (`onset`)
```bash
# List all 7 categories and pattern counts
onset patterns list --categories --json

# Search by Chinese or English intent (optional --category, --ratio, --limit)
onset patterns search "tool call" --ratio 16:9 --limit 6
onset patterns search "前后对比" --ratio 9:16 --json
onset patterns search "柱状图 排名" --category data-finance --json

# Inspect full motion tokens, Disney principles & offline scaffold snippet
onset patterns show ai-tool-call-loop
onset patterns show data-kpi-counter-hero --json
```

### Desktop Studio / MCP (`tool_search` + `tool_call`)
Inside a Desktop-managed session where the CLI binary is sandboxed, discover and invoke the exact same catalog on demand without expanding eager MCP schema:
1. `tool_search({"query": "patterns"})`
2. `tool_call({"tool": "patterns_search", "arguments": {"query": "状态机", "ratio": "16:9"}})`
3. `tool_call({"tool": "patterns_show", "arguments": {"id": "sys-state-machine"}})`

## The 7 Categories (67 Patterns)

| Category ID | Chinese / English | Typical Intents |
|---|---|---|
| `ai-agents` | AI 与智能体工作流 / AI & Agent Workflows (9) | Tool-call loops, multi-agent routing, token streaming, RAG, context gauges, prompt→diff, reasoning trees, guardrails, memory consolidation |
| `ui-product` | UI 与产品交互 / UI & Product Interaction (9) | Cursor clicks, Cmd+K palette, before/after slider, responsive morph, drawers, notification stacks, code diff, browser walkthrough, toggle micro-interactions |
| `data-finance` | 数据、指标与金融 / Data, Metrics & Finance (9) | KPI hero counters, bar races, multi-line trends, funnels, radial donuts, scatter clusters, waterfalls, heatmaps, candlesticks |
| `algorithms-systems` | 算法、系统与架构 / Algorithms, Systems & Architecture (10) | Pipelines, queues/stacks, tree/DAG traversal, state machines, sequence diagrams, layered stacks, cache hit/miss, consensus rings, ring buffers, binary search |
| `science-math` | 科学、数学与物理图示 / Science, Math & Physics Diagrams (8) | Vector decomposition, wave interference, tangent/integral plots, optical rays, curl particle fields, orbits, cutaway callouts, formula derivations |
| `narrative-editorial` | 叙事、编辑与排版 / Narrative, Editorial & Typography (10) | Kinetic thesis cards, 3-point chapter dividers, timelines, pull-quotes, pro/con scales, myth-vs-fact flips, persona cards, checklists, spotlights, stat-to-story bridges |
| `storytelling-transitions` | 故事结构、对比与转场 / Storytelling, Comparison & Transitions (12) | A/B verdicts, 2x2 quadrants, concentric zoom, map routes, step recipe cards, recap bumpers, match-cut anchors, whip-pan wipes, iris reveals, split timelines, pause holds, summary grids |

## Adapting a Pattern into a Production Scene

1. **Check ratio fit**: Filter with `--ratio 16:9`, `9:16`, `3:4`, or `1:1` (canvas presets like `vertical-3x4` and `landscape-16x9` also work).
2. **Respect `safeRect('main_content')`**: Never copy raw pixel dimensions; adapt coordinates to `SceneKit.safeRect('main_content')` and leave `safe_area.subtitles` untouched.
3. **Adopt `ONSET_SCENE.look`**: Pull background, surface, ink, and accent colors from the project palette rather than hardcoding unrelated themes.
4. **Sync with speech phrases**: Anchor beat start frames to `SceneKit.phrase(id).start_frame` and enforce `>= 800 ms` readable holds (`disney-12-principles.md` #9).
5. **Preserve determinism**: Keep zero `Math.random()`, zero wall-clock calls, zero `requestAnimationFrame` / `setInterval`, and zero remote font imports.
