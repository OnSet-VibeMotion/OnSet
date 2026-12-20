# 自适应 180° 快门线性光运动模糊与方向拖影探针

> 从仓库根 `AGENTS.md` 拆出的开发约定。总则、命令与各份文件的索引见根 `AGENTS.md`；文中「见「某节」」指的节都能从那份索引找到。

## 概述

片场的物理运动模糊与方向拖影验证链路全部采用纯 TypeScript / Node.js + FFmpeg 的原创 Apache-2.0 实现（零 Python / OpenCV / 外部依赖）：

| 模块 | 职责 |
|---|---|
| `packages/engine/src/motionblur/srgb.ts` | IEC 61966-2-1 精确 sRGB ↔ 线性光双向查找表（256 项 `Float32Array` EOTF + 16384 项 `Uint8Array` OETF，256/256 逐值精确往返）与可复用 `LinearFrameAccumulator`（整镜头仅分配一份 `Float32Array`，零 GC 抖动） |
| `packages/engine/src/motionblur/shutter.ts` | 物理快门角度时间窗数学（缺省 `180°` → 曝光窗 `0.5 / fps`，支持 `centered` `[t - 0.25/fps, t + 0.25/fps]` 与 `trailing` `[t - 0.5/fps, t]`，分层中点采样并钳位在镜头有效帧范围内）与降采样亮度 MAD 自适应门控 |
| `packages/engine/src/motionblur/render.ts` | 复用 `sceneqa` 原生 CDP 通道的确定性快门渲染器，驱动 `window.__timelines` / `window.__hf.seek` / `hf-seek` / Lottie / WAAPI 逐子帧 seek，并通过 `mediaprobe.encodeRawRgbVideoFromPipe` 以原始 `rgb24` 管道直编 H.264 `yuv420p` CFR MP4 |
| `packages/engine/src/mediaprobe/raw_encode.ts` | 原始 `rgb24` 管道编码器（遵守 `docs/dev/media-checks.md`，所有 FFmpeg 调用收敛在 `mediaprobe` 包内），原子临时文件落盘并完整清理 |
| `packages/engine/src/mediaprobe/smear.ts`、`smear_core.ts`、`smear_types.ts` | 单遍 FFmpeg `rawvideo gray` 方向拖影探针：粗到细块匹配 + 双角方向张量估算主导光流轴，在变化像素的 1 像素膨胀掩码上量测 Sobel 方向梯度 RMS 比值 `smear_ratio = along_motion / cross_motion` |

## 运动模糊模式与自适应门控

- `off`（默认，含 `--preview` 快速预览）：零开销，走既有 HyperFrames CLI 默认渲染路径（1 采样/帧），与此前行为与渲染指纹完全一致。
- `auto`：维护 `[i-1, i, i+1]` 三帧滑动窗口，在宽 160 的降采样 Rec.709 亮度网格上计算 `max(MAD(i-1, i), MAD(i, i+1))`；仅当 `MAD >= 2.5`（默认阈值）时触发 4 子帧线性光快门超采样，静止/慢速帧直接输出原帧（保持 1 采样/帧、静止文字零发虚、恒定内存开销）。
- `4x` / `8x`：每帧无条件执行 4 或 8 次线性光快门子采样累加。
- `--shutter-angle <deg>`：可选快门角度 `(0, 360]`，默认 `180`（电影标准 180° 快门）。

## 方向拖影探针口径

- **高速帧判定**：相邻帧灰度 MAD `>= 1.5`、块匹配主导位移速度 `>= 3.0 px/帧`（扫描宽默认 480px）、双角方向一致性 `coherence >= 0.35`。
- **方向梯度比（`smear_ratio`）**：将 3×3 Sobel 梯度 `(Gx, Gy)` 投影到主导运动单位向量 `dir` 及其正交轴，分别对有效边缘像素（`|g| >= 6.0`）统计沿运动轴与垂直运动轴的均方梯度能量，取 `sqrt(along_energy / cross_energy)`，消除物体宽高比偏置。
- **判定阈值与顺序**：
  - **单帧 `verdict`**：`smear_ratio >= 0.85` 记为 `strobing`；`< 0.78` 记为 `blurred`；`[0.78, 0.85)` 记为 `borderline`（约 45° 退化的轴对齐边缘在方向扇区过滤后样本不足，不计入高速帧）。
  - **整体 `summary.verdict` 与 `passed`**（按优先级依次判定）：
    1. `high_motion_frames === 0` → `no_high_motion`（`passed = true`）；
    2. `median_smear_ratio >= 0.85` **或** 频闪样本占比 `strobing_ratio >= 0.5` → `strobing`（`passed = false`，即使中位数低于 `0.78` 也会被占比条件拦截）；
    3. `median_smear_ratio < 0.78` → `blurred`（`passed = true`）；
    4. 其余情况 → `borderline`（`passed = true`）。

## CLI 与 MCP 预算约束

- `onset scene encode <scene> --motion-blur off|auto|4x|8x [--shutter-angle 180]`：`scene_encode` 不在 `CompactCoreOps` 中，经 `tool_search` + `tool_call` 按需暴露。
- `onset scene run` / `onset scene run-all` 上的 `--motion-blur` 与 `--shutter-angle` 标记 `cliOnly: true`，保证编排档位顶层紧凑 MCP Schema 增量严格为 `+0 B`。
- `onset media smear-probe <video> [--out smear-probe.json] [--strict] --json`：对应 `media_smear_probe`（归入 `media` 类，不在 `CompactCoreOps`，`+0 B` 预算）。
- 运动模糊属于渲染期运行选项（`Scene.motionBlur`），不落盘进 `scene.json`；`off` 模式保持老指纹逐字节兼容，非 `off` 模式写入指纹的 `motion_blur` 项以确保复用与恢复路径不会静默复用旧的 `off` 产物。
- 运动模糊的 CDP 渲染链同样受 macOS `sandboxProfile` 与 `static_server` 隔离约束，静态服务明确拒绝 `.env` 与 `.env.*`。
