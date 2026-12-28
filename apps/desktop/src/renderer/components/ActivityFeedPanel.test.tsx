// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type MockRequest, mockApi, reply } from '../testing';
import type { ActivityDiffResponse, ActivityListItem } from '../types';
import { ActivityFeedPanel } from './ActivityFeedPanel';

afterEach(() => {
  vi.restoreAllMocks();
});

const sampleEntries: ActivityListItem[] = [
  {
    id: 'act-2',
    timestamp: '2026-12-28T08:00:00.000Z',
    actor: 'renderer',
    action: 'edit_prompt',
    summary: '优化镜头 1 提示词节奏',
    files: [
      {
        path: 'scenes/scene-001/prompt.md',
        status: 'modified',
        beforeSha: 'a'.repeat(64),
        afterSha: 'b'.repeat(64),
        linesAdded: 3,
        linesRemoved: 1,
      },
    ],
    canRollback: true,
  },
  {
    id: 'act-1',
    timestamp: '2026-12-28T07:55:00.000Z',
    actor: 'orchestrator',
    action: 'create_prompt',
    summary: '初始化镜头 1',
    files: [
      {
        path: 'scenes/scene-001/prompt.md',
        status: 'added',
        afterSha: 'a'.repeat(64),
        linesAdded: 4,
        linesRemoved: 0,
      },
    ],
    canRollback: false,
    revertedBy: 'act-0',
  },
];

const sampleDiff: ActivityDiffResponse = {
  entryId: 'act-2',
  files: [
    {
      path: 'scenes/scene-001/prompt.md',
      status: 'modified',
      linesAdded: 3,
      linesRemoved: 1,
      truncated: true,
      unified: '--- a/scenes/scene-001/prompt.md\n+++ b/scenes/scene-001/prompt.md\n',
      hunks: [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 1,
          newLines: 4,
          header: '@@ -1,2 +1,4 @@',
          lines: [
            { type: 'context', prefix: ' ', content: 'line 1', oldLine: 1, newLine: 1 },
            { type: 'remove', prefix: '-', content: 'old pace', oldLine: 2 },
            { type: 'add', prefix: '+', content: 'snappy pace', newLine: 2 },
          ],
        },
      ],
    },
  ],
};

describe('ActivityFeedPanel', () => {
  it('renders activity timeline list, file chips, badges, and empty state', async () => {
    mockApi({
      '/api/projects/p1/activity': { projectId: 'p1', activities: sampleEntries },
    });

    render(<ActivityFeedPanel projectId="p1" />);

    expect(await screen.findByText('优化镜头 1 提示词节奏')).toBeTruthy();
    expect(screen.getByText('renderer')).toBeTruthy();
    expect(screen.getByText('orchestrator')).toBeTruthy();
    expect(screen.getByText('+3')).toBeTruthy();
    expect(screen.getByText('-1')).toBeTruthy();
    expect(screen.getByText('已撤回 / Reverted')).toBeTruthy();
    // 只有 canRollback === true 的条目显示撤回按钮
    expect(screen.getAllByRole('button', { name: /撤回此步/ })).toHaveLength(1);
  });

  it('fetches and expands unified diff hunks with truncation notice, and toggles closed', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      '/api/projects/p1/activity': { projectId: 'p1', activities: [sampleEntries[0]] },
      '/api/projects/p1/activity/act-2/diff': sampleDiff,
    });

    render(<ActivityFeedPanel projectId="p1" />);
    await screen.findByText('优化镜头 1 提示词节奏');

    await user.click(screen.getByRole('button', { name: /查看 Diff/ }));
    expect(await screen.findByText('@@ -1,2 +1,4 @@')).toBeTruthy();
    expect(screen.getByText('-old pace')).toBeTruthy();
    expect(screen.getByText('+snappy pace')).toBeTruthy();
    expect(screen.getByText(/差异过长已截断/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /收起 Diff/ }));
    expect(screen.queryByText('@@ -1,2 +1,4 @@')).toBeNull();
    expect(api.calls.filter((c) => c.path === '/api/projects/p1/activity/act-2/diff')).toHaveLength(1);
  });

  it('handles inline rollback confirmation, 409 conflict prompt, and force rollback', async () => {
    const user = userEvent.setup();
    const onRolledBack = vi.fn();
    let listCalls = 0;

    const api = mockApi({
      '/api/projects/p1/activity': () => {
        listCalls++;
        if (listCalls === 1) {
          return { projectId: 'p1', activities: [sampleEntries[0]] };
        }
        return {
          projectId: 'p1',
          activities: [
            {
              id: 'act-3',
              timestamp: '2026-12-28T08:05:00.000Z',
              actor: 'user',
              action: 'rollback',
              summary: '撤回：优化镜头 1 提示词节奏',
              files: [],
              revertedEntryId: 'act-2',
              canRollback: false,
            },
            { ...sampleEntries[0], canRollback: false, revertedBy: 'act-3' },
          ],
        };
      },
      'POST /api/projects/p1/activity/act-2/rollback': (req: MockRequest) => {
        const body = req.body as { force?: boolean };
        if (!body.force) {
          return reply(409, {
            code: 'rollback_conflict',
            message: '外部已修改',
            ok: false,
            conflict: true,
            entryId: 'act-2',
            conflictedFiles: ['scenes/scene-001/prompt.md'],
          });
        }
        return {
          ok: true,
          conflict: false,
          entryId: 'act-2',
          restoredFiles: ['scenes/scene-001/prompt.md'],
          rollbackEntry: {
            id: 'act-3',
            timestamp: '2026-12-28T08:05:00.000Z',
            actor: 'user',
            action: 'rollback',
            summary: '撤回：优化镜头 1 提示词节奏',
            files: [],
            revertedEntryId: 'act-2',
          },
        };
      },
    });

    render(<ActivityFeedPanel projectId="p1" onRolledBack={onRolledBack} />);
    await screen.findByText('优化镜头 1 提示词节奏');

    // 打开内联确认并执行普通撤回 -> 命中 409 冲突
    await user.click(screen.getByRole('button', { name: /撤回此步/ }));
    expect(screen.getByText(/确认撤回此步改动/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /确认撤回/ }));

    expect(await screen.findByText(/检测到外部改动冲突/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /强制撤回/ })).toBeTruthy();
    expect(onRolledBack).not.toHaveBeenCalled();

    // 点击「强制撤回 / Force Rollback」发送 force: true 并刷新列表
    await user.click(screen.getByRole('button', { name: /强制撤回/ }));
    await waitFor(() => expect(onRolledBack).toHaveBeenCalledWith(['scenes/scene-001/prompt.md']));
    expect(await screen.findByText('撤回：优化镜头 1 提示词节奏')).toBeTruthy();

    const rollbackCalls = api.calls.filter((c) => c.path === '/api/projects/p1/activity/act-2/rollback');
    expect(rollbackCalls.map((c) => c.body)).toEqual([{ force: false }, { force: true }]);
  });
});
