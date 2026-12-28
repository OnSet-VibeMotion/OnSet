/**
 * CLI-only camera-tracked 3D spatial audio listener operation (exact +0 B Compact MCP Core delta).
 * Inspired by MIT sfxwright v0.36.1; zero third-party binaries or GPL code.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DefaultCutCrossfadeMs,
  DefaultCutPositionThresholdM,
  DefaultCutThresholdDeg,
  parseSourcePosition,
  spatializeWavBuffer,
} from '@onset/engine/foley';
import { atomicWrite } from '@onset/engine/fsutil';
import { formatFixed } from '@onset/engine/gofmt';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import { rejectInputOutputConflicts } from './sfx_auto_cmd';

function requiredFile(raw: unknown, label: string): string {
  const file = str(raw).trim();
  if (!file) throw new ParamError(`${label} 不能为空`);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new ParamError(`${label} 不存在或不是文件：${file}`);
  return path.resolve(file);
}

function resolveOutWav(raw: unknown): string {
  const file = str(raw).trim();
  if (!file) throw new ParamError('--out 输出 WAV 路径不能为空');
  if (file.includes('\0')) throw new ParamError('--out 输出路径不能包含 NUL 字符');
  if (!path.isAbsolute(file) && file.split(/[\\/]/).includes('..')) {
    throw new ParamError(`输出路径不允许包含 ..：${file}`);
  }
  return path.resolve(file);
}

defineOp({
  name: 'sfx_spatialize',
  cli: ['sfx', 'spatialize'],
  scopes: ['cli'],
  summary: '按相机轨迹对 WAV 做 3D 空间化（ITD/ILD/距离衰减）与硬切去啾音淡变',
  description:
    '纯 Node 确定性立体声空间化：读取 16-bit PCM WAV 与相机轨迹 JSON（position/forward/up 或 yaw/pitch/roll），逐采样计算听者坐标系方位角、仰角、反比距离衰减、Woodworth ITD 分数延迟与 ILD 声像，并自动检测硬切（角跳变或位置跳变）插入余弦淡变窗口消除切镜啾音（de-chirp）。',
  examples: [
    'sfx_spatialize({"wav": "sfx.wav", "camera": "camera.json", "source": "2.5,0,-1.0", "out": "spatial.wav", "cut_threshold_deg": 35})',
  ],
  params: {
    wav: { type: 'string', description: '输入 16-bit PCM WAV 路径（单声道或立体声）', required: true, positional: 0 },
    camera: { type: 'string', description: '相机轨迹 JSON 路径（数组或 { fps, frames } 对象）', required: true },
    source: { type: 'string', description: '3D 声源世界坐标 "x,y,z"（米，右手 Y-up）', required: true },
    out: { type: 'string', description: '输出立体声 16-bit PCM WAV 路径', required: true },
    cut_threshold_deg: {
      type: 'number',
      description: '硬切检测相邻帧角度阈值（度，默认 35）',
      default: DefaultCutThresholdDeg,
    },
    cut_position_m: {
      type: 'number',
      description: '硬切检测相邻帧位移阈值（米，默认 2.5）',
      default: DefaultCutPositionThresholdM,
    },
    crossfade_ms: {
      type: 'number',
      description: '切镜去啾音余弦交叉淡变时长（毫秒，默认 12）',
      default: DefaultCutCrossfadeMs,
    },
    fps: { type: 'number', description: '轨迹缺省帧率（默认 30）', default: 30 },
  },
  run: (p, { out }) => {
    const wavPath = requiredFile(p.wav, '输入 WAV');
    const cameraPath = requiredFile(p.camera, '相机轨迹 JSON');
    const outPath = resolveOutWav(p.out);
    rejectInputOutputConflicts(
      [
        ['输入 WAV', wavPath],
        ['相机轨迹', cameraPath],
      ],
      [['输出 WAV', outPath]],
    );
    const source = parseSourcePosition(str(p.source));
    const cutThresholdDeg = num(p.cut_threshold_deg);
    const cutPositionM = num(p.cut_position_m);
    const crossfadeMs = num(p.crossfade_ms);
    const fps = num(p.fps);
    if (!Number.isFinite(cutThresholdDeg) || cutThresholdDeg <= 0 || cutThresholdDeg > 180) {
      throw new ParamError('--cut-threshold-deg 必须在 (0, 180] 范围内');
    }
    if (!Number.isFinite(cutPositionM) || cutPositionM <= 0) {
      throw new ParamError('--cut-position-m 必须是正数');
    }
    if (!Number.isFinite(crossfadeMs) || crossfadeMs < 0 || crossfadeMs > 250) {
      throw new ParamError('--crossfade-ms 必须在 [0, 250] 范围内');
    }
    if (!Number.isFinite(fps) || fps <= 0) {
      throw new ParamError('--fps 必须是正数');
    }
    let trajectory: unknown;
    try {
      trajectory = JSON.parse(fs.readFileSync(cameraPath, 'utf8'));
    } catch (err) {
      throw new ParamError(`相机轨迹 JSON 解析失败（${cameraPath}）：${(err as Error).message}`);
    }
    const res = spatializeWavBuffer(fs.readFileSync(wavPath), source, trajectory as any, {
      fps,
      cutThresholdDeg,
      cutPositionThresholdM: cutPositionM,
      crossfadeMs,
    });
    atomicWrite(outPath, res.wav);
    const data = {
      out_path: outPath,
      wav_sha256: res.wav_sha256,
      source,
      ...res.report,
    };
    out.write(
      `空间化完成：${outPath}（${data.sample_rate}Hz/${data.frames} 帧，方位 ${formatFixed(data.min_azimuth_deg, 2)}°..${formatFixed(data.max_azimuth_deg, 2)}°，` +
        `硬切 ${data.cuts.length} 处，峰值 ${formatFixed(data.peak_dbfs, 2)} dBFS）\n`,
    );
    return { data };
  },
});
