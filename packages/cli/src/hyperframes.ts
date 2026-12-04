/**
 * hyperframes：onset 管理的固定版本 HyperFrames CLI 的入口，参数原样转给它。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { marshal } from '@onset/engine/gojson';
import * as hyperframes from '@onset/engine/hyperframes';
import * as mediaprobe from '@onset/engine/mediaprobe';
import * as scene from '@onset/engine/scene';
import { renderBudgetArgs } from '@onset/engine/schedule';
import { assertCoverAfterFilm } from '@onset/engine/studio';
import * as studioview from '@onset/engine/studioview';
import { windowsRenderMetrics } from '@onset/engine/windowsruntime';
import { currentEnvironment, hyperframesVersion } from './cli';
import { ExitError } from './cobra';
import { RenderAdvice, SnapshotAdvice, SnapshotMaxWidth, shouldShrinkSnapshot, snapshotStills } from './hfsnapshot';
import { str, strs } from './ops/common';
import { defineOp, ParamError } from './ops/op';

/** 参数里有没有指向项目 covers/ 目录的路径（封面合成的目录或其中的文件）。 */
function touchesCovers(argv: readonly string[], root: string): boolean {
  const covers = path.join(root, 'covers');
  return argv.some((arg) => {
    if (arg.startsWith('-')) return false;
    const rel = path.relative(covers, path.resolve(arg));
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}

defineOp({
  name: 'hyperframes',
  cli: ['hyperframes'],
  summary: '运行 onset 管理的固定版本 HyperFrames CLI',
  description:
    `用固定版本 ` +
    hyperframesVersion +
    ` 的 HyperFrames CLI 执行 subcommand 与 args，工作目录不变，退出码透传。

CLI 是前置资源，在客户端工具准备页装在用户级目录（默认 ~/.local/share/onset/hyperframes/cli-` +
    hyperframesVersion +
    `，
可用 ` +
    hyperframes.CLIDirEnv +
    ` 指定），所有项目共用。这里只用不装：没装好就报错，请用户在客户端工具准备页安装。

调用 HyperFrames 一律经这个工具，不要用 npx：npx 会在渲染途中现下载，网络不好时整次渲染白跑。
子命令自己的用法：hyperframes({"subcommand": "<子命令>", "args": ["--help"]})。`,
  examples: [
    'hyperframes({"subcommand": "lint"})',
    'hyperframes({"subcommand": "check", "args": ["--json"]})',
    'hyperframes({"subcommand": "snapshot", "args": ["--at", "1.5", "--describe", "false"]})',
    'hyperframes({"subcommand": "render"})',
  ],
  // subcommand 不设必填：命令行透传时全部原始参数都在 args 里，由 run 取第一个当子命令。
  params: {
    subcommand: { type: 'string', description: 'HyperFrames 子命令，例如 lint、check、render', positional: 0 },
    args: { type: 'strings', description: '子命令之后的参数，例如 ["--json"]、["--at", "1.5"]', positional: 'rest' },
  },
  scopes: ['orchestrator', 'renderer'],
  passthrough: true,
  run: (p, { out, err, signal }) => {
    let argv = strs(p.args);
    const sub = str(p.subcommand);
    if (sub !== '') argv = [sub, ...argv];
    if (argv.length === 0) throw new ParamError('hyperframes 要给 subcommand，例如 {"subcommand": "lint"}');
    const env = currentEnvironment();
    argv = renderBudgetArgs(argv, env);
    // 封面顺序硬约束（仅客户端会话）：整片编排流程里 covers/ 的制作要等成片出来；纯终端 CLI 不拦。
    if (argv[0] !== 'docs' && (env[studioview.ViewInboxEnv] ?? '') !== '') {
      const root = scene.findProjectRoot(process.cwd());
      if (root && touchesCovers(argv, root)) assertCoverAfterFilm(root);
    }
    const dir = hyperframes.requireCLI(env);
    const spec = hyperframes.cliCommandFor(dir, env, argv);
    return new Promise<void>((resolve, reject) => {
      const child = spawn(spec.file, spec.args, { env: spec.env, stdio: ['inherit', 'pipe', 'pipe'], signal });
      let tail = '';
      // snapshot 的输出里有它写出的截图路径，跑完按它缩小单帧（hfsnapshot.ts）；输出只有几十行。
      const snapshot = argv[0] === 'snapshot';
      const shrink = shouldShrinkSnapshot(argv);
      let printed = '';
      if (process.platform === 'win32') {
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
      }
      child.stdout.on('data', (chunk) => {
        const text = String(chunk);
        if (process.platform === 'win32') tail = (tail + text).slice(-24000);
        if (snapshot) printed += text;
        out.write(text);
      });
      child.stderr.on('data', (chunk) => err.write(String(chunk)));
      child.on('error', reject);
      child.on('close', async (code) => {
        if (code === 0 && snapshot) {
          const stills = snapshotStills(printed, process.cwd());
          const toolchain = mediaprobe.newToolchain(env);
          if (stills.length) {
            try {
              let visible = false;
              for (const still of stills) {
                const deadline = AbortSignal.timeout(10_000);
                if (
                  await mediaprobe.validateFrame(
                    toolchain,
                    still,
                    0,
                    signal ? AbortSignal.any([signal, deadline]) : deadline,
                  )
                )
                  visible = true;
              }
              if (!visible) throw new Error('所有截图均为空白或纯色，请检查取景、素材加载与画面时间');
            } catch (error) {
              reject(error);
              return;
            }
          }
          let shrunk = 0;
          try {
            for (const still of shrink ? stills : [])
              if (await mediaprobe.shrinkPNG(toolchain, still, SnapshotMaxWidth, signal)) shrunk++;
          } catch (e) {
            err.write(`截图没能缩小（照常可用，只是看图更费 token）：${(e as Error).message}\n`);
          }
          if (shrunk > 0)
            out.write(
              `onset 已把 ${shrunk} 张单帧截图缩到宽 ${SnapshotMaxWidth}（省看图的 token）；${SnapshotAdvice}\n`,
            );
        }
        if (code === 0 && argv[0] === 'render') out.write(RenderAdvice + '\n');
        if (code === 0) {
          if (process.platform === 'win32' && argv[0] === 'render') {
            const metrics = windowsRenderMetrics(tail);
            if (metrics) {
              const encodeLabel = metrics.encode_during_capture ? '编码（与取帧重叠）' : '编码';
              const encodeSeconds = metrics.seconds.encode === undefined ? '未报告' : metrics.seconds.encode + 's';
              out.write(
                `Windows 渲染：浏览器画面路径 ${metrics.browser_hardware.toUpperCase()}，取帧 ${metrics.seconds.capture ?? 0}s，${encodeLabel} ${encodeSeconds}\n`,
              );
              if (env.ONSET_WINDOWS_RESOURCES_DIR) {
                try {
                  const log = path.join(env.ONSET_WINDOWS_RESOURCES_DIR, 'logs', 'hyperframes-performance.jsonl');
                  fs.mkdirSync(path.dirname(log), { recursive: true });
                  fs.appendFileSync(
                    log,
                    marshal({ at: new Date().toISOString(), scene: path.basename(process.cwd()), ...metrics }) + '\n',
                  );
                } catch {
                  /* 原渲染日志已经完整写出，辅助指标写不成不能让成品判失败。 */
                }
              }
            }
          }
          resolve();
        } else if (code !== null) reject(new ExitError(code, `hyperframes 退出码 ${code}`));
        else reject(new Error('signal: killed'));
      });
    });
  },
});
