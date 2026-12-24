// Pure look-development pixel and delta analysis (headless, deterministic).
import { goRound } from '../gofmt';
import type {
  LookdevBeforeDelta,
  LookdevGeometry,
  LookdevLuminance,
  LookdevReport,
  PaletteSwatch,
} from './lookdev-probe-types';
import type { DecodedPngFrame } from './png_stats';

const roundRatio = (n: number): number => goRound(n * 10000) / 10000;

function percentile(histogram: readonly number[], count: number, ratio: number): number {
  const threshold = Math.max(1, count * ratio);
  let sum = 0;
  for (let i = 0; i < histogram.length; i++) {
    sum += histogram[i]!;
    if (sum >= threshold) return i;
  }
  return 255;
}

/** BT.709 luminance, a full 256-bin histogram, 5–95% contrast and quantized dominant palette. */
export function analyzeLookdevPixels(
  frame: Pick<DecodedPngFrame, 'width' | 'height' | 'rgb'>,
  paletteSize = 6,
): LookdevLuminance {
  const histogram = Array.from({ length: 256 }, () => 0);
  const colors = new Map<number, [number, number, number, number]>();
  const count = frame.width * frame.height;
  if (count <= 0 || frame.rgb.length < count * 3) throw new Error('Lookdev 截图像素长度不足');
  let sum = 0;
  let sumSquares = 0;
  for (let pixel = 0; pixel < count; pixel++) {
    const i = pixel * 3;
    const r = frame.rgb[i]!;
    const g = frame.rgb[i + 1]!;
    const b = frame.rgb[i + 2]!;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    histogram[goRound(luminance)]!++;
    sum += luminance;
    sumSquares += luminance * luminance;
    // 4 bits per channel offers stable anti-noise grouping without ignoring small props.
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = colors.get(key) ?? [0, 0, 0, 0];
    bin[0]++;
    bin[1] += r;
    bin[2] += g;
    bin[3] += b;
    colors.set(key, bin);
  }
  const palette: PaletteSwatch[] = [...colors.values()]
    .map(([n, r, g, b]) => {
      const rgb: [number, number, number] = [goRound(r / n), goRound(g / n), goRound(b / n)];
      return {
        rgb,
        hex: `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`,
        ratio: roundRatio(n / count),
      };
    })
    .sort((a, b) => b.ratio - a.ratio || a.hex.localeCompare(b.hex))
    .slice(0, Math.max(1, Math.min(12, Math.trunc(paletteSize))));
  const p5 = percentile(histogram, count, 0.05);
  const p95 = percentile(histogram, count, 0.95);
  return {
    width: frame.width,
    height: frame.height,
    histogram,
    mean: sum / count,
    stddev: Math.sqrt(Math.max(0, sumSquares / count - (sum / count) ** 2)),
    p5,
    median: percentile(histogram, count, 0.5),
    p95,
    contrast_spread: p95 - p5,
    crushed_black_ratio: roundRatio(histogram.slice(0, 9).reduce((a, b) => a + b, 0) / count),
    blown_highlight_ratio: roundRatio(histogram.slice(250).reduce((a, b) => a + b, 0) / count),
    dominant_colors: palette,
  };
}

export function emptyLookdevGeometry(): LookdevGeometry {
  return {
    found: false,
    mesh_count: 0,
    vertex_count: 0,
    triangle_count: 0,
    draw_calls: 0,
    material_count: 0,
    shadow_caster_count: 0,
    shadow_receiver_count: 0,
    unstylized_count: 0,
    unstylized_ratio: 0,
    unstylized_meshes: [],
  };
}

export function compareLookdevReports(
  current: Pick<LookdevReport, 'geometry' | 'luminance'>,
  before: Pick<LookdevReport, 'geometry' | 'luminance'>,
  source: string,
): LookdevBeforeDelta {
  return {
    source,
    crushed_black_ratio: roundRatio(current.luminance.crushed_black_ratio - before.luminance.crushed_black_ratio),
    blown_highlight_ratio: roundRatio(current.luminance.blown_highlight_ratio - before.luminance.blown_highlight_ratio),
    contrast_spread: current.luminance.contrast_spread - before.luminance.contrast_spread,
    unstylized_ratio: roundRatio(current.geometry.unstylized_ratio - before.geometry.unstylized_ratio),
    vertex_count: current.geometry.vertex_count - before.geometry.vertex_count,
  };
}

/** Select the most relevant JSON report from both native and reference look JSON layouts. */
export function parseLookdevBeforeJSON(raw: string): Pick<LookdevReport, 'geometry' | 'luminance'> {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const root = (parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed) as Record<string, unknown>;
  if (root.luminance && root.geometry) return root as unknown as Pick<LookdevReport, 'geometry' | 'luminance'>;
  // Read-only compatibility with the two MIT reference probe JSON reports.
  if (root.light && root.scene) {
    const light = root.light as Record<string, number>;
    const scene = root.scene as Record<string, number>;
    return {
      geometry: {
        ...emptyLookdevGeometry(),
        vertex_count: scene.vertices ?? 0,
        unstylized_ratio: scene.plainMeshes ?? scene.flatMeshes ?? 0,
      },
      luminance: {
        crushed_black_ratio: (light.blackPct ?? 0) / 100,
        blown_highlight_ratio: (light.blownPct ?? 0) / 100,
        contrast_spread: (light.p95 ?? 0) - (light.p5 ?? 0),
      } as LookdevLuminance,
    };
  }
  throw new Error('--before JSON 不是受支持的 Lookdev 报告');
}
