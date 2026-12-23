import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePngRgb } from '../mediaprobe';
import { type StaticSceneServer, startSceneStaticServer } from './cdp_client';
import { withSceneSession } from './cdp_session';
import { probeLookdevSession } from './lookdev-probe';
import type { CDPTransport } from './types';

vi.hoisted(() => vi.resetModules());
vi.mock('./cdp_client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cdp_client')>();
  return { ...actual, startSceneStaticServer: vi.fn(actual.startSceneStaticServer) };
});

const tempDirs: string[] = [];
afterEach(() => {
  vi.mocked(startSceneStaticServer).mockClear();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeSceneDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-cdp-session-'));
  tempDirs.push(dir);
  fs.writeFileSync(path.join(dir, 'index.html'), '<html><body></body></html>', 'utf8');
  return dir;
}

function makeMockTransport(opts: {
  readyValue?: Record<string, unknown>;
  sampleValue?: unknown;
  screenshot?: Buffer;
  emitExceptionOnNavigate?: boolean;
  emitExceptionOnCapture?: boolean;
  emitConsoleOnNavigate?: boolean;
  emitConsoleErrorOnNavigate?: boolean;
}) {
  const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
  const closeSpy = vi.fn(async () => {});
  const evaluateExpressions: string[] = [];
  const transport: CDPTransport = {
    async send(method, params, sessionId) {
      if (method === 'Target.createTarget') return { targetId: 't1' };
      if (method === 'Target.attachToTarget') return { sessionId: 's1' };
      if (method === 'Page.navigate') {
        setTimeout(() => {
          if (opts.emitExceptionOnNavigate) {
            for (const fn of listeners) {
              fn(
                'Runtime.exceptionThrown',
                { exceptionDetails: { text: 'Uncaught ReferenceError: brokenInit is not defined' } },
                sessionId,
              );
            }
          }
          if (opts.emitConsoleOnNavigate || opts.emitConsoleErrorOnNavigate) {
            const type = opts.emitConsoleErrorOnNavigate ? 'error' : 'warning';
            const message = opts.emitConsoleErrorOnNavigate ? 'navigation failed' : 'shader warning';
            for (const fn of listeners) {
              fn('Runtime.consoleAPICalled', { type, args: [{ value: message }] }, sessionId);
            }
          }
          for (const fn of listeners) fn('Page.loadEventFired', {}, sessionId);
        }, 2);
        return { frameId: 'f1' };
      }
      if (method === 'Runtime.evaluate') {
        const expr = String(params?.expression ?? '');
        evaluateExpressions.push(expr);
        if (expr.includes('buildReady')) {
          return { result: { value: opts.readyValue ?? { ok: true, timedOut: false, errors: [] } } };
        }
        return { result: { value: opts.sampleValue ?? { __onsetQaWrap: true, value: { ok: true }, errors: [] } } };
      }
      if (method === 'Page.captureScreenshot') {
        if (opts.emitExceptionOnCapture) {
          for (const fn of listeners) {
            fn(
              'Runtime.exceptionThrown',
              { exceptionDetails: { text: 'Uncaught Error: late orbit failure' } },
              sessionId,
            );
          }
        }
        return { data: (opts.screenshot ?? Buffer.from('mock-png')).toString('base64') };
      }
      return {};
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: closeSpy,
  };
  return { transport, closeSpy, evaluateExpressions };
}

describe('withSceneSession cleanup and page error checks', () => {
  it('closes static server even when abort fires before startSceneStaticServer resolves', async () => {
    const dir = makeSceneDir();
    const closeSpy = vi.fn(async () => {});
    let resolveServer!: (s: StaticSceneServer) => void;
    vi.mocked(startSceneStaticServer).mockImplementationOnce(
      () =>
        new Promise<StaticSceneServer>((resolve) => {
          resolveServer = resolve;
        }),
    );

    const ac = new AbortController();
    const run = withSceneSession(
      {
        sceneDir: dir,
        signal: ac.signal,
        connect: async () => makeMockTransport({}).transport,
      },
      async () => 'never',
    );
    ac.abort(new Error('cancelled-early'));
    await expect(run).rejects.toThrow('cancelled-early');

    // Static server resolves only after cancellation & finally have already finished
    resolveServer({ baseUrl: 'http://127.0.0.1:1', close: closeSpy });
    await new Promise((r) => setTimeout(r, 10));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('closes transport even when abort fires before connect resolves', async () => {
    const dir = makeSceneDir();
    const { transport, closeSpy } = makeMockTransport({});
    let resolveTransport!: (t: CDPTransport) => void;

    const ac = new AbortController();
    const run = withSceneSession(
      {
        sceneDir: dir,
        signal: ac.signal,
        connect: () =>
          new Promise<CDPTransport>((resolve) => {
            resolveTransport = resolve;
          }),
      },
      async () => 'never',
    );
    // Give static server a moment to start so we abort during connect
    await new Promise((r) => setTimeout(r, 20));
    ac.abort(new Error('cancelled-during-connect'));
    await expect(run).rejects.toThrow('cancelled-during-connect');

    resolveTransport(transport);
    await new Promise((r) => setTimeout(r, 10));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('fails probe when buildReady or startup records errors in __onsetQAErrors', async () => {
    const dir = makeSceneDir();
    const { transport } = makeMockTransport({
      readyValue: {
        ok: true,
        timedOut: false,
        errors: [{ kind: 'exception', message: 'texture failed to load', source: 'buildReady' }],
      },
    });
    await expect(
      withSceneSession({ sceneDir: dir, connect: async () => transport }, async (s) => s.evaluate('1')),
    ).rejects.toThrow(/texture failed to load/);
  });

  it('fails probe when sampling raises page errors in __onsetQAErrors or CDP Runtime.exceptionThrown', async () => {
    const dir = makeSceneDir();
    const { transport: sampleErrTransport } = makeMockTransport({
      sampleValue: {
        __onsetQaWrap: true,
        value: { t: 0, frame: 0, items: [] },
        errors: [{ kind: 'unhandledrejection', message: 'seek failed', source: '' }],
      },
    });
    await expect(
      withSceneSession({ sceneDir: dir, connect: async () => sampleErrTransport }, async (s) => s.evaluate('1')),
    ).rejects.toThrow(/seek failed/);

    const { transport: cdpErrTransport } = makeMockTransport({ emitExceptionOnNavigate: true });
    await expect(
      withSceneSession({ sceneDir: dir, connect: async () => cdpErrTransport }, async (s) => s.evaluate('1')),
    ).rejects.toThrow(/brokenInit/);
  });

  it('collects console diagnostics only on request and captures screenshots on the same session', async () => {
    const dir = makeSceneDir();
    const { transport } = makeMockTransport({
      emitConsoleOnNavigate: true,
      sampleValue: {
        __onsetQaWrap: true,
        value: { ok: true },
        errors: [{ kind: 'warning', message: 'page warning', source: 'page' }],
      },
    });
    const collected = await withSceneSession({ sceneDir: dir, connect: async () => transport }, async (s) => {
      const result = await s.evaluate<{ ok: boolean }>('({ok:true})', { collectErrors: true });
      expect((await s.captureScreenshot!()).toString()).toBe('mock-png');
      return result;
    });
    expect(collected.value).toEqual({ ok: true });
    expect(collected.errors.map((error) => error.message)).toEqual(['shader warning', 'page warning']);

    const { transport: legacyTransport } = makeMockTransport({ emitConsoleOnNavigate: true });
    const legacy = await withSceneSession({ sceneDir: dir, connect: async () => legacyTransport }, async (s) =>
      s.evaluate<{ ok: boolean }>('({ok:true})'),
    );
    expect(legacy.ok).toBe(true);
  });

  it('preserves Lookdev navigation and late orbit errors while restoring the camera', async () => {
    const dir = makeSceneDir();
    const screenshot = encodePngRgb({
      width: 2,
      height: 2,
      rgb: new Uint8Array([128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128, 128]),
    });
    const { transport, evaluateExpressions } = makeMockTransport({
      emitConsoleErrorOnNavigate: true,
      emitExceptionOnCapture: true,
      screenshot,
      sampleValue: {
        __onsetQaWrap: true,
        value: { found: true, meshes: [], meshCount: 0, materialCount: 0 },
        errors: [],
      },
    });
    const report = await withSceneSession({ sceneDir: dir, connect: async () => transport }, async (session) =>
      probeLookdevSession({ sceneDir: dir, contactSheetPath: path.join(dir, 'sheet.png'), orbitAngles: [0] }, session),
    );
    expect(report.runtime.errors).toEqual(
      expect.arrayContaining(['navigation failed', 'Uncaught Error: late orbit failure']),
    );
    expect(report.contact_sheet?.angles).toEqual([0]);
    expect(evaluateExpressions.at(-1)).toContain('delete h.__lookdevOrbit');
  });

  it('rejects unwrapped or unserializable CDP evaluate results with a protocol error', async () => {
    const dir = makeSceneDir();
    const { transport } = makeMockTransport({ sampleValue: { unexpected: true } });
    await expect(
      withSceneSession({ sceneDir: dir, connect: async () => transport }, async (s) =>
        s.evaluate('({value:"cannot serialize"})', { collectErrors: true }),
      ),
    ).rejects.toThrow('无法序列化为 CDP 结果');
  });

  it('passes cleanly for a normal empty page with zero errors', async () => {
    const dir = makeSceneDir();
    const { transport } = makeMockTransport({
      readyValue: { ok: true, timedOut: false, errors: [] },
      sampleValue: { __onsetQaWrap: true, value: { t: 0, frame: 0, items: [] }, errors: [] },
    });
    const out = await withSceneSession({ sceneDir: dir, connect: async () => transport }, async (s) =>
      s.evaluate<{ items: unknown[] }>('({ items: [] })'),
    );
    expect(out.items).toEqual([]);
  });
});
