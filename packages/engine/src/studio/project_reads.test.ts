import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runProjectRead } from './project_reads';
import { newServer, type Server } from './studio';

const roots: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.shutdown();
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true });
});

describe('Studio project reads', () => {
  it('keeps a queued read scoped to the selected project and rejects a late request', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'onset-project-read-'));
    roots.push(root);
    const configPath = path.join(root, 'projects.json');
    const projects = ['first', 'second'].map((id) => {
      const folder = path.join(root, id);
      const dir = path.join(folder, 'scenes', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify({ id, duration_seconds: 1, output: id + '.mp4' }));
      return { id, path: folder, name: id };
    });
    fs.writeFileSync(configPath, JSON.stringify({ schema: 1, projects }));
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = newServer({
      configPath,
      readProject: async (input) => {
        await wait;
        return runProjectRead(input);
      },
    });
    servers.push(server);
    const toggle = (id: string) =>
      server.handle(
        new Request('onset://app/api/workspaces/switch', {
          method: 'POST',
          body: JSON.stringify({ project_id: id }),
        }),
      );
    const fetchScenes = (id: string) =>
      server.handle(
        new Request('onset://app/api/scenes', {
          headers: { 'x-onset-project-id': id },
        }),
      );
    expect((await toggle('first')).status).toBe(200);
    const pending = fetchScenes('first');
    expect((await toggle('second')).status).toBe(200);
    expect((await fetchScenes('first')).status).toBe(409);
    release();
    const first = (await (await pending).json()) as { scenes: { id: string }[] };
    const second = (await (await fetchScenes('second')).json()) as typeof first;
    expect(first.scenes.map((scene) => scene.id)).toEqual(['first']);
    expect(second.scenes.map((scene) => scene.id)).toEqual(['second']);
  });
});
