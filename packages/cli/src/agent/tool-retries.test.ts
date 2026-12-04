import { expect, it } from 'vitest';
import { ToolRetries } from './tool-retries';

it('blocks a third identical failure while allowing a changed request or a repaired dependency', () => {
  const retries = new ToolRetries();
  const args = { text: '你好', speed: 1 };
  retries.result('voice_synthesize', args, true);
  expect(retries.blocked('voice_synthesize', args)).toBe(false);
  retries.result('voice_synthesize', { speed: 1, text: '你好' }, true);
  expect(retries.blocked('voice_synthesize', args)).toBe(true);
  expect(retries.blocked('voice_synthesize', { ...args, speed: 0.9 })).toBe(false);
  retries.result('edit', { path: 'config' }, false);
  expect(retries.blocked('voice_synthesize', args)).toBe(false);
});
