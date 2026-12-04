// @vitest-environment jsdom
/*
 * 一轮结尾的用量展示（chat/TurnEnd.tsx）：
 * 普通轮拆成「新输入 / 缓存命中 / 输出」三段，缓存命中不混进新输入；
 * 旧事件没有 cached 字段时全部输入算新输入、不显示缓存段；
 * 取消轮拿不到用量时明说「已取消，用量未上报」，拿得到就如实显示，绝不显示 0 或看似完整的总数。
 */

import { screen } from '@testing-library/react';
import { describe, expect, test } from 'vitest';
import { createStudio, turnDone, turnStart } from './studioHarness';

const doneLine = () => document.querySelector('.done-line');
const pauseLine = () => document.querySelector('.pause-line');

describe('turn end usage breakdown', () => {
  test('done turn splits fresh input, cache hits and output', async () => {
    const studio = createStudio();
    studio.render();
    await screen.findByText('说说要做什么');
    await studio.emit([
      ...turnStart('t1', '改一下'),
      // 口径与引擎 tools.Usage 一致：input_tokens 含缓存命中与缓存写入，cached_input_tokens 是其中命中缓存的部分。
      {
        kind: 'usage',
        turn_id: 't1',
        usage: { input_tokens: 2_634_912, cached_input_tokens: 2_609_104, output_tokens: 9_104 },
      },
      ...turnDone('t1', '改好了'),
    ]);
    const line = doneLine();
    expect(line?.textContent).toContain(`新输入 ${(25_808).toLocaleString()}`);
    expect(line?.textContent).toContain(`缓存命中 ${(2_609_104).toLocaleString()}`);
    expect(line?.textContent).toContain(`输出 ${(9_104).toLocaleString()}`);
    // 不再显示把缓存命中混进去的总数。
    expect(line?.textContent).not.toContain((2_644_016).toLocaleString());
    // 总计挪进悬浮说明，不丢。
    expect(line?.querySelector('.mono')?.getAttribute('title')).toContain((2_644_016).toLocaleString());
  });

  test('old events without cached fields show all input as fresh input', async () => {
    const studio = createStudio();
    studio.render();
    await screen.findByText('说说要做什么');
    await studio.emit([
      ...turnStart('t1', '改一下'),
      { kind: 'usage', turn_id: 't1', usage: { input_tokens: 120, output_tokens: 7 } },
      ...turnDone('t1', '改好了'),
    ]);
    const line = doneLine();
    expect(line?.textContent).toContain(`新输入 ${(120).toLocaleString()}`);
    expect(line?.textContent).toContain(`输出 ${(7).toLocaleString()}`);
    expect(line?.textContent).not.toContain('缓存命中');
  });

  test('cancelled turn without reported usage says so instead of showing zero', async () => {
    const studio = createStudio();
    studio.render();
    await screen.findByText('说说要做什么');
    await studio.emit([...turnStart('t1', '改一下'), { kind: 'turn-end', turn_id: 't1', status: 'cancelled' }]);
    const line = pauseLine();
    expect(line?.textContent).toContain('已停止这一轮');
    expect(line?.textContent).toContain('已取消，用量未上报');
    expect(line?.textContent).not.toContain('0');
  });

  test('cancelled turn with reported usage shows it honestly', async () => {
    const studio = createStudio();
    studio.render();
    await screen.findByText('说说要做什么');
    await studio.emit([
      ...turnStart('t1', '改一下'),
      // opencode、mcode 这类逐步报用量的工具，取消前已经报了几步：如实记、如实显示。
      { kind: 'usage', turn_id: 't1', usage: { input_tokens: 4_096, cached_input_tokens: 3_000, output_tokens: 128 } },
      { kind: 'turn-end', turn_id: 't1', status: 'cancelled' },
    ]);
    const line = pauseLine();
    expect(line?.textContent).toContain('已停止这一轮');
    expect(line?.textContent).toContain(`新输入 ${(1_096).toLocaleString()}`);
    expect(line?.textContent).toContain(`缓存命中 ${(3_000).toLocaleString()}`);
    expect(line?.textContent).toContain(`输出 ${(128).toLocaleString()}`);
    expect(line?.textContent).not.toContain('用量未上报');
  });
});
