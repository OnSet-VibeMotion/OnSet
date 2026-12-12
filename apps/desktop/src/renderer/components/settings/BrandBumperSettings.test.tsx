// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type MockRequest, mockApi } from '../../testing';
import type { SettingRow, SettingsResponse } from '../../types';
import { BrandBumperSettings } from './BrandBumperSettings';

function makeRow(key: string, globalVal = ''): SettingRow {
  return {
    key,
    label: key,
    hint: '',
    options: [],
    default: '',
    global: globalVal,
    project: '',
    effective: globalVal,
    source: globalVal ? 'global' : 'default',
  };
}

function makeSettings(values: Partial<Record<string, string>> = {}): SettingsResponse {
  return {
    file: '/tmp/onset/settings.conf',
    has_project: true,
    machine: [],
    rows: [
      makeRow('BRAND_LOGO_PATH', values.BRAND_LOGO_PATH ?? ''),
      makeRow('BRAND_TITLE', values.BRAND_TITLE ?? ''),
      makeRow('BRAND_TAGLINE', values.BRAND_TAGLINE ?? ''),
      makeRow('BRAND_ACCENT_COLOR', values.BRAND_ACCENT_COLOR ?? ''),
    ],
  };
}

afterEach(() => {
  delete window.onset;
});

describe('BrandBumperSettings', () => {
  it('switches to custom logo mode, picks a file via native dialog, saves all fields, and resets to OnSet', async () => {
    const user = userEvent.setup();
    const saved: Record<string, string> = {};
    window.onset = {
      desktop: true,
      platform: 'darwin',
      selectBrandLogo: vi.fn(async () => '/Users/demo/acme.svg'),
    };
    mockApi({
      'POST /api/settings/global': (req: MockRequest) => {
        const { key, value } = req.body as { key: string; value: string };
        saved[key] = value;
        return { key, value };
      },
    });
    const onSaved = vi.fn();
    render(<BrandBumperSettings data={makeSettings()} onSaved={onSaved} />);

    await user.click(screen.getByRole('radio', { name: /自定义品牌 Logo/ }));
    await user.click(screen.getByRole('button', { name: /选择文件/ }));
    await waitFor(() =>
      expect((screen.getByLabelText('全局自定义品牌 Logo 文件') as HTMLInputElement).value).toBe(
        '/Users/demo/acme.svg',
      ),
    );

    await user.type(screen.getByLabelText('全局自定义品牌名称'), 'Acme Studio');
    await user.type(screen.getByLabelText('全局自定义品牌副标题'), 'acme.dev');
    await user.type(screen.getByLabelText('全局自定义品牌强调色'), '#38bdf8');
    await user.click(screen.getByRole('button', { name: /保存品牌标识/ }));

    await waitFor(() => {
      expect(saved).toEqual({
        BRAND_LOGO_PATH: '/Users/demo/acme.svg',
        BRAND_TITLE: 'Acme Studio',
        BRAND_TAGLINE: 'acme.dev',
        BRAND_ACCENT_COLOR: '#38bdf8',
      });
      expect(onSaved).toHaveBeenCalledTimes(1);
    });

    await user.click(screen.getByRole('button', { name: /重置为片场官方标识/ }));
    await waitFor(() => {
      expect(saved).toEqual({
        BRAND_LOGO_PATH: '',
        BRAND_TITLE: '',
        BRAND_TAGLINE: '',
        BRAND_ACCENT_COLOR: '',
      });
    });
  });

  it('imports logo, title, tagline, and accent from BrandKit on demand', async () => {
    const user = userEvent.setup();
    mockApi({
      '/api/brand-kits': {
        dir: '/tmp/brand-kits',
        applied: null,
        kits: [
          {
            id: 'nova-1',
            name: 'Nova Labs',
            source_url: 'https://www.nova.ai/home',
            effective_style: { accent: '#10b981' },
            logos: [{ id: 'l1', file: 'logos/l1.png', abs_path: '/tmp/brand-kits/nova-1/logos/l1.png' }],
          },
        ],
      },
    });
    render(<BrandBumperSettings data={makeSettings()} onSaved={() => {}} />);

    await user.click(screen.getByRole('radio', { name: /自定义品牌 Logo/ }));
    await user.click(screen.getByRole('button', { name: /从品牌包导入/ }));

    await waitFor(() => {
      expect((screen.getByLabelText('全局自定义品牌 Logo 文件') as HTMLInputElement).value).toBe(
        '/tmp/brand-kits/nova-1/logos/l1.png',
      );
      expect((screen.getByLabelText('全局自定义品牌名称') as HTMLInputElement).value).toBe('Nova Labs');
      expect((screen.getByLabelText('全局自定义品牌副标题') as HTMLInputElement).value).toBe('nova.ai');
      expect((screen.getByLabelText('全局自定义品牌强调色') as HTMLInputElement).value).toBe('#10b981');
    });
  });
});
