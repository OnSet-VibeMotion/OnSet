import { parentPort } from 'node:worker_threads';
import {
  installCachedProjectSkills,
  type ProjectPreparation,
  type ProjectRead,
  prepareProject,
  runProjectRead,
} from '@onset/engine/studio';

const port = parentPort;
if (port) {
  port.on('message', async ({ id, input }: { id: number; input: ProjectRead }) => {
    try {
      port.postMessage({ id, result: await runProjectRead(input) });
    } catch {
      // Worker 的报错可能带路径或用户内容，主进程和诊断只记录固定分类。
      port.postMessage({ id });
    }
  });
} else if (process.send) {
  const cancel = new AbortController();
  process.once('disconnect', () => cancel.abort());
  process.once('message', async (input: { prepare: ProjectPreparation } | { skills: string }) => {
    try {
      if ('prepare' in input) process.send?.({ result: prepareProject(input.prepare) });
      else {
        await installCachedProjectSkills(cancel.signal, input.skills, (progress) => process.send?.({ progress }));
        process.send?.({ done: true });
      }
    } catch (error) {
      if (process.connected) process.send?.({ error: (error as Error).message });
    } finally {
      if (process.connected) process.disconnect?.();
    }
  });
}
