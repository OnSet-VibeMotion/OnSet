import { useEffect, useState } from 'react';
import { api, errorText, post } from '../../api';
import type { SettingsResponse } from '../../types';
import {
  type BrandKitImportCandidate,
  type BrandKitsPayload,
  brandKitImportCandidates,
  readBrandIdentityState,
} from '../brandBumperKit';
import './brand-bumper-settings.css';

interface BrandBumperSettingsProps {
  data: SettingsResponse;
  onSaved: () => void;
}

/**
 * 设置页「成片品牌标识」自定义品牌身份配置卡：
 * 支持在「片场官方标识」与「自定义品牌 Logo」间切换，选取本地 .svg/.png/.webp/.jpg 或从 BrandKit 导入，
 * 并配置可选品牌名称、副标题与强调色（全局默认，供所有项目继承）。
 */
export function BrandBumperSettings({ data, onSaved }: BrandBumperSettingsProps) {
  const loaded = readBrandIdentityState(data, 'global');
  const [mode, setMode] = useState<'onset' | 'custom'>(loaded.mode);
  const [logoPath, setLogoPath] = useState(loaded.logoPath);
  const [title, setTitle] = useState(loaded.title);
  const [tagline, setTagline] = useState(loaded.tagline);
  const [accentColor, setAccentColor] = useState(loaded.accentColor);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [kits, setKits] = useState<BrandKitImportCandidate[] | null>(null);
  const [loadingKits, setLoadingKits] = useState(false);

  useEffect(() => {
    setMode(loaded.mode);
    setLogoPath(loaded.logoPath);
    setTitle(loaded.title);
    setTagline(loaded.tagline);
    setAccentColor(loaded.accentColor);
  }, [loaded.mode, loaded.logoPath, loaded.title, loaded.tagline, loaded.accentColor]);

  const dirty =
    mode !== loaded.mode ||
    logoPath.trim() !== loaded.logoPath ||
    title.trim() !== loaded.title ||
    tagline.trim() !== loaded.tagline ||
    accentColor.trim().toLowerCase() !== loaded.accentColor.toLowerCase();

  const saveEntries = async (entries: Array<[string, string]>, okMsg: string) => {
    setSaving(true);
    setError('');
    setStatus('');
    try {
      for (const [key, value] of entries) {
        await post('/api/settings/global', { key, value });
      }
      setStatus(okMsg);
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (mode === 'onset') {
      void saveEntries(
        [
          ['BRAND_LOGO_PATH', ''],
          ['BRAND_TITLE', ''],
          ['BRAND_TAGLINE', ''],
          ['BRAND_ACCENT_COLOR', ''],
        ],
        '已切换为片场官方标识 · Switched to OnSet Official',
      );
      return;
    }
    void saveEntries(
      [
        ['BRAND_LOGO_PATH', logoPath.trim()],
        ['BRAND_TITLE', title.trim()],
        ['BRAND_TAGLINE', tagline.trim()],
        ['BRAND_ACCENT_COLOR', accentColor.trim()],
      ],
      '已保存自定义品牌标识 · Saved custom brand identity',
    );
  };

  const handleReset = () => {
    setMode('onset');
    setLogoPath('');
    setTitle('');
    setTagline('');
    setAccentColor('');
    void saveEntries(
      [
        ['BRAND_LOGO_PATH', ''],
        ['BRAND_TITLE', ''],
        ['BRAND_TAGLINE', ''],
        ['BRAND_ACCENT_COLOR', ''],
      ],
      '已重置为片场官方标识 · Reset to OnSet Official',
    );
  };

  const handleBrowse = async () => {
    const picked = await window.onset?.selectBrandLogo?.(logoPath || undefined);
    if (picked) {
      setMode('custom');
      setLogoPath(picked);
      setStatus('');
      setError('');
    }
  };

  const handleLoadBrandKits = async () => {
    setLoadingKits(true);
    setError('');
    try {
      const payload = await api<BrandKitsPayload>('/api/brand-kits');
      const list = brandKitImportCandidates(payload, data.has_project);
      setKits(list);
      if (list.length === 1) {
        applyKitCandidate(list[0]!);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoadingKits(false);
    }
  };

  const applyKitCandidate = (cand: BrandKitImportCandidate) => {
    setMode('custom');
    if (cand.logoPath) setLogoPath(cand.logoPath);
    if (cand.title) setTitle(cand.title);
    if (cand.tagline) setTagline(cand.tagline);
    if (cand.accentColor) setAccentColor(cand.accentColor);
    setStatus(`已载入品牌包「${cand.title}」，点击保存生效`);
  };

  return (
    <div className="settings-card brand-identity-card" aria-label="自定义品牌标识设置">
      <div className="bi-head">
        <div>
          <strong>品牌标识来源 · Brand Identity Source</strong>
          <span>选择片场官方焦点取景标识，或导入你自己的 SVG / PNG / WebP / JPG 品牌 Logo。</span>
        </div>
        <div className="bi-mode-switch" role="radiogroup" aria-label="全局品牌标识来源">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'onset'}
            className={mode === 'onset' ? 'on' : ''}
            disabled={loaded.locked || saving}
            onClick={() => {
              setMode('onset');
              setStatus('');
            }}
          >
            片场官方标识 · OnSet
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'custom'}
            className={mode === 'custom' ? 'on' : ''}
            disabled={loaded.locked || saving}
            onClick={() => {
              setMode('custom');
              setStatus('');
            }}
          >
            自定义品牌 Logo · Custom
          </button>
        </div>
      </div>

      {loaded.locked && <p className="bi-note">当前有环境变量或项目 .env 锁定了品牌标识项，设置页改动可能被覆盖。</p>}

      {mode === 'custom' && (
        <div className="bi-form">
          <div className="bi-field">
            <label htmlFor="global-brand-logo">Logo 文件 · Logo File (.svg / .png / .webp / .jpg)</label>
            <div className="bi-file-row">
              <input
                id="global-brand-logo"
                type="text"
                aria-label="全局自定义品牌 Logo 文件"
                placeholder="/path/to/logo.svg 或 assets/brand/logo.png"
                value={logoPath}
                disabled={loaded.locked || saving}
                onChange={(e) => setLogoPath(e.target.value)}
              />
              {window.onset?.selectBrandLogo && (
                <button type="button" disabled={loaded.locked || saving} onClick={() => void handleBrowse()}>
                  选择文件 · Browse
                </button>
              )}
              <button
                type="button"
                disabled={loaded.locked || saving || loadingKits}
                onClick={() => void handleLoadBrandKits()}
              >
                {loadingKits ? '读取中…' : '从品牌包导入 · BrandKit'}
              </button>
            </div>
          </div>

          {kits && kits.length === 0 && (
            <p className="bi-note">尚未创建品牌包，可直接选择本地 Logo 文件或在「画风与品牌」中新建品牌包。</p>
          )}
          {kits && kits.length > 0 && (
            <div className="bi-kit-list" aria-label="可导入的品牌包列表">
              {kits.map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  className="chip"
                  disabled={saving}
                  onClick={() => applyKitCandidate(cand)}
                >
                  {cand.label}
                </button>
              ))}
            </div>
          )}

          <div className="bi-grid">
            <div className="bi-field">
              <label htmlFor="global-brand-title">品牌名称 · Brand Name（可选）</label>
              <input
                id="global-brand-title"
                type="text"
                aria-label="全局自定义品牌名称"
                placeholder="例如 Acme Studio（留空仅显示徽标）"
                maxLength={64}
                value={title}
                disabled={loaded.locked || saving}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div className="bi-field">
              <label htmlFor="global-brand-tagline">副标题 / 网址 · Tagline（可选）</label>
              <input
                id="global-brand-tagline"
                type="text"
                aria-label="全局自定义品牌副标题"
                placeholder="例如 acme.dev · Craft in Motion"
                maxLength={96}
                value={tagline}
                disabled={loaded.locked || saving}
                onChange={(e) => setTagline(e.target.value)}
              />
            </div>
            <div className="bi-field">
              <label htmlFor="global-brand-accent">强调色 · Accent Hex（留空自动提取）</label>
              <input
                id="global-brand-accent"
                type="text"
                aria-label="全局自定义品牌强调色"
                placeholder="#e5a948（留空自动从 Logo 提取）"
                maxLength={7}
                value={accentColor}
                disabled={loaded.locked || saving}
                onChange={(e) => setAccentColor(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="bi-error" role="alert">
          {error}
        </p>
      )}
      {status && <p className="bi-status">{status}</p>}

      <div className="bi-actions">
        <button
          type="button"
          className={dirty ? 'primary' : ''}
          disabled={loaded.locked || saving || !dirty}
          onClick={handleSave}
        >
          {saving ? '保存中…' : '保存品牌标识 · Save'}
        </button>
        {(loaded.mode === 'custom' || mode === 'custom') && (
          <button type="button" className="link" disabled={loaded.locked || saving} onClick={handleReset}>
            重置为片场官方标识 · Reset
          </button>
        )}
      </div>
    </div>
  );
}
