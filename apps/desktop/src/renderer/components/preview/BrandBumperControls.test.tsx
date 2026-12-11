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

  it('switches to custom brand logo, imports from active BrandKit, and sends custom payload on apply', async () => {
    const user = userEvent.setup();
    const base = makeSettingsResponse({
      intro: { global: 'on', effective: 'on', source: 'global' },
      outro: { global: 'on', effective: 'on', source: 'global' },
    });
    base.rows.push(
      {
        key: 'BRAND_LOGO_PATH',
        label: '自定义品牌 Logo 文件',
        hint: '',
        options: [],
        default: '',
        global: '',
        project: '',
        effective: '',
        source: 'default',
      },
      {
        key: 'BRAND_TITLE',
        label: '自定义品牌名称',
        hint: '',
        options: [],
        default: '',
        global: '',
        project: '',
        effective: '',
        source: 'default',
      },
      {
        key: 'BRAND_TAGLINE',
        label: '自定义品牌副标题',
        hint: '',
        options: [],
        default: '',
        global: '',
        project: '',
        effective: '',
        source: 'default',
      },
      {
        key: 'BRAND_ACCENT_COLOR',
        label: '自定义品牌强调色',
        hint: '',
        options: [],
        default: '',
        global: '',
        project: '',
        effective: '',
        source: 'default',
      },
    );
    mockApi({
      '/api/settings': base,
      '/api/brand-kits': {
        dir: '/tmp/brand-kits',
        kits: [],
        applied: {
          kit_id: 'acme-1',
          name: 'Acme Studio',
          source_url: 'https://acme.dev',
          style: { accent: '#38bdf8' },
          logos: ['assets/brand/acme.svg'],
        },
      },
    });
    const run = vi.fn();
    render(<BrandBumperControls video="final.mp4" version={1} run={run} />);

    await user.click(await screen.findByRole('radio', { name: '自定义品牌 Logo' }));
    await user.click(screen.getByRole('button', { name: '品牌包导入' }));

    await waitFor(() => {
      expect((screen.getByLabelText('本项目自定义品牌 Logo') as HTMLInputElement).value).toBe('assets/brand/acme.svg');
      expect((screen.getByLabelText('本项目自定义品牌名称') as HTMLInputElement).value).toBe('Acme Studio');
      expect((screen.getByLabelText('本项目自定义品牌副标题') as HTMLInputElement).value).toBe('acme.dev');
    });

    await user.click(screen.getByRole('button', { name: '保存并拼装成片' }));
    expect(run).toHaveBeenCalledWith('/api/commands/project.brand_bumper', {
      video: 'final.mp4',
      brand_intro: true,
      brand_outro: true,
      brand_logo: 'assets/brand/acme.svg',
      brand_title: 'Acme Studio',
      brand_tagline: 'acme.dev',
      brand_accent: '#38bdf8',
      persist: true,
      apply: true,
    });
  });
});
