import { expect, it } from 'vitest';
import { RenderProgress } from './render_progress';

it('advances across chunk boundaries and only resets the watchdog for actual progress', () => {
  const progress = new RenderProgress();
  expect(progress.push('@hf-progress {"code":"capture","done":')).toBe(false);
  expect(progress.push('2,"pct":30}\r\n')).toBe(true);
  expect(progress.frames).toBe(2);
  expect(progress.phase).toBe('capture');
  expect(progress.push('@hf-progress {"code":"capture","done":2,"pct":30}\n')).toBe(false);
  const trace = '[INFO] [Render:trace] {"phase":"capture_disk","status":"end","durationMs":1234}\n';
  expect(progress.push(trace)).toBe(true);
  expect(progress.milliseconds.capture_disk).toBe(1234);
  expect(progress.push(trace)).toBe(false);
  expect(progress.push('@hf-progress {"code":"encode","done":0,"pct":75}\n')).toBe(true);
  expect(progress.phase).toBe('encode');
});
