/**
 * 操作的执行进程：`onset.cjs __op <名字> <参数 JSON>`。工具服务与客户端后端都起这个进程跑一条操作——
 * 渲染、拼接动辄几小时，放在单独的进程里才能整组取消，崩了也不拖垮调用方。
 *
 * 输出协议见 @onset/engine/opworker。
 */
import * as director from '@onset/engine/director';
import * as envutil from '@onset/engine/envutil';
import {
  OpBrokerEnv,
  OpBrokerRelayedEnv,
  OpScopeEnv,
  ResultMarker,
  relayOperation,
  type WorkerResult,
} from '@onset/engine/opworker';
import { ExitError, type Out } from '../cobra';
import {
  findOp,
  normalizeToolParams,
  type OpScope,
  opScopes,
  ParamError,
  type ParamValues,
  serializeWorkerParams,
} from './op';

/** 失败的退出码：与命令行相同，127 缺外部命令，130 被中断，ExitError 透传子进程的。 */
export function exitCodeOf(err: unknown, signal: AbortSignal): number {
  if (err instanceof ExitError) return err.code;
  if (signal.aborted) return 130;
  if (String((err as Error)?.message ?? '').includes(envutil.MissingToolPrefix)) return 127;
  return 1;
}

/**
 * 调用方把制作人在用的模型服务（含 key）经 stdin 交来（director.ServiceStdinEnv）：读出来只放在这个进程的内存里
 * （director.useService），变量随即从环境里删掉，免得这个进程再起的子进程以为 stdin 上也有。
 */
export async function takeHandedService(
  input: AsyncIterable<unknown> = process.stdin,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (env[director.ServiceStdinEnv] !== '1') return;
  delete env[director.ServiceStdinEnv];
  const chunks: Buffer[] = [];
  for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    parsed = null;
  }
  director.useService(director.parseResolvedService(parsed));
}

export async function runOpWorker(
  name: string,
  paramsJSON: string,
  out: Out,
  signal: AbortSignal,
  unsafe: boolean,
): Promise<number> {
  const receivedKeys = process.env[director.ServiceStdinEnv] === '1';
  await takeHandedService();
  const finish = (r: WorkerResult): number => {
    out.write(ResultMarker + JSON.stringify(r) + '\n');
    return r.exit_code;
  };
  const op = findOp(name);
  if (!op) return finish({ ok: false, error: `没有这个操作：${name}`, param_error: true, exit_code: 1 });
  // 调用方要求的权限范围（客户端替第三方插件调 onset 操作时给 orchestrator）：不在范围里的操作一律拒绝。
  const scope = process.env[OpScopeEnv];
  if (scope && !opScopes(op).includes(scope as OpScope))
    return finish({ ok: false, error: `${name} 不在 ${scope} 能调用的范围里`, param_error: true, exit_code: 1 });
  let params: ParamValues;
  try {
    const parsed: unknown = paramsJSON.trim() === '' ? {} : JSON.parse(paramsJSON);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      throw new ParamError('参数要是一个 JSON 对象');
    params = normalizeToolParams(op, parsed as ParamValues);
  } catch (err) {
    return finish({ ok: false, error: (err as Error).message, param_error: true, exit_code: 1 });
  }
  try {
    const broker = process.env[OpBrokerEnv];
    if (broker && director.KeyOps.has(name) && !receivedKeys && process.env[OpBrokerRelayedEnv] !== '1') {
      return await relayOperation(
        broker,
        {
          name,
          params: serializeWorkerParams(params),
          cwd: process.cwd(),
          renderer: process.env.RENDERER ?? '',
          rendererModel: process.env.RENDERER_MODEL ?? '',
          rendererOptions: process.env.RENDERER_OPTIONS ?? '',
          orchestrator: process.env.ORCHESTRATOR ?? '',
        },
        (text) => out.write(text),
        signal,
      );
    }
    const result = await op.run(params, { out, err: out, signal, unsafe, invocation: 'worker' });
    return finish({ ok: true, data: result ? result.data : undefined, exit_code: 0 });
  } catch (err) {
    const message = err instanceof ExitError ? err.bare : String((err as Error)?.message ?? err);
    return finish({
      ok: false,
      error: message,
      param_error: err instanceof ParamError,
      exit_code: exitCodeOf(err, signal),
    });
  }
}
