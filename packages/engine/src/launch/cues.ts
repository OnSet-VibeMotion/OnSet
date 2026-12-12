/**
 * 产品发布赛道镜头帧区间换算器：根据 storyboard.json 计算精确整数帧时长，
 * 写入 scenes/<id>/scene.json 并落盘 production/launch/cues.json。
 *
 * 在纯音乐+音效无旁白（music_sfx）模式下，保证纯视觉镜头拥有合法的 scene.json
 * 与空 transcription.srt，不强迫填写长段口播台词即可直接通过 scene.load() 与渲染。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { compareBytes, marshalIndent } from '../gojson';
import { canvasOf, contained, load as loadScene, sceneToJSON } from '../scene';
import { readLaunchBrief, readLaunchStoryboard } from './store';
import { LaunchCuesFile, type LaunchCuesSummary, type LaunchSceneCue, LaunchStoryboardFile } from './types';

export interface ApplyLaunchCuesOptions {
  /** 只核对不写文件（存在漂移时报错）。 */
  check?: boolean;
  /** 显式覆盖帧率；缺省从 frame.md 读取。 */
  fps?: number;
}

export interface ApplyLaunchCuesResult {
  summary: LaunchCuesSummary;
  updated_scenes: number;
  created_empty_srt: number;
  cues_path: string;
}

function roundDuration(frames: number, fps: number): number {
  return Number((frames / fps).toFixed(6));
}

function resolveFps(root: string, explicitFps?: number): number {
  if (explicitFps !== undefined && explicitFps > 0) {
    if (!Number.isInteger(explicitFps)) throw new Error(`fps 必须是正整数：${explicitFps}`);
    return explicitFps;
  }
  try {
    return canvasOf(root, 'frame.md').fps;
  } catch {
    return 30;
  }
}

export function launchCuesPath(root: string): string {
  return path.join(root, LaunchCuesFile);
}

/** 读取已生成的 production/launch/cues.json；不存在或格式不完整时返回 null。 */
export function readLaunchCues(root: string): LaunchCuesSummary | null {
  const file = launchCuesPath(root);
  if (!fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LaunchCuesSummary>;
    if (
      raw?.schema !== 1 ||
      typeof raw.fps !== 'number' ||
      raw.fps <= 0 ||
      typeof raw.total_frames !== 'number' ||
      raw.total_frames <= 0 ||
      !Array.isArray(raw.scenes)
    ) {
      return null;
    }
    return raw as LaunchCuesSummary;
  } catch {
    return null;
  }
}

/** 按 storyboard.json 计算全片精确帧表并写入/核对各镜头 scene.json。 */
export function applyLaunchCues(
  root: string,
  scenesRelOrAbs: string,
  opts: ApplyLaunchCuesOptions = {},
): ApplyLaunchCuesResult {
  const absRoot = fs.realpathSync(root);
  const briefRes = readLaunchBrief(absRoot);
  const sbRes = readLaunchStoryboard(absRoot, briefRes.brief);
  if (!sbRes.storyboard) {
    const detail = sbRes.result.errors.length > 0 ? sbRes.result.errors.join('；') : `找不到 ${LaunchStoryboardFile}`;
    throw new Error(`无法读取有效的产品发布分镜表：${detail}`);
  }
  const sb = sbRes.storyboard;
  const storyboardBytes = fs.readFileSync(sbRes.path);
  const storyboardSha = crypto.createHash('sha256').update(storyboardBytes).digest('hex');
  const fps = resolveFps(absRoot, opts.fps);

  const scenesRoot = path.isAbsolute(scenesRelOrAbs)
    ? path.resolve(scenesRelOrAbs)
    : path.resolve(absRoot, scenesRelOrAbs);
  if (!fs.existsSync(scenesRoot) || !fs.statSync(scenesRoot).isDirectory()) {
    throw new Error(`镜头目录不存在：${scenesRelOrAbs}`);
  }

  // 与 schedule.plan / concat 保持完全一致的字典序，避免全局帧表与实际拼接顺序错位。
  const dirs = fs
    .readdirSync(scenesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort(compareBytes);
  const expectedIds = sb.shots.map((s) => s.id);
  const expectedSorted = [...expectedIds].sort(compareBytes);
  if (expectedIds.some((id, i) => id !== expectedSorted[i])) {
    throw new Error(
      `storyboard.json 中的镜头编号必须严格按字典序排列（例如 scene-001、scene-002…），以与拼接顺序一致；当前顺序：${expectedIds.join('、')}`,
    );
  }
  if (dirs.length !== expectedIds.length || dirs.some((d, i) => d !== expectedIds[i])) {
    throw new Error(
      `scenes 目录下的镜头（${dirs.join('、') || '空'}）与分镜表（${expectedIds.join('、')}）不一致；请先用 scene_prepare() 创建全部镜头`,
    );
  }

  const problems: string[] = [];
  const plannedScenes: LaunchSceneCue[] = [];
  const pendingWrites: Array<{ file: string; body: string; isSrt?: boolean }> = [];
  let cursor = 0;

  for (const shot of sb.shots) {
    const frames = Math.max(1, goRound(shot.duration_seconds * fps));
    const startFrame = cursor;
    const endFrameExclusive = cursor + frames;
    cursor = endFrameExclusive;
    const exactDuration = roundDuration(frames, fps);

    const sceneDir = path.join(scenesRoot, shot.id);
    const sceneJsonFile = path.join(sceneDir, 'scene.json');
    if (!fs.existsSync(sceneJsonFile)) {
      throw new Error(`镜头 ${shot.id} 缺少 scene.json`);
    }

    const rawObj = JSON.parse(fs.readFileSync(sceneJsonFile, 'utf8')) as Record<string, unknown>;
    const transcriptRel =
      typeof rawObj.transcript === 'string' && rawObj.transcript.trim()
        ? rawObj.transcript.trim()
        : 'transcription.srt';
    // 先校验 transcript 路径严格位于镜头目录内（阻止 ..、绝对路径及符号链接逃逸），再判断是否创建空字幕。
    const transcriptFile = contained(sceneDir, transcriptRel, 'transcript');
    const missingEmptySrt = sb.audio_mode === 'music_sfx' && !fs.existsSync(transcriptFile);

    if (opts.check) {
      if (missingEmptySrt) {
        problems.push(`${shot.id} 缺少字幕占位文件 ${transcriptRel}`);
      } else {
        const loaded = loadScene(sceneDir);
        if (Math.abs(loaded.duration_seconds - exactDuration) > 1e-6) {
          problems.push(
            `${shot.id} 的 duration_seconds 为 ${loaded.duration_seconds}，应为 ${exactDuration}（${frames} 帧）`,
          );
        }
      }
    } else {
      if (missingEmptySrt) {
        pendingWrites.push({ file: transcriptFile, body: '', isSrt: true });
      }
      const needsDurationUpdate =
        typeof rawObj.duration_seconds !== 'number' || Math.abs(rawObj.duration_seconds - exactDuration) > 1e-6;
      const needsTranscriptField = typeof rawObj.transcript !== 'string' || !rawObj.transcript.trim();
      const needsTextField = typeof rawObj.text !== 'string' || !rawObj.text.trim();
      if (needsDurationUpdate || needsTranscriptField || needsTextField) {
        const updatedRaw = {
          ...rawObj,
          duration_seconds: exactDuration,
          transcript: transcriptRel,
          text: needsTextField ? shot.headline : rawObj.text,
        };
        const tempBody = marshalIndent(updatedRaw) + '\n';
        pendingWrites.push({ file: sceneJsonFile, body: tempBody });
      }
    }

    const sfxCues = (shot.sfx_cues ?? []).map((c) => {
      const localFrame = Math.min(frames - 1, Math.max(0, goRound(c.at_seconds * fps)));
      return {
        global_frame: startFrame + localFrame,
        local_frame: localFrame,
        cue: c.cue,
        kind: c.kind ?? ('custom' as const),
      };
    });

    plannedScenes.push({
      id: shot.id,
      act: shot.act,
      start_frame: startFrame,
      end_frame_exclusive: endFrameExclusive,
      frames,
      duration_seconds: exactDuration,
      sfx_cues: sfxCues,
    });
  }

  if (opts.check && problems.length > 0) {
    throw new Error(`产品发布镜头时长核对未通过：\n  - ${problems.join('\n  - ')}`);
  }

  const summary: LaunchCuesSummary = {
    schema: 1,
    fps,
    audio_mode: sb.audio_mode,
    total_frames: cursor,
    total_duration_seconds: roundDuration(cursor, fps),
    storyboard_sha256: storyboardSha,
    scenes: plannedScenes,
  };

  let updatedScenes = 0;
  let createdEmptySrt = 0;
  const cuesPath = launchCuesPath(absRoot);

  if (!opts.check) {
    for (const write of pendingWrites) {
      if (write.isSrt) {
        if (!fs.existsSync(write.file)) {
          atomicWrite(write.file, write.body, 0o644);
          createdEmptySrt++;
        }
        continue;
      }
      atomicWrite(write.file, write.body, 0o644);
      // 写回后经 scene.load() 校验并按规范字段顺序复核。
      const loaded = loadScene(path.dirname(write.file));
      atomicWrite(write.file, marshalIndent(sceneToJSON(loaded)) + '\n', 0o644);
      updatedScenes++;
    }
    atomicWrite(cuesPath, marshalIndent(summary) + '\n', 0o644);
  }

  return {
    summary,
    updated_scenes: updatedScenes,
    created_empty_srt: createdEmptySrt,
    cues_path: cuesPath,
  };
}
