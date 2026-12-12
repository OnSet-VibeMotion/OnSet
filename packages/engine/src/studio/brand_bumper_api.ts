/**
 * Studio 命令 `project.brand_bumper` 的请求校验与步骤编排。
 * 独立拆出以保持 api_sessions_ops.ts 简洁，统一校验视频路径与自定义品牌参数。
 */
import path from 'node:path';
import * as config from '../config';
import { writeError } from './http';
import { containedPath } from './sessions';

export interface BrandBumperStep {
  name: string;
  params: Record<string, unknown>;
}

const IdentityFields = [
  ['brand_logo', 'BRAND_LOGO_PATH'],
  ['brand_title', 'BRAND_TITLE'],
  ['brand_tagline', 'BRAND_TAGLINE'],
  ['brand_accent', 'BRAND_ACCENT_COLOR'],
] as const;

export function buildProjectBrandBumperSteps(
  projectPath: string,
  body: Record<string, unknown>,
): BrandBumperStep[] | Response {
  if (body.video !== undefined && typeof body.video !== 'string') {
    return writeError(400, 'invalid_video', '目标视频路径必须是字符串');
  }
  const video = typeof body.video === 'string' ? body.video : '';
  const persist = body.persist === true;
  const resetToGlobal = body.reset_to_global === true;
  const applyParams: Record<string, unknown> = { project_root: projectPath };

  if (video !== '') {
    if (path.isAbsolute(video)) {
      return writeError(400, 'invalid_video', '目标视频必须使用项目内相对路径');
    }
    try {
      const resolved = containedPath(projectPath, video);
      const rel = path.relative(projectPath, resolved).split(path.sep).join('/');
      if (rel === '') {
        return writeError(400, 'invalid_video', '目标视频不能是项目根目录');
      }
      applyParams.video = rel;
    } catch (err) {
      return writeError(400, 'invalid_video', (err as Error).message);
    }
  }

  // 在启动任何写任务或写入 onset.conf 前先校验全部自定义品牌参数。
  const validatedIdentity: Array<{ paramKey: string; configKey: config.GlobalKey; value: string }> = [];
  if (!resetToGlobal) {
    for (const [paramKey, configKey] of IdentityFields) {
      if (body[paramKey] === undefined) continue;
      if (typeof body[paramKey] !== 'string') {
        return writeError(400, 'invalid_setting', `${paramKey} 必须是字符串`);
      }
      const value = (body[paramKey] as string).trim();
      const problem = config.validateSetting(configKey, value);
      if (problem !== '') {
        return writeError(400, 'invalid_setting', problem);
      }
      validatedIdentity.push({ paramKey, configKey, value });
    }
  }

  const stepsList: BrandBumperStep[] = [];
  if (resetToGlobal) {
    for (const key of [
      'BRAND_INTRO',
      'BRAND_OUTRO',
      'BRAND_LOGO_PATH',
      'BRAND_TITLE',
      'BRAND_TAGLINE',
      'BRAND_ACCENT_COLOR',
    ] as const) {
      stepsList.push({ name: 'config_set', params: { key, value: '', project_root: projectPath } });
    }
  } else {
    if (typeof body.brand_intro === 'boolean') {
      applyParams.brand_intro = body.brand_intro;
      if (persist) {
        stepsList.push({
          name: 'config_set',
          params: { key: 'BRAND_INTRO', value: body.brand_intro ? 'on' : 'off', project_root: projectPath },
        });
      }
    }
    if (typeof body.brand_outro === 'boolean') {
      applyParams.brand_outro = body.brand_outro;
      if (persist) {
        stepsList.push({
          name: 'config_set',
          params: { key: 'BRAND_OUTRO', value: body.brand_outro ? 'on' : 'off', project_root: projectPath },
        });
      }
    }
    for (const item of validatedIdentity) {
      applyParams[item.paramKey] = item.value;
      if (persist) {
        stepsList.push({
          name: 'config_set',
          params: { key: item.configKey, value: item.value, project_root: projectPath },
        });
      }
    }
  }

  if (body.apply !== false) stepsList.push({ name: 'brand_bumper_apply', params: applyParams });
  if (stepsList.length === 0) {
    return writeError(400, 'invalid_command', '未提供任何品牌标识变更或应用操作');
  }
  return stepsList;
}
