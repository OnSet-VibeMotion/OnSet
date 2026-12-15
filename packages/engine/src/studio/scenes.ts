/**
 * 项目里的镜头列表：studio.go 的 discoverScenes / SceneSummary / sceneRendering。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compareBytes } from '../gojson';
import * as scene from '../scene';
import { sceneDirs } from '../schedule';
import { shotDesignDigest } from '../shotdesign';
import { newUsage, type Usage, usageAdd, usageJSON } from '../tools';
import { walkDir } from './turns';

export interface SceneSummary {
  id: string;
  directory: string;
  duration_seconds?: number;
  output?: string;
  exists: boolean;
  /**
   * 产物文件的指纹（修改时间与大小）。界面拿它给镜头视频的地址做缓存参数：只有这个镜头的产物变了才重新加载，
   * 编排工具改别的镜头、别的文件时，正在看的镜头不会被打断、从头播放。
   */
  output_stamp?: string;
  stale: boolean;
  /** 这个镜头全部渲染尝试（含归档）的次数与用量合计。 */
  attempts: number;
  usage?: Usage;
  /** 这个镜头此刻正在渲染：进行中标记里的进程还在（没有标记时看渲染日志最近还在写，且比上一次尝试记录新）。 */
  rendering?: boolean;
  /** 正在渲染时，这次渲染从什么时候开始（进行中标记的 started_at）；桌宠的摄影面板显示已拍多久。 */
  rendering_since?: string;
}

export interface SceneTimelineSpan {
  id: string;
  start_seconds: number;
  end_seconds: number;
}

/**
 * 按实际拼接顺序（`schedule.sceneDirs`，即 `scenes/` 下子目录名字典序）返回每个镜头在成片中的时间段。
 * 注意：`discoverScenes` 按 `id` 排序，目录名与 `id` 顺序不一致时不能拿镜头列表顺序推成片时间轴。
 */
export function concatTimelineSpans(root: string): SceneTimelineSpan[] {
  const scenesRoot = path.join(root, 'scenes');
  let dirs: string[];
  try {
    dirs = sceneDirs(scenesRoot);
  } catch {
    return [];
  }
  const spans: SceneTimelineSpan[] = [];
  let cursor = 0;
  for (const dir of dirs) {
    let raw: { id?: unknown; duration_seconds?: unknown };
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, 'scene.json'), 'utf8')) as {
        id?: unknown;
        duration_seconds?: unknown;
      };
    } catch {
      continue;
    }
    const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : path.basename(dir);
    const dur =
      typeof raw.duration_seconds === 'number' && Number.isFinite(raw.duration_seconds) ? raw.duration_seconds : 0;
    if (dur <= 0) continue;
    const start = Math.round(cursor * 1000) / 1000;
    cursor += dur;
    const end = Math.round(cursor * 1000) / 1000;
    spans.push({ id, start_seconds: start, end_seconds: end });
  }
  return spans;
}

/** SceneSummary 的 JSON（Go struct 的字段顺序与 omitempty）。 */
export function sceneSummaryJSON(sc: SceneSummary): Record<string, unknown> {
  return {
    id: sc.id,
    directory: sc.directory,
    duration_seconds: sc.duration_seconds || undefined,
    output: sc.output || undefined,
    exists: sc.exists,
    output_stamp: sc.output_stamp || undefined,
    stale: sc.stale,
    attempts: sc.attempts,
    usage: sc.usage ? usageJSON(sc.usage) : undefined,
    rendering: sc.rendering || undefined,
    rendering_since: sc.rendering_since || undefined,
  };
}

/**
 * 镜头是否正在渲染：以 scene.run 写的进行中标记（render-<id>.live.json）为准，看标记里的进程还在不在。
 * 渲染器跑 hyperframes render 的几分钟里日志不动，所以不看日志静默。
 */
export function sceneRendering(dir: string, id: string): boolean {
  const live = scene.readLive(dir, id);
  return live ? scene.processAlive(live.pid) : false;
}

/**
 * 输入文件比产物新，但内容还是渲染时那一份：`scene_cues` 每次都把全部镜头的 scene.json 重写一遍，编排工具
 * 也常用自己的脚本整批重写 scene.json 与字幕（6.100000 写成 6.1），全片字幕里别的镜头的一条改了时间，每个
 * 镜头目录里那份字幕都跟着变。只看修改时间的话这些镜头全都显示「要重渲染」（2026-11 实测：先是 24 个全标，
 * 后来是 24 个里 3 个）。按渲染记录（.onset-render.json）逐个核对这几个文件，与 onset 判断复用用同一个比法
 * （scene.inputMatchesRecord：新记录按内容，旧记录按字节）；记录对不上当前产物（大小不同）时不算数。
 * 只核对这几个文件：完整的输入指纹要读技能、配置与记忆，镜头列表每几秒刷新一次，算不起。
 */
function renderedFrom(dir: string, output: string, outputSize: number, files: string[]): boolean {
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dir, scene.RecordFile), 'utf8')) as Record<string, unknown>;
    const parts = record.parts as Record<string, string> | undefined;
    if (record.output !== output || record.output_size !== outputSize || !parts || typeof record.schema !== 'number')
      return false;
    // 逐字节相同的（cues 原样重写了一遍）不用读镜头；剩下的才按渲染记录的比法核对内容。
    const differ = files.filter((rel) => parts['file:' + rel] !== digestFile(path.join(dir, rel)));
    if (differ.length === 0) return true;
    const sc = scene.load(dir);
    return differ.every((rel) => scene.inputMatchesRecord(sc, rel, { schema: record.schema as number, parts }));
  } catch {
    return false;
  }
}

function shotDesignChangedSinceRender(dir: string, id: string, output: string, outputSize: number): boolean {
  const currentDigest = shotDesignDigest(dir, id);
  try {
    const record = JSON.parse(fs.readFileSync(path.join(dir, scene.RecordFile), 'utf8')) as Record<string, unknown>;
    const parts = record.parts as Record<string, string> | undefined;
    if (record.output !== output || record.output_size !== outputSize || !parts) return currentDigest !== '';
    const recordedDigest = typeof parts.shot_design === 'string' ? parts.shot_design : '';
    return recordedDigest !== currentDigest;
  } catch {
    return currentDigest !== '';
  }
}

function digestFile(file: string): string {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/** 镜头声明过、会影响画面的输入文件（相对镜头目录）：scene.json、字幕与短语时间轴。 */
function inputFilesOf(v: Record<string, unknown>): string[] {
  const files = ['scene.json'];
  if (typeof v.transcript === 'string' && v.transcript !== '') files.push(v.transcript);
  const timing = v.timing as Record<string, unknown> | undefined;
  if (timing && typeof timing.phrases === 'string' && timing.phrases !== '') files.push(timing.phrases);
  return files;
}

export function fileExists(file: string): boolean {
  try {
    fs.statSync(file);
    return true;
  } catch {
    return false;
  }
}

export function discoverScenes(root: string, platform: NodeJS.Platform = process.platform): SceneSummary[] {
  const out: SceneSummary[] = [];
  // 渲染记忆的考场与试镜（在 Studio 的状态目录里）是镜头副本，不是项目的镜头。
  const exams = path.join(root, 'production', 'memory-exams');
  const studioState = path.join(root, 'production', 'studio');
  const qc = path.join(root, 'production', 'visual-qc');
  const qcKey = sceneDirectoryKey(qc, platform);
  const plannedQC = [...plannedDirs(root)].some((dir) => {
    const key = sceneDirectoryKey(dir, platform);
    return key === qcKey || key.startsWith(qcKey + path.sep);
  });
  walkDir(root, (file, entry) => {
    if (!entry) return;
    if (entry.isDirectory())
      return file === exams || file === studioState || (file === qc && !plannedQC) ? 'skip' : undefined;
    if (entry.name !== 'scene.json') return;
    let v: Record<string, unknown>;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      v = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    const id = v.id ?? '';
    const duration = v.duration_seconds ?? 0;
    const output = v.output ?? '';
    if (typeof id !== 'string' || typeof duration !== 'number' || typeof output !== 'string' || id === '') return;
    const dir = path.dirname(file);
    const target = path.join(dir, output);
    const rel = path.relative(dir, target);
    const contained = rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(output);
    const exists = contained && fileExists(target);
    let stale = false;
    let stamp = '';
    if (exists) {
      try {
        const out = fs.statSync(target);
        stamp = `${Math.floor(out.mtimeMs)}-${out.size}`;
        const newer = inputFilesOf(v).filter((rel) => {
          try {
            return fs.statSync(path.join(dir, rel)).mtimeMs > out.mtimeMs;
          } catch {
            return false;
          }
        });
        stale =
          (newer.length > 0 && !renderedFrom(dir, output, out.size, newer)) ||
          shotDesignChangedSinceRender(dir, id, output, out.size);
      } catch {
        stale = false;
      }
    }
    const summary: SceneSummary = {
      id,
      directory: dir,
      duration_seconds: duration || undefined,
      output: output || undefined,
      exists,
      output_stamp: stamp || undefined,
      stale,
      attempts: 0,
      rendering: sceneRendering(dir, id) || undefined,
    };
    if (summary.rendering) summary.rendering_since = scene.readLive(dir, id)?.started_at || undefined;
    const history = scene.attemptHistory(dir, id);
    if (history.length > 0) {
      const total = newUsage();
      for (const attempt of history) usageAdd(total, attempt.usage ?? newUsage());
      summary.attempts = history.length;
      summary.usage = total;
    }
    out.push(summary);
  });
  out.sort((a, b) => compareBytes(a.id, b.id));
  return currentScenes(root, out, platform);
}

/** 有明确分镜计划时以计划为准。旧项目以正式 scenes/ 下的直接子目录为准。 */
export function discoverFormalScenes(root: string): SceneSummary[] {
  const scenes = discoverScenes(root);
  if (plannedDirs(root).size) return scenes;
  const canonical = sceneDirectoryKey(path.join(root, 'scenes'), process.platform);
  return scenes.filter((sc) => sceneDirectoryKey(path.dirname(sc.directory), process.platform) === canonical);
}

/**
 * 同一个镜头 id 只留一份。重做分镜时编排工具常把旧的一套整体挪进 `production/v1/scenes/` 之类的地方留底，
 * 两套 id 相同：不去重的话镜头列表出现两组，按 id 找镜头的地方（镜头页、渲染、校验）又先碰到旧的那份。
 * 取舍：分镜计划 `dir` 指向的 → 项目根 `scenes/` 下的 → 路径层级浅的 → 路径字典序。
 */
function currentScenes(root: string, scenes: SceneSummary[], platform: NodeJS.Platform): SceneSummary[] {
  const planned = plannedDirs(root);
  const comparable = (directory: string) => sceneDirectoryKey(directory, platform);
  const plannedKeys = new Set([...planned].map(comparable));
  // 修订与复查会生成不同 id 的镜头副本；明确计划存在时，它们不能增加镜头数或触发返工。
  if (plannedKeys.size > 0) scenes = scenes.filter((sc) => plannedKeys.has(comparable(sc.directory)));
  const top = path.join(root, 'scenes') + path.sep;
  const rank = (sc: SceneSummary): number[] => [
    plannedKeys.has(comparable(sc.directory)) ? 0 : 1,
    sc.directory.startsWith(top) ? 0 : 1,
    sc.directory.split(path.sep).length,
  ];
  const better = (a: SceneSummary, b: SceneSummary): boolean => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i];
    return compareBytes(a.directory, b.directory) < 0;
  };
  const chosen = new Map<string, SceneSummary>();
  for (const sc of scenes) {
    const prev = chosen.get(sc.id);
    if (!prev || better(sc, prev)) chosen.set(sc.id, sc);
  }
  return scenes.filter((sc) => chosen.get(sc.id) === sc);
}

/** 分镜计划 `production/scene-plan.json` 里每个镜头的 `dir`（绝对路径）；没有或读不了时为空。 */
function plannedDirs(root: string): Set<string> {
  const out = new Set<string>();
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(root, 'production', 'scene-plan.json'), 'utf8')) as {
      scenes?: unknown;
    };
    if (!Array.isArray(plan.scenes)) return out;
    for (const entry of plan.scenes) {
      const dir = (entry as { dir?: unknown } | null)?.dir;
      if (typeof dir === 'string' && dir !== '') out.add(path.resolve(root, dir));
    }
  } catch {
    // 没有计划（卡点项目、旧项目）就只按位置判断。
  }
  return out;
}

/** 已存在的目录按真实路径比对，兼容 macOS 的路径别名与不区分大小写的卷。 */
function sceneDirectoryKey(directory: string, platform: NodeJS.Platform): string {
  let resolved = path.resolve(directory);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    /* 计划可以先于镜头目录存在。 */
  }
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}
