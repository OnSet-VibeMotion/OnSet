import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertAllowedPolyHavenUrl,
  fetchPolyHavenAsset,
  type PolyHavenFetchFn,
  PolyHavenUserAgent,
  searchPolyHavenAssets,
} from './polyhaven';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-polyhaven-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function md5(buf: Uint8Array): string {
  return crypto.createHash('md5').update(buf).digest('hex');
}

function sha256(buf: Uint8Array): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

describe('Poly Haven URL allowlist and asset validation', () => {
  it('allows only HTTPS api.polyhaven.com and dl.polyhaven.org without credentials', () => {
    expect(assertAllowedPolyHavenUrl('https://api.polyhaven.com/assets?t=hdris').hostname).toBe('api.polyhaven.com');
    expect(assertAllowedPolyHavenUrl('https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/a.hdr').hostname).toBe(
      'dl.polyhaven.org',
    );
    expect(() => assertAllowedPolyHavenUrl('http://api.polyhaven.com/assets?t=hdris')).toThrow('HTTPS');
    expect(() => assertAllowedPolyHavenUrl('https://user:pass@api.polyhaven.com/assets')).toThrow('credentials');
    expect(() => assertAllowedPolyHavenUrl('https://evil.example/a.hdr')).toThrow('allowlisted');
  });

  it('rejects traversal asset ids and unsupported types/resolutions', async () => {
    await expect(fetchPolyHavenAsset('../escape', { type: 'hdri', cacheDir: tempDir() })).rejects.toThrow(
      'Invalid Poly Haven asset id',
    );
    await expect(searchPolyHavenAssets('studio', { type: 'video', fetchFn: vi.fn() })).rejects.toThrow(
      'Unsupported Poly Haven asset type',
    );
    await expect(
      fetchPolyHavenAsset('studio_small_08', { type: 'hdri', resolution: '3k', cacheDir: tempDir() }),
    ).rejects.toThrow('Unsupported Poly Haven resolution');
  });
});

describe('searchPolyHavenAssets', () => {
  it('ranks matches deterministically, sends User-Agent, and respects limit', async () => {
    const fetchFn = vi.fn<PolyHavenFetchFn>(async (input, init) => {
      expect(input).toBe('https://api.polyhaven.com/assets?t=hdris');
      expect((init?.headers as Record<string, string> | undefined)?.['User-Agent']).toBe(PolyHavenUserAgent);
      return new Response(
        JSON.stringify({
          z_studio: { name: 'Studio Loft', categories: ['studio'], tags: ['softbox'], download_count: 100 },
          a_studio: { name: 'Studio Loft', categories: ['studio'], tags: ['softbox'], download_count: 100 },
          warehouse: { name: 'Old Warehouse', categories: ['indoor'], tags: ['studio'], download_count: 900 },
          forest: { name: 'Pine Forest', categories: ['nature'], tags: ['trees'], download_count: 5000 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    const res = await searchPolyHavenAssets('studio', { type: 'hdri', limit: 2, fetchFn });
    expect(res.totalMatched).toBe(3);
    expect(res.items.map((item) => item.id)).toEqual(['a_studio', 'z_studio']);
    expect(res.items[0]).toMatchObject({
      license: 'CC0-1.0',
      pageUrl: 'https://polyhaven.com/a/a_studio',
    });
  });
});

describe('fetchPolyHavenAsset content-addressed cache', () => {
  const fixedNow = () => new Date('2026-12-29T03:00:00.000Z');

  it('downloads an HDRI atomically, writes CC0 manifest, and serves subsequent hits offline', async () => {
    const cacheDir = tempDir();
    const payload = Buffer.from('RADIANCE HDR mock bytes');
    const fileUrl = 'https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/studio_small_08_2k.hdr';
    const fetchFn = vi.fn<PolyHavenFetchFn>(async (input) => {
      if (input === 'https://api.polyhaven.com/files/studio_small_08') {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: fileUrl, md5: md5(payload) } } } }), {
          status: 200,
        });
      }
      if (input === fileUrl) return new Response(payload, { status: 200 });
      throw new Error(`unexpected fetch: ${input}`);
    });

    const first = await fetchPolyHavenAsset('studio_small_08', {
      type: 'hdri',
      resolution: '2k',
      cacheDir,
      fetchFn,
      now: fixedNow,
    });
    expect(first).toMatchObject({
      ok: true,
      cached: false,
      license: 'CC0-1.0',
      sha256: sha256(payload),
      sourceUrl: fileUrl,
      fetchedAt: '2026-12-29T03:00:00.000Z',
    });
    expect(fs.readFileSync(first.primaryFile)).toEqual(payload);
    const manifest = JSON.parse(fs.readFileSync(first.manifestPath, 'utf8'));
    expect(manifest.license).toBe('CC0-1.0');
    expect(manifest.entries['hdri:studio_small_08:2k']).toMatchObject({
      license: 'CC0-1.0',
      sha256: sha256(payload),
      sourceUrl: fileUrl,
      fetchedAt: '2026-12-29T03:00:00.000Z',
    });

    fetchFn.mockClear();
    const hit = await fetchPolyHavenAsset('studio_small_08', {
      type: 'hdri',
      resolution: '2k',
      cacheDir,
      fetchFn,
    });
    expect(hit.cached).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();

    // Corrupting the cached blob invalidates the cache hit and triggers a clean re-fetch.
    fs.writeFileSync(first.primaryFile, 'corrupted');
    const refreshed = await fetchPolyHavenAsset('studio_small_08', {
      type: 'hdri',
      resolution: '2k',
      cacheDir,
      fetchFn,
      now: fixedNow,
    });
    expect(refreshed.cached).toBe(false);
    expect(fs.readFileSync(refreshed.primaryFile)).toEqual(payload);
  });

  it('fetches multi-map PBR textures and GLB/blend models deterministically', async () => {
    const cacheDir = tempDir();
    const diffBytes = Buffer.from('diffuse-jpg');
    const roughBytes = Buffer.from('rough-jpg');
    const glbBytes = Buffer.from('glTF-binary-mock');
    const fetchFn = vi.fn<PolyHavenFetchFn>(async (input) => {
      if (input.endsWith('/files/brick_wall')) {
        return new Response(
          JSON.stringify({
            Diffuse: { '2k': { jpg: { url: 'https://dl.polyhaven.org/brick_diff.jpg', md5: md5(diffBytes) } } },
            Rough: { '2k': { jpg: { url: 'https://dl.polyhaven.org/brick_rough.jpg', md5: md5(roughBytes) } } },
            blend: { '2k': { blend: { url: 'https://dl.polyhaven.org/ignore.blend' } } },
          }),
        );
      }
      if (input === 'https://dl.polyhaven.org/brick_diff.jpg') return new Response(diffBytes);
      if (input === 'https://dl.polyhaven.org/brick_rough.jpg') return new Response(roughBytes);
      if (input.endsWith('/files/wooden_chair')) {
        return new Response(
          JSON.stringify({
            glb: { '2k': { glb: { url: 'https://dl.polyhaven.org/chair.glb', md5: md5(glbBytes) } } },
          }),
        );
      }
      if (input === 'https://dl.polyhaven.org/chair.glb') return new Response(glbBytes);
      throw new Error(`unexpected fetch: ${input}`);
    });

    const tex = await fetchPolyHavenAsset('brick_wall', { type: 'texture', resolution: '2k', cacheDir, fetchFn });
    expect(tex.files.map((item) => item.role)).toEqual(['Diffuse', 'Rough']);
    const expectedBundle = sha256(Buffer.from(`Diffuse:${sha256(diffBytes)}\nRough:${sha256(roughBytes)}\n`, 'utf8'));
    expect(tex.sha256).toBe(expectedBundle);

    const model = await fetchPolyHavenAsset('wooden_chair', { type: 'model', resolution: '2k', cacheDir, fetchFn });
    expect(path.extname(model.primaryFile)).toBe('.glb');
    expect(model.sha256).toBe(sha256(glbBytes));
  });

  it('rejects non-allowlisted download URLs, bad redirects, MD5 mismatch, and timeouts', async () => {
    const cacheDir = tempDir();
    const evilUrlFetch: PolyHavenFetchFn = async () =>
      new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://evil.example/a.hdr' } } } }));
    await expect(fetchPolyHavenAsset('bad_host', { type: 'hdri', cacheDir, fetchFn: evilUrlFetch })).rejects.toThrow(
      'allowlisted',
    );

    const badRedirectFetch: PolyHavenFetchFn = async (input) => {
      if (input.startsWith('https://api.polyhaven.com/files/')) {
        return new Response(JSON.stringify({ hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/a.hdr' } } } }));
      }
      return new Response(null, { status: 302, headers: { Location: 'https://evil.example/hijack.hdr' } });
    };
    await expect(
      fetchPolyHavenAsset('bad_redirect', { type: 'hdri', cacheDir, fetchFn: badRedirectFetch }),
    ).rejects.toThrow('allowlisted');

    const badMd5Fetch: PolyHavenFetchFn = async (input) => {
      if (input.startsWith('https://api.polyhaven.com/files/')) {
        return new Response(
          JSON.stringify({
            hdri: { '2k': { hdr: { url: 'https://dl.polyhaven.org/a.hdr', md5: '00000000000000000000000000000000' } } },
          }),
        );
      }
      return new Response(Buffer.from('actual'));
    };
    await expect(fetchPolyHavenAsset('bad_md5', { type: 'hdri', cacheDir, fetchFn: badMd5Fetch })).rejects.toThrow(
      'MD5 checksum mismatch',
    );

    const slowFetch: PolyHavenFetchFn = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('aborted')));
      });
    await expect(searchPolyHavenAssets('studio', { timeoutMs: 20, fetchFn: slowFetch })).rejects.toThrow('timed out');
  });
});
