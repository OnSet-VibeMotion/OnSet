### 音乐与节拍网格

节拍分析支持两条路径，无需因缺少 Python 环境而卡住：
- **开箱即用的纯 Node 三频段瞬态分析（零 Python / 零 PyTorch）**：直接调用 `beat_audio_cues({"audio": "<音乐文件>", "out": "production/beat/cues.json"})`（自动读取项目 `frame.md` 的 `canvas.fps` 换算帧号）提取三频段瞬态与 0.5 秒 RMS 能量包络（`energyEnvelope`）：
  - `low`（< 180 Hz，底鼓/贝斯）：驱动镜头停顿、推拉冲击与画面重量感；
  - `mid`（180–2000 Hz，军鼓/合成器/主旋律）：驱动切镜、几何分裂与核心主动作；
  - `high`（> 2000 Hz，踩镲/金属瞬态）：驱动高光闪点、粒子与边缘点缀；
  - `energyEnvelope`（0.5 秒 RMS dBFS）：标明 Drop、Break 呼吸留白与段落密度变化。
- **可选 beat-this 模型增强**：若用户已在客户端工具准备页（「以后可能用到」→「音乐卡点」）安装了 `beat-this` 共享环境，`beat_analyze()` 优先使用 `beat-this` 并附带写出三频段 `cues.json`；未安装时 `beat_analyze()` 会自动回退到纯 Node 三频段分析生成草稿网格与试听轨。不要自己建 Python 环境、不要 pip install，也不要在 `beat.yaml` 里手写 `python` 路径。

1. 已有配乐时用 `beat_import({"music": "<音乐文件>"})` 导入音乐；若用户暂无配乐并希望直接试拍，可先调用 `beat_demo_bgm({"style": "funk", "bpm": 118, "duration": 12, "import_track": true})` 离线生成零版权示范曲并导入。用户还没提供配乐且未选择示范曲时，向用户要配乐文件（或确认是否启用离线示范曲）并结束本轮，不要利用等待空档推进后续阶段。
2. 运行 `beat_analyze()` 分析出草稿网格与试听轨 `grid-click.wav`（同步产出 `production/beat/cues.json` 供分镜按 `low`/`mid`/`high` 频段编舞），随后运行 `studio_show({"page": "beat", "note": "请试听节拍"})` 让用户在节拍页试听：每拍一声、重拍更高。重拍整体错位或拍号判错时用 `beat_regrid()` 重排，零星错误按用户指出的小节修正草稿后 `beat_click()` 重做试听轨。
3. 只有用户确认后才运行 `beat_confirm()`。不得替用户确认。

