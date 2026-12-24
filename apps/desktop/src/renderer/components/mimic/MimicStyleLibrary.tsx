import type { CSSProperties } from 'react';
import type { MimicStyleSummary } from './types';

const pacingLabels = { fast: '快切', medium: '均衡', measured: '舒缓' };

export function MimicStyleLibrary(props: { styles: MimicStyleSummary[]; loading: boolean; onRefresh: () => void }) {
  return (
    <section className="mimic-library" aria-label="已提取风格">
      <header className="mimic-section-head">
        <div>
          <span className="label">YOUR STYLE LIBRARY</span>
          <h2>已提取风格</h2>
        </div>
        <button type="button" className="ghost" onClick={props.onRefresh} disabled={props.loading}>
          {props.loading ? '刷新中…' : '刷新列表'}
        </button>
      </header>
      {props.styles.length === 0 && !props.loading && (
        <p className="mimic-empty">还没有提取风格。完成一次拉片后，把色彩、节奏与动效沉淀成新建视频可选的片场风格。</p>
      )}
      <div className="mimic-library-grid">
        {props.styles.map((style) => {
          const palette = style.palette;
          const colors = palette
            ? [palette.background, palette.primary, palette.secondary, palette.accent, palette.ink]
            : [];
          return (
            <article className="mimic-library-card" key={style.styleKey} data-style-key={style.styleKey}>
              <div className="mimic-library-swatches" aria-label={`${style.title}色板预览`}>
                {colors.length > 0 ? (
                  colors.map((color, index) => (
                    <span key={`${color}-${index}`} style={{ '--mimic-swatch': color } as CSSProperties} />
                  ))
                ) : (
                  <span className="mimic-no-palette">Aa</span>
                )}
              </div>
              <div className="mimic-library-info">
                <strong>{style.title}</strong>
                <code>{style.slug}</code>
                <span>{style.pacing ? pacingLabels[style.pacing] : '已安装'} · 新建视频可选</span>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
