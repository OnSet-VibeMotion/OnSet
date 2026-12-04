import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import { setTimeout as pause } from 'node:timers/promises';
import { abortReason } from '../procgroup';

const waitMs = 5 * 60 * 1000;

function userEndpoint(): string {
  const owner = crypto.createHash('sha256').update(os.userInfo().username.toLowerCase()).digest('hex').slice(0, 16);
  return '\\\\.\\pipe\\onset-breeze-gpu-' + owner;
}

/** Windows 由内核释放已退出进程的命名管道。同一用户的项目和客户端共用一个本机 GPU 名额。 */
export async function reserveBreezeGPU(signal?: AbortSignal, endpoint = userEndpoint()): Promise<() => void> {
  const deadline = AbortSignal.timeout(waitMs);
  const waiting = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    for (;;) {
      waiting.throwIfAborted();
      const server = net.createServer((socket) => socket.destroy());
      try {
        await new Promise<void>((resolve, reject) => {
          const fail = (error: Error) => reject(error);
          server.once('error', fail);
          server.listen(endpoint, () => {
            server.removeListener('error', fail);
            resolve();
          });
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
        await pause(250, undefined, { signal: waiting });
        continue;
      }
      if (waiting.aborted) {
        server.close();
        waiting.throwIfAborted();
      }
      return () => server.close();
    }
  } catch (error) {
    if (signal?.aborted) throw abortReason(signal);
    if (deadline.aborted) throw new Error('本机 Breeze 等待显卡超时，请等待当前配音完成后重试');
    throw error;
  }
}
