#!/usr/bin/env node
// 用本机 Chrome 的无头模式给原型每一屏截图（不需要装 Playwright / 浏览器内核）。
// 通过 DevTools Protocol 固定 390×844 视口与 2x 像素密度。
//
//   node docs/mobile-prototype/render-shots.mjs
//   CHROME_BIN="/Applications/Chromium.app/Contents/MacOS/Chromium" node ...
//
// 产物：docs/mobile-prototype/shots/<序号>-<名字>.png（780×1688）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const chrome = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const shotsDir = path.join(here, 'shots');

const ROUTES = [
  ['01-connect', '/connect'],
  ['02-home', '/home'],
  ['03-library', '/library'],
  ['04-albums', '/library?tab=albums'],
  ['05-artists', '/library?tab=artists'],
  ['06-album', '/album/ningan'],
  ['07-artist', '/artist/zly'],
  ['08-search', '/search'],
  ['09-search-results', '/search?q=' + encodeURIComponent('张靓颖')],
  ['10-player', '/player'],
  ['11-lyrics', '/player?lyrics=1'],
  ['12-queue', '/queue'],
  ['13-playlists', '/playlists'],
  ['14-playlist', '/playlist/p1'],
  ['15-favorites', '/collection?tab=favorites'],
  ['16-history', '/collection?tab=history'],
  ['17-me', '/me'],
  ['18-empty', '/library?state=empty'],
  ['19-error', '/library?state=error'],
];

if (!fs.existsSync(chrome)) {
  console.error('找不到 Chrome：' + chrome + '\n用 CHROME_BIN=... 指定一个 Chromium 内核的浏览器。');
  process.exit(1);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(port, route, method) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(new Error(route + ' 返回非 JSON：' + body.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

fs.mkdirSync(shotsDir, { recursive: true });
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'mr-proto-chrome-'));

const proc = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--allow-file-access-from-files',
  '--remote-debugging-port=0',
  '--user-data-dir=' + profile,
], { stdio: ['ignore', 'ignore', 'pipe'] });

const wsBrowser = await new Promise((resolve, reject) => {
  let buf = '';
  const timer = setTimeout(() => reject(new Error('等 Chrome 的 DevTools 地址超时')), 20000);
  proc.stderr.on('data', (d) => {
    buf += d.toString();
    const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) { clearTimeout(timer); resolve(m[1]); }
  });
  proc.on('exit', (code) => reject(new Error('Chrome 提前退出：' + code)));
});
const port = Number(new URL(wsBrowser).port);

const target = await httpJson(port, '/json/new?about:blank', 'PUT');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', () => reject(new Error('连不上页面 WebSocket')));
});

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
});
function send(method, params) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params: params || {} }));
  });
}

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

const indexUrl = pathToFileURL(path.join(here, 'index.html')).href;

for (const [name, route] of ROUTES) {
  await send('Page.navigate', { url: indexUrl + '?shot=1#' + route });
  await wait(500);
  try {
    await send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => 1)', awaitPromise: true });
  } catch (e) { /* 字体加载不是硬条件 */ }
  await wait(250);
  const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const out = path.join(shotsDir, name + '.png');
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log(name.padEnd(20) + ' → shots/' + name + '.png');
}

ws.close();
proc.kill('SIGTERM');
await new Promise((resolve) => {
  const timer = setTimeout(resolve, 3000);
  proc.on('exit', () => { clearTimeout(timer); resolve(); });
});
try {
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch (e) {
  console.warn('临时 Chrome 配置目录没清掉（无害）：' + profile);
}
console.log('\n完成：' + ROUTES.length + ' 张，输出目录 ' + shotsDir);
