import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '../gojson';
import { BreezeModelSHA256, BreezeWindowsVersion } from '../windowsruntime/breeze';

const sha = (bytes: string | Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

/** 仅受管理的 Windows Breeze。缓存与现有分段原件跟随同一项目，模型与运行时均有固定指纹。 */
export function segmentCacheEntry(
  output: string,
  text: string,
  voice: string,
  reference: string,
  args: string[],
  launcher?: string,
): string | undefined {
  try {
    const directory = path.join(path.dirname(path.resolve(output)), '.onset-voice-cache');
    fs.mkdirSync(directory, { recursive: true });
    if (!fs.lstatSync(directory).isDirectory()) return;
    const parameters: string[] = [];
    for (let index = 0; index < args.length; index++) {
      const option = args[index];
      if (option === '--join_audio') {
        parameters.push(option);
        continue;
      }
      const value = args[++index];
      if (!['--output_path', '--text_file', '--ref_audio'].includes(option)) parameters.push(option, value);
    }
    const key = sha(
      marshal({
        schema: 2,
        model: BreezeModelSHA256,
        runtime: BreezeWindowsVersion,
        text,
        voice,
        reference_sha256: sha(fs.readFileSync(reference)),
        adapter_sha256: launcher
          ? sha(
              Buffer.concat([
                fs.readFileSync(launcher),
                fs.readFileSync(path.join(path.dirname(launcher), 'breeze-tts.cjs')),
              ]),
            )
          : undefined,
        parameters,
      }),
    );
    return path.join(directory, key);
  } catch {
    return undefined;
  }
}

export function restoreSegment(entry: string, destination: string): boolean {
  try {
    if (!fs.lstatSync(entry).isDirectory()) return false;
    const raw = path.join(entry, 'raw.wav');
    const sum = path.join(entry, 'sha256.txt');
    if (!fs.lstatSync(raw).isFile() || !fs.lstatSync(sum).isFile()) return false;
    const bytes = fs.readFileSync(raw);
    if (sha(bytes) !== fs.readFileSync(sum, 'utf8').trim()) return false;
    fs.writeFileSync(destination, bytes, { flag: 'wx' });
    return true;
  } catch {
    return false;
  }
}

/** 只在调用方完成音频解码验收后发布。失败不会覆盖另一进程已验收的分段。 */
export function saveSegment(entry: string, source: string): void {
  let stage = '';
  try {
    if (fs.existsSync(entry) || !fs.lstatSync(path.dirname(entry)).isDirectory()) return;
    stage = fs.mkdtempSync(path.join(path.dirname(entry), '.incoming-'));
    const bytes = fs.readFileSync(source);
    fs.writeFileSync(path.join(stage, 'raw.wav'), bytes);
    fs.writeFileSync(path.join(stage, 'sha256.txt'), sha(bytes) + '\n');
    fs.renameSync(stage, entry);
  } catch {
    // 缓存不可写或别的进程先发布时，保留本次配音的原始记录。
  } finally {
    if (stage) {
      try {
        fs.rmSync(stage, { recursive: true, force: true });
      } catch {
        /* 临时目录不会被当作缓存条目。 */
      }
    }
  }
}
