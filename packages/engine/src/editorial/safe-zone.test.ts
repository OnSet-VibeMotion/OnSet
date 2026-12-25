import { describe, expect, it } from 'vitest';
import { checkPlatformSafeZones } from './safe-zone';

describe('9:16 platform safe zones', () => {
  it('accepts normalized boxes inside the conservative safe rectangle', () => {
    const result = checkPlatformSafeZones({
      platform: 'reels',
      width: 1080,
      height: 1920,
      boxes: [
        { id: 'title', kind: 'title', x: 0.08, y: 0.2, width: 0.55, height: 0.12 },
        { id: 'caption', kind: 'caption', x: 0.08, y: 0.58, width: 0.55, height: 0.1 },
      ],
    });
    expect(result.pass).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.safeRect).toEqual({ x: 0, y: 230.4, width: 885.6, height: 1228.8 });
  });

  it('detects top, right-action, bottom, and canvas violations for pixel boxes', () => {
    const result = checkPlatformSafeZones(
      [
        { id: 'top', kind: 'title', x: 20, y: 20, width: 300, height: 80, normalized: false },
        { id: 'side', kind: 'graphic', x: 900, y: 800, width: 150, height: 200, normalized: false },
        { id: 'cta', kind: 'cta', x: 100, y: 1650, width: 400, height: 100, normalized: false },
        { id: 'outside', kind: 'caption', x: -20, y: 500, width: 100, height: 50, normalized: false },
      ],
      { platform: 'tiktok', width: 1080, height: 1920, normalized: false },
    );
    expect(result.pass).toBe(false);
    expect(result.violations.map((v) => `${v.boxId}:${v.zone}`)).toEqual([
      'top:top-status-nav',
      'side:right-actions',
      'cta:bottom-author-caption-music',
      'outside:canvas',
    ]);
  });

  it('uses the worst-case union for all platforms and auto-detects normalized geometry', () => {
    const all = checkPlatformSafeZones([{ id: 'action', kind: 'cta', x: 0.805, y: 0.4, width: 0.01, height: 0.1 }], {
      platform: 'all',
    });
    const reels = checkPlatformSafeZones([{ id: 'action', kind: 'cta', x: 0.805, y: 0.4, width: 0.01, height: 0.1 }], {
      platform: 'reels',
    });
    expect(all.pass).toBe(false);
    expect(reels.pass, JSON.stringify(reels)).toBe(true);
    expect(all.safeRect.width).toBe(864);
    expect(all.safeRect.y).toBe(230.4);
  });

  it('rejects non-9:16 canvases and malformed boxes', () => {
    expect(() => checkPlatformSafeZones({ boxes: [], width: 1920, height: 1080 })).toThrow(/9:16/);
    expect(() =>
      checkPlatformSafeZones({ boxes: [{ id: 'bad', kind: 'title', x: 0, y: 0, width: 0, height: 1 }] }),
    ).toThrow(/invalid geometry/);
  });
});
