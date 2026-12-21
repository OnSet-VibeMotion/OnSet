// 注入浏览器内执行的纯 JS 探针脚本：异常/WebGL 监听、按帧确定性 seek、DOM/安全区/3D 包围盒采集。

/**
 * 在新文档脚本执行前注入（Page.addScriptToEvaluateOnNewDocument），捕获页面启动期的
 * 未捕获异常、未处理 Promise 拒绝与 webglcontextlost 事件。
 */
export const initProbeScript = `(() => {
  const errors = [];
  window.__onsetQAErrors = errors;
  const push = (kind, message, source) => {
    errors.push({ kind, message: String(message || 'unknown error'), source: source ? String(source) : '' });
  };
  window.addEventListener('error', (e) => {
    const msg = (e && e.error && e.error.message) || (e && e.message) || 'Script error';
    const src = e && e.filename ? e.filename + (e.lineno ? ':' + e.lineno : '') : '';
    push('exception', msg, src);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e && e.reason;
    const msg = reason && reason.message ? reason.message : String(reason || 'Unhandled rejection');
    push('unhandledrejection', msg, '');
  });
  window.addEventListener('webglcontextlost', (e) => {
    const target = e && e.target;
    const src = target && target.id ? '#' + target.id : 'canvas';
    push('webglcontextlost', 'WebGL context lost on ' + src, src);
  }, true);
})();`;

/**
 * 构造等待合成初始化就绪的异步脚本（字体 + window.__hf.buildReady）。
 * 在总预算内等待 buildReady；预算耗尽时显式返回 timedOut，由外层中止探针流程而非产出假通过报告。
 */
export function buildWaitReadyScript(budgetMs = 8000): string {
  const cap = Math.max(500, Math.floor(budgetMs));
  return `(async () => {
  const deadline = Date.now() + ${cap};
  const remaining = () => Math.max(50, deadline - Date.now());
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, Math.min(3000, remaining())))]);
    }
  } catch (_) {}
  try {
    const readyMap = window.__hf && window.__hf.buildReady;
    if (readyMap && typeof readyMap === 'object') {
      const list = Object.values(readyMap).filter((p) => p && typeof p.then === 'function');
      if (list.length > 0) {
        const timeoutToken = Symbol('ready-timeout');
        const res = await Promise.race([
          Promise.all(list),
          new Promise((r) => setTimeout(() => r(timeoutToken), remaining())),
        ]);
        if (res === timeoutToken) {
          return { ok: false, timedOut: true, reason: 'window.__hf.buildReady 等待超时（>' + ${cap} + 'ms）' };
        }
      }
    }
  } catch (err) {
    if (Array.isArray(window.__onsetQAErrors)) {
      window.__onsetQAErrors.push({ kind: 'exception', message: String(err && err.message ? err.message : err), source: 'buildReady' });
    }
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { ok: true, timedOut: false };
})()`;
}

export const waitReadyScript = buildWaitReadyScript(8000);

/**
 * 构造按指定帧与时刻 seek 并采集 DOM 文字框、安全区、3D 主角包围盒与运行时异常的脚本。
 */
export function buildFrameProbeScript(frame: number, atSeconds: number): string {
  const payload = JSON.stringify({ frame, atSeconds });
  return `(async () => {
  const { frame, atSeconds } = ${payload};
  const drainErrors = () => (Array.isArray(window.__onsetQAErrors) ? window.__onsetQAErrors.splice(0) : []);
  try {
    if (window.__timelines && typeof window.__timelines === 'object') {
      for (const tl of Object.values(window.__timelines)) {
        if (!tl) continue;
        if (typeof tl.pause === 'function') tl.pause(atSeconds, false);
        else if (typeof tl.seek === 'function') tl.seek(atSeconds, false);
        else if (typeof tl.time === 'function') tl.time(atSeconds);
      }
    }
    if (window.__hf && typeof window.__hf.seek === 'function') await window.__hf.seek(atSeconds);
    if (window.__player && typeof window.__player.seek === 'function') await window.__player.seek(atSeconds);
    const pending = [];
    window.dispatchEvent(new CustomEvent('hf-seek', {
      detail: { time: atSeconds, frame, waitUntil: (p) => { if (p && typeof p.then === 'function') pending.push(p); } },
    }));
    if (pending.length > 0) await Promise.all(pending);
    if (Array.isArray(window.__hfLottie)) {
      for (const inst of window.__hfLottie) {
        if (inst && typeof inst.goToAndStop === 'function') inst.goToAndStop(atSeconds * 1000, false);
      }
    }
    if (typeof document.getAnimations === 'function') {
      for (const anim of document.getAnimations()) {
        try { anim.pause(); anim.currentTime = atSeconds * 1000; } catch (_) {}
      }
    }
  } catch (err) {
    if (Array.isArray(window.__onsetQAErrors)) {
      window.__onsetQAErrors.push({ kind: 'exception', message: String(err && err.message ? err.message : err), source: 'seek' });
    }
  }

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

  // 2. 收集可见非空文字节点：使用 Range.getClientRects() 精确量取实际字形行矩形，避免容器留白制造误报。
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'TITLE', 'TEMPLATE', 'HEAD']);
  const nodeIds = new WeakMap();
  let nextId = 1;
  const idOf = (el) => {
    let id = nodeIds.get(el);
    if (!id) { id = nextId++; nodeIds.set(el, id); }
    return id;
  };
  const cssSelector = (el) => {
    if (el.id) return '#' + el.id;
    const tag = (el.tagName || 'el').toLowerCase();
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).map((c) => '.' + c).join('')
      : '';
    return tag + cls;
  };
  const effectiveVisible = (el) => {
    let opacity = 1;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute && (cur.getAttribute('data-qa-ignore') === 'true' || cur.getAttribute('data-qa-role') === 'decorative')) {
        return false;
      }
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
      const op = parseFloat(cs.opacity);
      if (Number.isFinite(op)) opacity *= op;
      if (opacity <= 0.05) return false;
      cur = cur.parentElement;
    }
    return true;
  };
  const directTextRects = (el) => {
    const segments = [];
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 3 || !n.nodeValue || !n.nodeValue.trim()) continue;
      const txt = n.nodeValue.trim();
      let rects = [];
      try {
        const range = document.createRange();
        range.selectNodeContents(n);
        rects = Array.from(range.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1);
      } catch (_) {}
      if (rects.length === 0) {
        const fb = el.getBoundingClientRect();
        if (fb.width >= 1 && fb.height >= 1) rects = [fb];
      }
      if (rects.length > 0) {
        // 合并同一文本节点的字形矩形包络（保留多行文本作为单一逻辑文字块，避免元素自身折行互判重叠）。
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const r of rects) {
          if (r.left < left) left = r.left;
          if (r.top < top) top = r.top;
          if (r.right > right) right = r.right;
          if (r.bottom > bottom) bottom = r.bottom;
        }
        segments.push({ text: txt, left, top, right, bottom, width: right - left, height: bottom - top });
      }
    }
    return segments;
  };

  const texts = [];
  const rootEl = document.body;
  if (rootEl) {
    const walk = (el, ancestors) => {
      if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName)) return;
      const myId = idOf(el);
      const segs = effectiveVisible(el) ? directTextRects(el) : [];
      if (segs.length > 0) {
        const subContainer = el.closest ? el.closest('.scene-kit-captions, .scene-kit-caption, [data-qa-role="subtitle"]') : null;
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        const parts = [];
        for (const s of segs) {
          parts.push(s.text);
          if (s.left < left) left = s.left;
          if (s.top < top) top = s.top;
          if (s.right > right) right = s.right;
          if (s.bottom > bottom) bottom = s.bottom;
        }
        texts.push({
          node_id: myId,
          ancestor_ids: ancestors.slice(),
          selector: cssSelector(el),
          text: parts.join(' '),
          left, top, right, bottom,
          width: right - left,
          height: bottom - top,
          is_subtitle: Boolean(subContainer),
          subtitle_group: subContainer ? 'sub-' + idOf(subContainer) : undefined,
        });
      }
      const nextAncestors = ancestors.concat(myId);
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
        walk(c, nextAncestors);
      }
    };
    walk(rootEl, []);
  }

  // 3. 归一化 window.ONSET_SCENE.safe_area。
  let safeArea = null;
  const sc = window.ONSET_SCENE;
  if (sc && typeof sc === 'object' && sc.safe_area && typeof sc.safe_area === 'object') {
    const w = Number(sc.width_px) || window.innerWidth;
    const h = Number(sc.height_px) || window.innerHeight;
    const toRect = (a) => {
      if (!a || typeof a !== 'object') return undefined;
      const l = Number(a.left_px), t = Number(a.top_px), r = Number(a.right_px), b = Number(a.bottom_px);
      if (![l, t, r, b].every(Number.isFinite)) return undefined;
      return { left: l, top: t, right: w - r, bottom: h - b };
    };
    const critical = toRect(sc.safe_area.critical_text);
    const main = toRect(sc.safe_area.main_content);
    const subs = toRect(sc.safe_area.subtitles);
    if (critical || main || subs) {
      safeArea = { width_px: w, height_px: h, critical_text: critical, main_content: main, subtitles: subs };
    }
  }

  // 4. 3D 视锥探针：读取可选 window.__onsetQA = { camera, heroes }，无则跳过。
  const heroes = [];
  const qaRaw = typeof window.__onsetQA === 'function' ? window.__onsetQA(frame, atSeconds) : window.__onsetQA;
  if (qaRaw && typeof qaRaw === 'object' && qaRaw.camera && Array.isArray(qaRaw.heroes)) {
    const cam = qaRaw.camera;
    if (typeof cam.updateMatrixWorld === 'function') cam.updateMatrixWorld(true);
    const proj = cam.projectionMatrix && cam.projectionMatrix.elements;
    const inv = cam.matrixWorldInverse && cam.matrixWorldInverse.elements;
    const mulMat4 = (a, b) => {
      const out = new Array(16);
      for (let col = 0; col < 4; col++) {
        for (let row = 0; row < 4; row++) {
          out[col * 4 + row] =
            a[row] * b[col * 4] +
            a[4 + row] * b[col * 4 + 1] +
            a[8 + row] * b[col * 4 + 2] +
            a[12 + row] * b[col * 4 + 3];
        }
      }
      return out;
    };
    const camValid = proj && inv && proj.length === 16 && inv.length === 16 &&
      Array.from(proj).every(Number.isFinite) && Array.from(inv).every(Number.isFinite);
    const viewProj = camValid ? mulMat4(proj, inv) : null;

    const expandObjectBox = (obj) => {
      let nan = false;
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      let hasPoint = false;
      const addPt = (x, y, z) => {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { nan = true; return; }
        hasPoint = true;
        if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
        if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
        if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
      };
      const visit = (node) => {
        if (!node || typeof node !== 'object') return;
        if (typeof node.updateMatrixWorld === 'function') node.updateMatrixWorld(true);
        const me = node.matrixWorld && node.matrixWorld.elements;
        if (me && me.length === 16) {
          for (let i = 0; i < 16; i++) if (!Number.isFinite(me[i])) nan = true;
        }
        if (node.position) {
          const { x, y, z } = node.position;
          if ((x !== undefined && !Number.isFinite(x)) || (y !== undefined && !Number.isFinite(y)) || (z !== undefined && !Number.isFinite(z))) {
            nan = true;
          }
        }
        if (node.visible === false) return;
        if (node.geometry) {
          if (!node.geometry.boundingBox && typeof node.geometry.computeBoundingBox === 'function') {
            node.geometry.computeBoundingBox();
          }
          const bb = node.geometry.boundingBox;
          if (bb && bb.min && bb.max && me && me.length === 16) {
            const xs = [bb.min.x, bb.max.x], ys = [bb.min.y, bb.max.y], zs = [bb.min.z, bb.max.z];
            for (const lx of xs) for (const ly of ys) for (const lz of zs) {
              const wx = me[0] * lx + me[4] * ly + me[8] * lz + me[12];
              const wy = me[1] * lx + me[5] * ly + me[9] * lz + me[13];
              const wz = me[2] * lx + me[6] * ly + me[10] * lz + me[14];
              addPt(wx, wy, wz);
            }
          }
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) visit(child);
        }
      };
      visit(obj);
      if (!hasPoint && obj && obj.matrixWorld && obj.matrixWorld.elements) {
        const me = obj.matrixWorld.elements;
        addPt(me[12], me[13], me[14]);
      }
      return { nan, hasPoint, min, max };
    };

    for (const h of qaRaw.heroes) {
      if (!h || typeof h !== 'object') continue;
      const id = String(h.id || 'hero');
      if (!camValid) {
        heroes.push({ id, nan_transform: true });
        continue;
      }
      if (h.box && h.box.min && h.box.max) {
        const bmin = [Number(h.box.min.x), Number(h.box.min.y), Number(h.box.min.z)];
        const bmax = [Number(h.box.max.x), Number(h.box.max.y), Number(h.box.max.z)];
        const bad = !bmin.every(Number.isFinite) || !bmax.every(Number.isFinite);
        heroes.push({ id, nan_transform: bad, box_min: bmin, box_max: bmax, view_projection: viewProj });
        continue;
      }
      const obj = h.object;
      if (!obj) continue;
      if (obj.visible === false) {
        const me = obj.matrixWorld && obj.matrixWorld.elements;
        const bad = Boolean(me && Array.from(me).some((v) => !Number.isFinite(v)));
        heroes.push({ id, nan_transform: bad, hidden: true });
        continue;
      }
      const box = expandObjectBox(obj);
      heroes.push({
        id,
        nan_transform: box.nan,
        box_min: box.hasPoint ? box.min : undefined,
        box_max: box.hasPoint ? box.max : undefined,
        view_projection: viewProj,
      });
    }
  }

  const isStatic = Boolean(
    (sc && sc.static === true) ||
    (qaRaw && typeof qaRaw === 'object' && qaRaw.static === true) ||
    (document.documentElement && document.documentElement.getAttribute('data-qa-static') === 'true') ||
    (document.body && document.body.getAttribute('data-qa-static') === 'true')
  );

  let stageTelemetry = null;
  try {
    const rawTel =
      (qaRaw && typeof qaRaw === 'object' && qaRaw.telemetry && typeof qaRaw.telemetry === 'object' && qaRaw.telemetry) ||
      (typeof window.__onsetStageTelemetry === 'function' ? window.__onsetStageTelemetry() : null);
    if (rawTel && typeof rawTel === 'object') stageTelemetry = JSON.parse(JSON.stringify(rawTel));
  } catch (_) {}

  const out = {
    frame,
    at_seconds: atSeconds,
    texts,
    safe_area: safeArea,
    heroes,
    runtime_errors: drainErrors(),
    is_static: isStatic,
  };
  if (stageTelemetry) out.stage_telemetry = stageTelemetry;
  return out;
})()`;
}
