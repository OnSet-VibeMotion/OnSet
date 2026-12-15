import { useEffect, useState } from 'react';
import { api, errorText, post } from '../api';
import type { MemoryRow } from '../types';
import { active, type Batch, BatchReview, latest, type Submit, toggle } from './PropagationReview';

const endpoint = '/api/memory/propagation';
interface Match {
  scene_id: string;
  text: string;
  renderer: string;
  model: string;
  qualified: boolean;
  recalled: boolean;
  applied: boolean;
  eligible: boolean;
  match: string;
  reason: string;
}
interface Scan {
  name: string;
  project: string;
  digest: string;
  exam: string;
  snapshot: number;
  blocked: string;
  applicable: number;
  matches: Match[];
}

export function Propagation({
  lessons,
  enabled,
  labels,
  version,
}: {
  lessons: MemoryRow[];
  enabled: boolean;
  labels: Record<string, string>;
  version: number;
}) {
  const eligible = lessons.filter((m) => m.kind === 'lesson' && m.status === 'active' && m.verified_by?.length);
  const [name, setName] = useState('');
  const [scan, setScan] = useState<Scan>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [confirm, setConfirm] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [focus, setFocus] = useState('');
  const [task, setTask] = useState('');
  const [renderTask, setRenderTask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [historyRetry, setHistoryRetry] = useState(0);
  const runningBatch = batches.find((b) => b.targets.some((r) => active(latest(r))));
  const watching = Boolean(task) || !!runningBatch;

  useEffect(() => {
    let current = true;
    const refresh = async () => {
      try {
        const result = await api<{ batches: Batch[] }>(endpoint);
        if (current) {
          setBatches(result.batches);
          setHistoryError('');
        }
      } catch (err) {
        if (current) setHistoryError(errorText(err));
      }
      try {
        if (task) {
          const progress = await api<{ status: string; error?: string }>(`/api/tasks/${encodeURIComponent(task)}`);
          if (!current) return;
          if (['succeeded', 'failed', 'cancelled'].includes(progress.status)) {
            setTask('');
            if (progress.error) setError(errorText(progress.error));
          }
        }
      } catch (err) {
        if (current && task) setError(errorText(err));
      }
    };
    void refresh();
    const timer = watching ? window.setInterval(() => void refresh(), 1500) : undefined;
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [version, watching, task, historyRetry]);

  const find = async () => {
    setBusy(true);
    setError('');
    setConfirm(false);
    setChosen([]);
    setScan(undefined);
    try {
      setScan(await api<Scan>(`${endpoint}?name=${encodeURIComponent(name || eligible[0]?.name || '')}`));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const submit: Submit = async (action, scenes, id, lesson, versions) => {
    setBusy(true);
    setError('');
    try {
      const started = await post<{ id: string; task_id: string }>(endpoint, {
        action,
        scenes,
        id,
        name: lesson,
        versions,
        ...(action === 'start' ? { project: scan?.project, digest: scan?.digest } : {}),
      });
      setTask(started.task_id);
      setRenderTask(action === 'start' || action === 'retry');
      setFocus(started.id);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    try {
      await post(`/api/tasks/${encodeURIComponent(task || runningBatch?.task_id || '')}/cancel`);
    } catch (err) {
      setError(errorText(err));
    }
  };

  if (!eligible.length && !batches.length && !historyError && enabled) return null;
  const locked = busy || watching;
  return (
    <section className="memory-section" aria-label="考试经验推广">
      <h3>考试经验推广</h3>
      {historyError && (
        <div className="memory-actions">
          <p role="alert">读取推广历史失败：{historyError}</p>
          <button onClick={() => setHistoryRetry((retry) => retry + 1)}>重试读取推广历史</button>
        </div>
      )}
      {!enabled && <p role="status">当前项目关闭了记忆。可以查看历史记录，生成或采用候选需要先开启记忆。</p>}
      {enabled && !!eligible.length && (
        <div className="memory-actions">
          <label>
            已通过考试的经验{' '}
            <select
              disabled={busy}
              value={name || eligible[0]?.name}
              onChange={(e) => {
                setName(e.currentTarget.value);
                setScan(undefined);
                setConfirm(false);
                setChosen([]);
              }}
            >
              {eligible.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.description || m.name}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => void find()} disabled={busy}>
            推广到其他镜头
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {scan && (
        <div className="memory-application-results">
          <p>
            扫描 {scan.matches.length} 个正式镜头，{scan.applicable} 个其他镜头符合召回条件。
            {scan.exam && `来源考试 ${scan.exam} · 快照 #${scan.snapshot}`}
          </p>
          {scan.blocked && <p role="status">{scan.blocked}</p>}
          {!scan.blocked && (
            <div className="memory-actions">
              <button
                onClick={() => {
                  setChosen(scan.matches.filter((m) => m.eligible).map((m) => m.scene_id));
                  setConfirm(false);
                }}
              >
                全选可生成候选
              </button>
              <button
                onClick={() => {
                  setChosen([]);
                  setConfirm(false);
                }}
              >
                取消选择
              </button>
            </div>
          )}
          <ul>
            {scan.matches.map((m) => (
              <li key={m.scene_id}>
                <label>
                  <input
                    type="checkbox"
                    disabled={!m.eligible || locked}
                    checked={chosen.includes(m.scene_id)}
                    onChange={() => {
                      setChosen(toggle(chosen, m.scene_id));
                      setConfirm(false);
                    }}
                  />{' '}
                  <strong>{m.scene_id}</strong> {m.text}
                </label>
                <p className="small muted">
                  {m.renderer || '工具未配置'} · {m.model || '模型未知'} ·{' '}
                  {m.qualified ? '有合格原片' : '无已核实合格产物'} · {m.recalled ? '预算内可召回' : '当前未召回'} ·{' '}
                  {m.applied ? '已有同版本使用记录' : '暂无同版本使用记录'}
                </p>
                <p>{[m.match, m.reason].filter(Boolean).join(' · ')}</p>
              </li>
            ))}
          </ul>
          <p>待渲染 {chosen.length} 个镜头。匹配条件表示可以召回，效果由你看过画面后判断。</p>
          {!scan.blocked && (
            <button
              className="primary"
              disabled={locked || !chosen.length}
              onClick={() => {
                if (!confirm) {
                  setConfirm(true);
                  return;
                }
                void submit('start', chosen, undefined, scan.name).then((ok) => {
                  if (ok) {
                    setConfirm(false);
                    setScan(undefined);
                  }
                });
              }}
            >
              {confirm ? `确认渲染 ${chosen.length} 个候选` : '生成所选候选'}
            </button>
          )}
        </div>
      )}
      {watching && (
        <p role="status">
          推广任务处理中{' '}
          {(runningBatch || renderTask) && <button onClick={() => void cancel()}>取消当前推广任务</button>}
        </p>
      )}
      {batches.map((batch) => (
        <BatchReview
          key={batch.id}
          batch={batch}
          submit={submit}
          labels={labels}
          version={version}
          disabled={locked}
          enabled={enabled}
          focused={focus === batch.id}
        />
      ))}
    </section>
  );
}
