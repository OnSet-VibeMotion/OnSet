import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readZip } from '../projectzip';
import {
  DiagnosticsFormat,
  DiagnosticsSchemaVersion,
  defaultDiagnosticsZipName,
  exportDiagnosticsZip,
} from './exporter';
import { REDACTED } from './redact';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-diag-export-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('exportDiagnosticsZip', () => {
  it('generates standard timestamped default filename', () => {
    const name = defaultDiagnosticsZipName(new Date(2026, 11, 8, 9, 5, 3));
    expect(name).toBe('onset-diagnostics-20261208-090503.zip');
  });

  it('packages redacted logs, system info, and project diagnostics while excluding media, binaries, .env, and raw services.json', () => {
    const root = tempDir();
    const home = path.join(root, 'home');
    const dataDir = path.join(home, '.local', 'share', 'onset');
    const desktopLogs = path.join(root, 'desktop-logs');
    const project = path.join(root, 'my-video');
    const output = path.join(root, 'out', 'diag.zip');

    fs.mkdirSync(path.join(dataDir, 'agent'), { recursive: true });
    fs.mkdirSync(desktopLogs, { recursive: true });
    fs.mkdirSync(path.join(project, 'production', 'studio', 'blobs'), { recursive: true });
    fs.mkdirSync(path.join(project, 'production', 'voice.tts'), { recursive: true });
    fs.mkdirSync(path.join(project, 'scenes', 'scene-001'), { recursive: true });
    fs.mkdirSync(path.join(project, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(project, '.git'), { recursive: true });

    // 用户级配置与密钥（services.json 原文绝不可打包）
    fs.writeFileSync(
      path.join(dataDir, 'settings.conf'),
      'ORCHESTRATOR=claude\nNETWORK_PROXY=http://u:proxysecret@127.0.0.1:7890\n',
    );
    fs.writeFileSync(
      path.join(dataDir, 'agent', 'services.json'),
      JSON.stringify({
        active: 's1',
        services: [
          {
            id: 's1',
            name: 'OpenAI',
            preset: 'openai',
            protocol: 'openai',
            base_url: 'https://api.openai.com/v1',
            model: 'gpt-5.5',
            vision: true,
            key: 'sk-services-json-must-not-leak',
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(dataDir, 'setup.log'),
      'setup step 1\nAuthorization: Bearer setup-bearer-secret\nsetup done\n',
    );

    // 桌面端滚动日志 + 伪装的二进制文件（应跳过）
    fs.writeFileSync(
      path.join(desktopLogs, 'desktop.log'),
      '2026-12-08T00:00:00.000Z [ERROR] [main] failed token=ghp_desktopsecret123456\n',
    );
    fs.writeFileSync(path.join(desktopLogs, 'desktop.log.1'), 'older log line\n');
    fs.writeFileSync(path.join(desktopLogs, 'crash.bin'), Buffer.from([0, 1, 2, 3]));

    // 项目文件：包含合法诊断、敏感 .env、大媒体、node_modules、blobs
    fs.writeFileSync(path.join(project, '.env'), 'OPENAI_API_KEY=sk-dotenv-must-never-appear\n');
    fs.writeFileSync(
      path.join(project, 'onset.conf'),
      'ORCHESTRATOR=claude\nRENDERER=claude\nCUSTOM_SECRET=conf-secret-val\n',
    );
    fs.writeFileSync(
      path.join(project, 'onset.flow.json'),
      JSON.stringify({ version: 1, production: { id: 'speech', canvas: 'vertical-3x4' } }),
    );
    fs.writeFileSync(
      path.join(project, 'production', 'studio', 'gates.json'),
      JSON.stringify({ 'gate-script': { confirmed_at: '2026-12-08T00:00:00Z', said: '确认' } }),
    );
    fs.writeFileSync(
      path.join(project, 'production', 'studio', 'tasks.json'),
      JSON.stringify([{ task_id: 't1', status: 'failed', error: 'API_KEY=task-secret-leak' }]),
    );
    fs.writeFileSync(path.join(project, 'production', 'studio', 'blobs', 'abc123'), 'blob content should skip');
    fs.writeFileSync(path.join(project, 'production', 'voice.tts', 'report.json'), JSON.stringify({ ok: true }));
    fs.writeFileSync(
      path.join(project, 'scenes', 'scene-001', 'render-scene-001.stream.jsonl'),
      '{"err":"sk-scene-secret-999"}\n',
    );
    fs.writeFileSync(path.join(project, 'scenes', 'scene-001', 'out.mp4'), Buffer.alloc(1024, 0xaa));
    fs.writeFileSync(path.join(project, 'scenes', 'scene-001', 'voice.wav'), Buffer.alloc(1024, 0xbb));
    fs.writeFileSync(path.join(project, 'scenes', 'scene-001', 'frame.png'), Buffer.alloc(512, 0xcc));
    fs.writeFileSync(path.join(project, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1');
    fs.writeFileSync(path.join(project, '.git', 'config'), '[core]');

    const env = { HOME: home, PATH: process.env.PATH ?? '' };
    const res = exportDiagnosticsZip({
      outputPath: output,
      exporter: 'desktop',
      appVersion: '2.4.0',
      cliVersion: '2.4.0',
      desktopLogsDir: desktopLogs,
      projectRoot: project,
      includeProject: true,
      env,
    });

    expect(fs.existsSync(output)).toBe(true);
    expect(res.included_project).toBe(true);
    expect(res.bytes).toBeGreaterThan(0);

    const unpacked = readZip(fs.readFileSync(output));
    const names = [...unpacked.keys()];

    // 核心结构齐全
    expect(names).toContain('manifest.json');
    expect(names).toContain('system-info.json');
    expect(names).toContain('desktop-logs/desktop.log');
    expect(names).toContain('desktop-logs/desktop.log.1');
    expect(names).toContain('onset-logs/setup.log');
    expect(names).toContain('project-diagnostics/project-snapshot.json');
    expect(names).toContain('project-diagnostics/directory-listing.json');
    expect(names).toContain('project-diagnostics/onset.conf');
    expect(names).toContain('project-diagnostics/gates.json');
    expect(names).toContain('project-diagnostics/studio/tasks.json');
    expect(names).toContain('project-diagnostics/production/voice.tts/report.json');
    expect(names).toContain('project-diagnostics/scenes/scene-001/render-scene-001.stream.jsonl');

    // 禁止文件绝不出现
    for (const forbidden of [
      '.env',
      'services.json',
      'out.mp4',
      'voice.wav',
      'frame.png',
      'crash.bin',
      'node_modules',
      '.git',
      'blobs',
    ]) {
      expect(
        names.some((n) => n.includes(forbidden)),
        `should not include ${forbidden}`,
      ).toBe(false);
    }

    // 校验 manifest.json
    const manifest = JSON.parse(unpacked.get('manifest.json')!.toString('utf8'));
    expect(manifest.format).toBe(DiagnosticsFormat);
    expect(manifest.schema_version).toBe(DiagnosticsSchemaVersion);
    expect(manifest.redacted).toBe(true);
    expect(manifest.include_project).toBe(true);
    expect(manifest.app_version).toBe('2.4.0');
    expect(manifest.totals.file_count).toBe(names.length);

    // 校验全包零明文密钥残留
    const allContents = names.map((n) => unpacked.get(n)!.toString('utf8')).join('\n');
    for (const secret of [
      'proxysecret',
      'sk-services-json-must-not-leak',
      'setup-bearer-secret',
      'ghp_desktopsecret123456',
      'sk-dotenv-must-never-appear',
      'conf-secret-val',
      'task-secret-leak',
      'sk-scene-secret-999',
    ]) {
      expect(allContents).not.toContain(secret);
    }
    expect(allContents).toContain(REDACTED);
  });

  it('tail-truncates oversized log files and enforces total uncompressed size budget', () => {
    const root = tempDir();
    const desktopLogs = path.join(root, 'logs');
    fs.mkdirSync(desktopLogs, { recursive: true });
    const bigLines = Array.from(
      { length: 400 },
      (_, i) => `line-${String(i).padStart(4, '0')} ${'A'.repeat(100)}`,
    ).join('\n');
    fs.writeFileSync(path.join(desktopLogs, 'desktop.log'), bigLines);

    const output = path.join(root, 'truncated.zip');
    const res = exportDiagnosticsZip({
      outputPath: output,
      exporter: 'cli',
      desktopLogsDir: desktopLogs,
      includeProject: false,
      maxFileBytes: 6 * 1024,
      maxTotalBytes: 80 * 1024,
      env: { HOME: path.join(root, 'empty-home'), PATH: process.env.PATH ?? '' },
    });

    expect(res.truncated_files).toBeGreaterThanOrEqual(1);
    const unpacked = readZip(fs.readFileSync(output));
    const logContent = unpacked.get('desktop-logs/desktop.log')!.toString('utf8');
    expect(logContent).toContain('[TRUNCATED:');
    // 尾部最新行必须保留
    expect(logContent).toContain('line-0399');
    expect(logContent).not.toContain('line-0000');

    // manifest.json 必须计入总预算且与返回值口径一致
    const manifest = JSON.parse(unpacked.get('manifest.json')!.toString('utf8'));
    expect(manifest.totals.uncompressed_bytes).toBe(res.uncompressed_bytes);
    expect(res.uncompressed_bytes).toBeLessThanOrEqual(80 * 1024);
  });

  it('rejects symlinked ancestor directories pointing outside project root and strips split PEM keys across tail truncation', () => {
    const root = tempDir();
    const outside = path.join(root, 'outside-private');
    const project = path.join(root, 'proj');
    const desktopLogs = path.join(root, 'logs');
    fs.mkdirSync(outside, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.mkdirSync(desktopLogs, { recursive: true });

    fs.writeFileSync(path.join(outside, 'notes.txt'), 'private outside content must never be exported\n');
    fs.writeFileSync(path.join(project, 'onset.conf'), 'ORCHESTRATOR=claude\n');
    if (process.platform !== 'win32') {
      fs.symlinkSync(outside, path.join(project, 'production'), 'dir');
    }

    // 构造 BEGIN 位于保留窗口之前、密钥正文与 END 落在保留窗口之内的 PEM 私钥日志
    const prefix = 'P'.repeat(8192) + '\n-----BEGIN RSA PRIVATE KEY-----\n';
    const keyTail =
      'MIIEowIBAAKCAQEASplitPrivateKeySecretMaterial1234567890\n-----END RSA PRIVATE KEY-----\nafter-pem-line\n';
    fs.writeFileSync(path.join(desktopLogs, 'desktop.log'), prefix + keyTail);

    const output = path.join(root, 'safe.zip');
    const res = exportDiagnosticsZip({
      outputPath: output,
      exporter: 'cli',
      desktopLogsDir: desktopLogs,
      projectRoot: project,
      includeProject: true,
      maxFileBytes: 4096,
      env: { HOME: path.join(root, 'empty-home'), PATH: process.env.PATH ?? '' },
    });

    const unpacked = readZip(fs.readFileSync(output));
    const names = [...unpacked.keys()];
    expect(names.some((n) => n.includes('notes.txt'))).toBe(false);
    expect(names).toContain('project-diagnostics/onset.conf');

    const logContent = unpacked.get('desktop-logs/desktop.log')!.toString('utf8');
    expect(logContent).not.toContain('SplitPrivateKeySecretMaterial');
    expect(logContent).toContain('after-pem-line');
    expect(res.uncompressed_bytes).toBeLessThanOrEqual(20 * 1024 * 1024);
  });
});
