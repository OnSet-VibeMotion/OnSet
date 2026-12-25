// papercraft / paper-transitions.js
// Six filmed paper transitions and their quiet, event-aligned sound cues. Engine-free and deterministic.

const definitions = [
  ['nested-folds', 1.6, 'paper-fold', 0.18, 'Open the outer card before its nested crease; keep both hinges readable.'],
  ['match-cut', 1.0, 'paper-tap', 0.5, 'Hold shape, scale and screen position across the cut; one soft tap joins the worlds.'],
  ['bridge-opening', 2.4, 'paper-creak', 0.16, 'Clear the rail before the train arrives and settle both bridge leaves together.'],
  ['telescoping-layers', 1.8, 'paper-rise', 0.14, 'Reveal depth from back to front, with a small delay between neighbouring layers.'],
  ['carried-scenery', 2.0, 'paper-slide', 0.2, 'Let the carrier remain visible while the old flat leaves and the new flat arrives.'],
  ['camera-pass-through', 2.2, 'paper-flap', 0.36, 'Open a real aperture before the lens crosses it; never pass through opaque card.'],
];

function freezeDefinition([id, duration, sound, at, guidance]) {
  return Object.freeze({
    id,
    duration,
    guidance,
    soundCue: Object.freeze({ sound, at: +(at * duration).toFixed(4), gain: 0.32, spacing: 0.5 }),
  });
}

/** Gallery order is stable for manifests, reviews and deterministic capture manifests. */
export const PAPER_FILM_TRANSITIONS = Object.freeze(definitions.map(freezeDefinition));
export const PAPER_TRANSITION_NAMES = Object.freeze(PAPER_FILM_TRANSITIONS.map((item) => item.id));
export const PAPER_GALLERY_GUIDANCE = Object.freeze({
  transitions: PAPER_FILM_TRANSITIONS,
  sightlines: 'Check the named eye or prop after parent transforms, before rendering the frame.',
  loopSeam: 'Compare the final frame with frame zero, including pose, camera and effect state.',
});

const ease = (value) => {
  const x = Math.max(0, Math.min(1, value));
  return x * x * x * (x * (x * 6 - 15) + 10);
};

function poseFor(id, p) {
  if (id === 'nested-folds') return { outer: ease(p / 0.72), inner: ease((p - 0.28) / 0.72) };
  if (id === 'match-cut') return { cut: p >= 0.5 ? 1 : 0, outgoing: p < 0.5 ? 1 : 0, incoming: p >= 0.5 ? 1 : 0 };
  if (id === 'bridge-opening') return { left: ease(p), right: ease(p), clearance: ease((p - 0.15) / 0.65) };
  if (id === 'telescoping-layers') return { layers: [0, 1, 2, 3].map((i) => ease((p - i * 0.12) / 0.64)) };
  if (id === 'carried-scenery') return { outgoing: 1 - ease(p / 0.8), incoming: ease((p - 0.2) / 0.8), carrier: Math.sin(Math.PI * p) };
  return { aperture: ease(p / 0.62), camera: ease((p - 0.38) / 0.62) };
}

/**
 * Resolve one gallery transition. `sample(t)` returns normalized, engine-neutral channels in [0, 1].
 * The sound cue is metadata only: OnSet's audio pipeline renders it at the event time, never from a wall clock.
 */
export function createPaperTransition(id, { duration } = {}) {
  const definition = PAPER_FILM_TRANSITIONS.find((item) => item.id === id);
  if (!definition) throw new Error(`Unknown papercraft transition: ${id}`);
  const length = duration == null ? definition.duration : Math.max(0.1, Number(duration) || definition.duration);
  const soundCue = Object.freeze({ ...definition.soundCue, at: +(definition.soundCue.at * length / definition.duration).toFixed(4) });
  return Object.freeze({
    ...definition,
    duration: length,
    guidance: definition.guidance,
    soundCue,
    soundCues: Object.freeze([soundCue]),
    sample: (time) => poseFor(id, ease(time / length)),
  });
}

export function getPaperTransition(id) {
  return createPaperTransition(id);
}
