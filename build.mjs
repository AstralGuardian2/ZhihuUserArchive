import { build, context } from 'esbuild';
import { readFileSync, mkdirSync } from 'node:fs';

const header = readFileSync('userscript/header.txt', 'utf8').trimEnd();

const options = {
  entryPoints: ['userscript/src/main.js'],
  outfile: 'dist/ZhihuArchive.user.js',
  bundle: true,
  format: 'iife',
  target: 'chrome110',
  charset: 'utf8',
  legalComments: 'none',
  loader: { '.css': 'text' },
  banner: { js: header },
  logLevel: 'info',
};

mkdirSync('dist', { recursive: true });

if (process.argv.includes('--watch')) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('监听源码变更中……（Ctrl+C 退出）');
} else {
  await build(options);
  console.log('已构建 dist/ZhihuArchive.user.js');
}
