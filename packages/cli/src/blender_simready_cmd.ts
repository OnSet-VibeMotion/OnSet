/**
 * CLI-only SimReady budget catalog. Compact MCP core delta stays +0 B.
 */
import * as blender from '@onset/engine/blender';
import { ExitError } from './cobra';
import { bool, num, str } from './ops/common';
import { defineOp, isParamProvided } from './ops/op';

defineOp({
  name: 'blender_simready',
  cli: ['blender', 'simready'],
  summary: '按三角形和体积预算检索本地 SimReady GLB，并生成 CC BY 4.0 署名',
  description:
    '离线检索内置预算索引，或用 --index 读取本地 onset-simready-index-v1 JSON。NVIDIA SimReady 仓库规模为 2595 个 CC BY 4.0 GLB；本命令不下载、不转售这些二进制。支持 --query、--max-triangles、--max-mb、--category。--verify 检查 GLB v2 魔数与可选 SHA-256。--source 加 --cache-dir 把文件复制进防目录穿越的缓存。--attributions 写出 ATTRIBUTIONS.md 与 JSON。--ingest 在校验通过后入库 blender lib，许可证固定为 CC BY 4.0。',
  examples: [
    'blender_simready({"query":"lamp","max_triangles":20000,"max_mb":8,"category":"lighting","attributions":"./ATTRIBUTIONS.md"})',
  ],
  scopes: ['cli'],
  params: {
    query: { type: 'string', description: '按名称、id、分类或标签检索，空格分隔的词都要命中' },
    max_triangles: { type: 'integer', description: '三角形上限；0 表示不限制', default: 0 },
    max_mb: { type: 'number', description: '文件体积上限（MB）；0 表示不限制', default: 0 },
    category: { type: 'string', description: '精确分类过滤，例如 furniture 或 lighting' },
    index: { type: 'string', description: '可选本地 SimReady 索引 JSON，代替内置预算样本' },
    limit: { type: 'integer', description: '最多返回条数（1..500，默认 20）', default: 20 },
    verify: { type: 'string', description: '要校验的 .glb 路径（魔数、版本与长度）' },
    expected_sha256: { type: 'string', description: '可选的期望 SHA-256（64 位十六进制）' },
    source: { type: 'string', description: '要缓存或入库的本地 .glb' },
    cache_dir: { type: 'string', description: '安全缓存目录；文件名由 --asset-id 决定，拒绝 ..' },
    asset_id: { type: 'string', description: '缓存文件 id，只允许小写字母、数字、点、下划线和连字符' },
    attributions: { type: 'string', description: '写出 CC BY 4.0 ATTRIBUTIONS.md 的路径或目录' },
    ingest: { type: 'boolean', description: '校验通过后写入 blender lib，许可证为 CC BY 4.0', default: false },
    lib_dir: { type: 'string', description: 'blender lib 工作目录', default: '.' },
    name: { type: 'string', description: '入库或署名时使用的显示名' },
  },
  run: (p, { out }) => {
    try {
      const result = blender.runSimReadyCatalog({
        query: str(p.query) || undefined,
        maxTriangles: isParamProvided(p, 'max_triangles') ? num(p.max_triangles) : undefined,
        maxMb: isParamProvided(p, 'max_mb') ? num(p.max_mb) : undefined,
        category: str(p.category) || undefined,
        indexPath: str(p.index) || undefined,
        limit: isParamProvided(p, 'limit') ? num(p.limit) : undefined,
        verifyPath: str(p.verify) || undefined,
        expectedSha256: str(p.expected_sha256) || undefined,
        sourcePath: str(p.source) || undefined,
        cacheDir: str(p.cache_dir) || undefined,
        assetId: str(p.asset_id) || undefined,
        attributionsPath: str(p.attributions) || undefined,
        ingest: bool(p.ingest),
        libDir: str(p.lib_dir) || '.',
        name: str(p.name) || undefined,
      });
      out.write(
        `SimReady：仓库 ${result.warehouseCount}，本地索引 ${result.indexed}，命中 ${result.matches.length}，许可 ${result.license}\n`,
      );
      for (const hit of result.matches.slice(0, 12)) {
        out.write(
          `  - ${hit.id} ${hit.name} [${hit.category}] ${hit.triangles} tris, ${hit.megabytes.toFixed(2)} MB\n`,
        );
      }
      if (result.verification) {
        out.write(`校验：${result.verification.valid ? '通过' : '失败'} ${result.verification.sha256}\n`);
        if (result.verification.reason) out.write(`${result.verification.reason}\n`);
      }
      if (result.cache) out.write(`缓存：${result.cache.cachePath}\n`);
      if (result.attributions) out.write(`署名：${result.attributions.markdownPath}\n`);
      if (result.libraryEntry) out.write(`已入库：${result.libraryEntry.id}\n`);
      if (result.verification?.valid === false) {
        throw new ExitError(1, result.verification.reason || 'GLB 校验失败');
      }
      return { data: result };
    } catch (error) {
      if (error instanceof ExitError) throw error;
      throw new ExitError(1, error instanceof Error ? error.message : String(error));
    }
  },
});
