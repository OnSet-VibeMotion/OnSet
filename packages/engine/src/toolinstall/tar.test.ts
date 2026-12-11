import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, expect, it, onTestFinished } from 'vitest';
import { extractTarGzSafe, sanitizeTarPath } from './tar';

function tarHeader(name: string, size: number, mode = 0o644, type = '0', linkname = ''): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(type, 156, 1, 'ascii');
  if (linkname) header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

function makeTarGz(
  entries: Array<{ name: string; content?: Buffer | string; mode?: number; type?: string; linkname?: string }>,
): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const body = entry.content ? Buffer.from(entry.content) : Buffer.alloc(0);
    parts.push(tarHeader(entry.name, body.length, entry.mode ?? 0o644, entry.type ?? '0', entry.linkname ?? ''));
    if (body.length > 0) {
      parts.push(body);
      const pad = (512 - (body.length % 512)) % 512;
      if (pad > 0) parts.push(Buffer.alloc(pad, 0));
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}

describe('extractTarGzSafe', () => {
  it('extracts files, preserves executable bits, supports PAX/GNU long names and filters', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tar-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const longPath = 'nested/' + 'a'.repeat(110) + '.so';
    const archive = path.join(root, 'bundle.tar.gz');
    fs.writeFileSync(
      archive,
      makeTarGz([
        { name: './', type: '5', mode: 0o755 },
        { name: './audiocpp_cli', content: '#!/bin/sh\necho ok\n', mode: 0o755 },
        { name: './libggml.so.0', content: 'lib-bytes', mode: 0o644 },
        { name: './tools/skip.py', content: 'ignored', mode: 0o644 },
        { name: '././@LongLink', content: Buffer.from(longPath + '\0', 'utf8'), type: 'L' },
        { name: 'truncated', content: 'long-name-content', mode: 0o644 },
      ]),
    );
    const out = path.join(root, 'out');
    const extracted = await extractTarGzSafe(archive, out, { filter: (rel) => !rel.startsWith('tools/') });
    expect(extracted).toEqual(['audiocpp_cli', 'libggml.so.0', longPath]);
    expect(fs.readFileSync(path.join(out, 'libggml.so.0'), 'utf8')).toBe('lib-bytes');
    expect(fs.readFileSync(path.join(out, longPath), 'utf8')).toBe('long-name-content');
    expect(fs.existsSync(path.join(out, 'tools/skip.py'))).toBe(false);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(out, 'audiocpp_cli')).mode & 0o111).toBe(0o111);
      expect(fs.statSync(path.join(out, 'libggml.so.0')).mode & 0o111).toBe(0);
    }
  });

  it('rejects path traversal, absolute paths, symlinks, and hardlinks', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tar-sec-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const out = path.join(root, 'out');

    expect(() => sanitizeTarPath('../evil.so', out)).toThrow('越界');
    expect(() => sanitizeTarPath('sub/../../evil.so', out)).toThrow('越界');
    expect(() => sanitizeTarPath('/etc/passwd', out)).toThrow('绝对路径');
    expect(() => sanitizeTarPath('a\\b', out)).toThrow('非法路径');

    const badCases: Array<{
      label: string;
      entry: { name: string; content?: string; type?: string; linkname?: string };
    }> = [
      { label: 'traversal', entry: { name: '../escape.txt', content: 'nope' } },
      { label: 'absolute', entry: { name: '/tmp/escape.txt', content: 'nope' } },
      { label: 'symlink', entry: { name: 'lib.so', type: '2', linkname: '/etc/passwd' } },
      { label: 'hardlink', entry: { name: 'lib.so', type: '1', linkname: '/etc/passwd' } },
    ];
    for (const item of badCases) {
      const archive = path.join(root, `${item.label}.tar.gz`);
      fs.writeFileSync(archive, makeTarGz([item.entry]));
      await expect(extractTarGzSafe(archive, out), item.label).rejects.toThrow();
    }
    expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
  });

  it('parses PAX headers by UTF-8 byte length with multibyte paths and adjacent records', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tar-pax-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
    const paxRecord = (k: string, v: string) => {
      const tail = Buffer.from(` ${k}=${v}\n`, 'utf8');
      let len = tail.length + 1;
      while (Buffer.byteLength(String(len), 'ascii') + tail.length !== len) {
        len = Buffer.byteLength(String(len), 'ascii') + tail.length;
      }
      return Buffer.concat([Buffer.from(String(len), 'ascii'), tail]);
    };
    const paxPayload = Buffer.concat([
      paxRecord('comment', '前置多字节注释'),
      paxRecord('path', '中文/文件.txt'),
      paxRecord('mtime', '1730815380.123'),
    ]);
    const archive = path.join(root, 'pax.tar.gz');
    fs.writeFileSync(
      archive,
      makeTarGz([
        { name: 'PaxHeaders/f', content: paxPayload, type: 'x' },
        { name: 'placeholder.txt', content: 'pax-content', mode: 0o644 },
      ]),
    );
    const out = path.join(root, 'out');
    const extracted = await extractTarGzSafe(archive, out);
    expect(extracted).toEqual(['中文/文件.txt']);
    expect(fs.readFileSync(path.join(out, '中文', '文件.txt'), 'utf8')).toBe('pax-content');
  });

  it('rejects missing archives, directory/file collisions (0-byte and non-empty), and truncated headers/padding', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-tar-err-'));
    onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));

    // 1. 不存在的归档必须干净 reject，不触发未捕获流错误。
    await expect(extractTarGzSafe(path.join(root, 'nope.tar.gz'), path.join(root, 'out1'))).rejects.toThrow();

    // 2. 同名目录后跟零长度或非空普通文件（EISDIR）必须 reject。
    for (const [label, body] of [
      ['zero-eisdir', ''],
      ['nonempty-eisdir', 'data'],
    ] as const) {
      const archive = path.join(root, `${label}.tar.gz`);
      fs.writeFileSync(
        archive,
        makeTarGz([
          { name: 'collide', type: '5', mode: 0o755 },
          { name: 'collide', type: '0', content: body, mode: 0o644 },
        ]),
      );
      await expect(extractTarGzSafe(archive, path.join(root, label)), label).rejects.toThrow();
    }

    // 3. 截断的 100 字节 tar 头或截断的 padding 必须 reject。
    const truncHeader = path.join(root, 'trunc-header.tar.gz');
    fs.writeFileSync(truncHeader, zlib.gzipSync(tarHeader('a.txt', 5).subarray(0, 100)));
    await expect(extractTarGzSafe(truncHeader, path.join(root, 'out-th'))).rejects.toThrow('截断');

    const truncPad = path.join(root, 'trunc-pad.tar.gz');
    fs.writeFileSync(
      truncPad,
      zlib.gzipSync(Buffer.concat([tarHeader('a.txt', 5), Buffer.from('hello'), Buffer.alloc(10)])),
    );
    await expect(extractTarGzSafe(truncPad, path.join(root, 'out-tp'))).rejects.toThrow('截断');
  });
});
