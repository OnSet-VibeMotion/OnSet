/** 合成源码确定性扫描操作，由 review_cmd.ts 注册，保持操作表与 MCP schema 不变。 */
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '@onset/engine/determinism';
import { atomicWrite } from '@onset/engine/fsutil';
import { marshalIndent } from '@onset/engine/gojson';
import { str } from './ops/common';
import { defineOp } from './ops/op';

export function registerSceneLintCommand(): void {
  defineOp({
    name: 'scene_lint',
    cli: ['scene', 'lint'],
    ...(process.platform === 'win32'
      ? { scopes: ['orchestrator', 'renderer'] as Array<'orchestrator' | 'renderer'> }
      : {}),
    summary: '扫描镜头合成源码的确定性问题',
    description:
      `静态扫描镜头目录里渲染实际加载的合成源码，找出让渲染结果不可复现的写法。

这与渲染后的产物校验跑的是同一套规则：scene_run() / scene_run_all() 在渲染器退出后
会自动执行，命中即判本镜头失败且不重试。单独提供这一步，是为了在改完
合成代码后、重新渲染前先确认一遍。

扫描范围：从 index.html（没有时取顶层 .html，仍没有时向下两层找 index.html）
出发，沿 src、href、data-composition-src、import 与 CSS url() 的本地引用展开。
没被引用的草稿文件不参与判定。第三方库（vendor/、lib/、node_modules/ 等目录下，
带 .min / .bundle / .umd 后缀，或以许可证横幅开头的 JS）只记进报告的 skipped，
不做判定：库内部的 Math.random、requestAnimationFrame 不在渲染路径上。

规则：
  clock            Date.now()、performance.now()、无参 new Date()
  random           Math.random()
  raf              requestAnimationFrame
  interval         setInterval
  infinite-repeat  repeat: -1
  network          远程 fetch、XMLHttpRequest、WebSocket、EventSource
  remote-font      在线字体（Google Fonts）
  unpinned-cdn     jsdelivr / unpkg / esm.sh / cdnjs 上没有完整版本号的库
  remote-asset     其他远程资源

注释、字符串与正则字面量里提到这些 API 不算违规。渲染路径确实不经过的交互代码可在同一行注释写
` +
      determinism.AllowMarker +
      `: 理由
豁免，豁免项仍写进报告的 allowed。`,
    examples: [
      'scene_lint({"scene": "scenes/scene-003"})',
      'scene_lint({"scene": "scenes/scene-003", "report_json": "scenes/scene-003/lint.json"})',
    ],
    params: {
      scene: { type: 'string', description: '镜头目录', required: true, positional: 0 },
      report_json: { type: 'string', description: '把扫描结果写成 JSON 报告到该路径' },
    },
    run: (p, { out }) => {
      const dir = str(p.scene);
      const report = determinism.scan(dir);
      const contract = determinism.checkEngineContract(dir, { files: report.files });
      const glsl = determinism.checkSceneGlsl(dir, { files: report.files });
      const ok = report.ok && contract.ok && glsl.ok;
      if (str(p.report_json) !== '') {
        if (contract.contract || glsl.shaders_checked > 0 || !glsl.ok) {
          const target = str(p.report_json);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          const body = marshalIndent({
            schema_version: report.schema_version,
            ok,
            entries: report.entries ?? null,
            files: report.files ?? null,
            findings: report.findings
              ? report.findings.map(({ file, line, rule, message, snippet }) => ({
                  file,
                  line,
                  rule,
                  message,
                  snippet,
                }))
              : null,
            ...(report.allowed?.length ? { allowed: report.allowed } : {}),
            ...(report.skipped?.length ? { skipped: report.skipped } : {}),
            ...(report.hints?.length ? { hints: report.hints } : {}),
            ...(contract.contract ? { engine_contract: contract } : {}),
            ...(glsl.shaders_checked > 0 || !glsl.ok ? { glsl } : {}),
          });
          atomicWrite(target, body + '\n', 0o644);
        } else {
          determinism.writeJSON(report, str(p.report_json));
        }
      }
      for (const hint of report.hints ?? []) out.write(`提示：${hint}\n`);
      for (const skipped of report.skipped ?? []) out.write(`按第三方库跳过：${skipped}\n`);
      for (const allowed of report.allowed ?? []) out.write(`已豁免：${determinism.findingString(allowed)}\n`);
      for (const warn of contract.warnings) out.write(`警告：${determinism.formatEngineContractIssue(warn)}\n`);
      for (const warn of glsl.warnings) out.write(`警告：${determinism.formatGlslIssue(warn)}\n`);
      const detProblems = determinism.problems(report);
      const contractProblems = contract.errors.map(determinism.formatEngineContractIssue);
      const glslProblems = glsl.errors.map(determinism.formatGlslIssue);
      if (!ok) {
        const heading = !report.ok
          ? '合成源码存在确定性问题'
          : !contract.ok
            ? '合成源码未通过引擎契约校验'
            : '合成源码存在 GLSL 着色器错误';
        throw new Error(
          `${heading}：${dir}\n  - ${[...detProblems, ...contractProblems, ...glslProblems].join('\n  - ')}`,
        );
      }
      out.write(`合成源码扫描通过：${report.files?.length ?? 0} 个文件\n`);
      return {
        data: {
          ok: true,
          files: report.files ?? [],
          allowed: (report.allowed ?? []).map((f) => determinism.findingString(f)),
          skipped: report.skipped ?? [],
          hints: report.hints ?? [],
          ...(contract.contract
            ? {
                engine_contract: {
                  style_key: contract.style_key,
                  ok: contract.ok,
                  warnings: contract.warnings.map(determinism.formatEngineContractIssue),
                  deviations: contract.deviations,
                },
              }
            : {}),
          ...(glsl.shaders_checked > 0
            ? { glsl: { ok: glsl.ok, shaders_checked: glsl.shaders_checked, warnings: glsl.warnings.length } }
            : {}),
        },
      };
    },
  });
}
