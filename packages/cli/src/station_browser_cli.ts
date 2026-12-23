/**
 * CLI 插件浏览器宿主接线层：
 * 当 `onset upload` 或 `onset station run` 执行声明了 `browser` 能力的第三方站插件操作，
 * 且当前没有由桌面端注入 `ONSET_STATION_BROWSER` 时，自动按需启动独立 CLI 浏览器宿主，
 * 注入 `ONSET_STATION_BROWSER` 与 `ONSET_STATION_HOST_MODE`，处理通用扫码/验证提示，
 * 并在结束、失败或取消信号时彻底清理 Chrome 子进程。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as flow from '@onset/engine/flow';
import { ParamError } from './ops/op';

export interface RunWithCliBrowserOptions {
  root: string;
  stationID: string;
  opName: string;
  params: Record<string, unknown>;
  out: { write(text: string): unknown };
  err: { write(text: string): unknown };
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
  event?: Record<string, unknown>;
  scan?: boolean;
  headed?: boolean;
  headless?: boolean;
  allowedFiles?: string[];
  hostOptions?: flow.CliStationBrowserHostOptions;
}

const AutoPromptCooldownMs = 15_000;

export function resolveCliBrowserMode(headed: boolean, headless: boolean): 'cli-headless' | 'cli-headed' {
  if (headed && headless) throw new ParamError('--headed 与 --headless 不能同时指定');
  return headed ? 'cli-headed' : 'cli-headless';
}

export async function runStationOpWithCliBrowser(opts: RunWithCliBrowserOptions): Promise<flow.StationResult> {
  const mode = resolveCliBrowserMode(Boolean(opts.headed), Boolean(opts.headless));
  const baseEnv = opts.env ?? process.env;
  const { station, op } = flow.findStationOp(opts.stationID, opts.opName, baseEnv);

  // 桌面端（或外部宿主）已注入网页桥时直接沿用，不再重复起独立浏览器。
  const needsCliHost =
    Boolean(station.manifest.browser) && op.trigger === 'user' && !opts.event && !baseEnv[flow.StationBrowserEnv];

  if (!needsCliHost) {
    return flow.runStationOp(
      opts.root,
      opts.stationID,
      opts.opName,
      opts.params,
      (t) => opts.out.write(t),
      opts.signal,
      baseEnv,
      opts.event,
      opts.scan ?? true,
    );
  }

  const dataDir = path.join(flow.stationsDir(baseEnv), station.manifest.id, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const request: flow.StationBrowserRequest = {
    id: station.manifest.id,
    name: station.manifest.name,
    origins: station.manifest.browser!.origins,
    project_root: opts.root,
    data_dir: dataDir,
    ...(opts.allowedFiles && opts.allowedFiles.length > 0 ? { allowed_files: opts.allowedFiles } : {}),
  };

  const host = new flow.CliStationBrowserHost({
    ...opts.hostOptions,
    headed: mode === 'cli-headed',
    env: baseEnv,
    signal: opts.signal,
    onPrompt: (event) => {
      opts.err.write(flow.formatPromptBanner(event));
      opts.hostOptions?.onPrompt?.(event);
    },
  });

  const lease = await host.lease(request);
  const runEnv: Record<string, string | undefined> = {
    ...baseEnv,
    [flow.StationBrowserEnv]: JSON.stringify(lease.connection),
    [flow.StationHostModeEnv]: mode,
  };

  let promptQueue: Promise<unknown> = Promise.resolve();
  let lastAutoKey = '';
  let lastAutoAt = 0;

  const enqueuePrompt = (params: flow.BrowserPromptParams) => {
    if (opts.signal?.aborted) return;
    promptQueue = promptQueue
      .then(() => {
        if (opts.signal?.aborted) return;
        return host.surfacePrompt(params, request);
      })
      .catch(() => {});
  };

  const onStdoutLine = (line: string) => {
    if (opts.signal?.aborted) return;
    const explicit = flow.parsePromptEventLine(line);
    if (explicit) {
      enqueuePrompt(explicit);
      return;
    }
    if (mode !== 'cli-headless') return;
    const progress = flow.parseProgressLine(line);
    if (!progress) return;
    const kind = flow.detectInteractiveWaitKind(progress.message);
    if (!kind) return;
    const key = `${kind}:${progress.message}`;
    const now = Date.now();
    if (key === lastAutoKey && now - lastAutoAt < AutoPromptCooldownMs) return;
    lastAutoKey = key;
    lastAutoAt = now;
    enqueuePrompt({ kind, message: progress.message, capture: true });
  };

  try {
    // 取得租约期间若已取消，立即抛错进入 finally 释放租约并关闭宿主，不再启动插件。
    opts.signal?.throwIfAborted();
    return await flow.runStationOp(
      opts.root,
      opts.stationID,
      opts.opName,
      opts.params,
      (t) => opts.out.write(t),
      opts.signal,
      runEnv,
      opts.event,
      opts.scan ?? true,
      { onStdoutLine },
    );
  } finally {
    lease.dispose();
    // 仅在正常完成路径等待可选提示输出；取消时直接关闭浏览器，不被挂起的截屏阻塞。
    if (!opts.signal?.aborted) {
      await Promise.race([promptQueue.catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    }
    await host.close().catch(() => {});
  }
}
