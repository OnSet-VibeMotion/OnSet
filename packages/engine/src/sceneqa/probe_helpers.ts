// sceneqa 探针辅助函数：采样帧规划、报告原子写出、入口解析与受取消信号约束的 CDP 调用封装。
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import { resolveServedFile } from './cdp_client';
import type { CDPTransport, QAProbeReport } from './types';

/** 默认采样 5 帧：0、25%、50%、75%、末帧（去重排序）。 */
export function defaultSampleFrames(totalFrames: number): number[] {
  const last = Math.max(0, totalFrames - 1);
  return [...new Set([0, goRound(last / 4), goRound(last / 2), goRound((last * 3) / 4), last])].sort((a, b) => a - b);
}

/** 原子写出探针 JSON 报告（遵循引擎 gojson 编码约定）。 */
export function writeQAProbeReportJSON(report: QAProbeReport, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}

/** 解析相对路径入口 HTML：显式 entry 须为镜头目录内可由静态服务提供的 HTML 常规文件，并统一按路径段编码。 */
export function resolveProbeEntry(sceneDir: string, explicit?: string): { entry: string; encodedPath: string } {
  const realRoot = fs.realpathSync(sceneDir);
  if (explicit && explicit.trim() !== '') {
    const clean = explicit.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const ext = path.posix.extname(clean).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') {
      throw new Error(`指定的合成入口必须是 HTML 文件：${clean}`);
    }
    const encodedPath = clean.split('/').map(encodeURIComponent).join('/');
    if (!resolveServedFile(realRoot, '', '/' + encodedPath)) {
      throw new Error(`找不到指定的合法合成入口文件：${clean}`);
    }
    return { entry: clean, encodedPath };
  }
  const scan = determinism.scan(sceneDir);
  if (scan.entries.length === 0) {
    throw new Error(`镜头目录里找不到 index.html 或顶层 .html 合成入口：${sceneDir}`);
  }
  const entry = scan.entries[0]!;
  return { entry, encodedPath: entry.split('/').map(encodeURIComponent).join('/') };
}

/** 受总超时/取消信号约束的 Promise 竞争：进入等待前先检查信号已取消，并在结束后卸载监听。 */
export function raceWithSignal<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason ?? new Error('QA 探针已中断'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('QA 探针已中断'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export function sendCdp(
  transport: CDPTransport,
  signal: AbortSignal,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
): Promise<Record<string, unknown>> {
  return raceWithSignal(signal, transport.send(method, params, sessionId));
}

export function formatExceptionDetails(details: unknown): string {
  const d = details as { text?: string; exception?: { description?: string } } | undefined;
  const raw = d?.exception?.description || d?.text || 'Runtime.evaluate failed';
  return raw.split('\n')[0] ?? raw;
}
