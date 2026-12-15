import fs from 'node:fs';
import path from 'node:path';
import { api, expect, openPage, openProject, test } from './fixtures.mjs';

// Protocol fixture for the Electron history, media routes and review worker.
// This intentionally does not stand in for a real model or generated media.
test('a saved production comparison survives reload and keeping the original uses the review worker', async ({
  page,
  project,
}) => {
  const id = 'prop-550e8400-e29b-41d4-a716-446655440000';
  const directory = `production/studio/memory-propagation/${id}`;
  const original = `${directory}/0/1/original.mp4`;
  const candidate = `${directory}/0/1/candidate/out.mp4`;
  for (const [file, bytes] of [
    [original, 'original fixture'],
    [candidate, 'candidate fixture'],
  ]) {
    const target = path.join(project.path, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const record = path.join(project.path, directory, 'batch.json');
  fs.writeFileSync(
    record,
    JSON.stringify({
      id,
      created_at: '2026-12-04T00:00:00Z',
      lesson: 'hold-readable',
      description: '可读标题停留',
      rule: '标题停留足够时间。',
      exam: 'exam-0001',
      applicable: 1,
      task_id: '',
      pid: 0,
      targets: [
        {
          scene_id: 'scene-001',
          directory: 'scenes/scene-001',
          text: '样片对照',
          review: 'pending',
          versions: [{ generation: 1, status: 'succeeded', original, output: candidate, before: [], after: [] }],
        },
      ],
    }),
  );
  const review = async () => {
    await openPage(page, 'evidence');
    const history = page.getByRole('region', { name: '考试经验推广' });
    await history.getByText(/可读标题停留 ·/).click();
    return history;
  };
  await openProject(page, project);
  const first = await review();
  await first.getByRole('button', { name: '对照第 1 版' }).click();
  await expect(first.locator('video')).toHaveCount(2);
  await expect(first.getByRole('button', { name: '两边一起播放' })).toBeVisible();
  const range = await api(page, `/api/raw?path=${encodeURIComponent(candidate)}`, { headers: { Range: 'bytes=0-8' } });
  expect(range).toMatchObject({ status: 206, body: 'candidate' });

  await page.reload();
  const reopened = await review();
  await expect(reopened.getByText(/候选已出片 · 待确认/)).toBeVisible();
  await reopened.getByRole('button', { name: '保留原版' }).click();
  await expect(reopened.getByText(/候选已出片 · 已保留原版/)).toBeVisible();
  expect(JSON.parse(fs.readFileSync(record, 'utf8')).targets[0].review).toBe('rejected');
  expect(fs.readFileSync(path.join(project.path, original), 'utf8')).toBe('original fixture');
});
