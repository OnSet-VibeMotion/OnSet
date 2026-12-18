import { useEffect, useState } from 'react';
import { api, errorText } from '../../api';
import type { PublishInboxItem, PublishInboxStationInfo, PublishInboxStationsResponse } from '../../types';
import { Icon } from '../Icon';
import type { RunAction } from '../Preview';
import { PluginGlyph } from '../stations/meta';
import { StationFrame } from '../stations/StationFrame';

interface Props {
  item: PublishInboxItem;
  version: number;
  pluginsVersion: number;
  run: RunAction;
  onOpenMarket: () => void;
}

export function InboxPluginsPanel(props: Props) {
  const [stations, setStations] = useState<PublishInboxStationInfo[] | null>(null);
  const [activePages, setActivePages] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    setActivePages({});
  }, [props.item.id]);

  useEffect(() => {
    let alive = true;
    api<PublishInboxStationsResponse>(`/api/publish-inbox/${encodeURIComponent(props.item.id)}/stations`).then(
      (res) => {
        if (!alive) return;
        setStations(res.stations ?? []);
        setError('');
      },
      (err) => {
        if (!alive) return;
        setStations([]);
        setError(errorText(err));
      },
    );
    return () => {
      alive = false;
    };
  }, [props.item.id, props.item.updated_at, props.version, props.pluginsVersion]);

  const slots = (stations ?? []).flatMap((station) => {
    const publishSlots = station.slots.filter((sl) => sl.at === 'publish');
    if (publishSlots.length > 0) {
      return publishSlots
        .map((sl) => ({
          station,
          page: station.pages.find((p) => p.id === sl.page),
          height: sl.height,
        }))
        .filter((x): x is { station: PublishInboxStationInfo; page: NonNullable<typeof x.page>; height: number } =>
          Boolean(x.page),
        );
    }
    const firstPage = station.pages[0];
    return firstPage ? [{ station, page: firstPage, height: 240 }] : [];
  });

  return (
    <section className="uc-plugins-panel" aria-label="上传插件面板">
      <div className="uc-plugins-head">
        <div>
          <h3>一键上传 · Upload Plugins</h3>
          <p className="uc-muted">
            所有已安装的发布插件（小红书 / 抖音 / B 站等）均已直接绑定到当前收件箱条目，无需打开项目。
          </p>
        </div>
        <button type="button" className="link" onClick={props.onOpenMarket}>
          <Icon name="plug" size={12} />
          <span>插件市场</span>
        </button>
      </div>

      {error && <p className="error-line">{error}</p>}

      {stations === null ? (
        <div className="uc-plugins-empty">正在加载已安装的上传插件…</div>
      ) : slots.length === 0 ? (
        <div className="uc-plugins-empty">
          <div className="uc-plugins-empty-title">
            <Icon name="plug" size={16} />
            <strong>尚未安装上传插件</strong>
          </div>
          <p className="uc-muted">
            前往插件市场安装「小红书上传助手」「抖音上传助手」或「B 站上传助手」，即可在这里直接一键上传。
          </p>
          <button type="button" className="primary" onClick={props.onOpenMarket}>
            前往插件市场安装上传助手
          </button>
        </div>
      ) : (
        <div className="station-slots uc-station-slots" data-slot="publish-inbox">
          {slots.map(({ station, page, height }) => {
            const activeTab = activePages[station.id];
            const currentPage = (activeTab && station.pages.find((p) => p.tab === activeTab)) || page;
            const switched = currentPage.id !== page.id;
            return (
              <section
                key={`${props.item.id}:${station.id}:${currentPage.id}`}
                className="station-slot station-page"
                data-station={station.id}
              >
                <div className="station-page-bar">
                  <span className="station-icon">
                    <PluginGlyph />
                  </span>
                  <strong>{currentPage.label}</strong>
                  <span className="station-badge">第三方插件 · {station.name}</span>
                  {station.inbox_status?.detail && (
                    <span className={'uc-st-pill ' + station.inbox_status.status}>{station.inbox_status.detail}</span>
                  )}
                  <span className="spacer" />
                  {switched && (
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        setActivePages((prev) => {
                          const next = { ...prev };
                          delete next[station.id];
                          return next;
                        })
                      }
                    >
                      返回小窗
                    </button>
                  )}
                  <span className="small muted">独立上传模式 · 无项目依赖</span>
                </div>
                <StationFrame
                  station={station}
                  page={currentPage}
                  context={{ slot: switched ? '' : 'publish', inbox_id: props.item.id }}
                  inboxId={props.item.id}
                  inboxPublish={props.item.draft as unknown as Record<string, unknown>}
                  refreshKey={props.item.updated_at}
                  version={props.version}
                  run={props.run}
                  onOpen={(tab) => setActivePages((prev) => ({ ...prev, [station.id]: tab }))}
                  onQuick={() => {}}
                  projectName={props.item.draft.primary_title || props.item.label}
                  height={switched ? Math.max(height, 360) : height}
                />
              </section>
            );
          })}
        </div>
      )}
    </section>
  );
}
