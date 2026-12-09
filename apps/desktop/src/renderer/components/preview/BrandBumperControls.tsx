import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { SettingRow, SettingsResponse } from '../../types';
import type { RunAction } from './shared';
import './brand-bumper.css';

interface BumperState {
  intro: boolean;
  outro: boolean;
  introSource: SettingRow['source'];
  outroSource: SettingRow['source'];
  introProject: string;
  outroProject: string;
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
  };
}

/**
 * 成片放映室（FinalTab）侧边快捷品牌片头/片尾开关：
 * 继承全局默认（除非本项目单独覆盖），允许一键切换并零重渲重新拼装成片。
 */
export function BrandBumperControls({ video, version, run }: { video?: string; version: number; run: RunAction }) {
  const [loaded, setLoaded] = useState<BumperState | null>(null);
  const [draftIntro, setDraftIntro] = useState(false);
  const [draftOutro, setDraftOutro] = useState(false);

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
  const hasOverride = loaded.introProject !== '' || loaded.outroProject !== '';
  const dirty = draftIntro !== loaded.intro || draftOutro !== loaded.outro;

  const badgeText = introLocked || outroLocked ? '环境/配置锁定' : hasOverride ? '本项目单独覆盖' : '继承全局默认';

  const applyBumpers = () => {
    run('/api/commands/project.brand_bumper', {
      ...(video ? { video } : {}),
      brand_intro: draftIntro,
      brand_outro: draftOutro,
      persist: true,
      apply: Boolean(video),
    });
  };

  const resetToGlobal = () => {
    run('/api/commands/project.brand_bumper', {
      ...(video ? { video } : {}),
      reset_to_global: true,
      apply: Boolean(video),
    });
  };

  return (
    <section className="brand-bumper-card" aria-label="成片品牌标识">
      <div className="bb-head">
        <span className="bb-title">片场品牌标识 · Brand Bumpers</span>
        <span className={'bb-badge' + (hasOverride ? ' own' : '')}>{badgeText}</span>
      </div>
      <p className="bb-sub">方案 C「焦点取景」+ 离线电影音效，切换后仅拼装标识、零重渲正片镜头。</p>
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
          disabled={introLocked && outroLocked}
          onClick={applyBumpers}
        >
          {video ? (dirty ? '保存并拼装成片' : '按当前开关重拼品牌标识') : '保存本项目开关'}
        </button>
        {hasOverride && !introLocked && !outroLocked && (
          <button type="button" className="link" onClick={resetToGlobal}>
            改回跟随全局
          </button>
        )}
      </div>
    </section>
  );
}
