/**
 * Antigravity CLI（`agy` + Nano Banana 3）非交互式语义分层与深度图生图后端。
 *
 * 特性：
 * - 跨平台解析 AGY_BIN 或 PATH 中的 agy；
 * - 遵循 OnSet 权限契约：安全模式下使用 `--mode accept-edits --settings ...`，仅在 `unsafe: true` 时透传 `--dangerously-skip-permissions`；
 * - Windows 超长提示词自动走 `windowsPromptInput`（`--input-format stream-json` 经 stdin 传入并关闭写端）；
 * - 每次调用拷贝参考图到独立临时工作区，退出后无条件清理；
 * - 确定性定位 agy JSON 输出与 brain 目录下的生成图像并原子落盘，清理旧后缀残留；
 * - 内置透明通道质检（拒绝全不透明 cutout）与 503/容量抖动指数退避重试。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { analyzePngAlpha, convertImageToPngRgba, newToolchain, type PngAlphaReport } from '../mediaprobe';
import { start } from '../procgroup';
import { agySettings, windowsPromptInput } from '../tools';
import {
  buildAgyInstruction,
  ImageExts,
  locateAgyArtifact,
  parseAgyJsonOutput,
  resolveAgyBinary,
  resolveAgyBrainDir,
} from './agy_parse';
import type {
  LayerImageProvider,
  LayerImageRequest,
  LayerImageResult,
  ProviderAvailability,
  ProviderRunOptions,
} from './types';

export { buildAgyInstruction, locateAgyArtifact, parseAgyJsonOutput, resolveAgyBinary, resolveAgyBrainDir };

export interface AgyExecInput {
  binary: string;
  args: string[];
  stdin?: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AgyExecOutput {
  code: number;
  stdout: string;
  stderr: string;
}

export type AgyExecFn = (input: AgyExecInput) => Promise<AgyExecOutput>;

export interface AgyProviderConfig {
  exec?: AgyExecFn;
}

const DefaultRetries = 3;
const DefaultRetryBaseDelayMs = 1500;
const DefaultTimeoutMs = 180_000;
const MinTransparentRatio = 0.01;
const MinOpaqueRatio = 0.002;
const TransientErrorRe =
  /\b(503|429|502|504)\b|resource_exhausted|capacity|overloaded|temporarily unavailable|rate limit|econnreset|etimedout|socket hang up/i;

/** 构造 agy 子进程参数（遵循安全模式权限约束与 Windows 长提示词 stdin 回退）。 */
export function buildAgyCommandSpec(
  binary: string,
  instruction: string,
  unsafe: boolean,
  platform: NodeJS.Platform = process.platform,
): { args: string[]; stdin: string } {
  const modeArgs = unsafe
    ? ['--dangerously-skip-permissions']
    : ['--mode', 'accept-edits', '--settings', agySettings({ commands: [] })];
  const baseArgv = [binary, ...modeArgs, '-p', instruction, '--output-format', 'json'];
  const adapted = windowsPromptInput('agy', baseArgv, instruction, platform);
  return { args: adapted.argv.slice(1), stdin: adapted.stdin };
}

function defaultExecAgy(input: AgyExecInput): Promise<AgyExecOutput> {
  return new Promise<AgyExecOutput>((resolve, reject) => {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort(input.signal?.reason ?? new Error('agy 调用已取消'));
    if (input.signal) {
      if (input.signal.aborted) {
        reject(input.signal.reason ?? new Error('agy 调用已取消'));
        return;
      }
      input.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(
      () => controller.abort(new Error(`agy 生成超时（>${input.timeoutMs}ms）`)),
      input.timeoutMs,
    );
    const hasStdin = Boolean(input.stdin && input.stdin.length > 0);

    start(
      input.binary,
      input.args,
      {
        cwd: input.cwd,
        env: input.env,
        stdio: [hasStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        signal: controller.signal,
      },
      500,
    )
      .then((started) => {
        if (hasStdin && started.child.stdin) {
          started.child.stdin.on('error', () => {});
          started.child.stdin.end(input.stdin);
        }
        let stdout = '';
        let stderr = '';
        started.child.stdout?.setEncoding('utf8');
        started.child.stderr?.setEncoding('utf8');
        started.child.stdout?.on('data', (chunk: string) => {
          stdout += chunk;
        });
        started.child.stderr?.on('data', (chunk: string) => {
          stderr += chunk;
        });
        started.child.once('close', (code) => {
          clearTimeout(timer);
          input.signal?.removeEventListener('abort', onParentAbort);
          resolve({ code: code ?? (controller.signal.aborted ? 130 : 1), stdout, stderr });
        });
        started.child.once('error', (err) => {
          clearTimeout(timer);
          input.signal?.removeEventListener('abort', onParentAbort);
          reject(err);
        });
      })
      .catch((err) => {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onParentAbort);
        reject(err);
      });
  });
}

async function inspectGeneratedAlpha(
  file: string,
  env: Record<string, string>,
  signal?: AbortSignal,
): Promise<PngAlphaReport> {
  const buf = fs.readFileSync(file);
  if (path.extname(file).toLowerCase() === '.png') {
    try {
      return analyzePngAlpha(buf, 16);
    } catch {
      // 非 8-bit 或交错 PNG 回退 FFmpeg 解码
    }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-alpha-check-'));
  try {
    const normalized = path.join(tmpDir, 'norm.png');
    await convertImageToPngRgba(newToolchain(env), file, normalized, { signal });
    return analyzePngAlpha(fs.readFileSync(normalized), 16);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('重试等待已取消'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

/** 创建基于 `agy`（Nano Banana 3）的语义分层生图 Provider。 */
export function createAgyLayerProvider(config: AgyProviderConfig = {}): LayerImageProvider {
  const execAgy = config.exec ?? defaultExecAgy;

  return {
    name: 'agy',

    checkAvailable(env: Record<string, string>): ProviderAvailability {
      try {
        return { ok: true, binary: resolveAgyBinary(env) };
      } catch (err) {
        return {
          ok: false,
          reason: err instanceof Error ? err.message : '未找到 agy 命令（可安装 Antigravity CLI 或设置 AGY_BIN）',
        };
      }
    },

    async generateImage(req: LayerImageRequest, opts: ProviderRunOptions): Promise<LayerImageResult> {
      const binary = resolveAgyBinary(opts.env);
      const brainDir = resolveAgyBrainDir(opts.env);
      const maxAttempts = Math.max(1, Math.trunc(opts.retries ?? DefaultRetries));
      const baseDelayMs = Math.max(0, opts.retryBaseDelayMs ?? DefaultRetryBaseDelayMs);
      const timeoutMs = Math.max(5_000, opts.timeoutMs ?? DefaultTimeoutMs);
      const rawDir = path.join(req.outDir, 'layers', 'raw');
      fs.mkdirSync(rawDir, { recursive: true });

      const startedAt = Date.now();
      let lastError: Error | null = null;
      let retryAlphaReminder = false;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        opts.signal?.throwIfAborted();
        const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-agy-layer-'));
        const refsDir = path.join(workDir, 'refs');
        fs.mkdirSync(refsDir, { recursive: true });
        try {
          const stagedRefs = req.referencePaths.map((src, idx) => {
            const dst = path.join(refsDir, `ref-${idx}${path.extname(src) || '.png'}`);
            fs.copyFileSync(src, dst);
            return dst;
          });

          const imageName = `${req.name}_${attempt}`;
          const instruction = buildAgyInstruction(req, imageName, stagedRefs, retryAlphaReminder);
          const spec = buildAgyCommandSpec(binary, instruction, Boolean(opts.unsafe));
          const runRes = await execAgy({
            binary,
            args: spec.args,
            stdin: spec.stdin || undefined,
            cwd: workDir,
            env: opts.env,
            timeoutMs,
            signal: opts.signal,
          });

          const combinedOut = `${runRes.stdout}\n${runRes.stderr}`;
          if (runRes.code !== 0) {
            const err = new Error(
              `agy 执行失败（exit=${runRes.code}）：${(runRes.stderr || runRes.stdout).trim().slice(0, 400)}`,
            );
            if (TransientErrorRe.test(combinedOut) && attempt < maxAttempts) {
              lastError = err;
              await sleep(baseDelayMs * Math.pow(2, attempt - 1), opts.signal);
              continue;
            }
            throw err;
          }

          const parsed = parseAgyJsonOutput(runRes.stdout);
          const artifact = locateAgyArtifact(parsed, imageName, brainDir, workDir, refsDir);
          if (!artifact) {
            const err = new Error(
              `agy 未产出可定位的图像文件（layer=${req.name}, conversation=${parsed.conversationId ?? 'unknown'}）`,
            );
            if (attempt < maxAttempts) {
              lastError = err;
              await sleep(baseDelayMs * Math.pow(2, attempt - 1), opts.signal);
              continue;
            }
            throw err;
          }

          let alphaReport: PngAlphaReport | undefined;
          if (req.transparent) {
            alphaReport = await inspectGeneratedAlpha(artifact, opts.env, opts.signal);
            const hasValidAlpha =
              alphaReport.transparentRatio >= MinTransparentRatio && alphaReport.opaqueRatio >= MinOpaqueRatio;
            if (!hasValidAlpha) {
              const err = new Error(
                `图层 "${req.name}" 要求透明通道，但产物缺少有效透明像素` +
                  `（transparentRatio=${alphaReport.transparentRatio.toFixed(4)}, opaqueRatio=${alphaReport.opaqueRatio.toFixed(4)}）`,
              );
              if (attempt < maxAttempts) {
                lastError = err;
                retryAlphaReminder = true;
                await sleep(baseDelayMs * Math.pow(2, attempt - 1), opts.signal);
                continue;
              }
              throw err;
            }
          }

          const ext = path.extname(artifact).toLowerCase() || '.png';
          const rawPath = path.join(rawDir, `${req.name}${ext}`);
          const promptPath = path.join(rawDir, `${req.name}.prompt.txt`);
          const resultPath = path.join(rawDir, `${req.name}.result.json`);
          atomicWrite(rawPath, fs.readFileSync(artifact));
          atomicWrite(promptPath, req.prompt + '\n');
          atomicWrite(
            resultPath,
            marshalIndent(
              {
                name: req.name,
                kind: req.kind,
                provider: 'agy',
                aspect_ratio: req.aspectRatio,
                transparent: req.transparent,
                attempts: attempt,
                conversation_id: parsed.conversationId ?? null,
                raw_path: rawPath,
                ...(alphaReport ? { alpha: alphaReport } : {}),
              },
              '  ',
              false,
            ) + '\n',
          );
          // 清理同图层名的旧格式残留（例如先生成 .png，后续 --only 产出 .webp 时避免 align 读到旧图）
          for (const otherExt of ImageExts) {
            if (otherExt !== ext) fs.rmSync(path.join(rawDir, `${req.name}${otherExt}`), { force: true });
          }

          return {
            name: req.name,
            kind: req.kind,
            rawPath,
            promptPath,
            resultPath,
            attempts: attempt,
            durationMs: Date.now() - startedAt,
            alpha: alphaReport,
          };
        } finally {
          fs.rmSync(workDir, { recursive: true, force: true });
        }
      }

      throw lastError ?? new Error(`图层 "${req.name}" 生成失败`);
    },
  };
}
