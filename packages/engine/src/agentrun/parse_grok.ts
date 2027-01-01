/**
 * grok `--output-format streaming-messages-json` 与 claude 的 stream-json 同形
 * （system/init、assistant、user tool_result、result）。工具名是 `onset__<工具>`（两个下划线），
 * 先改写成 `mcp__onset__<工具>` 再走 claude 解析。`{"type":"error"}` 单独成错误事件。
 */
import { GrokAuthHint } from '../tools/grok';
import { parseClaudeLike, type TaskBoard } from './parse_claude';
import { type Event, KindError, type Obj, obj, str } from './parse_types';

const authRe = /unauthor|not signed|sign in|XAI_API_KEY|auth\.json|\blogin\b/i;

function withAuthHint(text: string): string {
  if (text === '' || !authRe.test(text) || text.includes('XAI_API_KEY。')) return text;
  return `${text}\n${GrokAuthHint}`;
}

function rewriteName(name: string): string {
  return name.startsWith('onset__') ? `mcp__${name}` : name;
}

function rewriteTools(e: Obj): Obj {
  const message = obj(e.message);
  if (!Array.isArray(message.content)) return e;
  let changed = false;
  const content = message.content.map((item) => {
    const block = obj(item);
    const name = str(block.name);
    if (str(block.type) !== 'tool_use' || !name.startsWith('onset__')) return item;
    changed = true;
    return { ...block, name: rewriteName(name) };
  });
  return changed ? { ...e, message: { ...message, content } } : e;
}

export function parseGrok(e: Obj, tasks: TaskBoard): Event[] {
  if (str(e.type) === 'error') {
    const text = withAuthHint(str(e.message) || str(obj(e.error).message));
    return text === '' ? [] : [{ kind: KindError, text }];
  }
  return parseClaudeLike(rewriteTools(e), tasks).map((event) =>
    event.kind === KindError && event.text ? { ...event, text: withAuthHint(event.text) } : event,
  );
}
