/**
 * 渲染闸门守卫（scene_run / scene_run_all）：
 * - 分镜审核硬闸门仅在客户端会话（ONSET_STUDIO_INBOX 存在）里生效；
 * - 单镜打样闸门（pilot_gate）在纯 CLI 模式下允许 --skip-pilot-gate 显式跳过，
 *   但在客户端托管会话内一律拒绝 --skip-pilot-gate，保持安全边界不被绕过。
 */
import * as scene from '@onset/engine/scene';
import { assertPilotGateUnlocked, assertStoryboardGateUnlocked } from '@onset/engine/studio';
import * as studioview from '@onset/engine/studioview';

export function isStudioSession(env: Record<string, string | undefined>): boolean {
  return (env[studioview.ViewInboxEnv] ?? '') !== '';
}

export function assertSingleSceneGates(sceneDir: string, env: Record<string, string | undefined>): void {
  if (!isStudioSession(env)) return;
  const gateRoot = scene.findProjectRoot(sceneDir);
  if (gateRoot) assertStoryboardGateUnlocked(gateRoot, false);
}

export function assertBatchSceneGates(
  scenes: readonly scene.Scene[],
  onlyCount: number,
  skipPilotGate: boolean,
  env: Record<string, string | undefined>,
  invocation?: 'cli' | 'worker',
): void {
  const inStudio = isStudioSession(env);
  if (skipPilotGate && inStudio) {
    throw new Error(
      '当前处于客户端托管会话（ONSET_STUDIO_INBOX 已设置），不能使用 --skip-pilot-gate 绕过单镜打样闸门；请先渲染代表镜并由用户通过 studio_confirm 或界面确认按钮放行',
    );
  }
  const batchProjectRoot = scenes.length ? scene.findProjectRoot(scenes[0].directory) : '';
  if (!batchProjectRoot) return;
  // 分镜审核硬闸门（仅客户端会话）：全量渲染要确认且确认后未再改；only_scenes 返修确认过一次即放行。
  if (inStudio) assertStoryboardGateUnlocked(batchProjectRoot, onlyCount === 0);
  if (inStudio || !skipPilotGate) {
    assertPilotGateUnlocked(
      batchProjectRoot,
      scenes.map((s) => s.id),
      { cliMode: !inStudio, allowSkipPilotHint: invocation === 'cli' && !inStudio },
    );
  }
}
