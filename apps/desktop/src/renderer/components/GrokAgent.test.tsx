// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, test } from 'vitest';
import { mockApi } from '../testing';
import type { AgentChoice, AgentsResponse } from '../types';
import { AgentPicker } from './AgentPicker';
import { loadModels } from './ModelSelect';

const models = ['grok-4.7', 'grok-4.7-build-fast', 'grok-4.6', 'grok-4.5'].map((id) => ({ id, label: id }));

const agents: AgentsResponse = {
  agents: [
    { id: 'claude', label: 'Claude Code', command: 'claude', installed: true, renderer: true, option_specs: [] },
    {
      id: 'grok',
      label: 'Grok',
      command: 'grok',
      installed: true,
      renderer: true,
      hint: '运行 grok 登录，或设置环境变量 XAI_API_KEY。',
      option_specs: [
        {
          key: 'effort',
          label: '推理强度',
          hint: '',
          kind: 'choice',
          choices: [
            { value: 'low', label: '低' },
            { value: 'high', label: '高' },
          ],
        },
      ],
    },
  ],
  orchestrator: 'claude',
  renderer: 'claude',
  orchestrator_model: '',
  renderer_model: '',
  orchestrator_options: '',
  renderer_options: '',
  global_renderer: 'claude',
};

test('the composer can switch to Grok and lists its four models', async () => {
  mockApi({ '/api/agents/grok/models': { tool: 'grok', models } });
  await loadModels('grok', true);
  const seen: AgentChoice[] = [];
  function Picker() {
    const [value, setValue] = useState<AgentChoice>({ tool: 'claude', renderer: 'claude' });
    return (
      <AgentPicker
        agents={agents}
        value={value}
        disabled={false}
        onChange={(next) => {
          seen.push(next);
          setValue(next);
        }}
      />
    );
  }
  const user = userEvent.setup();
  render(<Picker />);
  const tool = document.getElementById('agent-tool') as HTMLSelectElement;
  const grok = within(tool).getByRole('option', { name: /Grok/ }) as HTMLOptionElement;
  expect(grok.disabled).toBe(false);
  expect(grok.title).toContain('运行 grok 登录');
  expect(grok.textContent).not.toContain('未安装');
  await user.selectOptions(tool, 'grok');
  expect(seen.at(-1)).toMatchObject({ tool: 'grok', model: '', options: '' });
  await user.click(document.getElementById('agent-model')!);
  const dialog = screen.getByRole('dialog', { name: '编排模型' });
  const names = within(dialog)
    .getAllByRole('option')
    .map((option) => option.textContent ?? '');
  for (const id of models.map((model) => model.id)) expect(names.some((name) => name.includes(id))).toBe(true);
});
