/**
 * Clean-room helpers for the pluggable Image-to-3D `.glb` bridge:
 * binary GLB v2 validation, shell-free argv template parsing, URL sanitization,
 * bounded HTTP stream reading, Blender normalization script, and setup guide.
 */
import fs from 'node:fs';
import { abortReason } from '../procgroup';

export const GlbMagic = 0x46546c67;
export const GlbVersion = 2;
export const GlbJsonChunkType = 0x4e4f534a;
export const DefaultImage3dTimeoutMs = 180_000;
export const DefaultImage3dMaxBytes = 256 * 1024 * 1024;
export const SupportedImageExts = ['.png', '.jpg', '.jpeg', '.webp'] as const;

export interface GlbValidationResult {
  valid: boolean;
  version?: number;
  byteLength: number;
  declaredLength?: number;
  reason?: string;
}

export interface ImageTo3dSetupGuide {
  summary: string;
  options: Array<{ mode: 'cmd' | 'endpoint'; flag: string; env: string; example: string }>;
  hunyuan3d_hint: string;
}

export function validateGlbBuffer(bytes: Uint8Array): GlbValidationResult {
  const byteLength = bytes.byteLength;
  if (byteLength < 20) {
    return { valid: false, byteLength, reason: `GLB 文件过短（${byteLength} 字节，至少需要 20 字节）` };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== GlbMagic) {
    return {
      valid: false,
      byteLength,
      reason: `GLB 魔数无效：0x${magic.toString(16).padStart(8, '0')}（期望 0x46546c67 "glTF"）`,
    };
  }
  const version = view.getUint32(4, true);
  if (version !== GlbVersion) {
    return { valid: false, version, byteLength, reason: `不支持的 GLB 版本：${version}（仅支持 glTF v2）` };
  }
  const declaredLength = view.getUint32(8, true);
  if (declaredLength < 20 || declaredLength > byteLength) {
    return {
      valid: false,
      version,
      byteLength,
      declaredLength,
      reason: `GLB 声明长度无效：${declaredLength}（实际 ${byteLength} 字节）`,
    };
  }
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== GlbJsonChunkType) {
    return {
      valid: false,
      version,
      byteLength,
      declaredLength,
      reason: `GLB 首块类型无效：0x${chunkType.toString(16).padStart(8, '0')}（期望 JSON 块 0x4e4f534a）`,
    };
  }
  if (chunkLength === 0 || 20 + chunkLength > declaredLength) {
    return {
      valid: false,
      version,
      byteLength,
      declaredLength,
      reason: `GLB JSON 块长度越界：${chunkLength}（总声明长度 ${declaredLength}）`,
    };
  }
  return { valid: true, version, byteLength, declaredLength };
}

export function validateGlbFile(filePath: string): GlbValidationResult {
  if (!fs.existsSync(filePath)) return { valid: false, byteLength: 0, reason: `GLB 文件不存在：${filePath}` };
  return validateGlbBuffer(fs.readFileSync(filePath));
}

export function splitArgvTemplate(template: string): string[] {
  if (template.includes('\0')) throw new Error('--cmd 模板不能包含 NUL 字节');
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < template.length; i++) {
    const ch = template[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === '\\' && i + 1 < template.length) {
        const next = template[i + 1]!;
        if (next === '"' || next === '\\' || next === '$') {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === '\\' && i + 1 < template.length) {
      current += template[++i]!;
      inToken = true;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) throw new Error('--cmd 模板存在未闭合的引号');
  if (inToken) tokens.push(current);
  if (tokens.length === 0) throw new Error('--cmd 模板不能为空');
  return tokens;
}

/**
 * Splits template tokens FIRST, then substitutes {input} / {output} directly inside argv elements
 * so untrusted paths containing spaces or shell metacharacters never pass through a shell.
 */
export function buildImage3dCommandArgv(
  template: string,
  inputPath: string,
  outputGlbPath: string,
): { file: string; args: string[] } {
  const tokens = splitArgvTemplate(template);
  const hasInput = tokens.some((token) => token.includes('{input}'));
  const hasOutput = tokens.some((token) => token.includes('{output}'));
  if (hasInput !== hasOutput) {
    throw new Error('--cmd 模板必须同时包含 {input} 与 {output}，或者都不写（自动追加在末尾）');
  }
  const substituted = hasInput
    ? tokens.map((token) => token.replaceAll('{input}', inputPath).replaceAll('{output}', outputGlbPath))
    : [...tokens, inputPath, outputGlbPath];
  const [file, ...args] = substituted;
  return { file: file!, args };
}

export function assertImage3dEndpointUrl(raw: string): URL {
  if (raw.includes('\0')) throw new Error('--endpoint 不能包含 NUL 字节');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch (err) {
    throw new Error(`--endpoint 不是合法 URL：${raw}`, { cause: err });
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--endpoint 仅支持 http/https 协议：${raw}`);
  }
  return url;
}

export function sanitizeEndpointForMetadata(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

export function imageMimeType(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  const cl = response.headers.get('content-length')?.trim();
  if (cl && /^\d+$/.test(cl) && Number(cl) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Image-to-3D 响应超出大小上限（${maxBytes} 字节）`);
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error(`Image-to-3D 响应超出大小上限（${maxBytes} 字节）`);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      if (signal.aborted) {
        await reader.cancel(signal.reason).catch(() => {});
        throw abortReason(signal);
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Image-to-3D 响应超出大小上限（${maxBytes} 字节）`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore already released readers.
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export function buildImage3dSetupGuide(): ImageTo3dSetupGuide {
  return {
    summary: '未配置 Image-to-3D 后端。OnSet 不内置任何 GPL 或大模型权重，可通过本地 CLI 或 HTTP 服务即插即用。',
    options: [
      {
        mode: 'cmd',
        flag: '--cmd "<template with {input} and {output}>"',
        env: 'ONSET_IMAGE3D_CMD',
        example: 'ONSET_IMAGE3D_CMD="python3 /path/to/hunyuan3d_wrap.py --image {input} --out {output}"',
      },
      {
        mode: 'endpoint',
        flag: '--endpoint <http://host:port/generate>',
        env: 'ONSET_IMAGE3D_URL',
        example: 'ONSET_IMAGE3D_URL="http://127.0.0.1:8080/v1/image-to-3d"',
      },
    ],
    hunyuan3d_hint:
      '推荐本地部署 Hunyuan3D-2mini（或其他支持图片转 GLB v2 的服务），提供返回二进制 .glb 或 JSON {glb_base64 / glb_url} 的 HTTP 接口，或接收 {input} {output} 的无壳 CLI 封装脚本；可选设置 ONSET_IMAGE3D_API_KEY。',
  };
}

const Image3dNormalizePython = String.raw`
import argparse
import json
import os
import sys
import traceback
import bpy
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"

def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(prog="image3d_normalize")
    parser.add_argument("--in", dest="src", required=True)
    parser.add_argument("--out", dest="dst", required=True)
    parser.add_argument("--target-size", type=float, default=1.0)
    args = parser.parse_args(argv)
    if args.target_size <= 0:
        raise ValueError("target-size must be positive")
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(args.src))
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        raise ValueError("imported GLB contains no mesh objects")
    points = [obj.matrix_world @ Vector(corner) for obj in meshes for corner in obj.bound_box]
    mins = [min(p[i] for p in points) for i in range(3)]
    maxs = [max(p[i] for p in points) for i in range(3)]
    dims = [maxs[i] - mins[i] for i in range(3)]
    max_dim = max(dims)
    scale = (args.target_size / max_dim) if max_dim > 0 else 1.0
    cx = (mins[0] + maxs[0]) * 0.5
    cy = (mins[1] + maxs[1]) * 0.5
    mz = mins[2]
    root = bpy.data.objects.new("OnSetNormalizedRoot", None)
    bpy.context.scene.collection.objects.link(root)
    for obj in meshes:
        if obj.parent is None:
            obj.parent = root
    root.location = (-cx * scale, -cy * scale, -mz * scale)
    root.scale = (scale, scale, scale)
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    triangles = 0
    for obj in meshes:
        eval_obj = obj.evaluated_get(depsgraph)
        mesh = eval_obj.to_mesh()
        mesh.calc_loop_triangles()
        triangles += len(mesh.loop_triangles)
        eval_obj.to_mesh_clear()
    norm_points = [obj.matrix_world @ Vector(corner) for obj in meshes for corner in obj.bound_box]
    nmin = [min(p[i] for p in norm_points) for i in range(3)]
    nmax = [max(p[i] for p in norm_points) for i in range(3)]
    out_path = os.path.abspath(args.dst)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=out_path, export_format="GLB", use_selection=True, export_yup=True, export_apply=True)
    print(SENTINEL + json.dumps({
        "ok": True,
        "normalized": True,
        "triangle_count": triangles,
        "bounds_mm": {"x": round((nmax[0] - nmin[0]) * 1000, 3), "y": round((nmax[1] - nmin[1]) * 1000, 3), "z": round((nmax[2] - nmin[2]) * 1000, 3)},
        "up_axis": "Y",
    }, sort_keys=True), flush=True)

try:
    main()
except Exception as exc:
    print(SENTINEL + json.dumps({"ok": False, "error": str(exc), "traceback": traceback.format_exc(limit=6)}), flush=True)
    sys.exit(1)
`;

export function image3dNormalizePythonSource(): string {
  return `${Image3dNormalizePython.trim()}\n`;
}
