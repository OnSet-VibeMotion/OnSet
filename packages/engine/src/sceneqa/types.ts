// 游戏引擎级几何 / 视锥 / 黑帧 / 运行时异常 QA 探针的数据模型与常量。

import type { BlinkMapSummary } from '../mediaprobe';

/** 探针报告结构版本。 */
export const QAProbeSchemaVersion = 1;

/** 探针规则 ID，与 VerificationError.checks 与渲染记忆聚类对齐。 */
export type QAIssueCode =
  | 'qa.text_overlap'
  | 'qa.safe_area_overflow'
  | 'qa.frustum_out'
  | 'qa.frustum_clip'
  | 'qa.nan_transform'
  | 'qa.blank_frame'
  | 'qa.static_frame'
  | 'qa.flicker'
  | 'qa.runtime_error';

export type QASeverity = 'error' | 'warn';

/** 单条探针命中问题。 */
export interface QAProbeIssue {
  code: QAIssueCode;
  severity: QASeverity;
  frame: number;
  selector?: string;
  message: string;
  metric?: Record<string, number | string | boolean>;
}

/** 帧级灰度统计（口径与 mediaprobe/model.ts 一致）。 */
export interface QAFrameStats {
  frame: number;
  at_seconds: number;
  mean: number;
  stddev: number;
  blank: boolean;
  dark: boolean;
}

/** 探针顺带生成的带标签多帧联系表元数据（供 VLM 审片一次检查全部采样帧）。 */
export interface QAContactSheetSummary {
  path: string;
  width: number;
  height: number;
  columns: number;
  rows: number;
  tiles: Array<{
    index: number;
    frame?: number;
    at_seconds?: number;
    badge: string;
  }>;
}

/** 一次 QA 探针运行的完整机器可读报告。 */
export interface QAProbeReport {
  schema: number;
  schema_version: number;
  ok: boolean;
  passed: boolean;
  scene_dir: string;
  entry: string;
  frames_checked: number[];
  elapsed_ms: number;
  issues: QAProbeIssue[];
  errors: QAProbeIssue[];
  warnings: QAProbeIssue[];
  frame_stats: QAFrameStats[];
  /** 可选：单张带帧号与时间戳徽章的多帧联系表 PNG 信息。 */
  contact_sheet?: QAContactSheetSummary;
  /** 可选：启用 checkBlink 时的帧间亮度/色度频闪诊断摘要。 */
  blink_map?: BlinkMapSummary;
  /** 可选：3D 舞台运行时遥测（视线避障决策、场景资源配额与程序化贴图缓存）。 */
  stage_telemetry?: Record<string, unknown>;
}

/** 浏览器内采集的可见文本叶子元素边界框。 */
export interface RawTextBox {
  node_id: number;
  ancestor_ids: number[];
  selector: string;
  text: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  is_subtitle: boolean;
  subtitle_group?: string;
}

/** 画布坐标系下的安全区矩形（left/top/right/bottom 均为距左上角像素）。 */
export interface SafeAreaRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 浏览器内读取的 window.ONSET_SCENE.safe_area 归一化结构。 */
export interface RawSafeArea {
  width_px: number;
  height_px: number;
  critical_text?: SafeAreaRect;
  main_content?: SafeAreaRect;
  subtitles?: SafeAreaRect;
}

/** 浏览器内采集的单个 3D 主角包围盒与相机视图投影矩阵。 */
export interface RawHeroSample {
  id: string;
  nan_transform: boolean;
  hidden?: boolean;
  box_min?: [number, number, number];
  box_max?: [number, number, number];
  /** 4x4 列主序 projectionMatrix * matrixWorldInverse。 */
  view_projection?: number[];
}

/** 浏览器内记录的运行时异常或 WebGL 上下文丢失事件。 */
export interface RawRuntimeError {
  kind: 'exception' | 'unhandledrejection' | 'webglcontextlost';
  message: string;
  source?: string;
}

/** 单帧由浏览器探针脚本采集的原始快照。 */
export interface RawFrameSample {
  frame: number;
  at_seconds: number;
  texts: RawTextBox[];
  safe_area: RawSafeArea | null;
  heroes: RawHeroSample[];
  runtime_errors: RawRuntimeError[];
  /** 镜头显式声明为静态画面（排除时序静止帧判定）。 */
  is_static?: boolean;
  /** 可选：单帧采集的 3D 舞台运行时遥测快照。 */
  stage_telemetry?: Record<string, unknown>;
}

/** 规则判定阈值常量。 */
export const QAThresholds = {
  /** 正文之间 AABB 重叠面积占较小元素比例阈值（>12% 报 error）。 */
  bodyOverlapRatio: 0.12,
  /** 正文压住字幕框重叠比例阈值（>2% 直接报 error）。 */
  subtitleOverlapRatio: 0.02,
  /** 安全区像素溢出容差（防字体渲染 subpixel 误报）。 */
  safeAreaTolerancePx: 4,
  /** 3D 主体投影占屏幕面积下限（<0.5% 报 frustum_out error）。 */
  minHeroScreenRatio: 0.005,
  /** 3D 主体轻微边缘擦碰比例下限（5%–35% 报 frustum_clip warn）。 */
  minorHeroClipRatio: 0.05,
  /** 3D 主体严重边缘裁切比例上限（>35% 或穿近裁剪面报 frustum_clip error）。 */
  maxHeroClipRatio: 0.35,
  /** 多帧动态镜头相邻采样帧最小平均像素差（0–255 刻度，<0.25 报 static_frame error）。 */
  minMotionFrameDiff: 0.25,
} as const;

/** CDP 连接抽象（便于真实浏览器管道与单测假管道共用主流程）。 */
export interface CDPTransport {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>>;
  onEvent(listener: (method: string, params: Record<string, unknown>, sessionId?: string) => void): () => void;
  close(): Promise<void>;
}

/** 执行一次场景 QA 探针的选项。 */
export interface QAProbeOptions {
  sceneDir: string;
  /** 相对 sceneDir 的入口 HTML；缺省自动按 determinism.findEntries 发现。 */
  entry?: string;
  /** 要采样的镜头本地帧号；缺省取 0、25%、50%、75%、末帧。 */
  frames?: number[];
  fps?: number;
  widthPx?: number;
  heightPx?: number;
  durationSeconds?: number;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** 显式跳过截屏黑帧与静止帧检测（默认开启）。 */
  skipBlankCheck?: boolean;
  /** 显式声明本镜头为静态/单帧画面，跳过 qa.static_frame 检测。 */
  allowStatic?: boolean;
  /** 显式开启严格广电安全区模式（顶部页眉越过安全边距亦按 error 阻断）。 */
  strictBroadcast?: boolean;
  /** 可选：在采样帧序列上附加 blink_map 频闪诊断（仅作 warn，不破坏默认阈值）。 */
  checkBlink?: boolean;
  /** 可选：将探针截取的多帧 PNG 拼为单张带徽章联系表并写到此路径。 */
  contactSheetPath?: string;
  /** 可选：联系表每格缩略图宽度（默认 480）。 */
  contactSheetThumbWidth?: number;
  /** 可选：联系表网格列数（省略时 1–4 帧用 2 列、5+ 帧用 3 列）。 */
  contactSheetColumns?: number;
  /** 覆盖自动解析的浏览器可执行路径（测试用）。 */
  browserPath?: string;
  /** 注入自定义 CDP 通道（测试假 CDP 管道用）。 */
  connect?: (url: string, widthPx: number, heightPx: number, signal?: AbortSignal) => Promise<CDPTransport>;
}

/**
 * 浏览器环境不可用或不支持 CDP 管道（如测试桩 fakeBrowser 或缺少浏览器）。
 * scene_qa_probe 直接向外抛出；scene_preview_check 可据此在测试桩环境中安全降级。
 */
export class QAProbeUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'QAProbeUnavailableError';
  }
}
