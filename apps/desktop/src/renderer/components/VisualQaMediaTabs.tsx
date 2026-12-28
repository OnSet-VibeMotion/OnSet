import { useState } from 'react';
import { qaArtifactURL } from '../api';
import type { QaArtifactItem, QaArtifactsCollection, QaShotLockItem } from '../types';
import { VISUAL_QA_COPY } from './visualQaCopy';

export type VisualQaMediaTabKey = 'contact' | 'xt' | 'tiles' | 'spectrogram' | 'blender';

export interface VisualQaMediaTabsProps {
  projectId: string;
  version: number;
  artifacts: QaArtifactsCollection;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function ZoomableArtifact({ projectId, version, item }: { projectId: string; version: number; item: QaArtifactItem }) {
  const [zoomed, setZoomed] = useState(false);
  const src = qaArtifactURL(projectId, item.path, version);
  const dims = item.width && item.height ? `${item.width}x${item.height} · ` : '';

  return (
    <figure className="visual-qa-artifact">
      <figcaption className="visual-qa-artifact-head">
        <span className="visual-qa-artifact-path" title={item.path}>
          {item.path} · {dims}
          {formatBytes(item.size)}
        </span>
        <button type="button" className="quiet" onClick={() => setZoomed((v) => !v)} aria-pressed={zoomed}>
          {zoomed ? VISUAL_QA_COPY.media.zoomOut : VISUAL_QA_COPY.media.zoomIn}
        </button>
      </figcaption>
      <div className={'visual-qa-preview-wrap' + (zoomed ? ' zoomed' : '')}>
        <img
          src={src}
          alt={item.name}
          className="visual-qa-preview-img"
          loading="lazy"
          onClick={() => setZoomed((v) => !v)}
        />
      </div>
    </figure>
  );
}

function ShotLockCard({ projectId, version, lock }: { projectId: string; version: number; lock: QaShotLockItem }) {
  const copy = VISUAL_QA_COPY.media;
  const [zoomProof, setZoomProof] = useState(false);
  const timing = lock.timing as { s16_s?: number; s48_s?: number; reach_samples?: number } | null;

  return (
    <article className="visual-qa-card">
      <div className="visual-qa-card-head">
        <div className="visual-qa-card-title">
          <h3>{lock.shotId}</h3>
          <span className={'visual-qa-badge ' + (lock.pass ? 'ok' : 'bad')}>
            {lock.pass ? copy.shotLockPass : copy.shotLockFail}
          </span>
        </div>
        <span className="visual-qa-meta-row">{lock.path}</span>
      </div>

      {timing && (
        <div className="visual-qa-meta-row">
          <span>
            {copy.timingPrefix}: s16={timing.s16_s ?? '-'}s · s48={timing.s48_s ?? '-'}s · reach=
            {timing.reach_samples ?? '-'} · budget={lock.budgetS}s
          </span>
        </div>
      )}

      <div className="visual-qa-critics">
        {Object.entries(lock.rules).map(([name, ok]) => (
          <span key={name} className={'visual-qa-critic ' + (ok ? 'ok' : 'fail')}>
            {ok ? '✓' : '✗'} {name}
          </span>
        ))}
        {lock.unmeasured.map((name) => (
          <span key={`un-${name}`} className="visual-qa-badge warn">
            {copy.shotLockUnmeasured}: {name}
          </span>
        ))}
      </div>

      {lock.errors.length > 0 && (
        <ul className="visual-qa-issues">
          {lock.errors.map((err, idx) => (
            <li key={idx} className="blocking">
              {err}
            </li>
          ))}
        </ul>
      )}

      {lock.proofMidPath && (
        <figure className="visual-qa-artifact">
          <figcaption className="visual-qa-artifact-head">
            <span className="visual-qa-artifact-path">
              {copy.shotLockProof}: {lock.proofMidPath}
            </span>
            <button type="button" className="quiet" onClick={() => setZoomProof((v) => !v)} aria-pressed={zoomProof}>
              {zoomProof ? copy.zoomOut : copy.zoomIn}
            </button>
          </figcaption>
          <div className={'visual-qa-preview-wrap' + (zoomProof ? ' zoomed' : '')}>
            <img
              src={qaArtifactURL(projectId, lock.proofMidPath, version)}
              alt={`${lock.shotId} proof_mid`}
              className="visual-qa-preview-img"
              loading="lazy"
              onClick={() => setZoomProof((v) => !v)}
            />
          </div>
        </figure>
      )}

      {lock.crops.length > 0 && (
        <div>
          <div className="visual-qa-meta-row">{copy.shotLockCrops}</div>
          <div className="visual-qa-crop-grid">
            {lock.crops.map((crop) => (
              <figure key={crop.path} className="visual-qa-artifact">
                <figcaption className="visual-qa-artifact-head">
                  <span className="visual-qa-artifact-path">
                    {crop.tag} ({crop.box.join(',')})
                  </span>
                </figcaption>
                <img
                  src={qaArtifactURL(projectId, crop.path, version)}
                  alt={`${lock.shotId} crop ${crop.tag}`}
                  className="visual-qa-preview-img"
                  loading="lazy"
                />
              </figure>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}

export function VisualQaMediaTabs({ projectId, version, artifacts }: VisualQaMediaTabsProps) {
  const [active, setActive] = useState<VisualQaMediaTabKey>('contact');
  const copy = VISUAL_QA_COPY.media;

  const tabs: Array<{ key: VisualQaMediaTabKey; label: string; count: number; empty: string }> = [
    {
      key: 'contact',
      label: copy.tabs.contact.label,
      count: artifacts.contactSheets.length,
      empty: copy.tabs.contact.empty,
    },
    { key: 'xt', label: copy.tabs.xt.label, count: artifacts.xtSlitScans.length, empty: copy.tabs.xt.empty },
    { key: 'tiles', label: copy.tabs.tiles.label, count: artifacts.tiles.length, empty: copy.tabs.tiles.empty },
    {
      key: 'spectrogram',
      label: copy.tabs.spectrogram.label,
      count: artifacts.spectrograms.length,
      empty: copy.tabs.spectrogram.empty,
    },
    {
      key: 'blender',
      label: copy.tabs.blender.label,
      count: artifacts.blenderSixView.length + artifacts.shotLockReceipts.length,
      empty: copy.tabs.blender.empty,
    },
  ];

  const currentTab = tabs.find((t) => t.key === active) ?? tabs[0];
  const currentImages =
    active === 'contact'
      ? artifacts.contactSheets
      : active === 'xt'
        ? artifacts.xtSlitScans
        : active === 'tiles'
          ? artifacts.tiles
          : active === 'spectrogram'
            ? artifacts.spectrograms
            : artifacts.blenderSixView;

  return (
    <section className="visual-qa-card" aria-label={copy.title}>
      <div className="visual-qa-card-head">
        <div className="visual-qa-card-title">
          <h3>{copy.title}</h3>
        </div>
      </div>

      <div className="visual-qa-tablist" role="tablist" aria-label={copy.title}>
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`qa-tab-${tab.key}`}
            aria-selected={active === tab.key}
            aria-controls={`qa-tabpanel-${tab.key}`}
            className={'visual-qa-tab' + (active === tab.key ? ' on' : '')}
            onClick={() => setActive(tab.key)}
          >
            {tab.label} ({tab.count})
          </button>
        ))}
      </div>

      <div
        role="tabpanel"
        id={`qa-tabpanel-${active}`}
        aria-labelledby={`qa-tab-${active}`}
        className="visual-qa-gallery"
      >
        {currentImages.length === 0 && (active !== 'blender' || artifacts.shotLockReceipts.length === 0) ? (
          <div className="visual-qa-empty">{currentTab.empty}</div>
        ) : (
          <>
            {currentImages.map((item) => (
              <ZoomableArtifact key={item.path} projectId={projectId} version={version} item={item} />
            ))}
            {active === 'blender' && artifacts.shotLockReceipts.length > 0 && (
              <>
                <div className="visual-qa-meta-row">{copy.shotLockTitle}</div>
                {artifacts.shotLockReceipts.map((lock) => (
                  <ShotLockCard key={lock.path} projectId={projectId} version={version} lock={lock} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
