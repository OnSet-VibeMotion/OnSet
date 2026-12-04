import { isUnsafe } from '@onset/engine/envutil';
import { renderPropagation, reviewPropagation } from '@onset/engine/studio';
import { str, strs } from './ops/common';
import { defineOp, ParamError } from './ops/op';

defineOp({
  name: 'memory_propagate',
  cli: ['memory', 'propagate'],
  summary: '为所选正式镜头渲染经验推广候选',
  description: '使用项目的正常记忆召回与渲染验收，在隔离目录生成候选。经验名留空时重新生成已有批次的指定镜头。',
  examples: [
    'memory_propagate({"id":"prop-550e8400-e29b-41d4-a716-446655440000","name":"reads-title","scenes":["scene-002"]})',
  ],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '推广任务编号', required: true },
    name: { type: 'string', description: '经验名（重试留空）' },
    digest: { type: 'string', description: '用户选镜时确认的规则摘要' },
    scenes: { type: 'strings', description: '用户明确选择的正式镜头编号', required: true },
    task: { type: 'string', description: '客户端写任务编号' },
  },
  async run(params, ctx) {
    const batch = await renderPropagation(process.cwd(), {
      id: str(params.id),
      name: str(params.name),
      scenes: strs(params.scenes),
      expectedRule: str(params.digest),
      task: str(params.task),
      unsafe: isUnsafe(ctx.unsafe),
      output: ctx.out,
      signal: ctx.signal,
    });
    return { data: { id: batch.id } };
  },
});

defineOp({
  name: 'memory_propagation_review',
  cli: ['memory', 'propagation-review'],
  summary: '采用推广候选或保留原镜头',
  description: '按用户逐镜头选定的决定处理推广候选，采用前复验正式镜头和候选。',
  examples: [
    'memory_propagation_review({"id":"prop-550e8400-e29b-41d4-a716-446655440000","scenes":["scene-002"],"versions":["1"],"decision":"adopt"})',
  ],
  scopes: ['cli'],
  params: {
    id: { type: 'string', description: '推广任务编号', required: true },
    scenes: { type: 'strings', description: '用户明确选择的正式镜头编号', required: true },
    versions: { type: 'strings', description: '与镜头同序的候选版本号', required: true },
    decision: { type: 'string', description: 'adopt 采用新版，reject 保留原版', required: true },
  },
  run(params, ctx) {
    const decision = str(params.decision);
    if (decision !== 'adopt' && decision !== 'reject') throw new ParamError('请选择采用新版或保留原版');
    const batch = reviewPropagation(
      process.cwd(),
      str(params.id),
      strs(params.scenes),
      strs(params.versions),
      decision,
      ctx.signal,
    );
    return { data: { id: batch.id } };
  },
});
