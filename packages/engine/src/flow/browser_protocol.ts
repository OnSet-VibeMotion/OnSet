/**
 * 插件网页控制桥的公共校验与安全边界：与桌面端 station-browser-storage.ts 保持完全一致的线协议与错误文案，
 * 确保第三方上传插件（小红书 / 抖音 / B 站等）在纯 CLI 与桌面端行为完全一致。
 */
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { dataDir } from '../envutil';
import { type StationBrowserRequest, StationBrowserSessionsDirEnv } from './browser';

export const DefaultBrowserHint = '请检查内容后再操作';
export const UnloadGraceMs = 3000;
export const MaxBridgeBodyBytes = 256 * 1024;

export const AllowedBrowserMethods = new Set([
  'Page.enable',
  'Page.bringToFront',
  'Runtime.evaluate',
  'Runtime.releaseObject',
  'DOM.setFileInputFiles',
  'Input.insertText',
  'Input.dispatchKeyEvent',
  'Input.dispatchMouseEvent',
]);

const keyTypes = new Set(['keyDown', 'keyUp', 'rawKeyDown', 'char']);
const mouseTypes = new Set(['mouseMoved', 'mousePressed', 'mouseReleased']);

export type BrowserBusy = { message: string; progress: number | null };

export interface BrowserPromptParams {
  kind: 'qr' | 'verify' | 'action';
  message: string;
  qr_text?: string;
  image_path?: string;
  image_base64?: string;
  capture?: boolean;
  clip?: { x: number; y: number; width: number; height: number; scale?: number };
}

export function allowedOrigin(url: string, origins: readonly string[]): boolean {
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && origins.includes(parsed.origin);
  } catch {
    return false;
  }
}

export function assertAccount(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)) {
    throw Error('网页账号编号无效');
  }
  return value;
}

export function assertStationId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)) {
    throw Error('插件编号无效');
  }
  return value;
}

export function parseOpenParams(
  request: StationBrowserRequest,
  raw: Record<string, unknown>,
  fallbackHint: string = DefaultBrowserHint,
): { account: string; label: string; url: string; hint: string } {
  const hint = raw.hint ?? fallbackHint;
  if (typeof hint !== 'string' || !hint.trim() || hint.length > 60 || /[\x00-\x1f]/.test(hint)) {
    throw Error('网页提示无效');
  }
  const account = assertAccount(raw.account);
  const label = raw.label;
  if (typeof label !== 'string' || !label.trim() || label.length > 100) throw Error('网页账号名称无效');
  const url = raw.url;
  if (typeof url !== 'string' || !allowedOrigin(url, request.origins)) throw Error('网页地址不在插件声明的来源里');
  return { account, label, url, hint };
}

export function parseBusyParams(body: Record<string, unknown>): BrowserBusy | undefined {
  if (body.active === false) return undefined;
  const message = body.message;
  const progress = body.progress ?? null;
  if (typeof message !== 'string' || !message.trim() || message.length > 80 || /[\x00-\x1f]/.test(message)) {
    throw Error('遮罩说明无效');
  }
  if (
    progress !== null &&
    (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 1)
  ) {
    throw Error('遮罩进度要在 0 到 1 之间');
  }
  return { message, progress };
}

export function parsePromptParams(body: Record<string, unknown>): BrowserPromptParams {
  const rawKind = body.kind ?? 'action';
  if (rawKind !== 'qr' && rawKind !== 'verify' && rawKind !== 'action') {
    throw Error('交互提示类型无效（仅支持 qr / verify / action）');
  }
  const message =
    typeof body.message === 'string' && body.message.trim() ? body.message.trim().slice(0, 300) : '页面等待用户交互';
  const qr_text =
    typeof body.qr_text === 'string' && body.qr_text.trim() ? body.qr_text.trim().slice(0, 2048) : undefined;
  const image_path = typeof body.image_path === 'string' && body.image_path.trim() ? body.image_path.trim() : undefined;
  const image_base64 =
    typeof body.image_base64 === 'string' && body.image_base64.trim() ? body.image_base64.trim() : undefined;
  const capture = typeof body.capture === 'boolean' ? body.capture : undefined;
  let clip: BrowserPromptParams['clip'];
  if (body.clip !== undefined) {
    if (!body.clip || typeof body.clip !== 'object' || Array.isArray(body.clip)) throw Error('截图区域 clip 无效');
    const c = body.clip as Record<string, unknown>;
    if (
      typeof c.x !== 'number' ||
      typeof c.y !== 'number' ||
      typeof c.width !== 'number' ||
      typeof c.height !== 'number' ||
      !Number.isFinite(c.x) ||
      !Number.isFinite(c.y) ||
      !Number.isFinite(c.width) ||
      !Number.isFinite(c.height) ||
      c.width <= 0 ||
      c.height <= 0
    ) {
      throw Error('截图区域 clip 坐标无效');
    }
    const scale = typeof c.scale === 'number' && Number.isFinite(c.scale) && c.scale > 0 ? c.scale : 1;
    clip = { x: c.x, y: c.y, width: c.width, height: c.height, scale };
  }
  return { kind: rawKind, message, qr_text, image_path, image_base64, capture, clip };
}

export async function readBridgeBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MaxBridgeBodyBytes) throw Error('网页请求过大');
    chunks.push(buf);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('网页请求需要对象');
  return value as Record<string, unknown>;
}

/** 校验 DOM.setFileInputFiles 的上传文件：必须在 project_root 内，或命中无项目上传显式放行的 allowed_files 白名单。 */
export function validateUploadFiles(files: unknown, request: StationBrowserRequest): string[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > 20) throw Error('上传文件列表无效');
  const root = request.project_root ? fs.realpathSync(request.project_root) : '';
  const allowSet = new Set<string>();
  for (const allowedFile of request.allowed_files ?? []) {
    try {
      const real = fs.realpathSync(allowedFile);
      if (fs.statSync(real).isFile()) allowSet.add(real);
    } catch {
      // 忽略无效条目
    }
  }
  if (!root && allowSet.size === 0) throw Error('没打开项目，不能上传文件');
  return files.map((file) => {
    if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('上传文件必须在项目里');
    let real: string;
    try {
      real = fs.realpathSync(file);
    } catch {
      throw Error('上传文件必须在项目里');
    }
    if (!fs.statSync(real).isFile()) throw Error('上传文件必须在项目里');
    const insideProject = root !== '' && real.startsWith(root + path.sep);
    if (!insideProject && !allowSet.has(real)) throw Error('上传文件必须在项目里');
    return real;
  });
}

export function parseCommandBody(body: Record<string, unknown>): { method: string; params: Record<string, unknown> } {
  if (body.action !== 'command' || typeof body.method !== 'string') throw Error('网页操作无效');
  const rawParams = body.params ?? {};
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) throw Error('网页操作参数无效');
  return { method: body.method, params: { ...(rawParams as Record<string, unknown>) } };
}

export function validateCdpCommand(
  method: string,
  params: Record<string, unknown>,
  request: StationBrowserRequest,
): void {
  if (!AllowedBrowserMethods.has(method)) throw Error('不支持这个网页控制命令');
  if (method === 'DOM.setFileInputFiles') {
    params.files = validateUploadFiles(params.files, request);
  }
  if (method === 'Input.dispatchKeyEvent' && !keyTypes.has(String(params.type))) {
    throw Error('键盘事件无效');
  }
  if (
    method === 'Input.dispatchMouseEvent' &&
    (!mouseTypes.has(String(params.type)) || typeof params.x !== 'number' || typeof params.y !== 'number')
  ) {
    throw Error('鼠标事件无效');
  }
}

/** CLI 模式下持久浏览器会话根目录（始终落在 OnSet 用户数据目录，与项目目录和 git 仓库彻底隔离）。 */
export function cliSessionsRoot(env: Record<string, string | undefined> = process.env): string {
  const override = env[StationBrowserSessionsDirEnv]?.trim();
  if (override) return path.resolve(override);
  const base = dataDir(env);
  if (!base) throw Error(`算不出浏览器会话目录：请设置 ${StationBrowserSessionsDirEnv} 或 HOME`);
  return path.join(base, 'station-sessions');
}

function isInsideDir(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/**
 * 为 `(station, account)` 解析并创建隔离的持久化 Chrome profile 目录（0o700，拒绝符号链接，禁止落在项目目录内）。
 */
export function cliSessionDirectory(sessionsRoot: string, station: string, account: string, projectRoot = ''): string {
  assertStationId(station);
  assertAccount(account);
  fs.mkdirSync(sessionsRoot, { recursive: true, mode: 0o700 });
  let dir = fs.realpathSync(sessionsRoot);
  for (const seg of [station, account]) {
    dir = path.join(dir, seg);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const st = fs.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) throw Error('账号存储目录无效');
  }
  if (projectRoot) {
    try {
      const realProject = fs.realpathSync(projectRoot);
      if (isInsideDir(dir, realProject)) {
        throw Error('浏览器持久化会话目录不得位于项目目录内');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('不得位于项目目录内')) throw err;
    }
  }
  return dir;
}

const AccountLockSuffix = '.onset-lock';

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * 跨 CLI 进程的账号 profile 排他锁（锁文件放在 profile 目录同级，避免干扰 Chrome profile 目录及 forget 删除目录）。
 * 启动/使用/关闭/移除共享同一锁：其他存活进程持有时拒绝打开或删除，僵尸锁自动回收。
 */
export function acquireAccountLock(
  profileDir: string,
  busyMessage = '这个账号正在由另一项操作使用，请稍后再试',
): () => void {
  const lockFile = `${profileDir}${AccountLockSuffix}`;
  fs.mkdirSync(path.dirname(lockFile), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, 'wx', 0o600);
      fs.writeFileSync(fd, `${process.pid}\n`);
      fs.closeSync(fd);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        fs.rmSync(lockFile, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let pid = NaN;
      try {
        pid = Number(fs.readFileSync(lockFile, 'utf8').trim());
      } catch (readErr) {
        if ((readErr as NodeJS.ErrnoException).code === 'ENOENT') continue;
      }
      if (Number.isInteger(pid) && pid > 0 && !isPidAlive(pid)) {
        fs.rmSync(lockFile, { force: true });
        continue;
      }
      throw Error(busyMessage);
    }
  }
  throw Error(busyMessage);
}
