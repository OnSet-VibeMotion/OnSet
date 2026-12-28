/** Headless Three.js look-development QA (CLI only: zero compact MCP core growth). */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '@onset/engine/fsutil';
import { formatFixed } from '@onset/engine/gofmt';
import { marshalIndent } from '@onset/engine/gojson';
import * as sceneqa from '@onset/engine/sceneqa';
import { currentEnvironment } from './cli';
import { bool, num, positiveDuration, str, timeout, withTimeoutSignal } from './ops/common';
import { defineOp } from './ops/op';
import { registerReviewFindingsCommands } from './review_findings_cmd';

function orbitAngles(raw: string): number[] | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const angles = text.split(',').map((part) => {
    const n = Number(part.trim());
    if (!Number.isFinite(n) || n < -360 || n > 360) throw new Error(`orbit_angles 含无效角度：${part}`);
    return n;
  });
  if (angles.length < 2 || angles.length > 16) throw new Error('orbit_angles 须包含 2–16 个角度');
  return angles;
}

defineOp({
  name: 'review_lookdev',
  cli: ['review', 'lookdev'],
  scopes: ['cli'],
  summary: '无头 3D Lookdev：默认网格/光影参与、亮度直方图、主色、多角度联系表与前后对比',
  description: `复用 OnSet 的无头 Chrome CDP，对 window.__ONSET_STAGE__ = {scene,camera,renderer,target?} 执行 3D 风格化与画面 QA。
检测未配置 MeshBasicMaterial / 白色默认 MeshStandardMaterial、缺失光影参与，统计顶点/三角形/draw call 与运行时错误，
并分析实际截图像素的 256 档 BT.709 亮度、压黑/高光溢出、p5–p95 对比与主色板。多角度联系表需要同一注册句柄；不做隐式相机改写。
报告始终含 aaaLookdev 的 IBL / ToneMapping / PBR / 接触阴影遥测；--aaa 额外启用 AAA 硬门并给出逐项修复诊断。
--before 可读 OnSet Lookdev JSON、MIT 参考 look JSON 或 PNG；PNG 额外输出全像素平均绝对差。`,
  examples: [
    'review_lookdev({"scene": "scenes/scene-001", "sheet_out": "review/lookdev-sheet.png"})',
    'review_lookdev({"scene": "scenes/scene-001", "before": "review/before.json", "out": "review/lookdev.json"})',
    'review_lookdev({"scene": "scenes/scene-001", "aaa": true, "strict": true})',
  ],
  params: {
    scene: { type: 'string', description: 'HTML 3D 镜头目录', required: true, positional: 0 },
    entry: { type: 'string', description: '可选的镜头目录内相对 HTML 入口' },
    before: { type: 'string', description: '之前 Lookdev JSON 报告或 PNG 截图' },
    sheet_out: { type: 'string', description: '多角度联系表 PNG 输出路径' },
    tiles: { type: 'boolean', description: '导出无缩放 <=960px 瓦片切片并追踪像素覆盖率', default: false },
    tiles_out: { type: 'string', description: '无缩放瓦片输出目录（设置时自动启用 --tiles）' },
    out: { type: 'string', description: '完整结构化 JSON 报告输出路径' },
    orbit_angles: { type: 'string', description: '逗号分隔的 2–16 个环绕角度，缺省每 45 度一圈' },
    width: { type: 'integer', description: '视口宽度（默认 1280）', default: 1280 },
    height: { type: 'integer', description: '视口高度（默认 720）', default: 720 },
    duration: { type: 'number', description: '确定性采样时刻（秒，默认 0.1）', default: 0.1 },
    aaa: { type: 'boolean', description: '启用 AAA 3D PBR/IBL/ToneMapping/接触阴影硬门', default: false },
    strict: { type: 'boolean', description: '默认材质/场景句柄缺失或运行错误时退出失败', default: false },
    timeout: timeout('60s', '无头 3D Lookdev 质检'),
  },
  run: async (p, { out, signal }) => {
    const timeoutNs = positiveDuration(p.timeout, 'timeout');
    const aaa = bool(p.aaa);
    const reportPath = str(p.out).trim();
    const explicitTilesOut = str(p.tiles_out).trim();
    const tilesDir =
      explicitTilesOut ||
      (bool(p.tiles)
        ? reportPath
          ? path.join(path.dirname(reportPath), 'lookdev-tiles')
          : path.join(str(p.scene), 'lookdev-tiles')
        : undefined);
    const report = await sceneqa.probeLookdev({
      sceneDir: str(p.scene),
      entry: str(p.entry) || undefined,
      widthPx: num(p.width) || 1280,
      heightPx: num(p.height) || 720,
      sampleTimeSeconds: p.duration === undefined ? 0.1 : num(p.duration),
      before: str(p.before) || undefined,
      contactSheetPath: str(p.sheet_out) || undefined,
      tilesDir,
      orbitAngles: orbitAngles(str(p.orbit_angles)),
      aaa,
      env: currentEnvironment(),
      signal: withTimeoutSignal(signal, timeoutNs),
      timeoutMs: Math.max(2000, Math.ceil(timeoutNs / 1e6)),
    });
    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      atomicWrite(reportPath, marshalIndent(report) + '\n', 0o644);
    }
    out.write(
      `Lookdev：网格 ${report.geometry.mesh_count}，默认/缺光影 ${report.geometry.unstylized_count}，` +
        `三角形 ${report.geometry.triangle_count}，draw call ${report.geometry.draw_calls}，` +
        `对比 ${report.luminance.contrast_spread}，压黑 ${formatFixed(report.luminance.crushed_black_ratio * 100, 2)}%，` +
        `高光溢出 ${formatFixed(report.luminance.blown_highlight_ratio * 100, 2)}%\n`,
    );
    for (const mesh of report.geometry.unstylized_meshes.slice(0, 8)) {
      out.write(`  - ${mesh.name}: ${mesh.material} (${mesh.reason})\n`);
    }
    if (aaa) {
      const gate = report.aaaLookdev;
      out.write(
        `AAA Lookdev：${gate.ok ? '通过' : '未通过'}，IBL ${gate.hasEnvironmentIBL ? '已配置' : '缺失'}，` +
          `ToneMapping ${gate.toneMapping ?? '未知'}，PBR 微表面 ${formatFixed(gate.pbrDetailCoverage * 100, 1)}%\n`,
      );
      for (const diagnostic of gate.diagnostics) {
        out.write(`AAA ${diagnostic.code}：${diagnostic.message} 修复：${diagnostic.repair}\n`);
      }
    }
    out.write(
      `主色：${report.luminance.dominant_colors.map((c) => `${c.hex} ${formatFixed(c.ratio * 100, 1)}%`).join('，')}\n`,
    );
    for (const error of report.runtime.errors) out.write(`运行时错误：${error}\n`);
    for (const error of report.runtime.webgl_errors) out.write(`WebGL 错误：${error}\n`);
    for (const warning of report.warnings) out.write(`提示：${warning}\n`);
    out.write(`质检：${report.ok ? '通过' : '未通过'}\n`);
    if (report.before) out.write(`前后对比：${report.before.source}\n`);
    if (report.contact_sheet) out.write(`多角度联系表：${report.contact_sheet.path}\n`);
    if (report.tiles) {
      out.write(
        `无缩放瓦片：${report.tiles.tiles.length} 块（${report.tiles.grid.cols}x${report.tiles.grid.rows}，max<=${report.tiles.grid.max_edge}px），` +
          `覆盖 ${report.tiles.coverage.seen_pixels}/${report.tiles.coverage.total_pixels} px -> ${report.tiles.out_dir}\n`,
      );
    }
    if (reportPath) out.write(`报告：${reportPath}\n`);
    if (aaa && !report.aaaLookdev.ok) throw new Error('AAA 3D Lookdev 质检未通过；请按上述诊断修复');
    if (bool(p.strict) && !report.ok) throw new Error('3D Lookdev 质检未通过');
    return { data: report };
  },
});
registerReviewFindingsCommands();
