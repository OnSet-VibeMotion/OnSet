// 供 continuity 与 legibility 探针注入无头 Chromium 执行的纯 JS 采样脚本。
import { browserSeekHelperJS } from './cdp_session';

/** 构造单时刻连续性采样脚本：采集可见 img/svg/canvas/text/box 容器及可选 window.__onsetTrack(t)。 */
export function buildContinuitySampleScript(frame: number, atSeconds: number): string {
  return `(async () => {
    ${browserSeekHelperJS}
    const frame = ${JSON.stringify(frame)};
    const atSeconds = ${JSON.stringify(atSeconds)};
    await __onsetSeekTo(frame, atSeconds);

    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'HEAD']);
    const vw = window.innerWidth || 1920;
    const vh = window.innerHeight || 1080;
    const byId = new Map();

    const pathId = (el) => {
      const explicit = el.getAttribute('data-onset-id') || el.getAttribute('data-track-id');
      if (explicit) return explicit;
      if (el.id) return '#' + el.id;
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
        let nth = 0;
        let sib = cur.previousElementSibling;
        while (sib) { if (sib.tagName === cur.tagName) nth++; sib = sib.previousElementSibling; }
        parts.unshift(cur.tagName.toLowerCase() + '[' + nth + ']');
        cur = cur.parentElement;
      }
      return parts.join('>');
    };

    const effectiveOpacity = (el) => {
      let op = 1;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.getAttribute('data-qa-ignore') === 'true') return 0;
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return 0;
        const v = parseFloat(cs.opacity);
        if (Number.isFinite(v)) op *= v;
        if (op <= 0.05) return 0;
        cur = cur.parentElement;
      }
      return op;
    };

    const hasDirectText = (el) => {
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) return true;
      }
      return false;
    };

    const hasVisualBox = (cs) => {
      const bg = cs.backgroundColor || '';
      const hasBg = bg !== '' && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
      const hasImg = cs.backgroundImage && cs.backgroundImage !== 'none';
      const hasBorder = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
      const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
      return hasBg || hasImg || hasBorder || hasShadow;
    };

    const walk = (el) => {
      if (!el || el.nodeType !== 1 || SKIP.has(el.tagName)) return;
      const tag = el.tagName.toUpperCase();
      const op = effectiveOpacity(el);
      if (op <= 0.05) return;
      const cs = getComputedStyle(el);
      const role = el.getAttribute('data-qa-role') || el.getAttribute('data-onset-role') || undefined;
      const explicit = Boolean(el.getAttribute('data-onset-id') || el.getAttribute('data-track-id'));
      let kind = null;
      if (tag === 'IMG') kind = 'img';
      else if (tag === 'SVG') kind = 'svg';
      else if (tag === 'CANVAS') kind = 'canvas';
      else if (hasDirectText(el)) kind = 'text';
      else if (explicit || (el !== document.body && hasVisualBox(cs))) kind = 'box';

      if (kind) {
        const r = el.getBoundingClientRect();
        if (r.width >= 2 && r.height >= 2 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh) {
          const id = pathId(el);
          const ratio = Math.round((r.width / Math.max(1, r.height)) * 20) / 20;
          const morph = (cs.borderRadius || '0') + '|' + ratio + (tag === 'SVG' ? '|p' + el.querySelectorAll('path,circle,rect,polygon').length : '');
          byId.set(id, {
            id,
            kind,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            opacity: op,
            is_background: role === 'background',
            morph_signature: morph,
            role,
          });
        }
      }
      if (tag === 'SVG') return;
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) walk(c);
    };
    if (document.body) walk(document.body);

    const hook = window.__onsetTrack;
    const custom = typeof hook === 'function' ? await hook(atSeconds, frame) : Array.isArray(hook) ? hook : null;
    if (Array.isArray(custom)) {
      for (const item of custom) {
        if (!item || typeof item !== 'object' || !item.id || !item.rect) continue;
        const r = item.rect;
        const left = Number(r.left ?? r.x ?? 0);
        const top = Number(r.top ?? r.y ?? 0);
        const width = Number(r.width ?? (r.right !== undefined ? r.right - left : 0));
        const height = Number(r.height ?? (r.bottom !== undefined ? r.bottom - top : 0));
        if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
        byId.set(String(item.id), {
          id: String(item.id),
          kind: item.kind || 'custom',
          rect: { left, top, right: left + width, bottom: top + height, width, height },
          opacity: Number.isFinite(Number(item.opacity)) ? Number(item.opacity) : 1,
          is_background: Boolean(item.is_background),
          morph_signature: item.morph_signature ? String(item.morph_signature) : undefined,
          role: item.role ? String(item.role) : undefined,
        });
      }
    }
    return { t: atSeconds, frame, elements: Array.from(byId.values()) };
  })()`;
}

/** 构造单时刻 3D/透视文字可读性采样脚本：采集 CSS-3D DOM 文字投影缩放与可选 window.__onsetLegible(t)。 */
export function buildLegibilitySampleScript(frame: number, atSeconds: number): string {
  return `(async () => {
    ${browserSeekHelperJS}
    const frame = ${JSON.stringify(frame)};
    const atSeconds = ${JSON.stringify(atSeconds)};
    await __onsetSeekTo(frame, atSeconds);

    const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'HEAD']);
    const items = [];
    const seenIds = new Set();

    const pathId = (el) => {
      const explicit = el.getAttribute('data-onset-id') || el.getAttribute('data-legible-id');
      if (explicit) return explicit;
      if (el.id) return '#' + el.id;
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== document.body && parts.length < 6) {
        let nth = 0;
        let sib = cur.previousElementSibling;
        while (sib) { if (sib.tagName === cur.tagName) nth++; sib = sib.previousElementSibling; }
        parts.unshift(cur.tagName.toLowerCase() + '[' + nth + ']');
        cur = cur.parentElement;
      }
      return parts.join('>');
    };

    const effectiveOpacity = (el) => {
      let op = 1;
      let cur = el;
      while (cur && cur.nodeType === 1) {
        if (cur.getAttribute('data-qa-ignore') === 'true' || cur.getAttribute('data-qa-role') === 'decorative') return 0;
        const cs = getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return 0;
        const v = parseFloat(cs.opacity);
        if (Number.isFinite(v)) op *= v;
        if (op <= 0.05) return 0;
        cur = cur.parentElement;
      }
      return op;
    };

    const parseOrigin = (str, w, h) => {
      const parts = (str || '0px 0px 0px').trim().split(/\\s+/);
      const px = parseFloat(parts[0]);
      const py = parseFloat(parts[1]);
      const pz = parseFloat(parts[2]);
      return [Number.isFinite(px) ? px : w / 2, Number.isFinite(py) ? py : h / 2, Number.isFinite(pz) ? pz : 0];
    };

    const parseLen = (tok, basis) => { const v = parseFloat(tok); return !tok || !Number.isFinite(v) ? 0 : tok.endsWith('%') ? (v / 100) * basis : v; };
    const parseScaleVal = (tok, fb) => { const v = parseFloat(tok); return tok === undefined || !Number.isFinite(v) ? fb : tok.endsWith('%') ? v / 100 : v; };
    const parseAngleDeg = (tok) => {
      const v = parseFloat(tok);
      if (!tok || !Number.isFinite(v)) return 0;
      return tok.endsWith('rad') ? (v * 180) / Math.PI : tok.endsWith('grad') ? v * 0.9 : tok.endsWith('turn') ? v * 360 : v;
    };

    /** 按 CSS Transforms L2 规定顺序组合独立属性与 transform：translate → rotate → scale → transform。 */
    const buildElementMatrix = (cs, elW, elH) => {
      const hasTr = Boolean(cs.translate && cs.translate !== 'none');
      const hasRo = Boolean(cs.rotate && cs.rotate !== 'none');
      const hasSc = Boolean(cs.scale && cs.scale !== 'none');
      const hasTf = Boolean(cs.transform && cs.transform !== 'none');
      if (!hasTr && !hasRo && !hasSc && !hasTf) return null;
      const mat = new DOMMatrix();
      if (hasTr) {
        const p = cs.translate.trim().split(/\\s+/);
        mat.translateSelf(parseLen(p[0], elW), p[1] ? parseLen(p[1], elH) : 0, p[2] ? parseLen(p[2], 0) : 0);
      }
      if (hasRo) {
        const p = cs.rotate.trim().split(/\\s+/);
        if (p.length === 1) mat.rotateAxisAngleSelf(0, 0, 1, parseAngleDeg(p[0]));
        else if (p.length === 2) {
          const ax = p[0].toLowerCase();
          mat.rotateAxisAngleSelf(ax === 'x' ? 1 : 0, ax === 'y' ? 1 : 0, ax === 'z' ? 1 : 0, parseAngleDeg(p[1]));
        } else if (p.length >= 4) {
          mat.rotateAxisAngleSelf(parseFloat(p[0]) || 0, parseFloat(p[1]) || 0, parseFloat(p[2]) || 0, parseAngleDeg(p[3]));
        }
      }
      if (hasSc) {
        const p = cs.scale.trim().split(/\\s+/);
        const sx = parseScaleVal(p[0], 1);
        mat.scaleSelf(sx, p[1] !== undefined ? parseScaleVal(p[1], sx) : sx, p[2] !== undefined ? parseScaleVal(p[2], 1) : 1);
      }
      if (hasTf) mat.multiplySelf(new DOMMatrix(cs.transform));
      return mat;
    };

    /** 组合元素及祖先链的独立变换属性、CSS transform 与 perspective，对元素中心局部基向量做 4x4 齐次投影。 */
    const computeProjectionMetrics = (el, fallbackRect) => {
      const w = el.offsetWidth || fallbackRect.width || 100;
      const h = el.offsetHeight || fallbackRect.height || 32;
      const step = Math.max(1, Math.min(10, w * 0.1, h * 0.1));
      let pts = [
        new DOMPoint(w / 2, h / 2, 0, 1),
        new DOMPoint(w / 2 + step, h / 2, 0, 1),
        new DOMPoint(w / 2, h / 2 + step, 0, 1),
      ];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
        const cs = getComputedStyle(cur);
        const curW = cur.offsetWidth || w;
        const curH = cur.offsetHeight || h;
        try {
          const mat = buildElementMatrix(cs, curW, curH);
          if (mat) {
            const [ox, oy, oz] = parseOrigin(cs.transformOrigin, curW, curH);
            pts = pts.map((p) => {
              const shifted = new DOMPoint(p.x - ox * p.w, p.y - oy * p.w, p.z - oz * p.w, p.w);
              const t = mat.transformPoint(shifted);
              return new DOMPoint(t.x + ox * t.w, t.y + oy * t.w, t.z + oz * t.w, t.w);
            });
          }
        } catch (_) {}
        const parent = cur.parentElement;
        if (parent && parent !== document.documentElement) {
          const pcs = getComputedStyle(parent);
          const persp = parseFloat(pcs.perspective);
          if (cur.offsetParent === parent) {
            const oxOff = cur.offsetLeft || 0;
            const oyOff = cur.offsetTop || 0;
            pts = pts.map((p) => new DOMPoint(p.x + oxOff * p.w, p.y + oyOff * p.w, p.z, p.w));
          }
          if (Number.isFinite(persp) && persp > 0) {
            const [pox, poy] = parseOrigin(pcs.perspectiveOrigin, parent.offsetWidth || window.innerWidth, parent.offsetHeight || window.innerHeight);
            pts = pts.map((p) => {
              const x0 = p.x - pox * p.w;
              const y0 = p.y - poy * p.w;
              const nw = p.w - p.z / persp;
              return new DOMPoint(x0 + pox * nw, y0 + poy * nw, p.z, nw);
            });
          }
          if (pcs.transformStyle !== 'preserve-3d') {
            pts = pts.map((p) => {
              const dw = Math.abs(p.w) > 1e-6 ? p.w : 1e-6;
              return new DOMPoint(p.x / dw, p.y / dw, 0, 1);
            });
          }
        }
        cur = parent;
      }
      if (pts.some((p) => !Number.isFinite(p.w) || p.w <= 1e-4)) {
        return { scaleX: 0, scaleY: 0, sinTheta: 0, aspectSquash: 0 };
      }
      const p0 = [pts[0].x / pts[0].w, pts[0].y / pts[0].w];
      const px = [pts[1].x / pts[1].w, pts[1].y / pts[1].w];
      const py = [pts[2].x / pts[2].w, pts[2].y / pts[2].w];
      const vx = [px[0] - p0[0], px[1] - p0[1]];
      const vy = [py[0] - p0[0], py[1] - p0[1]];
      const scaleX = Math.hypot(vx[0], vx[1]) / step;
      const scaleY = Math.hypot(vy[0], vy[1]) / step;
      const cross = Math.abs(vx[0] * vy[1] - vx[1] * vy[0]) / (step * step);
      const sinTheta = scaleX > 1e-6 && scaleY > 1e-6 ? Math.min(1, cross / (scaleX * scaleY)) : 0;
      const aspectSquash = scaleX > 1e-6 && scaleY > 1e-6 ? Math.min(scaleX / scaleY, scaleY / scaleX) * sinTheta : 0;
      return { scaleX, scaleY, sinTheta, aspectSquash };
    };

    const directTextInfo = (el) => {
      const texts = [];
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType !== 3 || !n.nodeValue || !n.nodeValue.trim()) continue;
        texts.push(n.nodeValue.trim());
        let rects = [];
        try {
          const range = document.createRange();
          range.selectNodeContents(n);
          rects = Array.from(range.getClientRects()).filter((r) => r.width >= 0.5 && r.height >= 0.5);
        } catch (_) {}
        if (rects.length === 0) {
          const fb = el.getBoundingClientRect();
          if (fb.width >= 0.5 && fb.height >= 0.5) rects = [fb];
        }
        for (const r of rects) {
          if (r.left < left) left = r.left;
          if (r.top < top) top = r.top;
          if (r.right > right) right = r.right;
          if (r.bottom > bottom) bottom = r.bottom;
        }
      }
      if (texts.length === 0 || !Number.isFinite(left)) return null;
      return {
        text: texts.join(' '),
        rect: { left, top, right, bottom, width: right - left, height: bottom - top },
      };
    };

    const walk = (el) => {
      if (!el || el.nodeType !== 1 || SKIP.has(el.tagName)) return;
      const op = effectiveOpacity(el);
      if (op > 0.05) {
        const info = directTextInfo(el);
        if (info) {
          const cs = getComputedStyle(el);
          const fontSizePx = parseFloat(cs.fontSize) || 16;
          const proj = computeProjectionMetrics(el, info.rect);
          const id = pathId(el);
          const sub = el.closest && el.closest('.scene-kit-captions, .scene-kit-caption, [data-qa-role="subtitle"]');
          const role = sub ? 'subtitle' : (el.getAttribute('data-qa-role') || el.getAttribute('data-onset-role') || 'text');
          seenIds.add(id);
          items.push({
            id,
            text: info.text,
            rect: info.rect,
            font_size_px: fontSizePx,
            em_height_px: fontSizePx * proj.scaleY * proj.sinTheta,
            scale_x: proj.scaleX,
            scale_y: proj.scaleY,
            aspect_squash: proj.aspectSquash,
            opacity: op,
            role,
            source: 'dom',
          });
        }
      }
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) walk(c);
    };
    if (document.body) walk(document.body);

    const hook = window.__onsetLegible;
    const rawHook = typeof hook === 'function' ? await hook(atSeconds, frame) : hook;
    const customList = Array.isArray(rawHook) ? rawHook : rawHook && Array.isArray(rawHook.items) ? rawHook.items : null;
    if (Array.isArray(customList)) {
      for (const item of customList) {
        if (!item || typeof item !== 'object' || !item.rect) continue;
        const r = item.rect;
        const left = Array.isArray(r) ? Number(r[0]) : Number(r.left ?? r.x ?? 0);
        const top = Array.isArray(r) ? Number(r[1]) : Number(r.top ?? r.y ?? 0);
        const right = Array.isArray(r) ? Number(r[2]) : Number(r.right ?? (left + Number(r.width ?? 0)));
        const bottom = Array.isArray(r) ? Number(r[3]) : Number(r.bottom ?? (top + Number(r.height ?? 0)));
        if (![left, top, right, bottom].every(Number.isFinite)) continue;
        const id = String(item.id || 'webgl-' + items.length);
        items.push({
          id,
          text: String(item.text || id),
          rect: { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) },
          font_size_px: Number.isFinite(Number(item.font_size_px)) ? Number(item.font_size_px) : undefined,
          em_height_px: Number.isFinite(Number(item.em_height_px)) ? Number(item.em_height_px) : undefined,
          scale_x: Number.isFinite(Number(item.scale_x)) ? Number(item.scale_x) : undefined,
          scale_y: Number.isFinite(Number(item.scale_y)) ? Number(item.scale_y) : undefined,
          aspect_squash: Number.isFinite(Number(item.aspect_squash)) ? Number(item.aspect_squash) : undefined,
          opacity: Number.isFinite(Number(item.opacity)) ? Number(item.opacity) : 1,
          role: item.role ? String(item.role) : '3d',
          read_window: Array.isArray(item.read_window) && item.read_window.length === 2
            ? [Number(item.read_window[0]), Number(item.read_window[1])]
            : undefined,
          source: 'hook',
        });
      }
    }
    return { t: atSeconds, frame, items };
  })()`;
}
