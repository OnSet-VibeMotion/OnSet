import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compareShotFingerprints,
  computeShotFingerprint,
  DefaultFingerprintRelativePath,
  loadBaselineFingerprint,
  loadShotFingerprint,
  quantizeFloat,
  saveShotFingerprint,
} from './fingerprint';

const temps: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-argus-fp-'));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeSamples(values: number[]) {
  return {
    frames: values.map((x, frame) => ({
      frame,
      timeSec: frame / 30,
      pos: [x, 0, -0],
    })),
  };
}

describe('computeShotFingerprint & cross-platform determinism', () => {
  it('quantizes floats to 1e-5 and normalizes -0 to +0', () => {
    expect(quantizeFloat(1.0000000000000002)).toBe(1);
    expect(quantizeFloat(0.30000000000000004)).toBe(0.3);
    expect(Object.is(quantizeFloat(-1e-9), -0)).toBe(false);
    expect(quantizeFloat(-1e-9)).toBe(0);
    expect(quantizeFloat(1.00002)).toBe(1.00002);
  });

  it('produces identical hashes across CRLF vs LF, JSON key order, sub-1e-5 float noise, and ignored dirs', () => {
    const macDir = tempDir();
    const winDir = tempDir();

    fs.mkdirSync(path.join(macDir, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(winDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(macDir, 'index.html'), '<html>\n  <body>hello</body>\n</html>\n');
    fs.writeFileSync(path.join(winDir, 'index.html'), '<html>\r\n  <body>hello</body>\r\n</html>\r\n');
    fs.writeFileSync(path.join(macDir, 'sub', 'shot.js'), 'const a = 1;\nexport default a;\n');
    fs.writeFileSync(path.join(winDir, 'sub', 'shot.js'), 'const a = 1;\r\nexport default a;\r\n');

    fs.writeFileSync(
      path.join(macDir, 'state-samples.json'),
      JSON.stringify({
        frames: [
          { frame: 0, timeSec: 0, pos: [0.3, 1.0, 0] },
          { frame: 1, timeSec: 1 / 30, pos: [0.6, 1.5, -0] },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(winDir, 'state-samples.json'),
      JSON.stringify(
        {
          frames: [
            { pos: [0.30000000000000004, 1.0000004, -1e-9], timeSec: 0.0000001, frame: 0 },
            { pos: [0.6000002, 1.4999997, 0], timeSec: 0.03333334, frame: 1 },
          ],
        },
        null,
        2,
      ).replace(/\n/g, '\r\n'),
    );

    // Add transient/hidden directories that must be ignored
    fs.mkdirSync(path.join(winDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(winDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.mkdirSync(path.join(winDir, '.onset'), { recursive: true });
    fs.writeFileSync(path.join(winDir, '.onset', 'cache.bin'), 'ignored');
    fs.mkdirSync(path.join(macDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(macDir, 'node_modules', 'pkg.js'), 'ignored');

    const fpMac = computeShotFingerprint(macDir);
    const fpWin = computeShotFingerprint(winDir);
    expect(fpMac.schemaVersion).toBe(1);
    expect(fpMac.frameCount).toBe(2);
    expect(fpMac.files.map((f) => f.path)).toEqual(['index.html', 'state-samples.json', 'sub/shot.js']);
    expect(fpWin.files).toEqual(fpMac.files);
    expect(fpWin.sourceHash).toBe(fpMac.sourceHash);
    expect(fpWin.frameHashes).toEqual(fpMac.frameHashes);
    expect(fpWin.overallHash).toBe(fpMac.overallHash);
  });
});

describe('compareShotFingerprints & out-of-window regression verification', () => {
  it('passes when edits stay strictly inside allowedWindow and fails on out-of-window drift', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'index.html'), '<div>shot</div>\n');
    fs.writeFileSync(path.join(dir, 'state-samples.json'), JSON.stringify(makeSamples([0, 1, 2, 3, 4, 5])));
    const before = computeShotFingerprint(dir);

    // Edit ONLY frames 2 and 3 (inside window [2, 3])
    fs.writeFileSync(path.join(dir, 'state-samples.json'), JSON.stringify(makeSamples([0, 1, 2.5, 3.5, 4, 5])));
    const afterInWindow = computeShotFingerprint(dir);

    const passCmp = compareShotFingerprints(before, afterInWindow, {
      allowedWindow: { startFrame: 2, endFrame: 3 },
    });
    expect(passCmp.ok).toBe(true);
    expect(passCmp.pass).toBe(true);
    expect(passCmp.inWindowChangedFrames).toEqual([2, 3]);
    expect(passCmp.outOfWindowDrifts).toEqual([]);
    expect(passCmp.fileDiffs).toHaveLength(1);
    expect(passCmp.fileDiffs[0]).toMatchObject({ path: 'state-samples.json', status: 'modified' });

    // Without allowedWindow, any frame change fails
    const strictCmp = compareShotFingerprints(before, afterInWindow);
    expect(strictCmp.pass).toBe(false);
    expect(strictCmp.outOfWindowDrifts.map((d) => d.frame)).toEqual([2, 3]);

    // Leak a change to frame 5 (outside window [2, 3])
    fs.writeFileSync(path.join(dir, 'state-samples.json'), JSON.stringify(makeSamples([0, 1, 2.5, 3.5, 4, 5.9])));
    const afterLeak = computeShotFingerprint(dir);
    const leakCmp = compareShotFingerprints(before, afterLeak, {
      allowedWindow: { startFrame: 2, endFrame: 3 },
    });
    expect(leakCmp.pass).toBe(false);
    expect(leakCmp.inWindowChangedFrames).toEqual([2, 3]);
    expect(leakCmp.outOfWindowDrifts).toHaveLength(1);
    expect(leakCmp.outOfWindowDrifts[0]?.frame).toBe(5);
  });

  it('saves and loads baseline atomically under .onset/argus-fingerprints.json with strict path containment', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'camera.json'),
      JSON.stringify({ samples: [{ frame: 0, timeSec: 0, position: [0, 0, 5], target: [0, 0, 0] }] }),
    );
    const fp = computeShotFingerprint(dir);

    const saved = saveShotFingerprint(dir, fp);
    expect(saved).toBe(path.join(dir, DefaultFingerprintRelativePath));
    expect(fs.existsSync(saved)).toBe(true);

    // Saving under .onset does NOT alter subsequent fingerprints!
    const afterSave = computeShotFingerprint(dir);
    expect(afterSave.overallHash).toBe(fp.overallHash);

    const loaded = loadBaselineFingerprint(dir);
    expect(loaded).toEqual(fp);

    // Reject path traversal & absolute escape attempts
    expect(() => saveShotFingerprint(dir, fp, '../escape.json')).toThrow(/逃出项目目录/);
    expect(() => saveShotFingerprint(dir, fp, path.join(os.tmpdir(), 'outside.json'))).toThrow(/项目内/);
    expect(() => loadBaselineFingerprint(dir, '../escape.json')).toThrow(/逃出项目目录/);

    // Reject absolute relative path results (e.g. Windows cross-drive path.relative)
    const relSpy = vi.spyOn(path, 'relative').mockReturnValueOnce('D:\\baseline.json');
    const absSpy = vi
      .spyOn(path, 'isAbsolute')
      .mockImplementation((p) => p === 'D:\\baseline.json' || p.startsWith('/'));
    try {
      expect(() => loadShotFingerprint(saved, { containWithin: dir })).toThrow(/escapes target directory/);
    } finally {
      relSpy.mockRestore();
      absSpy.mockRestore();
    }
  });

  it('preserves integer frame numbers, __proto__ own fields, raw unknown bytes, and rejects unattributed diffs', () => {
    // 1) Integer frame keys are not quantized by arbitrary quantizeStep values
    const frameDir = tempDir();
    fs.writeFileSync(path.join(frameDir, 'state-samples.json'), JSON.stringify(makeSamples([0, 1, 2])));
    expect(computeShotFingerprint(frameDir, { quantizeStep: 0.3 }).frameCount).toBe(3);
    expect(computeShotFingerprint(frameDir, { quantizeStep: 2 }).frameCount).toBe(3);

    // 2) __proto__ own JSON field and __proto__ sample filename affect hashes
    const protoDir = tempDir();
    const protoFile = path.join(protoDir, '__proto__');
    fs.writeFileSync(protoFile, '{"frames":[{"frame":0,"__proto__":{"x":1}}]}');
    const proto1 = computeShotFingerprint(protoDir, { sampleFiles: ['__proto__'] });
    fs.writeFileSync(protoFile, '{"frames":[{"frame":0,"__proto__":{"x":2}}]}');
    const proto2 = computeShotFingerprint(protoDir, { sampleFiles: ['__proto__'] });
    expect(proto2.overallHash).not.toBe(proto1.overallHash);
    expect(proto2.frameHashes[0]).toBeDefined();
    expect(proto2.frameHashes[0]).not.toBe(proto1.frameHashes[0]);

    // 3) Unknown binary extensions without NUL keep raw bytes (no lossy UTF-8 replacement)
    const binDir = tempDir();
    fs.writeFileSync(path.join(binDir, 'heightmap.dat'), Buffer.from([0xff, 0x80, 0x01]));
    const bin1 = computeShotFingerprint(binDir);
    fs.writeFileSync(path.join(binDir, 'heightmap.dat'), Buffer.from([0xff, 0x81, 0x01]));
    const bin2 = computeShotFingerprint(binDir);
    expect(bin2.overallHash).not.toBe(bin1.overallHash);
    expect(bin2.files[0]?.sha256).not.toBe(bin1.files[0]?.sha256);

    // 4) Non-sample file change under allowedWindow fails as unattributed
    const winDir = tempDir();
    fs.writeFileSync(path.join(winDir, 'index.html'), '<div>v1</div>\n');
    const beforeHtml = computeShotFingerprint(winDir);
    fs.writeFileSync(path.join(winDir, 'index.html'), '<div>v2</div>\n');
    const afterHtml = computeShotFingerprint(winDir);
    const htmlCmp = compareShotFingerprints(beforeHtml, afterHtml, { allowedWindow: { startFrame: 2, endFrame: 3 } });
    expect(htmlCmp.pass).toBe(false);
    expect(htmlCmp.comparedFrameCount).toBe(0);
    expect(htmlCmp.unattributedFileDiffs).toHaveLength(1);
    expect(htmlCmp.unattributedFileDiffs[0]?.path).toBe('index.html');
  });
});
