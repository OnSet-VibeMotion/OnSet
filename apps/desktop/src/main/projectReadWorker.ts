import { parentPort, workerData } from 'node:worker_threads';
import {
  installCachedProjectSkills,
  type ProjectPreparation,
  type ProjectRead,
  prepareProject,
  runProjectRead,
} from '@onset/engine/studio';

const port = parentPort;
if (workerData?.prepare && port) {
  port.postMessage(prepareProject(workerData.prepare as ProjectPreparation));
} else if (typeof workerData?.skills === 'string' && port) {
  const cancel = new AbortController();
  port.once('message', () => cancel.abort());
  void installCachedProjectSkills(cancel.signal, workerData.skills, (progress) => port.postMessage({ progress }))
    .then(
      () => port.postMessage({ done: true }),
      (error: Error) => port.postMessage({ error: error.message }),
    )
    .finally(() => port.close());
} else
  port?.on('message', async ({ id, input }: { id: number; input: ProjectRead }) => {
    try {
      port.postMessage({ id, result: await runProjectRead(input) });
    } catch {
      // Worker 的报错可能带路径或用户内容，主进程和诊断只记录固定分类。
      port.postMessage({ id });
    }
  });
