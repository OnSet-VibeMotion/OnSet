## 共享舞台与多机位分镜（按需生效）

本项目启用了 `production/stage-plan.json` 持久化共享舞台与多机位分镜编排：

1. **主舞台先行（`role: "master"`）**：先由 `scene_run_all()` 渲染主舞台镜头（此时消费机位自动进入 `stage_waiting`，其余无关镜头照常并发）。主舞台渲染器将可复用舞台源码、契约 `stage.json`（`schema: 1`）与 `README.md` 写入 `export/stage-<id>/`，并注册 `window.__onsetStage.exportState(frame)` 与 `window.__onsetQA`。
2. **校验与登记舞台**：主镜头验收通过后，调用 `stage_promote({"scene": "scenes/<主镜头>", "stage_id": "<舞台名>"})` 将舞台原子升级至 `production/stages/<舞台名>/`；必要时调用 `stage_validate()` 核对全片舞台契约与 DAG 依赖。
3. **末帧状态交接与多机位渲染（`role: "shot"`）**：每镜验收通过后引擎自动抽取确定性 `state-exit.json`（也可按需显式调用 `stage_state_extract({"scene": "scenes/<id>"})`）。下游机位自动挂载只读 `stage/`、`stage/enter-state.json` 及 `shared_runtimes`，配合 `motion-kit/camera-rig.js` 的 `VirtualCamera` / `blendCameras` 四元数 slerp 平滑切镜；3D 舞台同步自动挂载 `vendor/klipp/cutscene-director.js`（MIT `@pmndrs/klipp@0.20.1`），支持确定性固定步长多机位速度连续混合、`FollowBody`、`GroupFraming`、`Confiner`、原生 `Line of Sight` 网格视线避障（`Deoccluder`、`Decollider`、`ClearShot` + `ShotQualityEvaluator`）与结构化避障遥测；配合 `vendor/onset-fx/budget-guard.js` 与 `texture-cache.js` 提供 3D 资源配额守卫与程序化纹理 LRU 缓存。
4. **精准缓存失效**：仅修改某个分镜机位的运镜或任务书时，只重渲该镜头及其下游状态依赖镜头；上游与兄弟机位保持 0 变化。修改已登记舞台后使用 `stage_promote(..., "replace": true)` 替换，所有消费该舞台的机位自动标为 Stale。
