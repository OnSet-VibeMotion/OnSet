/**
 * 已有项目成片的品牌片头/片尾（方案 C · 焦点取景 & 自定义品牌 Logo）独立切换与零重渲拼装操作。
 * scopes 仅含 cli（不占 MCP 顶层工具预算），供独立 CLI 与桌面端成片页直接触发。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as brandbumper from '@onset/engine/brandbumper';
import * as config from '@onset/engine/config';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { bool, projectRoot, str } from './ops/common';
import { defineOp, isParamProvided, type ParamValues } from './ops/op';

const defaultTargets = [
  'final.mp4',
  'production/final.mp4',
  'production/audio/candidate.mp4',
  'production/silent-master.mp4',
] as const;

/** 从 CLI / op 参数与配置层级解析自定义品牌素材（未启用自定义时返回 undefined）。 */
export function resolveOpCustomBrand(
  p: ParamValues,
  root: string,
  env: Record<string, string>,
): brandbumper.CustomBrandAsset | undefined {
  const identity = config.resolveBrandIdentity(root, env, {
    logoPath: isParamProvided(p, 'brand_logo') ? str(p.brand_logo) : undefined,
    title: isParamProvided(p, 'brand_title') ? str(p.brand_title) : undefined,
    tagline: isParamProvided(p, 'brand_tagline') ? str(p.brand_tagline) : undefined,
    accentColor: isParamProvided(p, 'brand_accent') ? str(p.brand_accent) : undefined,
  });
  return brandbumper.resolveCustomBrandAsset(identity, root);
}

defineGroup({
  path: ['brand-bumper'],
  summary: '成片品牌片头/片尾（方案 C · 焦点取景与自定义 Logo）零重渲拼装',
  description: `为已有成片独立开关并无损拼装片场（OnSet）方案 C「焦点取景 · Director's Cut」或自定义品牌 Logo 片头（~1.65s）与片尾（~2.45s）。

所有标识均在本地离线确定性渲染（零网络请求、零模型 token）并按分辨率、帧率与自定义 Logo 内容 SHA-256 缓存；
首次拼装自动以写时复制保存干净正片副本，后续任意切换片头/片尾或替换品牌 Logo 均绝不重渲正片镜头。`,
});

defineOp({
  name: 'brand_bumper_apply',
  cli: ['brand-bumper', 'apply'],
  scopes: ['cli'],
  summary: '按片头/片尾开关在已有成片上无损拼接或移除品牌标识（支持自定义 Logo，零重渲镜头）',
  description: `对已有项目成片（默认依次查找 final.mp4、production/final.mp4、production/audio/candidate.mp4、production/silent-master.mp4）
应用片场官方或自定义品牌片头/片尾。不传开关与品牌参数时按「环境变量 > .env > onset.conf > 全局设置 > 默认值」解析。
首次应用会以写时复制保留干净正片副本，再次任意切换开关或自定义 Logo 均从干净正片重建，绝不重复嵌套，绝不重渲正片镜头。`,
  examples: [
    'brand_bumper_apply()',
    'brand_bumper_apply({"brand_intro": true, "brand_outro": true})',
    'brand_bumper_apply({"video": "final.mp4", "brand_intro": true, "brand_logo": "assets/brand/logo.svg", "brand_title": "Acme Studio", "brand_tagline": "acme.dev"})',
  ],
  params: {
    project_root: projectRoot,
    video: { type: 'string', description: '目标成片相对路径；留空自动选择项目当前成片' },
    brand_intro: { type: 'boolean', description: '是否启用片头 Logo（~1.65s）' },
    brand_outro: { type: 'boolean', description: '是否启用片尾 Logo（~2.45s）' },
    brand_logo: {
      type: 'string',
      description: '自定义品牌 Logo 文件路径（.svg/.png/.jpg/.webp；传 onset 切回片场官方标识）',
    },
    brand_title: { type: 'string', description: '自定义品牌名称（片头/片尾落版标题）' },
    brand_tagline: { type: 'string', description: '自定义品牌副标题或网址（片尾落版副标题）' },
    brand_accent: { type: 'string', description: '自定义品牌强调色（#RRGGBB；留空自动从 Logo 确定性提取）' },
  },
  run: async (p, { out, signal }) => {
    const root = fs.realpathSync(str(p.project_root));
    const env = currentEnvironment();
    const bumpers = config.resolveBrandBumpers(root, env, {
      brandIntro: isParamProvided(p, 'brand_intro') ? bool(p.brand_intro) : undefined,
      brandOutro: isParamProvided(p, 'brand_outro') ? bool(p.brand_outro) : undefined,
    });
    const customBrand = bumpers.brandIntro || bumpers.brandOutro ? resolveOpCustomBrand(p, root, env) : undefined;
    const explicitVideo = str(p.video).trim();
    const targetRel = explicitVideo || defaultTargets.find((rel) => fs.existsSync(path.join(root, rel))) || '';
    if (!targetRel) {
      throw new Error('找不到可拼装的项目成片（final.mp4 / candidate.mp4 / silent-master.mp4），请先拼接或混音');
    }
    const result = await brandbumper.applyProjectBrandBumpers({
      root,
      targetRel,
      brandIntro: bumpers.brandIntro,
      brandOutro: bumpers.brandOutro,
      ...(customBrand ? { customBrand } : {}),
      env,
      signal,
    });
    const tags = [bumpers.brandIntro ? '片头' : '', bumpers.brandOutro ? '片尾' : ''].filter(Boolean).join('+');
    const brandLabel = customBrand ? '自定义品牌' : '片场品牌';
    if (tags) {
      out.write(
        `已将${brandLabel}${tags}应用到 ${targetRel}（总 ${result.totalFrames} 帧：片头 ${result.introFrames} + 正片 ${result.mainFrames} + 片尾 ${result.outroFrames}）\n`,
      );
    } else {
      out.write(`已移除 ${targetRel} 的品牌片头/片尾，恢复干净正片（${result.mainFrames} 帧）\n`);
    }
    return {
      data: {
        video: targetRel,
        brand_intro: bumpers.brandIntro,
        brand_outro: bumpers.brandOutro,
        brand_source: customBrand ? 'custom' : 'onset',
        intro_frames: result.introFrames,
        main_frames: result.mainFrames,
        outro_frames: result.outroFrames,
        total_frames: result.totalFrames,
        cache_hits: result.cacheHits,
      },
    };
  },
});
