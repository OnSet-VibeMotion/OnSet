# 离线多轨代码编曲引擎（`musicscore`）

> 从仓库根 `AGENTS.md` 拆出的开发约定。总则、命令与各份文件的索引见根 `AGENTS.md`。

## 设计目标与洁净室边界

`packages/engine/src/musicscore/` 为 100% 洁净室自研纯 TypeScript 离线多轨配乐引擎，零外部网络请求、零大体积音频采样包、零 `Math.random()`（确定性 Mulberry32 PRNG + FNV-1a 种子派生），同乐谱 + 同 `seed` 产出逐比特一致的 48kHz 16-bit 立体声 WAV。

## 声明式多轨乐谱 DSL 与编译器

- **顶层字段**：`schema`（1）、`name`、`bpm`（30–300）、`bars`（1–256）、`time_signature`（默认 `"4/4"`）、`seed`（默认 `1337`）、`key`、`scale`、`room`（`dry|intimate|studio|hall`）、`intensity_curve[]`（支持 `bar` 或 `time_sec` + `value` `0..1`）、`tracks[]`。
- **小节区间门控（`during`）**：0-indexed 左闭右开字符串（如 `"0-4 6-8"`、`"2"`）；区间边界在活跃段内施加 15ms/22ms 升余弦淡入淡出防爆音，区间外采样严格归零。
- **动态情绪分层（`min_intensity` + `intensity_curve`）**：轨道低于 `min_intensity` 时严格静音，超过阈值后按 0.15 宽度升余弦平滑淡入至 1.0，便于按分镜情绪曲线自然引入鼓组（0.0）、贝斯（0.25）、和弦铺底（0.5）与高潮琶音（0.75）。
- **迷你记法与欧几里得节奏**：
  - 空格均分槽位、休止 `~`/`.`/`-`、延音 `_`、方括号细分 `[~ sd]`、逗号和弦叠音 `[C4,E4,G4]`、尖括号逐周期轮换 `<Cm7 Abmaj7 Fm7 G7>`、倍速 `*N`、降速 `/N`、力度 `@0.6`；
  - Bjorklund 欧几里得节奏 `atom(pulses,steps[,rotation])`（如 `x(3,8)`、`hh(11,16)`）；
  - 单音（`C4`/`F#3`/`Bb2`）、和弦（`Cm7`/`Abmaj7`/`G7`/`Dmaj9`/`A/C#`）、音阶度数（`d0`..`d7`）与打击乐别名（`bd`/`sd`/`hh`/`oh`/`cp`/`x`）。
- **Fail-fast 校验**：`MusicScoreError` 携带精确轨道名、字段路径与行列号，编译期遍历全部 AST 原子记号，拒绝未知字段、未知乐器、非法和弦与越界小节。

## 合成音色、混音与 PR #63 复用

- **12 种内置离线合成音色**：`kick`、`snare`、`hihat`（闭/开镲）、`clap`、`bass`（PolyBLEP 减法）、`sub`、`keys`/`epiano`（FM 电钢）、`pad`（4 声部失谐立体声）、`pluck`（Karplus-Strong 物理拨弦）、`arp`（脉宽+锯齿琶音）、`bell`（非谐波 FM 钟琴）。
- **无缝复用 PR #63 DSP**：
  - 共享空间混响发送总线直连 `@onset/engine/foley` 的 Schroeder-Moorer `applyRoomReverbInPlace`；
  - 每轨底鼓自侧链（`duck`）与外部 `duck_events` 直连 `@onset/engine/foley` 的 `buildDuckEnvelope` / `applyDuckEnvelopeInPlace`；
  - `CompiledScore.duck_events` 自动提取底鼓落点，可直接经 `--export-duck-events` 喂入 `audio_mix --duck-events`。
- **纯 TS 响度与真峰值门禁**：内置 ITU-R BS.1770-4 48kHz K-加权积分响度测量器，默认归一化至 `-16 LUFS`（BGM 底轨，可选 `-14 LUFS` 独立成轨），配合软拐点峰值保护与 `baseassets/sfx` 4× Sinc 真峰值限幅（≤ -1.5 dBTP，严格零削波）。

## 4 套内置预设与 CLI / MCP（+0 B 紧凑核心预算）

- 预设：`tech-launch`（124 BPM Cm）、`doc-wonder`（96 BPM D Major）、`story-warm`（84 BPM F Major）、`kinetic-beat`（128 BPM Gm）。
- 操作 `beat_score`（`onset beat score`，实现于 `packages/engine/src/plugins/beat/ops_score.ts`）**不加入 `CompactCoreOps`**（顶层紧凑 MCP Schema 增量严格 **+0 B**），跨 `speech`/`story`/`launch`/`beat`/`song` 全流程均可通过 `tool_search` + `tool_call` 按需调用。
