/**
 * Clean-room six-view inspection. Workflow attribution: sixtysevenlf/dsh-blender-plugin,
 * BSD-3-Clause. No source copied; the source .blend is opened read-only and never saved.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeLabeledContactSheet } from '../mediaprobe/contact_sheet';
import { existingFile, outputPath } from './paths';
import { BlenderProcessError, type BlenderRunResult, type RunBlenderOptions, runBlender } from './runner';

export const CanonicalViewportViews = ['front', 'back', 'left', 'right', 'top', 'iso-3q'] as const;
export type CanonicalViewportView = (typeof CanonicalViewportViews)[number];

export interface ViewportCaptureOptions {
  outDir: string;
  contactSheet?: string;
  resolution?: number;
  engine?: 'BLENDER_WORKBENCH' | 'BLENDER_EEVEE';
  env?: Record<string, string | undefined>;
  executable?: string;
  projectDir?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  tempRoot?: string;
  runner?: (options: RunBlenderOptions) => Promise<BlenderRunResult>;
}

export interface ViewportCaptureUnavailable {
  ok: true;
  available: false;
  reason: string;
  plannedViews: CanonicalViewportView[];
  readOnly: true;
}

export interface CapturedViewport {
  name: CanonicalViewportView;
  path: string;
  bytes: number;
}

export interface ViewportCaptureResult {
  ok: true;
  available: true;
  views: CapturedViewport[];
  contactSheet?: string;
  executable: string | null;
  readOnly: true;
  sourceSha256: string;
}

function digest(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function viewportCapturePythonSource(): string {
  return String.raw`import bpy
import json
import os
import sys
from mathutils import Vector

SENTINEL = "ONSET_BLENDER_JSON:"
args = sys.argv[sys.argv.index("--") + 1:]
out_dir = args[args.index("--out") + 1]
resolution = int(args[args.index("--res") + 1])
engine = args[args.index("--engine") + 1]
os.makedirs(out_dir, exist_ok=True)

points = []
for obj in bpy.context.scene.objects:
    if obj.hide_render or obj.type not in {"MESH", "CURVE", "SURFACE", "META", "FONT"}:
        continue
    points.extend(obj.matrix_world @ Vector(corner) for corner in obj.bound_box)
if points:
    low = Vector(tuple(min(point[i] for point in points) for i in range(3)))
    high = Vector(tuple(max(point[i] for point in points) for i in range(3)))
else:
    low = Vector((-1, -1, -1))
    high = Vector((1, 1, 1))
center = (low + high) * 0.5
radius = max((high - low).length * 0.5, 0.1)

scene = bpy.context.scene
original_camera = scene.camera
camera_data = bpy.data.cameras.new("ONSET_READONLY_INSPECTION")
camera = bpy.data.objects.new("ONSET_READONLY_INSPECTION", camera_data)
scene.collection.objects.link(camera)
scene.camera = camera
camera_data.type = "ORTHO"
camera_data.ortho_scale = radius * 2.4
camera_data.clip_start = max(radius * 0.001, 0.001)
camera_data.clip_end = max(radius * 100, 1000)
if engine == "BLENDER_EEVEE":
    try:
        scene.render.engine = "BLENDER_EEVEE"
    except TypeError:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
else:
    scene.render.engine = engine
scene.render.resolution_x = resolution
scene.render.resolution_y = resolution
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
scene.render.film_transparent = False
if engine == "BLENDER_WORKBENCH":
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "MATERIAL"
    scene.display.shading.show_shadows = True
    scene.display.shading.show_cavity = True

views = []
directions = (
    ("front", (0, -1, 0)),
    ("back", (0, 1, 0)),
    ("left", (-1, 0, 0)),
    ("right", (1, 0, 0)),
    ("top", (0, 0, 1)),
    ("iso-3q", (1, -1, 0.8)),
)
try:
    for name, direction in directions:
        camera.location = center + Vector(direction).normalized() * max(radius * 4, 10)
        camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(out_dir, name + ".png")
        bpy.context.view_layer.update()
        bpy.ops.render.render(write_still=True)
        views.append({"name": name, "path": scene.render.filepath})
finally:
    scene.camera = original_camera
    bpy.data.objects.remove(camera, do_unlink=True)
    bpy.data.cameras.remove(camera_data)

print(SENTINEL + json.dumps({
    "ok": True,
    "kind": "viewport_capture",
    "views": views,
    "read_only": True,
    "source": bpy.data.filepath,
}, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)
`;
}

/** Render six temporary-camera previews; no save operator exists in the generated worker. */
export async function captureViewportViews(
  blend: string,
  options: ViewportCaptureOptions,
): Promise<ViewportCaptureResult | ViewportCaptureUnavailable> {
  const source = existingFile(blend, 'blend', '.blend');
  const resolution = options.resolution ?? 512;
  if (!Number.isSafeInteger(resolution) || resolution < 16 || resolution > 4096) {
    throw new Error('resolution 必须是 16..4096 的整数');
  }
  const outDir = outputPath(options.outDir, 'outDir');
  const sheet = options.contactSheet ? outputPath(options.contactSheet, 'contactSheet', '.png') : undefined;
  const engine = options.engine ?? 'BLENDER_WORKBENCH';
  const before = digest(source);
  const temporary = fs.mkdtempSync(path.join(options.tempRoot ?? os.tmpdir(), 'onset-viewport-capture-'));
  const script = path.join(temporary, 'viewport_capture.py');
  try {
    fs.writeFileSync(script, viewportCapturePythonSource(), { mode: 0o600 });
    const run = options.runner ?? runBlender;
    const result = await run({
      script,
      blend: source,
      env: options.env,
      executable: options.executable,
      projectDir: options.projectDir,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      args: ['--out', outDir, '--res', String(resolution), '--engine', engine],
    });
    if (digest(source) !== before) throw new Error(`只读视口捕获意外改写了源文件：${source}`);
    if (result.code === 2 && result.installHint !== undefined) {
      return {
        ok: true,
        available: false,
        reason: result.error ?? result.installHint,
        plannedViews: [...CanonicalViewportViews],
        readOnly: true,
      };
    }
    if (!result.ok || !result.data) {
      throw new BlenderProcessError(
        result.code === 0 ? 1 : result.code,
        result.error ?? '视口捕获没有返回 JSON',
        result,
      );
    }
    fs.mkdirSync(outDir, { recursive: true });
    const views = CanonicalViewportViews.map((name) => {
      const file = path.join(outDir, `${name}.png`);
      if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error(`视口捕获缺少输出：${file}`);
      return { name, path: file, bytes: fs.statSync(file).size };
    });
    if (sheet) {
      writeLabeledContactSheet(
        sheet,
        views.map((view) => ({ file: view.path, label: view.name })),
        { columns: 3, tileWidth: resolution, padding: 8, margin: 8 },
      );
    }
    return {
      ok: true,
      available: true,
      views,
      ...(sheet ? { contactSheet: sheet } : {}),
      executable: result.executable,
      readOnly: true,
      sourceSha256: before,
    };
  } finally {
    if (fs.existsSync(source) && digest(source) !== before) throw new Error(`源 .blend 在捕获期间发生变化：${source}`);
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

export const captureBlenderViewports = captureViewportViews;
