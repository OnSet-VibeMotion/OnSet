/**
 * 纯 Node.js 流式 .tar.gz 安全解压器（支持 USTAR、GNU 长文件名 L、PAX 扩展头 x）。
 *
 * 采用流式解压避免整包读入内存（CUDA runtime 归档解压后超过 1 GiB）；
 * 严格拒绝绝对路径、目录穿越、符号链接、硬链接与特殊设备节点，只解压普通文件与目录。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { abortReason } from '../procgroup';

export interface ExtractTarGzOptions {
  /** 可选过滤：返回 false 时跳过该普通文件。 */
  filter?: (relPath: string) => boolean;
  signal?: AbortSignal;
}

interface TarHeader {
  name: string;
  size: number;
  mode: number;
  type: string;
}

function readCString(buf: Buffer, start: number, end: number): string {
  const zero = buf.indexOf(0, start);
  const stop = zero >= 0 && zero < end ? zero : end;
  return buf.subarray(start, stop).toString('utf8');
}

function parseOctal(buf: Buffer, start: number, end: number): number {
  if ((buf[start] & 0x80) !== 0) {
    // GNU base-256 编码（大文件尺寸）
    let value = 0;
    for (let i = start + 1; i < end; i++) value = value * 256 + buf[i];
    return value;
  }
  const text = readCString(buf, start, end).trim();
  if (text === '') return 0;
  const parsed = Number.parseInt(text, 8);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`无效的 tar 八进制字段：${text}`);
  return parsed;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < 512; i++) if (block[i] !== 0) return false;
  return true;
}

function verifyChecksum(block: Buffer): void {
  const expected = parseOctal(block, 148, 156);
  let unsigned = 0;
  let signed = 0;
  for (let i = 0; i < 512; i++) {
    const byte = i >= 148 && i < 156 ? 32 : block[i];
    unsigned += byte;
    signed += byte < 128 ? byte : byte - 256;
  }
  if (expected !== unsigned && expected !== signed) {
    throw new Error('无效或损坏的 tar 归档头（校验和不匹配）');
  }
}

function parseHeader(block: Buffer): TarHeader {
  verifyChecksum(block);
  const rawName = readCString(block, 0, 100);
  const prefix = readCString(block, 345, 500);
  const name = prefix ? `${prefix}/${rawName}` : rawName;
  const mode = parseOctal(block, 100, 108);
  const size = parseOctal(block, 124, 136);
  const typeByte = block[156];
  const type = typeByte === 0 ? '0' : String.fromCharCode(typeByte);
  return { name, size, mode, type };
}

/** 按 UTF-8 字节长度解析 PAX 扩展头（格式：`<byteLen> <key>=<value>\n`）。 */
function parsePaxPath(data: Buffer): string | undefined {
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) break;
    const len = Number.parseInt(data.subarray(offset, space).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= space - offset + 1 || offset + len > data.length) break;
    let end = offset + len;
    if (end > space + 1 && data[end - 1] === 0x0a) end--;
    const record = data.subarray(space + 1, end);
    const eq = record.indexOf(0x3d);
    if (eq > 0 && record.subarray(0, eq).toString('ascii') === 'path') {
      return record.subarray(eq + 1).toString('utf8');
    }
    offset += len;
  }
  return undefined;
}

/** 校验 tar 成员路径安全并返回归一化后的相对 POSIX 路径；根目录 `.` 返回空串。 */
export function sanitizeTarPath(rawName: string, destRoot: string): string {
  if (rawName.includes('\0') || rawName.includes('\\')) {
    throw new Error(`tar 归档包含非法路径：${rawName}`);
  }
  if (rawName.startsWith('/')) {
    throw new Error(`tar 归档包含绝对路径：${rawName}`);
  }
  const stripped = rawName.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (stripped === '' || stripped === '.') return '';
  const parts = stripped.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`tar 归档包含越界路径：${rawName}`);
  }
  const resolvedRoot = path.resolve(destRoot);
  const resolvedDest = path.resolve(resolvedRoot, ...parts);
  if (resolvedDest !== resolvedRoot && !resolvedDest.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`tar 归档包含目录穿越路径：${rawName}`);
  }
  return parts.join('/');
}

/** 流式安全解压 `.tar.gz` 到 destDir，返回解压出的相对 POSIX 文件路径列表。 */
export async function extractTarGzSafe(
  archivePath: string,
  destDir: string,
  options: ExtractTarGzOptions = {},
): Promise<string[]> {
  options.signal?.throwIfAborted();
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });

  const extracted: string[] = [];
  const gunzip = zlib.createGunzip();
  const input = fs.createReadStream(archivePath);
  input.once('error', (err) => gunzip.destroy(err));
  input.pipe(gunzip);

  const onAbort = () => {
    const err = options.signal ? abortReason(options.signal) : new Error('aborted');
    input.destroy(err);
    gunzip.destroy(err);
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  let buf: Buffer = Buffer.alloc(0);
  let state: 'header' | 'body' | 'pad' | 'done' = 'header';
  let remaining = 0;
  let padding = 0;
  let currentMode = 0o644;
  let currentFile = '';
  let currentStream: fs.WriteStream | null = null;
  let streamError: Error | null = null;
  let metaKind: '' | 'L' | 'x' = '';
  let metaChunks: Buffer[] = [];
  let nextName: string | undefined;
  let zeroBlocks = 0;

  const openOutputStream = (target: string, mode: number): fs.WriteStream => {
    currentMode = mode;
    currentFile = target;
    streamError = null;
    const stream = fs.createWriteStream(target, { mode: (mode & 0o111) !== 0 ? 0o755 : 0o644 });
    stream.on('error', (err) => {
      if (!streamError) streamError = err;
      gunzip.destroy(err);
    });
    return stream;
  };

  const closeCurrentStream = async (): Promise<void> => {
    const stream = currentStream;
    currentStream = null;
    if (!stream) return;
    if (streamError) throw streamError;
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error | null) => {
        if (settled) return;
        settled = true;
        stream.removeListener('error', onErr);
        stream.removeListener('finish', onFinish);
        if (err) reject(err);
        else resolve();
      };
      const onErr = (err: Error) => done(err);
      const onFinish = () => done(streamError);
      stream.once('error', onErr);
      stream.once('finish', onFinish);
      stream.end();
    });
    if (streamError) throw streamError;
    if (process.platform !== 'win32' && currentFile) {
      fs.chmodSync(currentFile, (currentMode & 0o111) !== 0 ? 0o755 : 0o644);
    }
    currentFile = '';
  };

  try {
    for await (const rawChunk of gunzip) {
      options.signal?.throwIfAborted();
      if (streamError) throw streamError;
      const chunk = rawChunk as Buffer;
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);

      while (buf.length > 0 && state !== 'done') {
        if (streamError) throw streamError;
        if (state === 'header') {
          if (buf.length < 512) break;
          const block = buf.subarray(0, 512);
          buf = buf.subarray(512);
          if (isZeroBlock(block)) {
            zeroBlocks++;
            if (zeroBlocks >= 2) state = 'done';
            continue;
          }
          zeroBlocks = 0;
          const header = parseHeader(block);
          const effectiveName = nextName ?? header.name;
          nextName = undefined;
          padding = (512 - (header.size % 512)) % 512;

          if (header.type === 'L' || header.type === 'x') {
            if (header.size > 1024 * 1024) throw new Error('tar 扩展头过大');
            metaKind = header.type;
            metaChunks = [];
            remaining = header.size;
            state = remaining > 0 ? 'body' : padding > 0 ? 'pad' : 'header';
            continue;
          }
          if (header.type === 'g') {
            metaKind = '';
            remaining = header.size;
            state = remaining > 0 ? 'body' : padding > 0 ? 'pad' : 'header';
            continue;
          }
          if (header.type === '1' || header.type === '2') {
            throw new Error(`tar 归档包含不允许的链接成员：${effectiveName}`);
          }
          if (header.type !== '0' && header.type !== '5') {
            throw new Error(`tar 归档包含不支持的成员类型（${header.type}）：${effectiveName}`);
          }

          const rel = sanitizeTarPath(effectiveName, root);
          if (header.type === '5') {
            if (rel !== '') fs.mkdirSync(path.join(root, ...rel.split('/')), { recursive: true });
            remaining = header.size;
            state = remaining > 0 ? 'body' : padding > 0 ? 'pad' : 'header';
            continue;
          }
          if (rel === '') throw new Error(`tar 归档普通文件缺少路径：${effectiveName}`);

          const keep = options.filter ? options.filter(rel) : true;
          if (keep) {
            const target = path.join(root, ...rel.split('/'));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            currentStream = openOutputStream(target, header.mode);
            extracted.push(rel);
          }
          remaining = header.size;
          if (remaining === 0) {
            await closeCurrentStream();
            state = padding > 0 ? 'pad' : 'header';
          } else {
            state = 'body';
          }
        } else if (state === 'body') {
          const take = Math.min(remaining, buf.length);
          const slice = buf.subarray(0, take);
          buf = buf.subarray(take);
          remaining -= take;
          if (metaKind) {
            metaChunks.push(Buffer.from(slice));
          } else if (currentStream) {
            if (streamError) throw streamError;
            if (!currentStream.write(slice)) {
              const stream = currentStream;
              await new Promise<void>((resolve, reject) => {
                if (streamError) return reject(streamError);
                const onDrain = () => {
                  stream.removeListener('error', onErr);
                  resolve();
                };
                const onErr = (err: Error) => {
                  stream.removeListener('drain', onDrain);
                  reject(err);
                };
                stream.once('drain', onDrain);
                stream.once('error', onErr);
              });
            }
          }
          if (remaining === 0) {
            if (metaKind === 'L') {
              nextName = Buffer.concat(metaChunks).toString('utf8').replace(/\0+$/, '');
            } else if (metaKind === 'x') {
              nextName = parsePaxPath(Buffer.concat(metaChunks));
            }
            metaKind = '';
            metaChunks = [];
            await closeCurrentStream();
            state = padding > 0 ? 'pad' : 'header';
          }
        } else if (state === 'pad') {
          const skip = Math.min(padding, buf.length);
          buf = buf.subarray(skip);
          padding -= skip;
          if (padding === 0) state = 'header';
        }
      }
    }
    if (streamError) throw streamError;
    if (state === 'body' || remaining > 0 || state === 'pad' || padding > 0 || (state === 'header' && buf.length > 0)) {
      throw new Error('tar.gz 归档被截断，解压不完整');
    }
    return extracted;
  } catch (err) {
    if (currentStream) {
      currentStream.destroy();
      currentStream = null;
    }
    if (currentFile) {
      try {
        if (fs.lstatSync(currentFile).isFile()) fs.rmSync(currentFile, { force: true });
      } catch {
        // 清理失败不掩盖原错误。
      }
    }
    throw err;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    input.destroy();
    gunzip.destroy();
  }
}
