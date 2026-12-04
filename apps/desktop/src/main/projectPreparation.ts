import path from 'node:path';
import { start } from '@onset/engine/procgroup';
import type { PreparationResult, ProjectPreparation, SkillInstaller } from '@onset/engine/studio';
import { nodeCommand } from '@onset/engine/toolpath';

const unavailable: PreparationResult = {
  ok: false,
  status: 503,
  code: 'project_create_unavailable',
  message: '项目文件准备进程不可用，请稍后重试',
};

/** 文件复制可能在原生文件系统调用中退出。单独进程隔离这类故障与待清理的目录。 */
export class ProjectPreparationWorker {
  private preparing = false;
  private readonly skills = new Set<string>();
  private readonly shutdown = new AbortController();

  run = async (prepare: ProjectPreparation, signal: AbortSignal): Promise<PreparationResult> => {
    if (this.preparing || this.shutdown.signal.aborted) return unavailable;
    this.preparing = true;
    let result = unavailable;
    try {
      await this.execute({ prepare }, signal, (reply) => {
        if (reply.result) result = reply.result;
      });
      return result;
    } catch {
      return unavailable;
    } finally {
      this.preparing = false;
    }
  };

  installSkills: SkillInstaller = async (signal, directory, report) => {
    if (process.env.ONSET_STUDIO_SKIP_SKILL_INSTALL === '1') return;
    if (this.shutdown.signal.aborted || this.skills.has(directory) || this.skills.size >= 2)
      throw new Error('后台正在安装项目技能，请稍后重试');
    this.skills.add(directory);
    let done = false;
    let detail = '项目技能准备进程已退出，请稍后重试';
    try {
      await this.execute({ skills: directory }, signal, (reply) => {
        if (reply.progress && !signal.aborted) report(reply.progress);
        if (reply.error) detail = reply.error;
        if (reply.done) done = true;
      });
      if (!done) throw new Error(detail);
    } finally {
      this.skills.delete(directory);
    }
  };

  private async execute(
    input: { prepare: ProjectPreparation } | { skills: string },
    signal: AbortSignal,
    receive: (reply: PreparationReply) => void,
  ): Promise<void> {
    const bounded = AbortSignal.any([signal, this.shutdown.signal]);
    bounded.throwIfAborted();
    const command = nodeCommand(path.join(__dirname, 'projectReadWorker.js'), []);
    const started = await start(command.file, command.args, {
      env: { ...process.env, ...command.env },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      signal: bounded,
    });
    const child = started.child;
    child.on('message', receive);
    child.send(input, (error) => {
      if (error) child.kill();
    });
    await started.wait();
    bounded.throwIfAborted();
  }

  close(): void {
    this.shutdown.abort();
  }
}

interface PreparationReply {
  result?: PreparationResult;
  done?: boolean;
  error?: string;
  progress?: Parameters<Parameters<SkillInstaller>[2]>[0];
}
