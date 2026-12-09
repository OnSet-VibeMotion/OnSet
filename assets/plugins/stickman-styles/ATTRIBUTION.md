# Attribution & License

This built-in style plugin (`stickman-styles`) ships six original, 100% offline deterministic stickman & minimalist hand-drawn animation styles running natively on OnSet's browser Canvas2D + HyperFrames engine:

1. **OnSet Deterministic Stickman Runtime & Templates (`stickman-styles`)**
   - Author: OnSet Contributors
   - License: MIT License (see `LICENSE`)
   - Runtime modules (`stickman/`):
     - `stickman/onset-stickman-kit.js` (unified ESM barrel)
     - `stickman/stickman-handdrawn.js` (seeded PRNG, 8/10fps hand-drawn line boil, wobbly primitives & `strokeSchedule` progressive drawing)
     - `stickman/stickman-rig.js` (`classic-stick` / `round-chibi` articulated rigs, 12 deterministic actions, 7 expressions, props, headgear & speech bubbles)
     - `stickman/stickman-stage.js` (16:9 / 9:16 safe-area layout, paper/chalkboard/warm-pastel/CRT/drama-stage layers, explainer board, pen nib & HyperFrames `hf-seek` host binding)
   - Templates (`stickman/`):
     - `template-minimal-handdrawn.html`
     - `template-colorful-handdrawn.html`
     - `template-retro-tv-crt.html`
     - `template-survival-drama.html`
     - `template-character-explainer.html`
     - `template-live-sketch.html`
   - Zero Native / External Dependencies: No `@napi-rs/canvas`, no `sharp`, no Python render scripts, no external CDN fonts or remote assets, and zero `Math.random()`.

2. **MIT Open-Source Inspiration & Reference**
   - Design taxonomy, dual-aspect safe-zone choreography, hand-drawn boil aesthetics, and the six curated archetypes (minimal hand-drawn, colorful story, retro CRT mystery, survival drama, split character explainer, and live progressive sketch) are inspired by the MIT-licensed open-source project [`kaomei/stickman-video-director`](https://github.com/kaomei/stickman-video-director).
   - Full third-party license text and scope notes are included in `THIRD_PARTY_NOTICES.md`.
