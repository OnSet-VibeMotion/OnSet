// Pure AAA 3D look-development rules. Advisory by default; enforcement only changes severity.
import type {
  LookdevAAABrowserTelemetry,
  LookdevAAADiagnostic,
  LookdevAAADiagnosticCode,
  LookdevAAAReport,
  LookdevLuminance,
} from './lookdev-probe-types';

const toneMappingNames: Record<number, string> = {
  0: 'NoToneMapping',
  1: 'LinearToneMapping',
  2: 'ReinhardToneMapping',
  3: 'CineonToneMapping',
  4: 'ACESFilmicToneMapping',
  5: 'CustomToneMapping',
  6: 'AgXToneMapping',
  7: 'NeutralToneMapping',
};

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toneMappingName(value: LookdevAAABrowserTelemetry['toneMapping']): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return toneMappingNames[value] ?? `UnknownToneMapping(${value})`;
  }
  return typeof value === 'string' && value !== '' ? value : null;
}

export function emptyLookdevAAA(): LookdevAAAReport {
  return {
    applicable: false,
    ok: true,
    hasEnvironmentIBL: false,
    environmentIntensity: null,
    toneMapping: null,
    toneMappingExposure: null,
    shadowMapEnabled: false,
    cinemaStage: null,
    pbrMeshCount: 0,
    pbrDetailCoverage: 0,
    barePlasticMeshes: [],
    contactShadowDetected: false,
    diagnostics: [],
  };
}

/** Apply one deterministic rule set to native browser telemetry and the existing pixel histogram. */
export function analyzeLookdevAAA(
  raw: LookdevAAABrowserTelemetry,
  luminance: Pick<LookdevLuminance, 'contrast_spread' | 'crushed_black_ratio' | 'blown_highlight_ratio'>,
  enforced = false,
): LookdevAAAReport {
  const pbrMeshCount = Math.max(0, Math.trunc(raw.pbrMeshCount ?? 0));
  const barePlasticMeshes = (raw.barePlasticMeshes ?? []).filter((name) => typeof name === 'string').slice(0, 12);
  const derivedCoverage = pbrMeshCount > 0 ? (pbrMeshCount - barePlasticMeshes.length) / pbrMeshCount : 0;
  const coverage = finite(raw.pbrDetailCoverage) ?? derivedCoverage;
  const result: LookdevAAAReport = {
    ...emptyLookdevAAA(),
    applicable: raw.found === true && (raw.meshCount ?? 0) > 0,
    hasEnvironmentIBL: raw.hasEnvironmentIBL === true,
    environmentIntensity: finite(raw.environmentIntensity),
    toneMapping: toneMappingName(raw.toneMapping),
    toneMappingExposure: finite(raw.toneMappingExposure),
    shadowMapEnabled: (raw.shadowMapEnabled ?? raw.rendererShadows) === true,
    cinemaStage: raw.cinemaStage ?? null,
    pbrMeshCount,
    pbrDetailCoverage: Math.round(Math.max(0, Math.min(1, coverage)) * 10000) / 10000,
    barePlasticMeshes,
    contactShadowDetected: raw.contactShadowDetected === true,
  };
  if (!result.applicable) return result;

  const diagnostics: LookdevAAADiagnostic[] = [];
  const severity = enforced ? 'error' : 'warn';
  const add = (code: LookdevAAADiagnosticCode, message: string, repair: string, meshes?: string[]) => {
    diagnostics.push({ code, severity, message, repair, ...(meshes?.length ? { meshes } : {}) });
  };
  if (pbrMeshCount > 0 && !result.hasEnvironmentIBL) {
    add(
      'missing_ibl_environment',
      `${pbrMeshCount} 个 PBR 网格没有 scene.environment IBL，金属与粗糙表面会失去真实反射。`,
      "使用 createCinemaStage(...) 或 applyIBLStudio(scene, renderer, 'studio-softbox') 配置 IBL，并核对 environmentIntensity。",
    );
  }
  if (result.toneMapping === 'NoToneMapping' || result.toneMapping === 'LinearToneMapping') {
    add(
      'flat_tone_mapping',
      `当前 ${result.toneMapping} 容易压平高光与暗部层次。`,
      '改用 AgXToneMapping（首选）或 ACESFilmicToneMapping，再用 toneMappingExposure 校准动态范围。',
    );
  }
  if (result.pbrDetailCoverage < 0.7 && barePlasticMeshes.length > 0) {
    add(
      'bare_plastic_materials',
      `PBR 微表面覆盖率仅 ${Math.round(result.pbrDetailCoverage * 100)}%（要求至少 70%）：${barePlasticMeshes.join('、')}。`,
      '为点名网格使用 createPBRMaterial(...) 添加 normal/bump/roughness 微表面细节，或执行 enforceScenePBR(scene)。',
      barePlasticMeshes,
    );
  }
  if (!result.shadowMapEnabled && !result.contactShadowDetected) {
    add(
      'missing_contact_shadow',
      'shadowMap 已关闭且未发现 contact-shadow，主体与地面可能失去接触关系。',
      '启用 renderer.shadowMap.enabled 并配置投影，或添加 userData.onsetContactShadow 的 contact-shadow 网格。',
    );
  }
  if (
    luminance.contrast_spread < 70 ||
    luminance.crushed_black_ratio > 0.45 ||
    luminance.blown_highlight_ratio > 0.15
  ) {
    add(
      'washed_out_or_crushed_exposure',
      `动态范围 p5–p95=${luminance.contrast_spread}，压黑=${Math.round(luminance.crushed_black_ratio * 100)}%，高光溢出=${Math.round(luminance.blown_highlight_ratio * 100)}%。`,
      '调整 toneMappingExposure 与灯光强度：p5–p95 至少 70 色阶，压黑不超过 45%，高光溢出不超过 15%。',
    );
  }
  result.diagnostics = diagnostics;
  result.ok = diagnostics.length === 0;
  return result;
}
