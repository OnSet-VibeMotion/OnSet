import { useCallback, useEffect, useState } from 'react';
import { errorText, fetchProjectVisualQa, runProjectQaPreflight, settleProjectQaFinding } from '../api';
import type { QaFindingItem, QaSummaryResponse } from '../types';
import { Icon } from './Icon';
import { VisualQaKeepRevertCard } from './VisualQaKeepRevertCard';
import { VisualQaMediaTabs } from './VisualQaMediaTabs';
import { VISUAL_QA_COPY } from './visualQaCopy';
import '../visual-qa.css';

export interface VisualQaPanelProps {
  projectId: string;
  version?: number;
  busy?: string;
  onRolledBack?: (restoredFiles: string[]) => void;
}

type FindingFilter = 'all' | 'open' | 'unverified' | 'settled';

function isUnverifiedItem(item: QaFindingItem): boolean {
  return item.source === 'unverified' || item.after === 'unverified';
}

function isSettledItem(item: QaFindingItem): boolean {
  return item.state !== 'open' && !isUnverifiedItem(item);
}

export function VisualQaPanel({ projectId, version = 0, busy = '', onRolledBack }: VisualQaPanelProps) {
  const [summary, setSummary] = useState<QaSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [preflighting, setPreflighting] = useState(false);
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [findingFilter, setFindingFilter] = useState<FindingFilter>('all');
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  const loadSummary = useCallback(async () => {
    if (!projectId) {
      setSummary(null);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const next = await fetchProjectVisualQa(projectId);
      setSummary(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setStatusMessage('');
    void loadSummary();
  }, [projectId, version, loadSummary]);

  const handleRunPreflight = async () => {
    if (!projectId) return;
    setPreflighting(true);
    setError('');
    setStatusMessage('');
    try {
      const res = await runProjectQaPreflight(projectId, {});
      setSummary((prev) => (prev ? { ...prev, preflight: res.preflight } : prev));
      if (!summary) await loadSummary();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPreflighting(false);
    }
  };

  const handleSettle = async (item: QaFindingItem, state: 'explained' | 'dismissed') => {
    if (!projectId || !summary) return;
    setSettlingId(item.id);
    setError('');
    setStatusMessage('');
    try {
      const why =
        state === 'dismissed' ? VISUAL_QA_COPY.findings.defaultDismissWhy : VISUAL_QA_COPY.findings.defaultSettleWhy;
      const res = await settleProjectQaFinding(projectId, {
        id: item.id,
        state,
        by: 'user',
        why,
        ledgerPath: summary.findings.ledgerPath,
      });
      setSummary((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          findings: {
            ...prev.findings,
            tally: res.tally,
            items: prev.findings.items.map((row) => (row.id === res.item.id ? res.item : row)),
          },
        };
      });
      setStatusMessage(`${VISUAL_QA_COPY.findings.settledToast}: ${res.item.id} -> ${res.item.state}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSettlingId(null);
    }
  };

  const preflight = summary?.preflight ?? null;
  const preflightBadgeClass = !preflight
    ? ''
    : preflight.status === 'pass'
      ? 'ok'
      : preflight.status === 'warn'
        ? 'warn'
        : 'bad';
  const preflightLabel = !preflight
    ? VISUAL_QA_COPY.preflight.statusLabels.none
    : VISUAL_QA_COPY.preflight.statusLabels[preflight.status];

  const findings = summary?.findings;
  const allItems = findings?.items ?? [];
  const filteredItems = allItems.filter((item) => {
    if (findingFilter === 'open') return item.state === 'open';
    if (findingFilter === 'unverified') return isUnverifiedItem(item);
    if (findingFilter === 'settled') return isSettledItem(item);
    return true;
  });

  return (
    <section className="visual-qa" aria-label={VISUAL_QA_COPY.panelTitle}>
      <header className="visual-qa-head">
        <div className="visual-qa-title">
          <h2>{VISUAL_QA_COPY.panelTitle}</h2>
          <span className="visual-qa-sub">{VISUAL_QA_COPY.panelSub}</span>
        </div>
        <button type="button" className="ghost" disabled={loading || !projectId} onClick={() => void loadSummary()}>
          <Icon name="rotate" size={12} />
          <span>{VISUAL_QA_COPY.refresh}</span>
        </button>
      </header>

      {error && (
        <div className="visual-qa-banner error" role="alert">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="visual-qa-banner status" role="status">
          {statusMessage}
        </div>
      )}

      {!projectId ? (
        <div className="visual-qa-empty">{VISUAL_QA_COPY.openProjectPrompt}</div>
      ) : loading && !summary ? (
        <div className="visual-qa-empty">{VISUAL_QA_COPY.loading}</div>
      ) : (
        summary && (
          <>
            <section className="visual-qa-card" aria-label={VISUAL_QA_COPY.preflight.title}>
              <div className="visual-qa-card-head">
                <div className="visual-qa-card-title">
                  <h3>{VISUAL_QA_COPY.preflight.title}</h3>
                  <span className={'visual-qa-badge ' + preflightBadgeClass}>{preflightLabel}</span>
                </div>
                <button
                  type="button"
                  className="primary"
                  disabled={preflighting || Boolean(busy)}
                  onClick={() => void handleRunPreflight()}
                >
                  {preflighting ? VISUAL_QA_COPY.preflight.runningBtn : VISUAL_QA_COPY.preflight.runBtn}
                </button>
              </div>

              {!preflight ? (
                <div className="visual-qa-empty">{VISUAL_QA_COPY.preflight.notRun}</div>
              ) : (
                <>
                  <div className="visual-qa-meta-row">
                    <span>
                      {VISUAL_QA_COPY.preflight.score}: {preflight.score}/100
                    </span>
                    <span>
                      {VISUAL_QA_COPY.preflight.elapsed}: {preflight.elapsedMs}ms
                    </span>
                    <span>
                      {VISUAL_QA_COPY.preflight.blocking}: {preflight.blockingIssues.length}
                    </span>
                    <span>
                      {VISUAL_QA_COPY.preflight.warnings}: {preflight.warnings.length}
                    </span>
                    <span>{preflight.cached ? VISUAL_QA_COPY.preflight.cached : VISUAL_QA_COPY.preflight.fresh}</span>
                  </div>

                  {preflight.checksRun.length === 0 && preflight.skippedChecks.length === 0 ? (
                    <div className="visual-qa-empty">{VISUAL_QA_COPY.preflight.noCritics}</div>
                  ) : (
                    <div className="visual-qa-critics">
                      {preflight.checksRun.map((c) => (
                        <span key={c.check} className={'visual-qa-critic ' + (c.pass ? 'ok' : 'fail')}>
                          {c.pass ? '✓' : '✗'} {c.check} ({c.blockingCount}/{c.warningCount})
                        </span>
                      ))}
                      {preflight.skippedChecks.map((s) => (
                        <span key={`skip-${s.check}`} className="visual-qa-critic skip" title={s.reason}>
                          ○ {s.check} ({VISUAL_QA_COPY.preflight.skipped})
                        </span>
                      ))}
                    </div>
                  )}

                  {(preflight.blockingIssues.length > 0 || preflight.warnings.length > 0) && (
                    <ul className="visual-qa-issues">
                      {preflight.blockingIssues.map((issue, idx) => (
                        <li key={`b-${idx}`} className="blocking">
                          [{issue.check}/{issue.code}] {issue.message}
                        </li>
                      ))}
                      {preflight.warnings.map((issue, idx) => (
                        <li key={`w-${idx}`} className="warning">
                          [{issue.check}/{issue.code}] {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>

            <section className="visual-qa-card" aria-label={VISUAL_QA_COPY.findings.title}>
              <div className="visual-qa-card-head">
                <div className="visual-qa-card-title">
                  <h3>{VISUAL_QA_COPY.findings.title}</h3>
                  <span className="visual-qa-meta-row">{summary.findings.ledgerPath}</span>
                </div>
              </div>

              {summary.findings.error && (
                <div className="visual-qa-banner error" role="alert">
                  {summary.findings.error}
                </div>
              )}

              {summary.findings.tally.unverified > 0 && (
                <div className="visual-qa-banner warn" role="alert">
                  {VISUAL_QA_COPY.findings.unverifiedBanner} ({summary.findings.tally.unverified})
                </div>
              )}

              <div className="visual-qa-filters" role="group" aria-label={VISUAL_QA_COPY.findings.title}>
                {(
                  [
                    ['all', VISUAL_QA_COPY.findings.filters.all, summary.findings.tally.total],
                    ['open', VISUAL_QA_COPY.findings.filters.open, summary.findings.tally.open],
                    ['unverified', VISUAL_QA_COPY.findings.filters.unverified, summary.findings.tally.unverified],
                    ['settled', VISUAL_QA_COPY.findings.filters.settled, summary.findings.tally.settled],
                  ] as const
                ).map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={findingFilter === key}
                    className={'visual-qa-chip-btn' + (findingFilter === key ? ' on' : '')}
                    onClick={() => setFindingFilter(key)}
                  >
                    {label} ({count})
                  </button>
                ))}
              </div>

              {filteredItems.length === 0 ? (
                <div className="visual-qa-empty">
                  {allItems.length === 0 ? VISUAL_QA_COPY.findings.empty : VISUAL_QA_COPY.findings.emptyFiltered}
                </div>
              ) : (
                <ul className="visual-qa-findings">
                  {filteredItems.map((item) => {
                    const unverified = isUnverifiedItem(item);
                    const isSettling = settlingId === item.id;
                    return (
                      <li key={item.id} className={'visual-qa-finding' + (unverified ? ' unverified' : '')}>
                        <div className="visual-qa-finding-head">
                          <span className="visual-qa-finding-id">{item.id}</span>
                          <span
                            className={
                              'visual-qa-badge ' + (unverified ? 'warn' : item.state === 'open' ? 'bad' : 'ok')
                            }
                          >
                            {item.state}
                          </span>
                          {unverified && (
                            <span className="visual-qa-badge warn">{VISUAL_QA_COPY.findings.unverifiedBadge}</span>
                          )}
                          {item.shot && <span className="visual-qa-meta-row">{item.shot}</span>}
                        </div>
                        <p className="visual-qa-finding-text">{item.text}</p>
                        {item.state === 'open' && (
                          <div className="visual-qa-finding-actions">
                            <button
                              type="button"
                              className="quiet"
                              disabled={Boolean(busy) || isSettling}
                              onClick={() => void handleSettle(item, 'explained')}
                            >
                              {isSettling ? VISUAL_QA_COPY.findings.settling : VISUAL_QA_COPY.findings.settleBtn}
                            </button>
                            <button
                              type="button"
                              className="ghost"
                              disabled={Boolean(busy) || isSettling}
                              onClick={() => void handleSettle(item, 'dismissed')}
                            >
                              {VISUAL_QA_COPY.findings.dismissBtn}
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <VisualQaKeepRevertCard
              projectId={projectId}
              keepOrRevert={summary.keepOrRevert}
              rollbackTargets={summary.rollbackTargets}
              busy={busy}
              onRolledBack={onRolledBack}
              onRefresh={loadSummary}
            />

            <VisualQaMediaTabs projectId={projectId} version={version} artifacts={summary.artifacts} />
          </>
        )
      )}
    </section>
  );
}
