/**
 * 试渲染：在临时目录里用 HyperFrames 渲染一个 1 秒的小镜头，看这台电脑能不能出片。
 *
 * 给 Windows 用的：那里渲染借用客户端自带的浏览器走的是引导脚本接管的路（hyperframes/browserhook.ts），
 * 隐藏窗口截图等行为只有真机才验证得了。命令行不对外，用户只能在安装页点这个按钮；走的是与真正渲染同一个入口
 * （hyperframes.cliCommandFor），所以这里能出片，镜头渲染就能出片。成功时回传中间一帧给用户看，失败时回传原因与输出的最后几行。
 *
 * 同一时间只跑一次；不占项目写锁（只写临时目录）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envMap } from '../envutil';
import * as hyperframes from '../hyperframes';
import { newToolchain, validateFrame } from '../mediaprobe';
import { start } from '../procgroup';
import { methodNotAllowed, writeError, writeJSON } from './http';
import { RenderProgress } from './render_progress';

/** 试渲染的结果。 */
export interface RenderCheckResult {
  ok: boolean;
  /** 从开始到出片用了多少秒。 */
  seconds: number;
  /** 用的是哪种浏览器：lent（借用客户端自带的）、own（用户自己指定的）、downloaded（HyperFrames 自己下载的）。 */
  browser: 'lent' | 'own' | 'system' | 'downloaded';
  /** 借用客户端浏览器时走的是不是引导脚本接管的路（Windows 上是）。 */
  hooked: boolean;
  /** 中间一帧（PNG 的 data URL）；失败时省略。 */
  frame?: string;
  error?: string;
  phase?: string;
  phase_ms?: Record<string, number>;
  software_retry?: boolean;
  /** HyperFrames 输出的最后几行。 */
  log_tail?: string[];
}

/**
 * 试渲染的小镜头：暖色底、一行中英文字（看得出字体能显示）。不用 GSAP、不连网：要查的是浏览器能不能出片，
 * 不让网络问题混进来。
 */
const composition = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
html,body{margin:0;background:#000}
#main{position:absolute;inset:0;background:#c8844a;overflow:hidden}
#title{position:absolute;left:32px;top:72px;font:bold 44px sans-serif;color:#fff}
#bar{position:absolute;left:32px;bottom:40px;width:256px;height:10px;background:#2a2520}
</style></head><body>
<div id="main" data-composition-id="main" data-start="0" data-duration="1" data-width="320" data-height="240" data-no-timeline>
  <div id="title">片场 OnSet</div>
  <div id="bar"></div>
</div>
</body></html>
`;

let running = false;

/** 本次渲染会用哪种浏览器（与 hyperframes.cliCommandFor 的判断一致）。 */
function browserKind(env: Record<string, string>): { browser: RenderCheckResult['browser']; hooked: boolean } {
  if (env[hyperframes.HyperFramesBrowserEnv]) return { browser: 'own', hooked: false };
  const selected = hyperframes.browserFor(env);
  if (selected && selected !== env[hyperframes.BrowserEnv]) return { browser: 'system', hooked: false };
  if (selected) return { browser: 'lent', hooked: env[hyperframes.BrowserHookEnv] === '1' };
  return { browser: 'downloaded', hooked: false };
}

function tail(text: string, lines = 15): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l !== '' && !l.startsWith('@hf-progress'))
    .slice(-lines);
}

/** 跑一次 HyperFrames render，最多等 timeoutMs。 */
async function render(
  spec: hyperframes.CLICommandSpec,
  cwd: string,
  timeoutMs: number,
): Promise<{ ok: boolean; output: string; progress: RenderProgress; failure?: string }> {
  const idleMs = 60_000;
  const overall = AbortSignal.timeout(timeoutMs);
  const idle = new AbortController();
  const signal = AbortSignal.any([overall, idle.signal]);
  const progress = new RenderProgress();
  let watchdog: ReturnType<typeof setTimeout>;
  const reset = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => idle.abort(), idleMs);
    watchdog.unref();
  };
  let output = '';
  reset();
  try {
    const running = await start(spec.file, spec.args, {
      cwd,
      env: spec.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
    });
    const keep = (source: 'stdout' | 'stderr', chunk: string) => {
      output = (output + chunk).slice(-64_000);
      if (progress.push(chunk, source)) reset();
    };
    running.child.stdout?.setEncoding('utf8').on('data', (chunk: string) => keep('stdout', chunk));
    running.child.stderr?.setEncoding('utf8').on('data', (chunk: string) => keep('stderr', chunk));
    await running.wait();
    return { ok: true, output, progress };
  } catch (error) {
    const failure = idle.signal.aborted
      ? `试渲染在 ${progress.phase} 阶段连续 ${idleMs / 1000} 秒无进展`
      : overall.aborted
        ? `试渲染超过 ${Math.round(timeoutMs / 1000)} 秒，最后阶段 ${progress.phase}`
        : (error as Error).message;
    return { ok: false, output: output + '\n' + failure + '\n', progress, failure };
  } finally {
    clearTimeout(watchdog!);
  }
}

/** 试渲染一次。env 缺省取本进程的环境（客户端主进程设好的借用浏览器的变量都在里面）。 */
export async function runRenderCheck(
  env: Record<string, string> = envMap(),
  timeoutMs = 180_000,
): Promise<RenderCheckResult> {
  let kind = browserKind(env);
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 100) / 10;
  let cli: string;
  try {
    cli = hyperframes.requireCLI(env);
  } catch (err) {
    return { ok: false, seconds: 0, ...kind, error: (err as Error).message };
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'onset-render-check-'));
  try {
    const out = path.join(dir, 'check.mp4');
    await fs.promises.writeFile(path.join(dir, 'index.html'), composition);
    const args = ['render', '--output', out, '--workers', '1', '--quality', 'draft', dir];
    const remaining = () => Math.max(1, timeoutMs - (Date.now() - started));
    let run = await render(hyperframes.cliCommandFor(cli, env, args), dir, remaining());
    let softwareRetry = false;
    // 原生 Chrome 启动失败或在首帧前退出时，同一个总时限内回退一次客户端浏览器。
    if (
      !run.ok &&
      run.progress.frames === 0 &&
      kind.browser === 'system' &&
      remaining() > 10_000 &&
      /failed to launch|browser.*(?:closed|disconnect)|target closed|checking browser GPU/i.test(run.output)
    ) {
      softwareRetry = run.progress.phase === 'start_browsers' && /checking browser GPU/i.test(run.output);
      const fallback = softwareRetry
        ? { ...env, PRODUCER_BROWSER_GPU_MODE: 'software' }
        : { ...env, ONSET_RENDER_BROWSER: 'bundled' };
      await fs.promises.rm(out, { force: true });
      const first = tail(run.output, 4);
      kind = browserKind(fallback);
      run = await render(hyperframes.cliCommandFor(cli, fallback, args), dir, remaining());
      const retry = softwareRetry ? 'GPU 探测未能完成，已使用软件图形重试试渲染' : '已切换至客户端浏览器重试';
      run.output = first.join('\n') + '\n[onset] ' + retry + '\n' + run.output;
    }
    const timing = {
      phase: run.progress.phase,
      phase_ms: run.progress.milliseconds,
      ...(softwareRetry ? { software_retry: true } : {}),
    };
    if (!run.ok) {
      return { ok: false, seconds: seconds(), ...kind, ...timing, error: run.failure, log_tail: tail(run.output) };
    }
    try {
      const png = path.join(dir, 'frame.png');
      const visible = await validateFrame(
        newToolchain(env),
        out,
        0.5,
        AbortSignal.timeout(Math.min(15_000, remaining())),
        png,
      );
      if (!visible) throw new Error('画面为空白或纯色，请检查浏览器和素材加载');
      const frame = 'data:image/png;base64,' + (await fs.promises.readFile(png)).toString('base64');
      return { ok: true, seconds: seconds(), ...kind, ...timing, frame };
    } catch (error) {
      return {
        ok: false,
        seconds: seconds(),
        ...kind,
        ...timing,
        error: (error as Error).message,
        log_tail: tail(run.output),
      };
    }
  } finally {
    // Windows 上编码器或系统扫描可在子进程刚退出时短暂占用临时目录。
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  }
}

/** POST /api/setup/render-check：试渲染一次，跑完才返回（十几秒）。同一时间只跑一次。 */
export async function renderCheckAPI(request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (running) return writeError(409, 'render_check_running', '已经在试渲染了');
  running = true;
  try {
    return writeJSON(200, await runRenderCheck());
  } finally {
    running = false;
  }
}
