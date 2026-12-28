/**
 * 3D label viewing-angle tilt validator and anti-"compute-belief" offline render quality guard.
 * Clean-room MIT inspirations: dogukanerguner/vithree, thesylenus/compute-belief.
 */
import { goRound } from '../gofmt';

export interface Label3DPose {
  id: string;
  position: readonly [number, number, number];
  normal: readonly [number, number, number];
  doubleSided?: boolean;
}

export interface LabelTiltCamera {
  position: readonly [number, number, number];
}

export interface LabelTiltFinding {
  id: string;
  tiltDeg: number;
  limitDeg: number;
  backFacing: boolean;
  warning: boolean;
  message: string;
}

export interface LabelTiltReport {
  pass: boolean;
  maxTiltDeg: number;
  findings: LabelTiltFinding[];
}

export type ComputeBeliefRuleCode =
  | 'downgraded_antialias'
  | 'downgraded_pixel_ratio'
  | 'disabled_shadows'
  | 'downgraded_cycles_samples'
  | 'compute_belief_rationale';

export interface ComputeBeliefFinding {
  code: ComputeBeliefRuleCode;
  line: number;
  snippet: string;
  message: string;
}

export interface ComputeBeliefAuditReport {
  pass: boolean;
  checkedFile?: string;
  findings: ComputeBeliefFinding[];
}

const round2 = (v: number): number => goRound(v * 100) / 100;

/** Checks 3D label viewing-angle tilt relative to the camera; warns when tilt > maxTiltDeg (default 70°). */
export function checkLabelTiltAngles(
  labels: readonly Label3DPose[],
  camera: LabelTiltCamera,
  maxTiltDeg = 70,
): LabelTiltReport {
  const findings: LabelTiltFinding[] = [];
  for (const label of labels) {
    const vx = camera.position[0] - label.position[0];
    const vy = camera.position[1] - label.position[1];
    const vz = camera.position[2] - label.position[2];
    const denom = Math.hypot(vx, vy, vz) * Math.hypot(label.normal[0], label.normal[1], label.normal[2]);
    if (denom <= 1e-8) {
      findings.push({
        id: label.id,
        tiltDeg: 90,
        limitDeg: maxTiltDeg,
        backFacing: false,
        warning: true,
        message: `3D 标签 "${label.id}" 法线或视线向量退化`,
      });
      continue;
    }
    const rawCos = Math.max(
      -1,
      Math.min(1, (vx * label.normal[0] + vy * label.normal[1] + vz * label.normal[2]) / denom),
    );
    const backFacing = !label.doubleSided && rawCos < 0;
    const tiltDeg = round2((Math.acos(label.doubleSided ? Math.abs(rawCos) : rawCos) * 180) / Math.PI);
    const warning = tiltDeg > maxTiltDeg;
    findings.push({
      id: label.id,
      tiltDeg,
      limitDeg: maxTiltDeg,
      backFacing,
      warning,
      message: warning
        ? `3D 标签 "${label.id}" 倾斜角 ${tiltDeg}° 超过 ${maxTiltDeg}° 警告阈值${backFacing ? '（背面朝向）' : ''}`
        : `3D 标签 "${label.id}" 倾斜角 ${tiltDeg}° 正常`,
    });
  }
  return { pass: findings.every((f) => !f.warning), maxTiltDeg, findings };
}

const COMPUTE_BELIEF_RE =
  /(?:integrated\s+gpu|intel\s+hd|weak\s+gpu|slow\s+laptop|no\s+gpu|cpu[\s-]+only|low[\s-]+end\s+gpu|集显|核显|怕卡|降画质|省性能|性能不够)/i;

/** Static guard catching silent offline render quality self-downgrades ("compute-belief"). */
export function auditOfflineRenderQualitySource(source: string, filename?: string): ComputeBeliefAuditReport {
  const lines = source.split(/\r?\n/);
  const findings: ComputeBeliefFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const snippet = raw.trim();
    const line = i + 1;
    if (/\bantialias\s*:\s*false\b/.test(raw)) {
      findings.push({
        code: 'downgraded_antialias',
        line,
        snippet,
        message: '离线渲染不得关闭 antialias: false',
      });
    }
    const pr = /setPixelRatio\s*\(\s*([0-9.]+)\s*\)/.exec(raw);
    if (pr && Number(pr[1]) < 1) {
      findings.push({
        code: 'downgraded_pixel_ratio',
        line,
        snippet,
        message: `setPixelRatio(${pr[1]}) 低于 1`,
      });
    }
    if (/shadowMap\.enabled\s*=\s*false\b/.test(raw)) {
      findings.push({
        code: 'disabled_shadows',
        line,
        snippet,
        message: '离线渲染不得禁用 shadowMap.enabled = false',
      });
    }
    const ms = /shadow\.mapSize\.set\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(raw);
    if (ms && (Number(ms[1]) < 512 || Number(ms[2]) < 512)) {
      findings.push({
        code: 'disabled_shadows',
        line,
        snippet,
        message: `阴影贴图 ${ms[1]}x${ms[2]} 过低，应 >= 1024`,
      });
    }
    const sp = /cycles\.samples\s*=\s*(\d+)/.exec(raw);
    if (sp && Number(sp[1]) < 32) {
      findings.push({
        code: 'downgraded_cycles_samples',
        line,
        snippet,
        message: `Cycles 采样数 ${sp[1]} < 32`,
      });
    }
    const rp = /resolution_percentage\s*=\s*(\d+)/.exec(raw);
    if (rp && Number(rp[1]) < 100) {
      findings.push({
        code: 'downgraded_cycles_samples',
        line,
        snippet,
        message: `分辨率百分比 ${rp[1]}% < 100%`,
      });
    }
    if (
      (/^\s*(?:\/\/|#|\/\*|\*)/.test(raw) || raw.includes('//') || raw.includes('#')) &&
      COMPUTE_BELIEF_RE.test(raw)
    ) {
      findings.push({
        code: 'compute_belief_rationale',
        line,
        snippet,
        message: '检测到假设低配/核显的自我降质理由；离线渲染应坚持满规格质量',
      });
    }
  }
  return { pass: findings.length === 0, ...(filename ? { checkedFile: filename } : {}), findings };
}
