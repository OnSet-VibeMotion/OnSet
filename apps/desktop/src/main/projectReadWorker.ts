import { parentPort } from 'node:worker_threads';
import { type ProjectRead, runProjectRead } from '@onset/engine/studio';

const port = parentPort;
port?.on('message', async ({ id, input }: { id: number; input: ProjectRead }) => {
  try {
    port.postMessage({ id, result: await runProjectRead(input) });
  } catch {
    // Worker 的报错可能带路径或用户内容，主进程和诊断只记录固定分类。
    port.postMessage({ id });
  }
});
