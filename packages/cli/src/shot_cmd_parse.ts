/**
 * CLI argument parsers & formatters for `onset shot design|preview|recommend|brainstorm`.
 * Kept separate from `shot_cmd.ts` so each file remains concise (<= 400 lines).
 */
import fs from 'node:fs';
import path from 'node:path';
import * as config from '@onset/engine/config';
import * as scene from '@onset/engine/scene';
import * as shotdesign from '@onset/engine/shotdesign';
import * as shotpatterns from '@onset/engine/shotpatterns';
import { ParamError } from './ops/op';
import { runScenePreviewData } from './scene_encode';

export const ratioChoices = [
  '16:9',
  '9:16',
  '1:1',
  '3:4',
  'landscape-16x9',
  'vertical-9x16',
  'vertical-3x4',
  'square-1x1',
] as const;

export function parseOptionalRatio(raw: string): shotpatterns.ShotAspectRatio | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const norm = shotpatterns.normalizeRatio(trimmed);
  if (!norm) {
    const hint = shotdesign.suggestEnumValue(trimmed, ['16:9', '9:16', '1:1', '3:4']);
    throw new ParamError(
      `不支持的画幅比例 "${trimmed}"${hint ? `（Did you mean "${hint}"?）` : ''}（可选：16:9 | 9:16 | 1:1 | 3:4）`,
    );
  }
  return norm;
}

/** Parse normalized 0..1 box string `x,y,w,h`. */
export function parseBoxFlag(raw: string, flagName: string): shotdesign.NormalizedBox {
  const parts = raw
    .trim()
    .split(',')
    .map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    throw new ParamError(`${flagName} 格式应为 "x,y,w,h"（0..1 归一化数字，如 "0.1,0.15,0.6,0.5"），收到：${raw}`);
  }
  return shotdesign.validateNormalizedBox({ x: parts[0], y: parts[1], w: parts[2], h: parts[3] }, flagName);
}

/**
 * Parse repeatable `--block <role>:<preset|x,y,w,h>[:label]` into a validated ShotLayoutBlock.
 * Examples:
 *   hero:center
 *   title:top:核心标题
 *   callout:0.65,0.2,0.28,0.3:关键指标
 */
export function parseBlockFlag(raw: string, index: number): shotdesign.ShotLayoutBlock {
  const trimmed = raw.trim();
  const firstColon = trimmed.indexOf(':');
  if (firstColon <= 0) {
    throw new ParamError(
      `block[${index}] 格式应为 "<role>:<preset|x,y,w,h>[:label]"（如 "hero:center" 或 "chart:0.08,0.2,0.55,0.6:走势"），收到：${raw}`,
    );
  }
  const roleRaw = trimmed.slice(0, firstColon).trim();
  if (!(shotdesign.LAYOUT_BLOCK_ROLES as readonly string[]).includes(roleRaw)) {
    const hint = shotdesign.suggestEnumValue(roleRaw, shotdesign.LAYOUT_BLOCK_ROLES);
    throw new ParamError(
      `block[${index}] 角色 "${roleRaw}" 无效${hint ? `（Did you mean "${hint}"?）` : ''}（可选：${shotdesign.LAYOUT_BLOCK_ROLES.join(' | ')}）`,
    );
  }
  const role = roleRaw as shotdesign.LayoutBlockRole;
  const rest = trimmed.slice(firstColon + 1).trim();
  const secondColon = rest.indexOf(':');
  const posRaw = (secondColon >= 0 ? rest.slice(0, secondColon) : rest).trim();
  const label = secondColon >= 0 ? rest.slice(secondColon + 1).trim() : '';

  let box: shotdesign.NormalizedBox;
  const preset = shotdesign.BLOCK_POSITION_PRESETS[posRaw.toLowerCase()];
  if (preset) {
    box = { ...preset };
  } else if (posRaw.includes(',')) {
    box = parseBoxFlag(posRaw, `block[${index}]`);
  } else {
    const presets = Object.keys(shotdesign.BLOCK_POSITION_PRESETS);
    const hint = shotdesign.suggestEnumValue(posRaw, presets);
    throw new ParamError(
      `block[${index}] 位置 "${posRaw}" 无效${hint ? `（Did you mean "${hint}"?）` : ''}（可选预设：${presets.join(' | ')}，或 x,y,w,h）`,
    );
  }

  return {
    id: `${role}-${index + 1}`,
    role,
    ...box,
    ...(label ? { label } : {}),
  };
}

/** Resolve safe preview HTML output file path inside project root (or explicit relative/abs out). */
export function resolvePreviewOutPath(projectRoot: string, sceneId: string, outRaw: string): string {
  const trimmed = outRaw.trim();
  if (!trimmed) {
    return path.join(projectRoot, 'production', 'shot-previews', `${sceneId}.html`);
  }
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(projectRoot, trimmed);
}

/** Locate a scene directory inside `projectRoot` that has both `scene.json` and `index.html`. */
export function resolveRenderableSceneDir(projectRoot: string, sceneId: string): string | null {
  const candidates: string[] = [];
  const planFile = path.join(projectRoot, 'production', 'scene-plan.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(planFile, 'utf8')) as { scenes?: unknown };
    if (Array.isArray(parsed.scenes)) {
      for (const entry of parsed.scenes) {
        const rec = entry as { id?: unknown; dir?: unknown } | null;
        if (rec?.id === sceneId && typeof rec.dir === 'string' && rec.dir.trim()) {
          candidates.push(path.resolve(projectRoot, rec.dir.trim()));
        }
      }
    }
  } catch {
    // Ignore absent or malformed scene-plan.json; fall back to default scenes/<id>.
  }
  candidates.push(path.resolve(projectRoot, 'scenes', sceneId));

  const rootAbs = path.resolve(projectRoot);
  let rootReal: string;
  try {
    rootReal = fs.realpathSync(rootAbs);
  } catch {
    return null;
  }
  for (const dir of candidates) {
    const rel = path.relative(rootAbs, dir);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) continue;
    const sceneJsonPath = path.join(dir, 'scene.json');
    const htmlPath = path.join(dir, 'index.html');
    if (!fs.existsSync(sceneJsonPath) || !fs.existsSync(htmlPath)) continue;
    try {
      const dirReal = fs.realpathSync(dir);
      if (dirReal !== rootReal && !dirReal.startsWith(rootReal + path.sep)) continue;
      const jsonReal = fs.realpathSync(sceneJsonPath);
      const htmlReal = fs.realpathSync(htmlPath);
      if (!jsonReal.startsWith(dirReal + path.sep) || !htmlReal.startsWith(dirReal + path.sep)) continue;
      return dirReal;
    } catch {
      continue;
    }
  }
  return null;
}

export type ShotPreviewRenderFn = typeof runScenePreviewData;
let shotPreviewRenderFn: ShotPreviewRenderFn = runScenePreviewData;

/** Override `--render` preview executor in CLI unit tests (pass undefined to restore). */
export function setShotPreviewRenderFnForTest(fn?: ShotPreviewRenderFn): void {
  shotPreviewRenderFn = fn ?? runScenePreviewData;
}

/** Execute isolated half-res `--preview` render for `onset shot preview <scene-id> --render`. */
export async function executeShotHalfResPreview(
  projectRoot: string,
  sceneId: string,
  unsafe: boolean,
  out: scene.Writer,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const sceneDir = resolveRenderableSceneDir(projectRoot, sceneId);
  if (!sceneDir) {
    throw new Error(
      `请先生成镜头 ${sceneId} 的画面（index.html），再执行半清试渲（--render）/ Generate this scene first before half-res preview render`,
    );
  }
  const cfg = config.load(projectRoot, null);
  const loaded = scene.load(sceneDir);
  const data = await shotPreviewRenderFn(loaded, cfg, unsafe, out, signal);
  return {
    scene_id: sceneId,
    mode: 'render-preview',
    ...data,
  };
}
