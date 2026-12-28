import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { goRound } from '../gofmt';
import { loadFoleyPack, replaceFoleyEventsEnergyMatched } from './foley_replace';
import { renderFoleyBed } from './mixer';
import { encodePcm16Int16Wav, parsePcm16Wav } from './sound_audit';

const SR = 48_000;
const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-foley-replace-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makePack(
  dir: string,
  items: Array<{ id: string; file: string; wav: Buffer; class?: string; extra?: Record<string, unknown> }>,
): string {
  const manifestItems = items.map((item) => {
    const dest = path.join(dir, item.file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, item.wav);
    return {
      id: item.id,
      kind: 'sound',
      class: item.class ?? 'CC0',
      file: item.file,
      what: `test ${item.id}`,
      source_url: 'https://example.invalid/cc0',
      licence: 'CC0 1.0',
      licence_quote: 'Dedicated to the public domain',
      verified: '2026-12-28',
      sha256: sha256(item.wav),
      bytes: item.wav.length,
      ...(item.extra ?? {}),
    };
  });
  const manifest = path.join(dir, 'MANIFEST.json');
  fs.writeFileSync(manifest, JSON.stringify({ items: manifestItems }));
  return manifest;
}

function monoPulse(frames: number, hz: number, amp = 0.25, decay = 0.02): Buffer {
  const data = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    const env = Math.exp(-i / (SR * decay));
    data[i] = goRound(amp * 32767 * env * Math.sin((2 * Math.PI * hz * i) / SR));
  }
  return encodePcm16Int16Wav([data], SR);
}

describe('foley_replace pack validation and energy-matched swap', () => {
  it('accepts valid CC0 48kHz mono PCM packs and rejects invalid manifests', () => {
    const okDir = tempDir();
    const okManifest = makePack(okDir, [{ id: 'tap1', file: 'sounds/tap1.wav', wav: monoPulse(4800, 500) }]);
    const pack = loadFoleyPack(okManifest);
    expect(pack.items.size).toBe(1);

    const nonCc0 = tempDir();
    expect(() =>
      loadFoleyPack(makePack(nonCc0, [{ id: 'a', file: 'a.wav', wav: monoPulse(1000, 300), class: 'CC-BY' }])),
    ).toThrow(/CC0/);

    const stereoDir = tempDir();
    const sCh = new Int16Array(1000).fill(500);
    expect(() =>
      loadFoleyPack(makePack(stereoDir, [{ id: 'a', file: 'a.wav', wav: encodePcm16Int16Wav([sCh, sCh], SR) }])),
    ).toThrow(/mono/);

    const wrongRateDir = tempDir();
    expect(() =>
      loadFoleyPack(
        makePack(wrongRateDir, [
          { id: 'a', file: 'a.wav', wav: encodePcm16Int16Wav([new Int16Array(1000).fill(200)], 44100) },
        ]),
      ),
    ).toThrow(/48 kHz/);

    const silentDir = tempDir();
    expect(() =>
      loadFoleyPack(
        makePack(silentDir, [{ id: 'a', file: 'a.wav', wav: encodePcm16Int16Wav([new Int16Array(1000)], SR) }]),
      ),
    ).toThrow(/静音/);

    const dupDir = tempDir();
    const identical = monoPulse(1000, 440);
    expect(() =>
      loadFoleyPack(
        makePack(dupDir, [
          { id: 'a', file: 'a.wav', wav: identical },
          { id: 'b', file: 'b.wav', wav: identical },
        ]),
      ),
    ).toThrow(/重复/);

    const travDir = tempDir();
    expect(() =>
      loadFoleyPack(makePack(travDir, [{ id: 'a', file: 'sounds/../escape.wav', wav: monoPulse(1000, 440) }])),
    ).toThrow(/相对 \.wav/);
  });

  it('replaces events preserving per-channel energy and producing 6-band + 20ms attack report', () => {
    const dir = tempDir();
    const clip = monoPulse(4800, 1200, 0.2, 0.015);
    const pack = loadFoleyPack(makePack(dir, [{ id: 'hit1', file: 'hit1.wav', wav: clip }]));

    const total = SR;
    const ctrlL = new Int16Array(total);
    const ctrlR = new Int16Array(total);
    // Asymmetric pan: louder on left than right in [12000, 36000), decaying so energy fits 16-bit headroom
    for (let i = 12000; i < 36000; i++) {
      const env = Math.exp(-(i - 12000) / (SR * 0.02));
      ctrlL[i] = goRound(0.25 * 32767 * env * Math.sin((2 * Math.PI * 300 * i) / SR));
      ctrlR[i] = goRound(0.08 * 32767 * env * Math.sin((2 * Math.PI * 300 * i) / SR));
    }
    const controlWav = encodePcm16Int16Wav([ctrlL, ctrlR], SR);
    const result = replaceFoleyEventsEnergyMatched(
      controlWav,
      [{ start_sample: 12000, foley_id: 'hit1', event_id: 'ev1' }],
      pack,
    );
    expect(result.replaced_count).toBe(1);
    expect(result.edits[0]!.gains[0]).toBeGreaterThan(result.edits[0]!.gains[1]);
    expect(result.comparison.attack_window_ms).toBe(20);
    expect(result.comparison.before.bands).toHaveLength(6);
    expect(result.comparison.after.bands).toHaveLength(6);

    const out = parsePcm16Wav(result.wav);
    const energy = (arr: Int16Array, a: number, b: number) => {
      let sum = 0;
      for (let i = a; i < b; i++) sum += arr[i]! * arr[i]!;
      return sum;
    };
    const eBeforeL = energy(ctrlL, 12000, 36000);
    const eAfterL = energy(out.channel_data[0]!, 12000, 36000);
    const eBeforeR = energy(ctrlR, 12000, 36000);
    const eAfterR = energy(out.channel_data[1]!, 12000, 36000);
    expect(Math.abs(eAfterL - eBeforeL) / eBeforeL).toBeLessThan(0.01);
    expect(Math.abs(eAfterR - eBeforeR) / eBeforeR).toBeLessThan(0.01);
    // Tail after clip end is zeroed cleanly
    expect(energy(out.channel_data[0]!, 12000 + 4800, 36000)).toBe(0);
  });

  it('rejects 16-bit overflow, silent controls, and clips longer than interval', () => {
    const dir = tempDir();
    // Single sharp spike clip -> matching high steady energy causes overflow > 32767
    const spike = new Int16Array(1000);
    spike[10] = 1000;
    const longClip = monoPulse(8000, 440, 0.2);
    const pack = loadFoleyPack(
      makePack(dir, [
        { id: 'spike', file: 'spike.wav', wav: encodePcm16Int16Wav([spike], SR) },
        { id: 'long', file: 'long.wav', wav: longClip },
      ]),
    );
    const loudCtrl = new Int16Array(10000).fill(15000);
    expect(() =>
      replaceFoleyEventsEnergyMatched(
        encodePcm16Int16Wav([loudCtrl, loudCtrl], SR),
        [{ start_sample: 0, foley_id: 'spike' }],
        pack,
      ),
    ).toThrow(/超出 16-bit/);

    const silentCtrl = new Int16Array(10000);
    expect(() =>
      replaceFoleyEventsEnergyMatched(
        encodePcm16Int16Wav([silentCtrl, silentCtrl], SR),
        [{ start_sample: 0, foley_id: 'spike' }],
        pack,
      ),
    ).toThrow(/静音/);

    expect(() =>
      replaceFoleyEventsEnergyMatched(
        encodePcm16Int16Wav([loudCtrl, loudCtrl], SR),
        [
          { start_sample: 0, foley_id: 'long' },
          { start_sample: 2000, foley_id: null },
        ],
        pack,
      ),
    ).toThrow(/超出事件区间/);
  });

  it('checks maxTotalBytes before full read and uses goRound + formatFixed (round-half-to-even)', () => {
    const dir = tempDir();
    const manifest = makePack(dir, [{ id: 'big', file: 'big.wav', wav: monoPulse(2048, 440) }]);
    expect(() => loadFoleyPack(manifest, { maxTotalBytes: 64 })).toThrow(/超出上限/);

    // Negative half-integer quantization with goRound (-0.5 -> -1) and gain 129/128 -> 1.007812
    const clipDir = tempDir();
    const rec = new Int16Array([128, -128]);
    const recPack = loadFoleyPack(
      makePack(clipDir, [{ id: 'half', file: 'half.wav', wav: encodePcm16Int16Wav([rec], SR) }]),
    );
    const ctrl = new Int16Array([129, -129]);
    const res = replaceFoleyEventsEnergyMatched(
      encodePcm16Int16Wav([ctrl, ctrl], SR),
      [{ start_sample: 0, foley_id: 'half' }],
      recPack,
    );
    expect(res.edits[0]!.gains).toEqual([1.007812, 1.007812]);
  });

  it('preserves same-frame events and ambience via event-layer replacement and enforces true-peak ceiling', () => {
    const dir = tempDir();
    const rec = monoPulse(2400, 1000, 0.2, 0.01);
    const spikeRec = new Int16Array(2400);
    spikeRec[10] = 30000;
    const pack = loadFoleyPack(
      makePack(dir, [
        { id: 'cc0-tap', file: 'tap.wav', wav: rec },
        { id: 'cc0-hot', file: 'hot.wav', wav: encodePcm16Int16Wav([spikeRec], SR) },
      ]),
    );
    const baseCtrl = monoPulse(4800, 400, 0.2);
    const otherCtrl = monoPulse(4800, 900, 0.1);
    const fullCtrl = encodePcm16Int16Wav([new Int16Array(9600), new Int16Array(9600)], SR);
    // Without per-event controls, same-frame swap rejects cleanly
    expect(() =>
      replaceFoleyEventsEnergyMatched(
        fullCtrl,
        [
          { start_sample: 1600, foley_id: 'cc0-tap' },
          { start_sample: 1600, foley_id: null },
        ],
        pack,
      ),
    ).toThrow(/同帧叠加事件/);
    // With per-event controls, both orderings succeed and produce identical output
    const resA = replaceFoleyEventsEnergyMatched(
      fullCtrl,
      [
        { start_sample: 1600, foley_id: 'cc0-tap' },
        { start_sample: 1600, foley_id: null },
      ],
      pack,
      { eventControls: [baseCtrl, otherCtrl] },
    );
    const resB = replaceFoleyEventsEnergyMatched(
      fullCtrl,
      [
        { start_sample: 1600, foley_id: null },
        { start_sample: 1600, foley_id: 'cc0-tap' },
      ],
      pack,
      { eventControls: [otherCtrl, baseCtrl] },
    );
    expect(resA.sha256).toBe(resB.sha256);

    // Event-layer replacement inside renderFoleyBed preserves ambience & updates trace & keeps true_peak <= -1.5
    const rendered = renderFoleyBed({
      fps: 30,
      total_frames: 60,
      ambience: { preset: 'studio-hum', gain_db: -24 },
      foley_pack: pack,
      scenes: [
        {
          scene_id: 's1',
          start_frame: 0,
          end_frame_exclusive: 60,
          events: [
            { id: 'tap', foley_id: 'cc0-tap', frame: 3, preset: 'paper-tap', gain_db: -20 },
            { id: 'keep', frame: 3, preset: 'ui-click', gain_db: -12 },
          ],
        },
      ],
    });
    expect(rendered.report.foley_pack?.replaced_count).toBe(1);
    expect(rendered.report.events[0]!.duration_samples).toBe(2400);
    expect(rendered.report.true_peak_dbtp).toBeLessThanOrEqual(-1.49);
    const wav = parsePcm16Wav(rendered.foleyWav);
    let midAmbEnergy = 0;
    for (let i = 24000; i < 48000; i++) midAmbEnergy += wav.channel_data[0]![i]! ** 2;
    expect(midAmbEnergy).toBeGreaterThan(0);
  });
});
