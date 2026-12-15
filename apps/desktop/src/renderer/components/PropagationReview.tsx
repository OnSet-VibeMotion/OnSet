import { useState } from 'react';
import { errorText } from '../api';
import type { ExamCell } from '../types';
import { ExamPlayer } from './ExamPlayer';

type Status = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
interface Finding {
  check: string;
  problem: string;
  incomplete?: boolean;
}
interface Candidate {
  generation: number;
  status: Status;
  decision?: { kind: 'adopted' | 'rejected'; at: string };
  original?: string;
  output?: string;
  audio?: ExamCell['preview_audio'];
  original_audio_matches?: boolean;
  before?: Finding[];
  after?: Finding[];
  snapshot?: number;
  recall?: { names: string[]; section: string; used: number; budget: number };
  renderer?: string;
  actual_model?: string;
  usage?: { input_tokens?: number; output_tokens?: number; credits?: number | null };
  seconds?: number;
  warning?: string;
  error?: string;
}
interface Target {
  scene_id: string;
  text: string;
  review: 'pending' | 'adopted' | 'rejected';
  review_error?: string;
  versions: Candidate[];
}
export interface Batch {
  id: string;
  lesson: string;
  description: string;
  rule: string;
  exam: string;
  created_at: string;
  applicable: number;
  task_id: string;
  targets: Target[];
}
type Action = 'start' | 'retry' | 'adopt' | 'reject';
export type Submit = (
  action: Action,
  scenes: string[],
  id?: string,
  name?: string,
  versions?: string[],
) => Promise<boolean>;
const statusText: Record<Status, string> = {
  queued: '排队中',
  running: '渲染中',
  succeeded: '候选已出片',
  failed: '渲染失败',
  cancelled: '已取消／中断',
};
export const latest = (row: Target) => row.versions[row.versions.length - 1];
export const active = (v: Candidate) => v.status === 'running' || v.status === 'queued';
const selectable = (row: Target) => row.review === 'pending' && latest(row).status === 'succeeded';
export const toggle = (values: string[], value: string) =>
  values.includes(value) ? values.filter((v) => v !== value) : [...values, value];

export function BatchReview({
  batch,
  submit,
  labels,
  version,
  disabled,
  enabled,
  focused,
}: {
  batch: Batch;
  submit: Submit;
  labels: Record<string, string>;
  version: number;
  disabled: boolean;
  enabled: boolean;
  focused: boolean;
}) {
  const [chosen, setChosen] = useState<Record<string, number | undefined>>({});
  const isPicked = (row: Target) => chosen[row.scene_id] === latest(row).generation && selectable(row);
  const picked = batch.targets.filter(isPicked);
  const versions = batch.targets.flatMap((r) => r.versions);
  const adopted = batch.targets.filter((r) => r.review === 'adopted').length;
  const rejected = batch.targets.filter((r) => r.review === 'rejected').length;
  const ready = batch.targets.filter((r) => latest(r).status === 'succeeded').length;
  const done = batch.targets.filter((r) => !active(latest(r))).length;
  const findings = versions.filter((v) => v.status === 'succeeded');
  const compare = (side: 'before' | 'after') =>
    findings.flatMap((v) => v[side] ?? []).filter((p) => !p.incomplete).length;
  const usage = versions.map((v) => v.usage).filter((u) => !!u);
  return (
    <details className="memory-advanced" open={focused || undefined}>
      <summary>
        {batch.description || batch.lesson} · {batch.created_at.slice(0, 10)} · 已出片 {ready}/{batch.targets.length} ·
        已采用 {adopted} · 已拒绝 {rejected}
      </summary>
      <div className="memory-advanced-body">
        <p>
          来源考试 {batch.exam} · 适用镜头 {batch.applicable} · 已处理 {done}/{batch.targets.length} · 生成{' '}
          {findings.length} 版 · 累计 {Math.round(versions.reduce((n, v) => n + (v.seconds ?? 0), 0))} 秒
        </p>
        {usage.length > 0 && (
          <p>
            已上报用量 {usage.reduce((n, u) => n + (u.input_tokens ?? 0), 0).toLocaleString()} 输入 /{' '}
            {usage.reduce((n, u) => n + (u.output_tokens ?? 0), 0).toLocaleString()} 输出 token
            {usage.some((u) => u.credits != null) && ` · ${usage.reduce((n, u) => n + (u.credits ?? 0), 0)} 积分`}
          </p>
        )}
        {findings.length > 0 && (
          <p>
            已出片版本可核实的机器检查问题数 {compare('before')} → {compare('after')}。
          </p>
        )}
        {adopted > 0 && <p role="status">采用新版后，请在成片页重新拼接并检查，再确认成片。</p>}
        <details>
          <summary>查看推广规则</summary>
          <p className="propagation-rule">{batch.rule}</p>
        </details>
        {batch.targets.some(selectable) && (
          <button
            disabled={!enabled || disabled || !picked.length}
            onClick={() =>
              void submit(
                'adopt',
                picked.map((row) => row.scene_id),
                batch.id,
                undefined,
                picked.map((row) => String(latest(row).generation)),
              )
            }
          >
            采用所选 {picked.length} 个新版
          </button>
        )}
        {batch.targets.map((row) => (
          <TargetReview
            key={row.scene_id}
            row={row}
            batch={batch.id}
            version={version}
            labels={labels}
            picked={isPicked(row)}
            select={() => setChosen({ ...chosen, [row.scene_id]: isPicked(row) ? undefined : latest(row).generation })}
            disabled={disabled}
            enabled={enabled}
            submit={submit}
          />
        ))}
      </div>
    </details>
  );
}

function TargetReview({
  row,
  batch,
  picked,
  select,
  labels,
  version,
  enabled,
  disabled,
  submit,
}: {
  row: Target;
  batch: string;
  picked: boolean;
  select: () => void;
  labels: Record<string, string>;
  version: number;
  enabled: boolean;
  disabled: boolean;
  submit: Submit;
}) {
  const v = latest(row);
  const [preview, setPreview] = useState<number>();
  const shown = row.versions.find((candidate) => candidate.generation === preview);
  return (
    <article className="memory-section">
      <h4>
        {row.scene_id} · {statusText[v.status]}
        {row.review === 'adopted'
          ? ' · 已采用'
          : row.review === 'rejected'
            ? ' · 已保留原版'
            : v.status === 'succeeded'
              ? ' · 待确认'
              : ''}
      </h4>
      <p>{row.text}</p>
      {v.error && <p role="status">{errorText(v.error)}</p>}
      {v.warning && <p role="status">{errorText(v.warning)}</p>}
      {row.review_error && <p role="alert">{errorText(row.review_error)}</p>}
      {row.versions
        .filter((c) => c.status === 'succeeded')
        .map((c) => (
          <button
            key={c.generation}
            aria-pressed={preview === c.generation}
            onClick={() => setPreview(preview === c.generation ? undefined : c.generation)}
          >
            对照第 {c.generation} 版
            {c.decision?.kind === 'rejected' ? ' · 已保留原版' : c.decision?.kind === 'adopted' ? ' · 已采用' : ''}
          </button>
        ))}
      {shown && (
        <CandidatePreview
          key={shown.generation}
          scene={row.scene_id}
          candidate={shown}
          labels={labels}
          version={version}
        />
      )}
      <div className="memory-actions">
        {selectable(row) && (!shown || shown.generation === v.generation) && (
          <>
            <label>
              <input type="checkbox" checked={picked} disabled={!enabled || disabled} onChange={select} />
              选入批量采用
            </label>
            <button
              disabled={!enabled || disabled}
              onClick={() => void submit('adopt', [row.scene_id], batch, undefined, [String(v.generation)])}
            >
              采用新版
            </button>
            <button
              disabled={disabled}
              onClick={() => void submit('reject', [row.scene_id], batch, undefined, [String(v.generation)])}
            >
              保留原版
            </button>
          </>
        )}
        {selectable(row) && shown && shown.generation !== v.generation && (
          <p>请打开第 {v.generation} 版确认当前候选。</p>
        )}
        {row.review !== 'adopted' && !active(v) && (
          <button disabled={!enabled || disabled} onClick={() => void submit('retry', [row.scene_id], batch)}>
            重新生成候选
          </button>
        )}
      </div>
    </article>
  );
}

function CandidatePreview({
  scene,
  candidate,
  labels,
  version,
}: {
  scene: string;
  candidate: Candidate;
  labels: Record<string, string>;
  version: number;
}) {
  const side = (arm: ExamCell['arm'], output: string | undefined, problems: Finding[]): ExamCell => ({
    question: scene,
    renderer: candidate.renderer ?? '',
    model: candidate.actual_model,
    holdout: false,
    repeat: candidate.generation,
    seconds: candidate.seconds ?? 0,
    arm,
    outcome: 'succeeded',
    passed: problems.length === 0,
    incomplete: problems.some((p) => p.incomplete),
    problems: problems.length,
    checks: problems.map((p) => p.check),
    problem_texts: problems.map((p) => p.problem),
    output,
    preview_audio: arm === 'control' && candidate.original_audio_matches === false ? undefined : candidate.audio,
    audio_unavailable:
      arm === 'control' && candidate.original_audio_matches === false
        ? '原版的渲染记录与当前口播时间合同不完全一致，无法核实原版配音。'
        : undefined,
    recalled: arm === 'trial' ? candidate.recall?.names : undefined,
  });
  return (
    <>
      <p>画面来自实际制作的原版和候选，差异可能来自多种渲染条件。机器检查只报告可检测的问题，视觉质量由你判断。</p>
      <details>
        <summary>新版实际带入的记忆 · 快照 #{candidate.snapshot}</summary>
        <p className="propagation-rule">{candidate.recall?.section}</p>
        <p>
          召回字数 {candidate.recall?.used} / {candidate.recall?.budget}
        </p>
      </details>
      <ExamPlayer
        control={side('control', candidate.original, candidate.before ?? [])}
        trial={side('trial', candidate.output, candidate.after ?? [])}
        labels={labels}
        version={version}
        propagation
      />
    </>
  );
}
