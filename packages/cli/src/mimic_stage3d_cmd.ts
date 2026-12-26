/** CLI-only video-to-Blender Stage3D reconstruction (+0 B eager compact MCP schema). */
import fs from 'node:fs';
import path from 'node:path';
import * as mimic from '@onset/engine/mimic';
import { currentEnvironment } from './cli';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

interface Refs extends mimic.Stage3dInput {
  correspondences: mimic.StageCorrespondence[];
  imageSize: mimic.ImageSize;
  focalBounds?: mimic.FocalBounds;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ParamError(`${label} 必须是 JSON 对象`);
  return value as Record<string, unknown>;
}

function readRefs(file: string): Refs {
  const resolved = fs.realpathSync(path.resolve(file));
  if (!fs.statSync(resolved).isFile()) throw new ParamError('--refs 必须是 JSON 文件');
  const body = fs.readFileSync(resolved, 'utf8');
  if (Buffer.byteLength(body) > 4 * 1024 * 1024) throw new ParamError('--refs 不能超过 4 MiB');
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new ParamError(`--refs 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  const raw = object(parsed, '--refs');
  const dimensions = object(raw.imageSize ?? raw.image_size ?? raw.image ?? raw, '--refs.imageSize');
  const boundsRaw = raw.focalBounds ?? raw.focal_bounds;
  let focalBounds: mimic.FocalBounds | undefined;
  if (boundsRaw !== undefined) {
    const bounds = object(boundsRaw, '--refs.focalBounds');
    focalBounds = {
      minPx: Number(bounds.minPx ?? bounds.min_px),
      maxPx: Number(bounds.maxPx ?? bounds.max_px),
    };
  }
  return {
    room: raw.room as mimic.StageRoomInput | undefined,
    anchors: raw.anchors as mimic.StageAnchorInput[],
    lights: raw.lights as mimic.StageLightInput[] | undefined,
    correspondences: (raw.correspondences ?? raw.points) as mimic.StageCorrespondence[],
    imageSize: { width: Number(dimensions.width), height: Number(dimensions.height) },
    focalBounds,
  };
}

defineOp({
  name: 'mimic_stage',
  cli: ['mimic', 'stage3d'],
  summary: '本地 2D–3D 对应点相机求解、米制场景规划与 Blender 5.x 舞台重建',
  description:
    '净室归一化 DLT 相机求解与逐点重投影误差；--drop-check/--drop 做确定性留一法离群点检查。始终生成 stage3d-plan.json、lights.json、camera-solution.json 与 build_stage.py；--run-blender 或 --render-wireframe 才调用本机 Blender，未安装时保留全部脚本并返回 available=false。--phone-post 可另输出保留音轨的手机质感视频。',
  examples: [
    'mimic_stage({"input":"reference.mp4","refs":"stage3d-refs.json","out":"stage3d","drop_check":true})',
    'mimic_stage({"input":"reference.mp4","refs":"stage3d-refs.json","out":"stage3d","render_wireframe":true,"phone_post":"handheld-natural"})',
  ],
  scopes: ['cli'],
  params: {
    input: {
      type: 'string',
      description: '参考规格或视频路径；视频路径用于 --phone-post',
      required: true,
      positional: 0,
    },
    refs: { type: 'string', description: '图像尺寸、对应点、米制 anchors/room/lights JSON', required: true },
    out: { type: 'string', description: 'Stage3D 产物目录', required: true },
    drop_check: { type: 'boolean', description: '逐点留一重解并标记离群对应点（至少 7 点）', default: false },
    drop: { type: 'boolean', description: '--drop-check 的别名', default: false },
    run_blender: { type: 'boolean', description: '经 OnSet 安全 headless runner 执行 build_stage.py', default: false },
    emit_blender: { type: 'boolean', description: '--run-blender 的别名', default: false },
    render_wireframe: {
      type: 'boolean',
      description: '运行 Blender 并额外渲染透明 wireframe-overlay.png',
      default: false,
    },
    phone_post: {
      type: 'string',
      description: '可选手机/手持后期预设，输出 phone-post.mp4 并保留音轨',
      enum: mimic.PhonePostPresets,
    },
    grain: { type: 'number', description: '覆盖 phone-post 颗粒强度 0..20；0 关闭' },
    crf: { type: 'integer', description: 'phone-post H.264 CRF 0..51（与 bitrate 二选一）' },
    bitrate: { type: 'string', description: 'phone-post 目标码率，例如 2500k 或 6M' },
  },
  run: async (p, { out, signal }) => {
    const refs = readRefs(str(p.refs));
    const env = currentEnvironment();
    const result = await mimic.runStage3dBuild({
      input: { room: refs.room, anchors: refs.anchors, lights: refs.lights },
      correspondences: refs.correspondences,
      imageSize: refs.imageSize,
      focalBounds: refs.focalBounds,
      outDir: path.resolve(str(p.out)),
      leaveOneOut: bool(p.drop_check) || bool(p.drop),
      emitBlender: bool(p.run_blender) || bool(p.emit_blender),
      renderWireframe: bool(p.render_wireframe),
      env,
      signal,
    });
    let phonePost: mimic.PhonePostResult | undefined;
    const preset = str(p.phone_post);
    if (preset) {
      phonePost = await mimic.applyPhonePost(str(p.input), path.join(result.outDir, 'phone-post.mp4'), {
        preset: preset as mimic.PhonePostPreset,
        ...(isParamProvided(p, 'grain') ? { grain: num(p.grain) } : {}),
        ...(isParamProvided(p, 'crf') ? { crf: num(p.crf) } : {}),
        ...(str(p.bitrate) ? { bitrate: str(p.bitrate) } : {}),
        env,
        signal,
      });
    }
    out.write(`Stage3D 计划：${result.stage3dPlanPath}\nBlender 脚本：${result.buildStagePath}\n`);
    out.write(`相机 RMS ${result.camera.rmsPx.toFixed(3)} px，最大 ${result.camera.maxPx.toFixed(3)} px\n`);
    if (result.camera.leaveOneOut)
      out.write(`留一法离群点：${result.camera.leaveOneOut.outliers.join(', ') || '无'}\n`);
    if (result.blender.requested)
      out.write(
        `Blender available=${result.blender.available}${result.blender.error ? `：${result.blender.error}` : ''}\n`,
      );
    if (phonePost) out.write(`手机后期视频：${phonePost.outputVideo}\n`);
    return { data: { ...result, ...(phonePost ? { phonePost } : {}) } };
  },
});
