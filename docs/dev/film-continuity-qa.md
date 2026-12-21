# 全片连贯度、节奏呼吸与 3D 文字可读性质检

> 从仓库根 `AGENTS.md` 拆出的开发约定。总则、命令与各份文件的索引见根 `AGENTS.md`。

在既有单镜几何探针（`scene_qa_probe`）和单遍像素视觉指标（`media_film_metrics`）之上，`packages/engine/src/sceneqa/` 提供三组全片级量化质量门禁，统一经 `review_film`（CLI：`onset review film`）调用。`review_film` 归入 `validate` 分类、**不加入 `CompactCoreOps`**（顶层紧凑 MCP Schema 增长严格 `+0 B`，编排工具按需经 `tool_search` + `tool_call` 发现并调用）。

## 1. 跨节拍视觉连贯度探针（`sceneqa/continuity.ts`）

通过共享无头 Chromium CDP 会话（`sceneqa/cdp_session.ts`）按采样率（默认 5–6 Hz）沿时间轴采集可见 DOM 元素（`img`、`svg`、`canvas`、文本节点、带背景/边框/阴影或 `data-onset-id` 的视觉容器，含累积不透明度、视口裁剪包围盒与形变指纹），同时兼容可选白盒钩子：

```ts
window.__onsetTrack = (tSeconds: number, frame: number) => Array<{
  id: string;
  kind?: 'img' | 'svg' | 'canvas' | 'text' | 'box' | 'custom';
  rect: { left: number; top: number; width: number; height: number };
  opacity?: number;
  is_background?: boolean;
  morph_signature?: string;
  role?: string;
}>;
```

- **背景过滤**：自动排除显式标记 `data-qa-role="background"` / `is_background: true`，或覆盖视口 ≥85% 且全周期几乎静止（位移 <8px 且缩放 <3%）的背景层，避免静默底图伪造连贯分。
- **视觉节拍边界检测**：在短时间窗内计算前景可见面积的身份替换率 `turnover = (exitArea + enterArea) / (areaA + areaB)`，跨阈值（默认 `0.40`）后将窗口收紧到紧贴变化发生的最小区间，避免相邻快切粘连。
- **边界分类**：
  - `carried`：至少一个非背景元素跨越边界并在前后半窗内产生明显位移（1080p 归一化 ≥18px）、缩放（≥8%）或 `morph_signature` 形变；
  - `anchored`：静态框体元素跨边界保持不动而内部内容替换（计 0.5 分）；
  - `bare`：零承接整屏硬切（幻灯片感，计 0 分）。
- **豁免与得分**：连续 ≥3 处间隔 ≤0.65s 的快切脉冲记为 `staccato_burst` 豁免；显式 `end-card`/`outro`/`logo-card` 标签，或同时满足「最后一个边界、总时长 ≥4s、位于最后 15% 且距结尾 ≤ min(1.5s, 20% × duration)」的落版卡记为 `end_card` 豁免。得分 `carry_score = (carried + 0.5 * anchored) / considered_boundaries`（默认通过阈值 `>= 0.50`）。

## 2. 节奏变异、呼吸停顿与动效曲线爆发度（`sceneqa/rhythm.ts`）

纯 Node + `mediaprobe` 单遍灰度流与元素轨迹分析器（所有 FFmpeg 调用仍经 `mediaprobe.runFilmMetrics` 唯一入口发出）：

- **镜头/节拍时长变异系数（`cadence`）**：`CV = std / mean`；多镜头（≥3 镜）影片若 `CV < 0.25`，标为 `uniform_slideshow`（均匀幻灯片节奏）。时长可来自 `scenes/`、显式 `--shot-durations` 或 `continuity` 推导的 `beat_durations_seconds`。
- **呼吸停顿（`rest`）**：基于降采样灰度帧差 `meanAbsDiff < 0.5` 统计静止帧占比（`dead_still_ratio`）与最长连续安静段落（`longest_quiet_stretch_seconds`）。`duration >= 1.5s` 时，静止 <5% 或最长安静 <0.2s 判 `breathless`（缺乏落点呼吸）；静止 >85% 判 `frozen`。
- **动效曲线爆发度（`motion_snap` / `t80`）**：对 `extractMotionTracks` 或外部轨迹切分单次有效位移（保留弹簧微过冲回弹为同一动作），计算完成 80% 净位移所占时长比例 `t80`：`<= 0.52` 为 `snappy`（expo/spring）、`0.52–0.68` 为 `moderate`、`> 0.68` 为 `mushy`（linear / 对称 ease-in-out），中位 `t80 <= 0.65` 通过。

## 3. 3D / 透视文字可读性与安全区契约（`sceneqa/legibility.ts`）

无头 Chromium 按配置频率（默认 6 Hz）采样：

- **CSS-3D DOM 文字**：沿祖先链组合 `DOMMatrix(transform)`、`transformOrigin` 与父级 `perspective` / `perspectiveOrigin`，对局部正交基向量做 4×4 齐次投影，精确求得 `scaleX`、`scaleY`、`sinTheta` 与透视压扁比 `aspect_squash = min(scaleX/scaleY, scaleY/scaleX) * sinTheta`，既能准确捕获 `rotateY`/`rotateX`/`skew` 透视压扁，又不会误杀纯 2D `rotateZ` 旋转文字。
- **WebGL / Three.js 世界空间文字契约**：支持可选 `window.__onsetLegible = (t, frame) => [...]` 返回屏幕投影 `rect`、`em_height_px`（或 `font_size_px` + `scale_y`）、`scale_x` / `scale_y` / `aspect_squash`、`role` 与可选 `read_window`。
- **阅读窗与四项门禁**：对持续 ≥0.4s 的文字自动裁去首尾入退场边沿（各 15%，上限 0.25s），在稳定阅读窗内校验：
  1. 1080p 归一化等效字高 `>= 24px`（`legibility.too_small`）；
  2. 透视压扁比 `>= 0.60`（`legibility.aspect_squash`）；
  3. 视口包容 `in_frame`（4px 容差，`legibility.out_of_frame`）；
  4. 可配置叠加安全区碰撞（默认字幕带 `[0, 0.82, 1, 1]` 且豁免 `subtitle` 角色；支持 `--safe-zones` 传自定义 JSON 如 PiP 主讲窗，重叠 >2% 报 `legibility.safe_zone_collision`）。

## 4. CLI 用法

```bash
# HTML 镜头/单舞台：连贯度 + 3D 文字可读性 + 轨迹 t80 节奏
onset review film scenes/scene-001 --continuity --legibility --rhythm --json

# 自定义字幕带与画中画安全区
onset review film --scene scenes/scene-001 --legibility \
  --safe-zones '[{"name":"subtitle","rect":[0,0.82,1,1],"exempt_roles":["subtitle"]},{"name":"pip","rect":[0.72,0.65,0.98,0.95]}]' --json

# 渲染成片 MP4：FFmpeg 呼吸停顿 + 多镜头节奏 CV（--strict 在门禁失败时返回退出码 1）
onset review film --video production/audio/candidate.mp4 --scenes scenes/ --rhythm --strict --json
```
