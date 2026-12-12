import './testsupport';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultTTSProvider } from '../config';
import { newSessionFixture, setEnv, studioRequest, tempDir } from './testsupport';

describe('settings API', () => {
  it('shows each setting with its global value, the project value and where the effective one comes from', async () => {
    const file = path.join(tempDir(), 'settings.conf');
    setEnv('ONSET_SETTINGS_FILE', file);
    const f = newSessionFixture();
    fs.writeFileSync(path.join(f.root, 'onset.conf'), 'ORCHESTRATOR=claude\nRENDERER=claude\nSCENE_JOBS=5\n');
    let { status, body } = await studioRequest(f.s, 'GET', '/api/settings');
    expect(status).toBe(200);
    expect(body.has_project).toBe(true);
    const row = (key: string) => body.rows.find((r: { key: string }) => r.key === key);
    // 测试项目的 conf 写了 ORCHESTRATOR=claude，测试环境又设了 ORCHESTRATOR：环境变量压过项目，页面要说明是它在起作用。
    expect(row('ORCHESTRATOR')).toMatchObject({
      label: '对话助手',
      project: 'claude',
      effective: 'claude',
      source: 'env',
    });
    expect(row('SCENE_JOBS')).toMatchObject({ project: '5', effective: '5', source: 'project' });
    expect(row('TTS_PROVIDER')).toMatchObject({
      project: '',
      global: '',
      source: 'default',
      effective: defaultTTSProvider(),
    });
    expect(row('TTS_PROVIDER').options.map((o: { value: string }) => o.value)).toContain('breeze');

    ({ status } = await studioRequest(
      f.s,
      'POST',
      '/api/settings/global',
      JSON.stringify({ key: 'TTS_PROVIDER', value: 'breeze' }),
    ));
    expect(status).toBe(200);
    expect(fs.readFileSync(file, 'utf8')).toContain('TTS_PROVIDER=breeze');
    ({ body } = await studioRequest(f.s, 'GET', '/api/settings'));
    expect(row('TTS_PROVIDER')).toMatchObject({ global: 'breeze', effective: 'breeze', source: 'global' });

    // 不合法的值不写。
    ({ status } = await studioRequest(
      f.s,
      'POST',
      '/api/settings/global',
      JSON.stringify({ key: 'RENDERER', value: 'gpt' }),
    ));
    expect(status).toBe(400);
    ({ status } = await studioRequest(
      f.s,
      'POST',
      '/api/settings/project',
      JSON.stringify({ key: 'NOPE', value: 'x' }),
    ));
    expect(status).toBe(400);

    // 品牌片头/片尾独立开关：默认双关，可独立写入全局设置并在项目层覆盖。
    expect(row('BRAND_INTRO')).toMatchObject({ effective: 'off', default: 'off', source: 'default' });
    expect(row('BRAND_OUTRO')).toMatchObject({ effective: 'off', default: 'off', source: 'default' });
    ({ status } = await studioRequest(
      f.s,
      'POST',
      '/api/settings/global',
      JSON.stringify({ key: 'BRAND_INTRO', value: 'on' }),
    ));
    expect(status).toBe(200);
    ({ body } = await studioRequest(f.s, 'GET', '/api/settings'));
    expect(row('BRAND_INTRO')).toMatchObject({ global: 'on', effective: 'on', source: 'global' });
    expect(row('BRAND_OUTRO')).toMatchObject({ global: '', effective: 'off', source: 'default' });

    // project.brand_bumper 在写入配置或启动任务前校验目标视频路径边界、类型与非根目录，非法请求立即返回 400。
    for (const invalidBody of [
      { video: '../outside.mp4', brand_intro: true, persist: true },
      { video: 123, brand_intro: true, persist: true },
      { video: '.', brand_intro: true, persist: true },
      { video: 'final.mp4', brand_logo: '/bad/script.js', persist: true, apply: false },
      { video: 'final.mp4', brand_accent: 'not-hex', persist: true, apply: false },
    ]) {
      ({ status } = await studioRequest(
        f.s,
        'POST',
        '/api/commands/project.brand_bumper',
        JSON.stringify(invalidBody),
      ));
      expect(status).toBe(400);
    }
    expect(fs.readFileSync(path.join(f.root, 'onset.conf'), 'utf8')).not.toContain('BRAND_INTRO=on');
    expect(fs.readFileSync(path.join(f.root, 'onset.conf'), 'utf8')).not.toContain('BRAND_LOGO_PATH=');

    // 全局设置页支持读写自定义品牌标识项（BRAND_LOGO_PATH / BRAND_TITLE / BRAND_TAGLINE / BRAND_ACCENT_COLOR）。
    expect(row('BRAND_LOGO_PATH')).toMatchObject({ effective: '', default: '', source: 'default' });
    ({ status } = await studioRequest(
      f.s,
      'POST',
      '/api/settings/global',
      JSON.stringify({ key: 'BRAND_LOGO_PATH', value: '/brands/acme.svg' }),
    ));
    expect(status).toBe(200);
    ({ body } = await studioRequest(f.s, 'GET', '/api/settings'));
    expect(row('BRAND_LOGO_PATH')).toMatchObject({
      global: '/brands/acme.svg',
      effective: '/brands/acme.svg',
      source: 'global',
    });
  });
});
