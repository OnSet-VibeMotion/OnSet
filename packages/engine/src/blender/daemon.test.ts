import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlenderDaemonClient, detectFastBridge } from './daemon';
import { BlenderDaemonSentinel, blenderDaemonPythonSource } from './daemon-script';
import type { BlenderDetection } from './detect';

const dirs: string[] = [];
const clients: BlenderDaemonClient[] = [];
const detection: BlenderDetection = {
  installed: true,
  executable: '/mock/blender',
  version: { major: 5, minor: 3, patch: 0, raw: '5.3.0' },
  supported: true,
  installHint: '',
};
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-blender-daemon-'));
  dirs.push(dir);
  return dir;
}
function mockSource(): string {
  return `const readline = require('node:readline');
process.on('SIGTERM', () => { if (!process.env.IGNORE_TERM) process.exit(0); });
console.log('unframed Blender chatter');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line);
  if (command.op === 'exec' && command.code === 'hang') return;
  if (command.op === 'exec' && command.code === 'crash') process.exit(7);
  if (command.op === 'quit') process.exit(0);
  const body = ${JSON.stringify(BlenderDaemonSentinel)} + JSON.stringify({
    id: command.id, ok: command.op !== 'exec' || command.code !== 'fail',
    data: { pid: process.pid, op: command.op, echo: command.code },
    ...(command.code === 'fail' ? { error: { message: 'script failed', type: 'ValueError' } } : {}),
  });
  if (command.op === 'scene_summary') {
    process.stdout.write(body.slice(0, 12));
    setTimeout(() => process.stdout.write(body.slice(12) + '\\n'), 5);
  } else process.stdout.write(body + '\\n');
});
`;
}
function fixture(overrides: Record<string, unknown> = {}): { client: BlenderDaemonClient; children: ChildProcess[] } {
  const root = tempDir();
  const mock = path.join(root, 'mock.cjs');
  fs.writeFileSync(mock, mockSource());
  const children: ChildProcess[] = [];
  const spawnFn = ((_file: string, args: readonly string[], options: object) => {
    const generated = args[args.indexOf('--python') + 1]!;
    expect(fs.readFileSync(generated, 'utf8')).toContain('def scene_summary');
    const child = spawn(process.execPath, [mock], options);
    children.push(child);
    return child;
  }) as typeof spawn;
  const client = new BlenderDaemonClient({
    detection,
    spawnFn,
    idleTimeoutMs: 5_000,
    requestTimeoutMs: 500,
    startupTimeoutMs: 1_000,
    killGraceMs: 30,
    tempRoot: root,
    ...overrides,
  });
  clients.push(client);
  return { client, children };
}
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.stop()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('warm Blender daemon protocol and lifecycle', () => {
  it('ships all bounded operations with deterministic sentinel framing', () => {
    const source = blenderDaemonPythonSource();
    for (const op of ['ping', 'exec', 'scene_summary', 'save_checkpoint', 'restore_checkpoint', 'quit']) {
      expect(source).toContain(op);
    }
    expect(source).toContain('sort_keys=True');
    expect(source).toContain('flush=True');
  });

  it('reuses one process, ignores chatter, handles split frames, and stops cleanly', async () => {
    const { client, children } = fixture();
    const started = await client.start();
    expect(started).toMatchObject({ ok: true, available: true, executable: '/mock/blender' });
    const first = await client.request<{ pid: number; echo: string }>({ op: 'exec', code: 'bpy.context.scene' });
    const second = await client.ping();
    const summary = await client.request('scene_summary');
    expect(first.available && first.data?.pid).toBe(started.available && started.pid);
    expect(second.available && second.data).toMatchObject({ op: 'ping' });
    expect(summary.available && summary.data).toMatchObject({ op: 'scene_summary' });
    expect(children).toHaveLength(1);
    expect(client.running).toBe(true);
    await client.stop();
    expect(client.running).toBe(false);
    expect(children[0]?.exitCode === 0 || children[0]?.signalCode === 'SIGTERM').toBe(true);
  });

  it('returns structured Python errors without killing the warm process', async () => {
    const { client } = fixture();
    const failed = await client.request({ op: 'exec', code: 'fail' });
    expect(failed).toMatchObject({
      ok: false,
      available: true,
      error: { message: 'script failed', type: 'ValueError' },
    });
    expect(client.running).toBe(true);
    expect((await client.ping()).ok).toBe(true);
  });

  it('times out hung requests, terminates the process, and can start a fresh one', async () => {
    const { client, children } = fixture({ idleTimeoutMs: 15 });
    await client.start();
    await expect(client.request({ op: 'exec', code: 'hang' }, { timeoutMs: 30 })).rejects.toThrow('timed out');
    await vi.waitFor(() => expect(client.running).toBe(false));
    const again = await client.ping();
    expect(again).toMatchObject({ ok: true, available: true });
    expect(children).toHaveLength(2);
  });

  it('rejects pending calls on crashes and recovers on the next request', async () => {
    const { client, children } = fixture();
    await client.start();
    await expect(client.request({ op: 'exec', code: 'crash' })).rejects.toThrow('code=7');
    expect(client.running).toBe(false);
    expect((await client.ping()).ok).toBe(true);
    expect(children).toHaveLength(2);
  });

  it('escalates SIGTERM to SIGKILL and auto-shuts down after idle', async () => {
    const ignored = fixture({ env: { ...process.env, IGNORE_TERM: '1' } });
    await ignored.client.start();
    await ignored.client.stop();
    expect(ignored.children[0]?.signalCode).toBe('SIGKILL');
    const idle = fixture({ idleTimeoutMs: 35 });
    await idle.client.start();
    await vi.waitFor(() => expect(idle.client.running).toBe(false));
  });

  it('returns a clean unavailable result and optional fast-bridge metadata', async () => {
    const spawnFn = vi.fn();
    const client = new BlenderDaemonClient({
      detection: {
        installed: false,
        executable: null,
        version: null,
        supported: false,
        installHint: 'install Blender',
      },
      spawnFn: spawnFn as unknown as typeof spawn,
      lookPathFn: (name) => {
        if (name === 'rust-blender-mcp') return '/tools/rust-blender-mcp';
        throw new Error('missing');
      },
    });
    clients.push(client);
    await expect(client.start()).resolves.toMatchObject({ ok: true, available: false, reason: 'install Blender' });
    await expect(client.ping()).resolves.toMatchObject({ ok: true, available: false });
    expect(client.capabilities.fastBridge).toEqual({
      available: true,
      package: 'rust-blender-mcp',
      executable: '/tools/rust-blender-mcp',
    });
    expect(spawnFn).not.toHaveBeenCalled();
    expect(
      detectFastBridge({ PATH: '' }, () => {
        throw new Error('missing');
      }),
    ).toEqual({ available: false, package: null, executable: null });
  });
});
