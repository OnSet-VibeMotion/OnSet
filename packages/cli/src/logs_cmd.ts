/**
 * 诊断日志导出命令行入口（`onset logs export`）。
 *
 * 复用 `@onset/engine/diagnostics` 的统一脱敏与打包管道，面向 CLI 排查与自动化脚本：
 * - scopes 固定为 `['cli']`，不进入编排/渲染器 MCP 工具表（保持 compact MCP +0 B 零膨胀）；
 * - 注册在 ops 操作表，支持 `onset ops list --json` / `onset ops schema logs export --json` 与全局 `--json` 输出。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as diagnostics from '@onset/engine/diagnostics';
import { getToolVersion } from '@onset/engine/version';
import { defineGroup } from './ops/cli';
import { bool, str } from './ops/common';
import { defineOp, ParamError } from './ops/op';
import './logs_activity_cmd';

defineGroup({
  path: ['logs'],
  summary: '诊断日志导出与排查',
  description:
    '采集并脱敏打包系统环境摘要、桌面端滚动日志、onset 用户级日志与可选的项目诊断日志，生成便于排查或提交 Issue 的 ZIP 诊断包。',
});

function looksLikeOnsetProject(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'onset.conf')) || fs.existsSync(path.join(dir, 'onset.flow.json'));
}

defineOp({
  name: 'logs_export',
  cli: ['logs', 'export'],
  scopes: ['cli'],
  summary: '导出脱敏后的诊断日志 ZIP 包（系统信息、运行日志与可选项目诊断）',
  description: `一键采集系统与依赖摘要、桌面端滚动日志、用户级 onset 日志（如 setup.log）以及可选的项目诊断日志，
执行严格敏感信息脱敏（绝不打包原始 .env、services.json 密钥、大体积媒体或二进制文件），输出标准 ZIP 诊断包。`,
  examples: [
    'logs_export({})',
    'logs_export({"output": "/tmp/onset-diagnostics.zip", "project": "."})',
    'logs_export({"no_project": true})',
  ],
  params: {
    output: {
      type: 'string',
      shorthand: 'o',
      description: '输出 ZIP 路径（留空默认在当前目录生成 onset-diagnostics-YYYYMMDD-HHmmss.zip）',
    },
    project: {
      type: 'string',
      description: '项目根目录（留空且未传 --no-project 时，若当前目录是片场项目则自动附带）',
    },
    no_project: {
      type: 'boolean',
      description: '不包含项目诊断日志，仅导出系统信息与桌面端/用户级日志',
    },
    desktop_logs_dir: {
      type: 'string',
      description: '显式指定桌面端滚动日志目录（留空时按平台默认位置自动探测）',
    },
  },
  run: (p, { out }) => {
    const rawOutput = str(p.output).trim();
    const rawProject = str(p.project).trim();
    const noProject = bool(p.no_project);
    const desktopLogsDir = str(p.desktop_logs_dir).trim();

    if (noProject && rawProject !== '') {
      throw new ParamError('logs_export 不能同时指定 --project 与 --no-project');
    }

    let projectRoot = '';
    if (!noProject) {
      if (rawProject !== '') {
        projectRoot = path.resolve(rawProject);
        if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
          throw new ParamError(`项目目录不存在或不是文件夹：${rawProject}`);
        }
      } else {
        const cwd = process.cwd();
        if (looksLikeOnsetProject(cwd)) projectRoot = cwd;
      }
    }

    const outputPath =
      rawOutput !== '' ? path.resolve(rawOutput) : diagnostics.defaultDiagnosticsZipPath(process.cwd());
    const result = diagnostics.exportDiagnosticsZip({
      outputPath,
      exporter: 'cli',
      cliVersion: getToolVersion(),
      projectRoot,
      includeProject: !noProject && projectRoot !== '',
      desktopLogsDir: desktopLogsDir || undefined,
    });

    const projectNote = result.included_project ? '，含项目诊断' : '，不含项目诊断';
    out.write(
      `已导出脱敏诊断日志包（共 ${result.file_count} 个文件，${result.bytes} 字节${projectNote}）：${result.path}\n`,
    );
    return { data: result };
  },
});
