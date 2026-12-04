import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { compareBytes, marshalIndent } from '../gojson';
import type { Finding } from '../memory';
import { acquireSceneLease } from '../scene';
import type { Usage } from '../tools';

export type CandidateStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface Candidate {
  generation: number;
  status: CandidateStatus;
  decision?: { kind: 'adopted' | 'rejected'; at: string };
  snapshot?: number;
  recall?: { digest: string; section: string; names: string[]; used: number; budget: number; model: string };
  input?: string;
  fingerprint?: string;
  artifacts?: string;
  baseline?: string;
  output_sha256?: string;
  renderer?: string;
  actual_model?: string;
  seconds?: number;
  usage?: Usage;
  warning?: string;
  error?: string;
  before?: Finding[];
  after?: Finding[];
  original?: string;
  output?: string;
  audio?: { path: string; start_seconds: number; duration_seconds: number; label: string };
  original_audio_matches?: boolean;
}

export interface PropagationTarget {
  scene_id: string;
  directory: string;
  text: string;
  review: 'pending' | 'adopted' | 'rejected';
  review_error?: string;
  versions: Candidate[];
}

export interface PropagationBatch {
  id: string;
  created_at: string;
  lesson: string;
  description: string;
  rule: string;
  digest: string;
  exam: string;
  applicable: number;
  task_id: string;
  pid: number;
  targets: PropagationTarget[];
}

const dir = 'production/studio/memory-propagation';
const idPattern = /^prop-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const statuses = new Set<CandidateStatus>(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const decisions = new Set<PropagationTarget['review']>(['pending', 'adopted', 'rejected']);

function taskPath(root: string, relative: string): string {
  let current = fs.realpathSync(root);
  for (const segment of relative.split(/[\\/]/)) {
    current = path.join(current, segment);
    const entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error('推广任务目录不是普通目录');
  }
  return current;
}

export function propagationDir(root: string, id: string): string {
  if (!idPattern.test(id)) throw new Error('推广任务编号无效');
  return taskPath(root, path.join(dir, id));
}

export function relative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

export function acquirePropagationLease(root: string): () => void {
  const folder = taskPath(root, dir);
  fs.mkdirSync(folder, { recursive: true });
  return acquireSceneLease(folder, 'memory-propagation');
}

export function candidateDir(
  root: string,
  batch: PropagationBatch,
  target: PropagationTarget,
  version: Candidate,
): string {
  const slot = batch.targets.indexOf(target);
  if (slot < 0 || !Number.isSafeInteger(version.generation) || version.generation < 1) throw new Error('候选版本无效');
  return taskPath(root, path.join(dir, batch.id, String(slot), String(version.generation)));
}

export function latestCandidate(target: PropagationTarget): Candidate {
  return target.versions[target.versions.length - 1];
}

export function savePropagation(root: string, batch: PropagationBatch): void {
  atomicWrite(path.join(propagationDir(root, batch.id), 'batch.json'), marshalIndent(batch) + '\n');
}

export function loadPropagation(root: string, id: string): PropagationBatch {
  const batch = JSON.parse(
    fs.readFileSync(path.join(propagationDir(root, id), 'batch.json'), 'utf8'),
  ) as PropagationBatch;
  if (
    batch?.id !== id ||
    typeof batch.created_at !== 'string' ||
    !Number.isFinite(Date.parse(batch.created_at)) ||
    !Array.isArray(batch.targets) ||
    !batch.targets.length ||
    batch.targets.some(
      (row) =>
        typeof row?.scene_id !== 'string' ||
        typeof row.directory !== 'string' ||
        !decisions.has(row.review) ||
        !Array.isArray(row.versions) ||
        !row.versions.length ||
        row.versions.some((v, index) => v?.generation !== index + 1 || !statuses.has(v.status)),
    )
  )
    throw new Error('推广记录无法读取');
  return batch;
}

export function listPropagations(root: string): PropagationBatch[] {
  let names: string[];
  try {
    names = fs.readdirSync(taskPath(root, dir));
  } catch {
    return [];
  }
  const batches: PropagationBatch[] = [];
  for (const id of names.filter((name) => idPattern.test(name))) {
    try {
      batches.push(loadPropagation(root, id));
    } catch {
      /* 尚未创建或记录已损坏。 */
    }
  }
  return batches.sort((a, b) => compareBytes(b.created_at, a.created_at));
}

export function propagationRunning(batch: PropagationBatch): boolean {
  if (!Number.isSafeInteger(batch.pid) || batch.pid <= 0) return false;
  try {
    process.kill(batch.pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function settleInterrupted(batch: PropagationBatch): PropagationBatch {
  if (propagationRunning(batch)) return batch;
  for (const row of batch.targets) {
    const version = latestCandidate(row);
    if (version.status === 'queued' || version.status === 'running') {
      version.status = 'cancelled';
      version.error = '任务已中断，可以重新生成。';
    }
  }
  return batch;
}
