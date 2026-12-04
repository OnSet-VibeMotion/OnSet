import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ProjectRead, ProjectReadResult } from '@onset/engine/studio';

interface Pending {
  id: number;
  key: string;
  input: ProjectRead;
  promise: Promise<ProjectReadResult>;
  resolve: (result: ProjectReadResult) => void;
}

function unavailable(message: string): ProjectReadResult {
  return {
    status: 503,
    headers: [['content-type', 'application/json']],
    body: JSON.stringify({ code: 'project_read_unavailable', message }),
  };
}

/** 一条读队列避免多个重扫描争用磁盘。同一项目同一请求只合并等待中的调用。 */
export class ProjectReads {
  private worker?: Worker;
  private seq = 0;
  private queue = new Map<string, Pending>();
  private running?: Pending;
  private timeout?: ReturnType<typeof setTimeout>;
  private closed = false;

  constructor(private readonly note: (kind: 'worker_exit' | 'long_read', path?: string) => void) {}

  read = (input: ProjectRead): Promise<ProjectReadResult> => {
    if (this.closed) return Promise.resolve(unavailable('客户端正在退出'));
    const key = JSON.stringify(input);
    const existing = this.queue.get(key);
    if (existing) return existing.promise;
    if (this.queue.size >= 24) return Promise.resolve(unavailable('后台正在读取项目，请稍后重试'));
    let resolve!: (result: ProjectReadResult) => void;
    const promise = new Promise<ProjectReadResult>((done) => {
      resolve = done;
    });
    this.queue.set(key, { id: ++this.seq, key, input, promise, resolve });
    this.next();
    return promise;
  };

  private next(): void {
    if (this.running || this.closed) return;
    const pending = this.queue.values().next().value;
    if (!pending) return;
    this.running = pending;
    try {
      const worker = this.worker ?? this.start();
      worker.postMessage({ id: pending.id, input: pending.input });
      this.timeout = setTimeout(() => {
        this.note('long_read', new URL(pending.input.url).pathname);
      }, 5000);
      this.timeout.unref();
    } catch {
      this.failed();
    }
  }

  private start(): Worker {
    const worker = new Worker(path.join(__dirname, 'projectReadWorker.js'));
    this.worker = worker;
    worker.on('message', ({ id, result }: { id: number; result?: ProjectReadResult }) => {
      if (worker !== this.worker || this.running?.id !== id) return;
      this.finish(result ?? unavailable('读取项目失败，请重试'));
      this.next();
    });
    const exited = () => {
      if (this.worker === worker) this.failed();
    };
    worker.on('error', exited);
    worker.on('exit', exited);
    worker.unref();
    return worker;
  }

  private finish(result: ProjectReadResult): void {
    clearTimeout(this.timeout);
    if (!this.running) return;
    this.queue.delete(this.running.key);
    this.running.resolve(result);
    this.running = undefined;
  }

  private failed(): void {
    this.note('worker_exit');
    this.reset('项目读取进程已结束，请重试');
  }

  private reset(message: string): void {
    this.finish(unavailable(message));
    for (const pending of this.queue.values()) pending.resolve(unavailable(message));
    this.queue.clear();
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
  }

  close(): void {
    this.closed = true;
    this.reset('客户端正在退出');
  }
}
