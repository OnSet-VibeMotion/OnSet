/**
 * 成品哈希交付证据锁（deliver-gate）。
 *
 * 干净自研实现，设计受 MIT `Phantom-Con-Artist/unparalleled-motion-design` 的 `done-gate` 启发：
 * 绑定交付 MP4 的 SHA-256 与项目质检/审片证据（`.onset-qa-receipt.json` 或 `review.json`），
 * 阻断缺失证据（missing）、过期草稿哈希冒充（stale_hash）、时效过期（expired）与阻断级失败（failed_floor）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import {
  collectDeliverSeamIssues,
  DefaultDeliverMaxAgeHours,
  DefaultQaReceiptFile,
  type DeliverEvidenceEntry,
  type DeliverGateIssue,
  type DeliverGateReport,
  DeliverGateSchemaVersion,
  type DeliverGateStatus,
  type DeliverReceipt,
  hashFileSha256Sync,
  inspectEvidenceJson,
  locateEvidenceSource,
  type RecordDeliverReceiptOptions,
  resolveNowMs,
  type VerifyDeliverGateOptions,
} from './deliver-gate-types';

export * from './deliver-gate-types';

/** 采集当前成品视频哈希与质检报告，原子写出 `.onset-qa-receipt.json` 证据锁清单。 */
export function recordDeliverReceipt(opts: RecordDeliverReceiptOptions): {
  receipt: DeliverReceipt;
  receiptPath: string;
} {
  const videoResolved = path.resolve(opts.videoPath);
  if (!fs.existsSync(videoResolved) || !fs.statSync(videoResolved).isFile()) {
    throw new Error(`找不到成品视频文件，无法签发交付证据锁：${opts.videoPath}`);
  }
  const evidence: DeliverEvidenceEntry[] = [
    ...(opts.evidencePaths ?? []).map(inspectEvidenceJson),
    ...(opts.evidenceEntries ?? []).map((entry) => ({ ...entry })),
  ];
  if (evidence.length === 0) {
    throw new Error('签发交付证据锁至少需要提供 1 份质检证据（如 review.json / join-profile.json），禁止空证据清单');
  }

  const stat = fs.statSync(videoResolved);
  const videoSha = hashFileSha256Sync(videoResolved);
  const nowMs = resolveNowMs(opts.now);

  const blockingErrors: string[] = [];
  let oldestEvidenceMs = nowMs;
  for (const ev of evidence) {
    if (ev.recorded_at) {
      const parsedMs = Date.parse(ev.recorded_at);
      if (Number.isFinite(parsedMs) && parsedMs < oldestEvidenceMs) oldestEvidenceMs = parsedMs;
    }
    const needsVideoSha = ev.requires_video_sha256 === true || ev.kind === 'video_report';
    if (needsVideoSha && !ev.video_sha256) {
      blockingErrors.push(`证据 ${ev.name} 为视频质检报告但缺少 video_sha256，无法证明针对当前成品`);
    } else if (ev.video_sha256 && ev.video_sha256 !== videoSha) {
      blockingErrors.push(`证据 ${ev.name} 绑定的视频哈希与当前成品不一致`);
    }
    if (!ev.ok) {
      if (ev.blocking_errors && ev.blocking_errors.length > 0) {
        blockingErrors.push(...ev.blocking_errors.map((m) => `[${ev.name}] ${m}`));
      } else {
        blockingErrors.push(`证据 ${ev.name} 未通过质检门禁`);
      }
    }
  }

  // 保留最早复查证据的时间戳作为收据基准时间，防止通过重复签发绕过陈旧证据的过期检查。
  const effectiveRecordedMs = Math.min(nowMs, oldestEvidenceMs);
  const recordedAt = new Date(effectiveRecordedMs).toISOString();
  const expiresAt =
    opts.ttlHours && opts.ttlHours > 0
      ? new Date(effectiveRecordedMs + opts.ttlHours * 3600 * 1000).toISOString()
      : undefined;

  const root = opts.projectRoot ? path.resolve(opts.projectRoot) : path.dirname(videoResolved);
  const receiptPath = opts.receiptPath ? path.resolve(opts.receiptPath) : path.join(root, DefaultQaReceiptFile);
  const relVideo = opts.projectRoot ? path.relative(root, videoResolved).split(path.sep).join('/') : opts.videoPath;

  const receipt: DeliverReceipt = {
    schema_version: DeliverGateSchemaVersion,
    video_path: relVideo,
    video_sha256: videoSha,
    video_size_bytes: stat.size,
    recorded_at: recordedAt,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ok: blockingErrors.length === 0,
    blocking_errors: blockingErrors,
    evidence,
  };

  fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
  atomicWrite(receiptPath, marshalIndent(receipt) + '\n', 0o644);
  return { receipt, receiptPath };
}

/** 校验成品视频 SHA-256 与项目质检/审片证据锁是否一致、未过期且无阻断级错误。 */
export function verifyDeliverGate(opts: VerifyDeliverGateOptions): DeliverGateReport {
  const videoResolved = path.resolve(opts.videoPath);
  const issues: DeliverGateIssue[] = [];
  if (!fs.existsSync(videoResolved) || !fs.statSync(videoResolved).isFile()) {
    issues.push({
      code: 'missing',
      severity: 'error',
      message: `交付视频文件不存在：${opts.videoPath}`,
      suggestion: '确认已完成拼接/混音并输出有效成品 MP4 后再执行交付门禁校验',
    });
    return {
      schema_version: DeliverGateSchemaVersion,
      ok: false,
      status: 'missing',
      video_path: opts.videoPath,
      receipt_kind: 'none',
      evidence_checked: 0,
      issues,
    };
  }

  const actualSha = hashFileSha256Sync(videoResolved);
  const located = locateEvidenceSource(opts, videoResolved);
  if (!located) {
    issues.push({
      code: 'missing',
      severity: 'error',
      message: `缺少质检证据清单（未找到 ${DefaultQaReceiptFile} 或 review.json）`,
      suggestion: '先运行完整复查/质检并签发 .onset-qa-receipt.json，再执行交付门禁校验',
    });
    return {
      schema_version: DeliverGateSchemaVersion,
      ok: false,
      status: 'missing',
      video_path: opts.videoPath,
      video_sha256: actualSha,
      receipt_kind: 'none',
      evidence_checked: 0,
      issues,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(located.path, 'utf8'));
  } catch (err) {
    issues.push({
      code: 'failed_floor',
      severity: 'error',
      message: `质检证据文件损坏或无法解析（${located.path}）：${(err as Error).message}`,
      suggestion: '重新运行质检并覆盖生成合法的 .onset-qa-receipt.json',
    });
    return {
      schema_version: DeliverGateSchemaVersion,
      ok: false,
      status: 'failed_floor',
      video_path: opts.videoPath,
      video_sha256: actualSha,
      receipt_path: located.path,
      receipt_kind: located.kind,
      evidence_checked: 0,
      issues,
    };
  }

  const obj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}) as Record<string, unknown>;
  const expectedSha =
    typeof obj.video_sha256 === 'string' && obj.video_sha256.trim() !== '' ? obj.video_sha256.trim() : undefined;
  const nowMs = resolveNowMs(opts.now);

  let status: DeliverGateStatus = 'passed';
  const order: Record<DeliverGateStatus, number> = {
    passed: 0,
    expired: 1,
    failed_floor: 2,
    stale_hash: 3,
    missing: 4,
  };
  const elevate = (next: DeliverGateStatus) => {
    if (order[next] > order[status]) status = next;
  };

  let recordedAtStr: string | undefined;
  let recordedMs = Number.NaN;
  if (obj.recorded_at !== undefined) {
    if (typeof obj.recorded_at !== 'string' || !Number.isFinite(Date.parse(obj.recorded_at))) {
      elevate('failed_floor');
      issues.push({
        code: 'failed_floor',
        severity: 'error',
        message: `质检证据的 recorded_at 时间格式无效：${String(obj.recorded_at)}`,
        suggestion: '重新签发含合法 ISO 8601 时间戳的 .onset-qa-receipt.json',
      });
    } else {
      recordedAtStr = obj.recorded_at;
      recordedMs = Date.parse(obj.recorded_at);
    }
  } else {
    recordedAtStr = new Date(fs.statSync(located.path).mtimeMs).toISOString();
    recordedMs = Date.parse(recordedAtStr);
  }
  const ageSeconds = Number.isFinite(recordedMs) ? Math.max(0, goRound((nowMs - recordedMs) / 1000)) : undefined;

  if (!expectedSha) {
    elevate('stale_hash');
    issues.push({
      code: 'stale_hash',
      severity: 'error',
      message: `质检证据缺少 video_sha256 字段，无法绑定当前成品（${located.path}）`,
      suggestion: '使用带交付校验的 review 或 deliver-gate --record 重新签发带 SHA-256 的证据清单',
    });
  } else if (expectedSha !== actualSha) {
    elevate('stale_hash');
    issues.push({
      code: 'stale_hash',
      severity: 'error',
      message: `成品 SHA-256 不匹配：证据锁定 ${expectedSha.slice(0, 12)}…，当前成品为 ${actualSha.slice(0, 12)}…（疑似使用过期草稿证据）`,
      suggestion: '成品已重新生成或被修改，必须对当前 MP4 重新执行复查与质检签发',
    });
  }

  const maxAgeHours = opts.maxAgeHours ?? DefaultDeliverMaxAgeHours;
  if (obj.expires_at !== undefined) {
    const expiresAtMs = typeof obj.expires_at === 'string' ? Date.parse(obj.expires_at) : Number.NaN;
    if (!Number.isFinite(expiresAtMs)) {
      elevate('failed_floor');
      issues.push({
        code: 'failed_floor',
        severity: 'error',
        message: `质检证据的 expires_at 时间格式无效：${String(obj.expires_at)}`,
        suggestion: '重新签发含合法过期时间的 .onset-qa-receipt.json',
      });
    } else if (nowMs > expiresAtMs) {
      elevate('expired');
      issues.push({
        code: 'expired',
        severity: 'error',
        message: `质检证据已超过有效期（expires_at=${String(obj.expires_at)}）`,
        suggestion: '重新复核成品并更新 .onset-qa-receipt.json',
      });
    }
  }
  if (maxAgeHours > 0 && ageSeconds !== undefined && ageSeconds > maxAgeHours * 3600) {
    elevate('expired');
    issues.push({
      code: 'expired',
      severity: 'error',
      message: `质检证据已过期（已过去 ${goRound(ageSeconds / 3600)} 小时，上限 ${maxAgeHours} 小时）`,
      suggestion: '重新复核成品并刷新交付证据时间戳',
    });
  }

  const evidenceList = Array.isArray(obj.evidence) ? (obj.evidence as DeliverEvidenceEntry[]) : [];
  if (located.kind === 'receipt' && evidenceList.length === 0) {
    elevate('missing');
    issues.push({
      code: 'missing',
      severity: 'error',
      message: `交付证据清单不包含任何质检证据记录（${located.path}）`,
      suggestion: '签发 .onset-qa-receipt.json 时必须附带至少一份通过的质检报告（如 review.json）',
    });
  }

  if (obj.ok !== true) {
    elevate('failed_floor');
    const errs = Array.isArray(obj.blocking_errors)
      ? obj.blocking_errors
      : Array.isArray(obj.problems)
        ? obj.problems
        : [];
    issues.push({
      code: 'failed_floor',
      severity: 'error',
      message: `质检证据存在阻断级未通过项：${errs.length > 0 ? errs.map(String).join('；') : '报告 ok=false'}`,
      suggestion: '修复全部阻断项后重新跑通质检并签发新证据',
    });
  }

  for (const ev of evidenceList) {
    if (!ev || typeof ev !== 'object') continue;
    const needsVideoSha = ev.requires_video_sha256 === true || ev.kind === 'video_report';
    if (needsVideoSha && !ev.video_sha256) {
      elevate('stale_hash');
      issues.push({
        code: 'stale_hash',
        severity: 'error',
        message: `子证据 ${ev.name} 为视频质检报告但缺少 video_sha256 绑定`,
        suggestion: `针对当前成品重新运行 ${ev.name} 并签发新证据清单`,
      });
    } else if (ev.video_sha256 && ev.video_sha256 !== actualSha) {
      elevate('stale_hash');
      issues.push({
        code: 'stale_hash',
        severity: 'error',
        message: `子证据 ${ev.name} 的视频哈希与当前成品不匹配`,
        suggestion: `针对当前成品重新运行 ${ev.name} 并更新证据清单`,
      });
    }
    if (ev.recorded_at !== undefined) {
      const evMs = typeof ev.recorded_at === 'string' ? Date.parse(ev.recorded_at) : Number.NaN;
      if (!Number.isFinite(evMs)) {
        elevate('failed_floor');
        issues.push({
          code: 'failed_floor',
          severity: 'error',
          message: `子证据 ${ev.name} 的 recorded_at 时间格式无效`,
          suggestion: `重新生成 ${ev.name} 报告并重新签发证据清单`,
        });
      } else if (maxAgeHours > 0 && nowMs - evMs > maxAgeHours * 3600 * 1000) {
        elevate('expired');
        issues.push({
          code: 'expired',
          severity: 'error',
          message: `子证据 ${ev.name} 自身已超过 ${maxAgeHours} 小时有效期（recorded_at=${ev.recorded_at}）`,
          suggestion: `重新执行 ${ev.name} 复查后再签发新证据清单`,
        });
      }
    }
    if (ev.ok === false) {
      elevate('failed_floor');
      const detail = ev.blocking_errors?.length ? `：${ev.blocking_errors.join('；')}` : '';
      issues.push({
        code: 'failed_floor',
        severity: 'error',
        message: `子证据 ${ev.name} 未通过质量底线${detail}`,
        suggestion: `先修复 ${ev.name} 报错并重新签发证据锁`,
      });
    }
    if (opts.verifyReferencedFiles && ev.path && ev.sha256) {
      if (!fs.existsSync(ev.path)) {
        elevate('missing');
        issues.push({
          code: 'missing',
          severity: 'error',
          message: `引用的子证据文件已缺失：${ev.path}`,
          suggestion: '重新生成缺失的质检报告并签发证据清单',
        });
      } else if (hashFileSha256Sync(ev.path) !== ev.sha256) {
        elevate('stale_hash');
        issues.push({
          code: 'stale_hash',
          severity: 'error',
          message: `引用的子证据文件已被篡改或覆盖：${ev.path}`,
          suggestion: '重新签发 .onset-qa-receipt.json 以锁定最新报告摘要',
        });
      }
    }
  }

  const seamFindings = collectDeliverSeamIssues(obj, evidenceList, opts.strictSeams === true);
  if (seamFindings.issues.length > 0) issues.push(...seamFindings.issues);
  if (seamFindings.blocked) elevate('failed_floor');

  return {
    schema_version: DeliverGateSchemaVersion,
    ok: status === 'passed',
    status,
    video_path: opts.videoPath,
    video_sha256: actualSha,
    ...(expectedSha ? { expected_sha256: expectedSha } : {}),
    receipt_path: located.path,
    receipt_kind: located.kind,
    ...(recordedAtStr ? { recorded_at: recordedAtStr } : {}),
    ...(ageSeconds !== undefined ? { age_seconds: ageSeconds } : {}),
    evidence_checked: located.kind === 'receipt' ? evidenceList.length : 1,
    issues,
  };
}

/** 原子写出 deliver-gate JSON 报告。 */
export function writeDeliverGateReportJSON(report: DeliverGateReport, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}
