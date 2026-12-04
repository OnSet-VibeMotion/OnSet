import { useState } from 'react';
import { ApiError, errorText, post } from '../../api';
import type { Usage } from '../../types';
import { DiffDialog } from '../DiffDialog';
import { Icon } from '../Icon';
import { formatElapsed, splitAttachmentText, type TurnBlock } from './model';

export function clockOf(time?: string): string {
  if (!time) return '';
  const date = new Date(time);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * 一轮的用量拆成「新输入 / 缓存命中 / 输出」几段，没读到 token 时如实给空数组。
 * 口径与引擎的 tools.Usage 一致：input_tokens 是全部输入（含缓存命中与缓存写入），
 * cached_input_tokens 只是其中命中缓存（cache_read）的部分，所以「新输入」= 输入 − 缓存命中，
 * 不含 cache_read；缓存写入不是独立字段，留在「新输入」里——那些 token 这一轮确实新读了一遍，
 * 只是同时写进了缓存。旧账本与旧事件没有 cached 字段：按 0 处理，全部输入都算新输入，不显示缓存段。
 * showZero：编排工具确实上报过用量、只是数值为 0 时（取消轮可能在停止前报了零值），
 * 也照实摆出 0——「已上报」与「未上报」靠 usage 对象是否存在区分，不靠数值大小。
 * 按额度计费（credits）的工具本就不报 token，这时不摆 token 的 0，只显示额度。
 */
export function usageParts(usage: Usage, options: { showZero?: boolean } = {}): string[] {
  const input = usage.input_tokens ?? 0;
  const cached = usage.cached_input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const parts: string[] = [];
  if (input + output > 0 || (options.showZero && usage.credits == null)) {
    // 引擎保证 cached ≤ input；手写或损坏的旧数据越界时按 0 显示，不显示负数。
    parts.push(`新输入 ${Math.max(0, input - cached).toLocaleString()}`);
    if (cached > 0) parts.push(`缓存命中 ${cached.toLocaleString()}`);
    parts.push(`输出 ${output.toLocaleString()}`);
  }
  if (usage.credits != null) parts.push(`额度 ${usage.credits.toFixed(2)}`);
  return parts;
}

const changeLabels = { added: '新增', modified: '修改', deleted: '删除' } as const;

export interface TurnEndProps {
  turn: TurnBlock;
  latest: boolean;
  elapsed: number;
  stations?: Record<string, string[]>;
  onRetry: (text: string) => void;
  onOpenFile: (path: string) => void;
  onReverted: () => void;
}

export function TurnEnd(props: TurnEndProps) {
  const { turn } = props;
  const end = turn.end!;
  const changes = end.changes ?? [];
  const [expanded, setExpanded] = useState(false);
  const [diffPath, setDiffPath] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const shown = expanded ? changes : changes.slice(0, 4);
  const retryText = turn.user ? splitAttachmentText(turn.user.text ?? '').body : '';
  const parts = turn.usage ? usageParts(turn.usage) : [];
  const totalTokens = turn.usage ? (turn.usage.input_tokens ?? 0) + (turn.usage.output_tokens ?? 0) : 0;
  const revert = async () => {
    setWorking(true);
    setError('');
    try {
      await post(`/api/turns/${end.turn_id}/revert`);
      props.onReverted();
    } catch (err) {
      const paths =
        err instanceof ApiError && Array.isArray(err.body.paths) ? `：${(err.body.paths as string[]).join('、')}` : '';
      setError(errorText(err) + paths);
    } finally {
      setWorking(false);
    }
  };
  return (
    <div className="turn-end">
      {end.production_status === 'validated' && <p>本轮结束，已校验正式成片。</p>}
      {end.production_status === 'pending' && <p>本轮结束，成片待交付或校验。可从制作路线继续。</p>}
      {(turn.state === 'failed' || turn.state === 'interrupted') && (
        <section className="error-card" role="alert">
          <h4>
            <Icon name="alert" size={14} />
            {turn.state === 'failed' ? '运行失败' : '这一轮被中断了'}
          </h4>
          {end.text && <p>{end.text}</p>}
          {turn.state === 'interrupted' && !end.text && <p>Studio 重启时这一轮还在进行，AI 的进程已经不在了。</p>}
          {retryText && (
            <div className="actions">
              <button className="pill primary-pill" onClick={() => props.onRetry(retryText)}>
                重试
              </button>
            </div>
          )}
        </section>
      )}
      {turn.state === 'stopped' && (
        <p className="pause-line">
          <Icon name="pause" size={12} />
          已停止这一轮
          {turn.usage ? (
            <span className="mono" title="停止前编排工具已上报的用量">
              {usageParts(turn.usage, { showZero: true }).join(' · ')}
            </span>
          ) : (
            <span>（已取消，用量未上报）</span>
          )}
        </p>
      )}
      {changes.length > 0 && (
        <section className={'files-card turn-card' + (turn.reverted ? ' reverted' : '')} id={'turn-' + end.turn_id}>
          <header>
            <Icon name="file" size={12} />
            <span className="files-label">{turn.reverted ? '已回退这一轮' : '本轮改动'}</span>
            <span className="count">{changes.length}</span>
            <span className="files-summary ellipsis">{changes.map((c) => c.path.split('/').pop()).join('、')}</span>
            {!turn.reverted && (
              <button className="pill revert" id="revert-turn" disabled={working} onClick={revert}>
                回退本轮
              </button>
            )}
          </header>
          <ul>
            {shown.map((change) => (
              <li key={change.path}>
                <span className={'change ' + change.change}>{changeLabels[change.change]}</span>
                <button
                  className="link mono ellipsis"
                  onClick={() => (change.revertable ? setDiffPath(change.path) : props.onOpenFile(change.path))}
                  title={change.revertable ? '查看改动' : '媒体或大文件：只列出，不回退'}
                >
                  {change.path}
                </button>
                {!change.revertable && <span className="muted small">不回退</span>}
              </li>
            ))}
          </ul>
          {changes.length > 4 && (
            <button className="link small more" onClick={() => setExpanded(!expanded)}>
              {expanded ? '收起' : `还有 ${changes.length - 4} 个文件`}
            </button>
          )}
          {error && <p className="error-line">{error}</p>}
          {diffPath && <DiffDialog turnId={end.turn_id ?? ''} path={diffPath} onClose={() => setDiffPath('')} />}
        </section>
      )}
      {turn.state === 'done' && (
        <footer className={'done-line' + (props.latest ? ' latest' : '')}>
          <span>✓ 已完成</span>
          <span>{formatElapsed(props.elapsed)}</span>
          {parts.length > 0 && (
            <span
              className="mono"
              title={
                totalTokens > 0 ? `合计 ${totalTokens.toLocaleString()} tokens（输入含缓存命中与缓存写入）` : undefined
              }
            >
              {parts.join(' · ')}
            </span>
          )}
          {changes.length === 0 && <span>没有改动项目文件</span>}
          {(props.stations?.[end.turn_id ?? ''] ?? []).length > 0 && (
            <span className="turn-stations" title="这一轮推进到的制作环节">
              → {props.stations![end.turn_id ?? ''].join(' · ')}
            </span>
          )}
          <span>{clockOf(end.time)}</span>
        </footer>
      )}
    </div>
  );
}
