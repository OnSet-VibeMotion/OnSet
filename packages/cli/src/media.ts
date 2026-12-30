/**
 * 本文件收拢与媒体产物相关的操作：抽帧（scene_frames）、视频规格校验（validate_video）与拼接（concat）。
 *
 * 这里的操作共用一组辅助函数（时间点与画幅解析），放在一起也更好找。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as brandbumper from '@onset/engine/brandbumper';
import * as concat from '@onset/engine/concat';
import * as config from '@onset/engine/config';
import { formatFixed } from '@onset/engine/gofmt';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as plugin from '@onset/engine/plugin';
import * as scene from '@onset/engine/scene';
import * as schedule from '@onset/engine/schedule';
import { resolveOpCustomBrand } from './brand_bumper_cmd';
import { currentEnvironment } from './cli';
import { buildBridgedClipPaths, ConcatTransitionCliParams, resolveConcatTransitionOptions } from './concat_bridges';
import { inspectConcatSeams, resolveConcatReportPath, strictSeamsError, writeConcatReceipt } from './concat_receipt';
import { inProject, requireSilentMaster, SilentMaster } from './deliverables';
import './media_frames';
import { canvasFromProject, parseCanvas } from './media_parse';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';
import { maybeExportReviewPreview, ReviewPreviewCliParams } from './review_preview_cli';
import './validate_video_cmd';

export { parseCanvas, parseRegion, parseStrip, parseTimePoints } from './media_parse';

defineOp({
  name: 'concat',
  cli: ['concat'],
  summary: '把镜头产物按顺序拼成静音母版',
  description: `按镜头目录名的字典序，把 scenes 下所有镜头的产物拼成一条静音母版。

规格一致时全程 -c copy，不重新编码。只有编码或像素格式与目标不同的片段会先
生成规范化副本（原始文件保留），再一起拼接。

刻意不提供重定时能力。分辨率或帧率与母版不符时直接失败并要求回镜头工程重渲染，
而不是缩放或改帧率：把 720p 拉伸到 1080 是画质损失而不是格式统一，改帧率会动到
时间轴。制作提示词第八阶段写的是同一条规则——「禁止通过 setpts 或改变帧率让镜头
追赶配音；源时间轴有误时必须回到镜头工程重渲染」。提示词里的禁令可以被忽略，
不存在的能力不能，所以这里根本没有对应的参数。

带音轨的镜头产物同样直接失败：静音母版按契约就该无音轨，混音在后面的阶段做。

目标画幅默认从项目 frame.md 反查，canvas 可脱离项目使用。
dry_run 只打印分析结果，不写任何文件，用于拼接前确认。

拼完会自证：断言母版时长等于各片段时长之和、无音轨、画幅与帧率符合目标。

在项目里 out 只能是 production/silent-master.mp4：客户端的制作路线与成片页按这个位置找。

约定了交接的交界（后一镜 timing.enter 有手法），拼接前先量前一镜末帧与后一镜首帧；差异大到算没接顺时，
在交界两边各约 0.25 秒里叠上对方的那一帧再淡掉，成一次很短的溶解，总帧数不变。这是兜底，
更好的做法是先用 scene_seams() 让后一镜按真实末帧重做开头。不要抹平就传 "smooth_seams": false。`,
  examples: [
    '# 拼成静音母版',
    'concat({"scenes": "scenes/", "out": "production/silent-master.mp4"})',
    '# 先看看有没有规格不一致的镜头，不写文件',
    'concat({"scenes": "scenes/", "out": "production/silent-master.mp4", "dry_run": true})',
    '# 脱离项目使用，显式给画幅',
    'concat({"scenes": "scenes/", "out": "master.mp4", "canvas": "1080x1920", "fps": 30})',
  ],
  params: {
    scenes: { type: 'string', description: '镜头目录的上级目录', required: true, positional: 0 },
    out: { type: 'string', description: '母版输出路径，必填' },
    project_root: { type: 'string', description: '项目根目录，缺省为当前目录；用于从 frame.md 反查画幅' },
    canvas: { type: 'string', description: '画幅覆盖值，写成 宽x高；不传则读项目 frame.md' },
    fps: { type: 'integer', description: '帧率覆盖值；不传则读 frame.md 的 canvas.fps' },
    normalized_dir: { type: 'string', description: '规范化副本目录，缺省为 <out 所在目录>/normalized' },
    dry_run: { type: 'boolean', description: '只分析并打印结果，不写任何文件' },
    smooth_seams: { type: 'boolean', description: '抹平没接上的约定交接（缺省打开）', default: true },
    ...ConcatTransitionCliParams,
    report_json: { type: 'string', description: '拼接回执 JSON 路径，缺省为 <out 所在目录>/concat.json' },
    strict_seams: {
      type: 'boolean',
      description: '有约定交接跳过 scene_seams 或被降级为静态叠化时以非零退出码阻断',
      default: false,
    },
    fail_on_degraded: {
      type: 'boolean',
      description: 'strict_seams 的 CLI 别名：接缝跳过或降级时失败',
      default: false,
      cliOnly: true,
    },
    brand_intro: {
      type: 'boolean',
      description: '片头加入片场（OnSet）焦点取景品牌标识（不传则跟随项目/全局配置，默认关）',
    },
    brand_outro: {
      type: 'boolean',
      description: '片尾加入片场（OnSet）焦点取景品牌标识（不传则跟随项目/全局配置，默认关）',
    },
    brand_logo: { type: 'string', cliOnly: true, description: '自定义品牌 Logo 路径（.svg/.png/.jpg/.webp）' },
    brand_title: { type: 'string', cliOnly: true, description: '自定义品牌名称' },
    brand_tagline: { type: 'string', cliOnly: true, description: '自定义品牌副标题或网址' },
    brand_accent: { type: 'string', cliOnly: true, description: '自定义品牌强调色（#RRGGBB）' },
    ...ReviewPreviewCliParams,
  },
  run: async (p, { out, signal }) => {
    const outPath = str(p.out);
    if (outPath === '') throw new Error('必须用 out 指定母版输出路径');
    const rootDir = str(p.project_root) !== '' ? str(p.project_root) : '.';
    const env = currentEnvironment();
    const introExplicit = isParamProvided(p, 'brand_intro');
    const outroExplicit = isParamProvided(p, 'brand_outro');
    const bumpers = config.resolveBrandBumpers(rootDir, env, {
      brandIntro: introExplicit ? bool(p.brand_intro) : undefined,
      brandOutro: outroExplicit ? bool(p.brand_outro) : undefined,
    });
    requireSilentMaster(rootDir, outPath);
    const isProjectSilentMaster = inProject(rootDir) && path.resolve(outPath) === path.resolve(rootDir, SilentMaster);
    // 项目静音母版要交给 audio_mix / song_mux 校验精确正片帧数与人声时间轴：
    // 仅拦截显式开启往 production/silent-master.mp4 写入品牌标识帧的请求；继承配置在静音母版阶段自动延后至混音。
    const explicitBrandEnable = (introExplicit && bool(p.brand_intro)) || (outroExplicit && bool(p.brand_outro));
    if (isProjectSilentMaster && explicitBrandEnable) {
      throw new Error(
        `项目静音母版（${SilentMaster}）必须保留纯正片时间轴以供混音对齐，不能直接写入品牌片头/片尾；` +
          '请先通过配置开启 BRAND_INTRO/BRAND_OUTRO 后运行 audio_mix()，或对成片运行 brand-bumper apply。',
      );
    }
    const applyBumpersNow = (bumpers.brandIntro || bumpers.brandOutro) && !isProjectSilentMaster;
    const fps = num(p.fps);
    const target: concat.Target = {
      widthPx: 0,
      heightPx: 0,
      fps: 0,
      codec: concat.DefaultCodec,
      pixelFormat: concat.DefaultPixelFormat,
    };
    if (str(p.canvas) !== '') {
      const [width, height] = parseCanvas(str(p.canvas));
      target.widthPx = width;
      target.heightPx = height;
      target.fps = fps;
    } else {
      const canvas = canvasFromProject(rootDir);
      target.widthPx = canvas.widthPx;
      target.heightPx = canvas.heightPx;
      target.fps = canvas.fps;
      if (fps > 0) target.fps = fps;
    }
    const scenes = schedule.plan(str(p.scenes));
    for (const check of plugin.pluginRenderChecks()) check.value.beforeConcat?.(rootDir, scenes);
    const inputs: concat.Input[] = scenes.map((s) => ({ id: s.id, path: scene.outputPath(s) }));
    const toolchain = mediaprobe.newToolchain(env);
    const plan = concat.analyze(toolchain, inputs, target);
    out.write(
      `片段 ${inputs.length} 个，合计 ${formatFixed(plan.totalSeconds, 3)} 秒；需要规范化 ${plan.normalize?.length ?? 0} 个\n`,
    );
    for (const item of plan.normalize ?? []) out.write(`  规范化：${item.id}\n`);
    if ((plan.blocking?.length ?? 0) > 0)
      throw new Error(`拼接前必须先修复以下问题：\n  - ${plan.blocking.join('\n  - ')}`);
    const normalize = (plan.normalize ?? []).map((item) => item.id);
    const strictSeams = bool(p.strict_seams) || bool(p.fail_on_degraded);
    const transitionOpts = resolveConcatTransitionOptions(p);
    const reportPath = resolveConcatReportPath(outPath, str(p.report_json));
    const seamAnalysis = inspectConcatSeams({
      scenes,
      inputs,
      toolchain,
      fps: target.fps,
      smoothSeams: p.smooth_seams !== false,
      seamTransition: transitionOpts.seamTransition,
      seamDurationSeconds: transitionOpts.seamDurationSeconds,
      allowStylizedTransitions: transitionOpts.allowStylizedTransitions,
      rootDir,
      scenesDir: str(p.scenes),
      outPath,
    });
    const seams = seamAnalysis.smoothed;
    const framesOf = (input: concat.Input) => {
      if (!seamAnalysis.frameCounts.has(input.id))
        seamAnalysis.frameCounts.set(input.id, toolchain.countFrames(input.path));
      return seamAnalysis.frameCounts.get(input.id)!;
    };
    for (const seam of seams) {
      const prim = seam.transition_primitive ?? seam.fallback_mode;
      out.write(
        `  抹平交界：${seam.from} → ${seam.to}（${prim}，末帧与首帧差异 ${formatFixed(seam.raw_difference, 1)}）\n`,
      );
    }
    for (const warning of seamAnalysis.warnings) out.write(`警告：${warning}\n`);
    for (const rw of seamAnalysis.restraintWarnings) out.write(`提示：${rw}\n`);
    if (bool(p.dry_run)) {
      const strictErr = strictSeams ? strictSeamsError(seamAnalysis) : null;
      if (strictErr) throw new Error(strictErr);
      out.write('dry-run：未写入任何文件\n');
      return {
        data: {
          dry_run: true,
          scenes: inputs.length,
          total_seconds: plan.totalSeconds,
          normalize,
          smoothed: seams,
          warnings: seamAnalysis.warnings,
          ...(seamAnalysis.restraintWarnings.length > 0 ? { restraint_warnings: seamAnalysis.restraintWarnings } : {}),
          degraded: seamAnalysis.degraded,
          degraded_ratio: seamAnalysis.degradedRatio,
          seams_checked: seamAnalysis.seamsChecked,
          unverified_handoffs: seamAnalysis.unverifiedHandoffs,
          brand_intro: bumpers.brandIntro,
          brand_outro: bumpers.brandOutro,
        },
      };
    }

    const runner = concat.newRunner(env, toolchain);
    const needsNormalize = new Set(normalize);
    const destinations =
      str(p.normalized_dir) !== '' ? str(p.normalized_dir) : path.join(path.dirname(outPath), 'normalized');
    const paths = await buildBridgedClipPaths({
      inputs,
      bridges: seamAnalysis.bridges,
      needsNormalize,
      destinations,
      target,
      runner,
      framesOf,
      signal,
    });
    if (applyBumpersNow) {
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-concat-bumper-'));
      try {
        const scenesMaster = path.join(workDir, 'scenes-only.mp4');
        await runner.concat(paths, scenesMaster, signal);
        const customBrand = resolveOpCustomBrand(p, rootDir, env);
        const stitched = await brandbumper.stitchVideoWithBumpers({
          mainVideo: scenesMaster,
          dest: outPath,
          brandIntro: bumpers.brandIntro,
          brandOutro: bumpers.brandOutro,
          ...(customBrand ? { customBrand } : {}),
          silentOutput: isProjectSilentMaster,
          env,
          toolchain,
          signal,
        });
        const expectedDuration = plan.totalSeconds + stitched.introDurationSeconds + stitched.outroDurationSeconds;
        const report = toolchain.verify(outPath, {
          spec: {
            widthPx: target.widthPx,
            heightPx: target.heightPx,
            fps: target.fps,
            durationSeconds: expectedDuration,
            tolerance: 0.15,
            audio: stitched.hasAudio ? mediaprobe.AudioPresent : mediaprobe.AudioAbsent,
          },
        });
        if (!report.ok) {
          throw new Error(`带品牌标识的拼接产物不符合预期：${outPath}\n  - ${(report.problems ?? []).join('\n  - ')}`);
        }
        mediaprobe.writeBumperSidecar(outPath, {
          video_sha256: brandbumper.sha256FileSync(outPath),
          fps: target.fps,
          intro_frames: stitched.introFrames,
          outro_frames: stitched.outroFrames,
          main_frames: stitched.mainFrames,
          total_frames: stitched.totalFrames,
        });
        const preview = await maybeExportReviewPreview(toolchain, outPath, p, out, { signal });
        const tags = [bumpers.brandIntro ? '片头' : '', bumpers.brandOutro ? '片尾' : ''].filter(Boolean).join('+');
        const strictErr = strictSeams ? strictSeamsError(seamAnalysis, reportPath) : null;
        writeConcatReceipt({
          reportPath,
          outPath,
          scenesCount: inputs.length,
          durationSeconds: report.media.duration_seconds,
          analysis: seamAnalysis,
          ok: !strictErr,
        });
        if (strictErr) throw new Error(strictErr);
        out.write(
          `已生成拼接产物（含片场品牌${tags}）：${outPath}（${formatFixed(report.media.duration_seconds, 3)} 秒）\n`,
        );
        return {
          data: {
            out: outPath,
            scenes: inputs.length,
            duration_seconds: report.media.duration_seconds,
            normalize,
            smoothed: seams,
            warnings: seamAnalysis.warnings,
            ...(seamAnalysis.restraintWarnings.length > 0
              ? { restraint_warnings: seamAnalysis.restraintWarnings }
              : {}),
            degraded: seamAnalysis.degraded,
            degraded_ratio: seamAnalysis.degradedRatio,
            seams_checked: seamAnalysis.seamsChecked,
            unverified_handoffs: seamAnalysis.unverifiedHandoffs,
            report_path: reportPath,
            brand_intro: bumpers.brandIntro,
            brand_outro: bumpers.brandOutro,
            intro_frames: stitched.introFrames,
            outro_frames: stitched.outroFrames,
            bumper_cache_hits: stitched.cacheHits,
            ...(preview ? { preview } : {}),
          },
        };
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }

    await runner.concat(paths, outPath, signal);
    // 自证：拼完的母版必须对得上各片段时长之和，且仍然无音轨。
    const report = toolchain.verify(outPath, {
      spec: {
        widthPx: target.widthPx,
        heightPx: target.heightPx,
        fps: target.fps,
        durationSeconds: plan.totalSeconds,
        tolerance: 0.1,
        audio: mediaprobe.AudioAbsent,
      },
    });
    if (!report.ok) {
      throw new Error(
        `母版已写出但不符合预期，不要直接用于后续阶段：${outPath}\n  - ${(report.problems ?? []).join('\n  - ')}`,
      );
    }
    const strictErr = strictSeams ? strictSeamsError(seamAnalysis, reportPath) : null;
    writeConcatReceipt({
      reportPath,
      outPath,
      scenesCount: inputs.length,
      durationSeconds: report.media.duration_seconds,
      analysis: seamAnalysis,
      ok: !strictErr,
    });
    if (strictErr) throw new Error(strictErr);
    const preview = await maybeExportReviewPreview(toolchain, outPath, p, out, { signal });
    if ((bumpers.brandIntro || bumpers.brandOutro) && isProjectSilentMaster) {
      out.write('提示：静音母版保持纯正片时间轴以供混音对齐，已开启的品牌片头/片尾将在混音或成片拼装阶段自动加入\n');
    }
    out.write(`静音母版已生成：${outPath}（${formatFixed(report.media.duration_seconds, 3)} 秒）\n`);
    return {
      data: {
        out: outPath,
        scenes: inputs.length,
        duration_seconds: report.media.duration_seconds,
        normalize,
        smoothed: seams,
        warnings: seamAnalysis.warnings,
        degraded: seamAnalysis.degraded,
        degraded_ratio: seamAnalysis.degradedRatio,
        seams_checked: seamAnalysis.seamsChecked,
        unverified_handoffs: seamAnalysis.unverifiedHandoffs,
        report_path: reportPath,
        ...(preview ? { preview } : {}),
      },
    };
  },
});
