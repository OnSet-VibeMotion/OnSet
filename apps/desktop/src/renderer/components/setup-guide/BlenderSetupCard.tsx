import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../../api';
import type { BlenderStatus } from '../../types';
import './blender-setup.css';

type CopyTarget = 'blender' | 'skills' | null;

function BlenderMark() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="m12 2 8 4.5v9L12 20l-8-4.5v-9L12 2Z" />
      <path d="m4 6.5 8 4.6 8-4.6M12 11v9M8 4.3l8 4.5" />
    </svg>
  );
}

/** Optional engine setup. It never contributes to the required-crew missing count. */
export function BlenderSetupCard() {
  const [status, setStatus] = useState<BlenderStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [copyError, setCopyError] = useState('');
  const [copied, setCopied] = useState<CopyTarget>(null);
  const desktop = window.onset?.desktop === true;

  const check = useCallback(
    async (refresh = false) => {
      if (!desktop) return;
      setChecking(true);
      setError('');
      try {
        setStatus(await api<BlenderStatus>(`/api/setup/blender${refresh ? '?refresh=1' : ''}`));
      } catch (cause) {
        setError(errorText(cause));
      } finally {
        setChecking(false);
      }
    },
    [desktop],
  );

  useEffect(() => {
    void check();
  }, [check]);

  if (!desktop) return null;

  const copy = async (target: Exclude<CopyTarget, null>, command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      setCopyError('');
      setCopied(target);
      window.setTimeout(() => setCopied((current) => (current === target ? null : current)), 1400);
    } catch {
      setCopyError('剪贴板不可用，请选中命令手动复制。');
    }
  };
  const platform = window.onset?.platform ?? '';
  const hint = status?.install.find((item) => item.platform === platform) ?? status?.install[0];
  const state = status?.state ?? 'missing';
  const label =
    checking && !status
      ? '正在检查'
      : error && !status
        ? '未检查'
        : state === 'installed'
          ? '已就绪'
          : state === 'unsupported'
            ? status?.version
              ? '需升级'
              : '不可用'
            : '未安装';

  return (
    <section className={`blender-setup-card ${state}`} aria-label="Blender 可选 3D 后端">
      <div className="blender-setup-heading">
        <span className="blender-setup-mark">
          <BlenderMark />
        </span>
        <div className="blender-setup-title">
          <strong>
            Blender 3D <span>可选</span>
          </strong>
          <p>Cycles 写实产品、EEVEE 墨线建筑；未安装也能用 Three.js 回退。</p>
        </div>
        <span className={`blender-setup-state ${state}`}>{label}</span>
        <button
          type="button"
          className="setup-link blender-refresh"
          disabled={checking}
          onClick={() => void check(true)}
        >
          {checking ? '检查中…' : '重新检查'}
        </button>
      </div>

      {status && (
        <div className="blender-setup-body">
          <p className="blender-setup-message">{status.message}</p>
          {status.executable && (
            <code className="blender-setup-path" title={status.executable}>
              {status.executable}
            </code>
          )}
          {state !== 'installed' && hint && (
            <div className="blender-install-row">
              <span>{hint.label}</span>
              <code>{hint.command}</code>
              <button type="button" className="ghost" onClick={() => void copy('blender', hint.command)}>
                {copied === 'blender' ? '已复制' : '复制安装命令'}
              </button>
            </div>
          )}
          <div className="blender-setup-links">
            {state !== 'installed' && (
              <a href={status.download_url} target="_blank" rel="noreferrer">
                打开 Blender 下载与安装指南
              </a>
            )}
            <a href={status.skills_url} target="_blank" rel="noreferrer">
              完整技能包说明（28 技能 / 45 工具）
            </a>
          </div>
          <details className="blender-skills-details">
            <summary>需要完整上游技能包时</summary>
            <p>在目标项目的终端里运行；它与 Blender 都可独立安装，不随片场自动下载。</p>
            <div className="blender-install-row">
              <code>{status.skills_command}</code>
              <button type="button" className="ghost" onClick={() => void copy('skills', status.skills_command)}>
                {copied === 'skills' ? '已复制' : '复制技能包命令'}
              </button>
            </div>
          </details>
        </div>
      )}
      {error && (
        <p className="blender-setup-error" role="status">
          {error}
        </p>
      )}
      {copyError && (
        <p className="blender-setup-error" role="status">
          {copyError}
        </p>
      )}
      <span className="blender-copy-live" aria-live="polite">
        {copied ? '命令已复制到剪贴板' : ''}
      </span>
    </section>
  );
}
