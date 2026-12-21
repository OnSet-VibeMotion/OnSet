import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type StaticSceneServer, startSceneStaticServer } from './cdp_client';
import { withSceneSession } from './cdp_session';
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
  emitExceptionOnNavigate?: boolean;
}) {
  const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
  const closeSpy = vi.fn(async () => {});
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
          for (const fn of listeners) fn('Page.loadEventFired', {}, sessionId);
        }, 2);
        return { frameId: 'f1' };
      }
      if (method === 'Runtime.evaluate') {
        const expr = String(params?.expression ?? '');
        if (expr.includes('buildReady')) {
          return { result: { value: opts.readyValue ?? { ok: true, timedOut: false, errors: [] } } };
        }
        return { result: { value: opts.sampleValue ?? { __onsetQaWrap: true, value: { ok: true }, errors: [] } } };
      }
      return {};
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: closeSpy,
  };
  return { transport, closeSpy };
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
