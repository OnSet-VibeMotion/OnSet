import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAsset, listAssets } from './asset-library';
import { runImageTo3d } from './image-to-3d';
import {
  buildImage3dCommandArgv,
  GlbJsonChunkType,
  GlbMagic,
  sanitizeEndpointForMetadata,
  validateGlbBuffer,
} from './image-to-3d-helpers';

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-image3d-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeValidGlb(jsonText = '{"asset":{"version":"2.0"}}'): Buffer {
  let jsonBytes = Buffer.from(jsonText, 'utf8');
  const pad = (4 - (jsonBytes.byteLength % 4)) % 4;
  if (pad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(pad, 0x20)]);
  const totalLength = 12 + 8 + jsonBytes.byteLength;
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GlbMagic, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLength, 8);
  header.writeUInt32LE(jsonBytes.byteLength, 12);
  header.writeUInt32LE(GlbJsonChunkType, 16);
  return Buffer.concat([header, jsonBytes]);
}

describe('Image-to-3D GLB helpers', () => {
  it('validates GLB v2 binary headers and rejects malformed buffers', () => {
    const valid = makeValidGlb();
    expect(validateGlbBuffer(valid)).toMatchObject({ valid: true, version: 2, byteLength: valid.byteLength });
    expect(validateGlbBuffer(Buffer.alloc(8)).valid).toBe(false);

    const badMagic = Buffer.from(valid);
    badMagic.writeUInt32LE(0xdeadbeef, 0);
    expect(validateGlbBuffer(badMagic).valid).toBe(false);

    const badVersion = Buffer.from(valid);
    badVersion.writeUInt32LE(1, 4);
    expect(validateGlbBuffer(badVersion).valid).toBe(false);

    const badLen = Buffer.from(valid);
    badLen.writeUInt32LE(valid.byteLength + 100, 8);
    expect(validateGlbBuffer(badLen).valid).toBe(false);

    const badChunk = Buffer.from(valid);
    badChunk.writeUInt32LE(0x004e4942, 16);
    expect(validateGlbBuffer(badChunk).valid).toBe(false);
  });

  it('splits argv templates safely without shell interpolation on user paths', () => {
    const nastyInput = '/tmp/dir; rm -rf / $(id).png';
    const nastyOutput = '/tmp/out `whoami`.glb';
    const parsed = buildImage3dCommandArgv(
      '"/opt/my bin/hunyuan3d" --in {input} --out {output}',
      nastyInput,
      nastyOutput,
    );
    expect(parsed).toEqual({
      file: '/opt/my bin/hunyuan3d',
      args: ['--in', nastyInput, '--out', nastyOutput],
    });
    expect(buildImage3dCommandArgv('local-wrap --fast', '/a.png', '/b.glb')).toEqual({
      file: 'local-wrap',
      args: ['--fast', '/a.png', '/b.glb'],
    });
    expect(() => buildImage3dCommandArgv('tool --in {input}', '/a.png', '/b.glb')).toThrow(/同时包含/);
    expect(() => buildImage3dCommandArgv('tool "unclosed', '/a.png', '/b.glb')).toThrow(/未闭合/);
    expect(sanitizeEndpointForMetadata(new URL('https://user:pass@api.example.com/gen?key=secret'))).toBe(
      'https://api.example.com/gen',
    );
  });
});

describe('pluggable Image-to-3D bridge & asset-library ingest', () => {
  it('returns an actionable setup guide when neither endpoint nor cmd is configured', async () => {
    const root = tempDir();
    const img = path.join(root, 'hero.png');
    fs.writeFileSync(img, 'png');
    const result = await runImageTo3d({ image: img, env: {} });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.configured).toBe(false);
      expect(result.setup_guide.hunyuan3d_hint).toContain('Hunyuan3D-2mini');
      expect(result.setup_guide.options.map((o) => o.env)).toEqual(['ONSET_IMAGE3D_CMD', 'ONSET_IMAGE3D_URL']);
    }
  });

  it('handles HTTP endpoint raw GLB, JSON glb_base64, JSON glb_url, and rejects corrupt payloads', async () => {
    const root = tempDir();
    const img = path.join(root, 'chair.png');
    const imgBytes = Buffer.from('mock-png-bytes');
    fs.writeFileSync(img, imgBytes);
    const expectedImgHash = crypto.createHash('sha256').update(imgBytes).digest('hex');
    const glb = makeValidGlb();

    const rawRes = await runImageTo3d({
      image: img,
      out: path.join(root, 'chair.glb'),
      endpoint: 'https://img3d.local/generate?token=secret',
      libDir: root,
      fetchFn: async (url) => {
        expect(String(url)).toContain('https://img3d.local/generate');
        return new Response(new Uint8Array(glb), { headers: { 'content-type': 'model/gltf-binary' } });
      },
    });
    expect(rawRes.ok).toBe(true);
    if (rawRes.ok) {
      expect(rawRes.backend).toBe('endpoint');
      expect(rawRes.source_image_sha256).toBe(expectedImgHash);
      expect(rawRes.metadata.backend_target).toBe('https://img3d.local/generate');
      expect(rawRes.library_entry?.id).toMatch(/^glb-/);
      expect(rawRes.library_entry?.metadata?.source_image_sha256).toBe(expectedImgHash);
      expect(getAsset(rawRes.library_entry!.id, { workDir: root }).verified).toBe(true);
    }

    const b64Res = await runImageTo3d({
      image: img,
      out: path.join(root, 'chair-b64.glb'),
      endpoint: 'https://img3d.local/b64',
      requestFormat: 'json',
      saveToLib: false,
      fetchFn: async () => new Response(JSON.stringify({ glb_base64: glb.toString('base64') })),
    });
    expect(b64Res.ok).toBe(true);
    if (b64Res.ok) expect(b64Res.library_entry).toBeUndefined();

    const urlRes = await runImageTo3d({
      image: img,
      out: path.join(root, 'chair-url.glb'),
      endpoint: 'https://img3d.local/url',
      saveToLib: false,
      fetchFn: async (url) => {
        if (String(url) === 'https://img3d.local/url') {
          return new Response(JSON.stringify({ glb_url: 'https://cdn.img3d.local/model.glb' }));
        }
        return new Response(new Uint8Array(glb));
      },
    });
    expect(urlRes.ok).toBe(true);

    await expect(
      runImageTo3d({
        image: img,
        out: path.join(root, 'bad.glb'),
        endpoint: 'https://img3d.local/corrupt',
        libDir: root,
        fetchFn: async () => new Response('not-a-glb-binary-payload-longer-than-20-bytes'),
      }),
    ).rejects.toThrow(/魔数无效/);
    expect(fs.existsSync(path.join(root, 'bad.glb'))).toBe(false);
    expect(listAssets({ workDir: root })).toHaveLength(1);
  });

  it('runs local --cmd safely, normalizes via Blender runner, and handles unavailable Blender gracefully', async () => {
    const root = tempDir();
    const img = path.join(root, 'vase (v1).png');
    fs.writeFileSync(img, 'vase-png');
    const rawGlb = makeValidGlb('{"asset":{"version":"2.0"},"raw":true}');
    const normGlb = makeValidGlb('{"asset":{"version":"2.0"},"norm":true}');
    const execSpy = vi.fn(async (_file: string, args: readonly string[]) => {
      fs.writeFileSync(args[args.indexOf('--out') + 1]!, rawGlb);
      return { stdout: '', stderr: '' };
    });

    const normRes = await runImageTo3d({
      image: img,
      out: path.join(root, 'vase.glb'),
      cmd: 'hunyuan-cli --in {input} --out {output}',
      normalize: true,
      targetSizeMeters: 0.4,
      libDir: root,
      execFileFn: execSpy,
      runnerFn: async (opts) => {
        const outIdx = opts.args!.indexOf('--out');
        fs.writeFileSync(opts.args![outIdx + 1]!, normGlb);
        return {
          ok: true,
          code: 0,
          data: { ok: true, normalized: true, triangle_count: 880, bounds_mm: { x: 200, y: 200, z: 400 } },
          stdout: '',
          stderr: '',
          executable: '/mock/blender',
        };
      },
    });
    expect(execSpy).toHaveBeenCalledOnce();
    expect(normRes.ok).toBe(true);
    if (normRes.ok) {
      expect(normRes.normalized).toBe(true);
      expect(normRes.bounds_mm).toEqual({ x: 200, y: 200, z: 400 });
      expect(normRes.triangle_count).toBe(880);
      expect(normRes.library_entry?.boundsMm).toEqual({ x: 200, y: 200, z: 400 });
      expect(normRes.library_entry?.polyCount).toBe(880);
      expect(fs.readFileSync(path.join(root, 'vase.glb')).equals(normGlb)).toBe(true);
    }

    const fallbackRes = await runImageTo3d({
      image: img,
      out: path.join(root, 'vase-raw.glb'),
      cmd: 'hunyuan-cli --in {input} --out {output}',
      normalize: true,
      saveToLib: false,
      execFileFn: execSpy,
      runnerFn: async () => ({
        ok: false,
        code: 2,
        data: null,
        stdout: '',
        stderr: '',
        error: 'Blender not found',
        executable: null,
      }),
    });
    expect(fallbackRes.ok).toBe(true);
    if (fallbackRes.ok) {
      expect(fallbackRes.normalized).toBe(false);
      expect(fallbackRes.normalize_warning).toContain('Blender');
    }
  });
});
