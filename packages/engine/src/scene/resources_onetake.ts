/**
 * 按需挂载一镜到底连续机位与高清 HTML UI 复刻套件（vendor/onset-fx/{onetake-camera.js,ui-kit.js,ui-kit.css}）。
 *
 * 仅在 launch 项目的 one_take 模式（launch.yaml 含 production_mode: one_take 或存在 onetake-beats.json）
 * 或镜头 motion_effects / prompt.md 显式点名时挂载这 3 个轻量离线文件，不挂载 Three.js，
 * 对口播 / 卡点 / 歌曲 / 故事与普通 hypercut 镜头零额外拷贝与零指纹漂移。
 */
import fs from 'node:fs';
import path from 'node:path';
import { assetsBase } from '../assets';
import { LaunchOneTakeBeatSheetFile, readLaunchConfig } from '../launch';
import type * as renderassets from '../renderassets';
import { shotDesignNeedsThreeForDir } from '../shotdesign';
import type { Scene } from './scene';

export const OneTakeRuntimeFiles = ['onetake-camera.js', 'ui-kit.js', 'ui-kit.css'] as const;

const oneTakeKeywordRe =
  /\bonetake[-_]?camera\b|\bui[-_]?kit\b|\bone[-_]?take\b|\bcreateOneTakeCamera\b|\bcreateAppWindow\b|\bcreateCommandBar\b|\bcreateCardMorph\b|\bcreateCodePane\b|\bcreateCarryCursor\b|一镜到底|高清\s*html\s*ui/i;

const showcaseFxThreeRe =
  /\b(?:globe[- ]?arcs|dolly[- ]?zoom|three\.?js|showcase[- ]?fx\/index\.js)\b|地球航线|希区柯克变焦/i;

export function showcaseFxNeedsThree(s: Scene): boolean {
  if (s.directory && shotDesignNeedsThreeForDir(s.directory, s.id)) return true;
  if (s.motion_effects.some((item) => showcaseFxThreeRe.test(item))) return true;
  try {
    const f = path.join(s.directory, 'prompt.md');
    return fs.lstatSync(f).isFile() && showcaseFxThreeRe.test(fs.readFileSync(f, 'utf8'));
  } catch {
    return false;
  }
}

export function sceneNeedsOneTakeKit(s: Scene, root: string): boolean {
  if (root) {
    if (fs.existsSync(path.join(root, LaunchOneTakeBeatSheetFile))) return true;
    try {
      if (readLaunchConfig(root)?.production_mode === 'one_take') return true;
    } catch {
      // 忽略损坏配置，由 launch 校验器报错。
    }
  }
  if (s.motion_effects.some((item) => oneTakeKeywordRe.test(item))) return true;
  if (!s.directory) return false;
  try {
    const f = path.join(s.directory, 'prompt.md');
    return fs.lstatSync(f).isFile() && oneTakeKeywordRe.test(fs.readFileSync(f, 'utf8'));
  } catch {
    return false;
  }
}

export function oneTakeResourceMounts(s: Scene, root: string, mountedRuntimes: Set<string>): renderassets.Mount[] {
  if (mountedRuntimes.has('onset-fx=>vendor/onset-fx')) return [];
  if (!sceneNeedsOneTakeKit(s, root)) return [];
  const runtimeDir = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
  const mounts: renderassets.Mount[] = [];
  for (const file of OneTakeRuntimeFiles) {
    const from = path.join(runtimeDir, file);
    if (!fs.existsSync(from)) continue;
    const to = `vendor/onset-fx/${file}`;
    const key = `onset-fx/${file}=>${to}`;
    if (mountedRuntimes.has(key)) continue;
    mountedRuntimes.add(key);
    mounts.push({ from, to });
  }
  return mounts;
}
