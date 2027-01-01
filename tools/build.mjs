// 把 src/app.jsx 預先編譯成 app.js（classic runtime，用全域 React.createElement），
// 瀏覽器不再需要 Babel standalone 即時轉譯。改完 src/app.jsx 後跑 npm run build。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as babel from '@babel/core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'src', 'app.jsx'), 'utf8');
const { code } = babel.transformSync(source, {
  presets: [['@babel/preset-react', { runtime: 'classic' }]],
  filename: 'app.jsx',
  sourceType: 'script',
  compact: false,
});
writeFileSync(
  join(root, 'app.js'),
  '/* 由 tools/build.mjs 從 src/app.jsx 編譯產生，請勿直接修改；改 src/app.jsx 後跑 npm run build。 */\n' + code + '\n',
);
console.log('build ok: src/app.jsx -> app.js (' + code.length + ' bytes)');
