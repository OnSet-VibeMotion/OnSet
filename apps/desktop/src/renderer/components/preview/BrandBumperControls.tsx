import { useEffect, useState } from 'react';
import { api, errorText } from '../../api';
import type { SettingRow, SettingsResponse } from '../../types';
import {
  type BrandIdentityState,
  type BrandKitImportCandidate,
  type BrandKitsPayload,
  brandKitImportCandidates,
  readBrandIdentityState,
} from '../brandBumperKit';
import type { RunAction } from './shared';
import './brand-bumper.css';

interface BumperState {
  intro: boolean;
  outro: boolean;
  introSource: SettingRow['source'];
  outroSource: SettingRow['source'];
  introProject: string;
  outroProject: string;
  identity: BrandIdentityState;
}

function readBumperState(resp: SettingsResponse): BumperState | null {
  const introRow = resp.rows.find((r) => r.key === 'BRAND_INTRO');
  const outroRow = resp.rows.find((r) => r.key === 'BRAND_OUTRO');
  if (!introRow || !outroRow) return null;
  return {
    intro: introRow.effective === 'on',
    outro: outroRow.effective === 'on',
    introSource: introRow.source,
    outroSource: outroRow.source,
    introProject: introRow.project,
    outroProject: outroRow.project,
    identity: readBrandIdentityState(resp, 'effective'),
  };
}

/**
 * 成片放映室（FinalTab）侧边快捷品牌片头/片尾开关与自定义品牌标识控制卡：
 * 支持切换「片场官方标识」与「自定义品牌 Logo」（本地文件或当前项目 BrandKit 导入），
 * 并一键保存配置且零重渲重新拼装成片。
 */
export function BrandBumperControls({ video, version, run }: { video?: string; version: number; run: RunAction }) {
  const [loaded, setLoaded] = useState<BumperState | null>(null);
  const [draftIntro, setDraftIntro] = useState(false);
  const [draftOutro, setDraftOutro] = useState(false);
  const [mode, setMode] = useState<'onset' | 'custom'>('onset');
  const [logoPath, setLogoPath] = useState('');
  const [title, setTitle] = useState('');
  const [tagline, setTagline] = useState('');
  const [accentColor, setAccentColor] = useState('');
  const [kits, setKits] = useState<BrandKitImportCandidate[] | null>(null);
  const [kitError, setKitError] = useState('');
  const [loadingKits, setLoadingKits] = useState(false);

  useEffect(() => {
    let live = true;
    api<SettingsResponse>('/api/settings').then(
      (resp) => {
        if (!live) return;
        const parsed = readBumperState(resp);
        setLoaded(parsed);
        if (parsed) {
          setDraftIntro(parsed.intro);
          setDraftOutro(parsed.outro);
          setMode(parsed.identity.mode);
          setLogoPath(parsed.identity.logoPath);
          setTitle(parsed.identity.title);
          setTagline(parsed.identity.tagline);
          setAccentColor(parsed.identity.accentColor);
        }
      },
      () => {
        if (live) setLoaded(null);
      },
    );
    return () => {
      live = false;
    };
  }, [version]);

  if (!loaded) return null;

  const introLocked = loaded.introSource === 'env' || loaded.introSource === 'dotenv';
  const outroLocked = loaded.outroSource === 'env' || loaded.outroSource === 'dotenv';
  const identityLocked = loaded.identity.locked;
  const hasOverride = loaded.introProject !== '' || loaded.outroProject !== '' || loaded.identity.projectOverride;
  const identityDirty =
    mode !== loaded.identity.mode ||
    logoPath.trim() !== loaded.identity.logoPath ||
    title.trim() !== loaded.identity.title ||
    tagline.trim() !== loaded.identity.tagline ||
    accentColor.trim().toLowerCase() !== loaded.identity.accentColor.toLowerCase();
  const dirty = draftIntro !== loaded.intro || draftOutro !== loaded.outro || identityDirty;

  const badgeText =
    introLocked || outroLocked || identityLocked ? '环境/配置锁定' : hasOverride ? '本项目单独覆盖' : '继承全局默认';

  const applyBumpers = () => {
    const payload: Record<string, unknown> = {
      ...(video ? { video } : {}),
      brand_intro: draftIntro,
      brand_outro: draftOutro,
      persist: true,
      apply: Boolean(video),
    };
    if (identityDirty) {
      if (mode === 'onset') {
        payload.brand_logo = loaded.identity.globalLogo ? 'onset' : '';
        payload.brand_title = '';
        payload.brand_tagline = '';
        payload.brand_accent = '';
      } else {
        payload.brand_logo = logoPath.trim();
        payload.brand_title = title.trim();
        payload.brand_tagline = tagline.trim();
        if (accentColor.trim() || loaded.identity.accentColor) {
          payload.brand_accent = accentColor.trim();
        }
      }
    }
    run('/api/commands/project.brand_bumper', payload);
  };

  const resetToGlobal = () => {
    run('/api/commands/project.brand_bumper', {
      ...(video ? { video } : {}),
      reset_to_global: true,
      apply: Boolean(video),
    });
  };

  const resetCustomToOfficial = () => {
    setMode('onset');
    setLogoPath('');
    setTitle('');
    setTagline('');
    setAccentColor('');
    setKitError('');
  };

  const handleBrowse = async () => {
    const picked = await window.onset?.selectBrandLogo?.(logoPath || undefined);
    if (picked) {
      setMode('custom');
      setLogoPath(picked);
      setKitError('');
    }
  };

  const handleImportBrandKit = async () => {
    setLoadingKits(true);
    setKitError('');
    try {
      const payload = await api<BrandKitsPayload>('/api/brand-kits');
      const list = brandKitImportCandidates(payload, true);
      setKits(list);
      if (list.length === 1) {
        applyKit(list[0]!);
      } else if (list.length === 0) {
        setKitError('当前尚无可用品牌包 · No BrandKit found');
      }
    } catch (err) {
      setKitError(errorText(err));
    } finally {
      setLoadingKits(false);
    }
  };

  const applyKit = (cand: BrandKitImportCandidate) => {
    setMode('custom');
    if (cand.logoPath) setLogoPath(cand.logoPath);
    if (cand.title) setTitle(cand.title);
    if (cand.tagline) setTagline(cand.tagline);
    if (cand.accentColor) setAccentColor(cand.accentColor);
    setKitError('');
  };

  return (
    <section className="brand-bumper-card" aria-label="成片品牌标识">
      <div className="bb-head">
        <span className="bb-title">片场品牌标识 · Brand Bumpers</span>
        <span className={'bb-badge' + (hasOverride ? ' own' : '')}>{badgeText}</span>
      </div>
      <p className="bb-sub">方案 C「焦点取景」或自定义品牌 Logo + 离线电影音效，切换后零重渲正片镜头。</p>

      <div className="bb-source" role="radiogroup" aria-label="本项目品牌标识来源">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'onset'}
          className={mode === 'onset' ? 'on' : ''}
          disabled={identityLocked}
          onClick={() => setMode('onset')}
        >
          片场官方标识
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'custom'}
          className={mode === 'custom' ? 'on' : ''}
          disabled={identityLocked}
          onClick={() => setMode('custom')}
        >
          自定义品牌 Logo
        </button>
      </div>

      {mode === 'custom' && (
        <div className="bb-custom">
          <div className="bb-custom-row">
            <input
              type="text"
              aria-label="本项目自定义品牌 Logo"
              placeholder="Logo 路径 (.svg/.png/.webp)"
              value={logoPath}
              disabled={identityLocked}
              onChange={(e) => setLogoPath(e.target.value)}
            />
            {window.onset?.selectBrandLogo && (
              <button type="button" className="bb-mini" disabled={identityLocked} onClick={() => void handleBrowse()}>
                选文件
              </button>
            )}
            <button
              type="button"
              className="bb-mini"
              disabled={identityLocked || loadingKits}
              onClick={() => void handleImportBrandKit()}
            >
              {loadingKits ? '…' : '品牌包导入'}
            </button>
          </div>
          {kits && kits.length > 1 && (
            <div className="bb-kit-picks">
              {kits.map((cand) => (
                <button key={cand.id} type="button" className="bb-mini" onClick={() => applyKit(cand)}>
                  {cand.label}
                </button>
              ))}
            </div>
          )}
          <div className="bb-custom-meta">
            <input
              type="text"
              aria-label="本项目自定义品牌名称"
              placeholder="品牌名称 · Brand Title（可选）"
              maxLength={64}
              value={title}
              disabled={identityLocked}
              onChange={(e) => setTitle(e.target.value)}
            />
            <input
              type="text"
              aria-label="本项目自定义品牌副标题"
              placeholder="副标题 / 网址 · Tagline（可选）"
              maxLength={96}
              value={tagline}
              disabled={identityLocked}
              onChange={(e) => setTagline(e.target.value)}
            />
          </div>
          {kitError && <p className="bb-err">{kitError}</p>}
          <div className="bb-custom-foot">
            <button type="button" className="link" disabled={identityLocked} onClick={resetCustomToOfficial}>
              重置为官方标识 · Reset
            </button>
          </div>
        </div>
      )}

      <div className="bb-toggles">
        <label className={'bb-toggle' + (introLocked ? ' locked' : '')}>
          <span className="bb-toggle-meta">
            <span>片头 Logo · Intro</span>
            <small>~1.65s · 焦点打板开拍</small>
          </span>
          <input
            type="checkbox"
            aria-label="本项目片头 Logo"
            checked={draftIntro}
            disabled={introLocked}
            onChange={(e) => setDraftIntro(e.target.checked)}
          />
        </label>
        <label className={'bb-toggle' + (outroLocked ? ' locked' : '')}>
          <span className="bb-toggle-meta">
            <span>片尾 Logo · Outro</span>
            <small>~2.45s · 电影节落版</small>
          </span>
          <input
            type="checkbox"
            aria-label="本项目片尾 Logo"
            checked={draftOutro}
            disabled={outroLocked}
            onChange={(e) => setDraftOutro(e.target.checked)}
          />
        </label>
      </div>
      <div className="bb-actions">
        <button
          type="button"
          className={dirty ? 'primary bb-apply' : 'bb-apply'}
          disabled={introLocked && outroLocked && identityLocked}
          onClick={applyBumpers}
        >
          {video ? (dirty ? '保存并拼装成片' : '按当前开关重拼品牌标识') : '保存本项目开关'}
        </button>
        {hasOverride && !introLocked && !outroLocked && !identityLocked && (
          <button type="button" className="link" onClick={resetToGlobal}>
            改回跟随全局
          </button>
        )}
      </div>
    </section>
  );
}
