import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { PreparationResult, ProjectPreparation, SkillInstaller } from '@onset/engine/studio';

const unavailable: PreparationResult = {
  ok: false,
  status: 503,
  code: 'project_create_unavailable',
  message: '项目文件准备线程不可用，请稍后重试',
};

export class ProjectPreparationWorker {
  private worker?: Worker;
  private readonly skillWorkers = new Map<string, Worker>();
  private closing = false;

  run = (prepare: ProjectPreparation): Promise<PreparationResult> => {
    if (this.worker || this.closing) return Promise.resolve(unavailable);
    let worker: Worker;
    try {
      worker = new Worker(path.join(__dirname, 'projectReadWorker.js'), { workerData: { prepare } });
    } catch {
      return Promise.resolve(unavailable);
    }
    this.worker = worker;
    return new Promise((resolve) => {
      let result: PreparationResult = unavailable;
      worker.once('message', (reply: PreparationResult) => {
        result = reply;
      });
      worker.once('error', () => {
        result = unavailable;
      });
      worker.once('exit', (code) => {
        this.worker = undefined;
        resolve(code === 0 ? result : unavailable);
      });
      worker.unref();
    });
  };

  installSkills: SkillInstaller = (signal, directory, report) => {
    if (process.env.ONSET_STUDIO_SKIP_SKILL_INSTALL === '1') return Promise.resolve();
    if (this.closing || this.skillWorkers.has(directory) || this.skillWorkers.size >= 2)
      return Promise.reject(new Error('后台正在安装项目技能，请稍后重试'));
    signal.throwIfAborted();
    const worker = new Worker(path.join(__dirname, 'projectReadWorker.js'), { workerData: { skills: directory } });
    this.skillWorkers.set(directory, worker);
    return new Promise((resolve, reject) => {
      let done = false;
      let detail = '项目技能安装线程已退出';
      const abort = () => {
        worker.postMessage('cancel');
        reject(new Error('项目技能安装超时，请稍后重试'));
      };
      worker.on('message', (reply: { progress?: Parameters<typeof report>[0]; done?: boolean; error?: string }) => {
        if (reply.progress && !signal.aborted) report(reply.progress);
        if (reply.error) detail = reply.error;
        done = reply.done === true;
      });
      worker.once('error', () => {});
      worker.once('exit', (code) => {
        signal.removeEventListener('abort', abort);
        this.skillWorkers.delete(directory);
        if (done && code === 0) resolve();
        else reject(new Error(detail));
      });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      worker.unref();
    });
  };

  close(): void {
    this.closing = true;
    void this.worker?.terminate().catch(() => {});
    for (const worker of this.skillWorkers.values()) worker.postMessage('cancel');
  }
}
