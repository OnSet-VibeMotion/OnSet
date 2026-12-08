import { defineConfig } from 'vitest/config';

// 界面里的纯函数（进度怎么说、过程怎么整理、时间怎么估）与组件（*.test.tsx，在 jsdom 里渲染，不开客户端）写在这里；
// e2e 只测核心流程（docs/dev/desktop-e2e.md）。
export default defineConfig({
  plugins: [
    {
      // 与 build:main 的 --loader:.tmpl=text 和 packages/engine/vitest.config.ts 一致。
      name: 'onset-text-templates',
      transform(code, id) {
        if (id.endsWith('.tmpl')) return { code: `export default ${JSON.stringify(code)};`, map: null };
        return null;
      },
    },
  ],
  test: {
    include: ['src/**/*.test.{ts,tsx,mjs}'],
    setupFiles: ['./vitest.setup.ts'],
  },
});
