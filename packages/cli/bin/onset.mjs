#!/usr/bin/env node
/**
 * onset 官方 CLI 可执行入口（npm bin / npm run onset）。
 * 转发给已构建的 packages/cli/dist/onset.cjs；尚未构建时提示先构建。
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fs.realpathSync(fileURLToPath(import.meta.url));
const dir = path.dirname(entry);
const bundle = path.resolve(dir, '..', 'dist', 'onset.cjs');

if (!fs.existsSync(bundle)) {
  process.stderr.write(
    `找不到已构建的 onset CLI：${bundle}\n请先在仓库根目录运行：npm run build -w @onset-vibemotion/cli\n`,
  );
  process.exit(1);
}

const require = createRequire(entry);
require(bundle);
