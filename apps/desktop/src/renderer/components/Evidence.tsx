import { useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../api';
import '../evidence.css';
import type { MemoryRow, MemoryState, RunStats, RunSummary, Scene } from '../types';
import { evidenceDate as day, EvidenceContrast } from './EvidenceContrast';
import { ExamProgressPanel } from './ExamProgress';
import { LearningSection } from './Learning';
import type { RunAction, Tab } from './Preview';
import { Propagation } from './Propagation';
import '../memory.css';

interface Props {
  version: number;
  run: RunAction;
  onOpen: (tab: Tab) => void;
  scenes?: Scene[];
  sceneId?: string;
}

/**
 * 进化页：把「它学到了什么、学了之后好在哪、不好能不能退回」排成一页。
 * 从上到下是同一个镜头带与不带一条经验的两段画面、这条经验本身、两批渲染的对比、存档与回退。
 * 考试、生产推广和记忆快照分别由各自的接口读取。
 */
export function EvidenceTab({ version, run, onOpen, scenes = [], sceneId = '' }: Props) {
  const [state, setState] = useState<MemoryState | null>(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => setRefresh((n) => n + 1), 2000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let current = true;
    api<MemoryState>('/api/memory').then(
      (result) => {
        if (!current) return;
        setState(result);
        setError('');
      },
      (err) => {
        if (current) setError(errorText(err));
      },
    );
    return () => {
      current = false;
    };
  }, [version, refresh]);

  if (error) return <div className="empty">{error}</div>;
  if (!state) return <div className="empty">正在读取…</div>;

  // 只看有结果的考试：无效的一场没有可比的两组。
  const exams = state.exams.filter((e) => !e.verdict.invalid && e.cells.length > 0);
  const tested = state.memories.filter(
    (m) => m.kind === 'lesson' && m.status === 'active' && (m.verified_by?.length ?? 0) > 0,
  );

  return (
    <div className="evidence">
      <header className="evidence-head">
        <span className="eyebrow">进化 · 看对照，也看依据</span>
        <h2>它学到了什么</h2>
        <p>
          渲染里出过的问题会被整理成试用经验。技术问题用带与不带经验的两组渲染检查，构图、节奏等观看体验由你看过对照后判断。
          每次变化都存一份，随时能退回上一版。
        </p>
      </header>

      <ExamProgressPanel state={state} />
      {state.exams
        .filter((e) => e.verdict.invalid)
        .map((e) => (
          <section className="evidence-section" key={e.id}>
            <h3>{e.id} · 考试无效</h3>
            <p>未改变记忆状态。{e.verdict.reasons.join('；')}</p>
            {e.cells
              .filter((c) => c.invalid)
              .map((c) => (
                <p key={`${c.question}-${c.renderer}-${c.arm}-${c.repeat}`}>
                  {c.question} · {c.renderer} · {c.arm === 'control' ? '对照组' : '试用组'}：{c.error || '执行失败'}
                </p>
              ))}
          </section>
        ))}
      {exams.length === 0 ? (
        <section className="evidence-empty">
          <h3>还没有考过试的经验</h3>
          <p>成片确认可用后会整理出新经验；在「记忆」页点「考试」，这里就会出现带与不带的两段画面。</p>
          <button onClick={() => onOpen('memory')}>去记忆页</button>
        </section>
      ) : (
        <EvidenceContrast
          exams={exams}
          memories={state.memories}
          labels={state.labels?.checks ?? {}}
          featureLabels={state.labels?.features ?? {}}
          renderer={state.renderer || 'claude'}
          run={run}
          version={version}
          tested={tested.length}
        />
      )}

      <Propagation
        key={state.project}
        lessons={tested}
        enabled={state.enabled}
        labels={state.labels?.checks ?? {}}
        version={version}
      />

      <LearningSection
        version={version}
        scenes={scenes}
        sceneId={sceneId}
        run={run}
        onAudition={() => onOpen('audition')}
      />

      <Runs runs={state.runs_all ?? state.runs} project={state.project ?? ''} />

      <Archive state={state} run={run} />
    </div>
  );
}

const perScene = (total: number, s: RunStats) => (s.scenes ? total / s.scenes : 0);
const fixed = (v: number) => (Math.round(v * 10) / 10).toString();
const minutes = (s: RunStats) => `${fixed(perScene(s.seconds, s) / 60)} 分钟`;
const tokens = (s: RunStats) => {
  const each = perScene(s.input_tokens + s.output_tokens, s);
  return each ? `${fixed(each / 10000)} 万` : '—';
};

/** 两批渲染并排。主指标是每个镜头查出的问题数：一次就渲染成功的比例本来就接近满分，比不出差别。 */
function Runs({ runs, project }: { runs: RunSummary[]; project: string }) {
  const usable = useMemo(() => runs.filter((r) => r.scenes > 0), [runs]);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  if (usable.length < 2) return null;
  // 缺省比最近两批像样的渲染：只重渲染一两个镜头的批次说明不了什么，有的话先跳过。
  const batches = usable.filter((r) => r.scenes >= 3);
  const recent = batches.length >= 2 ? batches : usable;
  const a = usable.find((r) => r.run === first) ?? recent[recent.length - 2];
  const b = usable.find((r) => r.run === second) ?? recent[recent.length - 1];
  const name = (r: RunSummary) =>
    `${day(r.started_at)} · ${r.scenes} 个镜头${r.project && r.project !== project ? ` · ${r.project}` : ''}`;
  const picker = (value: RunSummary, set: (run: string) => void, label: string) => (
    <select value={value.run} aria-label={label} onChange={(e) => set(e.currentTarget.value)}>
      {usable.map((r) => (
        <option key={r.run} value={r.run}>
          {name(r)}
        </option>
      ))}
    </select>
  );
  const row = (label: string, from: string, to: string, change: number) => (
    <li className={change < 0 ? 'better' : change > 0 ? 'worse' : ''}>
      <span>{label}</span>
      <strong>
        {from} <i>→</i> {to}
      </strong>
    </li>
  );
  const problems = (s: RunStats) => perScene(s.problems, s);
  return (
    <section className="evidence-section">
      <div className="evidence-bar">
        <h3>两次渲染放在一起</h3>
        <span className="spacer" />
        {picker(a, setFirst, '第一次')}
        <span className="muted">对</span>
        {picker(b, setSecond, '第二次')}
      </div>
      <ul className="evidence-deltas">
        {row('每个镜头查出的问题', fixed(problems(a)), fixed(problems(b)), problems(b) - problems(a))}
        {row('重来的次数', String(a.retries), String(b.retries), b.retries - a.retries)}
        {row('每个镜头用时', minutes(a), minutes(b), perScene(b.seconds, b) - perScene(a.seconds, a))}
        {row('每个镜头的用量', tokens(a), tokens(b), 0)}
        {row('每个镜头带上的提醒', `${fixed(a.recalled)} 条`, `${fixed(b.recalled)} 条`, 0)}
      </ul>
      <p className="small muted evidence-note">每点一次渲染算一批。两批的镜头不一定相同，数字按每个镜头平均。</p>
    </section>
  );
}

/** 存档的说明里把记忆的内部名字换成它的一句话说明，去掉存档号与考试编号。 */
function plain(summary: string, memories: MemoryRow[]): string {
  let text = summary.replace(/^快照 #\d+：/, '').replace(/（exam-\d+ 通过）/, '（考试通过）');
  for (const m of memories) {
    if (!text.includes(m.name)) continue;
    // 「记住偏好 名字：说明」这类已经带说明的，只去掉名字。
    text = text.includes(m.name + '：')
      ? text.replace(m.name + '：', '')
      : text.replace(m.name, `「${m.description}」`);
  }
  return text;
}

/** 存档与回退：每一份存档写着它为什么产生，点两下退回去。 */
function Archive({ state, run }: { state: MemoryState; run: RunAction }) {
  const [armed, setArmed] = useState(0);
  const current = state.status.snapshot;
  const saves = state.timeline
    .filter((e) => e.type === 'snapshot' && (e.snapshot ?? 0) > 0)
    .sort((x, y) => (y.snapshot ?? 0) - (x.snapshot ?? 0))
    .slice(0, 8);
  if (saves.length === 0) return null;
  return (
    <section className="evidence-section">
      <h3>每一步都能退回</h3>
      <ol className="evidence-archive">
        {saves.map((e) => {
          const id = e.snapshot ?? 0;
          return (
            <li key={id} className={id === current ? 'now' : ''}>
              <span className="evidence-save">#{id}</span>
              <span className="evidence-why" title={e.summary}>
                {plain(e.summary, state.memories)}
              </span>
              <span className="muted small">{day(e.time)}</span>
              {id === current ? (
                <span className="evidence-chip on">现在用的</span>
              ) : (
                <button
                  className={armed === id ? 'armed' : 'ghost'}
                  onClick={() => {
                    if (armed !== id) return setArmed(id);
                    setArmed(0);
                    run('/api/memory/actions/rollback', { to: id });
                  }}
                >
                  {armed === id ? '再点一次确认' : '回到这一版'}
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <p className="small muted evidence-note">退回不删任何东西：它把那一版的内容再存成新的一份，之后还能退回来。</p>
    </section>
  );
}
