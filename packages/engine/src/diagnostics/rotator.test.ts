import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REDACTED } from './redact';
import { RotatingLogger } from './rotator';

const tempDirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-diag-rotator-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('RotatingLogger', () => {
  it('writes ISO-timestamped redacted entries and creates the log directory', () => {
    const dir = path.join(tempDir(), 'nested', 'logs');
    const logger = new RotatingLogger({ dir, filename: 'desktop.log', maxFileBytes: 4096, maxFiles: 3 });

    logger.info('main', 'App started v2.4.0');
    logger.error('studio.op', 'failed with Bearer super-secret-token', 'OPENAI_API_KEY=sk-test123456789');

    const content = fs.readFileSync(logger.activePath(), 'utf8');
    expect(content).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[INFO\] \[main\] App started v2\.4\.0/m);
    expect(content).toContain('[ERROR] [studio.op]');
    expect(content).toContain(REDACTED);
    expect(content).not.toContain('super-secret-token');
    expect(content).not.toContain('sk-test123456789');
  });

  it('rotates when exceeding maxFileBytes and enforces maxFiles upper bound', () => {
    const dir = tempDir();
    const logger = new RotatingLogger({ dir, filename: 'desktop.log', maxFileBytes: 1024, maxFiles: 3 });

    // 预置一个超编旧文件，验证轮转时自动清理
    fs.writeFileSync(path.join(dir, 'desktop.log.9'), 'stale');

    const payload = 'x'.repeat(240);
    for (let i = 0; i < 40; i++) {
      logger.info('bench', `entry-${String(i).padStart(2, '0')} ${payload}`);
    }

    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(['desktop.log', 'desktop.log.1', 'desktop.log.2']);
    expect(logger.listFiles()).toHaveLength(3);
    for (const f of logger.listFiles()) {
      expect(fs.statSync(f).size).toBeLessThanOrEqual(1024);
    }

    // 最新条目保留在活跃文件
    const latest = fs.readFileSync(logger.activePath(), 'utf8');
    expect(latest).toContain('entry-39');
  });

  it('supports maxFiles=1 by truncating in place without throwing', () => {
    const dir = tempDir();
    const logger = new RotatingLogger({ dir, filename: 'single.log', maxFileBytes: 1024, maxFiles: 1 });
    for (let i = 0; i < 20; i++) {
      logger.warn('single', `msg-${i} ${'a'.repeat(180)}`);
    }
    expect(fs.readdirSync(dir)).toEqual(['single.log']);
    expect(fs.readFileSync(logger.activePath(), 'utf8')).toContain('msg-19');
  });

  it('redacts sensitive secrets passed in the source field before writing', () => {
    const dir = tempDir();
    const logger = new RotatingLogger({ dir, filename: 'source.log' });
    logger.error('token=Zq8mW2nV7pL4kR9t', 'something failed');
    const content = fs.readFileSync(logger.activePath(), 'utf8');
    expect(content).not.toContain('Zq8mW2nV7pL4kR9t');
    expect(content).toContain('[token=REDACTED]');
  });
});
