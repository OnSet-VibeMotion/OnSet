import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MissingGitBash =
  '没有找到 Git for Windows 的 Bash。请安装 Git for Windows，或将其 cmd 目录加入 PATH，再重开客户端。';

function fileExists(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function registryRoots(env: NodeJS.ProcessEnv): string[] {
  const windows = env.SystemRoot || env.WINDIR;
  if (!windows) return [];
  const reg = path.join(windows, 'System32', 'reg.exe');
  return [
    'HKCU\\Software\\GitForWindows',
    'HKLM\\Software\\GitForWindows',
    'HKLM\\Software\\WOW6432Node\\GitForWindows',
  ].flatMap((key) => {
    try {
      const output = execFileSync(reg, ['query', key, '/v', 'InstallPath'], {
        timeout: 1000,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const root = /^\s*InstallPath\s+REG_SZ\s+(.+)$/im.exec(output)?.[1].trim();
      return root ? [root] : [];
    } catch {
      return [];
    }
  });
}

/** 只接受同一 Git for Windows 安装目录下的 Bash 与 git.exe，避开系统 PATH 中的 WSL 启动器。 */
export function windowsGitBash(env: NodeJS.ProcessEnv = process.env): string {
  const search = (env.PATH ?? env.Path ?? '').split(';').map((entry) => entry.trim().replace(/^"|"$/g, ''));
  const roots = search.flatMap((entry) => (entry ? [entry, path.dirname(entry)] : []));
  const standard = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)']].flatMap((base) =>
    base ? [path.join(base, 'Git')] : [],
  );
  const find = (candidates: string[]) => {
    for (const root of new Set(candidates)) {
      if (!path.isAbsolute(root) || !fileExists(path.join(root, 'cmd', 'git.exe'))) continue;
      const bash = path.join(root, 'bin', 'bash.exe');
      if (fileExists(bash)) return bash;
    }
    return '';
  };
  return find([...roots, ...standard]) || find(registryRoots(env));
}
