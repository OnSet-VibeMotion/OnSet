/**
 * 通用（平台无关）的 CLI 插件交互辅助：
 * - 解析插件通过 stdout 输出的 `onset-prompt <JSON>` 事件；
 * - 识别旧版未改动插件在 `onset-progress` 中发出的通用登录/验证等待信号；
 * - 将二维码/验证截图安全落盘到项目目录之外（0o600），并渲染终端 ASCII 二维码与提示横幅。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '../gojson';
import { PromptEventPrefix, type StationBrowserRequest, type StationPromptEvent } from './browser';
import type { StandaloneCdpSession } from './browser_cdp';
import { type BrowserPromptParams, parsePromptParams } from './browser_protocol';
import { renderTerminalQR } from './qrcode';

export function parsePromptEventLine(line: string): BrowserPromptParams | null {
  if (!line.startsWith(PromptEventPrefix)) return null;
  const raw = line.slice(PromptEventPrefix.length).trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  try {
    return parsePromptParams(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

/**
 * 平台无关的等待交互信号检测：仅匹配通用的登录/扫码/验证等待措辞，不含任何平台私有业务规则。
 */
export function detectInteractiveWaitKind(message: string): 'qr' | 'verify' | null {
  const text = message.trim();
  if (!text) return null;
  if (/已登录|登录成功|已刷新|已保存|正在保存|正在打开|logged\s*in/i.test(text)) return null;
  if (/验证|滑块|验证码|安全检查|captcha|verify|verification|2fa/i.test(text)) return 'verify';
  if (/扫码|二维码|qr\s*code|等你.*登录|完成登录|请.*登录|wait.*login|sign\s*in/i.test(text)) return 'qr';
  return null;
}

export function decodeBase64Image(raw: string): Buffer {
  const trimmed = raw.trim();
  const dataPrefix = /^data:image\/(png|jpeg|webp);base64,/i.exec(trimmed);
  const payload = dataPrefix ? trimmed.slice(dataPrefix[0].length) : trimmed;
  const buf = Buffer.from(payload, 'base64');
  if (buf.length === 0) throw Error('交互截图 base64 数据为空');
  return buf;
}

/** 将交互截图写入插件数据目录下的 prompts/（项目目录之外，0o600），使用唯一后缀与独占创建防止同毫秒覆盖。 */
export function savePromptImage(artifactsDir: string, kind: string, bytes: Buffer): string {
  fs.mkdirSync(artifactsDir, { recursive: true, mode: 0o700 });
  const safeKind = kind.replace(/[^a-z0-9_-]/gi, '') || 'prompt';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (let attempt = 0; attempt < 8; attempt++) {
    const nonce = crypto.randomBytes(6).toString('hex');
    const file = path.join(artifactsDir, `${stamp}-${safeKind}-${process.pid}-${nonce}.png`);
    try {
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
      return file;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
  }
  throw Error('无法生成唯一的交互截图文件名');
}

export function buildPromptEvent(params: {
  kind: 'qr' | 'verify' | 'action';
  message: string;
  qr_text?: string;
  image_path?: string;
  url?: string;
}): StationPromptEvent {
  const qr_ascii = params.qr_text ? (renderTerminalQR(params.qr_text) ?? undefined) : undefined;
  return {
    kind: params.kind,
    message: params.message,
    ...(params.qr_text ? { qr_text: params.qr_text } : {}),
    ...(qr_ascii ? { qr_ascii } : {}),
    ...(params.image_path ? { image_path: params.image_path } : {}),
    ...(params.url ? { url: params.url } : {}),
  };
}

/** 格式化给人看（终端 stderr）与自动化工具解析的交互横幅。 */
export function formatPromptBanner(event: StationPromptEvent): string {
  const label = event.kind === 'qr' ? '扫码/登录' : event.kind === 'verify' ? '安全验证' : '用户交互';
  const lines: string[] = [`\n[onset-browser:${label}] ${event.message}`];
  if (event.qr_ascii) {
    lines.push(event.qr_ascii);
  }
  if (event.qr_text) {
    lines.push(`  二维码内容：${event.qr_text}`);
  }
  if (event.image_path) {
    lines.push(`  截图路径：${event.image_path}`);
  }
  if (event.url) {
    lines.push(`  当前页面：${event.url}`);
  }
  lines.push(
    `  结构化事件：${PromptEventPrefix}${marshal({ kind: event.kind, message: event.message, qr_text: event.qr_text, image_path: event.image_path, url: event.url })}`,
  );
  lines.push('');
  return lines.join('\n');
}

/** 结合当前活动 CDP 会话（可选截屏）解析并落盘交互提示，返回可展示的 StationPromptEvent。 */
export async function resolvePromptEvent(
  params: BrowserPromptParams,
  request: StationBrowserRequest,
  session: StandaloneCdpSession | undefined,
): Promise<StationPromptEvent> {
  const artifactsDir = path.join(request.data_dir, 'prompts');
  let imagePath = params.image_path;
  if (imagePath && !fs.existsSync(imagePath)) throw Error(`交互图片不存在：${imagePath}`);
  if (!imagePath && params.image_base64) {
    imagePath = savePromptImage(artifactsDir, params.kind, decodeBase64Image(params.image_base64));
  }
  const alive = Boolean(session?.isAlive());
  const shouldCapture = params.capture === true || (!imagePath && params.capture !== false && alive);
  if (!imagePath && shouldCapture && session && alive) {
    const png = await session.captureScreenshot(params.clip);
    imagePath = savePromptImage(artifactsDir, params.kind, png);
  }
  const url = session && alive ? session.getUrl() : undefined;
  return buildPromptEvent({
    kind: params.kind,
    message: params.message,
    qr_text: params.qr_text,
    image_path: imagePath,
    url,
  });
}
