# Dotta hi-bit styles

Three original clean-room, offline Three.js templates for small mechanical stories.

| Template | Style id | Visual mechanism |
|---|---|---|
| `templates/template-mechanical-pixel.html` | `hibit-mechanical-pixel` | hard-surface toy, visible edge lines, 12 fps stepped articulation |
| `templates/template-disassembly-cel.html` | `hibit-disassembly-cel` | cel-colored product parts, reversible exploded layout |
| `templates/template-lowpoly-prop.html` | `hibit-lowpoly-prop` | faceted prop, polygon plinth, restrained orbit and bob |

All templates use the shared `three` import-map entry and local `motion.mjs`. There are no remote textures, fonts, models, CDN calls, random seeds, wall-clock animation, or extra Three.js copies. Replace the title and caption in the selected template; call `actor.tick(timeSeconds)` from the host's deterministic render clock. The plugin is an asset-only built-in station and does not register engine operations.

See `ATTRIBUTION.md`, `THIRD_PARTY_NOTICES.md`, and `LICENSE` for clean-room boundaries and licensing.
