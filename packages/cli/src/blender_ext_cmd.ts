/** Wave 21A CLI-only Blender extension discovery and Poly Haven CC0 asset cache commands. */
import * as blender from '@onset/engine/blender';
import { currentEnvironment } from './cli';
import { defineGroup } from './ops/cli';
import { num, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';

let polyHavenFetchOverride: blender.PolyHavenFetchFn | undefined;

/** Deterministic offline hook for CLI unit tests. */
export function setPolyHavenFetchForTesting(fn?: blender.PolyHavenFetchFn): void {
  polyHavenFetchOverride = fn;
}

defineGroup({
  path: ['blender', 'asset'],
  summary: 'Poly Haven CC0 公共 3D 资产检索与本地缓存',
  description:
    '通过官方 https://api.polyhaven.com 只读检索 HDRI、PBR 纹理与 3D 模型（全部为 CC0-1.0），并按内容寻址与 manifest.json 原子缓存到本地目录；下载 URL 严格限制在 api.polyhaven.com 与 dl.polyhaven.org。',
});

function formatExtensionsReport(report: blender.BlenderExtensionsReport): string {
  const lines: string[] = [];
  if (!report.installed) {
    lines.push(`Blender：未安装（${report.note}）`);
  } else {
    lines.push(
      `Blender：${report.executable}（版本 ${report.blenderVersion ?? '未知'}；探测方式：${report.probeMethod}）`,
    );
  }
  lines.push(`已检测扩展（${report.detected.length}）：`);
  if (report.detected.length === 0) {
    lines.push('  - 无');
  } else {
    for (const ext of report.detected) {
      const caps = ext.capabilities.length > 0 ? ` [${ext.capabilities.join(', ')}]` : '';
      const ver = ext.version ? ` v${ext.version}` : '';
      const state = ext.enabled ? '已启用' : '已安装';
      lines.push(`  - ${ext.name}${ver}（${ext.id}，${state}）${caps}`);
    }
  }
  lines.push(`能力矩阵：${report.capabilities.length > 0 ? report.capabilities.join(', ') : '无'}`);
  if (report.missingRecommended.length > 0) {
    lines.push(`推荐但未检测到的扩展（仅提供官方安装指引，OnSet 不内置任何 GPL 代码）：`);
    for (const ext of report.missingRecommended) {
      lines.push(`  - ${ext.name}（${ext.license}）：${ext.installCommand}  ${ext.officialUrl}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

defineOp({
  name: 'blender_extensions',
  cli: ['blender', 'extensions'],
  summary: '只读检测已安装的 Blender 扩展与能力矩阵',
  description:
    '优先运行只读 `blender --command extension list`，失败或无结果时回退到 `--background --factory-startup --disable-autoexec` 的 Python `addon_utils.modules()` 只读探针。仅输出检测结果与官方安装指令，不捆绑或复制任何 GPL 扩展源码；未安装 Blender 时仍正常返回结构化结果。',
  examples: ['blender_extensions({"project":"."})'],
  scopes: ['cli'],
  params: {
    project: { type: 'string', description: '项目目录（用于配合 Blender 环境探测）', default: '.' },
  },
  run: async (p, { out, signal }) => {
    const report = await blender.detectBlenderExtensions({
      env: currentEnvironment(),
      projectDir: str(p.project) || '.',
      signal,
    });
    out.write(formatExtensionsReport(report));
    return { data: report };
  },
});

defineOp({
  name: 'blender_asset_search',
  cli: ['blender', 'asset', 'search'],
  summary: '检索 Poly Haven CC0 公共 3D 资产（HDRI / 纹理 / 模型）',
  description:
    '调用公共 https://api.polyhaven.com/assets?t=<type> 并按关键词相关度、下载量与字典序确定性排序，返回资产 ID、名称、分类、标签与 CC0-1.0 页面链接。',
  examples: ['blender_asset_search({"query":"studio","type":"hdri","limit":10})'],
  scopes: ['cli'],
  params: {
    query: { type: 'string', description: '检索关键词', required: true, positional: 0 },
    type: {
      type: 'string',
      description: '资产类型',
      enum: ['hdri', 'texture', 'model'],
      default: 'hdri',
    },
    limit: { type: 'integer', description: '最多返回条数（1..100）', default: 10 },
  },
  run: async (p, { out, signal }) => {
    const limit = num(p.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ParamError('--limit 必须是 1..100 的整数');
    }
    const result = await blender.searchPolyHavenAssets(str(p.query), {
      type: str(p.type) || 'hdri',
      limit,
      fetchFn: polyHavenFetchOverride,
      signal,
    });
    const lines = [
      `匹配 ${result.totalMatched} 项（展示 ${result.items.length} 项，类型：${result.type}，许可：CC0-1.0）：`,
    ];
    for (const item of result.items) {
      lines.push(`  - ${item.id}  ${item.name}  [${item.categories.join(', ')}]  ${item.pageUrl}`);
    }
    out.write(`${lines.join('\n')}\n`);
    return { data: result };
  },
});

defineOp({
  name: 'blender_asset_fetch',
  cli: ['blender', 'asset', 'fetch'],
  summary: '下载 Poly Haven CC0 资产到内容寻址本地缓存',
  description:
    '仅从 allowlisted 的 api.polyhaven.com 与 dl.polyhaven.org 下载指定 HDRI（.hdr/.exr）、PBR 贴图或模型（.glb/.blend），原子写入 objects/<sha256><ext> 并更新带 license=CC0-1.0、sha256、sourceUrl 与 fetchedAt 的 manifest.json；再次请求同一资源时直接命中本地缓存。',
  examples: [
    'blender_asset_fetch({"id":"studio_small_08","type":"hdri","resolution":"2k","out":".onset-polyhaven-cache"})',
  ],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: 'Poly Haven 资产 ID', required: true, positional: 0 },
    type: {
      type: 'string',
      description: '资产类型',
      enum: ['hdri', 'texture', 'model'],
      default: 'hdri',
    },
    resolution: {
      type: 'string',
      description: '分辨率档位',
      enum: ['1k', '2k', '4k', '8k', '16k'],
      default: '2k',
    },
    format: { type: 'string', description: '可选偏好格式（如 hdr、exr、glb、blend、jpg、png）' },
    out: { type: 'string', description: '本地内容寻址缓存目录（缺省为 ~/.onset/cache/polyhaven）' },
  },
  run: async (p, { out, signal }) => {
    const result = await blender.fetchPolyHavenAsset(str(p.id), {
      type: str(p.type) || 'hdri',
      resolution: str(p.resolution) || '2k',
      format: str(p.format) || undefined,
      cacheDir: str(p.out) || undefined,
      fetchFn: polyHavenFetchOverride,
      signal,
    });
    out.write(
      [
        `${result.cached ? '缓存命中' : '已下载'}：${result.id}（${result.type} / ${result.resolution} / ${result.license}）`,
        `SHA-256：${result.sha256}`,
        `主文件：${result.primaryFile}`,
        `清单：${result.manifestPath}`,
      ].join('\n') + '\n',
    );
    return { data: result };
  },
});
