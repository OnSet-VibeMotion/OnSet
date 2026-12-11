/**
 * 自定义品牌片头 / 片尾 Canvas2D 确定性动画脚本段（零网络、零随机、Final Frame Contract）。
 *
 * 拆分为独立脚本段以保持单文件简洁；由 template_custom.ts 内联注入自包含 HTML。
 */
export const CustomBumperCanvasScript = `
  function parseHexRgb(hex) {
    const clean = (hex || '#e5a948').replace('#', '');
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16),
        parseInt(clean[1] + clean[1], 16),
        parseInt(clean[2] + clean[2], 16),
      ];
    }
    return [
      parseInt(clean.slice(0, 2), 16) || 229,
      parseInt(clean.slice(2, 4), 16) || 169,
      parseInt(clean.slice(4, 6), 16) || 72,
    ];
  }

  function rgba(rgb, a) {
    return 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + Math.max(0, Math.min(1, a)).toFixed(4) + ')';
  }

  function mixRgb(a, b, t) {
    const u = clamp01(t);
    return [
      Math.round(a[0] + (b[0] - a[0]) * u),
      Math.round(a[1] + (b[1] - a[1]) * u),
      Math.round(a[2] + (b[2] - a[2]) * u),
    ];
  }

  function loadImageDataUri(uri) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(() => resolve(img), () => resolve(img));
        } else {
          resolve(img);
        }
      };
      img.onerror = () => reject(new Error('自定义品牌 Logo 图像解码失败'));
      img.src = uri;
    });
  }

  /** 对光栅 Logo 执行零随机 Canvas2D 分析：裁出非透明紧致包围盒、提取主色与边缘轮廓遮罩。 */
  function analyzeRasterCanvas(img, presetAccent, accentResolved, presetDark) {
    const sw = Math.max(1, Math.min(96, img.naturalWidth || img.width || 96));
    const sh = Math.max(1, Math.min(96, img.naturalHeight || img.height || 96));
    const off = document.createElement('canvas');
    off.width = sw;
    off.height = sh;
    const oc = off.getContext('2d', { willReadFrequently: true });
    oc.clearRect(0, 0, sw, sh);
    oc.drawImage(img, 0, 0, sw, sh);
    const data = oc.getImageData(0, 0, sw, sh).data;

    let minX = sw, minY = sh, maxX = -1, maxY = -1;
    let lumSum = 0, weightSum = 0;
    const buckets = new Map();

    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const i = (y * sw + x) * 4;
        const a = data[i + 3];
        if (a < 18) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;

        const r = data[i], g = data[i + 1], b = data[i + 2];
        const w = a / 255;
        lumSum += ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * w;
        weightSum += w;

        const rn = r / 255, gn = g / 255, bn = b / 255;
        const mx = Math.max(rn, gn, bn), mn = Math.min(rn, gn, bn);
        const lit = (mx + mn) / 2;
        const d = mx - mn;
        const sat = d === 0 ? 0 : (lit > 0.5 ? d / (2 - mx - mn) : d / (mx + mn));
        if (sat < 0.18 || lit < 0.14 || lit > 0.90) continue;

        const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
        const cur = buckets.get(key);
        if (cur) { cur.r += r * w; cur.g += g * w; cur.b += b * w; cur.w += w; }
        else buckets.set(key, { r: r * w, g: g * w, b: b * w, w });
      }
    }

    let accent = presetAccent || '#e5a948';
    let isDark = presetDark;
    if (!accentResolved) {
      isDark = weightSum > 0 ? (lumSum / weightSum) < 0.34 : false;
      let bestHex = null, bestScore = -1;
      for (const bk of buckets.values()) {
        const r = bk.r / bk.w, g = bk.g / bk.w, b = bk.b / bk.w;
        const rn = r / 255, gn = g / 255, bn = b / 255;
        const mx = Math.max(rn, gn, bn), mn = Math.min(rn, gn, bn);
        const lit = (mx + mn) / 2;
        const d = mx - mn;
        const sat = d === 0 ? 0 : (lit > 0.5 ? d / (2 - mx - mn) : d / (mx + mn));
        const hex = '#' + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
        const lf = Math.max(0.2, 1 - Math.abs(lit - 0.52) * 1.15);
        const score = bk.w * (0.35 + 0.65 * sat) * lf;
        if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && bestHex && hex < bestHex)) {
          bestScore = score;
          bestHex = hex;
        }
      }
      if (bestHex) accent = bestHex;
    }

    const natW = img.naturalWidth || img.width || 1;
    const natH = img.naturalHeight || img.height || 1;
    const crop = (maxX >= minX && maxY >= minY)
      ? {
          sx: Math.max(0, Math.floor((minX / sw) * natW) - 1),
          sy: Math.max(0, Math.floor((minY / sh) * natH) - 1),
          sw: Math.min(natW, Math.ceil(((maxX - minX + 1) / sw) * natW) + 2),
          sh: Math.min(natH, Math.ceil(((maxY - minY + 1) / sh) * natH) + 2),
        }
      : { sx: 0, sy: 0, sw: natW, sh: natH };

    const cw = Math.max(1, Math.min(256, crop.sw));
    const ch = Math.max(1, Math.min(256, crop.sh));
    const silCanvas = document.createElement('canvas');
    silCanvas.width = cw;
    silCanvas.height = ch;
    const sc = silCanvas.getContext('2d');
    sc.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, cw, ch);
    sc.globalCompositeOperation = 'source-in';
    sc.fillStyle = accent;
    sc.fillRect(0, 0, cw, ch);

    const edgeCanvas = document.createElement('canvas');
    edgeCanvas.width = cw;
    edgeCanvas.height = ch;
    const ec = edgeCanvas.getContext('2d', { willReadFrequently: true });
    ec.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, cw, ch);
    const srcPx = ec.getImageData(0, 0, cw, ch).data;
    const outImg = ec.createImageData(cw, ch);
    const accRgb = mixRgb(parseHexRgb(accent), [255, 250, 238], 0.35);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (y * cw + x) * 4;
        const a = srcPx[i + 3];
        if (a <= 24) continue;
        const l = x > 0 ? srcPx[i - 1] : 0;
        const r = x + 1 < cw ? srcPx[i + 7] : 0;
        const u = y > 0 ? srcPx[((y - 1) * cw + x) * 4 + 3] : 0;
        const d = y + 1 < ch ? srcPx[((y + 1) * cw + x) * 4 + 3] : 0;
        if (l <= 24 || r <= 24 || u <= 24 || d <= 24 || x === 0 || y === 0 || x === cw - 1 || y === ch - 1) {
          outImg.data[i] = accRgb[0];
          outImg.data[i + 1] = accRgb[1];
          outImg.data[i + 2] = accRgb[2];
          outImg.data[i + 3] = 235;
        }
      }
    }
    ec.putImageData(outImg, 0, 0);

    return { accent, isDark, crop, silCanvas, edgeCanvas };
  }

  function computeLogoBox(cx, cy, maxW, maxH, aspect) {
    const safeAspect = Math.max(0.25, Math.min(4.0, aspect || 1));
    let w = maxW;
    let h = w / safeAspect;
    if (h > maxH) {
      h = maxH;
      w = h * safeAspect;
    }
    return { x: cx - w / 2, y: cy - h / 2, w, h, cx, cy };
  }

  function drawMedallion(c, box, accentRgb, isDarkLogo, alpha, light) {
    if (alpha <= 0.005) return;
    const padX = Math.max(16, box.w * 0.16);
    const padY = Math.max(16, box.h * 0.16);
    const mw = box.w + padX * 2;
    const mh = box.h + padY * 2;
    const mx = box.cx - mw / 2;
    const my = box.cy - mh / 2;
    const radius = Math.min(28, Math.min(mw, mh) * 0.22);

    c.save();
    c.globalAlpha = clamp01(alpha);
    c.shadowColor = 'rgba(0,0,0,0.46)';
    c.shadowBlur = 24;
    c.shadowOffsetY = 8;
    roundRectPath(c, mx, my, mw, mh, radius);

    if (isDarkLogo) {
      const g = c.createLinearGradient(mx, my, mx, my + mh);
      g.addColorStop(0, '#f7f3eb');
      g.addColorStop(1, '#e6dfd2');
      c.fillStyle = g;
    } else {
      const darkTop = mixRgb([26, 22, 18], accentRgb, 0.14);
      const g = c.createRadialGradient(box.cx, my + mh * 0.15, 8, box.cx, box.cy, Math.max(mw, mh) * 0.78);
      g.addColorStop(0, 'rgb(' + darkTop[0] + ',' + darkTop[1] + ',' + darkTop[2] + ')');
      g.addColorStop(0.6, '#17130f');
      g.addColorStop(1, '#0d0a07');
      c.fillStyle = g;
    }
    c.fill();
    c.shadowColor = 'transparent';
    c.strokeStyle = rgba(accentRgb, (isDarkLogo ? 0.42 : 0.24) + light * 0.24);
    c.lineWidth = 1.5;
    c.stroke();
    c.restore();
  }

  function drawBrandTextFitted(c, text, x, y, maxWidth, fontWeight, baseSize, family) {
    let size = baseSize;
    c.font = fontWeight + ' ' + size + 'px ' + family;
    const measured = c.measureText(text).width;
    if (measured > maxWidth && maxWidth > 20) {
      size = Math.max(10, Math.floor(baseSize * (maxWidth / measured)));
      c.font = fontWeight + ' ' + size + 'px ' + family;
    }
    c.fillText(text, x, y);
    return size;
  }
`;
