import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseSharedDirSpec,
  readVerifiedMountedFile,
  resolveMountedAsset,
  resolveSharedMounts,
  SharedMountsEnv,
  startSharedAssetServer,
  writeRenderHook,
} from './index';

function hfExtKeyFor(absPath: string): string {
  // Convert C:\a\b to C/a/b to match render-hook.ts and resolveHfExt drive-letter format.
  return (
    'hf-ext/' +
    absPath
      .replace(/\\/g, '/')
      .replace(/^([A-Za-z]):\//, '$1/')
      .replace(/^\/+/, '')
  );
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-hf-mount-')));
  dirs.push(dir);
  return dir;
}

function makeProject() {
  const project = tempDir();
  const outside = tempDir();
  fs.writeFileSync(path.join(project, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=claude\n');
  const scene = path.join(project, 'scenes', 'scene-001');
  const shared = path.join(project, 'shared');
  const vendor = path.join(project, 'vendor');
  const extra = path.join(outside, 'libs');
  fs.mkdirSync(scene, { recursive: true });
  fs.mkdirSync(shared, { recursive: true });
  fs.mkdirSync(path.join(vendor, 'three'), { recursive: true });
  fs.mkdirSync(extra, { recursive: true });

  fs.writeFileSync(path.join(scene, 'index.html'), '<div>scene</div>');
  fs.writeFileSync(path.join(scene, '.env'), 'SECRET=nope');
  fs.writeFileSync(path.join(shared, 'palette.json'), '{"accent":"#ff5500"}');
  fs.writeFileSync(path.join(vendor, 'three', 'three.module.js'), 'export const THREE = 1;');
  fs.writeFileSync(path.join(vendor, '.env.local'), 'TOKEN=secret');
  fs.writeFileSync(path.join(extra, 'helper.js'), 'export const helper = true;');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top-secret');

  return { project, scene, shared, vendor, extra, outside };
}

describe('hyperframes shared-mount', () => {
  it('parses plain paths, alias=path specs, and Windows drive paths safely', () => {
    expect(parseSharedDirSpec('/opt/vendor')).toEqual({ dirPath: '/opt/vendor' });
    expect(parseSharedDirSpec('fx=/opt/onset-fx')).toEqual({ name: 'fx', dirPath: '/opt/onset-fx' });
    expect(parseSharedDirSpec('C:\\assets\\vendor')).toEqual({ dirPath: 'C:\\assets\\vendor' });
    expect(() => parseSharedDirSpec('   ')).toThrow(/must not be empty/);
  });

  it('auto-detects project shared/ and vendor/ and ignores escaping project-root symlinks', () => {
    const { project, scene, outside } = makeProject();
    fs.rmSync(path.join(project, 'shared'), { recursive: true, force: true });
    fs.symlinkSync(outside, path.join(project, 'shared'));
    const cfg = resolveSharedMounts(scene, { autoDetect: true });
    expect(cfg.mounts.map((m) => m.name)).toEqual(['vendor']);
    expect(cfg.mounts[0]!.source).toBe('auto');
  });

  it('serves /vendor, /_shared, /hf-ext, scene symlinks, and enforces shot-local precedence', async () => {
    const { scene, vendor, extra } = makeProject();
    const linkedVendor = path.join(scene, 'linked-three.js');
    fs.symlinkSync(path.join(vendor, 'three', 'three.module.js'), linkedVendor);
    // Shot-local override wins over mounted vendor/foo.js
    fs.writeFileSync(path.join(vendor, 'foo.js'), 'shared-foo');
    fs.mkdirSync(path.join(scene, 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(scene, 'vendor', 'foo.js'), 'local-foo');

    const server = await startSharedAssetServer(scene, { sharedDirs: [`fx=${extra}`] });
    try {
      const r1 = await fetch(`${server.baseUrl}/vendor/three/three.module.js`);
      expect(r1.status).toBe(200);
      expect(r1.headers.get('content-type')).toContain('javascript');
      expect(await r1.text()).toBe('export const THREE = 1;');

      const r2 = await fetch(`${server.baseUrl}/_shared/fx/helper.js`);
      expect(r2.status).toBe(200);
      expect(await r2.text()).toBe('export const helper = true;');

      const r3 = await fetch(`${server.baseUrl}/hf-shared/shared/palette.json`);
      expect(r3.status).toBe(200);
      expect(await r3.text()).toContain('#ff5500');

      const r4 = await fetch(`${server.baseUrl}/${hfExtKeyFor(path.join(vendor, 'three', 'three.module.js'))}`);
      expect(r4.status).toBe(200);
      expect(await r4.text()).toBe('export const THREE = 1;');

      const r5 = await fetch(`${server.baseUrl}/linked-three.js`);
      expect(r5.status).toBe(200);
      expect(await r5.text()).toBe('export const THREE = 1;');

      const r6 = await fetch(`${server.baseUrl}/vendor/foo.js`);
      expect(r6.status).toBe(200);
      expect(await r6.text()).toBe('local-foo');

      const post = await fetch(`${server.baseUrl}/vendor/three/three.module.js`, { method: 'POST' });
      expect(post.status).toBe(405);
    } finally {
      await server.close();
    }
  });

  it('strictly rejects traversal, encoded traversal, symlink escapes, outside hf-ext, and .env/.git', () => {
    const { scene, vendor, outside } = makeProject();
    const secretFile = path.join(outside, 'secret.txt');
    fs.symlinkSync(secretFile, path.join(scene, 'escape.txt'));
    fs.symlinkSync(secretFile, path.join(vendor, 'escape.txt'));
    fs.symlinkSync(outside, path.join(scene, 'escape-dir'));

    const cfg = resolveSharedMounts(scene, { autoDetect: true });
    // Reject sensitive mount aliases during config validation.
    for (const badAlias of ['.env', '.env.local', '.git']) {
      expect(() => resolveSharedMounts(scene, { sharedDirs: [`${badAlias}=${vendor}`], autoDetect: false })).toThrow(
        /Invalid shared mount name/,
      );
    }
    // Reject symlink pointing into .git directory inside an allowed root.
    fs.mkdirSync(path.join(vendor, '.git'), { recursive: true });
    fs.writeFileSync(path.join(vendor, '.git', 'config'), '[core]\n');
    fs.symlinkSync(path.join(vendor, '.git'), path.join(vendor, 'public-dir'));
    const blockedUrls = [
      '/../secret.txt',
      '/vendor/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/vendor/%2e%2e/%2e%2e/secret.txt',
      '/vendor\\..\\secret.txt',
      '/vendor/three.js%00.png',
      `/${hfExtKeyFor(secretFile)}`,
      '/escape.txt',
      '/vendor/escape.txt',
      '/escape-dir/secret.txt',
      '/.env',
      '/vendor/.env.local',
      '/.git/config',
      '/vendor/public-dir/config',
      `/${hfExtKeyFor(path.join(vendor, 'public-dir', 'config'))}`,
    ];
    for (const url of blockedUrls) {
      expect(resolveMountedAsset(cfg, url), `must reject ${url}`).toBeNull();
    }

    // fd-bound reader rejects symlink leaf directly.
    expect(() =>
      readVerifiedMountedFile(cfg, {
        requestPath: 'escape.txt',
        realPath: path.join(scene, 'escape.txt'),
        mountSource: 'scene',
      }),
    ).toThrow();
    // fd-bound reader rejects .git segment paths directly.
    expect(() =>
      readVerifiedMountedFile(cfg, {
        requestPath: 'config',
        realPath: path.join(vendor, '.git', 'config'),
        mountSource: 'shared',
      }),
    ).toThrow();
  });

  it('intercepts ESM http.createServer requests via node --require preload hook', () => {
    const { scene, vendor, outside } = makeProject();
    fs.mkdirSync(path.join(vendor, '.git'), { recursive: true });
    fs.writeFileSync(path.join(vendor, '.git', 'config'), '[core]\n');
    fs.symlinkSync(path.join(vendor, '.git'), path.join(vendor, 'public-dir'));
    const cfg = resolveSharedMounts(scene, { autoDetect: true });
    const hook = writeRenderHook(tempDir());
    const script = path.join(tempDir(), 'srv.mjs');
    const hfExtKey = hfExtKeyFor(path.join(vendor, 'three', 'three.module.js'));
    const outsideKey = hfExtKeyFor(path.join(outside, 'secret.txt'));
    const gitAliasKey = 'vendor/public-dir/config';
    fs.writeFileSync(
      script,
      `import http from 'node:http';
const srv = http.createServer((_req, res) => { res.writeHead(200); res.end('UPSTREAM'); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const port = srv.address().port;
const get = async (p) => { const r = await fetch('http://127.0.0.1:' + port + p); return [r.status, await r.text()]; };
const results = {
  vendor: await get('/vendor/three/three.module.js'),
  hfExt: await get('/' + ${JSON.stringify(hfExtKey)}),
  blocked: await get('/' + ${JSON.stringify(outsideKey)}),
  gitAlias: await get('/' + ${JSON.stringify(gitAliasKey)}),
  scene: await get('/index.html'),
  upstream: await get('/healthz'),
};
srv.close();
process.stdout.write(JSON.stringify(results));
`,
    );
    const run = spawnSync(process.execPath, ['--require', hook, script], {
      encoding: 'utf8',
      env: { ...process.env, [SharedMountsEnv]: JSON.stringify(cfg) },
    });
    expect(run.status, run.stderr).toBe(0);
    const res = JSON.parse(run.stdout) as Record<string, [number, string]>;
    expect(res.vendor).toEqual([200, 'export const THREE = 1;']);
    expect(res.hfExt).toEqual([200, 'export const THREE = 1;']);
    expect(res.blocked![0]).toBe(404);
    expect(res.gitAlias![0]).toBe(404);
    expect(res.scene).toEqual([200, 'UPSTREAM']);
    expect(res.upstream).toEqual([200, 'UPSTREAM']);
  });

  it('writes fallback render hook inside a private 0700 temp directory when target dir is not writable', () => {
    const fileAsDir = path.join(tempDir(), 'not-a-dir');
    fs.writeFileSync(fileAsDir, 'blocking file');
    const hookPath = writeRenderHook(fileAsDir);
    const parent = path.dirname(hookPath);
    expect(parent).not.toBe(os.tmpdir());
    expect(path.basename(parent)).toMatch(/^onset-render-hook-/);
    if (process.platform !== 'win32') {
      expect(fs.statSync(parent).mode & 0o777).toBe(0o700);
      expect(fs.statSync(hookPath).mode & 0o777).toBe(0o600);
    }
  });
});
