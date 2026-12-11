/**
 * Deterministic offline HTML/SVG/Canvas2D/Three.js blueprint snippet builders for
 * OnSet's Shot Pattern Catalog.
 *
 * Every emitted snippet:
 * - Reads canvas geometry, fps, frames, safe areas, and look palette from `window.ONSET_SCENE` via `SceneKit`.
 * - Is 100% deterministic `render(frame)` with zero `Math.random()`, zero wall-clock APIs,
 *   zero `requestAnimationFrame` / `setInterval`, zero `repeat: -1`, and zero remote fonts/URLs.
 * - Uses only local offline scripts (`onset-scene.js`, `scene-kit.js`, and optional `motion-kit` ESM imports).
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
    `  ${spec.initCode}`,
    `  function render(frame) {`,
    `    const t = K.progress(frame, 0, Math.max(1, S.frames - 1));`,
    `    ${spec.renderCode}`,
    `  }`,
    `  window.__onsetPatternRender = render;`,
    `  render(0);`,
    `</script>`,
  ].join('\n');
}
