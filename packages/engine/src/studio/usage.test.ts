import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as ledger from '../ledger';
import { sceneRendering } from './scenes';
import { lastTurn, newSessionFixture, setEnv, sleep, studioRequest, tempDir, waitIdle } from './testsupport';

/** 起一轮会卡住的对话（FAKE_SLEEP / FAKE_RESULT_THEN_SLEEP），等编排工具到了该到的位置再取消，等这一轮收尾。 */
async function startAndCancel(f: ReturnType<typeof newSessionFixture>, ready?: () => boolean): Promise<void> {
  const { status, body } = await studioRequest(f.s, 'POST', '/api/sessions', '{"title":"取消"}');
  expect(status).toBe(201);
  const id = body.session_id as string;
  const started = await studioRequest(f.s, 'POST', `/api/sessions/${id}/turns`, '{"message":"改一下"}');
  expect(started.status).toBe(202);
  // 等编排工具真正启动（或发出约定的哨兵）后再取消（同 sessions.test.ts 的取消用例）。
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (ready ? ready() : fs.existsSync(f.argsLog) && fs.readFileSync(f.argsLog, 'utf8').endsWith('\n')) break;
    await sleep(20);
  }
  const cancelled = await studioRequest(f.s, 'POST', `/api/sessions/${id}/cancel`);
  expect(cancelled.status).toBe(200);
  const detail = await waitIdle(f, id);
  expect(lastTurn(detail).status).toBe('cancelled');
}

describe('usage', () => {
  // 每轮对话的编排用量记进项目账本，账本不算这一轮的改动，回退后账还在。
  it('chat turn usage is recorded and survives revert', async () => {
    const f = newSessionFixture();
    let { status, body } = await studioRequest(f.s, 'POST', '/api/sessions', '{"title":"记账"}');
    expect(status).toBe(201);
    const id = body.session_id as string;
    ({ status, body } = await studioRequest(f.s, 'POST', `/api/sessions/${id}/turns`, '{"message":"改一下"}'));
    expect(status).toBe(202);
    const turnID = body.turn_id as string;
    const detail = await waitIdle(f, id);
    for (const change of lastTurn(detail).changes)
      expect(change.path, '账本不能算进一轮的改动').toBe('scenes/scene-001/prompt.md');
    ({ status } = await studioRequest(f.s, 'POST', `/api/turns/${turnID}/revert`, '{}'));
    expect(status).toBe(200);

    const entries = ledger.read(ledger.projectFile(f.root));
    expect(entries).toHaveLength(1);
    const e = entries![0];
    expect(e.source).toBe(ledger.SourceStudio);
    expect(e.turn).toBe(turnID);
    expect(e.tool).toBe('claude');
    expect(e.model).toBe('claude-fake');
    expect(e.status).toBe('succeeded');
    expect(e.usage?.output_tokens).toBe(4);

    ({ status, body } = await studioRequest(f.s, 'GET', '/api/scenes'));
    expect(status).toBe(200);
    const { orchestrator, total } = body.usage;
    expect(orchestrator.calls).toBe(1);
    expect(total.output_tokens).toBe(4);
    expect(total.cost_usd).toBe(0.01);
  });

  // 只认进行中标记：没有标记时日志再新也不算渲染中。
  it('scene rendering needs the live marker', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'render-s1.stream.jsonl'), '{}');
    expect(sceneRendering(dir, 's1'), '刚写的日志、没有标记：不算渲染中').toBe(false);
  });

  // 取消的一轮没读到用量：账照记（钱可能已花），usage 留空而不是编一个 0；账本读出与汇总照常。
  it('cancelled turn without reported usage is ledgered honestly', async () => {
    const f = newSessionFixture();
    setEnv('FAKE_SLEEP', '5');
    await startAndCancel(f);
    const file = ledger.projectFile(f.root);
    const entries = ledger.read(file);
    expect(entries).toHaveLength(1);
    expect(entries![0].status).toBe('cancelled');
    expect(entries![0].usage ?? null).toBeNull();
    // 原始行里没有 usage 字段：不是 0，也不是看似完整的总数。
    const line = fs.readFileSync(file, 'utf8').trim();
    expect(line).toContain('"status":"cancelled"');
    expect(line).not.toContain('"usage"');
    // 汇总把这一次标成「没读到用量」的下限，而不是当作 0 消耗。
    const summary = ledger.summarize(entries);
    expect(summary.calls).toBe(1);
    expect(summary.total.partial).toBe(true);
  });

  // 取消前编排工具已经报过用量（opencode、mcode 这类逐步上报的）：如实记下，不因为取消丢掉。
  it('cancelled turn keeps the usage reported before the cancel', async () => {
    const f = newSessionFixture();
    // 假 claude 打印带用量的 result 行后建哨兵文件再挂住：等哨兵出现再取消，用量行必定已被读到。
    const sentinel = path.join(tempDir(), 'result-sentinel');
    setEnv('FAKE_RESULT_THEN_SLEEP', sentinel);
    await startAndCancel(f, () => fs.existsSync(sentinel));
    const entries = ledger.read(ledger.projectFile(f.root));
    expect(entries).toHaveLength(1);
    expect(entries![0].status).toBe('cancelled');
    expect(entries![0].usage?.input_tokens).toBe(3);
    expect(entries![0].usage?.output_tokens).toBe(4);
    expect(ledger.summarize(entries).total.output_tokens).toBe(4);
  });
});
