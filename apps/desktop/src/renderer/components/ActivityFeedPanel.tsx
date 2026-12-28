import { useCallback, useEffect, useState } from 'react';
import { errorText, fetchActivityDiff, fetchProjectActivities, rollbackProjectActivity } from '../api';
import type { ActivityDiffResponse, ActivityListItem } from '../types';
import { Icon } from './Icon';
import '../activity-feed.css';

export interface ActivityFeedPanelProps {
  projectId: string;
  version?: number;
  busy?: string;
  onRolledBack?: (restoredFiles: string[]) => void;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function ActivityFeedPanel({ projectId, version = 0, busy = '', onRolledBack }: ActivityFeedPanelProps) {
  const [items, setItems] = useState<ActivityListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');

  const [expandedDiffs, setExpandedDiffs] = useState<Record<string, boolean>>({});
  const [diffCache, setDiffCache] = useState<Record<string, ActivityDiffResponse>>({});
  const [diffLoading, setDiffLoading] = useState<Record<string, boolean>>({});
  const [diffError, setDiffError] = useState<Record<string, string>>({});

  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<{ entryId: string; files: string[] } | null>(null);
  const [rollingId, setRollingId] = useState<string | null>(null);

  const loadActivities = useCallback(async () => {
    if (!projectId) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await fetchProjectActivities(projectId);
      setItems(res.activities ?? []);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setDiffCache({});
    setExpandedDiffs({});
    setConfirmId(null);
    setConflictState(null);
    void loadActivities();
  }, [projectId, version, loadActivities]);

  const toggleDiff = async (entryId: string) => {
    const nextOpen = !expandedDiffs[entryId];
    setExpandedDiffs((prev) => ({ ...prev, [entryId]: nextOpen }));
    if (!nextOpen || diffCache[entryId] || !projectId) return;

    setDiffLoading((prev) => ({ ...prev, [entryId]: true }));
    setDiffError((prev) => ({ ...prev, [entryId]: '' }));
    try {
      const diff = await fetchActivityDiff(projectId, entryId);
      setDiffCache((prev) => ({ ...prev, [entryId]: diff }));
    } catch (err) {
      setDiffError((prev) => ({ ...prev, [entryId]: errorText(err) }));
    } finally {
      setDiffLoading((prev) => ({ ...prev, [entryId]: false }));
    }
  };

  const executeRollback = async (entryId: string, force: boolean) => {
    if (!projectId) return;
    setRollingId(entryId);
    setError('');
    setStatusMessage('');
    try {
      const result = await rollbackProjectActivity(projectId, entryId, { force });
      if (!result.ok && result.conflict) {
        setConfirmId(null);
        setConflictState({ entryId, files: result.conflictedFiles });
        return;
      }
      setConfirmId(null);
      setConflictState(null);
      const count = result.restoredFiles?.length ?? 0;
      setStatusMessage(`已撤回此步（恢复 ${count} 个文件） / Rolled back (${count} files restored)`);
      await loadActivities();
      onRolledBack?.(result.restoredFiles ?? []);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRollingId(null);
    }
  };

  return (
    <section className="activity-feed" aria-label="活动时间线 / Activity Timeline">
      <header className="activity-feed-head">
        <div className="activity-feed-title">
          <h2>活动时间线 · Activity Timeline</h2>
          <span className="activity-feed-sub">
            查看每步改动差异并支持单步原子撤回 / Inspect diffs & atomic rollback
          </span>
        </div>
        <button
          type="button"
          className="ghost"
          onClick={() => void loadActivities()}
          disabled={loading || !projectId}
          aria-label="刷新活动记录 / Refresh"
        >
          <Icon name="rotate" size={12} />
          <span>刷新 / Refresh</span>
        </button>
      </header>

      {error && (
        <div className="activity-feed-banner error" role="alert">
          {error}
        </div>
      )}
      {statusMessage && (
        <div className="activity-feed-banner status" role="status">
          {statusMessage}
        </div>
      )}

      {!projectId ? (
        <div className="activity-feed-empty">请先打开一个项目 / Open a project to view activity.</div>
      ) : loading && items.length === 0 ? (
        <div className="activity-feed-empty">正在加载活动记录… / Loading activity…</div>
      ) : items.length === 0 ? (
        <div className="activity-feed-empty">暂无活动记录 / No activity recorded yet.</div>
      ) : (
        <ol className="activity-feed-list">
          {items.map((item) => {
            const diffOpen = Boolean(expandedDiffs[item.id]);
            const diff = diffCache[item.id];
            const isConfirming = confirmId === item.id;
            const conflict = conflictState?.entryId === item.id ? conflictState : null;
            const isRolling = rollingId === item.id;

            return (
              <li key={item.id} className={'activity-feed-card' + (item.revertedBy ? ' reverted' : '')}>
                <div className="activity-feed-meta">
                  <span className="activity-feed-actor">{item.actor}</span>
                  <span className="activity-feed-action">{item.action}</span>
                  {item.revertedBy && <span className="activity-feed-tag reverted">已撤回 / Reverted</span>}
                  {item.revertedEntryId && <span className="activity-feed-tag">撤回自 {item.revertedEntryId}</span>}
                  <time className="activity-feed-time" dateTime={item.timestamp} title={item.timestamp}>
                    {formatTimestamp(item.timestamp)}
                  </time>
                </div>

                <p className="activity-feed-summary">{item.summary}</p>

                {item.files.length > 0 && (
                  <div className="activity-feed-files">
                    {item.files.map((file) => (
                      <span key={`${item.id}:${file.path}`} className="activity-feed-chip" title={file.path}>
                        <span className="activity-feed-chip-path">{file.path}</span>
                        {file.binary || file.oversized ? (
                          <span className="activity-feed-chip-skip">
                            {file.oversized ? '超大 / Oversized' : '二进制 / Binary'}
                          </span>
                        ) : (
                          <>
                            <span className="activity-feed-chip-add">+{file.linesAdded}</span>
                            <span className="activity-feed-chip-del">-{file.linesRemoved}</span>
                          </>
                        )}
                      </span>
                    ))}
                  </div>
                )}

                <div className="activity-feed-actions">
                  <button
                    type="button"
                    className="quiet"
                    aria-expanded={diffOpen}
                    onClick={() => void toggleDiff(item.id)}
                  >
                    <Icon name="file" size={11} />
                    <span>{diffOpen ? '收起 Diff / Hide Diff' : '查看 Diff / View Diff'}</span>
                  </button>

                  {item.canRollback && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={Boolean(busy) || isRolling}
                      onClick={() => {
                        setConflictState(null);
                        setConfirmId(isConfirming ? null : item.id);
                      }}
                    >
                      <Icon name="undo" size={11} />
                      <span>撤回此步 / Rollback</span>
                    </button>
                  )}
                </div>

                {isConfirming && (
                  <div className="activity-feed-confirm" role="region" aria-label="确认撤回">
                    <span>确认撤回此步改动？将原子恢复改动前快照。 / Confirm atomic rollback of this step?</span>
                    <div className="activity-feed-inline-btns">
                      <button
                        type="button"
                        className="primary"
                        disabled={isRolling}
                        onClick={() => void executeRollback(item.id, false)}
                      >
                        {isRolling ? '撤回中… / Rolling back…' : '确认撤回 / Confirm'}
                      </button>
                      <button type="button" className="ghost" disabled={isRolling} onClick={() => setConfirmId(null)}>
                        取消 / Cancel
                      </button>
                    </div>
                  </div>
                )}

                {conflict && (
                  <div className="activity-feed-conflict" role="alert">
                    <span className="activity-feed-conflict-title">
                      检测到外部改动冲突 / External modification conflict detected:
                    </span>
                    <ul className="activity-feed-conflict-list">
                      {conflict.files.map((filePath) => (
                        <li key={filePath}>{filePath}</li>
                      ))}
                    </ul>
                    <div className="activity-feed-inline-btns">
                      <button
                        type="button"
                        className="activity-feed-danger"
                        disabled={isRolling}
                        onClick={() => void executeRollback(item.id, true)}
                      >
                        {isRolling ? '强制撤回中…' : '强制撤回 / Force Rollback'}
                      </button>
                      <button
                        type="button"
                        className="ghost"
                        disabled={isRolling}
                        onClick={() => setConflictState(null)}
                      >
                        取消 / Cancel
                      </button>
                    </div>
                  </div>
                )}

                {diffOpen && (
                  <div className="activity-feed-diff">
                    {diffLoading[item.id] && (
                      <div className="activity-feed-diff-note">正在加载差异… / Loading diff…</div>
                    )}
                    {diffError[item.id] && (
                      <div className="activity-feed-banner error" role="alert">
                        {diffError[item.id]}
                      </div>
                    )}
                    {diff?.files.map((file) => (
                      <div key={file.path} className="activity-feed-diff-file">
                        <div className="activity-feed-diff-file-head">
                          <span>{file.path}</span>
                          <span>
                            {file.status} (+{file.linesAdded}/-{file.linesRemoved})
                          </span>
                        </div>
                        {file.binary || file.oversized ? (
                          <div className="activity-feed-diff-note">
                            {file.oversized
                              ? '文件超过 2 MiB，跳过文本差异 / Oversized file skipped.'
                              : '二进制文件，跳过文本差异 / Binary file skipped.'}
                          </div>
                        ) : file.hunks.length === 0 ? (
                          <div className="activity-feed-diff-note">无文本行差异 / No text line changes.</div>
                        ) : (
                          <pre className="activity-feed-diff-pre">
                            {file.hunks.map((hunk, hIdx) => (
                              <div key={`${file.path}-h-${hIdx}`}>
                                <div className="activity-feed-diff-hunk">{hunk.header}</div>
                                {hunk.lines.map((line, lIdx) => (
                                  <div
                                    key={`${file.path}-h-${hIdx}-l-${lIdx}`}
                                    className={`activity-feed-diff-line ${line.type}`}
                                  >
                                    {line.prefix}
                                    {line.content}
                                  </div>
                                ))}
                              </div>
                            ))}
                          </pre>
                        )}
                        {file.truncated && (
                          <div className="activity-feed-diff-note">差异过长已截断 / Diff output truncated.</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
