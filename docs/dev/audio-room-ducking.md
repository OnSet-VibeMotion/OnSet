# 共享空间混响总线与事件驱动精准侧链 BGM 闪避

> 从仓库根 `AGENTS.md` 拆出的开发约定。总则、命令与各份文件的索引见根 `AGENTS.md`。

## 设计目标与洁净室边界

本模块为 100% 原创 Apache-2.0 纯 Node 48kHz 立体声离线音频 DSP，零外部依赖，包含两项彼此正交的混音增强能力：

1. **共享空间算法混响总线（`packages/engine/src/foley/room_reverb.ts`）**：把全部程序化拟音（`foley-bed.wav`）与 CC0 实录音效（`sfx.wav`）汇入同一条立体声物理空间总线，消除「拼贴感」，同时保持配音人声（`voice.wav`）100% 干爽。
2. **事件驱动精准侧链 BGM 闪避（`packages/engine/src/foley/ducking.ts`）**：按结构化时间轴事件生成逐采样无拉链噪声增益包络，对 BGM（`music.wav`）在冲击、旁白、转场扫风与情绪推升窗口做精准压低与顺滑回弹，并与既有 `-14 LUFS` / `-1.0 dBTP` 砖墙限幅管线衔接。

默认全部关闭（`room: "dry"`、无 `duck_events`），未传参数时与旧版逐比特兼容。

## 共享空间混响总线（Schroeder-Moorer）

- **拓扑**：声道预延迟（Pre-Delay）→ 6 抽头立体声去相关早期反射网络（含墙面高频吸收低通）→ 4 路并联低通阻尼梳状滤波器（互质延迟，按目标 RT60 精确算反馈系数 `10^(-3M / (RT60·fs))`）→ 2 级串联 Schroeder 全通扩散器（全频段幅频恒为 1）→ 湿声单极去直流（DC Blocker）。
- **确定性**：固定种子 Mulberry32 PRNG，同种子同输入逐采样一致。
- **预设表**：

| 预设 | RT60 | 湿声比例 | 预延迟 | 适用场景 |
|---|---|---|---|---|
| `dry` | — | 0%（严格旁通） | 0 ms | 默认关闭，保持 100% 向后兼容 |
| `intimate` | ~0.35 s | 12% | 4 ms | 紧凑桌面/录音棚近场（UI 点击、纸艺近距拟音） |
| `studio` | ~0.65 s | 18% | 10 ms | 现代干净室内空间（启用 `--room` 时的推荐默认） |
| `hall` | ~1.35 s | 26% | 18 ms | 电影预告片大厅（发布重击、低频冲击与长尾推升） |

## 事件驱动侧链 BGM 闪避

- **事件结构**：`{ tSec, durationSec, kind: "hit" | "vo" | "whoosh" | "riser", duckDb?, attackMs?, holdMs?, releaseMs? }`（JSON 文件同时兼容数组或 `{ schema: 1, defaults?, events: [...] }` 以及 snake_case 字段别名）。
- **分类型默认包络**：
  - `hit`：`-9 dB`，`attackMs: 20`，`holdMs: 80`，`releaseMs: 240`
  - `vo`：`-12 dB`，`attackMs: 80`，`holdMs: 60`，`releaseMs: 400`
  - `whoosh`：`-6 dB`，`attackMs: 30`，`holdMs: 50`，`releaseMs: 260`
  - `riser`：`-4 dB`，`attackMs: 60`，`holdMs: 40`，`releaseMs: 320`
- **无咔哒声合并**：每条事件在 dB 域以升余弦（线性幅值呈指数平滑）绘制起音与释放，默认前瞻起音（`lookahead: true`）使重击落点瞬间抵达谷底；重叠窗口按 `min(gain)` 合并并经 1ms 零相位滑动平均圆滑交点拐角。

## CLI / MCP 与混音管线接线（+0 B 紧凑 MCP Schema）

- `sfx_render_events`（非 `CompactCoreOps`，经 `tool_search` / `tool_call` 路由）：支持 `--room <dry|intimate|studio|hall>`，对离散拟音施加共享空间混响后再叠氛围音床，并自动向后延伸活跃区间避免混响尾音被截断。
- `audio_mix`（属于 `CompactCoreOps`）：
  - CLI 专用参数 `--room <dry|intimate|studio|hall>`、`--duck-events <file.json|auto>`、`--duck-db <dB>` 均标为 `cliOnly: true`，保持紧凑 MCP 顶层 Schema 增长为 **+0 B**；
  - 同步支持在 `production/audio/cue-sheet.json` 顶层填写可选字段 `"room"`、`"duck_events"`（支持 `"auto"`、相对路径或内联事件数组）与 `"duck_db"`，供 MCP 会话零成本调用；
  - `duck_events: "auto"` 自动从 `production/audio/foley-report.json` 与 `cue-sheet.json` 中的非音床 SFX cue 提取闪避事件；
  - 底层 FFmpeg 48kHz 立体声 `f32le` 解码与 IEEE Float WAV 写回统一留在 `packages/engine/src/mediaprobe/mix_dsp.ts`，严守 `mediaprobe` 单一边界。
  - 若在 `audio_mix` 启用 `--room` 统一处理全部 SFX（拟音 + CC0 实录），建议 `sfx_render_events` 保持默认 `dry`，避免二次叠混响。
