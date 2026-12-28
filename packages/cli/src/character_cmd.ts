/**
 * CLI-only character rigging operations (exact +0 B Compact MCP Core delta):
 * - character_from_image: 2D concept illustration -> parametric 3D humanoid rig blueprint & Blender script
 * - character_from_video_face: 1-2 talking-head videos -> 3D face rig blueprint, guess_manifest, Three.js & Blender specs
 * Inspired by MIT Tammi3D and face-3d-skill; zero third-party binaries or GPL code.
 */
import path from 'node:path';
import {
  buildCharacterRigBlueprint,
  buildFaceRigBlueprint,
  type CharacterExportTarget,
  CharacterExportTargets,
  type CharacterStyle,
  CharacterStyles,
  type FaceRigExportFormat,
  FaceRigExportFormats,
  isCharacterExportTarget,
  isCharacterStyle,
  isFaceRigExportFormat,
  writeCharacterRigArtifacts,
  writeFaceRigArtifacts,
} from '@onset/engine/character';
import { defineGroup } from './ops/cli';
import { num, str } from './ops/common';
import { defineOp, isParamProvided, ParamError } from './ops/op';

defineGroup({
  path: ['character'],
  summary: '2D 转 3D 角色绑定与口播人像面部 Shape Key 绑定蓝图',
  description:
    '纯 Node 离线生成参数化人形骨骼蓝图、4 视角与动作姿态 QA 清单、openClothSim 布料锚点组与 Blender 5.x 生成脚本（from-image），以及 15 音素 + 52 ARKit Shape Key 面部绑定蓝图、guess_manifest 与离线 Three.js / Blender 导出契约（from-video-face）。未安装 Blender 时亦可完整生成全部蓝图与脚本。',
});

function resolveOutDir(raw: unknown): string {
  const value = str(raw).trim();
  if (!value) throw new ParamError('--out 输出目录不能为空');
  if (value.includes('\0')) throw new ParamError('--out 输出目录不能包含 NUL 字符');
  if (!path.isAbsolute(value) && value.split(/[\\/]/).includes('..')) {
    throw new ParamError(`输出目录不允许包含 ..：${value}`);
  }
  return path.resolve(value);
}

function parseCsvList<T extends string>(
  raw: string,
  fallback: readonly T[],
  label: string,
  guard: (item: string) => item is T,
  allowed: readonly T[],
): T[] {
  const trimmed = raw.trim();
  if (!trimmed) return [...fallback];
  const parts = trimmed
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) throw new ParamError(`${label} 不能为空`);
  const unique: T[] = [];
  for (const item of parts) {
    if (!guard(item)) {
      throw new ParamError(`${label} 不支持 "${item}"（可选：${allowed.join(', ')}）`);
    }
    if (!unique.includes(item)) unique.push(item);
  }
  return unique;
}

defineOp({
  name: 'character_from_image',
  cli: ['character', 'from-image'],
  scopes: ['cli'],
  summary: '由单张正面 2D 概念图生成参数化 3D 人形绑定蓝图与 Blender 脚本',
  description:
    '校验正面 2D 概念图并解析尺寸（PNG/JPG/WebP），输出兼容 ajian-motion 21 骨骼 BVH 与 openClothSim 布料锚点组的角色绑定蓝图（character-rig.blueprint.json）、4 视角与 5 动作姿态 QA 清单（character-qa-manifest.json）、骨骼验证报告（validation-report.json）及确定性 Blender 5.x 构建/导出脚本（build_character_rig.py）。',
  examples: [
    'character_from_image({"image": "concept.png", "out": "out/rig", "style": "stylized", "export": "glb,vrm,blend"})',
  ],
  params: {
    image: { type: 'string', description: '正面 2D 概念插画路径（PNG/JPG/WebP）', required: true, positional: 0 },
    out: { type: 'string', description: '蓝图、QA 清单与 Blender 脚本输出目录', required: true },
    style: {
      type: 'string',
      description: '角色比例风格预设',
      default: 'stylized',
      enum: CharacterStyles,
    },
    export: {
      type: 'string',
      description: `逗号分隔的导出目标（可选：${CharacterExportTargets.join(', ')}）`,
      default: 'glb,vrm,blend',
    },
    name: { type: 'string', description: '可选角色名称（默认取输入图片文件名）' },
    height_m: { type: 'number', description: '可选角色身高（米，范围 0.3..3.5）' },
  },
  run: (p, { out }) => {
    const outDir = resolveOutDir(p.out);
    const styleRaw = str(p.style).trim() || 'stylized';
    if (!isCharacterStyle(styleRaw)) {
      throw new ParamError(`--style 不支持 "${styleRaw}"（可选：${CharacterStyles.join(', ')}）`);
    }
    const style: CharacterStyle = styleRaw;
    const exportTargets = parseCsvList<CharacterExportTarget>(
      str(p.export),
      CharacterExportTargets,
      '--export',
      isCharacterExportTarget,
      CharacterExportTargets,
    );
    const heightOverride = isParamProvided(p, 'height_m') ? num(p.height_m) : undefined;
    const blueprint = buildCharacterRigBlueprint({
      image_path: str(p.image),
      character_name: str(p.name) || undefined,
      style,
      export_targets: exportTargets,
      ...(heightOverride !== undefined ? { proportions: { height_m: heightOverride } } : {}),
    });
    const artifacts = writeCharacterRigArtifacts(blueprint, outDir);
    out.write(
      `角色绑定蓝图已生成：${blueprint.character_name}（${blueprint.style}，${blueprint.bones.length} 骨骼，` +
        `${blueprint.cloth_anchors.length} 布料锚点组，导出 ${exportTargets.join(',')}）\n`,
    );
    out.write(`蓝图：${artifacts.blueprint_path}\n`);
    out.write(`QA 清单：${artifacts.qa_manifest_path}\n`);
    out.write(`验证：${artifacts.validation_path}（ok=${artifacts.validation.ok}）\n`);
    out.write(`脚本：${artifacts.script_path}\n`);
    return { data: { blueprint, artifacts } };
  },
});

defineOp({
  name: 'character_from_video_face',
  cli: ['character', 'from-video-face'],
  scopes: ['cli'],
  summary: '由 1–2 段人像视频生成 3D 面部 Shape Key 绑定蓝图与盲区清单',
  description:
    '校验正面与可选侧面口播视频输入，离线生成 15 个标准音素 + 52 个 ARKit 表情 Shape Key 控制器清单（face-rig.blueprint.json）、显式记录未观测与遮挡区域的 guess_manifest.json、零外网离线 Three.js 交互预览描述符（threejs-preview.json）及确定性 Blender 5.x 面部绑定脚本（build_face_rig.py）。',
  examples: [
    'character_from_video_face({"video": "front.mp4", "out": "out/face", "side_video": "side.mp4", "format": "threejs,blend"})',
  ],
  params: {
    video: { type: 'string', description: '正面口播视频路径（MP4/MOV/MKV/WebM 等）', required: true, positional: 0 },
    out: { type: 'string', description: '面部绑定蓝图、guess_manifest 与脚本输出目录', required: true },
    side_video: { type: 'string', description: '可选侧面轮廓参考视频路径（用于收窄盲区推断）' },
    format: {
      type: 'string',
      description: `逗号分隔的导出格式（可选：${FaceRigExportFormats.join(', ')}）`,
      default: 'threejs,blend',
    },
    name: { type: 'string', description: '可选人物对象名称（默认取正面视频文件名）' },
  },
  run: (p, { out }) => {
    const outDir = resolveOutDir(p.out);
    const formats = parseCsvList<FaceRigExportFormat>(
      str(p.format),
      FaceRigExportFormats,
      '--format',
      isFaceRigExportFormat,
      FaceRigExportFormats,
    );
    const blueprint = buildFaceRigBlueprint({
      front_video: str(p.video),
      side_video: str(p.side_video) || undefined,
      subject_name: str(p.name) || undefined,
      formats,
    });
    const artifacts = writeFaceRigArtifacts(blueprint, outDir);
    out.write(
      `面部绑定蓝图已生成：${blueprint.subject_name}（${blueprint.total_shape_keys} Shape Keys，` +
        `观测区 ${blueprint.guess_manifest.observed_regions.length}，推断盲区 ${blueprint.guess_manifest.guessed_regions.length}，格式 ${formats.join(',')}）\n`,
    );
    out.write(`蓝图：${artifacts.blueprint_path}\n`);
    out.write(`盲区清单：${artifacts.guess_manifest_path}\n`);
    if (artifacts.threejs_preview_path) out.write(`Three.js 预览：${artifacts.threejs_preview_path}\n`);
    if (artifacts.script_path) out.write(`Blender 脚本：${artifacts.script_path}\n`);
    return { data: { blueprint, artifacts } };
  },
});
