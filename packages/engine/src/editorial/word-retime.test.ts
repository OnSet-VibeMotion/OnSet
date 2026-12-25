import { describe, expect, it } from 'vitest';
import { parseSrtWords } from './word-align';
import { retimeWordAnchors } from './word-retime';

const words = [
  { text: 'Now', startSec: 0.2, endSec: 0.5 },
  { text: 'we', startSec: 0.5, endSec: 0.7 },
  { text: 'build', startSec: 1.1, endSec: 1.5 },
  { text: 'faster', startSec: 1.5, endSec: 2 },
  { text: 'Now', startSec: 3, endSec: 3.3 },
  { text: 'ship', startSec: 3.4, endSec: 4 },
];

describe('word-anchored retiming', () => {
  it('solves phrase, occurrence, offset, beat, and fallback anchors deterministically', () => {
    const result = retimeWordAnchors(
      [
        { id: 'intro', anchorText: 'Now', offsetSec: -0.1, fallbackSec: 0 },
        { id: 'build', anchorText: 'we build', offsetSec: 0.05, fallbackSec: 0.8 },
        { id: 'repeat', anchorText: 'Now', occurrence: 2, fallbackSec: 2.5 },
        { id: 'missing', anchorText: 'not spoken', fallbackSec: 3.8 },
      ],
      words,
    );
    expect(result.valid).toBe(true);
    expect(result.matchedCount).toBe(3);
    expect(result.fallbackCount).toBe(1);
    expect(result.cues).toEqual([
      { id: 'intro', startSec: 0.1, endSec: 0.55 },
      { id: 'build', startSec: 0.55, endSec: 3 },
      { id: 'repeat', startSec: 3, endSec: 3.8 },
      { id: 'missing', startSec: 3.8, endSec: 4 },
    ]);
    expect(result.issues).toEqual([]);
    expect(result.anchors[3]).toMatchObject({ matched: false, source: 'fallback' });
  });

  it('uses zero-based beat indices and explicit phrase ends', () => {
    const result = retimeWordAnchors(
      [{ id: 'beat-shot', beatIndex: 2, fallbackSec: 1, endAnchorText: 'Now ship', endOccurrence: 1 }],
      words,
      { beats: [0, 0.75, 1.25, 3.5] },
    );
    expect(result.anchors[0]).toMatchObject({ startSec: 1.25, endSec: 4, source: 'beat' });
    expect(result.valid).toBe(true);
  });

  it('reports non-monotonic fallbacks without silently sorting cues', () => {
    const result = retimeWordAnchors(
      [
        { id: 'a', anchorText: 'build', fallbackSec: 1 },
        { id: 'b', anchorText: 'missing', fallbackSec: 0.5 },
      ],
      words,
    );
    expect(result.monotonic).toBe(false);
    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain('non-monotonic');
    expect(result.anchors.map((anchor) => anchor.id)).toEqual(['a', 'b']);
  });

  it('parses JSON timings and allocates SRT cue timing across words', () => {
    const parsed = parseSrtWords(
      '1\n00:00:01,000 --> 00:00:02,000\nNow build\n\n2\n00:00:03,000 --> 00:00:04,000\n快\n',
    );
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual({ text: 'Now', startSec: 1, endSec: 1.375 });
    expect(parsed[1]).toEqual({ text: 'build', startSec: 1.375, endSec: 2 });
    const result = retimeWordAnchors([{ id: 'srt', anchorText: 'Now build', fallbackSec: 0 }], parsed);
    expect(result.cues[0]).toEqual({ id: 'srt', startSec: 1, endSec: 2 });
    expect(parseSrtWords('1\n00:00:00,000 --> 00:00:01,000\nHello\n')).toEqual([
      { text: 'Hello', startSec: 0, endSec: 1 },
    ]);
  });
});
