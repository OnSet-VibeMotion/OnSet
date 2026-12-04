import fs from 'node:fs';
import path from 'node:path';
import { recordFlow } from '@onset/engine/flow';
import { describe, expect, it } from 'vitest';
import { runIn, setenv, tempDir } from './testutil';

/**
 * 分镜审核与封面顺序的硬闸门（桌面/编排会话，经 ONSET_STUDIO_INBOX 识别）在操作层的接线。
 * 语义矩阵（确认、改过、单镜重做、无关卡流程）在引擎的 studio/progress_gates.test.ts。
 */

/** 一个记了口播流程、带一个镜头的项目。duration 传非整数帧时长时，过闸后会撞上帧对齐校验。 */
function project(duration: number): string {
  const root = tempDir();
  fs.writeFileSync(path.join(root, 'onset.conf'), 'RENDERER=codex\n');
  recordFlow(root, { id: 'speech', canvas: 'vertical-3x4' });
  fs.mkdirSync(path.join(root, 'production'), { recursive: true });
  fs.writeFileSync(path.join(root, 'production', 'scene-plan.json'), '{}');
  fs.writeFileSync(path.join(root, 'production', 'treatment.md'), '# 处理方案');
  const dir = path.join(root, 'scenes', 'scene-001');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'transcript.srt'), '1\n00:00:00,000 --> 00:00:01,000\nx\n');
  fs.writeFileSync(
    path.join(dir, 'scene.json'),
    `{"id":"scene-001","duration_seconds":${duration},"output":"out.mp4","transcript":"transcript.srt","text":"hello"}`,
  );
  fs.writeFileSync(path.join(dir, 'frame.md'), '---\ncanvas:\n  width_px: 1080\n  height_px: 1440\n  fps: 30\n---\n');
  return root;
}

function enterStudio(root: string): void {
  setenv('ONSET_STUDIO_INBOX', path.join(root, 'production', 'studio', 'inbox', 'turn-test'));
}

describe('storyboard hard gate on scene_run / scene_run_all', () => {
  // 2026-12 实测：mcode 写好 17 镜没请用户看分镜，直接以 smoke test 名义 scene_run。
  it('blocks scene_run (smoke tests included) and scene_run_all until the storyboard is confirmed', async () => {
    const root = project(1);
    enterStudio(root);
    const single = await runIn(root, ['scene', 'run', 'scenes/scene-001']);
    expect(single.code).toBe(1);
    expect(single.out).toContain('分镜还没经用户确认');
    expect(single.out).toContain('studio_show({"page": "storyboard"');
    const batch = await runIn(root, ['scene', 'run-all', 'scenes']);
    expect(batch.code).toBe(1);
    expect(batch.out).toContain('分镜还没经用户确认');
  });

  it('keeps terminal CLI automation (no studio inbox) off the gate', async () => {
    // 1.017 秒 × 30fps 不是整数帧：没闸门拦时会撞上帧对齐校验，证明流程走到了闸门之后。
    const root = project(1.017);
    const batch = await runIn(root, ['scene', 'run-all', 'scenes']);
    expect(batch.code).toBe(1);
    expect(batch.out).not.toContain('分镜还没经用户确认');
    expect(batch.out).toContain('整数帧');
  });
});

describe('cover order on hyperframes', () => {
  // 2026-12 实测：等用户配乐的空档里提前做了三张封面并返修，占掉该轮 45% 的 token。
  it('blocks covers/ work before the film exists, allows it after', async () => {
    const root = project(1);
    enterStudio(root);
    fs.mkdirSync(path.join(root, 'covers', 'src', 'douyin-1440x1080'), { recursive: true });
    const early = await runIn(root, ['hyperframes', 'check', 'covers/src/douyin-1440x1080']);
    expect(early.code).toBe(1);
    expect(early.out).toContain('封面要依据成片制作');
    // 成片出来后放行（假 CLI 回显参数、退出码 0）。
    fs.writeFileSync(path.join(root, 'final.mp4'), 'fake');
    const later = await runIn(root, ['hyperframes', 'check', 'covers/src/douyin-1440x1080']);
    expect(later.code).toBe(0);
    expect(later.out).not.toContain('封面要依据成片制作');
  });

  it('does not touch non-cover work in the session, nor covers from the plain CLI', async () => {
    const root = project(1);
    enterStudio(root);
    const sceneCheck = await runIn(root, ['hyperframes', 'check', 'scenes/scene-001']);
    expect(sceneCheck.code).toBe(0);
    const plain = tempDir();
    fs.writeFileSync(path.join(plain, 'onset.conf'), 'RENDERER=codex\n');
    fs.mkdirSync(path.join(plain, 'covers', 'src', 'x'), { recursive: true });
    const cli = await runIn(plain, ['hyperframes', 'snapshot', 'covers/src/x']);
    expect(cli.code).toBe(0);
    expect(cli.out).not.toContain('封面要依据成片制作');
  });
});
