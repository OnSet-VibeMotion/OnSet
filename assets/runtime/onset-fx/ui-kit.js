/**
 * onset-fx/ui-kit.js — Clean-room Crisp HTML UI Rebuild Kit (pure ESM, zero dependencies).
 *
 * High-DPI vector/HTML/CSS primitives for rebuilding real product interfaces crisply
 * in One-Take & Hypercut launch films. 100% timestamp-driven & deterministic.
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth5 = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
};

function getDoc(opts) {
  return opts?.document || (typeof document !== 'undefined' ? document : null);
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function setHtml(node, markup) {
  if ('innerHTML' in node) node.innerHTML = markup;
}

const SVG_SEARCH =
  '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" width="100%" height="100%" aria-hidden="true">' +
  '<circle cx="9" cy="9" r="5.5"/><path d="M13.5 13.5L17.5 17.5" stroke-linecap="round"/></svg>';

const SVG_LOCK =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" width="12" height="12" aria-hidden="true">' +
  '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';

const SVG_CURSOR =
  '<svg viewBox="0 0 28 32" fill="none" width="28" height="32" aria-hidden="true">' +
  '<path d="M3 2.5L23.5 15.2L14.2 17.3L18.4 26.8L14.5 28.5L10.3 19L3.5 24.5L3 2.5Z" fill="#FFFFFF" stroke="#0B0E14" stroke-width="2" stroke-linejoin="round"/></svg>';

/** Apply verified brand palette & typography onto a UI element's CSS custom properties. */
export function applyUiTheme(target, palette = {}, typography = {}) {
  if (!target?.style) return target;
  const set = (k, v) => {
    if (v) target.style.setProperty(k, String(v));
  };
  set('--oui-bg', palette.bg);
  set('--oui-surface', palette.surface);
  set('--oui-text', palette.text);
  set('--oui-muted', palette.muted);
  set('--oui-accent', palette.accent);
  set('--oui-accent-2', palette.accent_2 || palette.accent2);
  set('--oui-border', palette.border);
  set('--oui-font-sans', typography.body_font || typography.display_font);
  set('--oui-font-mono', typography.mono_font);
  return target;
}

/**
 * 1. createAppWindow — macOS / web / mobile glass chrome frame with responsive layout & SVG icons.
 */
export function createAppWindow(opts = {}) {
  const doc = getDoc(opts);
  const variant = opts.variant === 'web' || opts.variant === 'mobile' ? opts.variant : 'macos';
  const root = el(doc, 'div', `oui-window oui-window--${variant}${opts.className ? ` ${opts.className}` : ''}`);
  if (opts.id) root.id = opts.id;
  if (opts.width) root.style.width = typeof opts.width === 'number' ? `${opts.width}px` : String(opts.width);
  if (opts.height) root.style.height = typeof opts.height === 'number' ? `${opts.height}px` : String(opts.height);
  if (opts.palette || opts.typography) applyUiTheme(root, opts.palette, opts.typography);

  const headerEl = el(doc, 'div', 'oui-window__header');
  if (variant === 'mobile') {
    const notch = el(doc, 'div', 'oui-window__notch');
    headerEl.style.borderBottom = '0';
    headerEl.style.justifyContent = 'center';
    headerEl.appendChild(notch);
  } else {
    const lights = el(doc, 'div', 'oui-window__lights');
    lights.appendChild(el(doc, 'span', 'oui-window__dot oui-window__dot--red'));
    lights.appendChild(el(doc, 'span', 'oui-window__dot oui-window__dot--yellow'));
    lights.appendChild(el(doc, 'span', 'oui-window__dot oui-window__dot--green'));
    headerEl.appendChild(lights);

    if (variant === 'web') {
      const urlBar = el(doc, 'div', 'oui-window__urlbar');
      const lock = el(doc, 'span');
      setHtml(lock, SVG_LOCK);
      urlBar.appendChild(lock);
      urlBar.appendChild(el(doc, 'span', '', opts.url || 'app.example.dev'));
      headerEl.appendChild(urlBar);
    } else if (opts.title) {
      headerEl.appendChild(el(doc, 'div', 'oui-window__title', opts.title));
    }

    if (opts.toolbarText) {
      const tb = el(doc, 'div', 'oui-window__toolbar');
      tb.appendChild(el(doc, 'span', 'oui-cmd__kbd', opts.toolbarText));
      headerEl.appendChild(tb);
    }
  }
  root.appendChild(headerEl);

  const bodyEl = el(doc, 'div', 'oui-window__body');
  let sidebarEl = null;
  if (Array.isArray(opts.sidebarItems) && opts.sidebarItems.length > 0 && variant !== 'mobile') {
    sidebarEl = el(doc, 'div', 'oui-window__sidebar');
    opts.sidebarItems.forEach((item, idx) => {
      const label = typeof item === 'string' ? item : item?.label || '';
      const active = typeof item === 'object' ? Boolean(item.active) : idx === 0;
      const row = el(doc, 'div', `oui-window__nav-item${active ? ' oui-window__nav-item--active' : ''}`, label);
      sidebarEl.appendChild(row);
    });
    bodyEl.appendChild(sidebarEl);
  }

  const contentEl = el(doc, 'div', 'oui-window__content');
  if (opts.content) {
    if (typeof opts.content === 'string') contentEl.textContent = opts.content;
    else contentEl.appendChild(opts.content);
  }
  bodyEl.appendChild(contentEl);
  root.appendChild(bodyEl);

  if (variant === 'mobile') {
    root.appendChild(el(doc, 'div', 'oui-window__homebar'));
  }
  if (opts.parent) opts.parent.appendChild(root);

  const setTime = (t = 0) => {
    const enterAt = Number.isFinite(opts.enterAt) ? opts.enterAt : 0;
    const enterDur = Number.isFinite(opts.enterDuration) ? opts.enterDuration : 0;
    if (enterDur > 0) {
      const p = smooth5((t - enterAt) / enterDur);
      root.style.opacity = String(p);
      root.style.transform = p >= 1 ? '' : `scale(${lerp(0.94, 1, p).toFixed(4)})`;
    }
    return { t, variant };
  };

  return { el: root, headerEl, bodyEl, sidebarEl, contentEl, variant, setTime, seek: setTime };
}

/**
 * 2. createCommandBar — deterministic character typing, blinking caret, & submit-pulse morph hook.
 */
export function createCommandBar(opts = {}) {
  const doc = getDoc(opts);
  const root = el(doc, 'div', `oui-cmd${opts.className ? ` ${opts.className}` : ''}`);
  if (opts.id) root.id = opts.id;
  if (opts.width) root.style.width = typeof opts.width === 'number' ? `${opts.width}px` : String(opts.width);
  if (opts.palette || opts.typography) applyUiTheme(root, opts.palette, opts.typography);

  const pulseEl = el(doc, 'div', 'oui-cmd__pulse');
  const barEl = el(doc, 'div', 'oui-cmd__bar');
  const iconEl = el(doc, 'span', 'oui-cmd__icon');
  setHtml(iconEl, SVG_SEARCH);
  const fieldEl = el(doc, 'div', 'oui-cmd__field');
  const textEl = el(doc, 'span', 'oui-cmd__text');
  const caretEl = el(doc, 'span', 'oui-cmd__caret');
  fieldEl.appendChild(textEl);
  fieldEl.appendChild(caretEl);
  barEl.appendChild(iconEl);
  barEl.appendChild(fieldEl);

  if (opts.shortcut !== false) {
    barEl.appendChild(el(doc, 'span', 'oui-cmd__kbd', opts.shortcut || '⌘K'));
  }
  const submitBtnEl = el(doc, 'button', 'oui-cmd__submit', opts.submitLabel || 'Run');
  submitBtnEl.type = 'button';
  barEl.appendChild(submitBtnEl);
  root.appendChild(pulseEl);
  root.appendChild(barEl);

  let listEl = null;
  const itemEls = [];
  if (Array.isArray(opts.items) && opts.items.length > 0) {
    listEl = el(doc, 'div', 'oui-cmd__list');
    opts.items.forEach((item, idx) => {
      const label = typeof item === 'string' ? item : item?.label || '';
      const hint = typeof item === 'object' ? item?.hint || '' : '';
      const row = el(doc, 'div', `oui-cmd__item${idx === 0 ? ' oui-cmd__item--active' : ''}`);
      row.appendChild(el(doc, 'span', '', label));
      if (hint) row.appendChild(el(doc, 'span', 'oui-cmd__kbd', hint));
      listEl.appendChild(row);
      itemEls.push(row);
    });
    root.appendChild(listEl);
  }
  if (opts.parent) opts.parent.appendChild(root);

  const fullText = String(opts.text || '');
  const chars = [...fullText];
  const placeholder = String(opts.placeholder || 'Type a command...');
  const startTime = Number(opts.startTime) || 0;
  const charsPerSec = Math.max(1, Number(opts.charsPerSec) || 24);
  const caretHz = Math.max(0.5, Number(opts.caretHz) || 1.8);
  const submitAt = Number.isFinite(opts.submitAt) ? Number(opts.submitAt) : Infinity;
  const submitDuration = Math.max(0.08, Number(opts.submitDuration) || 0.35);

  const getSubmitProgress = (t = 0) => {
    if (!Number.isFinite(submitAt) || t < submitAt) return 0;
    return clamp((t - submitAt) / submitDuration, 0, 1);
  };

  const setTime = (t = 0) => {
    const time = Math.max(0, Number(t) || 0);
    const typedCount = time <= startTime ? 0 : Math.min(chars.length, Math.floor((time - startTime) * charsPerSec));
    const shown = typedCount > 0 ? chars.slice(0, typedCount).join('') : '';

    if (shown.length > 0) {
      textEl.className = 'oui-cmd__text';
      textEl.textContent = shown;
    } else {
      textEl.className = 'oui-cmd__placeholder';
      textEl.textContent = placeholder;
    }

    const typingActive = time >= startTime && typedCount < chars.length;
    const blinkOn = typingActive || Math.floor(time * caretHz * 2) % 2 === 0;
    const submitP = getSubmitProgress(time);
    caretEl.style.opacity = submitP > 0 ? '0' : blinkOn ? '1' : '0.08';

    // Press scale 0.97 on submit impact + expanding luminous pulse ring.
    const pressCurve = submitP > 0 && submitP < 1 ? Math.sin(Math.PI * clamp(submitP * 2.2, 0, 1)) : 0;
    submitBtnEl.style.transform = pressCurve > 0 ? `scale(${(1 - 0.045 * pressCurve).toFixed(4)})` : '';
    const pulseScale = 1 + smooth5(submitP) * 0.08;
    const pulseOpacity = submitP > 0 && submitP < 1 ? (1 - smooth5(submitP)) * 0.85 : 0;
    pulseEl.style.opacity = pulseOpacity.toFixed(4);
    pulseEl.style.transform = submitP > 0 ? `scale(${pulseScale.toFixed(4)})` : '';

    if (typeof opts.onSubmitMorph === 'function') {
      opts.onSubmitMorph(submitP, root, time);
    }

    return { t: time, typedCount, text: shown, caretVisible: blinkOn && submitP === 0, submitProgress: submitP };
  };

  setTime(0);
  return {
    el: root,
    anchorEl: root,
    inputEl: fieldEl,
    textEl,
    caretEl,
    submitBtnEl,
    pulseEl,
    listEl,
    itemEls,
    getSubmitProgress,
    setTime,
    seek: setTime,
  };
}

/**
 * 3. createCardMorph — metric/feature card that smoothly expands into a full panel.
 */
export function createCardMorph(opts = {}) {
  const doc = getDoc(opts);
  const root = el(doc, 'div', `oui-card${opts.className ? ` ${opts.className}` : ''}`);
  if (opts.id) root.id = opts.id;
  if (opts.palette || opts.typography) applyUiTheme(root, opts.palette, opts.typography);

  const compactEl = el(doc, 'div', 'oui-card__compact');
  if (opts.eyebrow) compactEl.appendChild(el(doc, 'div', 'oui-card__eyebrow', opts.eyebrow));
  compactEl.appendChild(el(doc, 'div', 'oui-card__metric', opts.metric || '99.9%'));
  compactEl.appendChild(el(doc, 'div', 'oui-card__label', opts.label || 'Deterministic output'));

  const panelEl = el(doc, 'div', 'oui-card__panel');
  panelEl.appendChild(el(doc, 'h3', 'oui-card__panel-title', opts.panelTitle || opts.label || 'Details'));
  const panelBody = el(doc, 'div', 'oui-card__panel-body');
  if (opts.panelContent && typeof opts.panelContent !== 'string') panelBody.appendChild(opts.panelContent);
  else panelBody.textContent = String(opts.panelContent || opts.panelBody || '');
  panelEl.appendChild(panelBody);

  root.appendChild(compactEl);
  root.appendChild(panelEl);
  if (opts.parent) opts.parent.appendChild(root);

  const cW = Number(opts.collapsed?.width) || 300;
  const cH = Number(opts.collapsed?.height) || 156;
  const cR = Number(opts.collapsed?.radius) || 16;
  const eW = Number(opts.expanded?.width) || 680;
  const eH = Number(opts.expanded?.height) || 400;
  const eR = Number(opts.expanded?.radius) || 22;
  const startTime = Number(opts.startTime) || 0;
  const duration = Math.max(0.05, Number(opts.duration) || 0.7);

  const setProgress = (rawP = 0) => {
    const p = smooth5(clamp(Number(rawP) || 0, 0, 1));
    const width = lerp(cW, eW, p);
    const height = lerp(cH, eH, p);
    const radius = lerp(cR, eR, p);
    const compactOpacity = clamp(1 - smooth5(p / 0.55), 0, 1);
    const panelOpacity = clamp(smooth5((p - 0.35) / 0.65), 0, 1);

    root.style.width = `${width.toFixed(2)}px`;
    root.style.height = `${height.toFixed(2)}px`;
    root.style.borderRadius = `${radius.toFixed(2)}px`;
    compactEl.style.opacity = compactOpacity.toFixed(4);
    compactEl.style.pointerEvents = p > 0.5 ? 'none' : '';
    panelEl.style.opacity = panelOpacity.toFixed(4);
    panelEl.style.transform = p >= 1 ? '' : `translate(0, ${lerp(14, 0, panelOpacity).toFixed(2)}px)`;
    panelEl.style.pointerEvents = p < 0.5 ? 'none' : '';
    return { progress: p, width, height, radius, compactOpacity, panelOpacity };
  };

  const setTime = (t = 0) => setProgress((Number(t) - startTime) / duration);
  setProgress(0);
  return { el: root, compactEl, panelEl, setProgress, setTime, seek: setTime };
}

const CODE_KEYWORDS = new Set([
  'import', 'export', 'from', 'const', 'let', 'var', 'function', 'return', 'async', 'await',
  'if', 'else', 'for', 'while', 'new', 'true', 'false', 'null', 'def', 'class', 'with',
]);
const TOKEN_RE = /(\/\/.*$|#.*$|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][\w-]*\b(?=\s*\()|\b[A-Za-z_][\w]*\b)/g;

/** Deterministic syntax tokenizer for code & terminal lines (zero external deps). */
export function tokenizeCodeLine(line, language = 'js') {
  const src = String(line ?? '');
  if (language === 'bash' || language === 'terminal') {
    const m = /^(\s*(?:\$|>|onset)\s+)(.*)$/.exec(src);
    if (m) return [{ kind: 'prompt', text: m[1] }, ...tokenizeCodeLine(m[2], 'js')];
  }
  const tokens = [];
  let last = 0;
  TOKEN_RE.lastIndex = 0;
  for (const match of src.matchAll(TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) tokens.push({ kind: 'plain', text: src.slice(last, idx) });
    const raw = match[0];
    let kind = 'plain';
    if (raw.startsWith('//') || raw.startsWith('#')) kind = 'com';
    else if (raw.startsWith("'") || raw.startsWith('"') || raw.startsWith('`')) kind = 'str';
    else if (/^\d/.test(raw)) kind = 'num';
    else if (CODE_KEYWORDS.has(raw)) kind = 'kw';
    else if (src[idx + raw.length] === '(') kind = 'fn';
    tokens.push({ kind, text: raw });
    last = idx + raw.length;
  }
  if (last < src.length) tokens.push({ kind: 'plain', text: src.slice(last) });
  return tokens;
}

/**
 * 4. createCodePane — syntax-highlighted terminal/code block with line focus & deterministic scroll.
 */
export function createCodePane(opts = {}) {
  const doc = getDoc(opts);
  const root = el(doc, 'div', `oui-code${opts.className ? ` ${opts.className}` : ''}`);
  if (opts.id) root.id = opts.id;
  if (opts.width) root.style.width = typeof opts.width === 'number' ? `${opts.width}px` : String(opts.width);
  if (opts.height) root.style.height = typeof opts.height === 'number' ? `${opts.height}px` : String(opts.height);
  if (opts.palette || opts.typography) applyUiTheme(root, opts.palette, opts.typography);

  const headerEl = el(doc, 'div', 'oui-code__header');
  headerEl.appendChild(el(doc, 'span', '', opts.title || 'scene.js'));
  headerEl.appendChild(el(doc, 'span', '', (opts.language || 'js').toUpperCase()));
  root.appendChild(headerEl);

  const viewportEl = el(doc, 'div', 'oui-code__viewport');
  const listEl = el(doc, 'div', 'oui-code__lines');
  const rawLines = Array.isArray(opts.lines) ? opts.lines : String(opts.code || '').split('\n');
  const lineHeight = Math.max(16, Number(opts.lineHeight) || 26);
  const lang = opts.language || 'js';
  const lineEls = [];

  rawLines.forEach((line, idx) => {
    const row = el(doc, 'div', 'oui-code__line');
    row.style.minHeight = `${lineHeight}px`;
    row.style.lineHeight = `${lineHeight}px`;
    row.appendChild(el(doc, 'span', 'oui-code__ln', String(idx + 1)));
    const textWrap = el(doc, 'span', 'oui-code__text');
    for (const tok of tokenizeCodeLine(line, lang)) {
      textWrap.appendChild(
        tok.kind === 'plain' ? doc.createTextNode(tok.text) : el(doc, 'span', `oui-tok-${tok.kind}`, tok.text),
      );
    }
    row.appendChild(textWrap);
    listEl.appendChild(row);
    lineEls.push(row);
  });

  viewportEl.appendChild(listEl);
  root.appendChild(viewportEl);
  if (opts.parent) opts.parent.appendChild(root);

  let activeFocus = Array.isArray(opts.focusLines) ? [...opts.focusLines] : [];
  let currentScrollLine = Math.max(0, Number(opts.scrollLine) || 0);

  const setFocusLines = (lines = []) => {
    activeFocus = Array.isArray(lines) ? [...lines] : [];
    const focusSet = new Set(activeFocus);
    const hasFocus = focusSet.size > 0;
    lineEls.forEach((row, i) => {
      const ln = i + 1;
      row.className = !hasFocus
        ? 'oui-code__line'
        : focusSet.has(ln)
          ? 'oui-code__line oui-code__line--focus'
          : 'oui-code__line oui-code__line--dim';
    });
  };

  const scrollToLine = (lineFloat = 0) => {
    currentScrollLine = Math.max(0, Number(lineFloat) || 0);
    listEl.style.transform = `translate(0, ${(-currentScrollLine * lineHeight).toFixed(2)}px)`;
    return currentScrollLine;
  };

  const keyframes = Array.isArray(opts.focusKeyframes)
    ? [...opts.focusKeyframes].sort((a, b) => (Number(a.t) || 0) - (Number(b.t) || 0))
    : [];

  const setTime = (t = 0) => {
    const time = Math.max(0, Number(t) || 0);
    if (keyframes.length > 0) {
      let idx = 0;
      for (let i = 0; i < keyframes.length; i++) {
        if (time >= (Number(keyframes[i].t) || 0)) idx = i;
      }
      const cur = keyframes[idx];
      const next = keyframes[idx + 1];
      setFocusLines(cur.lines ?? []);
      const curScroll = Number(cur.scrollLine) || 0;
      if (next && Number(next.t) > Number(cur.t)) {
        const p = smooth5((time - Number(cur.t)) / (Number(next.t) - Number(cur.t)));
        scrollToLine(lerp(curScroll, Number(next.scrollLine) || curScroll, p));
      } else {
        scrollToLine(curScroll);
      }
    }
    if (Number.isFinite(opts.revealStart) && Number(opts.linesPerSec) > 0) {
      const shown = Math.max(0, Math.floor((time - opts.revealStart) * opts.linesPerSec));
      lineEls.forEach((row, i) => {
        row.style.visibility = i < shown ? 'visible' : 'hidden';
      });
    }
    return { t: time, focusLines: [...activeFocus], scrollLine: currentScrollLine };
  };

  setFocusLines(activeFocus);
  scrollToLine(currentScrollLine);
  return { el: root, headerEl, viewportEl, listEl, lineEls, setFocusLines, scrollToLine, setTime, seek: setTime };
}

/**
 * 5. createCarryCursor — vector pointer + deterministic trailing luminous halo + spring press feedback.
 */
export function createCarryCursor(opts = {}) {
  const doc = getDoc(opts);
  const layer = el(doc, 'div', `oui-cursor-layer${opts.className ? ` ${opts.className}` : ''}`);
  if (opts.id) layer.id = opts.id;
  if (opts.palette) applyUiTheme(layer, opts.palette);

  const trailCount = clamp(Math.round(Number(opts.trailCount) || 5), 0, 12);
  const trailStepSec = Math.max(0.01, Number(opts.trailStepSec) || 0.032);
  const clickDuration = Math.max(0.08, Number(opts.clickDuration) || 0.32);
  const trailEls = [];
  for (let i = 0; i < trailCount; i++) {
    const size = Math.round(lerp(22, 8, i / Math.max(1, trailCount - 1)));
    const dot = el(doc, 'div', 'oui-cursor__trail');
    dot.style.width = `${size}px`;
    dot.style.height = `${size}px`;
    dot.style.marginLeft = `${(-size / 2).toFixed(1)}px`;
    dot.style.marginTop = `${(-size / 2).toFixed(1)}px`;
    layer.appendChild(dot);
    trailEls.push(dot);
  }

  const haloEl = el(doc, 'div', 'oui-cursor__halo');
  const rippleEl = el(doc, 'div', 'oui-cursor__ripple');
  const pointerEl = el(doc, 'div', 'oui-cursor__pointer');
  setHtml(pointerEl, SVG_CURSOR);
  layer.appendChild(haloEl);
  layer.appendChild(rippleEl);
  layer.appendChild(pointerEl);
  if (opts.parent) opts.parent.appendChild(layer);

  const wps = (Array.isArray(opts.waypoints) && opts.waypoints.length > 0
    ? opts.waypoints
    : [{ t: 0, x: 0, y: 0 }]
  )
    .map((w) => ({
      t: Math.max(0, Number(w.t) || 0),
      x: Number(w.x) || 0,
      y: Number(w.y) || 0,
      holdSec: Math.max(0, Number(w.holdSec) || 0),
      click: Boolean(w.click),
    }))
    .sort((a, b) => a.t - b.t);

  const clickTimes = wps.filter((w) => w.click).map((w) => w.t);

  const posAt = (t) => {
    if (t <= wps[0].t + wps[0].holdSec) return { x: wps[0].x, y: wps[0].y };
    const last = wps[wps.length - 1];
    if (t >= last.t) return { x: last.x, y: last.y };
    for (let i = 0; i < wps.length - 1; i++) {
      const a = wps[i];
      const b = wps[i + 1];
      if (t >= a.t && t < b.t) {
        const holdEnd = Math.min(b.t, a.t + a.holdSec);
        if (t <= holdEnd) return { x: a.x, y: a.y };
        const p = smooth5((t - holdEnd) / Math.max(1e-5, b.t - holdEnd));
        // Gentle arc lift perpendicular to chord so cursor travel feels organic.
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const arc = Math.sin(Math.PI * p) * Math.min(36, Math.hypot(dx, dy) * 0.08);
        return { x: lerp(a.x, b.x, p), y: lerp(a.y, b.y, p) - arc };
      }
    }
    return { x: last.x, y: last.y };
  };

  const evaluate = (t = 0) => {
    const time = Math.max(0, Number(t) || 0);
    const pos = posAt(time);
    let pressScale = 1;
    let rippleProgress = 0;
    let rippleOpacity = 0;
    for (const ct of clickTimes) {
      const dt = time - ct;
      if (dt >= 0 && dt <= clickDuration) {
        const u = dt / clickDuration;
        // Spring press dip (scale down to 0.86 then snap back cleanly).
        const press = Math.exp(-u * 6.5) * Math.sin(u * Math.PI * 1.8);
        pressScale = Math.min(pressScale, 1 - 0.18 * Math.max(0, press));
        rippleProgress = Math.max(rippleProgress, smooth5(u));
        rippleOpacity = Math.max(rippleOpacity, (1 - smooth5(u)) * 0.9);
      }
    }
    const trail = trailEls.map((_, i) => {
      const pt = posAt(Math.max(0, time - (i + 1) * trailStepSec));
      const dist = Math.hypot(pos.x - pt.x, pos.y - pt.y);
      return { x: pt.x, y: pt.y, opacity: dist < 1 ? 0 : lerp(0.45, 0.08, i / Math.max(1, trailCount - 1)) };
    });
    return { t: time, x: pos.x, y: pos.y, pressScale, rippleProgress, rippleOpacity, trail };
  };

  const setTime = (t = 0) => {
    const s = evaluate(t);
    pointerEl.style.transform = `translate(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px) scale(${s.pressScale.toFixed(4)})`;
    haloEl.style.transform = `translate(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px) scale(${(1 + s.rippleProgress * 0.25).toFixed(4)})`;
    rippleEl.style.transform = `translate(${s.x.toFixed(2)}px, ${s.y.toFixed(2)}px) scale(${lerp(0.28, 1.45, s.rippleProgress).toFixed(4)})`;
    rippleEl.style.opacity = s.rippleOpacity.toFixed(4);
    s.trail.forEach((tp, i) => {
      trailEls[i].style.transform = `translate(${tp.x.toFixed(2)}px, ${tp.y.toFixed(2)}px)`;
      trailEls[i].style.opacity = tp.opacity.toFixed(4);
    });
    return s;
  };

  setTime(0);
  return {
    el: layer,
    pointerEl,
    haloEl,
    trailEls,
    rippleEl,
    evaluate,
    getClickTimestamps: () => [...clickTimes],
    setTime,
    seek: setTime,
  };
}
