import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { ProjectRead, ProjectReadResult } from '@onset/engine/studio';

interface Pending {
  id: number;
  key: string;
  input: ProjectRead;
  promise: Promise<ProjectReadResult>;
  resolve: (result: ProjectReadResult) => void;
  expiry: ReturnType<typeof setTimeout>;
  expiresAt: number;
}

function errorResult(status: number, code: string, message: string): ProjectReadResult {
  return {
    status,
    headers: [['content-type', 'application/json']],
    body: JSON.stringify({ code, message }),
  };
}

function unavailable(message: string): ProjectReadResult {
  return errorResult(503, 'project_read_unavailable', message);
}

function timedOut(): ProjectReadResult {
  return errorResult(504, 'project_read_timeout', '读取项目超时，请重试');
}

const defaultTiming = { warnMs: 5_000, executionMs: 20_000, requestMs: 30_000 };
const maxWorkers = 2;

/** 一条读队列避免多个重扫描争用磁盘。同一项目同一请求只合并等待中的调用。 */
export class ProjectReads {
  private worker?: Worker;
  private retiring = new Set<Worker>();
  private seq = 0;
  private queue = new Map<string, Pending>();
  private running?: Pending;
  private warning?: ReturnType<typeof setTimeout>;
  private executionDeadline?: ReturnType<typeof setTimeout>;
  private executionEndsAt = 0;
  private closed = false;

  constructor(
    private readonly note: (kind: 'worker_exit' | 'long_read' | 'read_timeout', path?: string) => void,
    private readonly createWorker = () => new Worker(path.join(__dirname, 'projectReadWorker.js')),
    private readonly timing = defaultTiming,
  ) {}

  read = (input: ProjectRead): Promise<ProjectReadResult> => {
    if (this.closed) return Promise.resolve(unavailable('客户端正在退出'));
    if (this.retiring.size >= maxWorkers) return Promise.resolve(unavailable('后台读取线程正在恢复，请稍后重试'));
    const key = JSON.stringify(input);
    const existing = this.queue.get(key);
    if (existing) return existing.promise;
    if (this.queue.size >= 24) return Promise.resolve(unavailable('后台正在读取项目，请稍后重试'));
    let resolve!: (result: ProjectReadResult) => void;
    const promise = new Promise<ProjectReadResult>((done) => {
      resolve = done;
    });
    const pending: Pending = {
      id: ++this.seq,
      key,
      input,
      promise,
      resolve,
      expiry: setTimeout(() => this.expire(pending), this.timing.requestMs),
      expiresAt: performance.now() + this.timing.requestMs,
    };
    pending.expiry.unref();
    this.queue.set(key, pending);
    this.next();
    return promise;
  };

  private next(): void {
    if (this.running || this.closed || this.retiring.size >= maxWorkers) return;
    let pending = this.queue.values().next().value;
    while (pending && performance.now() >= pending.expiresAt) {
      this.settleTimeout(pending);
      pending = this.queue.values().next().value;
    }
    if (!pending) return;
    let worker: Worker;
    try {
      worker = this.worker ?? this.start();
    } catch {
      this.note('worker_exit');
      this.drain('后台读取线程无法启动，请重试');
      return;
    }
    this.running = pending;
    this.executionEndsAt = performance.now() + this.timing.executionMs;
    const running = pending;
    this.warning = setTimeout(() => {
      this.note('long_read', new URL(running.input.url).pathname);
    }, this.timing.warnMs);
    this.warning.unref();
    this.executionDeadline = setTimeout(() => this.expire(running), this.timing.executionMs);
    this.executionDeadline.unref();
    try {
      worker.postMessage({ id: pending.id, input: pending.input });
    } catch {
      this.workerFailed(worker);
    }
  }

  private start(): Worker {
    const worker = this.createWorker();
    this.worker = worker;
    worker.on('message', ({ id, result }: { id: number; result?: ProjectReadResult }) => {
      const pending = this.running;
      if (worker !== this.worker || pending?.id !== id) return;
      if (performance.now() >= Math.min(pending.expiresAt, this.executionEndsAt)) {
        this.expire(pending);
        return;
      }
      this.settle(pending, result ?? unavailable('读取项目失败，请重试'));
      this.next();
    });
    worker.on('error', () => this.workerFailed(worker));
    worker.on('exit', () => {
      if (this.retiring.delete(worker)) this.next();
      if (this.worker === worker) {
        this.worker = undefined;
        this.failRunning();
        this.next();
      }
    });
    worker.unref();
    return worker;
  }

  private settle(pending: Pending, result: ProjectReadResult): void {
    clearTimeout(pending.expiry);
    if (this.running === pending) {
      clearTimeout(this.warning);
      clearTimeout(this.executionDeadline);
      this.running = undefined;
    }
    this.queue.delete(pending.key);
    pending.resolve(result);
  }

  private expire(pending: Pending): void {
    if (this.queue.get(pending.key) !== pending) return;
    if (this.running === pending && this.worker) this.retire(this.worker);
    this.settleTimeout(pending);
    this.continueAfterFault();
  }

  private settleTimeout(pending: Pending): void {
    this.note('read_timeout', new URL(pending.input.url).pathname);
    this.settle(pending, timedOut());
  }

  private workerFailed(worker: Worker): void {
    if (this.worker !== worker) return;
    this.retire(worker);
    this.failRunning();
    this.continueAfterFault();
  }

  private failRunning(): void {
    this.note('worker_exit');
    if (this.running) this.settle(this.running, unavailable('后台读取线程已结束，请重试'));
  }

  private continueAfterFault(): void {
    if (this.retiring.size >= maxWorkers) this.drain('后台读取线程正在恢复，请稍后重试');
    this.next();
  }

  private retire(worker: Worker): void {
    this.worker = undefined;
    // 同步 I/O 可能使 terminate 等不到退出。给替代线程留一个位置，并限制未退出的线程总数。
    this.retiring.add(worker);
    void worker.terminate().catch(() => {
      // 退出事件确认线程离开后才能释放配额。
    });
  }

  private drain(message: string): void {
    for (const pending of this.queue.values()) this.settle(pending, unavailable(message));
  }

  close(): void {
    this.closed = true;
    this.drain('客户端正在退出');
    if (this.worker) this.retire(this.worker);
  }
}
