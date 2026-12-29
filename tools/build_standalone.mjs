// Собирает mug_thermal_standalone.html: встраивает css/styles.css и js/*.js в index.html.
// Запуск из корня репозитория: node tools/build_standalone.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');

function read(rel) {
  return fs.readFileSync(path.join(dir, rel), 'utf8');
}

const css = read('css/styles.css');
if (/<\/style/i.test(css)) throw new Error('CSS contains </style>');

const linkTag = '  <link rel="stylesheet" href="css/styles.css">';
if (!html.includes(linkTag)) throw new Error('link tag not found');
html = html.replace(linkTag, '  <style>\n' + css + '\n  </style>');

for (const name of ['physics', 'render', 'chart', 'app']) {
  const tag = '  <script src="js/' + name + '.js"></script>';
  if (!html.includes(tag)) throw new Error('script tag not found: ' + name);
  const code = read('js/' + name + '.js');
  if (/<\/script/i.test(code)) throw new Error('JS contains </script: ' + name);
  html = html.replace(tag, '  <script>\n/* ---- js/' + name + '.js ---- */\n' + code + '\n  </script>');
}

const out = path.join(dir, 'mug_thermal_standalone.html');
fs.writeFileSync(out, html, 'utf8');
console.log('written', out, fs.statSync(out).size, 'bytes');
