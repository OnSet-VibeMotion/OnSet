/**
 * 反“PPT 幻灯片味”导演门禁的转场分类词表、色彩归一化与卡片版式识别规则（anti-slideshow-rules）。
 */
import type { TransitionCategory } from './anti-slideshow-load';

const CARRIED_TOKENS = new Set([
  'carry',
  'object_carry',
  'element_carry',
  'persistent',
  'anchor',
  'settle',
  'match',
  'match_cut',
  'shape_match',
  'morph',
  'smooth_evolve',
  'evolve',
  'transform',
  'swirl_colorize',
  'colorize_swirl',
  'push_in',
  'pull_out',
  'pan',
  'whip_pan',
  'whip',
  'zoom_through',
  'dolly',
  'orbit',
  'camera_carry',
  'window',
  'parallax',
  'flood',
  'mask',
  'mask_reveal',
  'wipe_reveal',
  'occlusion',
  'iris',
  'sweep',
  'curtain',
  'portal',
  'audio_bridge',
  'j_cut',
  'l_cut',
  'sound_bridge',
  'beat_cut',
  'impact_cut',
  'riser_cut',
  'continuity',
  'handoff',
]);

const BASIC_SLIDESHOW_TOKENS = new Set([
  'fade',
  'fade_in',
  'fade_out',
  'fade_black',
  'fade_to_black',
  'fade_white',
  'crossfade',
  'cross_fade',
  'dissolve',
  'dip',
  'dip_to_black',
  'dip_to_white',
  'slide',
  'slide_left',
  'slide_right',
  'slide_up',
  'slide_down',
  'push',
  'wipe',
  'flip',
  'card_flip',
  'page_turn',
  'cover',
  'uncover',
  'appear',
  'blink',
]);

export const CARD_LAYOUT_HINTS = new Set([
  'typography-card',
  'typography_card',
  'card',
  'single-card',
  'single_card',
  'centered-card',
  'centered_card',
  'bullet-card',
  'bullet_card',
  'title-card',
  'title_card',
  'slide',
  'text-card',
  'text_card',
]);

const BASIC_KEYWORDS = ['fade', 'dissolve', 'page_turn', 'card_flip', 'slide_'] as const;
const CARRIED_KEYWORDS = [
  'carry',
  'match',
  'morph',
  'evolve',
  'push_in',
  'pull_out',
  'whip',
  'mask',
  'flood',
  'pan',
  'zoom',
  'dolly',
  'orbit',
  'bridge',
  'occlusion',
  'sweep',
  'swirl',
  'portal',
  'parallax',
] as const;

function normalizeToken(raw: string | undefined): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/** 归一化十六进制或 CSS 颜色字符串用于占比统计。 */
export function normalizeColor(raw: string | undefined): string {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return '';
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(s)) return s.slice(0, 7);
  if (s === 'black') return '#000000';
  if (s === 'white') return '#ffffff';
  return s;
}

export function isNearBlackColor(hex: string): boolean {
  if (!/^#[0-9a-f]{6}$/.test(hex)) return hex === 'black';
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 28;
}

/** 将转场标签归类为 carried（有承接）、basic（幻灯片式淡入/平推/翻页）或 cut（裸硬切）。 */
export function classifyTransition(rawTransition: string | undefined, bridge?: string): TransitionCategory {
  const token = normalizeToken(rawTransition);
  const hasBridge = (bridge ?? '').trim().length > 0;
  if (!token || token === 'none' || token === 'auto' || token === 'cut' || token === 'hard_cut') {
    return hasBridge ? 'carried' : 'cut';
  }
  if (BASIC_SLIDESHOW_TOKENS.has(token)) return 'basic';
  if (CARRIED_TOKENS.has(token)) return 'carried';
  for (const kw of BASIC_KEYWORDS) if (token.includes(kw)) return 'basic';
  for (const kw of CARRIED_KEYWORDS) if (token.includes(kw)) return 'carried';
  return hasBridge ? 'carried' : 'cut';
}
