/** 桌面端与纯 CLI 宿主为一次用户触发的插件操作签发的网页控制连接。任务结束即撤销，登录态持久化在磁盘。 */
export interface StationBrowserConnection {
  endpoint: string;
  token: string;
}

export interface StationBrowserLease {
  connection: StationBrowserConnection;
  dispose(): void;
}

export interface StationBrowserRequest {
  id: string;
  name: string;
  origins: string[];
  project_root: string;
  data_dir: string;
  /** 可选：无项目直传模式（如 `onset upload --video`）下显式放行的本地文件绝对路径白名单。 */
  allowed_files?: string[];
}

/** 宿主运行模式：桌面内嵌窗口、纯 CLI 无头浏览器、或纯 CLI 有界面浏览器。 */
export type StationHostMode = 'desktop' | 'cli-headless' | 'cli-headed';

export const StationBrowserEnv = 'ONSET_STATION_BROWSER';
export const StationHostModeEnv = 'ONSET_STATION_HOST_MODE';
export const StationBrowserSessionsDirEnv = 'ONSET_STATION_BROWSER_SESSIONS_DIR';
export const StationBrowserBinEnv = 'ONSET_STATION_BROWSER_BIN';

/** 插件或 CLI 宿主在等待用户扫码/验证/交互时发出的通用事件。 */
export const PromptEventPrefix = 'onset-prompt ';

export interface StationPromptEvent {
  kind: 'qr' | 'verify' | 'action';
  message: string;
  qr_text?: string;
  qr_ascii?: string;
  image_path?: string;
  url?: string;
}
