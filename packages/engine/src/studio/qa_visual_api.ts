/**
 * Studio Visual QA HTTP API:
 * - GET  /api/projects/:id/qa/summary
 * - POST /api/projects/:id/qa/preflight
 * - GET  /api/projects/:id/qa/artifact?path=<rel>
 * - POST /api/projects/:id/qa/findings/settle
 * - POST /api/projects/:id/qa/revert
 */
import fs from 'node:fs';
import path from 'node:path';
import { ActivityNotFoundError, ActivityPathError, isValidEntryId, rollbackActivity } from '../activity';
import { runArgusSuite } from '../argus';
import { listCheckpoints, restoreCheckpoint } from '../blender/checkpoint';
import {
  type FindingAfterStatus,
  type FindingSettlementState,
  FindingSettlementStates,
  loadFindingsLedger,
  settleFinding,
} from '../sceneqa/findings-ledger';
import {
  DecodeError,
  decodeJSON,
  decodeJSONStrict,
  fieldBool,
  fieldString,
  goMap,
  methodNotAllowed,
  serveFile,
  writeError,
  writeJSON,
} from './http';
import {
  computeFindingsTally,
  findFindingsLedgerRelPath,
  loadLatestPreflight,
  preflightStatusOf,
  type QaPreflightSummary,
  runProjectPreflight,
  savePreflightSummary,
  scanVisualQaProject,
} from './qa_visual_scan';
import { QaPathError, resolveSafeQaArtifact, resolveSafeSubpath } from './qa_visual_types';
import { BusyError } from './sessions';
import type { Server } from './studio';
import type { Project } from './studio_inspect';

export { resolveSafeQaArtifact };

const ValidSettlementStates = new Set<string>(FindingSettlementStates);
const ValidAfterStatuses = new Set<string>(['cured', 'still', 'unverified']);
const CheckpointIdPattern = /^[a-f0-9]{16,64}$/;

function resolveProject(s: Server, projectId: string): Project | Response {
  let project = s.registeredProjects().find((item) => item.id === projectId);
  if (!project && projectId === 'current') {
    try {
      project = s.currentProject();
    } catch {
      project = undefined;
    }
  }
  if (!project) return writeError(404, 'project_not_found', `找不到指定项目：${projectId}`);
  try {
    if (!fs.statSync(project.path).isDirectory()) throw new Error('not dir');
  } catch {
    return writeError(404, 'project_unavailable', '项目目录不存在或不可访问');
  }
  return project;
}

function mapQaError(err: unknown, fallbackCode: string): Response {
  if (err instanceof QaPathError) return writeError(err.status, err.code, err.message);
  if (err instanceof ActivityNotFoundError) return writeError(404, 'activity_not_found', err.message);
  if (err instanceof ActivityPathError) return writeError(403, 'path_outside_project', err.message);
  if (err instanceof DecodeError) return writeError(400, 'invalid_request', err.message);
  if (err instanceof BusyError)
    return writeJSON(409, goMap({ code: 'project_busy', message: err.message, details: [], retryable: true }));
  return writeError(400, fallbackCode, err instanceof Error ? err.message : String(err));
}

function handleSummary(project: Project, request: Request): Response {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  try {
    const preflight = loadLatestPreflight(project.path);
    const scanned = scanVisualQaProject(project.id, project.path);
    return writeJSON(200, goMap({ projectId: project.id, preflight, ...scanned }));
  } catch (err) {
    return mapQaError(err, 'qa_summary_failed');
  }
}

async function handlePreflight(project: Project, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let strict = false;
  let targetRel = '';
  try {
    const body = await decodeJSON(request);
    strict = fieldBool(body, 'strict');
    targetRel = fieldString(body, 'targetDir').trim();
  } catch (err) {
    return mapQaError(err, 'invalid_request');
  }
  try {
    const rootReal = fs.realpathSync(project.path);
    const targetDir = targetRel
      ? resolveSafeSubpath(project.path, targetRel, { allowRoot: true, mustExist: true })
      : rootReal;
    if (!fs.statSync(targetDir).isDirectory())
      return writeError(400, 'invalid_target_dir', 'targetDir 必须是项目内的目录');
    let summary: QaPreflightSummary;
    if (targetDir === rootReal) {
      summary = await runProjectPreflight(rootReal, strict);
      savePreflightSummary(project.path, { ...summary, cached: true });
    } else {
      const report = await runArgusSuite(targetDir, { mode: 'preflight', strict });
      summary = {
        status: preflightStatusOf(report),
        ranAt: new Date().toISOString(),
        cached: false,
        mode: report.mode,
        strict: report.strict,
        pass: report.pass,
        score: report.score,
        elapsedMs: report.elapsedMs,
        checksRun: report.checksRun,
        skippedChecks: report.skippedChecks,
        blockingIssues: report.blockingIssues,
        warnings: report.warnings,
      };
    }
    return writeJSON(200, goMap({ projectId: project.id, preflight: summary }));
  } catch (err) {
    return mapQaError(err, 'preflight_failed');
  }
}

function handleArtifact(project: Project, request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET');
  try {
    const { file, contentType } = resolveSafeQaArtifact(
      project.path,
      new URL(request.url).searchParams.get('path') ?? '',
    );
    return serveFile(request, file, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
  } catch (err) {
    return mapQaError(err, 'artifact_failed');
  }
}

async function handleSettleFinding(s: Server, project: Project, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let body: Record<string, unknown>;
  try {
    body = await decodeJSONStrict(request);
  } catch (err) {
    return mapQaError(err, 'invalid_request');
  }
  const id = fieldString(body, 'id').trim();
  const stateRaw = fieldString(body, 'state').trim();
  const by = fieldString(body, 'by').trim() || 'user';
  const why = fieldString(body, 'why').trim();
  const note = fieldString(body, 'note').trim() || undefined;
  const afterRaw = fieldString(body, 'after').trim();
  const afterVersion = fieldString(body, 'after_version').trim() || undefined;
  const afterWhy = fieldString(body, 'after_why').trim() || undefined;
  const ledgerRaw = fieldString(body, 'ledgerPath').trim();
  if (!id || !why) return writeError(400, 'invalid_request', !id ? '缺少 finding id' : '结算问题必须提供非空理由 why');
  if (!ValidSettlementStates.has(stateRaw)) return writeError(400, 'invalid_state', `无效的结算状态：${stateRaw}`);
  if (afterRaw && !ValidAfterStatuses.has(afterRaw))
    return writeError(400, 'invalid_after', `无效的复验状态：${afterRaw}`);

  let acquired = false;
  try {
    const ledgerRel = ledgerRaw || findFindingsLedgerRelPath(project.path, []);
    if (path.extname(ledgerRel).toLowerCase() !== '.json')
      return writeError(400, 'invalid_ledger_path', 'ledgerPath 必须指向 .json 文件');
    const ledgerAbs = resolveSafeSubpath(project.path, ledgerRel);
    s.acquire(project.path, '更新审片问题账本');
    acquired = true;
    const item = settleFinding(ledgerAbs, {
      id,
      state: stateRaw as FindingSettlementState,
      by,
      why,
      ...(note ? { note } : {}),
      ...(afterRaw ? { after: afterRaw as FindingAfterStatus } : {}),
      ...(afterVersion ? { after_version: afterVersion } : {}),
      ...(afterWhy ? { after_why: afterWhy } : {}),
    });
    const tally = computeFindingsTally(loadFindingsLedger(ledgerAbs));
    return writeJSON(200, goMap({ projectId: project.id, ledgerPath: ledgerRel, item, tally }));
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Finding not found:'))
      return writeError(404, 'finding_not_found', err.message);
    return mapQaError(err, 'finding_settle_failed');
  } finally {
    if (acquired) s.release(project.path);
  }
}

async function handleRevert(s: Server, project: Project, request: Request): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  let entryId = '';
  let checkpointId = '';
  let checkpointTarget = '';
  let workDirRaw = '';
  let force = false;
  let actor = 'user';
  try {
    const body = await decodeJSON(request);
    entryId = fieldString(body, 'entryId').trim();
    checkpointId = fieldString(body, 'checkpointId').trim();
    checkpointTarget = fieldString(body, 'checkpointTarget').trim();
    workDirRaw = fieldString(body, 'workDir').trim();
    force = fieldBool(body, 'force');
    actor = fieldString(body, 'actor').trim() || 'user';
  } catch (err) {
    return mapQaError(err, 'invalid_request');
  }
  if (!entryId && !checkpointId)
    return writeError(400, 'invalid_request', '请提供 entryId 或 checkpointId 以执行原子回滚');
  if (entryId && !isValidEntryId(entryId)) return writeError(400, 'invalid_entry_id', `无效的活动记录 ID：${entryId}`);
  if (checkpointId && !CheckpointIdPattern.test(checkpointId))
    return writeError(400, 'invalid_checkpoint_id', `无效的检查点 ID：${checkpointId}`);

  let acquired = false;
  try {
    const rootReal = fs.realpathSync(project.path);
    const workDir = workDirRaw
      ? resolveSafeSubpath(project.path, workDirRaw, { allowRoot: true, mustExist: true })
      : rootReal;
    let resolvedBlendTarget = '';
    if (checkpointId) {
      const match = listCheckpoints({ workDir }).find(
        (item) =>
          item.id === checkpointId ||
          item.sha256 === checkpointId ||
          (checkpointId.length > 16 && item.sha256.startsWith(checkpointId)),
      );
      if (!match) return writeError(404, 'checkpoint_not_found', `找不到 Blender 检查点：${checkpointId}`);
      resolvedBlendTarget = checkpointTarget ? resolveSafeSubpath(project.path, checkpointTarget) : match.source;
      const targetRealDir = fs.realpathSync(path.dirname(resolvedBlendTarget));
      if (targetRealDir !== workDir && !targetRealDir.startsWith(workDir + path.sep)) {
        throw new QaPathError(403, 'path_outside_project', '检查点恢复目标越出项目工作目录');
      }
    }
    s.acquire(project.path, '视觉质检原子回滚');
    acquired = true;
    const receipts: Record<string, unknown>[] = [];
    if (entryId) {
      const result = rollbackActivity(project.path, entryId, { force, actor });
      if (!result.ok && result.conflict) {
        return writeJSON(
          409,
          goMap({
            code: 'rollback_conflict',
            message: `以下文件在记录后已被外部修改，无法直接撤回：${result.conflictedFiles.join('、')}`,
            ok: false,
            conflict: true,
            kind: 'activity',
            entryId: result.entryId,
            conflictedFiles: result.conflictedFiles,
            details: result.conflictedFiles,
            retryable: false,
          }),
        );
      }
      receipts.push({
        kind: 'activity',
        executed: true,
        entryId: result.entryId,
        restoredFiles: result.restoredFiles ?? [],
        skippedFiles: result.skippedFiles ?? [],
        rollbackEntry: result.rollbackEntry,
      });
    }
    if (checkpointId) {
      const result = restoreCheckpoint(checkpointId, resolvedBlendTarget, { workDir });
      receipts.push({
        kind: 'blender_checkpoint',
        executed: true,
        checkpointId: result.id,
        target: path.relative(rootReal, result.target).split(path.sep).join('/'),
        sha256: result.sha256,
        verified: result.verified,
      });
    }
    return writeJSON(200, goMap({ ok: true, conflict: false, projectId: project.id, receipt: receipts[0], receipts }));
  } catch (err) {
    return mapQaError(err, 'qa_revert_failed');
  } finally {
    if (acquired) s.release(project.path);
  }
}

/** 路由分发：处理 /api/projects/:id/qa/* 路径，其余未知子路径返回 404。 */
export async function projectVisualQaAPI(s: Server, request: Request, rest: string): Promise<Response> {
  const parts = rest.split('/').filter(Boolean);
  if (parts.length < 3 || parts[1] !== 'qa') return writeError(404, 'not_found', 'Studio API 路径不存在');
  const project = resolveProject(s, parts[0]);
  if (project instanceof Response) return project;
  if (parts.length === 3 && parts[2] === 'summary') return handleSummary(project, request);
  if (parts.length === 3 && parts[2] === 'preflight') return handlePreflight(project, request);
  if (parts.length === 3 && parts[2] === 'artifact') return handleArtifact(project, request);
  if (parts.length === 4 && parts[2] === 'findings' && parts[3] === 'settle')
    return handleSettleFinding(s, project, request);
  if (parts.length === 3 && parts[2] === 'revert') return handleRevert(s, project, request);
  return writeError(404, 'not_found', 'Studio API 路径不存在');
}
