// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { type MockRequest, mockApi, reply } from '../testing';
import { lesson } from './memoryFixtures';
import { Propagation } from './Propagation';

const endpoint = '/api/memory/propagation';
const props = {
  lessons: [lesson({ name: 'lesson-a', status: 'active', verified_by: ['exam-1'] })],
  labels: {},
  version: 1,
};

it('shows a failed initial history fetch and can retry it without eligible lessons', async () => {
  const routes = mockApi({ [endpoint]: reply(500, { message: '历史暂不可读' }) });
  const user = userEvent.setup();
  render(<Propagation {...props} lessons={[]} enabled />);
  expect((await screen.findByRole('alert')).textContent).toContain('历史暂不可读');
  routes.set(endpoint, { batches: [] });
  await user.click(screen.getByRole('button', { name: '重试读取推广历史' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: '考试经验推广' })).toBeNull());
});

it('keeps the lesson selection stable while a scan is pending', async () => {
  let finish!: (result: unknown) => void;
  const pending = new Promise((resolve) => {
    finish = resolve;
  });
  mockApi({ [endpoint]: ({ query }: MockRequest) => (query.has('name') ? pending : { batches: [] }) });
  const user = userEvent.setup();
  render(
    <Propagation
      {...props}
      lessons={[...props.lessons, lesson({ name: 'lesson-b', status: 'active', verified_by: ['exam-2'] })]}
      enabled
    />,
  );
  const lessons = screen.getByRole('combobox');
  await user.click(screen.getByRole('button', { name: '推广到其他镜头' }));
  expect(lessons).toHaveProperty('disabled', true);
  finish({ name: 'lesson-a', matches: [], applicable: 0, blocked: '' });
  await waitFor(() => expect(lessons).toHaveProperty('disabled', false));
  await user.selectOptions(lessons, 'lesson-b');
  expect(screen.queryByText('扫描 0 个正式镜头', { exact: false })).toBeNull();
});

it('only starts the explicitly confirmed batch and excludes sources, unrelated scenes and first renders', async () => {
  const submit = vi.fn(({ body }: MockRequest) => {
    expect(body).toMatchObject({ action: 'start', name: 'lesson-a', digest: 'digest', scenes: ['b', 'c'] });
    return { id: 'batch', task_id: 'task' };
  });
  const common = {
    renderer: 'codex',
    model: 'model',
    qualified: true,
    recalled: true,
    applied: false,
    match: '匹配标题',
  };
  mockApi({
    [endpoint]: ({ query }: MockRequest) =>
      query.has('name')
        ? {
            name: 'lesson-a',
            project: '/tmp/project',
            digest: 'digest',
            exam: 'exam-1',
            snapshot: 1,
            blocked: '',
            applicable: 3,
            matches: [
              { ...common, scene_id: 'a', text: '经验来源', eligible: false, reason: '参与了经验整理' },
              { ...common, scene_id: 'b', text: '正式镜头 B', eligible: true, reason: '' },
              { ...common, scene_id: 'c', text: '正式镜头 C', eligible: true, reason: '' },
              { ...common, scene_id: 'd', text: '其他题材', recalled: false, eligible: false, reason: '不适用' },
              {
                ...common,
                scene_id: 'e',
                text: '待首次渲染',
                qualified: false,
                eligible: false,
                reason: '首次正常渲染时按项目设置召回',
              },
            ],
          }
        : { batches: [] },
    [`POST ${endpoint}`]: submit,
    '/api/tasks/task': { status: 'queued' },
  });
  const user = userEvent.setup();
  render(<Propagation {...props} enabled />);
  await user.click(screen.getByRole('button', { name: '推广到其他镜头' }));
  await screen.findByText('首次正常渲染时按项目设置召回', { exact: false });
  expect(screen.getByRole('checkbox', { name: /经验来源/ })).toHaveProperty('disabled', true);
  expect(screen.getByRole('checkbox', { name: /其他题材/ })).toHaveProperty('disabled', true);
  expect(screen.getByRole('checkbox', { name: /待首次渲染/ })).toHaveProperty('disabled', true);
  await user.click(screen.getByRole('button', { name: '全选可生成候选' }));
  await user.click(screen.getByRole('button', { name: '取消选择' }));
  expect(screen.getByRole('button', { name: '生成所选候选' })).toHaveProperty('disabled', true);
  await user.click(screen.getByRole('button', { name: '全选可生成候选' }));
  await user.click(screen.getByRole('button', { name: '生成所选候选' }));
  expect(submit).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '确认渲染 2 个候选' }));
  expect(submit).toHaveBeenCalledOnce();
});

it('reopens saved comparisons and only adopts the candidates checked for batch adoption', async () => {
  const batch = {
    id: 'batch',
    lesson: 'lesson-a',
    rule: '规则正文',
    exam: 'exam-1',
    created_at: '2026-12-04T00:00:00Z',
    applicable: 2,
    targets: ['b', 'c'].map((scene_id) => ({
      scene_id,
      review: 'pending',
      versions: [
        {
          generation: 1,
          status: 'succeeded',
          original: `${scene_id}-old.mp4`,
          output: `${scene_id}-new.mp4`,
          before: [],
          after: [],
          recall: { names: ['lesson-a'], section: '实际规则' },
        },
      ],
    })),
  };
  const adopt = vi.fn(({ body }: MockRequest) => {
    expect(body).toMatchObject({ action: 'adopt', id: 'batch', scenes: ['b'], versions: ['1'] });
    return { id: 'batch', task_id: 'task' };
  });
  mockApi({ [endpoint]: { batches: [batch] }, [`POST ${endpoint}`]: adopt, '/api/tasks/task': { status: 'queued' } });
  const user = userEvent.setup();
  render(<Propagation {...props} enabled />);
  await user.click(await screen.findByText(/已出片 2\/2/));
  const first = screen.getAllByRole('article')[0];
  await user.click(within(first).getByRole('button', { name: '对照第 1 版' }));
  expect(first.querySelectorAll('video')).toHaveLength(2);
  expect(within(first).getByRole('button', { name: '两边一起播放' })).toBeTruthy();
  await user.click(within(first).getByRole('checkbox', { name: '选入批量采用' }));
  await user.click(screen.getByRole('button', { name: '采用所选 1 个新版' }));
  expect(adopt).toHaveBeenCalledOnce();
});
