import fs from 'node:fs';
import path from 'node:path';
import { lockFile } from '../hyperframes/cli';
import { MissingError } from '../prereq';
import { abortReason, start } from '../procgroup';
import { findOptional } from '../toolpath';
import { windowsResourceRoot } from '../windowsruntime/breeze';

const VoiceDeadlineMs = 15 * 60 * 1000;
const BreezeQueueDeadlineMs = 5 * 60 * 1000;

/** 所有配音调用共用进程边界：不经 shell，取消时停止整棵进程树。 */
export async function runVoice(
  command: string,
  args: string[],
  env: Record<string, string>,
  signal?: AbortSignal,
  deadlineMs = VoiceDeadlineMs,
): Promise<string> {
  signal?.throwIfAborted();
  const file = findOptional(command, env);
  if (!file) throw new MissingError('配音工具 ' + command);
  const resources = process.platform === 'win32' && command === 'breeze-tts' ? windowsResourceRoot(env) : '';
  const release = resources ? await reserveBreeze(resources, signal) : undefined;
  const deadline = AbortSignal.timeout(deadlineMs);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    return await captureVoice(file, args, env, bounded);
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    if (deadline.aborted) throw new Error('配音调用超时，已停止本次合成：' + command, { cause: error });
    if (!(error instanceof VoiceProcessError)) throw error;
    const tail = error.diagnostic;
    throw new Error(`配音服务调用失败：${command}${tail ? '：' + tail : ''}`, { cause: error });
  } finally {
    release?.();
  }
}

async function reserveBreeze(resources: string, signal?: AbortSignal): Promise<() => void> {
  const directory = path.join(resources, 'tools', 'breeze');
  await fs.promises.mkdir(directory, { recursive: true });
  const deadline = AbortSignal.timeout(BreezeQueueDeadlineMs);
  try {
    return await lockFile(
      path.join(directory, 'synthesis.lock'),
      signal ? AbortSignal.any([signal, deadline]) : deadline,
    );
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    if (deadline.aborted) throw new Error('本机 Breeze 等待显卡超时，请等待当前配音完成后重试');
    throw error;
  }
}

class VoiceProcessError extends Error {
  constructor(
    readonly diagnostic: string,
    cause: unknown,
  ) {
    super('voice process failed', { cause });
  }
}

async function captureVoice(
  file: string,
  args: string[],
  env: Record<string, string>,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const started = await start(file, args, { env, signal, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let overflow = false;
  let tail = '';
  // ElevenLabs / 腾讯的音频在 JSON 里；允许长音频，但不给失控进程无限占用内存。
  started.child.stdout!.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes <= 128 * 1024 * 1024) chunks.push(chunk);
    else overflow = true;
  });
  started.child.stderr!.on('data', (chunk: Buffer) => {
    tail = (tail + chunk.toString('utf8')).slice(-4000);
  });
  try {
    await started.wait();
  } catch (error) {
    // 不把 provider 输出直接送回对话：部分 CLI 会在错误中回显认证信息。
    const diagnostic = tail
      .replace(/(?:Bearer\s+|(?:sk|ak)-)[\w.-]+/gi, '[redacted]')
      .replace(/((?:api[_-]?key|token|secret)\s*[:=]\s*)[^\s,]+/gi, '$1[redacted]');
    throw new VoiceProcessError(diagnostic.trim().split('\n').slice(-3).join(' '), error);
  }
  signal.throwIfAborted();
  if (overflow) throw new Error('配音服务返回内容超过 128 MB，请按完整段落分组合成');
  return Buffer.concat(chunks).toString('utf8');
}
