import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const cliDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(cliDir, '..', '..');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'onset-pack-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function loadPackStage() {
  return (await import(pathToFileURL(path.join(cliDir, 'scripts', 'pack-stage.mjs')).href)) as {
    stagePackResources: (opts: { cliDir: string; repoRoot: string }) => void;
    cleanPackResources: (opts: { cliDir: string }) => void;
  };
}

function countFilesFiltered(rootDir: string): number {
  const skipped = new Set(['.DS_Store', 'Thumbs.db']);
  let count = 0;
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skipped.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) count += 1;
      else if (entry.isSymbolicLink()) {
        const stat = fs.statSync(full);
        if (stat.isDirectory()) walk(full);
        else if (stat.isFile()) count += 1;
      }
    }
  }
  walk(rootDir);
  return count;
}

describe('standalone @onset-vibemotion/cli npm pack', () => {
  it('declares public npm metadata and keeps version strictly synced with desktop app', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
      private?: boolean;
      description?: string;
      license?: string;
      repository?: { type?: string; url?: string; directory?: string };
      homepage?: string;
      bugs?: { url?: string };
      keywords?: string[];
      publishConfig?: { access?: string };
      bin?: Record<string, string>;
      engines?: Record<string, string>;
      files?: string[];
      scripts?: Record<string, string>;
    };
    const desktopPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps', 'desktop', 'package.json'), 'utf8')) as {
      version?: string;
    };

    expect(pkg.name).toBe('@onset-vibemotion/cli');
    expect(pkg.private).toBeUndefined();
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(pkg.version).toBe(desktopPkg.version);
    expect(pkg.description?.trim().length).toBeGreaterThan(0);
    expect(pkg.license).toBe('Apache-2.0');
    expect(pkg.publishConfig?.access).toBe('public');
    expect(pkg.repository).toEqual({
      type: 'git',
      url: 'git+https://github.com/OnSet-VibeMotion/OnSet.git',
      directory: 'packages/cli',
    });
    expect(pkg.homepage).toContain('github.com/OnSet-VibeMotion/OnSet');
    expect(pkg.bugs?.url).toContain('github.com/OnSet-VibeMotion/OnSet/issues');
    expect(pkg.keywords?.length).toBeGreaterThan(0);
    expect(pkg.bin?.onset).toBe('./bin/onset.mjs');
    expect(pkg.engines?.node).toBe('>=22.19.0');
    expect(pkg.files).toEqual(
      expect.arrayContaining([
        'README.md',
        'bin/onset.mjs',
        'dist/onset.cjs',
        'dist/onset-agent.cjs',
        'dist/photon_rs_bg.wasm',
        'assets',
        'skills/onset-cli/SKILL.md',
      ]),
    );
    expect(pkg.scripts?.prepack).toContain('pack-stage.mjs stage');
    expect(pkg.scripts?.postpack).toContain('pack-stage.mjs clean');
    expect(fs.existsSync(path.join(cliDir, 'README.md'))).toBe(true);
    expect(fs.readFileSync(path.join(cliDir, 'README.md'), 'utf8').trim().length).toBeGreaterThan(0);
  });

  it('stages and cleans assets/skills cleanly while skipping .DS_Store and validating dist', async () => {
    const { stagePackResources, cleanPackResources } = await loadPackStage();
    const mockCli = makeTempDir();
    const mockRepo = makeTempDir();

    // 缺少 dist 产物时报错
    expect(() => stagePackResources({ cliDir: mockCli, repoRoot })).toThrow(/缺少构建产物/);

    // 准备最小 dist 与 mock 仓库资源（含 .DS_Store、.env.example 与 .agents）
    fs.mkdirSync(path.join(mockCli, 'dist'), { recursive: true });
    for (const rel of ['dist/onset.cjs', 'dist/onset-agent.cjs', 'dist/photon_rs_bg.wasm']) {
      fs.writeFileSync(path.join(mockCli, rel), 'stub', 'utf8');
    }
    fs.mkdirSync(path.join(mockRepo, 'assets', 'shared', '.agents', 'skills', 'scene-kit'), { recursive: true });
    fs.writeFileSync(path.join(mockRepo, 'assets', 'shared', 'onset.conf'), 'CANVAS=vertical-3x4\n', 'utf8');
    fs.writeFileSync(path.join(mockRepo, 'assets', 'shared', '.env.example'), 'EXAMPLE=1\n', 'utf8');
    fs.writeFileSync(path.join(mockRepo, 'assets', 'shared', '.DS_Store'), 'junk', 'utf8');
    fs.writeFileSync(
      path.join(mockRepo, 'assets', 'shared', '.agents', 'skills', 'scene-kit', 'SKILL.md'),
      '# scene-kit\n',
      'utf8',
    );
    fs.mkdirSync(path.join(mockRepo, 'skills', 'onset-cli'), { recursive: true });
    fs.writeFileSync(path.join(mockRepo, 'skills', 'onset-cli', 'SKILL.md'), '# onset-cli\n', 'utf8');

    stagePackResources({ cliDir: mockCli, repoRoot: mockRepo });

    expect(fs.existsSync(path.join(mockCli, 'assets', 'shared', 'onset.conf'))).toBe(true);
    expect(fs.existsSync(path.join(mockCli, 'assets', 'shared', '.env.example'))).toBe(true);
    expect(fs.existsSync(path.join(mockCli, 'assets', 'shared', '.agents', 'skills', 'scene-kit', 'SKILL.md'))).toBe(
      true,
    );
    expect(fs.existsSync(path.join(mockCli, 'assets', 'shared', '.DS_Store'))).toBe(false);
    expect(fs.existsSync(path.join(mockCli, 'skills', 'onset-cli', 'SKILL.md'))).toBe(true);

    cleanPackResources({ cliDir: mockCli });

    expect(fs.existsSync(path.join(mockCli, 'assets'))).toBe(false);
    expect(fs.existsSync(path.join(mockCli, 'skills'))).toBe(false);
    expect(fs.existsSync(path.join(mockCli, 'dist', 'onset.cjs'))).toBe(true);
  });

  it('packs a self-contained tarball that runs outside the repo without ONSET_ASSETS_DIR', async () => {
    const { stagePackResources, cleanPackResources } = await loadPackStage();
    const tmpBase = makeTempDir('onset-pack-e2e-');
    const pkgDir = path.join(tmpBase, 'stage');
    const tarDir = path.join(tmpBase, 'tgz');
    const unpackedDir = path.join(tmpBase, 'unpacked');
    const workDir = path.join(tmpBase, 'work');
    for (const dir of [pkgDir, tarDir, unpackedDir, workDir]) fs.mkdirSync(dir, { recursive: true });

    // 在独立临时目录构建，避免覆盖仓库 packages/cli/dist 与其他测试并发冲突。
    const distDir = path.join(pkgDir, 'dist');
    const buildEnv = { ...process.env };
    delete buildEnv.ONSET_VERSION;
    const built = spawnSync(process.execPath, ['build.mjs', distDir], {
      cwd: cliDir,
      env: buildEnv,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(built.status, built.stderr).toBe(0);

    fs.copyFileSync(path.join(cliDir, 'package.json'), path.join(pkgDir, 'package.json'));
    fs.copyFileSync(path.join(cliDir, 'README.md'), path.join(pkgDir, 'README.md'));
    fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true });
    fs.copyFileSync(path.join(cliDir, 'bin', 'onset.mjs'), path.join(pkgDir, 'bin', 'onset.mjs'));

    stagePackResources({ cliDir: pkgDir, repoRoot });

    const packed =
      process.platform === 'win32'
        ? spawnSync(
            process.env.ComSpec || 'cmd.exe',
            ['/d', '/s', '/c', `"npm pack --ignore-scripts --pack-destination "${tarDir}""`],
            { cwd: pkgDir, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000 },
          )
        : spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', tarDir], {
            cwd: pkgDir,
            encoding: 'utf8',
            timeout: 60_000,
          });
    expect(packed.status, packed.stderr).toBe(0);

    cleanPackResources({ cliDir: pkgDir });
    expect(fs.existsSync(path.join(pkgDir, 'assets'))).toBe(false);
    expect(fs.existsSync(path.join(pkgDir, 'skills'))).toBe(false);

    const desktopPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'apps', 'desktop', 'package.json'), 'utf8')) as {
      version: string;
    };

    const tgzFiles = fs.readdirSync(tarDir).filter((name) => name.endsWith('.tgz'));
    expect(tgzFiles).toEqual([`onset-vibemotion-cli-${desktopPkg.version}.tgz`]);

    // 传相对路径给 tar，兼容 Windows 上 GNU tar / bsdtar（避免 C:\ 被误判为远端主机）。
    const extracted = spawnSync('tar', ['-xzf', `tgz/${tgzFiles[0]}`, '-C', 'unpacked'], {
      cwd: tmpBase,
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(extracted.status, extracted.stderr).toBe(0);

    const pkgRoot = path.join(unpackedDir, 'package');
    const unpackedPkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8')) as {
      name?: string;
      version?: string;
      private?: boolean;
      publishConfig?: { access?: string };
    };
    expect(unpackedPkg.name).toBe('@onset-vibemotion/cli');
    expect(unpackedPkg.version).toBe(desktopPkg.version);
    expect(unpackedPkg.private).toBeUndefined();
    expect(unpackedPkg.publishConfig?.access).toBe('public');

    const entryBin = path.join(pkgRoot, 'bin', 'onset.mjs');
    expect(fs.existsSync(entryBin)).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'README.md'))).toBe(true);
    expect(fs.readFileSync(path.join(pkgRoot, 'README.md'), 'utf8')).toContain('@onset-vibemotion/cli');
    expect(fs.existsSync(path.join(pkgRoot, 'dist', 'onset.cjs'))).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'dist', 'onset-agent.cjs'))).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'dist', 'photon_rs_bg.wasm'))).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'assets', 'shared', 'onset.conf'))).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'assets', 'shared', '.env.example'))).toBe(true);
    expect(fs.existsSync(path.join(pkgRoot, 'assets', 'shared', '.agents', 'skills', 'scene-kit', 'SKILL.md'))).toBe(
      true,
    );
    expect(countFilesFiltered(path.join(pkgRoot, 'assets'))).toBe(countFilesFiltered(path.join(repoRoot, 'assets')));
    expect(fs.existsSync(path.join(pkgRoot, 'skills', 'onset-cli', 'SKILL.md'))).toBe(true);

    const cleanEnv = { ...process.env };
    delete cleanEnv.ONSET_ASSETS_DIR;

    const ver = spawnSync(process.execPath, [entryBin, '--version'], {
      cwd: workDir,
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(ver.status, ver.stderr).toBe(0);
    expect(ver.stdout.trim()).toBe(`onset version ${desktopPkg.version}`);

    const opsList = spawnSync(process.execPath, [entryBin, 'ops', 'list', '--json'], {
      cwd: workDir,
      env: cleanEnv,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(opsList.status, opsList.stderr).toBe(0);
    const opsPayload = JSON.parse(opsList.stdout) as { ok?: boolean; data?: { ops?: unknown[] } };
    expect(opsPayload.ok).toBe(true);
    expect((opsPayload.data?.ops ?? []).length).toBeGreaterThan(50);

    const inited = spawnSync(
      process.execPath,
      [entryBin, 'init', 'demo', '--canvas', 'vertical-3x4', '--skip-hyperframes', '--json'],
      {
        cwd: workDir,
        env: cleanEnv,
        encoding: 'utf8',
        timeout: 30_000,
      },
    );
    expect(inited.status, inited.stderr).toBe(0);
    const initPayload = JSON.parse(inited.stdout) as { ok?: boolean; data?: { canvas?: string; created?: number } };
    expect(initPayload.ok).toBe(true);
    expect(initPayload.data?.canvas).toBe('vertical-3x4');
    expect(initPayload.data?.created).toBeGreaterThan(0);

    const demoDir = path.join(workDir, 'demo');
    expect(fs.existsSync(path.join(demoDir, 'frame.md'))).toBe(true);
    expect(fs.existsSync(path.join(demoDir, 'onset.conf'))).toBe(true);
    expect(fs.existsSync(path.join(demoDir, '.env.example'))).toBe(true);
    expect(fs.existsSync(path.join(demoDir, '.agents', 'skills', 'scene-kit', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(demoDir, 'onset.flow.json'))).toBe(true);
  }, 90_000);
});
