// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mockApi } from '../../testing';
import type { SettingRow, SettingsResponse } from '../../types';
import { BrandBumperControls } from './BrandBumperControls';

function makeSettingsResponse(overrides: {
  intro?: Partial<SettingRow>;
  outro?: Partial<SettingRow>;
}): SettingsResponse {
  return {
    file: '/tmp/onset/settings.conf',
    has_project: true,
    machine: [],
    rows: [
      {
        key: 'BRAND_INTRO',
        label: '片头 Logo（Intro）',
        hint: '方案 C 片头',
        options: [
          { value: 'off', label: '关闭' },
          { value: 'on', label: '开启' },
        ],
        default: 'off',
        global: '',
        project: '',
        effective: 'off',
        source: 'default',
        ...overrides.intro,
      },
      {
        key: 'BRAND_OUTRO',
        label: '片尾 Logo（Outro）',
        hint: '方案 C 片尾',
        options: [
          { value: 'off', label: '关闭' },
          { value: 'on', label: '开启' },
        ],
        default: 'off',
        global: '',
        project: '',
        effective: 'off',
        source: 'default',
        ...overrides.outro,
      },
    ],
  };
}

describe('BrandBumperControls', () => {
  it('inherits global defaults, toggles intro & outro independently, and triggers zero-rerender apply', async () => {
    const user = userEvent.setup();
    mockApi({
      '/api/settings': makeSettingsResponse({
        intro: { global: 'on', effective: 'on', source: 'global' },
        outro: { global: '', effective: 'off', source: 'default' },
      }),
    });
    const run = vi.fn();
    render(<BrandBumperControls video="final.mp4" version={1} run={run} />);

    const introBox = (await screen.findByLabelText('本项目片头 Logo')) as HTMLInputElement;
    const outroBox = (await screen.findByLabelText('本项目片尾 Logo')) as HTMLInputElement;
    expect(introBox.checked).toBe(true);
    expect(outroBox.checked).toBe(false);
    expect(screen.getByText('继承全局默认')).toBeTruthy();

    await user.click(outroBox);
    expect(outroBox.checked).toBe(true);
    await user.click(screen.getByRole('button', { name: '保存并拼装成片' }));

    expect(run).toHaveBeenCalledWith('/api/commands/project.brand_bumper', {
      video: 'final.mp4',
      brand_intro: true,
      brand_outro: true,
      persist: true,
      apply: true,
    });
  });

  it('shows project override badge and allows resetting back to global defaults', async () => {
    const user = userEvent.setup();
    mockApi({
      '/api/settings': makeSettingsResponse({
        intro: { project: 'on', effective: 'on', source: 'project' },
        outro: { project: 'off', effective: 'off', source: 'project' },
      }),
    });
    const run = vi.fn();
    render(<BrandBumperControls video="production/audio/candidate.mp4" version={1} run={run} />);

    expect(await screen.findByText('本项目单独覆盖')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '改回跟随全局' }));

    await waitFor(() =>
      expect(run).toHaveBeenCalledWith('/api/commands/project.brand_bumper', {
        video: 'production/audio/candidate.mp4',
        reset_to_global: true,
        apply: true,
      }),
    );
  });
});
