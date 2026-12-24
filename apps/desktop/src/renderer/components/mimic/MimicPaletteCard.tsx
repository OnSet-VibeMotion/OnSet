import type { CSSProperties } from 'react';
import type { MimicCadence, MimicPalette } from './types';

const colorLabels: Array<
  [keyof Pick<MimicPalette, 'background' | 'surface' | 'primary' | 'secondary' | 'accent' | 'ink' | 'inkMuted'>, string]
> = [
  ['background', '背景'],
  ['surface', '表面'],
  ['primary', '主色'],
  ['secondary', '辅助色'],
  ['accent', '强调色'],
  ['ink', '文字色'],
  ['inkMuted', '次级文字'],
];

export function MimicPaletteCard({ palette }: { palette: MimicPalette }) {
  return (
    <section className="mimic-card mimic-palette-card" aria-label="OKLab 色板">
      <header className="mimic-card-head">
        <div>
          <span className="label">COLOR DNA</span>
          <h3>OKLab 色板</h3>
        </div>
        <span className="mimic-tag">{palette.mood === 'dark' ? '暗色基调' : '明亮基调'}</span>
      </header>
      <div className="mimic-colors">
        {colorLabels.map(([key, label]) => (
          <div className="mimic-color" key={key}>
            <span className="mimic-color-chip" style={{ '--mimic-swatch': palette[key] } as CSSProperties} />
            <span>{label}</span>
            <code>{palette[key]}</code>
          </div>
        ))}
      </div>
      <div className="mimic-palette-meta">
        <span>
          背景 / 文字对比度 <strong>{palette.contrastRatio.toFixed(2)}:1</strong>
        </span>
        <div className="mimic-share-row" aria-label="色彩占比">
          {palette.swatches.map((swatch) => (
            <span
              key={swatch.hex}
              style={{ '--mimic-swatch': swatch.hex, '--mimic-share': swatch.share } as CSSProperties}
              title={`${swatch.hex} · ${(swatch.share * 100).toFixed(1)}%`}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

const pacingLabels = { fast: '快切', medium: '均衡', measured: '舒缓' };

export function MimicCadenceCard({ cadence }: { cadence: MimicCadence }) {
  const audio = cadence.audioEnergyProfile;
  return (
    <section className="mimic-card mimic-cadence-card" aria-label="剪辑节奏">
      <header className="mimic-card-head">
        <div>
          <span className="label">EDITING RHYTHM</span>
          <h3>剪辑节奏</h3>
        </div>
        <span className="mimic-tag">{pacingLabels[cadence.pacing]}</span>
      </header>
      <dl className="mimic-metrics">
        <div>
          <dt>镜头数</dt>
          <dd>{cadence.shotCount}</dd>
        </div>
        <div>
          <dt>平均镜头</dt>
          <dd>{cadence.avgShotSec.toFixed(2)}s</dd>
        </div>
        <div>
          <dt>中位镜头</dt>
          <dd>{cadence.medianShotSec.toFixed(2)}s</dd>
        </div>
        <div>
          <dt>每分钟切点</dt>
          <dd>{cadence.cutsPerMinute.toFixed(1)}</dd>
        </div>
      </dl>
      <p className="mimic-audio-hint">
        {cadence.bpmHint ? `音乐提示 ≈ ${cadence.bpmHint} BPM` : '未检测到明确 BPM'}
        {audio
          ? ` · 音频能量 ${audio.rmsDb.toFixed(1)} dB · 起音 ${audio.onsetRatePerSec.toFixed(1)}/s`
          : ' · 无音频能量数据'}
      </p>
    </section>
  );
}
