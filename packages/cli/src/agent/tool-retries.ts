export const RepeatedToolFailure =
  '同一工具和参数已连续失败两次。请先查看原错误，修复前置条件或更换输入后再试；已保存的项目文件可以继续使用。';

function requestKey(tool: string, input: Record<string, unknown>): string {
  return JSON.stringify({ tool, input }, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, value[key]]),
        )
      : value,
  );
}

/** 只跟踪本轮失败，允许合法的再次试音、参数变更及处理先决条件后的重试。 */
export class ToolRetries {
  private failure?: { key: string; count: number };

  blocked(tool: string, input: Record<string, unknown>): boolean {
    return this.failure?.key === requestKey(tool, input) && this.failure.count >= 2;
  }

  result(tool: string, input: Record<string, unknown>, failed: boolean): void {
    if (!failed) {
      if (
        ['bash', 'edit', 'write', 'tool_call'].includes(tool) ||
        tool.startsWith('voice_') ||
        tool.startsWith('scene_')
      ) {
        this.failure = undefined;
      }
      return;
    }
    const key = requestKey(tool, input);
    this.failure = { key, count: this.failure?.key === key ? this.failure.count + 1 : 1 };
  }
}
