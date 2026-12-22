/**
 * validate_video（onset validate video）：按机器可判定的规格校验静音母版与成片产物。
 */
import * as mediaprobe from '@onset/engine/mediaprobe';
import { currentEnvironment } from './cli';
import { canvasFromProject, parseCanvas } from './media_parse';
import { bool, num, str } from './ops/common';
import { defineOp } from './ops/op';

defineOp({
  name: 'validate_video',
  cli: ['validate', 'video'],
  summary: '校验视频产物规格',
  description: `按机器可判定的规格校验一个视频，用于静音母版和成片验收。

检查项与不给的默认值：
  分辨率        取项目 frame.md 的 canvas；"canvas": "1080x1920" 可覆盖
  帧率          同上取 canvas.fps；fps 可覆盖
  视频编码      默认 h264，codec 可覆盖，"codec": "" 关闭该项检查
  像素格式      默认 yuv420p，pixel_format 同上
  时长/帧数/音轨 默认不检查，由对应参数开启

不符项会一次全部列出，不是报第一条就停——逐条修再重跑一轮代价太高。

三个开关代价明显更高，默认关闭：
  expect_frames    精确统计帧数，完整解码一遍。容器声明的 nb_frames 可能缺失
                   或不准，要断言「总帧数等于冻结时间轴」时必须用它。
  decode           完整解码一遍，发现截断和损坏。仅读流头的检查发现不了：
                   moov 在文件头时，截断一半的文件照样能读出正确规格。
  check_frame_zero 检查第 0 帧是否空白帧，对应 frame.md 的
                   black_or_blank_frame_zero 禁令。抖音类平台拿第 0 帧做封面。

有不符项或检查跑不起来时失败（缺 ffprobe/ffmpeg 时会说明）。
「检查跑不起来」（文件读不了、工具缺失）和「检查跑了但不合格」在 report_json
里是能区分的：前者不产出报告文件，后者产出 ok=false 的完整报告。

判断结果请读结构化结果或 report_json 写出的文件，不要解析中文输出。`,
  examples: [
    '# 静音母版：画幅取自 frame.md，断言无音轨且能完整解码',
    'validate_video({"video": "production/silent-master.mp4", "silent": true, "decode": true})',
    '# 成片：断言总帧数、48kHz 双声道，并检查第 0 帧封面',
    'validate_video({"video": "final.mp4", "expect_frames": 8340, "audio": true, "check_frame_zero": true, "report_json": "production/final-check.json"})',
    '# 脱离项目使用，显式给画幅',
    'validate_video({"video": "clip.mp4", "canvas": "1080x1920", "fps": 30})',
  ],
  params: {
    video: { type: 'string', description: '要校验的视频', required: true, positional: 0 },
    project_root: { type: 'string', description: '项目根目录，缺省为当前目录；用于从 frame.md 反查画幅' },
    canvas: { type: 'string', description: '画幅覆盖值，写成 宽x高（如 1080x1920）；不传则读项目 frame.md' },
    fps: { type: 'integer', description: '帧率覆盖值；不传则读 frame.md 的 canvas.fps' },
    codec: { type: 'string', description: '期望的视频编码；传空串关闭该项检查', default: 'h264' },
    pixel_format: { type: 'string', description: '期望的像素格式；传空串关闭该项检查', default: 'yuv420p' },
    duration: { type: 'number', description: '期望时长（秒），0 表示不检查' },
    duration_tolerance: { type: 'number', description: '时长允许偏差（秒），有限非负数', default: 0.15 },
    expect_frames: { type: 'integer', description: '期望总帧数，0 表示不检查；开启后会完整解码一遍精确统计' },
    silent: { type: 'boolean', description: '断言没有音轨，用于镜头产物和静音母版' },
    audio: { type: 'boolean', description: '断言有音轨，用于混音后的成片；与 silent 互斥' },
    sample_rate: { type: 'integer', description: '配合 audio 断言采样率，0 表示不检查', default: 48000 },
    channels: { type: 'integer', description: '配合 audio 断言声道数，0 表示不检查', default: 2 },
    decode: { type: 'boolean', description: '完整解码一遍确认没有截断或损坏；代价与文件长度成正比' },
    check_frame_zero: { type: 'boolean', description: '检查第 0 帧是否空白帧，交付封面前必查' },
    report_json: { type: 'string', description: '把校验结果写成 JSON 报告到该路径；判断结果应读它而不是解析文字输出' },
  },
  run: (p, { out }) => {
    const video = str(p.video);
    const silent = bool(p.silent);
    const withAudio = bool(p.audio);
    if (silent && withAudio) throw new Error('silent 与 audio 互斥：一个断言没有音轨，一个断言有');
    const rootDir = str(p.project_root) !== '' ? str(p.project_root) : '.';
    const expectFrames = num(p.expect_frames);
    const fps = num(p.fps);
    const spec: mediaprobe.Spec = {
      codec: str(p.codec),
      pixelFormat: str(p.pixel_format),
      durationSeconds: num(p.duration),
      tolerance: num(p.duration_tolerance),
      frames: expectFrames,
    };
    if (str(p.canvas) !== '') {
      const [width, height] = parseCanvas(str(p.canvas));
      spec.widthPx = width;
      spec.heightPx = height;
      spec.fps = fps;
    } else {
      const canvas = canvasFromProject(rootDir);
      spec.widthPx = canvas.widthPx;
      spec.heightPx = canvas.heightPx;
      spec.fps = canvas.fps;
      if (fps > 0) spec.fps = fps;
    }
    if (silent) {
      spec.audio = mediaprobe.AudioAbsent;
    } else if (withAudio) {
      spec.audio = mediaprobe.AudioPresent;
      spec.sampleRate = num(p.sample_rate);
      spec.channels = num(p.channels);
    }
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    const report = toolchain.verify(video, {
      spec,
      exactFrames: expectFrames > 0,
      decode: bool(p.decode),
      checkFrameZero: bool(p.check_frame_zero),
    });
    if (str(p.report_json) !== '') mediaprobe.writeReportJSON(report, str(p.report_json));
    for (const hint of report.hints ?? []) out.write(`提示：${hint}\n`);
    if (!report.ok) throw new Error(`视频规格校验未通过：${video}\n  - ${(report.problems ?? []).join('\n  - ')}`);
    out.write(`视频规格校验通过：${video}\n`);
    return { data: { ok: true, video, media: report.media, hints: report.hints ?? [] } };
  },
});
