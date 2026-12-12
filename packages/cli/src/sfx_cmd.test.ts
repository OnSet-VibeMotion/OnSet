import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BuiltinAssetsRelDir, BuiltinManifestFile, encodeWavPcm16 } from '@onset/engine/baseassets';
import { FreesoundApiKeyEnv } from '@onset/engine/freesound';
import { SfxCacheDirEnv, upsertSearchItemsInCache } from '@onset/engine/sfx';
import { describe, expect, it } from 'vitest';
import { execute } from './cli';
import { findOp, normalizeParams, TextSink } from './ops/op';
import { Buffer, setenv, tempDir } from './testutil';
import { describeToolCatalog, describeTools } from './toolsmcp';
import { CompactCoreOps, toolCategory } from './toolsmcp_policy';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
  spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const SfxAndBaseOps = ['assets_generate_base', 'sfx_search', 'sfx_get', 'sfx_inspect', 'sfx_download'] as const;

async function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new Buffer();
  const stderr = new Buffer();
  const code = await execute(args, stdout, stderr);
  return { code, stdout: stdout.text, stderr: stderr.text };
}

function makeSyntheticToneWav(): globalThis.Buffer {
  const sr = 48_000;
  const frames = Math.round(sr * 0.6);
  const ch = new Float64Array(frames);
  const amp = 10 ** (-22 / 20);
  for (let i = 0; i < frames; i++) {
    ch[i] = amp * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  return encodeWavPcm16([ch], sr);
}

describe('sfx_cmd operations, CLI args, and zero-delta MCP exposure', () => {
  it('exposes sfx tools via on-demand orchestrator catalog (+0 B compact schema) and never to renderer', () => {
    const orchestratorNames = describeToolCatalog('orchestrator').all.map((t) => t.name);
    const eagerCompactNames = describeTools('orchestrator').map((t) => t.name);
    const rendererNames = describeTools('renderer').map((t) => t.name);

    for (const name of SfxAndBaseOps) {
      expect(orchestratorNames, `编排端应可经 tool_search 发现 ${name}`).toContain(name);
      expect(eagerCompactNames, `紧凑模式直出工具表严禁新增 ${name}（+0 B 预算）`).not.toContain(name);
      expect(CompactCoreOps.has(name), `${name} 不应加入 CompactCoreOps`).toBe(false);
      expect(rendererNames, `渲染器严禁暴露 ${name}`).not.toContain(name);
    }

    for (const name of ['sfx_search', 'sfx_get', 'sfx_inspect', 'sfx_download'] as const) {
      expect(toolCategory(name).id).toBe('sfx');
    }
  });

  it('executes assets_generate_base op and writes deterministic builtin assets', async () => {
    const project = tempDir();
    const op = findOp('assets_generate_base')!;
    expect(op).toBeDefined();
    const out = new TextSink();
    const res = await op.run(normalizeParams(op, { project_root: project }), {
      out,
      err: new TextSink(),
      signal: new AbortController().signal,
      unsafe: false,
    });
    expect(out.text).toContain('新建 5');
    expect(fs.existsSync(path.join(project, BuiltinAssetsRelDir, 'paper.svg'))).toBe(true);
    expect(fs.existsSync(path.join(project, BuiltinAssetsRelDir, 'whoosh.wav'))).toBe(true);
    expect(fs.existsSync(path.join(project, BuiltinAssetsRelDir, BuiltinManifestFile))).toBe(true);
    expect((res as { data?: { created_count?: number } })?.data?.created_count).toBe(5);
  });

  it('validates CLI arguments and rejects non-commercial license filter on onset sfx search & get', async () => {
    const badSearch = await runCli(['sfx', 'search', 'whoosh', '--license', 'cc-by-nc', '--json']);
    expect(badSearch.code).toBe(1);
    const parsedSearchErr = JSON.parse(badSearch.stdout) as { ok: boolean; error: string };
    expect(parsedSearchErr.ok).toBe(false);
    expect(parsedSearchErr.error).toContain('cc0');

    const missingOut = await runCli(['sfx', 'get', 'fs:12345', '--json']);
    expect(missingOut.code).toBe(1);
    expect(JSON.parse(missingOut.stdout).error).toContain('--out');

    const badInspect = await runCli(['sfx', 'inspect', path.join(tempDir(), 'missing.wav'), '--json']);
    expect(badInspect.code).toBe(1);
    expect(JSON.parse(badInspect.stdout).error).toContain('不存在');
  });

  it('keeps legacy sfx_download failing clearly when FREESOUND_API_KEY is missing', async () => {
    const prev = process.env[FreesoundApiKeyEnv];
    delete process.env[FreesoundApiKeyEnv];
    try {
      const downloadOp = findOp('sfx_download')!;
      await expect(
        downloadOp.run(normalizeParams(downloadOp, { sound_id: 123, project_root: tempDir() }), {
          out: new TextSink(),
          err: new TextSink(),
          signal: new AbortController().signal,
          unsafe: false,
        }),
      ).rejects.toThrow(new RegExp(FreesoundApiKeyEnv));
    } finally {
      if (prev !== undefined) process.env[FreesoundApiKeyEnv] = prev;
    }
  });

  it.skipIf(!hasFfmpeg)(
    'runs onset sfx inspect and offline cache-hit onset sfx get --normalize --json end-to-end',
    async () => {
      const workDir = tempDir();
      const cacheDir = tempDir();
      const outDir = path.join(workDir, 'sfx-out');
      setenv(SfxCacheDirEnv, cacheDir);

      // 1. onset sfx inspect <wav> --json
      const wavFile = path.join(workDir, 'tone.wav');
      const wavBytes = makeSyntheticToneWav();
      fs.writeFileSync(wavFile, wavBytes);

      const inspected = await runCli(['sfx', 'inspect', wavFile, '--json']);
      expect(inspected.code, inspected.stderr).toBe(0);
      const inspectJson = JSON.parse(inspected.stdout) as {
        ok: boolean;
        op: string;
        data: { duration_seconds: number; sample_rate: number; silence: { trim_recommended: boolean } };
      };
      expect(inspectJson.ok).toBe(true);
      expect(inspectJson.op).toBe('sfx_inspect');
      expect(inspectJson.data.sample_rate).toBe(48_000);
      expect(inspectJson.data.duration_seconds).toBeCloseTo(0.6, 1);

      // 2. 预置离线缓存后通过 CLI 运行 onset sfx get fs:777 --out <dir> --normalize --json
      const itemCacheDir = path.join(cacheDir, 'files', 'fs-777');
      fs.mkdirSync(itemCacheDir, { recursive: true });
      fs.writeFileSync(path.join(itemCacheDir, 'raw.wav'), wavBytes);
      upsertSearchItemsInCache(cacheDir, [
        {
          id: 'fs:777',
          provider: 'freesound',
          provider_id: '777',
          name: 'Cached Whoosh',
          duration_seconds: 0.6,
          author: 'tester',
          license: 'https://creativecommons.org/publicdomain/zero/1.0/',
          license_short: 'CC0',
          attribution: '"Cached Whoosh" by tester (CC0) - https://freesound.org/s/777/',
          attribution_required: false,
          source_url: 'https://freesound.org/s/777/',
          preview_url: 'https://cdn.freesound.org/previews/0/777_hq.wav',
          tags: ['whoosh'],
          description: '',
        },
      ]);
      // 更新 index 里的 raw_file 指向本地预置文件
      const idxPath = path.join(cacheDir, 'index.json');
      const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      idx.entries['fs:777'].raw_file = 'files/fs-777/raw.wav';
      fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2));

      const fetched = await runCli(['sfx', 'get', 'fs:777', '--out', outDir, '--normalize', '--json']);
      expect(fetched.code, fetched.stderr).toBe(0);
      const fetchJson = JSON.parse(fetched.stdout) as {
        ok: boolean;
        op: string;
        data: {
          credits_path: string;
          items: Array<{ id: string; file_path: string; normalized: boolean; from_cache: boolean }>;
        };
      };
      expect(fetchJson.ok).toBe(true);
      expect(fetchJson.op).toBe('sfx_get');
      expect(fetchJson.data.items).toHaveLength(1);
      expect(fetchJson.data.items[0].from_cache).toBe(true);
      expect(fetchJson.data.items[0].normalized).toBe(true);
      expect(fs.existsSync(fetchJson.data.items[0].file_path)).toBe(true);
      expect(fs.existsSync(fetchJson.data.credits_path)).toBe(true);
    },
  );
});
