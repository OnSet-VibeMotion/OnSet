/**
 * 自定义品牌片头 / 片尾的舞台场景绘制与 Final Frame Contract 实时验收脚本段。
 */
export const CustomBumperScenesScript = `
  function drawBackdrop(W, H, focusY) {
    const warmCenter = mixRgb([26, 22, 18], accentRgb, 0.16);
    const bg = ctx.createRadialGradient(W * 0.5, H * focusY, 10, W * 0.5, H * 0.5, Math.max(W, H) * 0.74);
    bg.addColorStop(0, 'rgb(' + warmCenter[0] + ',' + warmCenter[1] + ',' + warmCenter[2] + ')');
    bg.addColorStop(0.55, '#120f0c');
    bg.addColorStop(1, '#080605');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
  }

  function drawIntro(W, H, t, isPortrait) {
    const fadeOut = t > DURATION - 0.24 ? easeInOutCubic((t - (DURATION - 0.24)) / 0.24) : 0;
    drawBackdrop(W, H, 0.46);

    const light = t < 0.42 ? 0.10 * easeOutCubic(t / 0.42) : clamp01(0.24 + 0.76 * easeOutQuart((t - 0.42) / 0.26));
    if (t >= 0.40 && t < 1.12) {
      const u = (t - 0.40) / 0.72;
      const rad = lerp(24, Math.max(W, H) * 0.50, easeOutQuart(u));
      const g = ctx.createRadialGradient(W * 0.5, H * 0.5, rad * 0.1, W * 0.5, H * 0.5, rad);
      g.addColorStop(0, rgba(mixRgb(accentRgb, [255, 245, 225], 0.35), (1 - u) * 0.30));
      g.addColorStop(0.5, rgba(accentRgb, (1 - u) * 0.11));
      g.addColorStop(1, rgba(accentRgb, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }

    drawViewfinder(W, H, t, isPortrait, 'intro');

    const hasTitle = Boolean(BRAND.title);
    const hasTag = Boolean(BRAND.tagline);
    const hasText = hasTitle || hasTag;
    const shiftT = hasText ? easeOutQuart(clamp01((t - 0.44) / 0.34)) : 0;
    const microShake = (t >= 0.42 && t < 0.52) ? Math.sin((t - 0.42) * 95) * (1 - (t - 0.42) / 0.10) * 2.0 : 0;

    const logoCX = isPortrait ? W * 0.5 : lerp(W * 0.5, hasText ? W * 0.34 : W * 0.5, shiftT);
    const logoCY = isPortrait ? lerp(H * 0.48, hasText ? H * 0.40 : H * 0.48, shiftT) + microShake : H * 0.5 + microShake;
    const maxW = isPortrait ? W * 0.56 : (hasText ? W * 0.28 : W * 0.46);
    const maxH = isPortrait ? H * 0.25 : H * 0.40;
    const box = computeLogoBox(logoCX, logoCY, maxW, maxH, effectiveAspect);
    lastLogoBox = box;

    drawCustomLogo(box, t, 'intro', light);

    const textP = easeOutQuart(clamp01((t - 0.46) / 0.34));
    if (hasText && textP > 0.01) {
      ctx.save();
      ctx.globalAlpha = textP;
      const tx = isPortrait ? W * 0.5 : lerp(W * 0.53, W * 0.50, textP);
      const ty = isPortrait ? lerp(H * 0.64, H * 0.61, textP) : H * 0.5;
      ctx.textAlign = isPortrait ? 'center' : 'left';
      ctx.textBaseline = 'middle';
      const maxTextW = isPortrait ? W * 0.80 : W * 0.42;
      const mainSize = isPortrait ? 26 : Math.round(Math.min(H, W * 0.5625) * 0.105);
      const subSize = isPortrait ? 10.5 : Math.round(Math.min(H, W * 0.5625) * 0.036);

      if (hasTitle) {
        ctx.fillStyle = '#f8efe0';
        drawBrandTextFitted(ctx, BRAND.title, tx, hasTag ? ty - mainSize * 0.26 : ty - 6, maxTextW, '700', mainSize, SANS);
      }

      const lineW = (isPortrait ? 52 : 76) * textP;
      ctx.fillStyle = accentHex;
      const lx = isPortrait ? W * 0.5 - lineW / 2 : tx + 1;
      const ly = hasTitle ? (hasTag ? ty + mainSize * 0.20 : ty + mainSize * 0.36) : ty - 10;
      ctx.fillRect(lx, ly, lineW, 1.8);

      if (hasTag) {
        ctx.fillStyle = rgba(mixRgb(accentRgb, [248, 240, 224], 0.55), 0.90);
        drawBrandTextFitted(ctx, BRAND.tagline, tx + (isPortrait ? 0 : 1), ly + (isPortrait ? 16 : 18), maxTextW, '500', subSize, SANS);
      }
      ctx.restore();
    }

    if (fadeOut > 0.001) {
      ctx.fillStyle = 'rgba(10, 8, 6, ' + fadeOut + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  function drawOutro(W, H, t, isPortrait) {
    const fadeIn = easeOutCubic(clamp01(t / 0.32));
    const fadeOut = t > DURATION - 0.38 ? easeInOutCubic((t - (DURATION - 0.38)) / 0.38) : 0;
    drawBackdrop(W, H, 0.38);

    ctx.save();
    for (let i = 0; i < 16; i++) {
      const px = ((i * 137.5) % 100) / 100 * W;
      const py = (((i * 61.3) % 100) / 100 * H) - t * (8 + (i % 4) * 4);
      const r = 1 + (i % 3) * 0.7;
      const a = (0.10 + 0.14 * Math.sin(t * 2.5 + i)) * fadeIn * (1 - fadeOut);
      ctx.fillStyle = rgba(mixRgb(accentRgb, [255, 244, 214], 0.35), Math.max(0, a));
      ctx.beginPath();
      ctx.arc(px, ((py % H) + H) % H, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    drawViewfinder(W, H, t, isPortrait, 'outro');

    const hasTitle = Boolean(BRAND.title);
    const hasTag = Boolean(BRAND.tagline);
    const hasText = hasTitle || hasTag;
    const breath = 0.92 + 0.08 * Math.sin(t * 3.4);
    const dimEnd = t > DURATION - 0.55 ? 1 - clamp01((t - (DURATION - 0.55)) / 0.45) * 0.65 : 1;
    const light = clamp01(fadeIn * breath * dimEnd);

    const logoCY = hasText ? (isPortrait ? H * 0.39 : H * 0.38) : H * 0.49;
    const maxW = isPortrait ? W * 0.56 : W * 0.40;
    const maxH = isPortrait ? H * 0.24 : H * 0.34;
    const box = computeLogoBox(W * 0.5, logoCY, maxW, maxH, effectiveAspect);
    lastLogoBox = box;

    drawCustomLogo(box, t, 'outro', light);

    if (hasText) {
      const textIn = easeOutQuart(clamp01((t - 0.42) / 0.48));
      const subIn = easeOutQuart(clamp01((t - 0.66) / 0.44));
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const baseY = isPortrait ? H * 0.60 : H * 0.69;
      const maxTextW = W * 0.80;

      if (hasTitle) {
        ctx.globalAlpha = textIn * (1 - fadeOut);
        ctx.fillStyle = '#faf2e4';
        drawBrandTextFitted(ctx, BRAND.title, W * 0.5, baseY, maxTextW, '700', isPortrait ? 24 : 30, SANS);
      }

      const ruleW = (isPortrait ? 44 : 64) * textIn;
      ctx.globalAlpha = textIn * (1 - fadeOut);
      ctx.fillStyle = accentHex;
      ctx.fillRect(W * 0.5 - ruleW / 2, baseY + (hasTitle ? (isPortrait ? 18 : 22) : -6), ruleW, 1.8);

      if (hasTag) {
        ctx.globalAlpha = subIn * (1 - fadeOut);
        ctx.fillStyle = rgba(mixRgb(accentRgb, [244, 236, 222], 0.65), 0.82);
        drawBrandTextFitted(
          ctx,
          BRAND.tagline,
          W * 0.5,
          baseY + (hasTitle ? (isPortrait ? 36 : 42) : 14),
          maxTextW,
          '400',
          isPortrait ? 10.5 : 12.5,
          SANS,
        );
      }
      ctx.restore();
    }

    if (fadeOut > 0.001) {
      ctx.fillStyle = 'rgba(8, 6, 4, ' + fadeOut + ')';
      ctx.fillRect(0, 0, W, H);
    }
  }

  /** Final Frame Contract 实时验收：核对落版静止帧 Logo 区域相对裸徽章底板非空白，且与静态目标一致。 */
  window.__verifyBumperContract = function () {
    const settledTime = KIND === 'intro' ? Math.min(DURATION - 0.35, 1.05) : Math.min(DURATION - 0.55, 1.35);
    const settledFrameIndex = Math.max(0, Math.min(Math.round(DURATION * FPS) - 1, Math.round(settledTime * FPS)));
    const { scale } = renderFrameInternal(settledFrameIndex);
    const box = lastLogoBox;
    if (!box) return { ok: false, reason: 'missing_logo_box', inkCoverage: 0, pixelSimilarity: 0, settledFrameIndex };

    const rx = Math.max(0, Math.floor(box.x * scale));
    const ry = Math.max(0, Math.floor(box.y * scale));
    const rw = Math.max(1, Math.min(PX_W - rx, Math.ceil(box.w * scale)));
    const rh = Math.max(1, Math.min(PX_H - ry, Math.ceil(box.h * scale)));
    const settledData = ctx.getImageData(rx, ry, rw, rh).data;

    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = PX_W;
    baseCanvas.height = PX_H;
    const bc = baseCanvas.getContext('2d', { willReadFrequently: true });
    bc.setTransform(scale, 0, 0, scale, 0, 0);
    bc.fillStyle = '#090705';
    bc.fillRect(0, 0, PX_W / scale, PX_H / scale);
    drawMedallion(bc, box, accentRgb, isDarkLogo, KIND === 'intro' ? 0.92 : 0.94, 0.9);
    const baseData = bc.getImageData(rx, ry, rw, rh).data;

    let ink = 0;
    const total = rw * rh;
    for (let i = 0; i < total * 4; i += 4) {
      const dist =
        Math.abs(settledData[i] - baseData[i]) +
        Math.abs(settledData[i + 1] - baseData[i + 1]) +
        Math.abs(settledData[i + 2] - baseData[i + 2]);
      if (dist > 28) ink++;
    }
    const inkCoverage = ink / Math.max(1, total);

    let pixelSimilarity = 1;
    if (BRAND.logoKind !== 'none' && fullImg) {
      drawStaticTargetLogo(bc, box);
      const refData = bc.getImageData(rx, ry, rw, rh).data;
      let diff = 0;
      for (let i = 0; i < total * 4; i += 4) {
        diff +=
          Math.abs(settledData[i] - refData[i]) +
          Math.abs(settledData[i + 1] - refData[i + 1]) +
          Math.abs(settledData[i + 2] - refData[i + 2]);
      }
      pixelSimilarity = 1 - diff / (total * 3 * 255);
    }

    const ok = inkCoverage >= 0.01 && pixelSimilarity >= 0.94;
    return {
      ok,
      inkCoverage,
      pixelSimilarity,
      accentColor: accentHex,
      partCount: BRAND.logoKind === 'svg' ? partImgs.length : 1,
      settledFrameIndex,
      logoRect: { x: rx, y: ry, w: rw, h: rh },
    };
  };
`;
