import { goRound } from '../gofmt';
import { compareBytes } from '../gojson';
import type { RgbFrame } from '../mediaprobe/rgb_frames';
import type { Oklab, StylePalette } from './types';

interface ColorPoint {
  rgb: [number, number, number];
  lab: Oklab;
  weight: number;
}

interface Cluster extends ColorPoint {
  share: number;
}

const round6 = (n: number) => goRound(n * 1e6) / 1e6 + 0;
const clamp = (n: number) => Math.max(0, Math.min(1, n));

export function rgbToOklab(rgb: readonly [number, number, number]): Oklab {
  const linear = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = linear as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function labToRgb(lab: Oklab): [number, number, number] {
  const l = (lab.l + 0.3963377774 * lab.a + 0.2158037573 * lab.b) ** 3;
  const m = (lab.l - 0.1055613458 * lab.a - 0.0638541728 * lab.b) ** 3;
  const s = (lab.l - 0.0894841775 * lab.a - 1.291485548 * lab.b) ** 3;
  const linear: [number, number, number] = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((v) => {
    const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, goRound(clamp(c) * 255)));
  }) as [number, number, number];
}

export function hexOf(rgb: readonly [number, number, number]): string {
  return (
    '#' +
    rgb
      .map((v) =>
        Math.max(0, Math.min(255, goRound(v)))
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

export function rgbOfHex(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`无效颜色：${hex}`);
  return [0, 2, 4].map((offset) => Number.parseInt(match[1]!.slice(offset, offset + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function mix(a: string, b: string, amount: number): string {
  const x = rgbOfHex(a);
  const y = rgbOfHex(b);
  return hexOf(x.map((v, i) => v * (1 - amount) + y[i]! * amount) as [number, number, number]);
}

export function relativeLuminance(hex: string): number {
  const channels = rgbOfHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
}

export function contrastRatio(a: string, b: string): number {
  const x = relativeLuminance(a);
  const y = relativeLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function pointsFromFrames(frames: readonly RgbFrame[]): ColorPoint[] {
  const bins = new Map<number, { sum: [number, number, number]; count: number }>();
  for (const frame of frames) {
    const pixels = frame.width * frame.height;
    const stride = Math.max(1, Math.floor(pixels / 2048));
    for (let i = 0; i < pixels; i += stride) {
      const j = i * 3;
      const rgb: [number, number, number] = [frame.rgb[j]!, frame.rgb[j + 1]!, frame.rgb[j + 2]!];
      const key = (rgb[0] >> 3) * 1024 + (rgb[1] >> 3) * 32 + (rgb[2] >> 3);
      const bin = bins.get(key) ?? { sum: [0, 0, 0], count: 0 };
      bin.sum = [bin.sum[0] + rgb[0], bin.sum[1] + rgb[1], bin.sum[2] + rgb[2]];
      bin.count++;
      bins.set(key, bin);
    }
  }
  return [...bins.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, bin]) => {
      const rgb = bin.sum.map((v) => v / bin.count) as [number, number, number];
      return { rgb, lab: rgbToOklab(rgb), weight: bin.count };
    });
}

const distance = (a: Oklab, b: Oklab) => (a.l - b.l) ** 2 + (a.a - b.a) ** 2 + (a.b - b.b) ** 2;

export function clusterPalette(frames: readonly RgbFrame[]): StylePalette {
  const points = pointsFromFrames(frames);
  if (points.length === 0) return clusterPalette([{ frame: 0, width: 1, height: 1, rgb: new Uint8Array([0, 0, 0]) }]);
  const count = Math.min(7, points.length);
  const centroids: Oklab[] = [];
  const first = [...points].sort(
    (a, b) => b.weight - a.weight || distance(a.lab, { l: 0, a: 0, b: 0 }) - distance(b.lab, { l: 0, a: 0, b: 0 }),
  )[0]!;
  centroids.push({ ...first.lab });
  while (centroids.length < count) {
    let chosen = points[0]!;
    let best = -1;
    for (const point of points) {
      const nearest = Math.min(...centroids.map((c) => distance(point.lab, c)));
      const score = nearest * Math.sqrt(point.weight);
      if (score > best) {
        best = score;
        chosen = point;
      }
    }
    centroids.push({ ...chosen.lab });
  }
  for (let iteration = 0; iteration < 14; iteration++) {
    const sums = centroids.map(() => ({ l: 0, a: 0, b: 0, weight: 0 }));
    for (const point of points) {
      let nearest = 0;
      for (let i = 1; i < count; i++)
        if (distance(point.lab, centroids[i]!) < distance(point.lab, centroids[nearest]!)) nearest = i;
      const sum = sums[nearest]!;
      sum.l += point.lab.l * point.weight;
      sum.a += point.lab.a * point.weight;
      sum.b += point.lab.b * point.weight;
      sum.weight += point.weight;
    }
    for (let i = 0; i < count; i++) {
      const sum = sums[i]!;
      if (sum.weight > 0) centroids[i] = { l: sum.l / sum.weight, a: sum.a / sum.weight, b: sum.b / sum.weight };
    }
  }
  const clusters: Cluster[] = centroids.map((lab) => ({ lab, rgb: labToRgb(lab), weight: 0, share: 0 }));
  for (const point of points) {
    let nearest = 0;
    for (let i = 1; i < count; i++)
      if (distance(point.lab, clusters[i]!.lab) < distance(point.lab, clusters[nearest]!.lab)) nearest = i;
    clusters[nearest]!.weight += point.weight;
  }
  const total = points.reduce((sum, p) => sum + p.weight, 0);
  for (const cluster of clusters) cluster.share = cluster.weight / total;
  clusters.sort((a, b) => b.weight - a.weight || compareBytes(hexOf(a.rgb), hexOf(b.rgb)));
  const swatches = clusters.map((c) => ({
    hex: hexOf(c.rgb),
    share: round6(c.share),
    oklab: [round6(c.lab.l), round6(c.lab.a), round6(c.lab.b)] as [number, number, number],
  }));
  const background = swatches[0]!.hex;
  const mood = relativeLuminance(background) < 0.38 ? 'dark' : 'light';
  const blackContrast = contrastRatio(background, '#000000');
  const whiteContrast = contrastRatio(background, '#ffffff');
  const extractedInk = [...swatches].sort(
    (a, b) => contrastRatio(background, b.hex) - contrastRatio(background, a.hex),
  )[0]!.hex;
  const ink =
    Math.max(blackContrast, whiteContrast) > contrastRatio(background, extractedInk)
      ? blackContrast > whiteContrast
        ? '#000000'
        : '#ffffff'
      : extractedInk;
  const chroma = (hex: string) => {
    const lab = rgbToOklab(rgbOfHex(hex));
    return Math.hypot(lab.a, lab.b);
  };
  const colored = [...swatches]
    .filter((s) => s.hex !== background && s.hex !== ink)
    .sort((a, b) => chroma(b.hex) * Math.sqrt(b.share) - chroma(a.hex) * Math.sqrt(a.share));
  const primary = colored[0]?.hex ?? ink;
  const secondary = colored[1]?.hex ?? mix(primary, background, 0.35);
  const accent = colored[2]?.hex ?? mix(primary, ink, 0.28);
  const surface = swatches.find((s) => s.hex !== background && chroma(s.hex) < 0.09)?.hex ?? mix(background, ink, 0.07);
  return {
    background,
    surface,
    primary,
    secondary,
    accent,
    ink,
    inkMuted: mix(ink, background, 0.38),
    mood,
    contrastRatio: round6(contrastRatio(background, ink)),
    swatches,
  };
}

export function shotPalette(frames: readonly RgbFrame[]): string[] {
  return clusterPalette(frames)
    .swatches.slice(0, 3)
    .map((s) => s.hex);
}
