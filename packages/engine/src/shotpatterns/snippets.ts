/**
 * Deterministic offline HTML/SVG/Canvas2D/Three.js blueprint snippet builders for
 * OnSet's Shot Pattern Catalog.
 *
 * Every emitted snippet:
 * - Reads canvas geometry (`width_px`, `height_px`), `fps`, `frames`, safe areas, and `look` palette
 *   from `window.ONSET_SCENE` via `SceneKit`.
 * - Is 100% deterministic `render(frame)` with zero `Math.random()`, zero wall-clock APIs,
 *   zero `requestAnimationFrame` / `setInterval`, zero `repeat: -1`, and zero remote fonts/URLs.
 * - Wires host seek paths cleanly: binds `SceneKit.attach(tl, render)` + `window.__timelines` when GSAP
 *   is present, registers a deterministic fallback timeline on `window.__timelines`, and routes
 *   `hf-seek` events through `window.__timelines[id].seek(sec, false)` so saved scene edits
 *   (which wrap timeline methods) remain applied after every seek.
 */

export interface SnippetSpec {
  readonly patternId: string;
  readonly stageMarkup: string;
  readonly motionImport?: string;
  readonly initCode: string;
  readonly renderCode: string;
}

/**
 * Build a concise, valid, offline deterministic HTML/JS blueprint snippet for OnSet.
 * Works directly with `onset-scene.js`, `scene-kit.js`, and optional `motion-kit` ESM modules.
 */
export function buildDeterministicSnippet(spec: SnippetSpec): string {
  const importLine = spec.motionImport ? `  ${spec.motionImport}\n` : '';
  const idLit = JSON.stringify(spec.patternId);
  return [
    `<div id="root" data-composition-id="${spec.patternId}" style="position:relative;width:100%;height:100%;overflow:hidden;">`,
    `  ${spec.stageMarkup}`,
    `</div>`,
    `<script src="onset-scene.js"></script>`,
    `<script src="scene-kit.js"></script>`,
    `<script type="module">`,
    ...(importLine ? [importLine.trimEnd()] : []),
    `  const K = window.SceneKit;`,
    `  const S = K.scene();`,
    `  const safe = K.safeRect('main_content');`,
    `  const look = S.look || { background: '#0F172A', surface: '#1E293B', ink: '#F8FAFC', accent: '#38BDF8', accent_2: '#F59E0B' };`,
    `  const maxFrame = Math.max(0, S.frames - 1);`,
    `  const fps = S.fps || 30;`,
    `  ${spec.initCode}`,
    `  function render(frame) {`,
    `    const clamped = K.clamp(Math.round(frame), 0, maxFrame);`,
    `    const t = K.progress(clamped, 0, Math.max(1, maxFrame));`,
    `    ${spec.renderCode}`,
    `  }`,
    `  const seekSec = (sec) => render(K.frameOf(Number(sec) || 0));`,
    `  window.__timelines = window.__timelines || {};`,
    `  if (window.gsap && typeof window.gsap.timeline === 'function') {`,
    `    const tl = window.gsap.timeline({ paused: true });`,
    `    K.attach(tl, render);`,
    `    window.__timelines[${idLit}] = tl;`,
    `  } else {`,
    `    let curSec = 0;`,
    `    window.__timelines[${idLit}] = {`,
    `      pause(sec) { if (sec !== undefined) this.seek(sec); },`,
    `      seek(sec) { curSec = Number(sec) || 0; seekSec(curSec); },`,
    `      time(sec) { if (sec !== undefined) this.seek(sec); return curSec; },`,
    `      progress(p) { if (p !== undefined) this.seek((Number(p) || 0) * (maxFrame / fps)); return maxFrame > 0 ? (curSec * fps) / maxFrame : 0; },`,
    `    };`,
    `    render(0);`,
    `  }`,
    `  window.addEventListener('hf-seek', (e) => {`,
    `    const d = (e && e.detail) || {};`,
    `    const sec = Number.isFinite(d.frame) ? d.frame / fps : Number(d.time) || 0;`,
    `    const activeTl = window.__timelines && window.__timelines[${idLit}];`,
    `    if (activeTl && typeof activeTl.seek === 'function') activeTl.seek(sec, false);`,
    `    else render(K.frameOf(sec));`,
    `  });`,
    `</script>`,
  ].join('\n');
}
