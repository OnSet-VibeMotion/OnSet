/**
 * Clean-room warm Blender daemon client; no GPL source or runtime dependency.
 * Architectural inspiration: Apache-2.0 EL4CTEO/rust-blender-mcp and persistent workers.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookPath } from '../envutil';
import { encodeLine } from '../gojson';
import {
  type BlenderDaemonCapabilities,
  type BlenderDaemonCommand,
  type BlenderDaemonResponse,
  BlenderDaemonSentinel,
  type BlenderDaemonStarted,
  type BlenderDaemonUnavailable,
  blenderDaemonPythonSource,
  type FastBridgeCapability,
} from './daemon-script';
import { type BlenderDetection, type DetectBlenderOptions, detectBlender } from './detect';
import type { BlenderEnv } from './exec';

export type {
  BlenderDaemonCapabilities,
  BlenderDaemonCommand,
  BlenderDaemonResponse,
  BlenderDaemonStarted,
  BlenderDaemonUnavailable,
  FastBridgeCapability,
} from './daemon-script';

export interface BlenderDaemonOptions {
  env?: BlenderEnv;
  executable?: string;
  blend?: string;
  cwd?: string;
  projectDir?: string;
  idleTimeoutMs?: number;
  requestTimeoutMs?: number;
  startupTimeoutMs?: number;
  killGraceMs?: number;
  tempRoot?: string;
  detection?: BlenderDetection;
  detector?: (options: DetectBlenderOptions) => Promise<BlenderDetection>;
  spawnFn?: typeof spawn;
  lookPathFn?: (name: string, pathValue: string) => string;
  now?: () => number;
}

interface Pending {
  resolve: (value: BlenderDaemonResponse) => void;
  reject: (error: Error) => void;
}

interface WireResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: { type?: string; message?: string; traceback?: string };
}

export function detectFastBridge(
  env: BlenderEnv = process.env,
  lookup: (name: string, pathValue: string) => string = lookPath,
): FastBridgeCapability {
  for (const [name, pkg] of [
    ['rust-blender-mcp', 'rust-blender-mcp'],
    ['blender-mcp', '@el4cteo/rust-blender-mcp'],
  ] as const) {
    try {
      return { available: true, package: pkg, executable: lookup(name, env.PATH ?? '') };
    } catch {
      // An optional accelerator must never make Blender or OnSet unavailable.
    }
  }
  return { available: false, package: null, executable: null };
}

function positiveTimeout(value: number | undefined, fallback: number, label: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 1) throw new Error(`${label} 必须是正整数毫秒`);
  return result;
}

function errorMessage(error: WireResponse['error']): { message: string; type?: string; traceback?: string } {
  return {
    message: error?.message || 'Blender daemon command failed',
    ...(error?.type ? { type: error.type } : {}),
    ...(error?.traceback ? { traceback: error.traceback } : {}),
  };
}

export class BlenderDaemonClient {
  readonly capabilities: BlenderDaemonCapabilities;
  private child: ChildProcess | null = null;
  private executable = '';
  private starting: Promise<BlenderDaemonStarted | BlenderDaemonUnavailable> | null = null;
  private stopping = false;
  private sequence = 0;
  private stdout = Buffer.alloc(0);
  private stderrTail = '';
  private temporary: string | null = null;
  private readonly pending = new Map<string, Pending>();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly idleTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly startupTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly now: () => number;

  constructor(private readonly options: BlenderDaemonOptions = {}) {
    this.capabilities = {
      protocol: 'onset-blender-daemon-v1',
      warmDaemon: true,
      fastBridge: detectFastBridge(options.env ?? process.env, options.lookPathFn),
    };
    this.idleTimeoutMs = positiveTimeout(options.idleTimeoutMs, 300_000, 'idleTimeoutMs');
    this.requestTimeoutMs = positiveTimeout(options.requestTimeoutMs, 30_000, 'requestTimeoutMs');
    this.startupTimeoutMs = positiveTimeout(options.startupTimeoutMs, 60_000, 'startupTimeoutMs');
    this.killGraceMs = positiveTimeout(options.killGraceMs, 500, 'killGraceMs');
    this.now = options.now ?? Date.now;
  }

  get running(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  get lastActivity(): number {
    return this.lastActivityAt;
  }
  private lastActivityAt = 0;

  async start(): Promise<BlenderDaemonStarted | BlenderDaemonUnavailable> {
    if (this.starting) return this.starting;
    if (this.running) return this.startedResult(this.child!.pid ?? 0, this.executable);
    this.starting = this.launch();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private unavailable(reason: string): BlenderDaemonUnavailable {
    return { ok: true, available: false, reason, capabilities: this.capabilities };
  }

  private startedResult(pid: number, executable: string, server?: unknown): BlenderDaemonStarted {
    return { ok: true, available: true, pid, executable, capabilities: this.capabilities, server };
  }

  private async launch(): Promise<BlenderDaemonStarted | BlenderDaemonUnavailable> {
    const env = { ...(this.options.env ?? process.env) };
    if (this.options.executable) env.BLENDER_EXE = this.options.executable;
    const detect = this.options.detector ?? detectBlender;
    const detection =
      this.options.detection ??
      (await detect({ env, projectDir: this.options.projectDir ?? this.options.cwd ?? process.cwd() }));
    if (!detection.installed || !detection.supported || !detection.executable) {
      return this.unavailable(detection.installHint || 'Blender 不可用');
    }
    const executable = detection.executable;
    this.executable = executable;
    const temporary = fs.mkdtempSync(path.join(this.options.tempRoot ?? os.tmpdir(), 'onset-blender-daemon-'));
    this.temporary = temporary;
    const script = path.join(temporary, 'daemon.py');
    fs.writeFileSync(script, blenderDaemonPythonSource(), { mode: 0o600 });
    const args = ['--background', '--factory-startup'];
    if (this.options.blend) args.push(this.options.blend);
    args.push('--python-exit-code', '1', '--python', script);
    let child: ChildProcess;
    try {
      child = (this.options.spawnFn ?? spawn)(executable, args, {
        env,
        cwd: this.options.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      this.cleanupTemporary(temporary);
      return this.unavailable(`无法启动 Blender daemon：${error instanceof Error ? error.message : String(error)}`);
    }
    this.child = child;
    this.stdout = Buffer.alloc(0);
    this.stderrTail = '';
    child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4096);
    });
    child.once('error', (error) => this.onCrash(child, error));
    child.once('close', (code, signal) => {
      this.onCrash(child, new Error(`Blender daemon exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`));
    });
    this.lastActivityAt = this.now();
    this.armIdle();
    try {
      const response = await this.roundTrip({ op: 'ping' }, this.startupTimeoutMs);
      if (!response.ok) throw new Error(response.error?.message ?? 'Blender daemon ping failed');
      return this.startedResult(child.pid ?? 0, executable, response.data);
    } catch (error) {
      await this.terminate(child);
      const reason = error instanceof Error ? error.message : String(error);
      return this.unavailable(`Blender daemon 启动失败：${reason}${this.stderrTail ? `；${this.stderrTail}` : ''}`);
    }
  }

  async ping(): Promise<BlenderDaemonResponse | BlenderDaemonUnavailable> {
    return this.request({ op: 'ping' });
  }

  async request<T = unknown>(
    command: BlenderDaemonCommand | string,
    opts: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<BlenderDaemonResponse<T> | BlenderDaemonUnavailable> {
    opts.signal?.throwIfAborted();
    if (this.stopping) throw new Error('Blender daemon is stopping');
    if (!this.running) {
      const started = await this.start();
      if (!started.available) return started;
    }
    const normalized = typeof command === 'string' ? { op: command } : command;
    return (await this.roundTrip(
      normalized,
      positiveTimeout(opts.timeoutMs, this.requestTimeoutMs, 'timeoutMs'),
      opts.signal,
    )) as BlenderDaemonResponse<T>;
  }

  private roundTrip(
    command: BlenderDaemonCommand,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<BlenderDaemonResponse> {
    const child = this.child;
    if (!child || !this.running || !child.stdin?.writable) {
      return Promise.reject(new Error('Blender daemon is not running'));
    }
    const id = `onset-${++this.sequence}`;
    this.armIdle();
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        fn();
        this.lastActivityAt = this.now();
        this.armIdle();
      };
      const timer = setTimeout(() => {
        finish(() => reject(new Error(`Blender daemon request timed out after ${timeoutMs}ms: ${command.op}`)));
        void this.terminate(child);
      }, timeoutMs);
      timer.unref();
      const onAbort = () => {
        finish(() => reject(new Error('Blender daemon request aborted')));
        void this.terminate(child);
      };
      this.pending.set(id, {
        resolve: (value) => finish(() => resolve(value)),
        reject: (error) => finish(() => reject(error)),
      });
      this.armIdle();
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      child.stdin!.write(encodeLine({ ...command, id }), (error) => {
        if (error) this.pending.get(id)?.reject(error);
      });
    });
  }

  private onStdout(chunk: Buffer): void {
    this.stdout = Buffer.concat([this.stdout, chunk]);
    if (this.stdout.length > 8 * 1024 * 1024) {
      const child = this.child;
      this.rejectAll(new Error('Blender daemon response exceeded 8 MiB'));
      if (child) void this.terminate(child);
      return;
    }
    for (;;) {
      const newline = this.stdout.indexOf(0x0a);
      if (newline < 0) return;
      const line = this.stdout.subarray(0, newline).toString('utf8').trim();
      this.stdout = this.stdout.subarray(newline + 1);
      if (!line.startsWith(BlenderDaemonSentinel)) continue;
      let wire: WireResponse;
      try {
        wire = JSON.parse(line.slice(BlenderDaemonSentinel.length)) as WireResponse;
      } catch {
        continue;
      }
      if (typeof wire.id !== 'string' || typeof wire.ok !== 'boolean') continue;
      const pending = this.pending.get(wire.id);
      if (!pending) continue;
      const response: BlenderDaemonResponse = {
        ok: wire.ok,
        available: true,
        id: wire.id,
        ...(wire.data !== undefined ? { data: wire.data } : {}),
        ...(!wire.ok ? { error: errorMessage(wire.error) } : {}),
      };
      if (wire.ok) pending.resolve(response);
      else pending.resolve(response);
    }
  }

  private onCrash(child: ChildProcess, error: Error): void {
    if (this.child !== child) return;
    this.child = null;
    this.rejectAll(error);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.cleanupTemporary(this.temporary);
    this.temporary = null;
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.running || this.stopping || this.pending.size > 0) return;
    this.idleTimer = setTimeout(() => {
      void this.stop();
    }, this.idleTimeoutMs);
    this.idleTimer.unref();
  }

  private cleanupTemporary(dir: string | null): void {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }

  private async terminate(child: ChildProcess | null): Promise<void> {
    if (!child) return;
    if (child.exitCode !== null || child.signalCode !== null) {
      this.onCrash(child, new Error('Blender daemon stopped'));
      return;
    }
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.kill('SIGTERM');
    const killer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, this.killGraceMs);
    killer.unref();
    await closed;
    clearTimeout(killer);
    this.onCrash(child, new Error('Blender daemon stopped'));
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    try {
      await this.terminate(this.child);
    } finally {
      this.stopping = false;
      this.cleanupTemporary(this.temporary);
      this.temporary = null;
    }
  }
}
