// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type MockRequest, mockApi, reply } from '../testing';
import type { QaSummaryResponse } from '../types';
import { VisualQaPanel } from './VisualQaPanel';

afterEach(() => {
  vi.restoreAllMocks();
});

function makeSummary(overrides: Partial<QaSummaryResponse> = {}): QaSummaryResponse {
  return {
    projectId: 'p1',
    preflight: {
      status: 'warn',
      ranAt: '2026-12-28T08:00:00.000Z',
      cached: true,
      mode: 'preflight',
      strict: false,
      pass: true,
      score: 95,
      elapsedMs: 12.4,
      checksRun: [
        {
          check: 'determinism',
          pass: true,
          source: 'scenes/scene-001',
          elapsedMs: 6.2,
          blockingCount: 0,
          warningCount: 1,
        },
      ],
      skippedChecks: [{ check: 'film-scan', reason: 'preflight mode skips post-render checks' }],
      blockingIssues: [],
      warnings: [{ check: 'determinism', severity: 'warning', code: 'warn_1', message: 'Check font fallback' }],
    },
    findings: {
      ledgerPath: 'findings.json',
      exists: true,
      tally: {
        total: 3,
        open: 1,
        settled: 1,
        unverified: 1,
        allVerifiedAndClosed: false,
        byState: { open: 1, note: 0, repair: 0, dismissed: 1, explained: 0, left: 1 },
      },
      items: [
        {
          id: 'qc:scene-001:flicker',
          source: 'qc',
          shot: 'scene-001',
          text: 'Light flicker on frame 12',
          level: 'address',
          state: 'open',
          by: null,
          why: null,
          version: null,
          at: '2026-12-28T08:00:00.000Z',
        },
        {
          id: 'unverified:scene-001:tile_r0_c1',
          source: 'unverified',
          shot: 'scene-001',
          text: 'Tile r0_c1 not verified',
          level: 'report',
          state: 'left',
          by: 'closure',
          why: 'crop timeout',
          after: 'unverified',
          version: null,
          at: '2026-12-28T08:00:00.000Z',
        },
        {
          id: 'qc:scene-001:grain',
          source: 'qc',
          shot: 'scene-001',
          text: 'Intentional film grain',
          level: 'report',
          state: 'dismissed',
          by: 'user',
          why: 'artistic',
          version: null,
          at: '2026-12-28T08:00:00.000Z',
        },
      ],
    },
    artifacts: {
      contactSheets: [
        {
          path: 'production/review/contact-sheet.png',
          url: '/api/projects/p1/qa/artifact?path=production%2Freview%2Fcontact-sheet.png',
          name: 'contact-sheet.png',
          size: 4096,
          mtimeMs: 1,
          mimeType: 'image/png',
          width: 1280,
          height: 720,
        },
      ],
      xtSlitScans: [
        {
          path: 'production/review/xt.jpg',
          url: '/api/projects/p1/qa/artifact?path=production%2Freview%2Fxt.jpg',
          name: 'xt.jpg',
          size: 2048,
          mtimeMs: 1,
          mimeType: 'image/jpeg',
        },
      ],
      tiles: [
        {
          path: 'production/review/lookdev-tiles/tile-0-0.png',
          url: '/api/projects/p1/qa/artifact?path=production%2Freview%2Flookdev-tiles%2Ftile-0-0.png',
          name: 'tile-0-0.png',
          size: 3072,
          mtimeMs: 1,
          mimeType: 'image/png',
          width: 960,
          height: 540,
        },
      ],
      spectrograms: [],
      blenderSixView: [
        {
          path: 'blender/shot1/six-view-sheet.png',
          url: '/api/projects/p1/qa/artifact?path=blender%2Fshot1%2Fsix-view-sheet.png',
          name: 'six-view-sheet.png',
          size: 8192,
          mtimeMs: 1,
          mimeType: 'image/png',
        },
      ],
      shotLockReceipts: [
        {
          path: 'blender/shot1/lock-receipt.json',
          url: '/api/projects/p1/qa/artifact?path=blender%2Fshot1%2Flock-receipt.json',
          shotId: 'shot1',
          pass: false,
          budgetS: 60,
          rulesOnly: false,
          rules: { resolution_ok: true, dof_ok: false },
          rulesFailed: ['dof_ok'],
          unmeasured: ['must_see_ok'],
          timing: { s16_s: 4.2, s48_s: 11.4, reach_samples: 72 },
          errors: [],
          proofMidPath: 'blender/shot1/proof_mid.png',
          proofMidUrl: '/api/projects/p1/qa/artifact?path=blender%2Fshot1%2Fproof_mid.png',
          crops: [
            {
              tag: 'c',
              path: 'blender/shot1/crop_c.png',
              url: '/api/projects/p1/qa/artifact?path=blender%2Fshot1%2Fcrop_c.png',
              box: [0, 0, 480, 480],
            },
          ],
          mtimeMs: 1,
        },
      ],
    },
    keepOrRevert: {
      path: 'production/review/keep-or-revert.json',
      mtimeMs: 1,
      verdict: 'revert',
      sameImage: false,
      passed: false,
      frameCount: 24,
      width: 1280,
      height: 720,
      metrics: { largest_block: 4.8, mean_block: 0.9, mean_pixel: 1.4, far_pixels: 2.1, flicker: 3.6 },
      bounds: { largest_block: 2.0, mean_block: 0.5, mean_pixel: 1.0, far_pixels: 0.5, flicker: 2.0 },
      lumaRatio: 0.62,
      detailRatio: 0.85,
      reasons: [{ code: 'excessive_dimming', message: 'Dimming detected' }],
      entryId: 'act-2',
    },
    rollbackTargets: { latestActivityId: 'act-2' },
    ...overrides,
  };
}

describe('VisualQaPanel', () => {
  it('renders Argus preflight status and runs on-demand preflight', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      '/api/projects/p1/qa/summary': makeSummary(),
      'POST /api/projects/p1/qa/preflight': {
        projectId: 'p1',
        preflight: {
          status: 'pass',
          ranAt: '2026-12-28T08:01:00.000Z',
          cached: false,
          mode: 'preflight',
          strict: false,
          pass: true,
          score: 100,
          elapsedMs: 8.5,
          checksRun: [
            {
              check: 'determinism',
              pass: true,
              source: 'scenes/scene-001',
              elapsedMs: 8.5,
              blockingCount: 0,
              warningCount: 0,
            },
          ],
          skippedChecks: [],
          blockingIssues: [],
          warnings: [],
        },
      },
    });

    render(<VisualQaPanel projectId="p1" />);
    expect(await screen.findByText('警告 / WARN')).toBeTruthy();
    expect(screen.getByText(/determinism \(0\/1\)/)).toBeTruthy();
    expect(screen.getByText(/Check font fallback/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /运行预检/ }));
    expect(await screen.findByText('通过 / PASS')).toBeTruthy();
    expect(screen.getByText('刚刚运行 / Fresh')).toBeTruthy();
    expect(api.count('POST /api/projects/p1/qa/preflight')).toBe(1);
  });

  it('highlights unverified !== pass, filters findings, and settles open items', async () => {
    const user = userEvent.setup();
    const api = mockApi({
      '/api/projects/p1/qa/summary': makeSummary(),
      'POST /api/projects/p1/qa/findings/settle': (req: MockRequest) => {
        const body = req.body as { id: string; state: string };
        return {
          projectId: 'p1',
          ledgerPath: 'findings.json',
          item: {
            id: body.id,
            source: 'qc',
            shot: 'scene-001',
            text: 'Light flicker on frame 12',
            level: 'address',
            state: body.state,
            by: 'user',
            why: 'ok',
            version: null,
            at: '2026-12-28T08:02:00.000Z',
          },
          tally: {
            total: 3,
            open: 0,
            settled: 2,
            unverified: 1,
            allVerifiedAndClosed: false,
            byState: { open: 0, note: 0, repair: 0, dismissed: 2, explained: 0, left: 1 },
          },
        };
      },
    });

    render(<VisualQaPanel projectId="p1" />);
    expect(await screen.findByText(/存在未验证缺口：unverified ≠ pass/)).toBeTruthy();

    // Filter chips
    await user.click(screen.getByRole('button', { name: /未验证 \/ Unverified/ }));
    expect(screen.getByText('Tile r0_c1 not verified')).toBeTruthy();
    expect(screen.queryByText('Light flicker on frame 12')).toBeNull();

    await user.click(screen.getByRole('button', { name: /待处理 \/ Open/ }));
    expect(screen.getByText('Light flicker on frame 12')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /忽略 \/ Dismiss/ }));

    await waitFor(() => expect(api.count('POST /api/projects/p1/qa/findings/settle')).toBe(1));
    expect(await screen.findByText(/已更新问题状态/)).toBeTruthy();
    // Unverified gap banner stays visible because unverified !== pass
    expect(screen.getByText(/存在未验证缺口：unverified ≠ pass/)).toBeTruthy();
  });

  it('switches across all 5 visual artifact tabs, supports 1:1 zoom, and renders Shot-Lock & empty states', async () => {
    const user = userEvent.setup();
    mockApi({ '/api/projects/p1/qa/summary': makeSummary() });

    render(<VisualQaPanel projectId="p1" />);
    expect(await screen.findByRole('img', { name: 'contact-sheet.png' })).toBeTruthy();
    const zoomBtn = screen.getByRole('button', { name: /放大 1:1/ });
    await user.click(zoomBtn);
    expect(screen.getByRole('button', { name: /适应宽度/ }).getAttribute('aria-pressed')).toBe('true');

    await user.click(screen.getByRole('tab', { name: /X-T 缝隙扫描/ }));
    expect(await screen.findByRole('img', { name: 'xt.jpg' })).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: /1:1 瓦片/ }));
    expect(await screen.findByRole('img', { name: 'tile-0-0.png' })).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: /声谱图/ }));
    expect(await screen.findByText(/暂无纯 Node 声谱图/)).toBeTruthy();

    await user.click(screen.getByRole('tab', { name: /Blender 六视图/ }));
    expect(await screen.findByRole('img', { name: 'six-view-sheet.png' })).toBeTruthy();
    expect(screen.getByText('shot1')).toBeTruthy();
    expect(screen.getByText(/must_see_ok/)).toBeTruthy();
    expect(screen.getByRole('img', { name: 'shot1 proof_mid' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'shot1 crop c' })).toBeTruthy();
  });

  it('renders 5 RGB metrics, Keep receipt toast, and Atomic Revert with 409 conflict & Force Revert', async () => {
    const user = userEvent.setup();
    const onRolledBack = vi.fn();
    const api = mockApi({
      '/api/projects/p1/qa/summary': makeSummary(),
      'POST /api/projects/p1/qa/revert': (req: MockRequest) => {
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
          projectId: 'p1',
          receipt: {
            kind: 'activity',
            executed: true,
            entryId: 'act-2',
            restoredFiles: ['scenes/scene-001/prompt.md'],
          },
          receipts: [
            { kind: 'activity', executed: true, entryId: 'act-2', restoredFiles: ['scenes/scene-001/prompt.md'] },
          ],
        };
      },
    });

    render(<VisualQaPanel projectId="p1" onRolledBack={onRolledBack} />);
    expect(await screen.findByText('建议回滚 / REVERT')).toBeTruthy();
    expect(screen.getByText('4.8')).toBeTruthy();
    expect(screen.getByText('0.9')).toBeTruthy();
    expect(screen.getByText('1.4')).toBeTruthy();
    expect(screen.getByText('2.1%')).toBeTruthy();
    expect(screen.getByText('3.6')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /^保留 \/ Keep$/ }));
    expect(screen.getByText(/已确认保留当前候选版本/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /原子回滚 \/ Atomic Revert/ }));
    expect(await screen.findByText(/检测到外部改动冲突/)).toBeTruthy();
    expect(onRolledBack).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /强制回滚 \/ Force Revert/ }));
    await waitFor(() => expect(onRolledBack).toHaveBeenCalledWith(['scenes/scene-001/prompt.md']));
    expect(await screen.findByText(/回滚完成 \/ Rollback receipt/)).toBeTruthy();
    expect(api.count('POST /api/projects/p1/qa/revert')).toBe(2);
  });
});
