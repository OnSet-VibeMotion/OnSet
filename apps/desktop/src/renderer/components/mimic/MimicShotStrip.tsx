import type { MimicProbeResult } from './types';

const motionLabels = { static: '静止', gentle: '轻运动', kinetic: '强运动', whip: '快速甩动' };

export function MimicShotStrip({ result }: { result: MimicProbeResult }) {
  return (
    <section className="mimic-card mimic-shots-section" aria-label="分镜与运动残影">
      <header className="mimic-card-head">
        <div>
          <span className="label">SHOT BY SHOT</span>
          <h3>分镜关键帧 × 运动残影</h3>
        </div>
        <span className="mimic-tag">
          {result.dna.source.aspect} · {result.dna.source.durationSec.toFixed(2)}s
        </span>
      </header>
      <div className="mimic-shot-strip">
        {result.dna.shots.map((shot, index) => (
          <article className="mimic-shot" key={shot.index}>
            <div className="mimic-shot-images">
              <figure>
                <img src={result.artifacts.keyframes[index]} alt={`镜头 ${index + 1} 关键帧`} loading="lazy" />
                <figcaption>关键帧</figcaption>
              </figure>
              <figure>
                <img src={result.artifacts.bursts[index]} alt={`镜头 ${index + 1} 运动残影`} loading="lazy" />
                <figcaption>Motion Trail Burst</figcaption>
              </figure>
            </div>
            <div className="mimic-shot-meta">
              <strong>#{String(index + 1).padStart(2, '0')}</strong>
              <span>
                {shot.startSec.toFixed(2)}–{shot.endSec.toFixed(2)}s
              </span>
              <span>
                {shot.durationSec.toFixed(2)}s · {motionLabels[shot.motionLevel]}
              </span>
            </div>
          </article>
        ))}
      </div>
      {result.artifacts.seams.length > 0 && (
        <details className="mimic-seams">
          <summary>查看 {result.artifacts.seams.length} 张切点接缝分析图</summary>
          <div className="mimic-seam-strip">
            {result.artifacts.seams.map((src, index) => (
              <img key={src} src={src} alt={`切点 ${index + 1} 接缝`} loading="lazy" />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
