import { Fragment } from 'react';
import { type BoundaryGrade, formatMmSs, type SplitBoundaryCandidate, type SplitSceneBrief } from './splitTypes';

interface SplitCutStripProps {
  scenes: readonly SplitSceneBrief[];
  boundaries: readonly SplitBoundaryCandidate[];
  cuts: readonly number[];
  onToggleCut: (afterIndex: number) => void;
  onBlockedClick: (boundary: SplitBoundaryCandidate) => void;
}

const gradeLabel: Record<BoundaryGrade, string> = {
  clean: '绿灯安全切点',
  tight_safe: '黄灯紧贴切点（将自动微淡出保护）',
  blocked: '红灯阻塞切点（劈断语句，禁止硬切）',
};

/** 可视化镜头切点条：宽度按镜头时长比例，点击任意镜头间缝隙即可增/删切点。 */
export function SplitCutStrip({ scenes, boundaries, cuts, onToggleCut, onBlockedClick }: SplitCutStripProps) {
  const cutSet = new Set(cuts);
  const boundaryMap = new Map(boundaries.map((b) => [b.after_index, b]));

  let epIndex = 0;
  const epIndexOfScene = scenes.map((_, idx) => {
    const cur = epIndex;
    if (cutSet.has(idx)) epIndex++;
    return cur;
  });

  return (
    <div className="split-strip-wrap" role="region" aria-label="多集切点时间条">
      <div className="split-strip-legend">
        <span>点击镜头间缝隙即可增删切点</span>
        <span className="split-legend-dots">
          <i className="split-dot clean" /> 绿灯干净
          <i className="split-dot tight_safe" /> 黄灯自动保护
          <i className="split-dot blocked" /> 红灯禁止硬切
        </span>
      </div>
      <div className="split-strip">
        {scenes.map((scene, idx) => {
          const b = boundaryMap.get(idx);
          const isCut = cutSet.has(idx);
          const band = epIndexOfScene[idx] % 2 === 0 ? 'ep-a' : 'ep-b';
          return (
            <Fragment key={scene.id}>
              <div
                className={`split-cell ${band}${!scene.exists ? ' missing' : ''}`}
                style={{ flex: `${Math.max(1, scene.duration_seconds)} 1 0` }}
                title={`${scene.id} · ${scene.chapter} · ${formatMmSs(scene.duration_seconds)}`}
              >
                <span className="split-cell-no">{String(idx + 1).padStart(2, '0')}</span>
              </div>
              {b && (
                <button
                  type="button"
                  className={`split-seam ${b.grade}${isCut ? ' active' : ''}${b.cross_chapter ? ' chapter' : ''}`}
                  aria-label={`${isCut ? '取消' : '设为'}切点：${b.after_scene_id} 后（${gradeLabel[b.grade]}）`}
                  aria-pressed={isCut}
                  title={`${b.after_scene_id} | ${b.before_scene_id} @ ${formatMmSs(b.time_seconds)} · ${gradeLabel[b.grade]}${b.warnings.length ? `\n${b.warnings.join('；')}` : ''}`}
                  onClick={() => {
                    if (b.grade === 'blocked' && !isCut) onBlockedClick(b);
                    else onToggleCut(idx);
                  }}
                >
                  <span className="split-seam-mark" aria-hidden="true">
                    {isCut ? '✂' : '·'}
                  </span>
                </button>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
