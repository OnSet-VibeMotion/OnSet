import fs from 'node:fs';
import path from 'node:path';
import { type ContactSheetTileInput, meanAbsoluteDifference, writeLabeledContactSheet } from '../mediaprobe';
import { browserSeekHelperJS, type SceneSession, withSceneSession } from './cdp_session';
import { analyzeLookdevAAA } from './lookdev-aaa-rules';
import {
  analyzeLookdevPixels,
  compareLookdevReports,
  emptyLookdevGeometry,
  parseLookdevBeforeJSON,
} from './lookdev-probe-analysis';
import { lookdevBrowserAuditScript } from './lookdev-probe-browser';
import type {
  LookdevAAABrowserTelemetry,
  LookdevBeforeDelta,
  LookdevGeometry,
  LookdevReport,
  ProbeLookdevOptions,
} from './lookdev-probe-types';
import { LookdevProbeSchemaVersion } from './lookdev-probe-types';
import { decodePngFrame } from './png_stats';
import { slicePngBufferToTiles } from './tile-inspect';

type Diagnostic<T> = { value: T; errors: { message?: string }[] };

export * from './lookdev-aaa-rules';
export * from './lookdev-probe-analysis';
export * from './lookdev-probe-browser';
export * from './lookdev-probe-types';

interface RawAudit extends LookdevAAABrowserTelemetry {
  meshes?: LookdevGeometry['unstylized_meshes'];
  vertexCount?: number;
  triangleCount?: number;
  drawCalls?: number;
  materialCount?: number;
  shadowCasterCount?: number;
  shadowReceiverCount?: number;
  lights?: number;
  shadowLights?: number;
  webglError?: string;
}

export const LookdevAttribution = {
  lookdev:
    'Clean-room; design informed by MIT ShawnLYZ/stylized-3d & ShawnLYZ/cinematic-3d, Copyright (c) 2026 ShawnLYZ. MIT: https://opensource.org/license/mit/',
  camera_and_shadows:
    'Clean-room; design informed by Apache-2.0 google/three-live PRs #454–#458, Copyright 2026 Google LLC. License: https://github.com/google/three-live/blob/main/LICENSE',
};

/** Seek and explicitly render the registered Three.js stage before taking pixels. */
function lookdevSeekScript(atSeconds: number, fps: number): string {
  if (!Number.isFinite(atSeconds) || atSeconds < 0) throw new Error('Lookdev 采样时刻须是非负有限数值');
  const frame = Math.round(atSeconds * fps);
  return `(async () => {
    ${browserSeekHelperJS}
    await __onsetSeekTo(${JSON.stringify(frame)}, ${JSON.stringify(atSeconds)});
    const h = window.__ONSET_STAGE__;
    if (h && h.renderer && h.scene && h.camera && typeof h.renderer.render === 'function') {
      h.renderer.render(h.scene, h.camera);
    }
    return true;
  })()`;
}

/** Opt-in orbit contract: set {scene, camera, renderer} on window.__ONSET_STAGE__. */
function orbitScript(angle: number): string {
  return `(() => {
    const h = window.__ONSET_STAGE__;
    const c = h && h.camera, s = h && h.scene, r = h && h.renderer;
    if (!c || !s || !c.position || typeof c.lookAt !== 'function') return false;
    if (!h.__lookdevOrbit) {
      const target = h.target ? h.target.clone() : (h.controls && h.controls.target ? h.controls.target.clone() : null);
      h.__lookdevOrbit = { position: c.position.clone(), target, quaternion: c.quaternion && c.quaternion.clone() };
    }
    const original = h.__lookdevOrbit;
    c.position.copy(original.position);
    if (${Number(angle)} === 0) {
      if (original.quaternion) c.quaternion.copy(original.quaternion);
      c.updateMatrixWorld && c.updateMatrixWorld(true);
      if (r && typeof r.render === 'function') r.render(s, c);
      return true;
    }
    const target = original.target || (c.position.clone().set(0, 0, 0));
    c.position.sub(target).applyAxisAngle({ x: 0, y: 1, z: 0 }, ${(Number(angle) * Math.PI) / 180}).add(target);
    c.lookAt(target);
    c.updateMatrixWorld && c.updateMatrixWorld(true);
    if (h.controls && typeof h.controls.update === 'function') h.controls.update();
    if (r && typeof r.render === 'function') r.render(s, c);
    return true;
  })()`;
}

function restoreOrbitScript(): string {
  return `(() => {
    const h = window.__ONSET_STAGE__, o = h && h.__lookdevOrbit;
    if (!o) return;
    h.camera.position.copy(o.position);
    if (o.target) h.camera.lookAt(o.target);
    if (o.quaternion) h.camera.quaternion.copy(o.quaternion);
    if (h.controls && typeof h.controls.update === 'function') h.controls.update();
    h.camera.updateMatrixWorld && h.camera.updateMatrixWorld(true);
    if (h.renderer && typeof h.renderer.render === 'function') h.renderer.render(h.scene, h.camera);
    delete h.__lookdevOrbit;
  })()`;
}

function auditGeometry(raw: RawAudit): LookdevGeometry {
  if (!raw.found) return emptyLookdevGeometry();
  const plain = raw.meshes ?? [];
  const count = raw.meshCount ?? 0;
  return {
    found: true,
    mesh_count: count,
    vertex_count: raw.vertexCount ?? 0,
    triangle_count: raw.triangleCount ?? 0,
    draw_calls: raw.drawCalls ?? 0,
    material_count: raw.materialCount ?? 0,
    shadow_caster_count: raw.shadowCasterCount ?? 0,
    shadow_receiver_count: raw.shadowReceiverCount ?? 0,
    unstylized_count: plain.length,
    unstylized_ratio: count > 0 ? Math.round((plain.length / count) * 10000) / 10000 : 0,
    unstylized_meshes: plain,
  };
}

async function captureRaw(session: SceneSession): Promise<{ png: Buffer; frame: ReturnType<typeof decodePngFrame> }> {
  if (!session.captureScreenshot) throw new Error('Lookdev 探针需要 CDP Page.captureScreenshot');
  const png = await session.captureScreenshot();
  return { png, frame: decodePngFrame(png, 0) };
}

function comparePixels(
  current: ReturnType<typeof decodePngFrame>,
  before: ReturnType<typeof decodePngFrame>,
): Pick<LookdevBeforeDelta, 'mean_absolute_pixel_difference' | 'same_dimensions'> {
  const same = current.width === before.width && current.height === before.height;
  return {
    same_dimensions: same,
    ...(same ? { mean_absolute_pixel_difference: meanAbsoluteDifference(current.rgb, before.rgb) } : {}),
  };
}

function loadBefore(
  beforePath: string | undefined,
  current: ReturnType<typeof decodePngFrame>,
  geometry: LookdevGeometry,
  luminance: ReturnType<typeof analyzeLookdevPixels>,
) {
  if (!beforePath) return undefined;
  if (path.extname(beforePath).toLowerCase() === '.json') {
    return compareLookdevReports(
      { geometry, luminance },
      parseLookdevBeforeJSON(fs.readFileSync(beforePath, 'utf8')),
      beforePath,
    );
  }
  if (path.extname(beforePath).toLowerCase() !== '.png') throw new Error('--before 仅支持 JSON 报告或 PNG 截图');
  const beforeFrame = decodePngFrame(fs.readFileSync(beforePath), 0);
  const beforeLuminance = analyzeLookdevPixels(beforeFrame);
  return {
    source: beforePath,
    crushed_black_ratio: luminance.crushed_black_ratio - beforeLuminance.crushed_black_ratio,
    blown_highlight_ratio: luminance.blown_highlight_ratio - beforeLuminance.blown_highlight_ratio,
    contrast_spread: luminance.contrast_spread - beforeLuminance.contrast_spread,
    ...comparePixels(current, beforeFrame),
  };
}

/** Runs against an existing session; kept separate so pixel/report tests never launch a browser. */
export async function probeLookdevSession(options: ProbeLookdevOptions, session: SceneSession): Promise<LookdevReport> {
  const errors: string[] = [];
  const collect = <T>(evaluation: Diagnostic<T>): T => {
    errors.push(...evaluation.errors.map((error) => error.message ?? String(error)));
    return evaluation.value;
  };
  collect(
    await session.evaluate(lookdevSeekScript(options.sampleTimeSeconds ?? 0.1, session.fps), { collectErrors: true }),
  );
  const { png: screenshotPng, frame } = await captureRaw(session);
  const tiles = options.tilesDir
    ? slicePngBufferToTiles(screenshotPng, options.tilesDir, { maxEdge: options.tileMaxEdge })
    : undefined;
  const raw = collect(await session.evaluate<RawAudit>(lookdevBrowserAuditScript(), { collectErrors: true }));
  const geometry = auditGeometry(raw);
  const luminance = analyzeLookdevPixels(frame, options.paletteSize);
  const aaaLookdev = analyzeLookdevAAA(raw, luminance, options.aaa === true);
  const webglErrors = raw.webglError ? [raw.webglError] : [];
  const warnings: string[] = [];
  if (!geometry.found) warnings.push('未发现 window.__ONSET_STAGE__ 注册的 Three.js Scene；仅执行像素检查。');
  if (geometry.unstylized_count > 0)
    warnings.push(`${geometry.unstylized_count}/${geometry.mesh_count} 个网格材质或光影参与仍显默认。`);
  if (luminance.contrast_spread < 70) warnings.push(`明暗动态范围仅 ${luminance.contrast_spread} 个色阶（p5–p95）。`);
  if (luminance.crushed_black_ratio > 0.45) warnings.push('暗部压死像素超过 45%，细节可能丢失。');
  if (luminance.blown_highlight_ratio > 0.15) warnings.push('高光溢出像素超过 15%，请检查曝光或主光。');
  const before = loadBefore(options.before, frame, geometry, luminance);
  let contact_sheet: LookdevReport['contact_sheet'];
  let orbitAvailable = true;
  if (options.contactSheetPath) {
    const angles = options.orbitAngles?.length ? [...options.orbitAngles] : [0, 45, 90, 135, 180, 225, 270, 315];
    const capturedAngles: number[] = [];
    const tiles: ContactSheetTileInput[] = [];
    try {
      for (const angle of angles) {
        const rotated = collect(await session.evaluate<boolean>(orbitScript(angle), { collectErrors: true }));
        if (!rotated) {
          orbitAvailable = false;
          warnings.push('当前页面不支持相机环绕；联系表仅保留实际可用的当前画面。');
          if (tiles.length === 0) {
            tiles.push({ png: await session.captureScreenshot!(), badge: 'current; orbit unavailable' });
          }
          break;
        }
        tiles.push({ png: await session.captureScreenshot!(), badge: `${angle} deg` });
        capturedAngles.push(angle);
      }
    } finally {
      try {
        collect(await session.evaluate(restoreOrbitScript(), { collectErrors: true }));
      } catch (error) {
        // Do not replace an earlier orbit/capture exception with a cleanup failure.
        errors.push(`恢复相机失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const sheet = writeLabeledContactSheet(options.contactSheetPath, tiles, { tileWidth: 480 });
    contact_sheet = {
      path: options.contactSheetPath,
      width: sheet.width,
      height: sheet.height,
      columns: sheet.columns,
      rows: sheet.rows,
      angles: capturedAngles,
    };
  }
  return {
    schema_version: LookdevProbeSchemaVersion,
    ok:
      geometry.found &&
      geometry.unstylized_count === 0 &&
      errors.length === 0 &&
      webglErrors.length === 0 &&
      orbitAvailable &&
      (!options.aaa || aaaLookdev.ok),
    scene: options.sceneDir,
    entry: session.entry,
    geometry,
    luminance,
    aaaLookdev,
    runtime: { errors, webgl_errors: webglErrors },
    warnings,
    ...(contact_sheet ? { contact_sheet } : {}),
    ...(tiles ? { tiles } : {}),
    ...(before ? { before } : {}),
    attribution: LookdevAttribution,
  };
}

/** Headless Three.js material/shadow audit + rendered pixel diagnostics + multi-angle QA sheet. */
export async function probeLookdev(options: ProbeLookdevOptions): Promise<LookdevReport> {
  return withSceneSession(options, (session) => probeLookdevSession(options, session));
}
