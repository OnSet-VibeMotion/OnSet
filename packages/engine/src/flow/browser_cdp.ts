/**
 * 零依赖轻量 CDP WebSocket 客户端与页面会话控制封装（真实 Chrome 与测试 mock 共用）。
 */
import { UnloadGraceMs } from './browser_protocol';

export interface CdpClip {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

export interface StandaloneCdpSession {
  readonly profileDir: string;
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  navigate(url: string, leaving?: boolean): Promise<void>;
  captureScreenshot(clip?: CdpClip): Promise<Buffer>;
  getUrl(): string;
  isAlive(): boolean;
  close(): Promise<void>;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  sessionId?: string;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string };
}

type CdpEventListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

/** 基于 Node 22 原生 WebSocket 的轻量 CDP 客户端。 */
export class CdpSocketClient {
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<
    number,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly listeners = new Set<CdpEventListener>();
  private readonly closeListeners = new Set<() => void>();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (ev) => this.onMessage(String(ev.data)));
    ws.addEventListener('close', () => this.onClosed(Error('浏览器调试连接已断开')));
    ws.addEventListener('error', () => this.onClosed(Error('浏览器调试连接异常')));
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpSocketClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          // ignore
        }
        reject(Error('连接浏览器调试端口超时'));
      }, timeoutMs);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(Error('无法连接浏览器调试端口'));
        },
        { once: true },
      );
    });
    return new CdpSocketClient(ws);
  }

  private onMessage(raw: string): void {
    let msg: CdpMessage;
    try {
      msg = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const item = this.pending.get(msg.id);
      if (!item) return;
      clearTimeout(item.timer);
      this.pending.delete(msg.id);
      if (msg.error) item.reject(Error(msg.error.message || `CDP 错误 ${msg.error.code ?? ''}`));
      else item.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      for (const fn of this.listeners) fn(msg.method, msg.params ?? {}, msg.sessionId);
    }
  }

  private onClosed(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.pending.values()) {
      clearTimeout(item.timer);
      item.reject(err);
    }
    this.pending.clear();
    for (const fn of this.closeListeners) fn();
    this.closeListeners.clear();
  }

  isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  onEvent(listener: CdpEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(listener: () => void): () => void {
    if (this.closed) {
      listener();
      return () => {};
    }
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    if (!this.isOpen()) return Promise.reject(Error('浏览器页面已关闭'));
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error(`浏览器操作超时：${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : Error(String(err)));
      }
    });
  }

  close(): void {
    this.onClosed(Error('浏览器调试连接已关闭'));
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

/** 围绕已连接的 CDP Socket 构造页面控制会话（真实 Chrome 与测试 mock 共用）。 */
export async function attachCdpPageSession(
  client: CdpSocketClient,
  profileDir: string,
  onTerminate: () => Promise<void>,
): Promise<StandaloneCdpSession> {
  const version: Record<string, unknown> = await client.send('Browser.getVersion').catch(() => ({}));
  const targetsRes = await client.send('Target.getTargets').catch(() => ({ targetInfos: [] }));
  const targetInfos = Array.isArray(targetsRes.targetInfos)
    ? (targetsRes.targetInfos as Array<{ targetId?: string; type?: string; url?: string }>)
    : [];
  let pageTarget = targetInfos.find((t) => t.type === 'page' && typeof t.targetId === 'string');
  if (!pageTarget?.targetId) {
    const created = await client.send('Target.createTarget', { url: 'about:blank' });
    pageTarget = { targetId: String(created.targetId ?? ''), type: 'page', url: 'about:blank' };
  }
  const targetId = pageTarget.targetId!;
  const attached = await client.send('Target.attachToTarget', { targetId, flatten: true });
  const sessionId = String(attached.sessionId ?? '');
  if (!sessionId) throw Error('无法附加到浏览器页面会话');

  let currentUrl = pageTarget.url || 'about:blank';
  let mainFrameId = '';
  let leavingCount = 0;
  let closing = false;
  let closePromise: Promise<void> | null = null;

  const offEvent = client.onEvent((method, params, evSession) => {
    if (evSession && evSession !== sessionId) return;
    if (method === 'Page.frameNavigated') {
      const frame = params.frame as { id?: string; parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId) {
        if (typeof frame.id === 'string') mainFrameId = frame.id;
        if (typeof frame.url === 'string') currentUrl = frame.url;
      }
    } else if (method === 'Page.navigatedWithinDocument') {
      const frameId = typeof params.frameId === 'string' ? params.frameId : '';
      if (!mainFrameId || frameId === mainFrameId) {
        if (typeof params.url === 'string') currentUrl = params.url;
      }
    } else if (method === 'Page.javascriptDialogOpening') {
      if (leavingCount > 0 || closing) {
        void client.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
      }
    }
  });

  await client.send('Page.enable', {}, sessionId).catch(() => {});
  await client.send('Runtime.enable', {}, sessionId).catch(() => {});
  const rawUA = typeof version.userAgent === 'string' ? version.userAgent : '';
  if (rawUA.includes('HeadlessChrome/')) {
    await client
      .send('Emulation.setUserAgentOverride', { userAgent: rawUA.replace(/HeadlessChrome\//g, 'Chrome/') }, sessionId)
      .catch(() => {});
  }

  return {
    profileDir,
    send: (method, params = {}) => client.send(method, params, sessionId),
    async navigate(url: string, leaving = false): Promise<void> {
      if (leaving) leavingCount++;
      try {
        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let abortFallback: NodeJS.Timeout | undefined;
          const finish = (err?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            if (abortFallback) clearTimeout(abortFallback);
            offNav();
            if (err) reject(err);
            else resolve();
          };
          const safetyTimer = setTimeout(() => finish(Error('打开网页超时')), 15_000);
          safetyTimer.unref?.();
          let frameNavigatedSeen = false;
          const offNav = client.onEvent((method, params, evSession) => {
            if (evSession && evSession !== sessionId) return;
            if (method === 'Page.frameNavigated') {
              const frame = params.frame as { parentId?: string } | undefined;
              if (frame && !frame.parentId) frameNavigatedSeen = true;
            }
            if (method === 'Page.domContentEventFired' || method === 'Page.loadEventFired') finish();
          });
          client.send('Page.navigate', { url }, sessionId).then(
            (res) => {
              const errText = typeof res.errorText === 'string' ? res.errorText : '';
              if (errText) {
                if (/ERR_ABORTED/.test(errText)) {
                  abortFallback = setTimeout(() => finish(), 10_000);
                  abortFallback.unref?.();
                  return;
                }
                finish(Error(`打开网页失败：${errText}`));
                return;
              }
              if (typeof res.frameId === 'string' && !mainFrameId) mainFrameId = res.frameId;
              if (!frameNavigatedSeen) currentUrl = url;
              if (!res.loaderId) finish();
            },
            (err: unknown) => finish(err instanceof Error ? err : Error(String(err))),
          );
        });
      } finally {
        if (leaving) leavingCount--;
      }
    },
    async captureScreenshot(clip?: CdpClip): Promise<Buffer> {
      const params: Record<string, unknown> = { format: 'png' };
      if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: clip.scale ?? 1 };
      const res = await client.send('Page.captureScreenshot', params, sessionId);
      const data = typeof res.data === 'string' ? res.data : '';
      if (!data) throw Error('未能获取页面截图');
      return Buffer.from(data, 'base64');
    },
    getUrl: () => currentUrl,
    isAlive: () => !closing && client.isOpen(),
    close(): Promise<void> {
      if (closePromise) return closePromise;
      closing = true;
      closePromise = (async () => {
        if (client.isOpen()) {
          // 先触发 Page.close 让页面走完 beforeunload（草稿保存），再调 Browser.close 让 Chrome 把 cookie 与本地存储落盘。
          await Promise.race([
            client.send('Page.close', {}, sessionId).catch(() => {}),
            new Promise((r) => setTimeout(r, UnloadGraceMs)),
          ]);
          await Promise.race([client.send('Browser.close').catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
        }
        offEvent();
        client.close();
        await onTerminate();
      })();
      return closePromise;
    },
  };
}
