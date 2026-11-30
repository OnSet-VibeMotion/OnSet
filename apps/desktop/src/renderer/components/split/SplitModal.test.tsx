// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SplitModal } from './SplitModal';
import type { SplitAnalysis } from './splitTypes';

function mockAnalysis(): SplitAnalysis {
  return {
    project_root: '/tmp/proj',
    project_name: 'proj',
    project_title: '目标检测75年精讲',
    fps: 30,
    width_px: 1920,
    height_px: 1080,
    total_frames: 1800,
    duration_seconds: 60,
    target_duration_minutes: [1, 2],
    has_voice: true,
    has_align: true,
    has_cue_sheet: true,
    scenes: [
      {
        id: 'scene-001',
        index: 0,
        chapter: '第一章',
        start_frame: 0,
        end_frame_exclusive: 600,
        duration_seconds: 20,
        summary: 'S1',
        first_line: 'S1',
        exists: true,
        stale: false,
      },
      {
        id: 'scene-002',
        index: 1,
        chapter: '第二章',
        start_frame: 600,
        end_frame_exclusive: 1200,
        duration_seconds: 20,
        summary: 'S2',
        first_line: 'S2',
        exists: true,
        stale: false,
      },
      {
        id: 'scene-003',
        index: 2,
        chapter: '第三章',
        start_frame: 1200,
        end_frame_exclusive: 1800,
        duration_seconds: 20,
        summary: 'S3',
        first_line: 'S3',
        exists: true,
        stale: false,
      },
    ],
    boundaries: [
      {
        after_scene_id: 'scene-001',
        before_scene_id: 'scene-002',
        after_index: 0,
        frame: 600,
        time_seconds: 20,
        align_gap_ms: 400,
        span_overflow_ms: 0,
        wav_min_rms_db: -99,
        wav_valley_seconds: 20,
        cross_chapter: true,
        grade: 'clean',
        warnings: [],
      },
      {
        after_scene_id: 'scene-002',
        before_scene_id: 'scene-003',
        after_index: 1,
        frame: 1200,
        time_seconds: 40,
        align_gap_ms: 0,
        span_overflow_ms: 80,
        wav_min_rms_db: -20,
        wav_valley_seconds: 40,
        cross_chapter: true,
        grade: 'blocked',
        warnings: ['切点横跨词元'],
      },
    ],
    default_plan: {
      schema: 1,
      plan_id: 'split-2ep-auto',
      mode_stage: 'post_render',
      source_fingerprint: { fps: 30, total_frames: 1800, scene_count: 3 },
      options: {
        closing_hold_frames: 15,
        audio_micro_fade_ms: 12,
        boundary_visual_fade_frames: 10,
        remix_audio: true,
        outro_card: { enabled: false, duration_frames: 45 },
      },
      episodes: [
        {
          episode: 1,
          slug: 'ep01',
          title: '第一章',
          scene_ids: ['scene-001'],
          start_frame: 0,
          end_frame_exclusive: 600,
          audio_start_seconds: 0,
          audio_end_seconds: 20,
          boundary_right: { grade: 'clean', align_gap_ms: 400, wav_min_rms_db: -99, warnings: [] },
        },
        {
          episode: 2,
          slug: 'ep02',
          title: '第二章 · 第三章',
          scene_ids: ['scene-002', 'scene-003'],
          start_frame: 600,
          end_frame_exclusive: 1800,
          audio_start_seconds: 20,
          audio_end_seconds: 60,
        },
      ],
    },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SplitModal', () => {
  it('loads analysis, blocks red-light cuts, switches Form A/B, and submits plan + action', async () => {
    const analysis = mockAnalysis();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/split/analyze')) {
        return new Response(JSON.stringify(analysis), { status: 200 });
      }
      if (url === '/api/split/plan' && init?.method === 'PUT') {
        return new Response(JSON.stringify({ ok: true, path: 'production/split-plan.json' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const run = vi.fn((_path, _payload, onAccepted) => onAccepted?.());
    const onClose = vi.fn();

    render(<SplitModal open={true} onClose={onClose} run={run} />);

    await waitFor(() => expect(screen.getByText(/目标检测75年精讲/)).toBeTruthy());
    expect(screen.getByText(/复用 3\/3 镜/)).toBeTruthy();

    // Clicking blocked seam should show warning banner and not create a 3rd episode at blocked seam
    const blockedSeam = screen.getByRole('button', { name: /scene-002 后.*红灯阻塞/ });
    fireEvent.click(blockedSeam);
    await waitFor(() => expect(screen.getByText(/红灯阻塞边界/)).toBeTruthy());

    // Switch to Form B (Series) and submit
    fireEvent.click(screen.getByText(/形态 B · 一键升格原生专栏/));
    fireEvent.click(screen.getByRole('button', { name: '一键升格为专栏多集' }));

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith(
        '/api/split/to-series',
        expect.objectContaining({ series_name: '目标检测75年精讲', overwrite: false }),
        expect.any(Function),
      );
    });
    expect(onClose).toHaveBeenCalled();
  });
});
