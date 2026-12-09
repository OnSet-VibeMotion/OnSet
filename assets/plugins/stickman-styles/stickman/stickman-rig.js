/**
 * stickman-rig.js — 多关节火柴人（classic-stick）与圆润简笔角色（round-chibi）表演引擎（纯 ESM）。
 *
 * - 兼容片场 Story Bible 多角色参数（配色、体型、头饰、眼镜、领带、披风、手持道具）；
 * - 12 种确定性时间驱动动作（idle / walk / run / point / shrug / facepalm / shock / think / deskSlam / cheer / talk / sit）；
 * - 7 种面部表情 + 6 种漫画情绪符号 + 对白/思考/喊叫气泡；
 * - 支持 progress ∈ [0, 1] 逐笔绘制并返回当前笔尖坐标 tip；
 * - 零非确定性随机、零外部依赖，纯时间 t 闭式求值。
 */
import {
  clamp,
  drawHandCircle,
  drawHandEllipse,
  drawHandLine,
  drawHandPolyline,
  drawHandRect,
  easeOutBack,
  quantizeBoil,
} from './stickman-handdrawn.js';

export const BODY_TYPES = Object.freeze(['classic-stick', 'round-chibi']);

export const STICKMAN_ACTIONS = Object.freeze([
  'idle',
  'walk',
  'run',
  'point',
  'shrug',
  'facepalm',
  'shock',
  'think',
  'deskSlam',
  'cheer',
  'talk',
  'sit',
]);

export const STICKMAN_EXPRESSIONS = Object.freeze([
  'neutral',
  'happy',
  'angry',
  'worried',
  'surprised',
  'smug',
  'tired',
]);

export const STICKMAN_EMOTES = Object.freeze([
  'sweat',
  'exclamation',
  'question',
  'bulb',
  'lightning',
  'sparkle',
]);

export const STICKMAN_PROPS = Object.freeze([
  'none',
  'book',
  'torch',
  'phone',
  'magnifier',
  'pointer',
  'shield',
  'mug',
  'flashlight',
]);

export const STICKMAN_HATS = Object.freeze(['none', 'cap', 'beanie', 'crown', 'fedora', 'headband', 'halo']);

/**
 * 根据 (action, t) 闭式计算标准化 2D 骨骼关节（以脚底中心为原点 (0, 0)，向上为 -y，标准身高约 2.0 单位）。
 * 纯数学函数，无 DOM 依赖，便于单元测试验证确定性与 12 种动作差异。
 */
export function evaluateStickmanPose(action = 'idle', t = 0, opts = {}) {
  const safeT = Math.max(0, Number(t) || 0);
  const phase = Number(opts.phase) || 0;
  const facing = opts.facing === -1 ? -1 : 1;
  const bodyType = opts.bodyType === 'round-chibi' ? 'round-chibi' : 'classic-stick';
  const w = safeT + phase;

  const isChibi = bodyType === 'round-chibi';
  const legLen = isChibi ? 0.44 : 0.72;
  const torsoLen = isChibi ? 0.64 : 0.68;
  const armUpper = isChibi ? 0.28 : 0.36;
  const armLower = isChibi ? 0.26 : 0.34;
  const headR = isChibi ? 0.34 : 0.25;
  const hipHalf = isChibi ? 0.14 : 0.08;
  const shoulderHalf = isChibi ? 0.24 : 0.12;

  let bounceY = Math.sin(w * 2.6) * 0.02;
  let bodyTilt = Math.sin(w * 1.4) * 0.03;
  let headTilt = Math.sin(w * 1.8) * 0.04;
  let squashY = 1 + Math.sin(w * 2.6) * 0.015;
  let mouthOpen = 0;

  // 角度定义：0 表示竖直向下，正值向前（facing 方向），负值向后
  let lArmU = -0.22 + Math.sin(w * 2.0) * 0.06;
  let lArmL = 0.22;
  let rArmU = 0.24 - Math.sin(w * 2.0) * 0.06;
  let rArmL = 0.28;
  let lLegU = -0.14;
  let lLegL = 0.08;
  let rLegU = 0.14;
  let rLegL = 0.08;

  if (action === 'walk') {
    const cyc = w * 5.2;
    const s = Math.sin(cyc);
    bounceY = -Math.abs(Math.cos(cyc)) * 0.07;
    bodyTilt = 0.1 + Math.sin(cyc * 2) * 0.02;
    headTilt = 0.04 * Math.sin(cyc);
    lLegU = s * 0.56;
    lLegL = Math.max(0, -Math.cos(cyc)) * 0.48;
    rLegU = -s * 0.56;
    rLegL = Math.max(0, Math.cos(cyc)) * 0.48;
    lArmU = -s * 0.48;
    lArmL = 0.38;
    rArmU = s * 0.48;
    rArmL = 0.38;
  } else if (action === 'run') {
    const cyc = w * 9.5;
    const s = Math.sin(cyc);
    bounceY = -Math.abs(Math.cos(cyc)) * 0.14 - 0.04;
    bodyTilt = 0.28 + Math.sin(cyc * 2) * 0.04;
    headTilt = -0.08;
    squashY = 1 + Math.cos(cyc * 2) * 0.04;
    lLegU = s * 0.92;
    lLegL = Math.max(0.15, -Math.cos(cyc) * 0.95);
    rLegU = -s * 0.92;
    rLegL = Math.max(0.15, Math.cos(cyc) * 0.95);
    lArmU = -s * 0.85;
    lArmL = 1.05;
    rArmU = s * 0.85;
    rArmL = 1.05;
  } else if (action === 'point') {
    const pulse = Math.sin(w * 4.5) * 0.08;
    bodyTilt = 0.12;
    headTilt = 0.06;
    lArmU = -0.28;
    lArmL = 0.42;
    rArmU = 1.48 + pulse;
    rArmL = 0.08;
    lLegU = -0.2;
    rLegU = 0.24;
    mouthOpen = 0.25 + Math.abs(Math.sin(w * 6)) * 0.35;
  } else if (action === 'shrug') {
    const lift = 0.5 + 0.5 * Math.sin(w * 3.8);
    bounceY = -lift * 0.05;
    headTilt = 0.16 * Math.sin(w * 2.2);
    lArmU = -0.78 - lift * 0.18;
    lArmL = -1.35;
    rArmU = 0.78 + lift * 0.18;
    rArmL = 1.35;
    lLegU = -0.18;
    rLegU = 0.18;
  } else if (action === 'facepalm') {
    const sigh = Math.sin(w * 2.4);
    bodyTilt = 0.14 + sigh * 0.03;
    headTilt = 0.28 + sigh * 0.05;
    lArmU = -0.22;
    lArmL = 0.3;
    rArmU = 1.55;
    rArmL = 1.38;
    lLegU = -0.12;
    rLegU = 0.16;
  } else if (action === 'shock') {
    const tremble = Math.sin(w * 26) * 0.05;
    bounceY = -0.16 + Math.abs(Math.sin(w * 9)) * 0.04;
    bodyTilt = -0.26 + tremble;
    headTilt = -0.16 + tremble * 1.5;
    squashY = 1.09;
    lArmU = -2.15 + tremble;
    lArmL = -0.45;
    rArmU = 2.15 - tremble;
    rArmL = 0.45;
    lLegU = -0.42;
    lLegL = 0.35;
    rLegU = 0.36;
    rLegL = 0.28;
    mouthOpen = 0.92;
  } else if (action === 'think') {
    const nod = Math.sin(w * 1.8) * 0.05;
    bodyTilt = -0.04;
    headTilt = -0.14 + nod;
    lArmU = -0.35;
    lArmL = 1.15;
    rArmU = 1.08;
    rArmL = 1.52;
    lLegU = -0.14;
    rLegU = 0.14;
  } else if (action === 'deskSlam') {
    const beat = (w * 2.2) % 1;
    const hit = beat < 0.22 ? Math.sin((beat / 0.22) * Math.PI) : 0;
    bodyTilt = 0.34 + hit * 0.14;
    headTilt = 0.12 + hit * 0.08;
    bounceY = hit * 0.08;
    squashY = 1 - hit * 0.09;
    lArmU = 1.25 - hit * 0.65;
    lArmL = 0.35;
    rArmU = 1.38 - hit * 0.72;
    rArmL = 0.28;
    lLegU = -0.26;
    rLegU = 0.32;
    mouthOpen = 0.6 + hit * 0.4;
  } else if (action === 'cheer') {
    const jump = Math.abs(Math.sin(w * 5.6));
    bounceY = -jump * 0.2;
    bodyTilt = Math.sin(w * 5.6) * 0.06;
    squashY = 0.95 + jump * 0.11;
    lArmU = -2.55 + Math.sin(w * 11) * 0.18;
    lArmL = -0.2;
    rArmU = 2.55 - Math.sin(w * 11) * 0.18;
    rArmL = 0.2;
    lLegU = -0.34 - jump * 0.16;
    rLegU = 0.34 + jump * 0.16;
    mouthOpen = 0.72;
  } else if (action === 'talk') {
    const g1 = Math.sin(w * 5.8);
    const g2 = Math.cos(w * 4.1);
    bounceY = Math.sin(w * 3.2) * 0.025;
    bodyTilt = 0.05 + g2 * 0.04;
    headTilt = g1 * 0.09;
    lArmU = -0.35 + g2 * 0.32;
    lArmL = 0.95 + g1 * 0.22;
    rArmU = 0.68 + g1 * 0.38;
    rArmL = 0.92 - g2 * 0.25;
    lLegU = -0.15;
    rLegU = 0.18;
    mouthOpen = 0.18 + Math.abs(Math.sin(w * 11.5)) * 0.68;
  } else if (action === 'sit') {
    bounceY = 0.34 + Math.sin(w * 2.1) * 0.015;
    bodyTilt = 0.06;
    headTilt = Math.sin(w * 1.5) * 0.05;
    lLegU = 1.42;
    lLegL = -1.32;
    rLegU = 1.32;
    rLegL = -1.24;
    lArmU = 0.38;
    lArmL = 0.85;
    rArmU = 0.62 + Math.sin(w * 3.1) * 0.12;
    rArmL = 0.78;
  }

  const pelvis = { x: 0, y: -legLen + bounceY };
  const neck = {
    x: pelvis.x + Math.sin(bodyTilt) * torsoLen * facing,
    y: pelvis.y - Math.cos(bodyTilt) * torsoLen * squashY,
  };
  const headCenter = {
    x: neck.x + Math.sin(bodyTilt + headTilt * 0.7) * (headR * 1.08) * facing,
    y: neck.y - Math.cos(bodyTilt + headTilt * 0.7) * (headR * 1.08),
  };

  const shoulderY = neck.y + torsoLen * 0.12;
  const shoulderX = neck.x - Math.sin(bodyTilt) * torsoLen * 0.12 * facing;
  const shoulderL = { x: shoulderX - shoulderHalf * facing, y: shoulderY };
  const shoulderR = { x: shoulderX + shoulderHalf * facing, y: shoulderY };

  const solveLimb = (origin, uAng, lAng, uLen, lLen) => {
    const mid = {
      x: origin.x + Math.sin(uAng) * uLen * facing,
      y: origin.y + Math.cos(uAng) * uLen,
    };
    const end = {
      x: mid.x + Math.sin(uAng + lAng) * lLen * facing,
      y: mid.y + Math.cos(uAng + lAng) * lLen,
    };
    return { mid, end };
  };

  const leftArm = solveLimb(shoulderL, lArmU, lArmL, armUpper, armLower);
  const rightArm = solveLimb(shoulderR, rArmU, rArmL, armUpper, armLower);

  const hipL = { x: pelvis.x - hipHalf * facing, y: pelvis.y };
  const hipR = { x: pelvis.x + hipHalf * facing, y: pelvis.y };
  const legHalf = legLen * 0.52;
  const leftLeg = solveLimb(hipL, lLegU, -lLegL, legHalf, legHalf);
  const rightLeg = solveLimb(hipR, rLegU, -rLegL, legHalf, legHalf);

  return {
    action,
    bodyType,
    facing,
    headR,
    bodyTilt: bodyTilt * facing,
    headTilt: headTilt * facing,
    squashY,
    mouthOpen: clamp(mouthOpen, 0, 1),
    pelvis,
    neck,
    headCenter,
    shoulderL,
    elbowL: leftArm.mid,
    handL: leftArm.end,
    shoulderR,
    elbowR: rightArm.mid,
    handR: rightArm.end,
    hipL,
    kneeL: leftLeg.mid,
    footL: leftLeg.end,
    hipR,
    kneeR: rightLeg.mid,
    footR: rightLeg.end,
  };
}

function drawFace(ctx, hx, hy, r, pose, spec, boilFrame) {
  const expr = spec.expression || 'neutral';
  const ink = spec.faceColor || spec.ink || '#1b1d22';
  const lw = Math.max(1.8, r * 0.11);
  const f = pose.facing;
  const eyeOffX = r * 0.34;
  const eyeCenterX = hx + f * r * 0.12;
  const eyeY = hy - r * 0.08;
  const eyeL = eyeCenterX - eyeOffX * 0.65;
  const eyeR = eyeCenterX + eyeOffX * 0.95;

  ctx.save();
  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 腮红（圆润简笔风格或开心时更可爱）
  if (spec.bodyType === 'round-chibi' || expr === 'happy') {
    ctx.save();
    ctx.fillStyle = spec.blushColor || 'rgba(244, 132, 132, 0.35)';
    ctx.beginPath();
    ctx.ellipse(eyeL - r * 0.14, eyeY + r * 0.24, r * 0.15, r * 0.08, 0, 0, Math.PI * 2);
    ctx.ellipse(eyeR + r * 0.14, eyeY + r * 0.24, r * 0.15, r * 0.08, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 眼睛
  if (expr === 'happy') {
    for (const ex of [eyeL, eyeR]) {
      ctx.beginPath();
      ctx.arc(ex, eyeY + r * 0.04, r * 0.13, Math.PI * 1.1, Math.PI * 1.9);
      ctx.stroke();
    }
  } else if (expr === 'tired') {
    for (const ex of [eyeL, eyeR]) {
      ctx.beginPath();
      ctx.moveTo(ex - r * 0.13, eyeY);
      ctx.lineTo(ex + r * 0.13, eyeY + r * 0.03);
      ctx.stroke();
    }
  } else if (expr === 'surprised') {
    for (const ex of [eyeL, eyeR]) {
      ctx.beginPath();
      ctx.arc(ex, eyeY, r * 0.14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ex, eyeY, r * 0.055, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const dotR = Math.max(2, r * 0.095);
    for (const ex of [eyeL, eyeR]) {
      ctx.beginPath();
      ctx.arc(ex, eyeY, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 眉毛
  if (expr === 'angry') {
    drawHandLine(ctx, eyeL - r * 0.16, eyeY - r * 0.28, eyeL + r * 0.16, eyeY - r * 0.14, { color: ink, lineWidth: lw, wobble: 0.7, boilFrame, seed: 11 });
    drawHandLine(ctx, eyeR + r * 0.16, eyeY - r * 0.28, eyeR - r * 0.16, eyeY - r * 0.14, { color: ink, lineWidth: lw, wobble: 0.7, boilFrame, seed: 13 });
  } else if (expr === 'worried') {
    drawHandLine(ctx, eyeL - r * 0.16, eyeY - r * 0.15, eyeL + r * 0.14, eyeY - r * 0.28, { color: ink, lineWidth: lw, wobble: 0.7, boilFrame, seed: 15 });
    drawHandLine(ctx, eyeR + r * 0.16, eyeY - r * 0.15, eyeR - r * 0.14, eyeY - r * 0.28, { color: ink, lineWidth: lw, wobble: 0.7, boilFrame, seed: 17 });
  } else if (expr === 'smug') {
    drawHandLine(ctx, eyeL - r * 0.15, eyeY - r * 0.22, eyeL + r * 0.15, eyeY - r * 0.22, { color: ink, lineWidth: lw, wobble: 0.6, boilFrame, seed: 19 });
    drawHandLine(ctx, eyeR - r * 0.14, eyeY - r * 0.28, eyeR + r * 0.18, eyeY - r * 0.18, { color: ink, lineWidth: lw, wobble: 0.6, boilFrame, seed: 21 });
  }

  // 嘴巴
  const my = hy + r * 0.34;
  const mx = eyeCenterX + f * r * 0.04;
  if (pose.mouthOpen > 0.25 || expr === 'surprised') {
    const mh = r * (0.14 + pose.mouthOpen * 0.14);
    ctx.beginPath();
    ctx.ellipse(mx, my, r * 0.15, mh, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (expr === 'happy') {
    ctx.beginPath();
    ctx.arc(mx, my - r * 0.06, r * 0.2, 0.18 * Math.PI, 0.82 * Math.PI);
    ctx.stroke();
  } else if (expr === 'angry' || expr === 'worried') {
    ctx.beginPath();
    ctx.arc(mx, my + r * 0.16, r * 0.18, 1.18 * Math.PI, 1.82 * Math.PI);
    ctx.stroke();
  } else if (expr === 'smug') {
    ctx.beginPath();
    ctx.moveTo(mx - r * 0.18, my + r * 0.04);
    ctx.quadraticCurveTo(mx + r * 0.02, my + r * 0.08, mx + r * 0.22, my - r * 0.1);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(mx - r * 0.14, my);
    ctx.lineTo(mx + r * 0.14, my);
    ctx.stroke();
  }

  // 眼镜
  if (spec.glasses) {
    ctx.strokeStyle = spec.glassesColor || ink;
    ctx.lineWidth = Math.max(1.8, lw * 0.9);
    const gr = r * 0.22;
    ctx.beginPath();
    ctx.arc(eyeL, eyeY, gr, 0, Math.PI * 2);
    ctx.moveTo(eyeL + gr, eyeY);
    ctx.lineTo(eyeR - gr, eyeY);
    ctx.moveTo(eyeR + gr, eyeY);
    ctx.arc(eyeR, eyeY, gr, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawHeadgear(ctx, hx, hy, r, pose, spec, boilFrame) {
  const hat = spec.hat || 'none';
  if (hat === 'none') return;
  const ink = spec.ink || '#1b1d22';
  const fill = spec.hatColor || spec.accent || '#d94436';
  const lw = Math.max(2, r * 0.11);
  const f = pose.facing;

  ctx.save();
  ctx.translate(hx, hy - r * 0.88);
  ctx.rotate(pose.headTilt * 0.65);

  if (hat === 'cap') {
    drawHandPolyline(
      ctx,
      [
        { x: -r * 0.9, y: r * 0.15 },
        { x: -r * 0.68, y: -r * 0.45 },
        { x: r * 0.68, y: -r * 0.45 },
        { x: r * 0.9, y: r * 0.15 },
      ],
      { color: ink, fill, lineWidth: lw, wobble: 1.1, boilFrame, closed: true, seed: 71 },
    );
    drawHandLine(ctx, -r * 0.95, r * 0.16, r * (0.95 + f * 0.55), r * 0.18, { color: ink, lineWidth: lw * 1.25, wobble: 1, boilFrame, seed: 73 });
  } else if (hat === 'beanie') {
    drawHandEllipse(ctx, 0, -r * 0.06, r * 0.86, r * 0.52, { color: ink, fill, lineWidth: lw, wobble: 1.2, boilFrame, seed: 75 });
    drawHandCircle(ctx, 0, -r * 0.64, r * 0.22, { color: ink, fill: spec.accent || '#f5b441', lineWidth: lw * 0.9, wobble: 0.9, boilFrame, seed: 77 });
  } else if (hat === 'crown') {
    drawHandPolyline(
      ctx,
      [
        { x: -r * 0.66, y: r * 0.12 },
        { x: -r * 0.72, y: -r * 0.58 },
        { x: -r * 0.25, y: -r * 0.18 },
        { x: 0, y: -r * 0.72 },
        { x: r * 0.25, y: -r * 0.18 },
        { x: r * 0.72, y: -r * 0.58 },
        { x: r * 0.66, y: r * 0.12 },
      ],
      { color: ink, fill: spec.hatColor || '#f4c542', lineWidth: lw, wobble: 0.9, boilFrame, closed: true, seed: 79 },
    );
  } else if (hat === 'fedora') {
    drawHandLine(ctx, -r * 1.28, r * 0.12, r * 1.28, r * 0.12, { color: ink, lineWidth: lw * 1.4, wobble: 1, boilFrame, seed: 81 });
    drawHandRect(ctx, -r * 0.72, -r * 0.58, r * 1.44, r * 0.7, { color: ink, fill, lineWidth: lw, wobble: 1, boilFrame, radius: 4, seed: 83 });
    drawHandLine(ctx, -r * 0.7, -r * 0.04, r * 0.7, -r * 0.04, { color: spec.accent || '#d94436', lineWidth: lw * 1.1, wobble: 0.7, boilFrame, seed: 85 });
  } else if (hat === 'headband') {
    drawHandLine(ctx, -r * 0.94, r * 0.36, r * 0.94, r * 0.36, { color: fill, lineWidth: lw * 1.9, wobble: 0.9, boilFrame, seed: 87 });
    drawHandLine(ctx, -r * 0.94 * f, r * 0.36, -r * 1.42 * f, r * 0.62, { color: fill, lineWidth: lw * 1.3, wobble: 1.1, boilFrame, seed: 89 });
  } else if (hat === 'halo') {
    drawHandEllipse(ctx, 0, -r * 0.42, r * 0.72, r * 0.22, { color: '#f5b441', lineWidth: lw * 1.3, wobble: 0.9, boilFrame, seed: 91 });
  }
  ctx.restore();
}

function drawHeldProp(ctx, hand, pose, scale, spec, t, boilFrame) {
  const prop = spec.heldProp || 'none';
  if (prop === 'none') return;
  const ink = spec.ink || '#1b1d22';
  const accent = spec.propColor || spec.accent || '#d94436';
  const lw = Math.max(2, scale * 0.022);
  const f = pose.facing;
  const u = scale * 0.18;

  ctx.save();
  ctx.translate(hand.x, hand.y);
  if (prop === 'book') {
    drawHandRect(ctx, -u * 0.6, -u * 0.8, u * 1.25, u * 1.5, { color: ink, fill: accent, lineWidth: lw, wobble: 1, boilFrame, radius: 3, seed: 111 });
    drawHandLine(ctx, -u * 0.25, -u * 0.75, -u * 0.25, u * 0.65, { color: '#fff8ec', lineWidth: lw * 0.8, wobble: 0.5, boilFrame, seed: 113 });
  } else if (prop === 'torch') {
    drawHandLine(ctx, 0, u * 0.5, f * u * 0.35, -u * 1.1, { color: '#8b5a2b', lineWidth: lw * 1.7, wobble: 0.9, boilFrame, seed: 115 });
    const flick = 1 + Math.sin(t * 14) * 0.16;
    drawHandEllipse(ctx, f * u * 0.38, -u * 1.45, u * 0.34 * flick, u * 0.52 * flick, {
      color: '#ff922b',
      fill: '#ffd43b',
      lineWidth: lw,
      wobble: 1.2,
      boilFrame,
      seed: 117,
    });
  } else if (prop === 'phone') {
    drawHandRect(ctx, -u * 0.36, -u * 0.72, u * 0.72, u * 1.24, { color: ink, fill: '#2c3e50', lineWidth: lw, wobble: 0.8, boilFrame, radius: 5, seed: 119 });
    drawHandRect(ctx, -u * 0.24, -u * 0.56, u * 0.48, u * 0.88, { color: '#7dd3fc', fill: '#bae6fd', lineWidth: lw * 0.6, wobble: 0.4, boilFrame, radius: 2, seed: 121 });
  } else if (prop === 'magnifier') {
    drawHandLine(ctx, 0, 0, f * u * 0.7, -u * 0.7, { color: ink, lineWidth: lw * 1.4, wobble: 0.7, boilFrame, seed: 123 });
    drawHandCircle(ctx, f * u * 1.12, -u * 1.12, u * 0.6, { color: ink, fill: 'rgba(186, 230, 253, 0.45)', lineWidth: lw * 1.2, wobble: 1, boilFrame, seed: 125 });
  } else if (prop === 'pointer') {
    drawHandLine(ctx, -f * u * 0.3, u * 0.2, f * u * 3.1, -u * 1.35, { color: accent, lineWidth: lw * 1.1, wobble: 1.1, boilFrame, seed: 127 });
    drawHandCircle(ctx, f * u * 3.1, -u * 1.35, u * 0.16, { color: ink, fill: accent, lineWidth: lw * 0.7, wobble: 0.5, boilFrame, seed: 129 });
  } else if (prop === 'shield') {
    drawHandPolyline(
      ctx,
      [
        { x: -u * 0.75, y: -u * 0.9 },
        { x: u * 0.75, y: -u * 0.9 },
        { x: u * 0.7, y: u * 0.25 },
        { x: 0, y: u * 1.05 },
        { x: -u * 0.7, y: u * 0.25 },
      ],
      { color: ink, fill: accent, lineWidth: lw * 1.2, wobble: 1.1, boilFrame, closed: true, seed: 131 },
    );
  } else if (prop === 'mug') {
    drawHandRect(ctx, -u * 0.45, -u * 0.55, u * 0.9, u * 1.0, { color: ink, fill: '#fff8ec', lineWidth: lw, wobble: 0.9, boilFrame, radius: 4, seed: 133 });
    drawHandCircle(ctx, f * u * 0.52, -u * 0.05, u * 0.24, { color: ink, lineWidth: lw * 0.85, wobble: 0.6, boilFrame, seed: 135 });
  } else if (prop === 'flashlight') {
    // 手电筒及半透明锥形光束
    const beamGrad = ctx.createLinearGradient(0, 0, f * u * 7.5, -u * 1.8);
    beamGrad.addColorStop(0, 'rgba(255, 244, 196, 0.42)');
    beamGrad.addColorStop(1, 'rgba(255, 244, 196, 0.0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(f * u * 0.6, -u * 0.2);
    ctx.lineTo(f * u * 7.8, -u * 2.4);
    ctx.lineTo(f * u * 7.8, u * 1.7);
    ctx.closePath();
    ctx.fill();
    drawHandRect(ctx, -u * 0.3, -u * 0.24, u * 1.1, u * 0.46, { color: ink, fill: '#475569', lineWidth: lw, wobble: 0.7, boilFrame, radius: 3, seed: 137 });
  }
  ctx.restore();
}

/** 绘制漫画情绪符号（sweat / exclamation / question / bulb / lightning / sparkle）。 */
export function drawEmoteBadge(ctx, kind, x, y, size = 34, t = 0, opts = {}) {
  if (!kind || kind === 'none') return;
  const boilFrame = opts.boilFrame ?? quantizeBoil(t, opts.boilFps || 8).frameIndex;
  const ink = opts.ink || '#1b1d22';
  const pop = easeOutBack(clamp(opts.progress ?? 1, 0, 1));
  const pulse = 1 + Math.sin(t * 7.5) * 0.07;

  ctx.save();
  ctx.translate(x, y);
  ctx.scale(pop * pulse, pop * pulse);
  const lw = Math.max(2.2, size * 0.11);

  if (kind === 'sweat') {
    drawHandPolyline(
      ctx,
      [
        { x: 0, y: -size * 0.6 },
        { x: size * 0.36, y: size * 0.15 },
        { x: 0, y: size * 0.55 },
        { x: -size * 0.36, y: size * 0.15 },
      ],
      { color: ink, fill: '#60a5fa', lineWidth: lw, wobble: 0.8, boilFrame, closed: true, seed: 201 },
    );
  } else if (kind === 'exclamation') {
    const col = opts.accent || '#e63946';
    drawHandLine(ctx, 0, -size * 0.65, 0, size * 0.15, { color: col, lineWidth: lw * 1.9, wobble: 1, boilFrame, seed: 203 });
    drawHandCircle(ctx, 0, size * 0.46, lw * 1.05, { color: col, fill: col, lineWidth: lw * 0.6, wobble: 0.4, boilFrame, seed: 205 });
  } else if (kind === 'question') {
    const col = opts.accent || '#2563eb';
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = lw * 1.45;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(0, -size * 0.25, size * 0.32, Math.PI * 1.05, Math.PI * 2.25);
    ctx.quadraticCurveTo(size * 0.06, size * 0.06, 0, size * 0.18);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, size * 0.46, lw * 0.9, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'bulb') {
    drawHandCircle(ctx, 0, -size * 0.12, size * 0.42, { color: ink, fill: '#fde047', lineWidth: lw, wobble: 0.9, boilFrame, seed: 207 });
    drawHandRect(ctx, -size * 0.18, size * 0.28, size * 0.36, size * 0.26, { color: ink, fill: '#94a3b8', lineWidth: lw * 0.8, wobble: 0.5, boilFrame, radius: 2, seed: 209 });
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI * 0.88 + (i / 4) * Math.PI * 0.76;
      drawHandLine(ctx, Math.cos(a) * size * 0.56, -size * 0.12 + Math.sin(a) * size * 0.56, Math.cos(a) * size * 0.82, -size * 0.12 + Math.sin(a) * size * 0.82, {
        color: '#f59e0b',
        lineWidth: lw * 0.85,
        wobble: 0.6,
        boilFrame,
        seed: 211 + i,
      });
    }
  } else if (kind === 'lightning') {
    drawHandPolyline(
      ctx,
      [
        { x: size * 0.12, y: -size * 0.68 },
        { x: -size * 0.34, y: size * 0.02 },
        { x: size * 0.06, y: size * 0.02 },
        { x: -size * 0.16, y: size * 0.68 },
        { x: size * 0.38, y: -size * 0.12 },
        { x: -size * 0.02, y: -size * 0.12 },
      ],
      { color: ink, fill: '#facc15', lineWidth: lw * 0.9, wobble: 0.9, boilFrame, closed: true, seed: 221 },
    );
  } else if (kind === 'sparkle') {
    const col = opts.accent || '#f59e0b';
    drawHandLine(ctx, 0, -size * 0.56, 0, size * 0.56, { color: col, lineWidth: lw, wobble: 0.6, boilFrame, seed: 225 });
    drawHandLine(ctx, -size * 0.56, 0, size * 0.56, 0, { color: col, lineWidth: lw, wobble: 0.6, boilFrame, seed: 227 });
  }
  ctx.restore();
}

/**
 * 绘制单个火柴人或圆润简笔角色（支持 progress ∈ [0, 1] 逐笔手绘，返回当前笔尖 tip）。
 */
export function drawStickman(ctx, spec = {}, opts = {}) {
  const x = Number(spec.x) || 0;
  const y = Number(spec.y) || 0;
  const scale = Number(spec.scale) || 140;
  const t = Number(opts.t ?? spec.t ?? 0);
  const progress = clamp(opts.progress ?? spec.progress ?? 1, 0, 1);
  if (progress <= 0) return { tip: null, pose: null };

  const bodyType = spec.bodyType === 'round-chibi' ? 'round-chibi' : 'classic-stick';
  const action = spec.action || 'idle';
  const pose = opts.pose || evaluateStickmanPose(action, t, { phase: spec.phase || 0, facing: spec.facing || 1, bodyType });
  const boilFrame = opts.boilFrame ?? quantizeBoil(t, spec.boilFps || opts.boilFps || 8).frameIndex;
  const ink = spec.ink || '#1b1d22';
  const lineWidth = spec.lineWidth || Math.max(3, scale * (bodyType === 'round-chibi' ? 0.044 : 0.042));
  const wobble = spec.wobble ?? Math.max(1.0, scale * 0.011);
  const seed = Number(spec.seed) || 307;

  const toScreen = (pt) => ({ x: x + pt.x * scale, y: y + pt.y * scale });
  const head = toScreen(pose.headCenter);
  const neck = toScreen(pose.neck);
  const pelvis = toScreen(pose.pelvis);
  const shL = toScreen(pose.shoulderL);
  const elL = toScreen(pose.elbowL);
  const haL = toScreen(pose.handL);
  const shR = toScreen(pose.shoulderR);
  const elR = toScreen(pose.elbowR);
  const haR = toScreen(pose.handR);
  const hiL = toScreen(pose.hipL);
  const knL = toScreen(pose.kneeL);
  const foL = toScreen(pose.footL);
  const hiR = toScreen(pose.hipR);
  const knR = toScreen(pose.kneeR);
  const foR = toScreen(pose.footR);
  const headR = pose.headR * scale;

  // 逐笔分段进度（用于 live-sketch 一笔一画勾勒角色）
  const pHead = clamp(progress / 0.24, 0, 1);
  const pTorso = clamp((progress - 0.2) / 0.24, 0, 1);
  const pLegs = clamp((progress - 0.42) / 0.28, 0, 1);
  const pArms = clamp((progress - 0.66) / 0.28, 0, 1);
  const pExtra = clamp((progress - 0.88) / 0.12, 0, 1);

  let tip = null;
  const track = (res) => {
    if (res && res.tip) tip = res.tip;
  };

  ctx.save();
  // 地面接触柔影
  if (spec.shadow !== false && pLegs > 0.2) {
    ctx.save();
    ctx.globalAlpha *= clamp((pLegs - 0.2) / 0.8, 0, 1);
    ctx.fillStyle = spec.shadowColor || 'rgba(15, 23, 42, 0.14)';
    ctx.beginPath();
    ctx.ellipse(x, y + scale * 0.04, scale * 0.42, scale * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 可选披风（绘于躯干之后）
  if (spec.capeColor && pTorso > 0.3) {
    const f = pose.facing;
    const flutter = Math.sin(t * 6.5 + seed) * scale * 0.06;
    drawHandPolyline(
      ctx,
      [
        { x: neck.x, y: neck.y + scale * 0.05 },
        { x: pelvis.x - f * scale * 0.48 + flutter, y: pelvis.y + scale * 0.22 },
        { x: pelvis.x - f * scale * 0.12 + flutter * 0.5, y: pelvis.y + scale * 0.3 },
        { x: neck.x + f * scale * 0.08, y: neck.y + scale * 0.12 },
      ],
      { color: ink, fill: spec.capeColor, lineWidth: lineWidth * 0.8, wobble, boilFrame, closed: true, progress: pTorso, seed: seed + 5 },
    );
  }

  // 后侧手臂与腿
  if (pLegs > 0) {
    track(drawHandPolyline(ctx, [hiL, knL, foL], { color: ink, lineWidth, wobble, boilFrame, progress: clamp(pLegs * 1.4, 0, 1), seed: seed + 11 }));
    track(drawHandPolyline(ctx, [hiR, knR, foR], { color: ink, lineWidth, wobble, boilFrame, progress: clamp((pLegs - 0.35) * 1.55, 0, 1), seed: seed + 17 }));
  }
  if (pArms > 0) {
    track(drawHandPolyline(ctx, [shL, elL, haL], { color: ink, lineWidth, wobble, boilFrame, progress: clamp(pArms * 1.4, 0, 1), seed: seed + 23 }));
  }

  // 躯干：classic-stick 细线 vs round-chibi 圆润白豆身
  if (pTorso > 0) {
    if (bodyType === 'round-chibi') {
      const bodyCx = (neck.x + pelvis.x) * 0.5;
      const bodyCy = (neck.y + pelvis.y) * 0.5 + scale * 0.04;
      const bodyRx = scale * 0.29;
      const bodyRy = scale * 0.38;
      ctx.save();
      ctx.translate(bodyCx, bodyCy);
      ctx.rotate(pose.bodyTilt * 0.6);
      track(
        drawHandEllipse(ctx, 0, 0, bodyRx, bodyRy, {
          color: ink,
          fill: spec.bodyFill || '#ffffff',
          lineWidth,
          wobble,
          boilFrame,
          progress: pTorso,
          seed: seed + 31,
        }),
      );
      if (spec.shirtColor && pTorso > 0.5) {
        drawHandEllipse(ctx, 0, bodyRy * 0.12, bodyRx * 0.88, bodyRy * 0.62, {
          color: ink,
          fill: spec.shirtColor,
          lineWidth: lineWidth * 0.65,
          wobble: wobble * 0.7,
          boilFrame,
          progress: (pTorso - 0.5) * 2,
          seed: seed + 33,
        });
      }
      ctx.restore();
    } else {
      track(drawHandLine(ctx, neck.x, neck.y, pelvis.x, pelvis.y, { color: ink, lineWidth: lineWidth * 1.08, wobble, boilFrame, progress: pTorso, seed: seed + 31 }));
    }

    // 领带
    if (spec.tie && pTorso > 0.6) {
      const tieCol = typeof spec.tie === 'string' ? spec.tie : spec.accent || '#d94436';
      const f = pose.facing;
      drawHandPolyline(
        ctx,
        [
          { x: neck.x + f * scale * 0.02, y: neck.y + scale * 0.06 },
          { x: neck.x + f * scale * 0.1, y: neck.y + scale * 0.32 },
          { x: neck.x + f * scale * 0.03, y: neck.y + scale * 0.44 },
          { x: neck.x - f * scale * 0.04, y: neck.y + scale * 0.32 },
        ],
        { color: ink, fill: tieCol, lineWidth: Math.max(1.8, lineWidth * 0.55), wobble: wobble * 0.6, boilFrame, closed: true, seed: seed + 37 },
      );
    }
  }

  // 头部与表情
  if (pHead > 0) {
    const headFill = spec.headFill ?? (bodyType === 'round-chibi' ? '#ffffff' : null);
    track(
      drawHandCircle(ctx, head.x, head.y, headR, {
        color: ink,
        fill: headFill,
        lineWidth,
        wobble,
        boilFrame,
        progress: pHead,
        seed: seed + 41,
      }),
    );
    if (pHead > 0.75) {
      ctx.save();
      ctx.globalAlpha *= clamp((pHead - 0.75) / 0.25, 0, 1);
      drawFace(ctx, head.x, head.y, headR, pose, { ...spec, bodyType }, boilFrame);
      ctx.restore();
    }
  }

  // 前侧手臂与手持道具
  if (pArms > 0.3) {
    track(drawHandPolyline(ctx, [shR, elR, haR], { color: ink, lineWidth, wobble, boilFrame, progress: clamp((pArms - 0.3) * 1.45, 0, 1), seed: seed + 47 }));
  }
  if (pExtra > 0.15) {
    ctx.save();
    ctx.globalAlpha *= clamp((pExtra - 0.15) / 0.85, 0, 1);
    drawHeadgear(ctx, head.x, head.y, headR, pose, spec, boilFrame);
    drawHeldProp(ctx, haR, pose, scale, spec, t, boilFrame);
    if (spec.emote && spec.emote !== 'none') {
      drawEmoteBadge(ctx, spec.emote, head.x + pose.facing * headR * 1.35, head.y - headR * 1.05, scale * 0.24, t, {
        boilFrame,
        ink,
        accent: spec.accent,
        progress: pExtra,
      });
    }
    ctx.restore();
  }
  ctx.restore();
  return { tip, pose, head, handR: haR, handL: haL };
}

/** 绘制手绘对白/思考/喊叫气泡（支持 progress ∈ [0, 1] 渐现与自动居中排版）。 */
export function drawSpeechBubble(ctx, opts = {}) {
  const {
    x = 0,
    y = 0,
    w = 280,
    h = 90,
    text = '',
    kind = 'speech',
    tailTo = null,
    bg = '#fffdf8',
    ink = '#1b1d22',
    lineWidth = 3.5,
    fontSize = 26,
    boilFrame = 0,
    progress = 1,
    seed = 601,
  } = opts;
  const p = clamp(progress, 0, 1);
  if (p <= 0) return { tip: null };

  ctx.save();
  let tip = null;
  if (kind === 'thought') {
    const res = drawHandEllipse(ctx, x + w * 0.5, y + h * 0.5, w * 0.5, h * 0.5, {
      color: ink,
      fill: bg,
      lineWidth,
      wobble: 2.2,
      boilFrame,
      progress: p,
      seed,
    });
    tip = res.tip;
    if (tailTo && p > 0.5) {
      for (let i = 1; i <= 2; i++) {
        const u = i * 0.35;
        const bx = x + w * 0.5 + (tailTo.x - (x + w * 0.5)) * u;
        const by = y + h + (tailTo.y - (y + h)) * u;
        drawHandCircle(ctx, bx, by, 10 - i * 3, { color: ink, fill: bg, lineWidth: lineWidth * 0.8, wobble: 0.7, boilFrame, seed: seed + i });
      }
    }
  } else {
    const res = drawHandRect(ctx, x, y, w, h, {
      color: ink,
      fill: bg,
      lineWidth,
      radius: kind === 'shout' ? 4 : 18,
      wobble: kind === 'shout' ? 2.6 : 1.6,
      boilFrame,
      progress: p,
      seed,
    });
    tip = res.tip;
    if (tailTo && p > 0.6) {
      if (tailTo.x < x - 4 && tailTo.y >= y && tailTo.y <= y + h + 28) {
        const baseY = clamp(tailTo.y, y + 20, y + h - 20);
        drawHandPolyline(
          ctx,
          [
            { x: x + 2, y: baseY - 10 },
            { x: tailTo.x, y: tailTo.y },
            { x: x + 2, y: baseY + 10 },
          ],
          { color: ink, fill: bg, lineWidth, wobble: 1.0, boilFrame, closed: false, seed: seed + 17 },
        );
      } else if (tailTo.x > x + w + 4 && tailTo.y >= y && tailTo.y <= y + h + 28) {
        const baseY = clamp(tailTo.y, y + 20, y + h - 20);
        drawHandPolyline(
          ctx,
          [
            { x: x + w - 2, y: baseY - 10 },
            { x: tailTo.x, y: tailTo.y },
            { x: x + w - 2, y: baseY + 10 },
          ],
          { color: ink, fill: bg, lineWidth, wobble: 1.0, boilFrame, closed: false, seed: seed + 17 },
        );
      } else {
        const baseX = clamp(tailTo.x, x + 28, x + w - 28);
        drawHandPolyline(
          ctx,
          [
            { x: baseX - 14, y: y + h - 2 },
            { x: tailTo.x, y: tailTo.y },
            { x: baseX + 14, y: y + h - 2 },
          ],
          { color: ink, fill: bg, lineWidth, wobble: 1.1, boilFrame, closed: false, seed: seed + 17 },
        );
      }
    }
  }

  if (text && p > 0.35) {
    ctx.globalAlpha *= clamp((p - 0.35) / 0.55, 0, 1);
    ctx.fillStyle = ink;
    ctx.font = `700 ${fontSize}px "LXGW WenKai", "Noto Sans SC", "PingFang SC", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = String(text).split('\n');
    const lh = fontSize * 1.28;
    const startY = y + h * 0.5 - ((lines.length - 1) * lh) * 0.5;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], x + w * 0.5, startY + i * lh, w - 28);
    }
  }
  ctx.restore();
  return { tip };
}
