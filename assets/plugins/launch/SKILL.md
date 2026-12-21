---
name: onset-launch-onetake
description: OnSet Launch track guide for One-Take Continuous Stage Mode (`one_take`) and Crisp HTML UI Rebuild Kit (`onetake-camera.js` + `ui-kit.js` + `ui-kit.css`), alongside standard multi-shot Product Hypercut mode (`hypercut`).
---

# OnSet Launch Track: One-Take Continuous Stage Mode & Crisp HTML UI Rebuild Kit

OnSet's built-in `launch` track supports two production modes in `launch.yaml` (`production_mode`):

1. **`hypercut` (default)**: Multi-shot 5-act Product Hypercut (`storyboard.json` + `launch_cues`).
2. **`one_take`**: Single unbroken continuous stage where one deterministic camera glides, zooms from wide overview down to `10x+` UI close-ups, and morphs carry-anchors from beat to beat without hard cuts.

## 1. One-Take Carry Beat-Sheet Contract (`production/launch/onetake-beats.json`)

Before scripting or rendering in `one_take` mode, validate and save `production/launch/onetake-beats.json` via `launch_onetake_set` (or `onset launch onetake set --beats-json @onetake-beats.json --sync-storyboard --json`). The engine strictly enforces four craft rules:

1. **Three Distinct Single-Sentence Concepts (`concepts` + `selected_concept_id`)**:
   - Propose **exactly 3** distinct, single-sentence visual concepts (no multi-sentence paragraphs, no near-duplicates) and commit to 1 via `selected_concept_id` before writing beats.
2. **Rhythmic Duration Variance (`CV >= 0.25`)**:
   - Beat durations must achieve a coefficient of variation `CV = stddev / mean >= 0.25`. Mix crisp rapid-motion beats (e.g. `1.2s–1.8s`) with deliberate hero showcase & CTA rest beats (e.g. `3.5s–5.0s`) so the film never reads like equal-length slides.
3. **Explicit `carry_anchor` (`carryAnchor`) at Every Beat Boundary**:
   - Every beat `0 .. N-2` must name the specific UI or visual element that survives and transforms into the next beat (e.g. `command-bar` → `app-window`, `metric-card` → `code-pane`). Placeholders (`none`, `cut`, `fade`, `tbd`) are rejected.
4. **Intentional `hold_ms` (`holdMs`) Rest Beats**:
   - Every beat declares `hold_ms` (`0` to `85%` of beat duration). Include at least 2 intentional rest beats (`hold_ms >= 200ms`, recommended `>= 500ms` on the closing CTA lockup) where handheld micro-drift settles to exact zero for razor-sharp readability.

## 2. Deterministic Continuous Camera Rig (`./vendor/onset-fx/onetake-camera.js`)

When `launch.yaml` sets `production_mode: one_take`, `onetake-beats.json` exists, or a scene's `prompt.md` / `motion_effects` requests `onetake-camera` / `ui-kit`, OnSet mounts `./vendor/onset-fx/{onetake-camera.js,ui-kit.js,ui-kit.css}` on demand (zero Three.js overhead).

```js
import { createOneTakeCamera } from './vendor/onset-fx/onetake-camera.js';

const cam = createOneTakeCamera(viewportEl, worldEl, {
  viewportWidth: 1920,
  viewportHeight: 1080,
  spring: 0.14,
  drift: { amplitudePx: 5, amplitudeDeg: 0.25, frequency: 0.65, seed: 4099 },
});

const codePose = cam.focusRect(codePaneEl, 72); // supports 10x+ crisp UI close-up
cam.setKeyframes([
  { t: 0.0, x: 960, y: 540, zoom: 1.0, holdSec: 0.3 },
  { t: 1.4, x: 960, y: 540, zoom: 1.35, holdSec: 0.25 },
  { t: 2.5, ...codePose, holdSec: 0.4 },
  { t: 3.6, x: 960, y: 540, zoom: 0.92, holdSec: 0.6 },
]);
cam.impulse(2.85, 1.0, 9); // recoil synced to cursor click / beat hit

// Pure deterministic seek(t) — identical output for any out-of-order timestamp
cam.seek(t);
cam.morphAnchor(commandBar.anchorEl, appWindow.el, morphProgress);
```

- **100% deterministic**: Zero `Math.random()`, zero `Date.now()` / `performance.now()`, zero `requestAnimationFrame`.
- **Log-space optical zoom** & **$C^1$ Hermite tangents** keep 1x → 10x+ zooms smooth and velocity-continuous across hold boundaries.
- **Dead-still hold rests**: Perlin + harmonic handheld micro-drift smoothly ramps to exact `0` inside every keyframe `holdSec` window.

## 3. Crisp HTML UI Rebuild Kit (`./vendor/onset-fx/ui-kit.js` & `ui-kit.css`)

Instead of scaling blurry screen recordings, rebuild verified product interfaces cleanly in high-DPI HTML/CSS/SVG using your verified `launch-brief.json` palette (`applyUiTheme`):

- `createAppWindow({ variant: 'macos' | 'web' | 'mobile', title, url, sidebarItems, palette })` — glass chrome with crisp inline SVG icons and responsive 16:9 / 9:16 layout.
- `createCommandBar({ text, startTime, charsPerSec, submitAt, items, onSubmitMorph })` — deterministic character typing, periodic blinking caret, and submit-pulse morph hook (`anchorEl` plugs straight into `cam.morphAnchor`).
- `createCardMorph({ eyebrow, metric, label, panelTitle, panelBody, collapsed, expanded, startTime, duration })` — metric/feature card that smoothly expands into a full panel.
- `createCodePane({ title, language, lines, focusLines, focusKeyframes, revealStart, linesPerSec })` — zero-dependency syntax-highlighted code/terminal pane with line dimming and deterministic scroll.
- `createCarryCursor({ waypoints: [{ t, x, y, click, holdSec }] })` — vector SVG pointer with stateless multi-tap luminous halo trail, spring press (`scale(0.86)`), click ripple, and `getClickTimestamps()` for syncing with `cam.impulse(tHit, ...)`.

## 4. Quick CLI Commands

```bash
onset init promo --delivery launch --canvas landscape-16x9 --skip-hyperframes --json
onset launch init --project-root promo --production-mode one_take --audio-mode music_sfx --duration-seconds 22 --json
onset launch onetake set --project-root promo --beats-json @onetake-beats.json --sync-storyboard --json
onset launch onetake validate --project-root promo --json
```
