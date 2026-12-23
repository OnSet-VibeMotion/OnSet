/**
 * 纯 CLI 独立插件浏览器宿主：
 * 为声明 `browser` 能力的第三方站插件提供与桌面端 `station-browser.ts` 完全兼容的本地 HTTP 控制桥，
 * 按 `(station_id, account)` 持久化隔离 Chrome profile（带跨进程账号锁，位于 OnSet 用户数据目录），
 * 并在退出、出错或取消信号时等待启动中与关闭中的浏览器全部落盘并清理。
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import type { StationBrowserLease, StationBrowserRequest, StationHostMode, StationPromptEvent } from './browser';
import type { StandaloneCdpSession } from './browser_cdp';
import { launchStandaloneChromeSession, type SessionLauncher } from './browser_launch';
import { buildPromptEvent, resolvePromptEvent } from './browser_prompt';
import {
  AllowedBrowserMethods,
  acquireAccountLock,
  allowedOrigin,
  assertAccount,
  type BrowserBusy,
  type BrowserPromptParams,
  cliSessionDirectory,
  cliSessionsRoot,
  parseBusyParams,
  parseCommandBody,
  parseOpenParams,
  parsePromptParams,
  readBridgeBody,
  validateCdpCommand,
} from './browser_protocol';

interface CliPage {
  key: string;
  station: string;
  account: string;
  profileDir: string;
  session: StandaloneCdpSession;
  releaseLock: () => void;
  origins: string[];
  owner?: symbol;
  title: string;
  hint: string;
  busy?: BrowserBusy;
  closed: boolean;
  destroying?: Promise<void>;
}

export interface CliStationBrowserHostOptions {
  headed?: boolean;
  sessionsRoot?: string;
  explicitBrowserPath?: string;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  launcher?: SessionLauncher;
  onPrompt?: (event: StationPromptEvent) => void;
}

export class CliStationBrowserHost {
  readonly mode: StationHostMode;
  private readonly headed: boolean;
  private readonly env: Record<string, string | undefined>;
  private readonly explicitBrowserPath?: string;
  private readonly signal?: AbortSignal;
  private readonly launcher: SessionLauncher;
  private readonly onPrompt?: (event: StationPromptEvent) => void;
  private readonly sessionsRootOverride?: string;
  private readonly pages = new Map<string, CliPage>();
  private readonly closingPages = new Map<string, Set<Promise<void>>>();
  private readonly launching = new Set<Promise<void>>();
  private readonly forgetting = new Set<string>();
  private readonly leases = new Set<() => void>();
  private closed = false;
  private closePromise?: Promise<void>;

  constructor(options: CliStationBrowserHostOptions = {}) {
    this.headed = Boolean(options.headed);
    this.mode = this.headed ? 'cli-headed' : 'cli-headless';
    this.env = options.env ?? process.env;
    this.explicitBrowserPath = options.explicitBrowserPath;
    this.signal = options.signal;
    this.launcher = options.launcher ?? launchStandaloneChromeSession;
    this.onPrompt = options.onPrompt;
    this.sessionsRootOverride = options.sessionsRoot;
  }

  private resolveSessionsRoot(): string {
    return this.sessionsRootOverride ?? cliSessionsRoot(this.env);
  }

  private async setBusy(page: CliPage, busy: BrowserBusy | undefined): Promise<void> {
    if (page.closed) return;
    const prev = Boolean(page.busy);
    page.busy = busy;
    if (this.headed && prev !== Boolean(busy) && page.session.isAlive()) {
      await page.session.send('Input.setIgnoreInputEvents', { ignore: Boolean(busy) }).catch(() => {});
    }
  }

  private async open(
    request: StationBrowserRequest,
    raw: Record<string, unknown>,
    owner: symbol,
  ): Promise<{ page: CliPage; reused: boolean }> {
    if (this.closed) throw Error('网页连接已结束');
    const { account, label, url, hint } = parseOpenParams(request, raw);
    const key = `${request.id}\0${account}`;
    if (this.forgetting.has(key)) throw Error('这个账号正在移除，请稍后再试');
    const existing = this.pages.get(key);
    if (existing && !existing.closed && existing.session.isAlive()) {
      if (existing.owner && existing.owner !== owner) throw Error('这个账号正在由另一项操作填写，请稍后再试');
      existing.origins = request.origins;
      existing.owner = owner;
      existing.title = `${request.name} · ${label}`;
      existing.hint = hint;
      if (!allowedOrigin(existing.session.getUrl(), request.origins)) {
        await existing.session.navigate(url, true);
      }
      return { page: existing, reused: true };
    }
    const profileDir = cliSessionDirectory(this.resolveSessionsRoot(), request.id, account, request.project_root);
    const releaseLock = acquireAccountLock(profileDir, '这个账号正在由另一项操作填写，请稍后再试');
    let settledLaunch!: () => void;
    const launchGate = new Promise<void>((resolve) => {
      settledLaunch = resolve;
    });
    this.launching.add(launchGate);
    let session: StandaloneCdpSession | undefined;
    try {
      session = await this.launcher({
        profileDir,
        headed: this.headed,
        env: this.env,
        explicitBrowserPath: this.explicitBrowserPath,
        signal: this.signal,
      });
      if (this.closed) {
        await session.close().catch(() => {});
        releaseLock();
        throw Error('网页连接已结束');
      }
      const page: CliPage = {
        key,
        station: request.id,
        account,
        profileDir,
        session,
        releaseLock,
        origins: request.origins,
        owner,
        title: `${request.name} · ${label}`,
        hint,
        closed: false,
      };
      this.pages.set(key, page);
      try {
        await session.navigate(url, false);
      } catch (err) {
        await this.destroyPage(page);
        throw err;
      }
      if (this.closed) {
        await this.destroyPage(page);
        throw Error('网页连接已结束');
      }
      return { page, reused: false };
    } catch (err) {
      if (!session) releaseLock();
      throw err;
    } finally {
      settledLaunch();
      this.launching.delete(launchGate);
    }
  }

  private async forgetAccount(
    request: StationBrowserRequest,
    rawAccount: unknown,
    owner: symbol,
    current: CliPage | undefined,
  ): Promise<boolean> {
    const account = assertAccount(rawAccount);
    const key = `${request.id}\0${account}`;
    if (this.forgetting.has(key)) throw Error('这个账号正在移除，请稍后再试');
    const page = this.pages.get(key);
    if (page && page.owner && page.owner !== owner) throw Error('这个账号正在由另一项操作使用，请稍后再试');
    this.forgetting.add(key);
    try {
      if (page) await this.destroyPage(page);
      await Promise.all([...(this.closingPages.get(key) ?? [])]);
      const profileDir = cliSessionDirectory(this.resolveSessionsRoot(), request.id, account, request.project_root);
      // 跨进程校验：其他 CLI 进程仍占用此账号时拒绝删除 profile。
      const releaseLock = acquireAccountLock(profileDir, '这个账号正在由另一项操作使用，请稍后再试');
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
      } finally {
        releaseLock();
      }
      return current === page;
    } finally {
      this.forgetting.delete(key);
    }
  }

  private async handlePrompt(
    params: BrowserPromptParams,
    request: StationBrowserRequest,
    page: CliPage | undefined,
  ): Promise<StationPromptEvent> {
    const event = await resolvePromptEvent(params, request, page && !page.closed ? page.session : undefined);
    this.onPrompt?.(event);
    return event;
  }

  /** 供 CLI 宿主响应插件 stdout 的 `onset-prompt` 或登录/验证等待信号。 */
  async surfacePrompt(params: BrowserPromptParams, request: StationBrowserRequest): Promise<StationPromptEvent | null> {
    if (this.closed) return null;
    const activePage = [...this.pages.values()].find(
      (p) => p.station === request.id && !p.closed && p.session.isAlive(),
    );
    try {
      return await this.handlePrompt(params, request, activePage);
    } catch {
      const fallback = buildPromptEvent({
        kind: params.kind,
        message: params.message,
        qr_text: params.qr_text,
        image_path: params.image_path,
        url: activePage?.session.getUrl(),
      });
      this.onPrompt?.(fallback);
      return fallback;
    }
  }

  private async runCdpCommand(page: CliPage, method: string, params: Record<string, unknown>): Promise<unknown> {
    const bypassIgnore = this.headed && Boolean(page.busy) && method.startsWith('Input.');
    if (bypassIgnore) await page.session.send('Input.setIgnoreInputEvents', { ignore: false }).catch(() => {});
    try {
      return await page.session.send(method, params);
    } finally {
      if (bypassIgnore && page.busy && !page.closed && page.session.isAlive()) {
        await page.session.send('Input.setIgnoreInputEvents', { ignore: true }).catch(() => {});
      }
    }
  }

  async lease(request: StationBrowserRequest): Promise<StationBrowserLease> {
    const token = randomBytes(32).toString('hex');
    const owner = Symbol();
    let active = true;
    let busy = false;
    let current: CliPage | undefined;

    const server = createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      res.setHeader('cache-control', 'no-store');
      if (
        !active ||
        req.method !== 'POST' ||
        req.url !== '/' ||
        req.headers.origin ||
        req.headers.authorization !== `Bearer ${token}`
      ) {
        res.writeHead(403).end(JSON.stringify({ error: '网页连接已失效或未授权' }));
        return;
      }
      if (busy) {
        res.writeHead(409).end(JSON.stringify({ error: '请等待上一个网页请求完成' }));
        return;
      }
      busy = true;
      try {
        const body = await readBridgeBody(req);
        if (!active) throw Error('网页连接已结束');
        let result: unknown;
        if (body.action === 'open') {
          if (current) throw Error('一次操作只控制一个账号页面');
          const opened = await this.open(request, body, owner);
          current = opened.page;
          if (!active) {
            current.owner = undefined;
            throw Error('网页连接已结束');
          }
          result = { reused: opened.reused };
        } else if (body.action === 'state') {
          const alive = Boolean(current && !current.closed && current.session.isAlive());
          result = alive
            ? { open: true, visible: true, busy: Boolean(current!.busy), url: current!.session.getUrl() }
            : { open: false, visible: false, busy: false, url: '' };
        } else if (body.action === 'busy') {
          if (!current || current.closed || !current.session.isAlive()) throw Error('请先打开账号页面');
          await this.setBusy(current, parseBusyParams(body));
          result = {};
        } else if (body.action === 'prompt') {
          const event = await this.handlePrompt(parsePromptParams(body), request, current);
          result = {
            ok: true,
            ...(event.image_path ? { image_path: event.image_path } : {}),
            qr_rendered: Boolean(event.qr_ascii),
          };
        } else if (body.action === 'close') {
          if (current) {
            await this.destroyPage(current);
            current = undefined;
          }
          result = {};
        } else if (body.action === 'forget') {
          if (await this.forgetAccount(request, body.account, owner, current)) current = undefined;
          result = {};
        } else {
          if (!current || current.closed || !current.session.isAlive()) throw Error('请先打开账号页面');
          const { method, params } = parseCommandBody(body);
          if (method === 'Page.navigate') {
            if (typeof params.url !== 'string' || !allowedOrigin(params.url, current.origins)) {
              throw Error('网页地址不在插件声明的来源里');
            }
            await current.session.navigate(params.url, true);
            result = {};
          } else {
            if (!AllowedBrowserMethods.has(method)) throw Error('不支持这个网页控制命令');
            if (!allowedOrigin(current.session.getUrl(), current.origins)) throw Error('页面已经离开插件声明的来源');
            validateCdpCommand(method, params, request);
            result = await this.runCdpCommand(current, method, params);
          }
        }
        if (active) res.end(JSON.stringify(result));
        else res.destroy();
      } catch (error) {
        res.writeHead(400).end(JSON.stringify({ error: error instanceof Error ? error.message : '网页操作失败' }));
      } finally {
        busy = false;
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('无法建立独立浏览器网页连接');

    const dispose = () => {
      active = false;
      server.close();
      server.closeAllConnections();
      for (const page of this.pages.values()) {
        if (page.owner === owner) {
          page.owner = undefined;
          void this.setBusy(page, undefined);
        }
      }
      this.leases.delete(dispose);
    };
    this.leases.add(dispose);
    return { connection: { endpoint: `http://127.0.0.1:${address.port}/`, token }, dispose };
  }

  private destroyPage(page: CliPage): Promise<void> {
    if (page.destroying) return page.destroying;
    const hadBusy = Boolean(page.busy);
    page.closed = true;
    page.busy = undefined;
    if (this.pages.get(page.key) === page) this.pages.delete(page.key);
    page.destroying = (async () => {
      if (this.headed && hadBusy && page.session.isAlive()) {
        await page.session.send('Input.setIgnoreInputEvents', { ignore: false }).catch(() => {});
      }
      try {
        await page.session.close();
      } finally {
        page.releaseLock();
      }
    })();
    const done = page.destroying;
    const pending = this.closingPages.get(page.key) ?? new Set<Promise<void>>();
    this.closingPages.set(page.key, pending);
    pending.add(done);
    const settled = () => {
      pending.delete(done);
      if (pending.size === 0 && this.closingPages.get(page.key) === pending) this.closingPages.delete(page.key);
    };
    done.then(settled, settled);
    return done;
  }

  /** 撤销所有租约并等待启动中与关闭中的独立浏览器全部落盘退出（零孤儿进程）。 */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    for (const dispose of [...this.leases]) dispose();
    for (const page of [...this.pages.values()]) void this.destroyPage(page);
    this.pages.clear();
    this.closePromise = (async () => {
      await Promise.all([...this.launching]);
      for (const page of [...this.pages.values()]) void this.destroyPage(page);
      this.pages.clear();
      await Promise.all([...this.closingPages.values()].flatMap((set) => [...set]));
    })();
    return this.closePromise;
  }
}
