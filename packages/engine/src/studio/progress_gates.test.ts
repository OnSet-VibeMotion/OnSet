import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { recordFlow } from '../flow';
import {
  assertCoverAfterFilm,
  assertStoryboardGateUnlocked,
  confirmGateFromChat,
  readGates,
  recordGate,
  storyboardGateFor,
} from './progress';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

/** 一个记下了流程（缺省口播）的项目，带着给定的文件。 */
function project(files: Record<string, string>, flowID = 'speech'): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-gates-')));
  recordFlow(root, { id: flowID, canvas: 'vertical-3x4' });
  roots.push(root);
  for (const [name, body] of Object.entries(files)) write(root, name, body);
  return root;
}

function write(root: string, name: string, body: string): void {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

const scene = '{"id":"scene-001","duration_seconds":1,"output":"out.mp4"}';
const speechPlan = { 'production/scene-plan.json': '{}', 'production/treatment.md': '# 处理方案' };
const beatPlan = { 'production/beat/plan.json': '{}' };

describe('storyboard gate', () => {
  it('finds the storyboard gate of the route, none for song or unrecorded projects', () => {
    expect(storyboardGateFor(project({}, 'speech'))?.id).toBe('gate-storyboard');
    expect(storyboardGateFor(project({}, 'beat'))?.id).toBe('gate-beat-storyboard');
    expect(storyboardGateFor(project({}, 'song'))).toBeNull();
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-gates-')));
    roots.push(bare);
    expect(storyboardGateFor(bare)).toBeNull();
  });

  // 2026-12 实测：mcode 写好 17 镜没请用户看分镜，直接以 smoke test 名义 scene_run。
  it('blocks the first render, smoke tests included, until the storyboard is confirmed', () => {
    const root = project({ ...speechPlan, 'scenes/scene-001/scene.json': scene });
    expect(() => assertStoryboardGateUnlocked(root, false)).toThrow('分镜还没经用户确认');
    expect(() => assertStoryboardGateUnlocked(root, true)).toThrow('studio_show({"page": "storyboard"');
    recordGate(root, 'gate-storyboard');
    expect(() => assertStoryboardGateUnlocked(root, false)).not.toThrow();
    expect(() => assertStoryboardGateUnlocked(root, true)).not.toThrow();
  });

  it('gates the beat storyboard the same way', () => {
    const root = project({ ...beatPlan, 'scenes/scene-001/scene.json': scene }, 'beat');
    expect(() => assertStoryboardGateUnlocked(root, true)).toThrow('gate-beat-storyboard');
    recordGate(root, 'gate-beat-storyboard');
    expect(() => assertStoryboardGateUnlocked(root, true)).not.toThrow();
  });

  it('lets single-scene rework through after confirmation, but re-gates full batches on edits', () => {
    const root = project({ ...speechPlan, 'scenes/scene-001/scene.json': scene });
    recordGate(root, 'gate-storyboard');
    write(root, 'production/scene-plan.json', '{"scenes":[]}');
    // 确认后又改过分镜：单镜重做（scene_run / only_scenes）放行，全量批量要重新确认。
    expect(() => assertStoryboardGateUnlocked(root, false)).not.toThrow();
    expect(() => assertStoryboardGateUnlocked(root, true)).toThrow('又改过');
    recordGate(root, 'gate-storyboard');
    expect(() => assertStoryboardGateUnlocked(root, true)).not.toThrow();
  });

  it('never blocks projects without a storyboard gate', () => {
    // 歌曲讲解的路线沿用口播，但做法里没有分镜审核关（提示词没有那一段），不由硬闸拦。
    expect(() => assertStoryboardGateUnlocked(project({}, 'song'), true)).not.toThrow();
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-gates-')));
    roots.push(bare);
    expect(() => assertStoryboardGateUnlocked(bare, true)).not.toThrow();
  });

  // 问题卡片（studio_ask）的选项答案不算明确确认：摘要形状的消息不能用来记关卡。
  it('rejects gate confirmations quoted from question card answers', () => {
    const root = project({ ...speechPlan });
    const summary = '已完成「分镜确认」（1/1 题）：\n1. [分镜]：确认，开始渲染';
    expect(() => confirmGateFromChat(root, summary, '确认，开始渲染')).toThrow('问题卡片的选择不算明确确认');
    expect(readGates(root)['gate-storyboard']).toBeUndefined();
    // 用户亲口打出的同样的话照常记。
    const { gate } = confirmGateFromChat(root, '分镜看过了，确认，开始渲染', '确认，开始渲染');
    expect(gate).toBe('gate-storyboard');
    expect(readGates(root)['gate-storyboard'].said).toBe('确认，开始渲染');
  });
});

describe('cover order', () => {
  // 2026-12 实测：等用户配乐的空档里提前做了三张封面并返修，占掉该轮 45% 的 token。
  it('blocks covers before the film exists in film pipelines', () => {
    const root = project({ ...speechPlan, 'scenes/scene-001/scene.json': scene });
    expect(() => assertCoverAfterFilm(root)).toThrow('封面要依据成片制作');
    write(root, 'production/audio/candidate.mp4', 'fake');
    expect(() => assertCoverAfterFilm(root)).not.toThrow();
  });

  it('accepts final.mp4 as the film and gates beat projects too', () => {
    const beatRoot = project({ ...beatPlan }, 'beat');
    expect(() => assertCoverAfterFilm(beatRoot)).toThrow('封面要依据成片制作');
    write(beatRoot, 'final.mp4', 'fake');
    expect(() => assertCoverAfterFilm(beatRoot)).not.toThrow();
  });

  it('leaves standalone cover work outside film pipelines alone', () => {
    // 歌曲讲解的路线沿用口播（含发布站）：同样等成片，final.mp4 出来即放行。
    const songRoot = project({}, 'song');
    expect(() => assertCoverAfterFilm(songRoot)).toThrow('封面要依据成片制作');
    write(songRoot, 'final.mp4', 'fake');
    expect(() => assertCoverAfterFilm(songRoot)).not.toThrow();
    // 没有流程记录的目录（独立做封面的场景）不拦。
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'onset-gates-')));
    roots.push(bare);
    expect(() => assertCoverAfterFilm(bare)).not.toThrow();
  });
});
