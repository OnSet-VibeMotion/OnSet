import { useRef, useState } from 'react';
import type { ExamCell, ExamResult, MemoryRow } from '../types';
import { ExamPlayer as SidePlayer } from './ExamPlayer';
import { HumanAcceptance } from './HumanAcceptance';
import { MemoryApplications } from './MemoryApplications';
import type { RunAction } from './Preview';

export function evidenceDate(time: string) {
  const d = new Date(time);
  return Number.isNaN(d.getTime())
    ? time
    : `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 一场考试里一组的问题总数；通过的格子记 0。 */
function problemsOf(exam: ExamResult, arm: ExamCell['arm']): number {
  return exam.cells.filter((c) => c.arm === arm && !c.invalid).reduce((sum, c) => sum + (c.passed ? 0 : c.problems), 0);
}

export function EvidenceContrast({
  exams,
  memories,
  labels,
  version,
  tested,
  run,
  renderer: currentRenderer,
  featureLabels,
}: {
  exams: ExamResult[];
  memories: MemoryRow[];
  labels: Record<string, string>;
  version: number;
  tested: number;
  run: RunAction;
  renderer: string;
  featureLabels: Record<string, string>;
}) {
  const lessonsRef = useRef<HTMLElement>(null);
  const [examIndex, setExamIndex] = useState(() => {
    const accepted = exams.reduce((index, e, i) => (e.human_acceptance ? i : index), -1);
    return accepted >= 0 ? accepted : exams.length - 1;
  });
  const exam = exams[Math.min(examIndex, exams.length - 1)];
  const [questionID, setQuestionID] = useState(exam.questions[0]?.id ?? '');
  const question = exam.questions.find((q) => q.id === questionID) ?? exam.questions[0];
  const [renderer, setRenderer] = useState(exam.renderers[0] ?? '');
  const [repeat, setRepeat] = useState(1);
  const repeatsForPair = [
    ...new Set(exam.cells.filter((c) => c.question === question?.id && c.renderer === renderer).map((c) => c.repeat)),
  ].sort((a, b) => a - b);
  const selectedRepeat = repeatsForPair.includes(repeat) ? repeat : repeatsForPair[0];
  const pick = (arm: ExamCell['arm']) =>
    exam.cells.find(
      (c) => c.question === question?.id && c.renderer === renderer && c.arm === arm && c.repeat === selectedRepeat,
    ) ?? null;
  const control = pick('control');
  const trial = pick('trial');
  const before = problemsOf(exam, 'control');
  const after = problemsOf(exam, 'trial');
  const incomplete = exam.cells.some((c) => c.incomplete);
  const repeats = Math.max(1, ...exam.cells.map((c) => c.repeat));
  const models = [...new Set(exam.cells.map((c) => c.model).filter(Boolean))];
  const lessons = exam.trials.map((name) => memories.find((m) => m.name === name)).filter((m): m is MemoryRow => !!m);
  const bothPassed =
    !exam.verdict.needs_human &&
    !exam.verdict.pass &&
    exam.cells.length > 0 &&
    exam.cells.every((c) => c.passed && !c.invalid);
  const verdict = exam.human_acceptance
    ? '进化完成'
    : exam.cells.some((c) => c.incomplete)
      ? '检查依据不完整'
      : exam.verdict.needs_human
        ? '等你确认'
        : exam.verdict.pass
          ? '考试通过'
          : bothPassed
            ? '未发现额外改善'
            : '没有通过';
  const examinable = lessons.filter((m) => m.kind === 'lesson' && m.examinable);

  return (
    <>
      <ol className="evidence-figures" aria-label="这场考试的结果">
        <li>
          <strong className={incomplete ? 'evidence-verdict' : undefined}>
            {incomplete ? (
              '暂不能比较'
            ) : (
              <>
                {before} <i>→</i> {after}
              </>
            )}
          </strong>
          <span>{incomplete ? '检查依据不完整' : '查出的问题'}</span>
          <small>{exam.human_acceptance ? '机器检查 · 原始结果保留' : '同样的镜头，带上经验之前与之后'}</small>
        </li>
        <li className={exam.human_acceptance || exam.verdict.pass ? 'on' : ''}>
          <strong className="evidence-verdict">{verdict}</strong>
          <span>
            {exam.questions.length} 个镜头 × 每组 {repeats} 次
          </span>
          <small>
            {exam.human_acceptance
              ? '人工验收通过 · 经验继续生效'
              : exam.verdict.needs_human
                ? '有待核实的条件，本场未改变记忆状态'
                : exam.applied === 'promoted'
                  ? '待考经验已生效'
                  : exam.applied === 'rejected'
                    ? '待考经验未留下'
                    : '本场未改变记忆状态'}
          </small>
        </li>
        <li>
          <strong>{tested}</strong>
          <span>条经验考过试、正在用</span>
          <small>以后渲染相似的镜头会带上</small>
        </li>
      </ol>

      <HumanAcceptance exam={exam} />

      {examinable.length > 0 && (
        <section className="evidence-retest-call" aria-label="重考入口">
          <p>本场有 {examinable.length} 条经验可以重新考试。停用或未通过的经验，重考通过后才会恢复生效。</p>
          <button
            className="primary"
            onClick={() => lessonsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
          >
            查看并重考
          </button>
        </section>
      )}

      <section className="evidence-section">
        <div className="evidence-bar">
          <h3>同一个镜头，带与不带</h3>
          <span className="spacer" />
          {repeatsForPair.length > 1 && (
            <select
              aria-label="第几次重复"
              value={selectedRepeat}
              onChange={(e) => setRepeat(Number(e.currentTarget.value))}
            >
              {repeatsForPair.map((n) => (
                <option key={n} value={n}>
                  第 {n} 次
                </option>
              ))}
            </select>
          )}
          {exam.renderers.length > 1 && (
            <select value={renderer} aria-label="渲染工具" onChange={(e) => setRenderer(e.currentTarget.value)}>
              {exam.renderers.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          )}
          {exams.length > 1 && (
            <select
              value={examIndex}
              aria-label="哪一场考试"
              onChange={(e) => {
                const next = Number(e.currentTarget.value);
                setExamIndex(next);
                setQuestionID(exams[next].questions[0]?.id ?? '');
                setRenderer(exams[next].renderers[0] ?? '');
              }}
            >
              {exams.map((x, i) => (
                <option key={x.id} value={i}>
                  第 {i + 1} 场 · {evidenceDate(x.created_at)}
                  {x.human_acceptance ? ' · 进化完成' : ''}
                </option>
              ))}
            </select>
          )}
        </div>
        {exam.questions.length > 1 && (
          <div className="evidence-questions" role="tablist" aria-label="考试用的镜头">
            {exam.questions.map((q) => (
              <button
                key={q.id}
                role="tab"
                aria-selected={q.id === question?.id}
                className={q.id === question?.id ? 'armed' : 'ghost'}
                onClick={() => setQuestionID(q.id)}
              >
                {q.id} · {q.scene_id}
                {q.holdout ? ' · 留出镜头' : ''}
              </button>
            ))}
          </div>
        )}
        {question?.text && <p className="evidence-narration">「{question.text}」</p>}
        <SidePlayer
          key={exam.id + question?.id + renderer + selectedRepeat}
          control={control}
          trial={trial}
          labels={labels}
          version={version}
        />
        <p className="small muted">
          机器检查备注：对照 {exam.verdict.control_score} 分 → 试用 {exam.verdict.trial_score} 分。
          {exam.verdict.reasons.join('；')}
        </p>
        {exam.evaluation_note && <p role="status">{exam.evaluation_note}</p>}
        {bothPassed && (
          <p>
            两组都通过了本场检查，尚未证明经验带来额外改善。先核对检查是否覆盖原问题，再加入相关新镜头或做观看对照；重复相同满分题不能增加改善证据。
          </p>
        )}
        <p className="small muted evidence-note">
          {models.length > 0 ? `${models.join('、')} 渲染 · ` : ''}
          两组使用相同镜头输入，试用组按召回条件加入待考经验。多条合考的结果属于整组，不能证明每条经验单独有效。画面上每段文字的出现与停留时间由渲染方登记，机器按登记核对
          {exam.questions.some((q) => !q.holdout) ? '；考的是当初出过问题的镜头' : ''}。
        </p>
        <p className="small muted evidence-scope">
          {exam.questions.some((q) => q.holdout)
            ? '本场包含留出镜头，可检查新镜头是否退步；能否迁移到其他项目还要继续观察。'
            : '本场没有留出镜头，只能说明这些旧题上的表现，还没有新镜头的迁移证据。'}
          机器检查通过说明对应问题未被查出；画面是否更好，要看人的对照评价。
        </p>
      </section>

      <section className="evidence-section" ref={lessonsRef} aria-label="本场经验与重考">
        <h3>本场经验与重考 · {exam.trials.length} 条</h3>
        {lessons.length === 0 && <p className="small muted">这场考试的经验已经不在记忆库里了。</p>}
        {lessons.map((m) => (
          <article key={m.name} className="evidence-lesson">
            <div className="evidence-lesson-head">
              <p>{m.description}</p>
              <div className="evidence-lesson-actions">
                <span className={'evidence-chip' + (m.status === 'active' ? ' on' : '')}>
                  {statusName[m.status] ?? m.status}
                </span>
                {m.kind === 'lesson' && m.examinable && (
                  <button
                    className="primary"
                    onClick={() => {
                      const renderer = m.applies_when.renderers?.includes(currentRenderer)
                        ? currentRenderer
                        : m.applies_when.renderers?.[0] || currentRenderer;
                      void run('/api/memory/actions/exam', {
                        renderers: [renderer],
                        ...(m.status === 'trial' ? { trial: m.name } : { name: m.name }),
                      });
                    }}
                  >
                    {m.status === 'trial' ? '只考这条' : '重新考试'}
                  </button>
                )}
              </div>
            </div>
            <p className="small muted">
              从 {m.from_episodes?.length ?? 0} 次出过的问题里整理出来 · 管的是：
              {[...new Set(m.checked_by)].map((id) => labels[id] ?? id).join('、')}
            </p>
            <details>
              <summary>它对渲染方说了什么</summary>
              <pre>{m.body}</pre>
            </details>
            {m.kind === 'lesson' && <MemoryApplications memory={m} featureLabels={featureLabels} run={run} />}
          </article>
        ))}
      </section>
    </>
  );
}

const statusName: Record<string, string> = { active: '正在用', trial: '试用中', rejected: '没留下', dormant: '已停用' };
