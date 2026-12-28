import { describe, expect, it } from 'vitest';
import { validateMonotonicReadings } from './readings';

describe('editorial monotonic readings validator', () => {
  it('accepts monotonic up readings and flags cross-shot and intra-shot reversals', () => {
    const good = validateMonotonicReadings({
      runs: [{ name: 'clock', order: 'up', unit: 's' }],
      shots: [
        { id: 's1', startSec: 0, readings: [{ run: 'clock', from: 10, to: 15 }] },
        { id: 's2', startSec: 5, readings: [{ run: 'clock', from: 15, to: 22 }] },
      ],
    });
    expect(good.pass).toBe(true);
    expect(good.hasReadings).toBe(true);
    expect(good.violations).toEqual([]);

    const bad = validateMonotonicReadings({
      runs: [{ name: 'clock', order: 'up', unit: 's' }],
      shots: [
        { id: 's1', startSec: 0, readings: [{ run: 'clock', from: 20, to: 18 }] },
        { id: 's2', startSec: 4, readings: [{ run: 'clock', from: 15, to: 25 }] },
      ],
    });
    expect(bad.pass).toBe(false);
    expect(bad.violations).toHaveLength(2);
    expect(bad.violations[0]).toMatchObject({
      kind: 'reading_back',
      scope: 'intra-shot',
      shotId: 's1',
      previousValue: 20,
      currentValue: 18,
    });
    expect(bad.violations[1]).toMatchObject({
      kind: 'reading_back',
      scope: 'cross-shot',
      previousShotId: 's1',
      shotId: 's2',
      previousValue: 18,
      currentValue: 15,
    });
  });

  it('supports down and any orders plus inferred direction', () => {
    const downBad = validateMonotonicReadings({
      runs: [{ name: 'water level', order: 'down', unit: 'cm' }],
      shots: [
        { id: 'a', readings: [{ run: 'water level', from: 100, to: 80 }] },
        { id: 'b', readings: [{ run: 'water level', from: 90, to: 60 }] },
      ],
    });
    expect(downBad.pass).toBe(false);
    expect(downBad.violations[0]).toMatchObject({
      kind: 'reading_back',
      run: 'water level',
      order: 'down',
      previousShotId: 'a',
      shotId: 'b',
    });

    const free = validateMonotonicReadings({
      runs: [{ name: 'rpm', order: 'any' }],
      shots: [
        { id: 'a', readings: [{ run: 'rpm', from: 1000, to: 3000 }] },
        { id: 'b', readings: [{ run: 'rpm', from: 500, to: 4000 }] },
      ],
    });
    expect(free.pass).toBe(true);

    const inferred = validateMonotonicReadings({
      shots: [
        { id: 'a', readings: { progress: { from: 0, to: 40 } } },
        { id: 'b', readings: { progress: { from: 30, to: 70 } } },
      ],
    });
    expect(inferred.pass).toBe(false);
    expect(inferred.violations[0]?.order).toBe('up');
  });

  it('honors slack tolerance, single-use resets, and timeline startSec ordering', () => {
    const slacked = validateMonotonicReadings({
      runs: [{ name: 'temp', order: 'down', slack: 0.5 }],
      shots: [
        { id: 'a', startSec: 0, readings: [{ run: 'temp', from: 90, to: 80 }] },
        { id: 'b', startSec: 2, readings: [{ run: 'temp', from: 80.4, to: 70 }] },
        { id: 'c', startSec: 4, readings: [{ run: 'temp', from: 71.0, to: 60 }] },
      ],
    });
    expect(slacked.violations).toHaveLength(1);
    expect(slacked.violations[0]?.shotId).toBe('c');

    const reset = validateMonotonicReadings({
      runs: [{ name: 'counter', order: 'up', resets: ['r1'] }],
      shots: [
        { id: 's1', startSec: 0, readings: [{ run: 'counter', from: 1, to: 10 }] },
        { id: 'r1', startSec: 2, readings: [{ run: 'counter', from: 0, to: 5 }] },
        { id: 's2', startSec: 4, readings: [{ run: 'counter', from: 2, to: 8 }] },
      ],
    });
    expect(reset.violations).toHaveLength(1);
    expect(reset.violations[0]?.shotId).toBe('s2');

    const unsorted = validateMonotonicReadings({
      runs: [{ name: 'timer', order: 'up' }],
      shots: [
        { id: 'late', startSec: 10, readings: [{ run: 'timer', from: 50, to: 60 }] },
        { id: 'early', startSec: 0, readings: [{ run: 'timer', from: 10, to: 20 }] },
      ],
    });
    expect(unsorted.pass).toBe(true);
  });

  it('records notes for malformed readings without throwing', () => {
    const res = validateMonotonicReadings({
      runs: [{ name: 'bad', order: 'sideways' }],
      shots: [{ id: 's1', readings: [{ run: 'clock', from: 'nope' }] }],
    });
    expect(res.pass).toBe(true);
    expect(res.hasReadings).toBe(false);
    expect(res.notes).toHaveLength(2);
  });
});
