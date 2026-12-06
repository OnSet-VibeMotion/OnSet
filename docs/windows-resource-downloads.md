# 前置资源下载与恢复

用户在工具准备页明确点安装后，客户端才联网。普通项目新建、打开、预览和镜头渲染沿用本地检查。表里的「续传」仅指经过 `toolinstall/download.ts` 的固定文件。

| 资源 | 首选渠道 | 备用渠道或用户配置 | 完成条件与恢复粒度 |
| --- | --- | --- | --- |
| FFmpeg、FFprobe | eugeneware/ffmpeg-static 的固定 GitHub Release | Windows x64 可用同一个 Release 的 GitHub Assets API、显式配置的 HTTPS `ONSET_GITHUB_MIRROR`。主渠道因网络不可用时自动切换到 FFmpeg.org 下载页所列的 Gyan 固定 Windows Essentials 构建 | 核对大小与 SHA-256，解压后才发布。Gyan 构建额外运行版本检查；已就位的工具照常复用 |
| uv | Windows x64 用 Astral 官方发布 CDN，其余用固定 GitHub Release | GitHub Release、Windows x64 的 GitHub Assets API 和显式配置的 HTTPS 镜像 | 固定压缩包大小与 SHA-256，解包后逐个移动可执行文件 |
| ripgrep | Windows x64 用 BurntSushi 的固定 GitHub Release | 显式配置的 HTTPS GitHub 镜像 | 核对压缩包大小与 SHA-256，解包并运行版本自检，已有工具直接复用 |
| HyperFrames 技能 | 固定 tag 的 GitHub 浅克隆和稀疏检出 | 没有可用 git 时走 GitHub Trees API 与 raw.githubusercontent.com；可配置 Git 代理 | 检查固定 commit、技能数和文件摘要；逐文件路径校验 Git blob 摘要；Git 路径的网络恢复由 Git 决定 |
| HyperFrames CLI 与 npm 配音工具 | npm，按声明版本安装 | 用户 npm 配置里的 registry、代理与认证，沿用 npm 配置 | npm 包版本与自检，临时安装目录校验后进位；npm 缓存可以复用 |
| Python、PyPI 配音/对齐和辅助库 | uv 从 python-build-standalone 下载固定 Python，uv/pip 安装 Python 包 | Python 下载可用已配置的 GitHub 镜像；PyPI 源用用户的 pip / uv 配置 | 固定或指定 Python 与包版本，工具/环境就绪检查；包级恢复和缓存由 uv/pip 管理 |
| 配音和对齐模型 | 模型声明的 Hugging Face 或 ModelScope 渠道 | 支持两个站点的模型才可切换；用户可设置 `ONSET_HF_ENDPOINT` 或选择 `ONSET_MODEL_SOURCE` | 每个文件独立核对固定大小与 SHA-256。切换渠道使用独立分片，两个渠道可以各自继续 |
| 节拍 | PyPI 的 beat-this、torch/torchaudio；beat-this 上游负责默认 checkpoint | Windows 尊重用户的 `ONSET_BEAT_TORCH_INDEX`；权重网络设置按安装入口传入 | 安装环境与加载权重成功后才写就绪标记；已装缓存由 pip 和 Torch 管理 |
| 整片风格库 | lemo-opuscar、anidoodle、huashu-art-motion 的上游 GitHub 仓库；随应用分发的风格从本地加载 | git 代理与用户 npm 源；暂无自动仓库镜像 | 复用来源各自的检查与缓存。第三方站自带的风格随插件安装 |
| 渲染浏览器 | 桌面客户端借用自带的 Chromium | Windows 可用 `ONSET_RENDER_BROWSER=system` 选择已安装的 Chrome headless。显式指定 HyperFrames 浏览器路径具有优先级 | 客户端正常做片只使用已就绪的浏览器 |

固定下载保存来源与固定 SHA-256 对应的分片。只有强 ETag 和 Content-Range 都匹配时才合并响应。服务器忽略 Range 或返回 416 时，验证现有完整文件，必要时重新下载该文件。HTTP 限流、服务器临时故障、断网和超时采用有限退避。源地址、已下载量、总字节、速度、错误和重试状态显示在工具准备页。

用户暂停或者重开客户端后，在工具准备页点「继续」。客户端优先重新检查上一次没完成的资源，校验通过的文件照常复用。修正代理、证书或磁盘问题后可以重新尝试同一项。各渠道仍用 HTTPS 与正常证书校验。

桌面端下载剪辑工具时，安装页显式代理与已有代理环境变量优先。未指定时，沿用客户端的网络设置和系统代理，按每个固定源地址解析一次。Windows 有系统自带的 curl 时优先使用它。这些设置作用于剪辑工具的下载，不修改代理配置。
