import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPolyHavenAsset, type PolyHavenFetchFn, searchPolyHavenAssets } from './polyhaven';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-polyhaven-safe-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const md5 = (buf: Uint8Array) => crypto.createHash('md5').update(buf).digest('hex');

describe('Poly Haven Wave 21A review regressions', () => {
  it('aborts hanging response body reads on timeout and caller cancel', async () => {
    let jsonCancelled = false;
    const hangingJsonFetch: PolyHavenFetchFn = async () =>
      new Response(
        new ReadableStream({
          cancel() {
            jsonCancelled = true;
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    await expect(searchPolyHavenAssets('studio', { timeoutMs: 20, fetchFn: hangingJsonFetch })).rejects.toThrow(
      'timed out',
    );
    expect(jsonCancelled).toBe(true);

    const ctrl = new AbortController();
    let binCancelled = false;
    const hangingBinFetch: PolyHavenFetchFn = async (input) => {
      if (input.includes('/files/')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/hang.hdr' } } } }));
      }
      setTimeout(() => ctrl.abort(new Error('caller cancelled')), 15);
      return new Response(
        new ReadableStream({
          cancel() {
            binCancelled = true;
          },
        }),
      );
    };
    await expect(
      fetchPolyHavenAsset('hang_bin', {
        type: 'hdri',
        cacheDir: tempDir(),
        fetchFn: hangingBinFetch,
        signal: ctrl.signal,
      }),
    ).rejects.toThrow('caller cancelled');
    expect(binCancelled).toBe(true);
  });

  it('enforces maxBytes while streaming and cancels oversized bodies immediately', async () => {
    const cacheDir = tempDir();
    let pulled = 0;
    let cancelled = false;
    const chunkedFetch: PolyHavenFetchFn = async (input) => {
      if (input.includes('/files/')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/big.hdr' } } } }));
      }
      return new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              if (pulled >= 10) return controller.close();
              pulled++;
              controller.enqueue(new Uint8Array(8).fill(1));
            },
            cancel() {
              cancelled = true;
            },
          },
          new CountQueuingStrategy({ highWaterMark: 0 }),
        ),
      );
    };
    await expect(
      fetchPolyHavenAsset('big_stream', { type: 'hdri', cacheDir, maxBytes: 4, fetchFn: chunkedFetch }),
    ).rejects.toThrow('exceeds maxBytes');
    expect(cancelled).toBe(true);
    expect(pulled).toBe(1);

    let clCancelled = false;
    const clFetch: PolyHavenFetchFn = async (input) => {
      if (input.includes('/files/')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/cl.hdr' } } } }));
      }
      return new Response(
        new ReadableStream({
          cancel() {
            clCancelled = true;
          },
        }),
        { headers: { 'Content-Length': '100' } },
      );
    };
    await expect(
      fetchPolyHavenAsset('big_cl', { type: 'hdri', cacheDir, maxBytes: 4, fetchFn: clFetch }),
    ).rejects.toThrow('exceeds maxBytes');
    expect(clCancelled).toBe(true);

    const exact = Buffer.from('1234');
    const exactFetch: PolyHavenFetchFn = async (input) =>
      input.includes('/files/')
        ? new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/eq.hdr' } } } }))
        : new Response(exact);
    const ok = await fetchPolyHavenAsset('exact_4', { type: 'hdri', cacheDir, maxBytes: 4, fetchFn: exactFetch });
    expect(fs.readFileSync(ok.primaryFile)).toEqual(exact);
  });

  it('includes normalized format preference in cache identity', async () => {
    const cacheDir = tempDir();
    const hdr = Buffer.from('hdr-bytes');
    const exr = Buffer.from('exr-bytes');
    const fetchFn = vi.fn<PolyHavenFetchFn>(async (input) => {
      if (input.includes('/files/fmt_hdri')) {
        return new Response(
          JSON.stringify({
            hdri: {
              '2k': {
                hdr: { url: 'https://dl.polyhaven.org/fmt.hdr', md5: md5(hdr) },
                exr: { url: 'https://dl.polyhaven.org/fmt.exr', md5: md5(exr) },
              },
            },
          }),
        );
      }
      if (input.endsWith('/fmt.hdr')) return new Response(hdr);
      if (input.endsWith('/fmt.exr')) return new Response(exr);
      throw new Error(`unexpected fetch: ${input}`);
    });
    const first = await fetchPolyHavenAsset('fmt_hdri', { type: 'hdri', resolution: '2k', cacheDir, fetchFn });
    expect(path.extname(first.primaryFile)).toBe('.hdr');
    const wantExr = await fetchPolyHavenAsset('fmt_hdri', {
      type: 'hdri',
      resolution: '2k',
      format: 'EXR',
      cacheDir,
      fetchFn,
    });
    expect(wantExr.cached).toBe(false);
    expect(path.extname(wantExr.primaryFile)).toBe('.exr');
    const hitExr = await fetchPolyHavenAsset('fmt_hdri', {
      type: 'hdri',
      resolution: '2k',
      format: 'exr',
      cacheDir,
      fetchFn,
    });
    expect(hitExr.cached).toBe(true);
    expect(path.extname(hitExr.primaryFile)).toBe('.exr');
  });

  it('downloads model include dependencies preserving relative paths and rejects unsafe paths', async () => {
    const cacheDir = tempDir();
    const gltf = Buffer.from('{"asset":{"version":"2.0"}}');
    const bin = Buffer.from('bin-buffer');
    const tex = Buffer.from('diffuse-tex');
    const fetchFn = vi.fn<PolyHavenFetchFn>(async (input) => {
      if (input.endsWith('/files/lamp')) {
        return new Response(
          JSON.stringify({
            gltf: {
              '2k': {
                gltf: {
                  url: 'https://dl.polyhaven.org/models/lamp_2k.gltf',
                  md5: md5(gltf),
                  include: {
                    'lamp_2k.bin': { url: 'https://dl.polyhaven.org/models/lamp_2k.bin', md5: md5(bin) },
                    'textures/lamp_diff.jpg': {
                      url: 'https://dl.polyhaven.org/models/textures/lamp_diff.jpg',
                      md5: md5(tex),
                    },
                  },
                },
              },
            },
          }),
        );
      }
      if (input.endsWith('/lamp_2k.gltf')) return new Response(gltf);
      if (input.endsWith('/lamp_2k.bin')) return new Response(bin);
      if (input.endsWith('/textures/lamp_diff.jpg')) return new Response(tex);
      throw new Error(`unexpected fetch: ${input}`);
    });
    const res = await fetchPolyHavenAsset('lamp', {
      type: 'model',
      resolution: '2k',
      format: 'gltf',
      cacheDir,
      fetchFn,
    });
    expect(res.files.map((f) => f.relativePath)).toEqual(['lamp_2k.gltf', 'lamp_2k.bin', 'textures/lamp_diff.jpg']);
    const dir = path.dirname(res.primaryFile);
    expect(fs.readFileSync(path.join(dir, 'lamp_2k.bin'))).toEqual(bin);
    expect(fs.readFileSync(path.join(dir, 'textures', 'lamp_diff.jpg'))).toEqual(tex);

    const traversalFetch: PolyHavenFetchFn = async () =>
      new Response(
        JSON.stringify({
          gltf: {
            '2k': {
              gltf: {
                url: 'https://dl.polyhaven.org/models/bad.gltf',
                include: { '../escape.bin': { url: 'https://dl.polyhaven.org/models/escape.bin' } },
              },
            },
          },
        }),
      );
    await expect(
      fetchPolyHavenAsset('bad_inc', { type: 'model', format: 'gltf', cacheDir, fetchFn: traversalFetch }),
    ).rejects.toThrow('Unsafe Poly Haven relative');
  });

  it('merges concurrent manifest commits without dropping entries', async () => {
    const cacheDir = tempDir();
    const bytesA = Buffer.from('asset-a');
    const bytesB = Buffer.from('asset-b');
    const fetchFn: PolyHavenFetchFn = async (input) => {
      await new Promise((r) => setTimeout(r, input.includes('asset_a') ? 10 : 20));
      if (input.endsWith('/files/asset_a')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/a.hdr' } } } }));
      }
      if (input.endsWith('/files/asset_b')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/b.hdr' } } } }));
      }
      if (input.endsWith('/a.hdr')) return new Response(bytesA);
      if (input.endsWith('/b.hdr')) return new Response(bytesB);
      throw new Error(`unexpected fetch: ${input}`);
    };
    const [a, b] = await Promise.all([
      fetchPolyHavenAsset('asset_a', { type: 'hdri', resolution: '2k', cacheDir, fetchFn }),
      fetchPolyHavenAsset('asset_b', { type: 'hdri', resolution: '2k', cacheDir, fetchFn }),
    ]);
    const manifest = JSON.parse(fs.readFileSync(a.manifestPath, 'utf8'));
    expect(Object.keys(manifest.entries).sort()).toEqual(['hdri:asset_a:2k', 'hdri:asset_b:2k']);
    const hitA = await fetchPolyHavenAsset('asset_a', { type: 'hdri', resolution: '2k', cacheDir, fetchFn });
    const hitB = await fetchPolyHavenAsset('asset_b', { type: 'hdri', resolution: '2k', cacheDir, fetchFn });
    expect(hitA.cached).toBe(true);
    expect(hitB.cached).toBe(true);
    expect(hitB.primaryFile).toBe(b.primaryFile);
  });
});
