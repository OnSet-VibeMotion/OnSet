import { useState } from 'react';
import { errorText, revertProjectQa } from '../api';
import type { QaKeepOrRevertSummary, QaRevertReceipt, QaRollbackTargets, QaVisualDiffMetrics } from '../types';
import { VISUAL_QA_COPY } from './visualQaCopy';

export interface VisualQaKeepRevertCardProps {
  projectId: string;
  keepOrRevert: QaKeepOrRevertSummary | null;
  rollbackTargets: QaRollbackTargets;
  busy?: string;
  onRolledBack?: (restoredFiles: string[]) => void;
  onRefresh?: () => Promise<void>;
}

const MetricKeys: Array<keyof QaVisualDiffMetrics> = [
  'largest_block',
  'mean_block',
  'mean_pixel',
  'far_pixels',
  'flicker',
];

function formatReceipt(receipts: QaRevertReceipt[]): string {
  const parts: string[] = [];
  for (const r of receipts) {
    if (r.kind === 'activity') {
      parts.push(`Activity ${r.entryId ?? ''} 已恢复 ${r.restoredFiles?.length ?? 0} 个文件`);
    } else if (r.kind === 'blender_checkpoint') {
      const sha = r.sha256 ? ` (sha256:${r.sha256.slice(0, 8)})` : '';
      parts.push(`Blender 检查点 ${r.checkpointId ?? ''} 已恢复 ${r.target ?? ''}${sha}`);
    }
  }
  return parts.length > 0
    ? `回滚完成 / Rollback receipt: ${parts.join('；')}`
    : '已完成原子回滚 / Atomic rollback completed';
}

export function VisualQaKeepRevertCard({
  projectId,
  keepOrRevert,
  rollbackTargets,
  busy = '',
  onRolledBack,
  onRefresh,
}: VisualQaKeepRevertCardProps) {
  const copy = VISUAL_QA_COPY.keepRevert;
  const [reverting, setReverting] = useState(false);
  const [kept, setKept] = useState(false);
  const [receiptToast, setReceiptToast] = useState('');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<{ entryId?: string; files: string[] } | null>(null);

  if (!keepOrRevert) {
    return (
      <section className="visual-qa-card" aria-label={copy.title}>
        <div className="visual-qa-card-head">
          <div className="visual-qa-card-title">
            <h3>{copy.title}</h3>
          </div>
        </div>
        <div className="visual-qa-empty">{copy.empty}</div>
      </section>
    );
  }

  const entryId = keepOrRevert.entryId ?? rollbackTargets.latestActivityId;
  const checkpointId = keepOrRevert.checkpointId ?? rollbackTargets.latestCheckpointId;
  const checkpointTarget = keepOrRevert.checkpointTarget ?? rollbackTargets.latestCheckpointTarget;
  const hasRollbackTarget = Boolean(entryId || checkpointId);

  const verdictTone = keepOrRevert.verdict === 'keep' ? 'ok' : keepOrRevert.verdict === 'revert' ? 'bad' : 'neutral';

  const handleKeep = () => {
    setKept(true);
    setConflict(null);
    setError('');
    setReceiptToast(copy.keptToast);
  };

  const handleRevert = async (force: boolean) => {
    if (!projectId || !hasRollbackTarget) return;
    setReverting(true);
    setError('');
    setReceiptToast('');
    try {
      const res = await revertProjectQa(projectId, {
        ...(entryId ? { entryId } : {}),
        ...(checkpointId ? { checkpointId } : {}),
        ...(checkpointTarget ? { checkpointTarget } : {}),
        force,
      });
      if (!res.ok && res.conflict) {
        setConflict({ entryId: res.entryId ?? entryId, files: res.conflictedFiles ?? [] });
        return;
      }
      setConflict(null);
      setKept(false);
      const receipts = res.receipts ?? (res.receipt ? [res.receipt] : []);
      setReceiptToast(formatReceipt(receipts));
      const restoredFiles = receipts.flatMap((r) => [
        ...(r.restoredFiles ?? []),
        ...(r.kind === 'blender_checkpoint' && r.target ? [r.target] : []),
      ]);
      onRolledBack?.(restoredFiles);
      await onRefresh?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setReverting(false);
    }
  };

  return (
    <section className="visual-qa-card" aria-label={copy.title}>
      <div className="visual-qa-card-head">
        <div className="visual-qa-card-title">
          <h3>{copy.title}</h3>
          <span className={'visual-qa-badge ' + verdictTone}>{copy.verdictLabels[keepOrRevert.verdict]}</span>
          {keepOrRevert.sameImage && <span className="visual-qa-badge neutral">{copy.sameImage}</span>}
          {keepOrRevert.alreadyReverted && <span className="visual-qa-badge warn">{copy.alreadyReverted}</span>}
        </div>
        <span className="visual-qa-meta-row">
          <span>{keepOrRevert.path}</span>
          <span>
            {copy.frames}: {keepOrRevert.frameCount}
          </span>
          {keepOrRevert.width && keepOrRevert.height && (
            <span>
              {keepOrRevert.width}x{keepOrRevert.height}
            </span>
          )}
        </span>
      </div>

      <div className="visual-qa-metrics">
        {MetricKeys.map((key) => {
          const val = keepOrRevert.metrics[key];
          const bound = keepOrRevert.bounds[key];
          const fail = val > bound;
          return (
            <div key={key} className={'visual-qa-metric' + (fail ? ' fail' : '')}>
              <span className="visual-qa-metric-label">{copy.metrics[key]}</span>
              <span className="visual-qa-metric-val">
                {val}
                {key === 'far_pixels' ? '%' : ''}
              </span>
              <span className="visual-qa-metric-bound">
                ≤ {bound}
                {key === 'far_pixels' ? '%' : ''}
              </span>
            </div>
          );
        })}
      </div>

      {(keepOrRevert.lumaRatio !== undefined || keepOrRevert.detailRatio !== undefined) && (
        <div className="visual-qa-meta-row">
          {keepOrRevert.lumaRatio !== undefined && <span>luma_ratio: {keepOrRevert.lumaRatio}</span>}
          {keepOrRevert.detailRatio !== undefined && <span>detail_ratio: {keepOrRevert.detailRatio}</span>}
        </div>
      )}

      {keepOrRevert.reasons.length > 0 && (
        <ul className="visual-qa-issues">
          {keepOrRevert.reasons.map((reason, idx) => (
            <li key={`${reason.code}-${idx}`} className={keepOrRevert.verdict === 'revert' ? 'blocking' : ''}>
              [{reason.code}] {reason.message}
            </li>
          ))}
        </ul>
      )}

      {receiptToast && (
        <div className="visual-qa-banner status" role="status">
          {receiptToast}
        </div>
      )}
      {error && (
        <div className="visual-qa-banner error" role="alert">
          {error}
        </div>
      )}

      {conflict && (
        <div className="visual-qa-conflict" role="alert">
          <span>{copy.conflictTitle}</span>
          <ul className="visual-qa-issues">
            {conflict.files.map((file) => (
              <li key={file} className="blocking">
                {file}
              </li>
            ))}
          </ul>
          <div className="visual-qa-actions">
            <button
              type="button"
              className="visual-qa-danger"
              disabled={reverting}
              onClick={() => void handleRevert(true)}
            >
              {reverting ? copy.reverting : copy.forceRevertBtn}
            </button>
            <button type="button" className="ghost" disabled={reverting} onClick={() => setConflict(null)}>
              {copy.cancelBtn}
            </button>
          </div>
        </div>
      )}

      <div className="visual-qa-actions">
        <button type="button" className={kept ? 'primary' : 'quiet'} disabled={reverting} onClick={handleKeep}>
          {copy.keepBtn}
        </button>
        <button
          type="button"
          className={keepOrRevert.verdict === 'revert' ? 'visual-qa-danger' : 'ghost'}
          disabled={Boolean(busy) || reverting || !hasRollbackTarget || Boolean(keepOrRevert.alreadyReverted)}
          onClick={() => void handleRevert(false)}
        >
          {reverting ? copy.reverting : copy.revertBtn}
        </button>
        {!hasRollbackTarget && <span className="visual-qa-meta-row">{copy.noTargetHint}</span>}
      </div>
    </section>
  );
}
