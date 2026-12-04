import * as brandkit from '../brandkit';
import { envMap } from '../envutil';
import * as preset from '../preset';
import * as projectinit from '../projectinit';
import * as series from '../series';

export interface ProjectPreparation {
  options: projectinit.Options;
  series?: { root: string; config: series.SeriesConfig; episode: number };
}

export type PreparationResult = { ok: true } | { ok: false; status: number; code: string; message: string };

/** 昂贵操作只写调用方提供的临时目录。项目登记与期号提交由 Studio 独占。 */
export function prepareProject(input: ProjectPreparation): PreparationResult {
  const { options, series: binding } = input;
  try {
    projectinit.validate(options);
  } catch (error) {
    return { ok: false, status: 400, code: 'invalid_mode', message: (error as Error).message };
  }
  if (!preset.byID(options.canvas))
    return { ok: false, status: 400, code: 'invalid_canvas', message: '未知画幅：' + options.canvas };
  try {
    projectinit.create(options);
  } catch (error) {
    return { ok: false, status: 400, code: 'project_create_failed', message: (error as Error).message };
  }
  if (binding) {
    const { root, config, episode } = binding;
    try {
      series.bindProject(root, config.id, options.target, { episode, advanceEpisode: false });
      series.applySeriesDefaultsToProject(options.target, config);
      series.materializeSeriesIntoProject(root, options.target);
      if (config.defaults.brand_kit_id) {
        try {
          brandkit.applyBrandKitToProject(
            brandkit.defaultBrandKitsDir(envMap()),
            config.defaults.brand_kit_id,
            options.target,
          );
        } catch {
          // 品牌包已删或不可用时不阻断建项目。
        }
      }
    } catch (error) {
      return { ok: false, status: 500, code: 'series_bind_failed', message: (error as Error).message };
    }
  }
  return { ok: true };
}
