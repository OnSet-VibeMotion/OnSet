// 零依赖 CDP 传输层实现：NUL 分隔管道（fd 3/4 或命名管道）与 WebSocket 兜底。
import type { Readable, Writable } from 'node:stream';
import type { CDPTransport } from './types';

interface CDPWireMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

type EventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

abstract class BaseCDPTransport implements CDPTransport {
  private nextId = 1;
  protected closed = false;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >();
  private readonly listeners = new Set<EventListener>();

  protected abstract writeRaw(payload: string): void;
  protected abstract closeTransport(): Promise<void>;

  protected handleMessage(raw: string): void {
    let msg: CDPWireMessage;
    try {
      msg = JSON.parse(raw) as CDPWireMessage;
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`CDP ${msg.error.code ?? ''}: ${msg.error.message ?? 'unknown error'}`));
      else waiter.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      for (const fn of this.listeners) fn(msg.method, msg.params ?? {}, msg.sessionId);
    }
  }

  protected failAll(err: Error): void {
    this.closed = true;
    for (const waiter of this.pending.values()) waiter.reject(err);
    this.pending.clear();
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(new Error('CDP 通道已关闭'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        this.writeRaw(JSON.stringify(payload));
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await Promise.race([this.send('Browser.close').catch(() => {}), new Promise((r) => setTimeout(r, 800))]);
    } catch {
      // 忽略关闭期错误
    }
    this.closed = true;
    this.failAll(new Error('CDP 通道已关闭'));
    await this.closeTransport();
  }
}

/** 基于 NUL 分隔 JSON 流（macOS/Linux fd 3/4 或 Windows 命名管道）的零依赖 CDP 通道。 */
export class PipeCDPTransport extends BaseCDPTransport {
  private buffer = Buffer.alloc(0);

  constructor(
    private readonly writer: Writable,
    private readonly reader: Readable,
    private readonly onClose: () => Promise<void>,
  ) {
    super();
    this.reader.on('data', (chunk: Buffer | string) => {
      this.buffer = Buffer.concat([this.buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
      for (let end = this.buffer.indexOf(0); end !== -1; end = this.buffer.indexOf(0)) {
        const raw = this.buffer.subarray(0, end).toString('utf8');
        this.buffer = this.buffer.subarray(end + 1);
        this.handleMessage(raw);
      }
    });
    this.reader.on('close', () => this.failAll(new Error('CDP 管道已关闭')));
    this.reader.on('error', (err) => this.failAll(err));
    this.writer.on('error', () => {});
  }

  protected writeRaw(payload: string): void {
    this.writer.write(payload + '\0');
  }

  protected async closeTransport(): Promise<void> {
    this.writer.end();
    await this.onClose();
  }
}

/** 基于 Node 22 原生全局 WebSocket 的 CDP 通道（Windows 非 hook headless-shell 使用）。 */
export class WebSocketCDPTransport extends BaseCDPTransport {
  constructor(
    private readonly ws: WebSocket,
    private readonly onClose: () => Promise<void>,
  ) {
    super();
    ws.addEventListener('message', (ev) => this.handleMessage(String(ev.data)));
    ws.addEventListener('close', () => this.failAll(new Error('CDP WebSocket 已关闭')));
    ws.addEventListener('error', () => this.failAll(new Error('CDP WebSocket 异常')));
  }

  protected writeRaw(payload: string): void {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error('CDP WebSocket 未连接');
    this.ws.send(payload);
  }

  protected async closeTransport(): Promise<void> {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
    await this.onClose();
  }
}
