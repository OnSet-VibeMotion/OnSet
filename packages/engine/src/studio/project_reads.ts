import { treeAPI } from './api_ui';
import { scenesAPI } from './features';
import { notFound, writeError } from './http';
import { memoryAPI } from './memory';
import { memoryRecallAPI } from './memory_recall';
import { readProgressResponse } from './progress';
import type { Project } from './studio_inspect';
import { projectsAPI } from './studio_projects_api';
import { stateAPI } from './studio_review_api';

export const ProjectReadPaths = [
  '/api/projects',
  '/api/state',
  '/api/scenes',
  '/api/tree',
  '/api/progress',
  '/api/memory',
  '/api/memory/recall',
] as const;

export interface ProjectRead {
  url: string;
  project?: Project;
  projectError?: string;
  projects?: Project[];
  current?: string;
  lastParent?: string;
  busy?: Record<string, string>;
}

export interface ProjectReadResult {
  status: number;
  headers: [string, string][];
  body: string;
}

/** 供客户端 Worker 使用。项目登记与正在运行的任务由主进程提供，磁盘数据仍用 Studio 的同一个读实现。 */
export async function runProjectRead(input: ProjectRead): Promise<ProjectReadResult> {
  const request = new Request(input.url);
  const project = input.project;
  const noProject = () => writeError(404, 'no_project', input.projectError ?? '尚未打开项目');
  const host = {
    projectOr404: () => project ?? noProject(),
    registeredProjects: () => input.projects ?? [],
  };
  let response: Response;
  switch (new URL(input.url).pathname) {
    case '/api/projects':
      response = projectsAPI({
        projects: host.registeredProjects,
        currentId: () => input.current ?? '',
        lastParent: () => input.lastParent ?? '',
        server: { busyHolder: (root) => input.busy?.[root] ?? '' },
      });
      break;
    case '/api/state':
      response = stateAPI(host);
      break;
    case '/api/scenes':
      response = scenesAPI(host);
      break;
    case '/api/tree':
      response = treeAPI(host, request);
      break;
    case '/api/progress':
      response = project ? readProgressResponse(project.path) : noProject();
      break;
    case '/api/memory':
      response = memoryAPI(host, request);
      break;
    case '/api/memory/recall':
      response = memoryRecallAPI(host, request);
      break;
    default:
      response = notFound();
  }
  return { status: response.status, headers: [...response.headers], body: await response.text() };
}
