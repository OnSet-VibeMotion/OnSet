/**
 * 片场（OnSet）App Icon 扩展矢量绘制脚本段（Canvas2D，方案 C 焦点取景共用）。
 * 坐标系以 (0, 0) 为中心，原生基准尺寸 240×240。
 */
export const OnSetIconCanvasScript = `
  function roundRectPath(c, x, y, w, h, r) {
    const rr = typeof r === 'number' ? [r, r, r, r] : r;
    const [tl, tr, br, bl] = rr;
    c.beginPath();
    c.moveTo(x + tl, y);
    c.lineTo(x + w - tr, y);
    c.quadraticCurveTo(x + w, y, x + w, y + tr);
    c.lineTo(x + w, y + h - br);
    c.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
    c.lineTo(x + bl, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - bl);
    c.lineTo(x, y + tl);
    c.quadraticCurveTo(x, y, x + tl, y);
    c.closePath();
  }

  function drawOnSetIcon(c, o) {
    const { x, y, scale, clapAngleDeg, light, badgeAlpha, doorBeam, alpha } = o;
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    c.globalAlpha = clamp01(alpha);

    if (badgeAlpha > 0.01) {
      c.save();
      c.globalAlpha = clamp01(alpha * badgeAlpha);
      c.shadowColor = 'rgba(0,0,0,0.42)';
      c.shadowBlur = 24;
      c.shadowOffsetY = 8;
      roundRectPath(c, -108, -108, 216, 216, 48);
      const bgGrad = c.createRadialGradient(0, -56, 12, 0, 24, 150);
      bgGrad.addColorStop(0, '#4a3d2d');
      bgGrad.addColorStop(0.55, '#251d14');
      bgGrad.addColorStop(1, '#100c08');
      c.fillStyle = bgGrad;
      c.fill();
      c.shadowColor = 'transparent';
      c.strokeStyle = 'rgba(248, 219, 154, 0.16)';
      c.lineWidth = 1.6;
      c.stroke();
      c.restore();
    }

    if (doorBeam > 0.01) {
      c.save();
      const cone = c.createLinearGradient(0, 42, 0, 210);
      cone.addColorStop(0, 'rgba(252, 217, 134, ' + (0.34 * doorBeam) + ')');
      cone.addColorStop(0.65, 'rgba(232, 174, 78, ' + (0.10 * doorBeam) + ')');
      cone.addColorStop(1, 'rgba(232, 174, 78, 0)');
      c.fillStyle = cone;
      c.beginPath();
      c.moveTo(-20, 74);
      c.lineTo(20, 74);
      c.lineTo(105, 200);
      c.lineTo(-105, 200);
      c.closePath();
      c.fill();
      c.restore();
    }

    if (light > 0.01) {
      c.save();
      const floorGrad = c.createRadialGradient(0, 74, 4, 0, 76, 48);
      floorGrad.addColorStop(0, 'rgba(248, 198, 104, ' + (0.52 * light) + ')');
      floorGrad.addColorStop(0.6, 'rgba(222, 156, 62, ' + (0.18 * light) + ')');
      floorGrad.addColorStop(1, 'rgba(222, 156, 62, 0)');
      c.fillStyle = floorGrad;
      c.beginPath();
      c.ellipse(0, 76, 46, 12, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    roundRectPath(c, -74, -12, 148, 84, [4, 4, 13, 13]);
    const wallGrad = c.createLinearGradient(0, -12, 0, 72);
    wallGrad.addColorStop(0, '#f4eee0');
    wallGrad.addColorStop(1, '#dfd2b7');
    c.fillStyle = wallGrad;
    c.fill();

    c.save();
    c.beginPath();
    c.moveTo(-21, 72);
    c.lineTo(-21, 39);
    c.arc(0, 39, 21, Math.PI, 0, false);
    c.lineTo(21, 72);
    c.closePath();
    c.fillStyle = '#534636';
    c.fill();
    if (light > 0.01) {
      c.save();
      c.globalAlpha = clamp01(alpha * light);
      c.shadowColor = 'rgba(252, 206, 112, 0.72)';
      c.shadowBlur = 16 * light;
      const doorGrad = c.createLinearGradient(0, 18, 0, 72);
      doorGrad.addColorStop(0, '#ffebb4');
      doorGrad.addColorStop(0.55, '#f5c064');
      doorGrad.addColorStop(1, '#d38f34');
      c.fillStyle = doorGrad;
      c.fill();
      c.restore();
    }
    c.beginPath();
    c.moveTo(-21, 72);
    c.lineTo(-21, 39);
    c.arc(0, 39, 21, Math.PI, 0, false);
    c.lineTo(21, 72);
    c.strokeStyle = '#a88f6a';
    c.lineWidth = 3;
    c.stroke();
    c.restore();

    for (const wx of [-61, 33]) {
      const wy = 18, ww = 28, wh = 28;
      c.save();
      roundRectPath(c, wx, wy, ww, wh, 5);
      c.fillStyle = '#534636';
      c.fill();
      if (light > 0.01) {
        c.save();
        c.globalAlpha = clamp01(alpha * light);
        c.shadowColor = 'rgba(252, 206, 112, 0.65)';
        c.shadowBlur = 12 * light;
        const winGrad = c.createLinearGradient(wx, wy, wx, wy + wh);
        winGrad.addColorStop(0, '#ffebb4');
        winGrad.addColorStop(0.55, '#f5c166');
        winGrad.addColorStop(1, '#d9983c');
        c.fillStyle = winGrad;
        c.fill();
        c.restore();
      }
      c.strokeStyle = '#a88f6a';
      c.lineWidth = 2.6;
      c.stroke();
      c.beginPath();
      c.moveTo(wx + ww / 2, wy);
      c.lineTo(wx + ww / 2, wy + wh);
      c.moveTo(wx, wy + wh / 2);
      c.lineTo(wx + ww, wy + wh / 2);
      c.lineWidth = 2.2;
      c.stroke();
      c.restore();
    }

    c.save();
    roundRectPath(c, -74, -22, 148, 22, [6, 6, 4, 4]);
    c.clip();
    c.fillStyle = '#f1ead8';
    c.fillRect(-74, -22, 148, 22);
    c.fillStyle = '#15110d';
    for (let sx = -84; sx < 96; sx += 25) {
      c.beginPath();
      c.moveTo(sx, 2);
      c.lineTo(sx + 12, 2);
      c.lineTo(sx + 20, -24);
      c.lineTo(sx + 8, -24);
      c.closePath();
      c.fill();
    }
    c.restore();

    c.save();
    c.translate(-71, -23);
    c.rotate((clapAngleDeg * Math.PI) / 180);
    if (Math.abs(clapAngleDeg) > 1) {
      c.shadowColor = 'rgba(0,0,0,0.35)';
      c.shadowBlur = 10;
      c.shadowOffsetY = 4;
    }
    roundRectPath(c, -5, -22, 150, 22, [6, 7, 5, 5]);
    c.save();
    c.clip();
    const goldGrad = c.createLinearGradient(0, -22, 0, 0);
    goldGrad.addColorStop(0, '#fce3a0');
    goldGrad.addColorStop(0.5, '#eab860');
    goldGrad.addColorStop(1, '#c88430');
    c.fillStyle = goldGrad;
    c.fillRect(-6, -24, 154, 26);
    c.shadowColor = 'transparent';
    c.fillStyle = '#15110d';
    for (let sx = 0; sx < 156; sx += 25) {
      c.beginPath();
      c.moveTo(sx, 2);
      c.lineTo(sx + 12, 2);
      c.lineTo(sx + 16, -24);
      c.lineTo(sx + 4, -24);
      c.closePath();
      c.fill();
    }
    c.restore();
    c.restore();

    c.save();
    c.beginPath();
    c.arc(-71, -23, 7.6, 0, Math.PI * 2);
    c.fillStyle = '#15110d';
    c.fill();
    c.beginPath();
    c.arc(-71, -23, 2.8, 0, Math.PI * 2);
    c.fillStyle = '#f3c36e';
    c.fill();
    c.restore();

    c.restore();
  }
`;
