/**
 * 可插拔语义分层生图 Provider 接口、注册表与有界并发编排器。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createAgyLayerProvider } from './agy_provider';
import { buildDepthPrompt, buildLayerPrompt, layerNeedsTransparency, loadLayerPlan } from './plan';
import type {
  GenerateLayersOptions,
  GenerateLayersResult,
  LayerImageProvider,
  LayerImageRequest,
  LayerImageResult,
  LayerPlan,
  PlannedLayerJob,
} from './types';

const providers = new Map<string, LayerImageProvider>();

/** 注册自定义分层生图后端（默认已注册 agy）。 */
export function registerLayerImageProvider(provider: LayerImageProvider): void {
  providers.set(provider.name, provider);
}

/** 按名称解析分层生图后端。 */
export function getLayerImageProvider(name = 'agy'): LayerImageProvider {
  if (!providers.has('agy')) {
    providers.set('agy', createAgyLayerProvider());
  }
  const found = providers.get(name);
  if (!found) {
    throw new Error(`未知的分层生图后端 "${name}"（可用：${[...providers.keys()].join(', ')}）`);
  }
  return found;
}

function resolveReferencePaths(outDir: string, refs?: readonly string[]): string[] {
  const sourcePath = path.join(outDir, 'source.png');
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`找不到预处理源图：${sourcePath}（请先运行 onset layer prepare）`);
  }
  const result: string[] = [sourcePath];
  const seen = new Set<string>([path.resolve(sourcePath)]);
  for (const rel of refs ?? []) {
    const abs = path.resolve(outDir, rel);
    const check = path.relative(outDir, abs);
    if (check === '' || check === '..' || check.startsWith('..' + path.sep) || path.isAbsolute(check)) {
      throw new Error(`参考图路径逃出工作目录：${rel}`);
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`找不到参考图文件：${rel}`);
    }
    if (!seen.has(abs)) {
      seen.add(abs);
      result.push(abs);
    }
  }
  return result;
}

/** 构造本次需要执行的图层 + 可选深度图作业清单（支持 --only 选择性重跑）。 */
export function buildGenerationJobs(outDir: string, plan: LayerPlan, only?: readonly string[]): PlannedLayerJob[] {
  const absOut = path.resolve(outDir);
  const allJobs: PlannedLayerJob[] = plan.layers.map((layer) => ({
    name: layer.name,
    kind: layer.kind,
    aspectRatio: layer.ratio ?? plan.ratio,
    transparent: layerNeedsTransparency(layer),
    referencePaths: resolveReferencePaths(absOut, layer.refs),
    prompt: buildLayerPrompt(plan, layer),
  }));

  if (plan.depth !== false) {
    allJobs.push({
      name: 'depth',
      kind: 'depth',
      aspectRatio: plan.ratio,
      transparent: false,
      referencePaths: resolveReferencePaths(absOut),
      prompt: buildDepthPrompt(plan),
    });
  }

  if (!only || only.length === 0) return allJobs;

  const wanted = new Set(only.map((s) => s.trim()).filter(Boolean));
  const known = new Set(allJobs.map((j) => j.name));
  const unknown = [...wanted].filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`--only 包含未在 plan.json 中定义的图层：${unknown.join(', ')}（可选：${[...known].join(', ')}）`);
  }
  return allJobs.filter((j) => wanted.has(j.name));
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal | undefined,
  worker: (item: T, index: number) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: Error }>> {
  const results: Array<{ ok: true; value: R } | { ok: false; error: Error }> = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      if (signal?.aborted) return;
      const idx = cursor++;
      if (idx >= items.length) return;
      try {
        const value = await worker(items[idx]!, idx);
        results[idx] = { ok: true, value };
      } catch (err) {
        results[idx] = { ok: false, error: err instanceof Error ? err : new Error(String(err)) };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 并行生成各语义图层与可选深度图（默认并发 4，支持 --only 与 --dry-run）。
 */
export async function generateLayers(outDir: string, opts: GenerateLayersOptions = {}): Promise<GenerateLayersResult> {
  const absOut = path.resolve(outDir);
  const plan = loadLayerPlan(absOut);
  const jobs = buildGenerationJobs(absOut, plan, opts.only);
  const provider =
    typeof opts.provider === 'object' && opts.provider !== null
      ? opts.provider
      : getLayerImageProvider(opts.provider ?? 'agy');

  if (opts.dryRun) {
    return { outDir: absOut, provider: provider.name, dryRun: true, jobs, results: [] };
  }

  const env = opts.env ?? (process.env as Record<string, string>);
  const avail = provider.checkAvailable(env);
  if (!avail.ok) {
    throw new Error(avail.reason || `生图后端 "${provider.name}" 不可用`);
  }

  const concurrency = Math.max(1, Math.min(8, Math.trunc(opts.concurrency ?? 4)));
  const settled = await runWithConcurrency(jobs, concurrency, opts.signal, async (job) => {
    const req: LayerImageRequest = {
      name: job.name,
      kind: job.kind,
      prompt: job.prompt,
      aspectRatio: job.aspectRatio,
      transparent: job.transparent,
      referencePaths: job.referencePaths,
      outDir: absOut,
    };
    return provider.generateImage(req, {
      env,
      retries: opts.retries,
      retryBaseDelayMs: opts.retryBaseDelayMs,
      signal: opts.signal,
    });
  });

  opts.signal?.throwIfAborted();
  const results: LayerImageResult[] = [];
  const failures: string[] = [];
  for (let i = 0; i < settled.length; i++) {
    const item = settled[i];
    if (!item) continue;
    if (item.ok) results.push(item.value);
    else failures.push(`${jobs[i]!.name}: ${item.error.message}`);
  }
  if (failures.length > 0) {
    throw new Error(`部分图层生成失败（${failures.length}/${jobs.length}）：\n  - ${failures.join('\n  - ')}`);
  }

  return { outDir: absOut, provider: provider.name, dryRun: false, jobs, results };
}
