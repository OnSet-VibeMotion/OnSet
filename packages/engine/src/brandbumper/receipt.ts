/**
 * 品牌片头/片尾项目回执读写（schema 2，按目标隔离）、提交中状态持久化与带存活校验的项目级锁。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { atomicWrite } from '../fsutil';
import { marshalIndent } from '../gojson';
import { rejectSymlinkPath } from '../project';
import { contained } from '../scene';
import { type BumperReceipt, BumperReceiptRelPath } from './types';

export interface PendingBumperCommit {
  target: string;
  clean_source: string;
  clean_sha256: string;
  next_output_sha256: string;
  prev_output_sha256?: string;
  next_receipt: BumperReceipt | null;
  backup_rel: string;
}

export interface BumperReceiptStore {
  schema: 2;
  targets: Record<string, BumperReceipt>;
  pending?: Record<string, PendingBumperCommit>;
}

export function sha256FileSync(file: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (let n = 0; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0; ) {
      hash.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** 校验并返回项目内品牌拼装回执的真实路径；若路径含越界符号链接则直接报错。 */
export function assertReceiptPathSafe(root: string): string {
  const realRoot = fs.realpathSync(root);
  const receiptAbs = contained(realRoot, BumperReceiptRelPath, '品牌拼装回执');
  rejectSymlinkPath(realRoot, receiptAbs);
  return receiptAbs;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

interface LockPayload {
  pid: number;
  token: string;
  createdAt: number;
}

function parseLockPayload(file: string): LockPayload | null {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (!text) return null;
    if (/^\d+$/.test(text)) return { pid: Number(text), token: '', createdAt: 0 };
    const raw = JSON.parse(text) as Partial<LockPayload>;
    if (typeof raw.pid === 'number' && Number.isInteger(raw.pid) && raw.pid > 0) {
      return {
        pid: raw.pid,
        token: typeof raw.token === 'string' ? raw.token : '',
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * 基于 PID 存活校验与持有令牌的文件锁：
 * - 绝不按文件年龄驱逐仍在存活的持锁进程（即使机器休眠超过 30 分钟）；
 * - 仅在持锁 PID 已确认退出（ESRCH）或锁文件损坏且超过宽限期时通过原子改名回收死锁；
 * - 释放时核对自身 token，绝不误删其他进程新获得的锁。
 */
export async function acquireBumperLock(lockPath: string, signal?: AbortSignal): Promise<() => void> {
  const token = crypto.randomBytes(8).toString('hex');
  const payload = JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }) + '\n';
  for (;;) {
    signal?.throwIfAborted();
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o644);
      try {
        fs.writeSync(fd, payload);
      } finally {
        fs.closeSync(fd);
      }
      const heartbeat = setInterval(() => {
        try {
          const now = new Date();
          fs.utimesSync(lockPath, now, now);
        } catch {
          // ignore heartbeat error
        }
      }, 30_000);
      heartbeat.unref();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        const current = parseLockPayload(lockPath);
        if (current?.token === token) {
          fs.rmSync(lockPath, { force: true });
        }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }
    }

    // 锁文件已存在：仅在持锁进程确认已死（ESRCH）时原子回收，存活进程永不驱逐。
    try {
      const holder = parseLockPayload(lockPath);
      const stat = fs.statSync(lockPath);
      const corruptAndOld = !holder && Date.now() - stat.mtimeMs > 10_000;
      const deadHolder = holder !== null && !isPidAlive(holder.pid);
      if (deadHolder || corruptAndOld) {
        const trash = `${lockPath}.stale-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
        try {
          fs.renameSync(lockPath, trash);
          fs.rmSync(trash, { force: true });
          continue;
        } catch {
          // 其他竞争者或原持锁者已处理该锁，进入下一轮重试
        }
      }
    } catch {
      // 锁刚被释放，立即重试
      continue;
    }

    await sleep(120, undefined, { signal });
  }
}

/** 持有项目级品牌锁（production/.brand-bumper.lock）执行临界区，防止并发进程交错改写目标成片与回执。 */
export async function withProjectBumperLock<T>(
  root: string,
  signal: AbortSignal | undefined,
  fn: (realRoot: string) => Promise<T> | T,
): Promise<T> {
  const realRoot = fs.realpathSync(root);
  const productionDir = path.join(realRoot, 'production');
  rejectSymlinkPath(realRoot, productionDir);
  fs.mkdirSync(productionDir, { recursive: true });
  const unlock = await acquireBumperLock(path.join(productionDir, '.brand-bumper.lock'), signal);
  try {
    return await fn(realRoot);
  } finally {
    unlock();
  }
}

function isValidReceipt(value: unknown): value is BumperReceipt {
  const rec = value as Partial<BumperReceipt> | null;
  return Boolean(rec && rec.schema === 1 && typeof rec.target === 'string' && typeof rec.output_sha256 === 'string');
}

function isValidPending(value: unknown): value is PendingBumperCommit {
  const p = value as Partial<PendingBumperCommit> | null;
  return Boolean(
    p &&
      typeof p.target === 'string' &&
      typeof p.clean_source === 'string' &&
      typeof p.clean_sha256 === 'string' &&
      typeof p.next_output_sha256 === 'string' &&
      typeof p.backup_rel === 'string' &&
      (p.next_receipt === null || isValidReceipt(p.next_receipt)),
  );
}

/** 读取项目回执存储；始终先执行符号链接与目录边界校验，仅吞掉文件不存在或损坏 JSON。 */
export function readReceiptStore(root: string): BumperReceiptStore {
  const file = assertReceiptPathSafe(root);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { schema: 2, targets: {} };
    }
    throw err;
  }
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (raw.schema === 2 && raw.targets && typeof raw.targets === 'object' && !Array.isArray(raw.targets)) {
      const targets: Record<string, BumperReceipt> = {};
      for (const [k, v] of Object.entries(raw.targets as Record<string, unknown>)) {
        if (isValidReceipt(v)) targets[k] = v;
      }
      const pending: Record<string, PendingBumperCommit> = {};
      if (raw.pending && typeof raw.pending === 'object' && !Array.isArray(raw.pending)) {
        for (const [k, v] of Object.entries(raw.pending as Record<string, unknown>)) {
          if (isValidPending(v)) pending[k] = v;
        }
      }
      return Object.keys(pending).length > 0 ? { schema: 2, targets, pending } : { schema: 2, targets };
    }
    // 兼容旧单目标 schema=1
    if (isValidReceipt(raw)) {
      return { schema: 2, targets: { [raw.target]: raw } };
    }
  } catch (err) {
    if (err instanceof SyntaxError) return { schema: 2, targets: {} };
    throw err;
  }
  return { schema: 2, targets: {} };
}

/** 原子写回项目回执存储；当 targets 与 pending 均为空时删除回执文件。 */
export function writeReceiptStore(root: string, store: BumperReceiptStore): void {
  const receiptAbs = assertReceiptPathSafe(root);
  const targetKeys = Object.keys(store.targets).sort();
  const pendingKeys = Object.keys(store.pending ?? {}).sort();
  if (targetKeys.length === 0 && pendingKeys.length === 0) {
    fs.rmSync(receiptAbs, { force: true });
    return;
  }
  const orderedTargets: Record<string, BumperReceipt> = {};
  for (const k of targetKeys) orderedTargets[k] = store.targets[k]!;
  const out: BumperReceiptStore = { schema: 2, targets: orderedTargets };
  if (pendingKeys.length > 0) {
    const orderedPending: Record<string, PendingBumperCommit> = {};
    for (const k of pendingKeys) orderedPending[k] = store.pending![k]!;
    out.pending = orderedPending;
  }
  fs.mkdirSync(path.dirname(receiptAbs), { recursive: true });
  atomicWrite(receiptAbs, marshalIndent(out) + '\n', 0o644);
}

/** 读取指定规范化目标（或任一最新记录）的品牌拼装回执。 */
export function readBumperReceipt(root: string, targetRel?: string): BumperReceipt | null {
  const { targets } = readReceiptStore(root);
  if (targetRel !== undefined) return targets[targetRel] ?? null;
  const values = Object.values(targets);
  return values.length > 0 ? values[0]! : null;
}

/** 原子写入单条目标回执（保留项目内其他目标与 pending 记录）。 */
export function writeBumperReceipt(root: string, receipt: BumperReceipt): void {
  const store = readReceiptStore(root);
  store.targets[receipt.target] = receipt;
  writeReceiptStore(root, store);
}

/** 仅删除指定规范化目标的回执记录（仍会先校验回执路径安全，不影响其他目标）。 */
export function deleteBumperReceipt(root: string, targetRel: string): void {
  const store = readReceiptStore(root);
  if (!Object.hasOwn(store.targets, targetRel)) return;
  delete store.targets[targetRel];
  writeReceiptStore(root, store);
}

/** 按输出 SHA-256 匹配当前项目内任一已登记（含未终结提交）的品牌片头/片尾产物。 */
export function matchingBumperReceipt(root: string, videoPath: string): BumperReceipt | null {
  const store = readReceiptStore(root);
  const candidates: BumperReceipt[] = Object.values(store.targets).filter((r) => r.brand_intro || r.brand_outro);
  for (const pend of Object.values(store.pending ?? {})) {
    if (pend.next_receipt && (pend.next_receipt.brand_intro || pend.next_receipt.brand_outro)) {
      candidates.push(pend.next_receipt);
    }
  }
  if (candidates.length === 0) return null;
  let actualSha: string;
  try {
    actualSha = sha256FileSync(videoPath);
  } catch {
    return null;
  }
  return candidates.find((r) => r.output_sha256 === actualSha) ?? null;
}
