/** 解析固定版本 HyperFrames 的结构化进度；重复心跳不能延长停顿上限。 */
export class RenderProgress {
  private readonly pending = { stdout: '', stderr: '' };
  private value = -1;
  phase = 'browser';
  frames = 0;
  readonly milliseconds: Record<string, number> = {};

  push(text: string, source: 'stdout' | 'stderr' = 'stdout'): boolean {
    const lines = (this.pending[source] + text).split(/\r?\n/);
    this.pending[source] = (lines.pop() ?? '').slice(-64_000);
    let advanced = false;
    for (const line of lines) {
      const match = /(?:^@hf-progress |\[Render:trace\] )(\{.*\})\s*$/.exec(line);
      if (!match) continue;
      try {
        const row = JSON.parse(match[1]);
        if (typeof row.pct === 'number' && row.pct > this.value && typeof row.code === 'string') {
          this.value = row.pct;
          this.phase = row.code;
          advanced = true;
        }
        if (row.code === 'capture' && typeof row.done === 'number' && row.done > this.frames) {
          this.frames = row.done;
          advanced = true;
        }
        if (
          typeof row.phase === 'string' &&
          row.status === 'end' &&
          typeof row.durationMs === 'number' &&
          this.milliseconds[row.phase] !== row.durationMs
        ) {
          this.milliseconds[row.phase] = row.durationMs;
          advanced = true;
        }
      } catch {
        /* 普通日志和不完整的记录继续保留在原始输出。 */
      }
    }
    return advanced;
  }
}
