import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DemoGrooveChannels, DemoGrooveSampleRate, generateDemoGroove, synthesizeDemoGroovePcm } from './demo_groove';

const temps: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-demo-groove-'));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('procedural offline demo groove generator', () => {
  it('generates byte-identical 48kHz stereo WAV across runs for both funk and synth styles', () => {
    const dir = tempDir();
    for (const style of ['funk', 'synth'] as const) {
      const a = path.join(dir, `${style}-a.wav`);
      const b = path.join(dir, `${style}-b.wav`);
      const resA = generateDemoGroove(a, { durationSec: 6, bpm: 118, style });
      const resB = generateDemoGroove(b, { durationSec: 6, bpm: 118, style });

      expect(resA.sha256).toBe(resB.sha256);
      expect(Buffer.compare(fs.readFileSync(a), fs.readFileSync(b))).toBe(0);
      expect(resA.sampleRate).toBe(DemoGrooveSampleRate);
      expect(resA.channels).toBe(DemoGrooveChannels);
      expect(resA.durationSec).toBeCloseTo(6.0, 2);
      expect(resA.rmsDbfs).toBeGreaterThan(-22);
      expect(resA.rmsDbfs).toBeLessThan(-10);
      expect(resA.peakDbfs).toBeLessThanOrEqual(-0.9);

      // Verify RIFF/WAVE header fields directly
      const wav = fs.readFileSync(a);
      expect(wav.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(wav.subarray(8, 12).toString('latin1')).toBe('WAVE');
      expect(wav.readUInt16LE(20)).toBe(1); // PCM
      expect(wav.readUInt16LE(22)).toBe(2); // Stereo
      expect(wav.readUInt32LE(24)).toBe(48_000); // 48kHz
      expect(wav.readUInt16LE(34)).toBe(16); // 16-bit
      expect(wav.length).toBe(44 + resA.frames * 2 * 2);
    }
  });

  it('produces distinct audio for funk vs synth and rejects invalid parameters', () => {
    const funk = synthesizeDemoGroovePcm({ durationSec: 4, bpm: 118, style: 'funk' });
    const synth = synthesizeDemoGroovePcm({ durationSec: 4, bpm: 118, style: 'synth' });
    let diff = 0;
    for (let i = 0; i < funk.samples.length; i += 97) diff += Math.abs(funk.samples[i]! - synth.samples[i]!);
    expect(diff).toBeGreaterThan(10);

    expect(() => synthesizeDemoGroovePcm({ durationSec: 0.5 })).toThrow(/时长/);
    expect(() => synthesizeDemoGroovePcm({ durationSec: 120 })).toThrow(/时长/);
    expect(() => synthesizeDemoGroovePcm({ bpm: 30 })).toThrow(/BPM/);
    expect(() => synthesizeDemoGroovePcm({ bpm: 260 })).toThrow(/BPM/);
    expect(() => synthesizeDemoGroovePcm({ style: 'jazz' as 'funk' })).toThrow(/风格/);
  });
});
