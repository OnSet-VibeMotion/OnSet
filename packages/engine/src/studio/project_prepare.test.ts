import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProjectPreparation } from './project_prepare';
import { runProjectRead } from './project_reads';
import { newServer } from './studio';
import type { Project } from './studio_inspect';
import { setEnv, tempDir } from './testsupport';

function fixture() {
  const root = fs.realpathSync(tempDir());
  setEnv('HOME', root);
  const previous = path.join(root, 'existing');
  fs.mkdirSync(previous);
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let stage!: string;
  let ready!: () => void;
  const entered = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const server = newServer({
    configPath: path.join(root, 'registry.json'),
    readProject: runProjectRead,
    prepareProject: async ({ options }: ProjectPreparation) => {
      stage = path.dirname(options.target);
      ready();
      await paused;
      fs.mkdirSync(options.target);
      fs.writeFileSync(path.join(options.target, 'frame.md'), 'prepared');
      return { ok: true };
    },
  });
  const request = (route: string, body: object, signal?: AbortSignal) =>
    server.handle(new Request('onset://app/api/' + route, { method: 'POST', body: JSON.stringify(body), signal }));
  return {
    root,
    previous,
    release,
    entered,
    server,
    request,
    create: (signal?: AbortSignal) => request('projects/create', { parent: root, name: '新项目' }, signal),
    stage: () => stage,
  };
}

describe('Studio project preparation', () => {
  it('registers a newly created project under the same directory identity when reopened', async () => {
    const test = fixture();
    try {
      test.release();
      const created = await test.create();
      expect(created.status).toBe(201);
      const { project } = (await created.json()) as { project: Project };
      const directory = path.join(test.root, '新项目');
      expect(project.path).toBe(fs.realpathSync(directory));
      const opened = await test.request('projects/open', { path: directory });
      expect(opened.status).toBe(200);
      const { project: reopened } = (await opened.json()) as { project: Project };
      expect(reopened.id).toBe(project.id);
      expect(test.server.registeredProjects()).toHaveLength(1);
    } finally {
      test.server.shutdown();
    }
  });

  it('keeps health and existing project opens independent of an in-flight create', async () => {
    const test = fixture();
    const pending = test.create();
    try {
      await test.entered;
      expect((await test.create()).status).toBe(409);
      expect((await test.server.handle(new Request('onset://app/api/health'))).status).toBe(200);
      expect((await test.request('projects/open', { path: test.previous })).status).toBe(200);
      test.release();
      expect((await pending).status).toBe(201);
      expect(test.server.currentProject().path).toBe(test.previous);
      expect(test.server.registeredProjects()).toHaveLength(2);
    } finally {
      test.release();
      await pending;
      await expect.poll(() => fs.existsSync(test.stage())).toBe(false);
      test.server.shutdown();
    }
  });

  it('never publishes an aborted preparation or replaces a target created while preparing', async () => {
    const cancelled = fixture();
    const controller = new AbortController();
    const pending = cancelled.create(controller.signal);
    try {
      await cancelled.entered;
      controller.abort();
      expect((await pending).status).toBe(499);
      expect((await cancelled.create()).status).toBe(409);
      cancelled.release();
      await expect.poll(() => fs.existsSync(cancelled.stage())).toBe(false);
      expect(fs.existsSync(path.join(cancelled.root, '新项目'))).toBe(false);
      expect(cancelled.server.registeredProjects()).toEqual([]);
    } finally {
      cancelled.release();
      cancelled.server.shutdown();
    }
    const collided = fixture();
    const creating = collided.create();
    try {
      await collided.entered;
      const target = path.join(collided.root, '新项目');
      fs.mkdirSync(target);
      fs.writeFileSync(path.join(target, 'keep.txt'), 'user file');
      collided.release();
      expect((await creating).status).toBe(409);
      expect(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8')).toBe('user file');
      await expect.poll(() => fs.existsSync(collided.stage())).toBe(false);
    } finally {
      collided.release();
      collided.server.shutdown();
    }
  });
});
