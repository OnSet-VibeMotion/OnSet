import { EventEmitter } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectReads } from './projectReads';

const input = (route: string) => ({ url: `onset://app/api/${route}` });
const ok = { status: 200, headers: [], body: '{}' };

class TestWorker extends EventEmitter {
  postMessage = vi.fn();
  unref = vi.fn();
  terminate = vi.fn(() => new Promise<number>(() => {}));

  reply(index = 0): void {
    const [{ id }] = this.postMessage.mock.calls[index];
    this.emit('message', { id, result: ok });
  }
}

function queue(requestMs = 30_000) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const note = vi.fn();
  const workers: TestWorker[] = [];
  const reads = new ProjectReads(
    note,
    () => {
      const worker = new TestWorker();
      workers.push(worker);
      return worker as unknown as Worker;
    },
    { warnMs: 5_000, executionMs: 20_000, requestMs },
  );
  return { reads, workers, note };
}

afterEach(() => vi.useRealTimers());

describe('ProjectReads', () => {
  it('retires a stuck worker, dispatches queued reads and ignores late results from the old worker', async () => {
    const { reads, workers, note } = queue();
    const stalled = reads.read(input('scenes'));
    expect(reads.read(input('scenes'))).toBe(stalled);
    const healthy = reads.read(input('state'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(note).toHaveBeenCalledWith('long_read', '/api/scenes');
    expect(workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000);
    const failed = await stalled;
    expect(failed.status).toBe(504);
    expect(JSON.parse(failed.body).code).toBe('project_read_timeout');
    expect(note).toHaveBeenCalledWith('read_timeout', '/api/scenes');
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(workers[1].postMessage).toHaveBeenCalledWith({ id: 2, input: input('state') });
    const completed = vi.fn();
    void healthy.then(completed);
    workers[0].emit('message', { id: 2, result: ok });
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    workers[1].reply();
    expect(await healthy).toEqual(ok);
    reads.close();
  });

  it('charges queue wait against each request deadline', async () => {
    const { reads, workers } = queue();
    const first = reads.read(input('scenes'));
    const second = reads.read(input('state'));
    const third = reads.read(input('tree'));
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await first).status).toBe(504);
    workers[0].emit('exit', 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await second).status).toBe(504);
    expect((await third).status).toBe(504);
    expect(workers).toHaveLength(2);
    expect(workers.flatMap((worker) => worker.postMessage.mock.calls)).toHaveLength(2);
    reads.close();
  });

  it('fails fast at the retiring worker limit and recovers when a worker actually exits', async () => {
    const { reads, workers } = queue(60_000);
    const first = reads.read(input('scenes'));
    const second = reads.read(input('state'));
    const third = reads.read(input('tree'));
    await vi.advanceTimersByTimeAsync(40_000);
    expect((await first).status).toBe(504);
    expect((await second).status).toBe(504);
    expect((await third).status).toBe(503);
    expect((await reads.read(input('projects'))).status).toBe(503);
    expect(workers).toHaveLength(2);
    workers[0].emit('exit', 1);
    const recent = reads.read(input('projects'));
    workers[2].reply();
    expect(await recent).toEqual(ok);
    reads.close();
  });

  it('keeps the queue on worker exit and settles all remaining callers on close', async () => {
    const { reads, workers, note } = queue();
    const first = reads.read(input('scenes'));
    const second = reads.read(input('state'));
    workers[0].emit('exit', 1);
    expect((await first).status).toBe(503);
    expect(note).toHaveBeenCalledWith('worker_exit');
    workers[1].reply();
    expect(await second).toEqual(ok);
    const third = reads.read(input('tree'));
    const fourth = reads.read(input('projects'));
    reads.close();
    expect((await third).status).toBe(503);
    expect((await fourth).status).toBe(503);
    expect((await reads.read(input('projects'))).status).toBe(503);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles a worker error and a rejected termination without losing the queued read', async () => {
    const { reads, workers, note } = queue();
    const first = reads.read(input('scenes'));
    const second = reads.read(input('state'));
    workers[0].terminate.mockRejectedValueOnce(new Error('termination failed'));
    workers[0].emit('error', new Error('reader failed'));
    workers[0].emit('exit', 1);
    expect((await first).status).toBe(503);
    expect(note).toHaveBeenCalledExactlyOnceWith('worker_exit');
    workers[1].reply();
    expect(await second).toEqual(ok);
    reads.close();
  });

  it('recovers from a real worker blocked in Atomics.wait', async () => {
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const reads = new ProjectReads(
      vi.fn(),
      () => {
        const worker = new Worker(
          `const {parentPort} = require('node:worker_threads');
          parentPort.on('message', ({id, input}) => {
            if (input.url.endsWith('/scenes')) {
              parentPort.postMessage({waiting: true});
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
            } else parentPort.postMessage({id, result: {status: 200, headers: [], body: '{}'}});
          });`,
          { eval: true },
        );
        worker.on('message', (message) => {
          if (message.waiting) entered();
        });
        return worker;
      },
      { warnMs: 200, executionMs: 1_000, requestMs: 4_000 },
    );
    try {
      const stalled = reads.read(input('scenes'));
      const healthy = reads.read(input('state'));
      await waiting;
      expect((await stalled).status).toBe(504);
      expect(await healthy).toEqual(ok);
    } finally {
      reads.close();
    }
  });
});
