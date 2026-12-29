import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from '../../api';
import type { BlenderStatus } from '../../types';
import './blender-setup.css';

type CopyTarget = string | null;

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
          {status.extensions &&
            (() => {
              const extUnknown = status.extensions.probe_method === 'none' && status.extensions.detected.length === 0;
              return (
                <div className="blender-ext-section" aria-label="Blender 扩展 / Extensions">
                  <div className="blender-ext-head">
                    <span>已检测扩展 / Detected Extensions</span>
                    <span className="blender-ext-count">
                      {extUnknown ? '探测未知 / Unknown' : `${status.extensions.detected.length} 已安装 / installed`}
                    </span>
                  </div>
                  {status.extensions.detected.length > 0 ? (
                    <ul className="blender-ext-chips">
                      {status.extensions.detected.map((ext) => (
                        <li
                          key={`${ext.catalog_id ?? ext.id}`}
                          className={`blender-ext-chip${ext.enabled ? ' enabled' : ''}`}
                          title={ext.capabilities.length > 0 ? `${ext.id} · ${ext.capabilities.join(', ')}` : ext.id}
                        >
                          <span>{ext.name}</span>
                          {ext.version && <small>v{ext.version}</small>}
                        </li>
                      ))}
                    </ul>
                  ) : extUnknown ? (
                    <p className="blender-ext-empty">
                      {status.extensions.installed
                        ? '扩展探测失败或未执行，状态未知；请点击“重新检查”重试 / Extension probe failed or was skipped (unknown); click Recheck to retry.'
                        : '未安装 Blender，扩展状态未知；安装后请点击“重新检查” / Blender is not installed; extension status is unknown — click Recheck after installing.'}
                    </p>
                  ) : (
                    <p className="blender-ext-empty">
                      未检测到已安装的推荐扩展 / No recommended extensions detected yet.
                    </p>
                  )}
                  {status.extensions.missing_recommended.length > 0 && (
                    <details className="blender-ext-details">
                      <summary>
                        推荐扩展与官方安装命令 / Recommended Extensions ({status.extensions.missing_recommended.length})
                      </summary>
                      <p className="blender-ext-empty">
                        仅只读探测，不内置 GPL 代码 / Read-only detection only; zero bundled GPL code.
                      </p>
                      <div className="blender-ext-list">
                        {status.extensions.missing_recommended.map((ext) => {
                          const target = `ext:${ext.id}`;
                          return (
                            <div key={ext.id} className="blender-ext-item">
                              <div className="blender-ext-meta">
                                <strong>{ext.name}</strong>
                                <span className="blender-ext-license">{ext.license}</span>
                                <a href={ext.official_url} target="_blank" rel="noreferrer">
                                  官方页 / Official
                                </a>
                              </div>
                              {ext.capabilities.length > 0 && (
                                <span className="blender-ext-caps">{ext.capabilities.join(' · ')}</span>
                              )}
                              <div className="blender-install-row">
                                <code>{ext.install_command}</code>
                                <button
                                  type="button"
                                  className="ghost"
                                  onClick={() => void copy(target, ext.install_command)}
                                >
                                  {copied === target ? '已复制 / Copied' : '复制命令 / Copy'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </details>
                  )}
                </div>
              );
            })()}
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
