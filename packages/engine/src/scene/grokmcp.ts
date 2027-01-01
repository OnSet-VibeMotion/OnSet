import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from '../fsutil';
import { GrokMcpFile, grokMcpToml, isOursGrokMcp, type McpServer } from '../tools';

/**
 * grok 无头模式没有 --mcp-config，从工作目录的 .grok/config.toml 读 MCP。
 * 渲染期间在镜头目录放一份 onset 工具服务，渲染完按原文删掉。别人的配置不覆盖。
 */
/** `.grok` 或 `.grok/skills` 是符号链接时拒绝，避免技能挂载写到镜头目录外面。 */
export function assertGrokProjectDir(sceneDir: string): void {
  for (const rel of ['.grok', path.join('.grok', 'skills')]) {
    const target = path.join(sceneDir, rel);
    if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`${rel} 不能是符号链接：${target}`);
    }
  }
}

export function stageGrokMcp(sceneDir: string, server: McpServer): () => void {
  const file = path.join(sceneDir, GrokMcpFile);
  const dir = path.dirname(file);
  assertGrokProjectDir(sceneDir);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(`${GrokMcpFile} 不能是符号链接：${file}`);
  let existing: string | null = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing !== null && !isOursGrokMcp(existing, server.name))
    throw new Error(`镜头目录里已有 ${GrokMcpFile}，Grok 渲染要在这里放 onset 工具服务的配置；请先挪走它：${file}`);
  const createdDir = !fs.existsSync(dir);
  const content = grokMcpToml(server);
  atomicWrite(file, content, 0o600);
  return () => {
    try {
      if (fs.readFileSync(file, 'utf8') === content) fs.rmSync(file, { force: true });
      if (createdDir) fs.rmdirSync(dir);
    } catch {
      // 已经不在了或目录非空。
    }
  };
}
