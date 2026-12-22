/**
 * 导演质检四门禁子命令（归属 `review` 命令树，不加入 CompactCoreOps，+0 B 顶层 MCP Schema 预算）：
 * - `review_anti_slideshow`（`review anti-slideshow`）：反“PPT 幻灯片味”导演门禁
 * - `review_join_profile`（`review join-profile`）：32×18 RGB 流镜间过渡剖面分析
 * - `review_deliver_gate`（`review deliver-gate`）：成品 SHA-256 交付证据锁（支持签发与校验）
 * - `review_spatial_lint`（`review spatial-lint`）：免浏览器 Three.js 3D 空间静态预检
 */
import path from 'node:path';
import { formatFixed, goRound } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as scene from '@onset/engine/scene';
import * as sceneqa from '@onset/engine/sceneqa';
import * as schedule from '@onset/engine/schedule';
import { currentEnvironment } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp } from './ops/op';

defineOp({
  name: 'review_anti_slideshow',
  cli: ['review', 'anti-slideshow'],
  summary: '反“PPT 幻灯片味”导演门禁：检查镜间承接比例、布局多样性、暗底占比与节奏单调性',
  description: `对分镜计划 JSON（scene-plan.json / storyboard.json / shot-designs.json）或项目目录执行导演级反幻灯片检查：
区分 carried（物体/机位/形变/遮罩/声音/匹配承接）与 basic（淡入/叠化/平推/翻页）转场，识别连续重复布局、单一暗底与等长单调节奏，输出评分、结论（pass/warn/fail）与可执行修复建议。`,
  examples: [
    'review_anti_slideshow({"target": "production/scene-plan.json"})',
    'review_anti_slideshow({"target": ".", "report_json": "production/review/anti-slideshow.json", "strict": true})',
  ],
  params: {
    target: {
      type: 'string',
      description: '分镜计划 JSON 文件或项目/镜头目录（缺省为当前目录）',
      default: '.',
      positional: 0,
    },
    fps: { type: 'number', description: '将帧数换算为秒时的帧率（缺省 30）', default: 30 },
    report_json: { type: 'string', description: '可选：把 JSON 报告写到此路径' },
    strict: { type: 'boolean', description: 'verdict 为 fail 时以非零退出码阻断', default: false },
  },
  run: (p, { out }) => {
    const target = str(p.target) || '.';
    const report = sceneqa.analyzeAntiSlideshowPath(target, { fps: num(p.fps) || 30 });
    const reportPath = str(p.report_json);
    if (reportPath) sceneqa.writeAntiSlideshowReportJSON(report, reportPath);
    out.write(
      `反幻灯片门禁完成：score=${report.score}/100，verdict=${report.verdict}，镜头 ${report.shot_count} 个，` +
        `carriedRatio=${formatFixed(report.carriedRatio * 100, 1)}%（${report.carried_joins}/${report.total_joins}），` +
        `layoutDiversity=${formatFixed(report.layoutDiversity * 100, 1)}%\n`,
    );
    for (const v of report.violations) {
      out.write(`  - [${v.severity}] ${v.code}: ${v.message}\n`);
    }
    if (reportPath) out.write(`报告：${reportPath}\n`);
    if (bool(p.strict) && !report.ok) {
      throw new Error(`反幻灯片导演门禁未通过（score=${report.score}，verdict=${report.verdict}）`);
    }
    return { data: report };
  },
});

defineOp({
  name: 'review_join_profile',
  cli: ['review', 'join-profile'],
  summary: '纯 Node + FFmpeg 32×18 RGB 镜间过渡剖面分析（精确区分硬切、软过渡与镜内运动）',
  description: `经单遍 FFmpeg 管道输出 32×18 RGB24 原始帧流，在纯 Node 滑动窗口中计算相邻帧差与窗口前后全局画面差异（零临时图、零像素留存），
精确区分“镜内连续运动（前后仍属同场景）”与“真实硬切（hard_cut）/ 软过渡（soft_join）”，输出 joins[] 时间区间与汇总指标。
传入 scenes 时按各镜头时长、timing.enter 与 motion_effects 交叉核对每个分镜边界的实测过渡类型，strict=true 时对转场退化为硬切的边界阻断。`,
  examples: [
    'review_join_profile({"video": "production/audio/candidate.mp4"})',
    'review_join_profile({"video": "final.mp4", "report_json": "production/review/join-profile.json"})',
    'review_join_profile({"video": "final.mp4", "scenes": "scenes/", "strict": true})',
  ],
  params: {
    video: { type: 'string', description: '要分析的视频文件路径', required: true, positional: 0 },
    scenes: {
      type: 'string',
      description: '可选：镜头根目录（如 scenes/）；传入后按预期分镜切点与声明交接/动效交叉校验实测切镜',
    },
    fps: { type: 'number', description: '可选：帧率覆盖值，缺省自动探测', default: 0 },
    width: { type: 'integer', description: '降采样宽度（像素，默认 32）', default: mediaprobe.DefaultJoinProfileWidth },
    height: {
      type: 'integer',
      description: '降采样高度（像素，默认 18）',
      default: mediaprobe.DefaultJoinProfileHeight,
    },
    tolerance_frames: {
      type: 'integer',
      description: '可选：分镜边界与实测切点的帧号对齐容差（0 表示按帧率自动取约 0.25 秒）',
      default: 0,
    },
    report_json: { type: 'string', description: '可选：把 join-profile.json 写到此路径' },
    strict: {
      type: 'boolean',
      description: '传入 scenes 且检测到转场契约不匹配（如声明连续转场却实测硬切）时以非零退出码阻断',
      default: false,
    },
  },
  run: async (p, { out, signal }) => {
    const video = str(p.video);
    const toolchain = mediaprobe.newToolchain(currentEnvironment());
    const outArg = str(p.report_json);
    const outPath = !outArg ? undefined : outArg.endsWith('.json') ? outArg : path.join(outArg, 'join-profile.json');
    const fps = num(p.fps);
    const scenesDir = str(p.scenes);

    const report = await mediaprobe.analyzeJoinProfile(video, {
      toolchain,
      fps: fps > 0 ? fps : undefined,
      width: num(p.width) || mediaprobe.DefaultJoinProfileWidth,
      height: num(p.height) || mediaprobe.DefaultJoinProfileHeight,
      outPath: scenesDir ? undefined : outPath,
      signal,
    });
    const s = report.summary;
    out.write(
      `镜间过渡剖面完成：${s.totalFrames} 帧（${s.width}×${s.height} @ ${formatFixed(s.fps, 2)}fps），` +
        `识别切镜 ${s.totalJoins} 处（硬切 ${s.hardCutCount}、软过渡 ${s.softJoinCount}），` +
        `排除镜内运动脉冲 ${s.inShotMotionBursts} 处\n`,
    );
    for (const j of report.joins.slice(0, 12)) {
      out.write(
        `  #${j.index} [${j.kind}] ${formatFixed(j.startSec, 3)}s–${formatFixed(j.endSec, 3)}s (${j.durationMs}ms，delta=${formatFixed(j.deltaBeforeAfter, 3)})\n`,
      );
    }
    if (scenesDir) {
      const planned = schedule.plan(scenesDir);
      const segments: mediaprobe.SegmentTransitionSpec[] = planned.map((item) => {
        const frames =
          item.timing && item.timing.fps > 0
            ? Math.abs(item.timing.fps - s.fps) < 0.01
              ? scene.timingFrames(item.timing)
              : goRound((scene.timingFrames(item.timing) / item.timing.fps) * s.fps)
            : goRound(item.duration_seconds * s.fps);
        return {
          id: item.id,
          frames,
          enterDevice: item.timing?.enter.device || undefined,
          enterStyleShift: item.timing?.enter.style_shift || undefined,
          motionEffects: item.motion_effects.length > 0 ? item.motion_effects : undefined,
          crossChapter: item.timing?.enter.cross_chapter || undefined,
        };
      });
      const tol = num(p.tolerance_frames);
      const comparison = mediaprobe.compareJoinsAgainstSegments(report.joins, segments, {
        fps: s.fps,
        ...(tol > 0 ? { toleranceFrames: tol } : {}),
      });
      report.ok = comparison.ok;
      report.segment_comparison = comparison;
      if (outPath) mediaprobe.writeJoinProfileReportJSON(report, outPath);
      out.write(
        `分镜转场对齐：${comparison.totalBoundaries} 处边界（声明交接/转场 ${comparison.declaredBoundaries} 处），` +
          `匹配 ${comparison.matchedCount}，不匹配 ${comparison.mismatchCount}\n`,
      );
      for (const m of comparison.mismatches) {
        out.write(`  - [mismatch] ${m.reason}\n`);
      }
      for (const a of comparison.advisories) {
        out.write(`  - [advisory] (${a.code}) ${a.message}\n`);
      }
      if (outPath) out.write(`报告：${outPath}\n`);
      if (bool(p.strict) && !comparison.ok) {
        throw new Error(
          `分镜转场契约校验未通过（${comparison.mismatchCount} 处不匹配）：\n  - ${comparison.mismatches.map((m) => m.reason).join('\n  - ')}`,
        );
      }
      return { data: report };
    }
    if (outPath) out.write(`报告：${outPath}\n`);
    return { data: report };
  },
});

defineOp({
  name: 'review_deliver_gate',
  cli: ['review', 'deliver-gate'],
  summary: '成品 SHA-256 交付证据锁：签发或校验 .onset-qa-receipt.json 与审片报告哈希绑定',
  description: `计算交付 MP4 的 SHA-256 摘要，校验项目质检证据清单（.onset-qa-receipt.json 或 review.json）是否与当前成品字节完全匹配、未过期且无阻断级错误（区分 missing / stale_hash / expired / failed_floor）。
传入 record=true 时可采集指定的质检报告并原子签发 .onset-qa-receipt.json。`,
  examples: [
    'review_deliver_gate({"video": "final.mp4", "project_root": "."})',
    'review_deliver_gate({"video": "final.mp4", "record": true, "evidence": ["production/review/review.json"]})',
  ],
  params: {
    video: { type: 'string', description: '待交付的成品视频文件路径', required: true, positional: 0 },
    project_root: { type: 'string', description: '项目根目录（缺省为视频所在目录）' },
    receipt: { type: 'string', description: '显式指定 .onset-qa-receipt.json 路径' },
    review_json: { type: 'string', description: '可选：显式指定 review.json 作为校验依据' },
    record: { type: 'boolean', description: '签发模式：绑定当前成品 SHA-256 与质检证据并写出清单', default: false },
    evidence: { type: 'strings', description: '签发模式附带的质检 JSON 报告路径（可重复传入）' },
    max_age_hours: {
      type: 'number',
      description: '校验模式允许的证据最长有效小时数（0 表示不限）',
      default: sceneqa.DefaultDeliverMaxAgeHours,
    },
    verify_files: { type: 'boolean', description: '同时核对清单中引用的子证据文件 SHA-256', default: false },
    strict_seams: {
      type: 'boolean',
      description: '证据中存在接缝静态叠化降级或跳过 scene_seams 时阻断交付',
      default: false,
    },
    report_json: { type: 'string', description: '可选：把校验报告写到此 JSON 路径' },
  },
  run: (p, { out }) => {
    const video = str(p.video);
    const projectRoot = str(p.project_root) || undefined;
    const receiptPath = str(p.receipt) || undefined;

    if (bool(p.record)) {
      const evidencePaths = Array.isArray(p.evidence) ? (p.evidence as string[]).filter(Boolean) : [];
      const ttlHours = num(p.max_age_hours);
      const { receipt, receiptPath: savedPath } = sceneqa.recordDeliverReceipt({
        videoPath: video,
        projectRoot,
        receiptPath,
        evidencePaths,
        ttlHours: ttlHours > 0 ? ttlHours : undefined,
      });
      out.write(
        `交付证据锁已签发：${savedPath}（sha256=${receipt.video_sha256.slice(0, 12)}…，ok=${receipt.ok}，证据 ${receipt.evidence.length} 项）\n`,
      );
      if (!receipt.ok) {
        throw new Error(`交付证据锁存在阻断级未通过项：\n  - ${receipt.blocking_errors.join('\n  - ')}`);
      }
      return { data: { receipt_path: savedPath, receipt } };
    }

    const report = sceneqa.verifyDeliverGate({
      videoPath: video,
      projectRoot,
      receiptPath,
      reviewPath: str(p.review_json) || undefined,
      maxAgeHours: num(p.max_age_hours),
      verifyReferencedFiles: bool(p.verify_files),
      strictSeams: bool(p.strict_seams),
    });
    const reportPath = str(p.report_json);
    if (reportPath) sceneqa.writeDeliverGateReportJSON(report, reportPath);

    out.write(
      `成品交付证据锁校验：status=${report.status}，ok=${report.ok}，` +
        `sha256=${report.video_sha256 ? `${report.video_sha256.slice(0, 12)}…` : 'n/a'}\n`,
    );
    for (const issue of report.issues) {
      out.write(`  - [${issue.code}] ${issue.message}\n`);
    }
    if (reportPath) out.write(`报告：${reportPath}\n`);
    if (!report.ok) {
      throw new Error(
        `成品交付证据锁未通过（status=${report.status}）：\n  - ${report.issues.map((i) => i.message).join('\n  - ')}`,
      );
    }
    return { data: report };
  },
});

defineOp({
  name: 'review_spatial_lint',
  cli: ['review', 'spatial-lint'],
  summary: '免浏览器 Three.js 3D 空间与安全静态预检（几何汤、光源、相机边界、锚点与死循环）',
  description: `在拉起无头浏览器渲染前，对 Three.js HTML/JS 场景源码执行毫秒级静态空间审计：
检测原始几何汤比例、受光材质缺少光源、相机裁剪面/重合/NaN 异常、缺少地面参考锚点与悬空坐标、Math.random()、死循环及不安全外网请求，输出带精确行号的结构化诊断。`,
  examples: [
    'review_spatial_lint({"target": "scenes/scene-001"})',
    'review_spatial_lint({"target": "scenes/scene-001/index.html", "report_json": "scenes/scene-001/spatial-lint.json"})',
  ],
  params: {
    target: {
      type: 'string',
      description: '镜头目录或单个 HTML/JS 文件路径（缺省为当前目录）',
      default: '.',
      positional: 0,
    },
    report_json: { type: 'string', description: '可选：把 spatial-lint.json 写到此路径' },
    strict: { type: 'boolean', description: '检测到 error 级空间/安全问题时以非零退出码阻断', default: true },
  },
  run: (p, { out }) => {
    const target = str(p.target) || '.';
    const report = sceneqa.lintSpatialScene(target);
    const reportPath = str(p.report_json);
    if (reportPath) sceneqa.writeSpatialLintReportJSON(report, reportPath);

    if (!report.is_three_scene) {
      out.write(
        `3D 空间静态预检跳过：未检测到 Three.js 场景（已扫描 ${report.files_checked.length} 个文件，${report.elapsed_ms}ms）\n`,
      );
      return { data: report };
    }
    out.write(
      `3D 空间静态预检完成：ok=${report.ok}，error=${report.errors.length}，warn=${report.warnings.length}，` +
        `几何体 ${report.metrics.primitive_count}（Group ${report.metrics.group_count}，光源 ${report.metrics.light_count}，${report.elapsed_ms}ms）\n`,
    );
    for (const d of report.diagnostics) {
      out.write(`  - [${d.severity}] ${d.file}:${d.line} (${d.rule}) ${d.message}\n`);
    }
    if (reportPath) out.write(`报告：${reportPath}\n`);
    if (bool(p.strict) && !report.ok) {
      throw new Error(
        `3D 空间静态预检未通过（${report.errors.length} 项 error）：\n  - ${report.errors.map((e) => `${e.file}:${e.line} ${e.message}`).join('\n  - ')}`,
      );
    }
    return { data: report };
  },
});
