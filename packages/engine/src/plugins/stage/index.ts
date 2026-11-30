/**
 * 内置插件「共享舞台与多机位」（stage）：
 * - 登记镜头扩展块 `stage`（order: 5，解码 scene.json.stage、生成提示词段、输入校验与舞台/交接状态指纹）
 * - 登记操作 `stage_promote`、`stage_validate`、`stage_state_extract`（不进 CompactCoreOps，走 tool_search/tool_call）
 * - 随资产下发 `assets/plugins/stage/sections/stage-guide.md`，仅在项目存在 `production/stage-plan.json` 时按需注入编排提示词
 */
import type { BuiltinPlugin } from '../../plugin/types';
import { stageBlock } from './block';
import { stageOps } from './ops';

export {
  type StageActorOverride,
  type StageCameraTransition,
  type StageSceneConfig,
  stageBlock,
  stageFingerprintParts,
  stagePromptSection,
  stageToJSON,
  stageType,
  validateStageBlock,
  verifyStageInputs,
} from './block';

export const stagePlugin: BuiltinPlugin = {
  id: 'stage',
  apply(ctx) {
    stageOps(ctx);
    ctx.sceneBlock(stageBlock);
  },
};
