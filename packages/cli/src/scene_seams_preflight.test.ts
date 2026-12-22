/**
 * scene_run_all 渲染后只读接缝预检（seam_checks / seam_hint）与 --auto-seams 端到端测试。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as review from '@onset/engine/review';
import * as scene from '@onset/engine/scene';
import { describe, expect, it, vi } from 'vitest';
import { execute } from './cli';
import { Buffer, hasFfmpeg, lookPath, makeClip, setenv, tempDir } from './testutil';

const skip = !hasFfmpeg;

/** 假 codex 渲染器：普通渲染产出纯色 clip；修接缝渲染把开头 10 帧换成 seam/plate.png。 */
function fakeSeamAwareRenderer(binDir: string): void {
  const ffmpeg = lookPath('ffmpeg');
  if (process.platform === 'win32') {
    const seamArgs = [
      '-v',
      'error',
      '-y',
      '-loop',
      '1',
      '-framerate',
      '30',
      '-i',
      'seam/plate.png',
      '-i',
      'seam/before.mp4',
      '-filter_complex',
      '[0:v]scale=320:240,format=yuv420p,trim=end_frame=10,setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=10,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-an',
      'out.mp4',
    ];
    fs.writeFileSync(path.join(binDir, 'codex.cmd'), '@echo off\r\nnode "%~dp0\\codex-fake.cjs" %*\r\n');
    fs.writeFileSync(
      path.join(binDir, 'codex-fake.cjs'),
      `const fs=require('node:fs');console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'[[USER_MESSAGE]]视频已渲染完成'}}));require('node:child_process').execFileSync(${JSON.stringify(ffmpeg)},${JSON.stringify(seamArgs)},{windowsHide:true});\n`,
    );
    return;
  }
  const script =
    '#!/bin/sh\nset -eu\n' +
    'printf \'%s\\n\' \'{"type":"item.completed","item":{"type":"agent_message","text":"[[USER_MESSAGE]]视频已渲染完成"}}\'\n' +
    `'${ffmpeg}' -v error -y -loop 1 -framerate 30 -i seam/plate.png -i seam/before.mp4 -filter_complex "[0:v]scale=320:240,format=yuv420p,trim=end_frame=10,setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=10,setpts=PTS-STARTPTS[b];[a][b]concat=n=2:v=1[v]" -map "[v]" -c:v libx264 -pix_fmt yuv420p -an out.mp4\n`;
  fs.writeFileSync(path.join(binDir, 'codex'), script, { mode: 0o755 });
}

function makeHandoffProject(colors: [string, string]): { root: string; scenesDir: string; reportPath: string } {
  const root = tempDir();
  fs.writeFileSync(path.join(root, 'frame.md'), '---\ncanvas:\n  width_px: 320\n  height_px: 240\n  fps: 30\n---\n');
  fs.writeFileSync(path.join(root, 'onset.conf'), 'ORCHESTRATOR=codex\nRENDERER=codex\nMEMORY=off\n');
  const scenesDir = path.join(root, 'scenes');
  const ids = ['scene-001', 'scene-002'] as const;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    const dir = path.join(scenesDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'transcript.srt'),
      '1\n00:00:00,000 --> 00:00:01,000\nx\n\n2\n00:00:01,000 --> 00:00:02,000\ny\n',
    );
    const json: Record<string, unknown> = {
      id,
      duration_seconds: 1,
      output: 'out.mp4',
      transcript: 'transcript.srt',
      text: '内容',
      timing:
        i === 0
          ? {
              fps: 30,
              start_frame: 0,
              end_frame_exclusive: 30,
              plan: 'a'.repeat(64),
              exit: { peer: 'scene-002', device: 'flood', bridge: '红色铺满画面', style_shift: 'sweep' },
            }
          : {
              fps: 30,
              start_frame: 30,
              end_frame_exclusive: 60,
              plan: 'a'.repeat(64),
              enter: { peer: 'scene-001', device: 'flood', bridge: '红色铺满画面', style_shift: 'sweep' },
            },
    };
    fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(json));
    makeClip(path.join(dir, 'out.mp4'), `color=c=${colors[i]}:size=320x240:rate=30:duration=1`);
  }
  return { root, scenesDir, reportPath: path.join(root, 'production', 'run-report.json') };
}

describe.skipIf(skip)('scene run-all seam preflight and --auto-seams', () => {
  it('emits seam_checks and actionable seam_hint in run-report.json and stdout JSON without running repair by default', async () => {
    const { root, reportPath } = makeHandoffProject(['red', 'blue']);
    process.chdir(root);
    const origBytes = fs.readFileSync(path.join(root, 'scenes', 'scene-002', 'out.mp4'));
    const runSpy = vi.spyOn(scene, 'run').mockImplementation(async () => undefined);
    try {
      const out = new Buffer();
      const err = new Buffer();
      const code = await execute(
        ['scene', 'run-all', 'scenes/', '--force', '--retries', '0', '--report-json', reportPath, '--json'],
        out,
        err,
      );
      expect(code, err.text).toBe(0);
      const stdoutPayload = JSON.parse(out.text);
      expect(stdoutPayload.ok).toBe(true);
      expect(stdoutPayload.data.seam_checks).toHaveLength(1);
      expect(stdoutPayload.data.seam_checks[0]).toMatchObject({
        from: 'scene-001',
        to: 'scene-002',
        device: 'flood',
        style_shift: 'sweep',
        threshold: review.HandoffLooseDifference,
        needs_repair: true,
      });
      expect(stdoutPayload.data.seam_checks[0].difference).toBeGreaterThanOrEqual(review.HandoffLooseDifference);
      expect(stdoutPayload.data.seam_hint).toContain('run onset scene seams scenes/ --json');
      expect(stdoutPayload.data.auto_seams).toBeUndefined();

      const reportFile = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
      expect(reportFile.seam_checks).toEqual(stdoutPayload.data.seam_checks);
      expect(reportFile.seam_hint).toBe(stdoutPayload.data.seam_hint);
      // 默认只读：不修改 scene-002 的原产物，也不创建 seam/ 目录。
      expect(fs.readFileSync(path.join(root, 'scenes', 'scene-002', 'out.mp4')).equals(origBytes)).toBe(true);
      expect(fs.existsSync(path.join(root, 'scenes', 'scene-002', 'seam'))).toBe(false);
    } finally {
      runSpy.mockRestore();
    }
  });

  it('reports needs_repair=false and omits seam_hint when declared boundary already matches', async () => {
    const { root, reportPath } = makeHandoffProject(['red', 'red']);
    process.chdir(root);
    const runSpy = vi.spyOn(scene, 'run').mockImplementation(async () => undefined);
    try {
      const out = new Buffer();
      const err = new Buffer();
      const code = await execute(
        ['scene', 'run-all', 'scenes/', '--force', '--retries', '0', '--report-json', reportPath, '--json'],
        out,
        err,
      );
      expect(code, err.text).toBe(0);
      const data = JSON.parse(out.text).data;
      expect(data.seam_checks).toHaveLength(1);
      expect(data.seam_checks[0]).toMatchObject({
        from: 'scene-001',
        to: 'scene-002',
        device: 'flood',
        needs_repair: false,
      });
      expect(data.seam_checks[0].difference).toBeLessThan(review.HandoffLooseDifference);
      expect(data.seam_hint).toBeUndefined();
    } finally {
      runSpy.mockRestore();
    }
  });

  it('automatically runs scene seams when --auto-seams is passed and refreshes seam_checks', async () => {
    const { root, reportPath } = makeHandoffProject(['red', 'blue']);
    const binDir = tempDir();
    fakeSeamAwareRenderer(binDir);
    process.chdir(root);
    setenv('PATH', binDir + path.delimiter + path.dirname(lookPath('ffmpeg')));
    setenv('HOME', tempDir());

    const realSceneRun = scene.run;
    const runSpy = vi.spyOn(scene, 'run').mockImplementation(async (s, cfg, unsafe, env, out, tol, sig) => {
      // 普通批量渲染阶段直接沿用预置 clip；--auto-seams 触发的修接缝调用走真实 scene.run + 假 codex 渲染器。
      if (s.seam) return realSceneRun(s, cfg, unsafe, env, out, tol, sig);
    });
    try {
      const out = new Buffer();
      const err = new Buffer();
      const code = await execute(
        [
          'scene',
          'run-all',
          'scenes/',
          '--force',
          '--retries',
          '0',
          '--auto-seams',
          '--report-json',
          reportPath,
          '--json',
        ],
        out,
        err,
      );
      expect(code, err.text).toBe(0);
      const data = JSON.parse(out.text).data;
      expect(data.auto_seams?.seams).toHaveLength(1);
      expect(data.auto_seams.seams[0].status).toBe('fixed');
      expect(data.seam_checks).toHaveLength(1);
      expect(data.seam_checks[0].needs_repair).toBe(false);
      expect(data.seam_checks[0].difference).toBeLessThan(5);
      expect(data.seam_hint).toBeUndefined();

      const tc = mediaprobe.newToolchain(process.env as Record<string, string>);
      const diff = tc.frameDifferenceBetween(
        path.join(root, 'scenes', 'scene-001', 'out.mp4'),
        29 / 30,
        path.join(root, 'scenes', 'scene-002', 'out.mp4'),
        0,
      );
      expect(diff).toBeLessThan(5);
    } finally {
      runSpy.mockRestore();
    }
  });

  it('respects only_scenes scope under --auto-seams and still writes run-report.json when preflight fails', async () => {
    const { root, reportPath } = makeHandoffProject(['red', 'blue']);
    process.chdir(root);
    const origScene2 = fs.readFileSync(path.join(root, 'scenes', 'scene-002', 'out.mp4'));
    const runSpy = vi.spyOn(scene, 'run').mockImplementation(async () => undefined);
    try {
      // 只派发 scene-001 且开启 --auto-seams：严禁触发 scene-002 的修接缝渲染或改写 scene-002 产物。
      const out = new Buffer();
      const err = new Buffer();
      const code = await execute(
        [
          'scene',
          'run-all',
          'scenes/',
          '--only-scenes',
          'scene-001',
          '--force',
          '--retries',
          '0',
          '--auto-seams',
          '--report-json',
          reportPath,
          '--json',
        ],
        out,
        err,
      );
      expect(code, err.text).toBe(0);
      expect(fs.readFileSync(path.join(root, 'scenes', 'scene-002', 'out.mp4')).equals(origScene2)).toBe(true);
      expect(fs.existsSync(path.join(root, 'scenes', 'scene-002', 'seam'))).toBe(false);
      expect(JSON.parse(out.text).data.auto_seams).toBeUndefined();

      // 预检碰到损坏产物抛错时，仍必须在退出前落盘已完成批次的 run-report.json。
      const failReport = path.join(root, 'production', 'fail-report.json');
      fs.writeFileSync(path.join(root, 'scenes', 'scene-001', 'out.mp4'), 'corrupted-not-mp4');
      const out2 = new Buffer();
      const err2 = new Buffer();
      const code2 = await execute(
        ['scene', 'run-all', 'scenes/', '--force', '--retries', '0', '--report-json', failReport, '--json'],
        out2,
        err2,
      );
      expect(code2).not.toBe(0);
      expect(fs.existsSync(failReport)).toBe(true);
      expect(JSON.parse(fs.readFileSync(failReport, 'utf8')).counts.succeeded).toBe(2);
    } finally {
      runSpy.mockRestore();
    }
  });
});
