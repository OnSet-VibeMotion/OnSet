import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { reserveBreezeGPU } from './breeze_queue';

it.runIf(process.platform === 'win32')(
  'cancels queued work and recovers when a different GPU owner process dies',
  async () => {
    const endpoint = '\\\\.\\pipe\\onset-breeze-test-' + randomUUID();
    const child = spawn(
      process.execPath,
      [
        '-e',
        `require('node:net').createServer().listen(${JSON.stringify(endpoint)},()=>process.stdout.write('ready'))`,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    const exited = once(child, 'exit');
    try {
      await once(child.stdout!, 'data', { signal: AbortSignal.timeout(3000) });
      const waiting = new AbortController();
      let entered = false;
      const queued = reserveBreezeGPU(waiting.signal, endpoint).then((release) => {
        entered = true;
        release();
      });
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(entered).toBe(false);
      const rejected = expect(queued).rejects.toThrow('cancelled');
      waiting.abort(new Error('cancelled'));
      await rejected;
    } finally {
      child.kill();
      await exited;
    }
    const release = await reserveBreezeGPU(AbortSignal.timeout(3000), endpoint);
    release();
  },
);
