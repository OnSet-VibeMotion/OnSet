### 真实产品 UI 与交互演示构图规范

产品发布片的说服力来自「看得见的真实产品体验」，而非空洞的抽象几何装饰。凡属 `reveal` 与 `proof` 幕的产品演示镜头，在各镜 `prompt.md` 中明确落实以下构图与交互准则：

1. **真实界面与设备画框（Glass / Bezel Device Frames）**：
   - 将核实过的真实产品截图（`assets` 中的 `screenshot` / `ui_capture` / `product_photo`）嵌入利落的窗口边框、玻璃质感浮层或贴合 16:9 / 9:16 安全区的设备画框中，配合微仰视角、景深聚焦放大（Zoom-to-Feature）与局部高光扫掠，突出关键控件而非整屏缩小成看不清的缩略图。
2. **真实交互编舞（Live Interaction Choreography）**：
   - **光标驱动（Cursor Choreography）**：用确定性贝塞尔曲线路径驱动高清晰度矢量光标移动、悬停高亮、点击波纹（Click Ripple）与微弹回，点击瞬时精准对应 `sfx_cues` 的 `click` 锚点。
   - **命令面板与即时输入（Command Palette & Typing）**：通过逐帧确定性字符推进模拟命令搜索、快捷指令触发与结果下拉列表弹入，避免使用 `setInterval` 或随机延迟。
   - **实时状态迁移（Live State Transitions）**：在单镜 2–3 秒内清楚呈现「触发 → 处理 → 完成」的因果变化（例如开关切换、卡片展开、代码/报表实时流出、数据流脉冲节点点亮、前后态分屏擦除对比）。
   - **数据与工作流可视化（Data Flow）**：用简洁的 SVG / Canvas2D / Three.js 管线、发光脉冲节点与微粒子束表达系统联动，服务于核实过的产品能力，不堆砌无意义的赛博 HUD 杂讯。
3. **离线确定性原语栈与高清 HTML UI 复刻套件**：
   - 优先使用片场按需挂载的高清 HTML/CSS/SVG UI 复刻套件（`./vendor/onset-fx/onetake-camera.js`、`./vendor/onset-fx/ui-kit.js`、`./vendor/onset-fx/ui-kit.css`，详细用法见 `assets/plugins/launch/SKILL.md`）照着核实过的真实产品截图重建高 DPI 界面（`createAppWindow`、`createCommandBar`、`createCardMorph`、`createCodePane`、`createCarryCursor`），配合 `createOneTakeCamera` 的 `focusRect`、`impulse` 与 `morphAnchor` 实现 10x+ 清晰特写推拉而不糊屏；并可配合 `motion-kit` 与 `scene-kit`（`SceneKit.safeRect`、确定性弹簧与黄金缓动）。
   - 所有字体与图片必须位于镜头目录或项目共享资产池内，以相对路径引用；绝对禁止加载远程字体、外部 CDN 脚本、`Math.random()` 或任何非确定性 API。
4. **镜头交接一致性**：
   - 在每个镜头的 `prompt.md` 中写明入场状态（承接上一镜末帧的物件、位置、缩放与背景色）与出场状态（留给下一镜首帧的动势与构图锚点），确保 1.5–3.5 秒快切流畅连贯不跳帧。
