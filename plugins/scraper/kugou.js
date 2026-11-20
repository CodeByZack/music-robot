#!/usr/bin/env node
// @music-robot
// {
//   "name": "kugou",
//   "kind": "scraper",
//   "protocol": 1,
//   "capabilities": ["metadata"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// 酷狗音乐刮削插件（Node，单文件、零依赖、daemon 模式）。
//
// 歌名 / 歌手 / 专辑 / 时长 / 歌词（KRC 服务）。中文老歌的覆盖率不错。
//
// ## 安全边界（与 netease / itunes / qq 同一套）
//
// 酷狗的搜索同样是**模糊**的：查「老男孩 筷子兄弟」，第一条常常是别人的翻唱或
// 伴奏版。所以歌名硬闸门 + 歌手三态 + 时长，一道都不能省；低于 0.80 就让位给
// 下一个插件。

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 ( Macintosh; Intel Mac OS X 10_15_7 ) music-robot/1.0';
const HIT = 0.80;

function log(m) { try { process.stderr.write('[kugou] ' + m + '\n'); } catch {} }
function respond(o) { process.stdout.write(JSON.stringify(o) + '\n'); }
function err(id, code, message, retryable) {
  return { id: id || '', protocol: 1, action: 'scrape', ok: false,
           error: { code, message, retryable: !!retryable } };
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 网络类异常 → 协议错误码（限流要单报：服务端会给这个插件记冷却，后面不再傻等）。 */
function classifyNetError(e) {
  const msg = String((e && e.message) || e);
  if (/HTTP 429|限流/.test(msg)) return 'RATE_LIMITED';
  if (/超时|timeout|ETIMEDOUT/i.test(msg)) return 'TIMEOUT';
  return 'NETWORK';
}

/**
 * 包一层抗抖：失败后重试一次，仍失败就把异常交给调用方分类。
 *
 * 没有这层的话，一次连接重置会一路冒到最外层的 catch，被报成 INTERNAL
 * 「插件内部错误」—— 日志说插件坏了，实际只是抖了一下（netease 上实测过整批都这样）。
 */
async function resilient(run) {
  try {
    return { ok: true, value: await run() };
  } catch (e) {
    log('首次请求失败，重试一次：' + (e && e.message ? e.message : e));
    await sleep(400);
    try {
      return { ok: true, value: await run() };
    } catch (e2) {
      return { ok: false, error: e2 };
    }
  }
}

function req(url, timeoutMs, asJson) {
  return new Promise((resolve, reject) => {
    const r = https.get(url, {
      headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/', Accept: '*/*' },
      timeout: timeoutMs || 8000,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; if (b.length > 4 * 1024 * 1024) r.destroy(new Error('响应过大')); });
      res.on('end', () => {
        if (!asJson) { resolve(b); return; }
        try { resolve(JSON.parse(b)); } catch (e) { reject(new Error('响应不是 JSON')); }
      });
    });
    r.on('timeout', () => r.destroy(new Error('请求超时')));
    r.on('error', reject);
  });
}

// ───────────────────────── 纯函数 ─────────────────────────

// 二进制下载必须走 Buffer：setEncoding('utf8') 会把 0xFF 这类非法 UTF-8 字节
// 替换掉，再转回字节就永久损坏（qq.js 踩过：JPEG 头 FF D8 FF → D8 FF，封面不显示）。
function getBinary(url, dest, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = String(url).replace(/^http:\/\//, 'https://');
    const req = https.get(u, {
      headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/', Accept: '*/*' },
      timeout: timeoutMs || 8000,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 16 * 1024 * 1024) { req.destroy(new Error('封面过大')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        try { fs.writeFileSync(dest, Buffer.concat(chunks)); resolve(); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

function parseFileName(p) {
  if (typeof p !== 'string' || !p) return null;
  const base = p.split(/[\\/]/).pop() || '';
  const noExt = base.replace(/\.[^.]+$/, '');
  const t = noExt.replace(/^\s*\d{1,3}\s*[.\-_ ]\s*/, '');
  const i = t.search(/[-_—]/);
  if (i <= 0) return null;
  const title = t.slice(0, i).trim();
  const artist = t.slice(i + 1).trim();
  if (!title || !artist) return null;
  return { title, artist };
}

function normalizeTitle(t) {
  return String(t || '').toLowerCase()
    .replace(/[（(【\[][^)）】\]]*[)）】\]]/g, '')
    .replace(/[《》「」\s·・\-—_.,，。!！?？'"“”]/g, '')
    .trim();
}

function titleMatches(c, l) {
  const a = normalizeTitle(c), b = normalizeTitle(l);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function artistClass(c, l) {
  const a = String(c || '').trim().toLowerCase();
  const b = String(l || '').trim().toLowerCase();
  if (!a || !b) return 1;
  if (a === b) return 2;
  const s = a.length <= b.length ? a : b;
  const g = a.length <= b.length ? b : a;
  if (s.length < 2) return 0;
  return g.includes(s) ? 2 : 0;
}

function durationGap(c, l) {
  if (!Number.isFinite(c) || !Number.isFinite(l) || l <= 0) return null;
  return Math.abs(c - l);
}

function confidenceOf(k, gapMs) {
  const g = gapMs === null ? Infinity : gapMs;
  if (k === 2 && g <= 3000) return 0.95;
  if (k === 2) return 0.88;
  if (k === 0) return 0.55;
  if (g <= 2000) return 0.82;
  return 0.55;
}

function rankKey(hit, gap, i) { return [hit ? 0 : 1, gap === null ? 1e9 : gap, i]; }
function compareRank(a, b) { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; }

/** 酷狗的多歌手用 & 连，个别还带分隔符，统一成「 / 」。 */
function singerOf(s) {
  return String(s.SingerName || '').split(/&|、|\//).map((x) => x.trim()).filter(Boolean).join(' / ');
}

function rankCandidates(list, artist, localTitle, localMs) {
  return list.map((s, i) => {
    const k = artistClass(singerOf(s), artist);
    const gap = durationGap(Number(s.Duration) * 1000, localMs);
    const conf = titleMatches(s.SongName, localTitle) ? confidenceOf(k, gap) : 0;
    return { s, i, k, gap, conf };
  }).filter((x) => x.conf > 0).sort((x, y) => compareRank(rankKey(x.k === 2, x.gap, x.i), rankKey(y.k === 2, y.gap, y.i)));
}

/** 酷狗歌词两步：先按 hash 查候选，再按 id+accesskey 下载 LRC（base64）。 */
function decodeLrc(b64) {
  try { return Buffer.from(String(b64), 'base64').toString('utf8'); } catch { return ''; }
}

// ───────────────────────── 联网 ─────────────────────────

async function search(term) {
  const u = 'https://songsearch.kugou.com/song_search_v2?keyword=' + encodeURIComponent(term) +
            '&page=1&pagesize=10&platform=WebFilter&userid=0&clientver=2000';
  const d = await req(u, 8000, true);
  const list = d && d.data && d.data.lists;
  return Array.isArray(list) ? list : [];
}

async function fetchLyric(name, singer, durationMs, hash) {
  const q = name + '-' + singer;
  const u = 'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=' + encodeURIComponent(q) +
            '&duration=' + Math.max(0, Math.round(durationMs || 0)) + '&hash=' + encodeURIComponent(hash || '');
  const d = await req(u, 8000, true);
  const c = d && d.candidates && d.candidates[0];
  if (!c || !c.id || !c.accesskey) return '';
  const dl = 'https://lyrics.kugou.com/download?ver=1&client=pc&id=' + encodeURIComponent(c.id) +
             '&accesskey=' + encodeURIComponent(c.accesskey) + '&fmt=lrc&charset=utf8';
  const r = await req(dl, 8000, true);
  return r && r.content ? decodeLrc(r.content) : '';
}

async function scrape(req) {
  const song = req.song || {};
  const local = parseFileName(song.file_path) || {};
  const title = (local.title || song.title || '').trim();
  const artist = (local.artist || song.artist || '').trim();
  if (!title) return err(req.id, 'BAD_REQUEST', '没有歌名可用（文件名与标签都没解析出歌名）', false);

  // 两次搜索包在一起重试：第一次失败就整段重来，别让抖动变成「插件内部错误」。
  const found = await resilient(async () => {
    let list = await search(artist ? title + ' ' + artist : title);
    if (!list.length && artist) list = await search(title);
    return list;
  });
  if (!found.ok) {
    const why = found.error;
    return err(
      req.id,
      classifyNetError(why),
      '搜索失败：' + String((why && why.message) || why),
      true,
    );
  }
  const list = found.value;
  if (!list.length) {
    log('搜不到：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }

  const best = rankCandidates(list, artist, title, Number(song.duration_ms))[0];
  if (!best || best.conf < HIT) {
    log('未达阈值（' + (best ? best.conf : 'none') + '）：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: best ? best.conf : 0.1 };
  }

  const s = best.s;
  const tags = {};
  if (s.SongName) tags.title = String(s.SongName);
  const sa = singerOf(s);
  if (sa) tags.artist = sa;
  if (s.AlbumName) tags.album = String(s.AlbumName);

  let lyrics = '';
  try {
    await sleep(200);
    lyrics = await fetchLyric(s.SongName, sa, Number(s.Duration) * 1000, s.FileHash);
  } catch (e) { log('歌词失败（忽略）：' + e.message); }

  const out = {
    id: req.id, protocol: 1, action: 'scrape', ok: true,
    confidence: best.conf, source: 'kugou:' + (s.FileHash || ''), tags,
  };
  if (lyrics) out.lyrics = lyrics;

  // 封面：kugou 的搜索项里有 `Image`（带 {size} 占位）。
  // 拿不到就算了 —— 封面是锦上添花，绝不能因为它让整次刮削失败。
  const imgTpl = s.Image ? String(s.Image) : '';
  if (imgTpl) {
    try {
      await sleep(120);
      const dest = require('path').join(req.work_dir, 'cover.jpg');
      await getBinary(imgTpl.replace('{size}', '480'), dest, 8000);
      out.cover = { path: 'cover.jpg', mime: 'image/jpeg' };
    } catch (e) { log('封面失败（忽略）：' + e.message); }
  }
  return out;
}

function selftest() {
  const bad = [];
  const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w); if (a !== b) bad.push(n + '\n    实际 ' + a + '\n    期望 ' + b); };
  eq('解析文件名', parseFileName('/m/老男孩-筷子兄弟.mp3'), { title: '老男孩', artist: '筷子兄弟' });
  eq('无分隔符', parseFileName('/m/nope.mp3'), null);
  eq('歌名相同', titleMatches('老男孩', '老男孩'), true);
  eq('带版本括号', titleMatches('老男孩(DJ版)', '老男孩'), true);
  eq('不相干', titleMatches('小苹果', '老男孩'), false);
  eq('歌手相同', artistClass('筷子兄弟', '筷子兄弟'), 2);
  eq('多歌手拼接', singerOf({ SingerName: 'A&B' }), 'A / B');
  eq('歌手不同', artistClass('周杰伦', '筷子兄弟'), 0);
  eq('置信度', confidenceOf(2, 1000), 0.95);
  eq('不吻合否决', confidenceOf(0, 500), 0.55);
  eq('base64 解码', decodeLrc(Buffer.from('[00:01.00]你好', 'utf8').toString('base64')), '[00:01.00]你好');
  if (bad.length) { for (const f of bad) process.stderr.write('[selftest] ✗ ' + f + '\n'); return 1; }
  process.stdout.write('[selftest] 全部通过\n');
  return 0;
}

if (process.argv.includes('--selftest')) process.exit(selftest());

const readline = require('readline');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let r;
  try { r = JSON.parse(t); } catch (e) { respond(err('', 'BAD_REQUEST', '非法 JSON', false)); return; }
  if (r.action !== 'scrape') { respond(err(r.id, 'BAD_REQUEST', 'kugou 只支持 action=scrape', false)); return; }
  scrape(r).then(respond).catch((e) => {
    log('未捕获：' + (e && e.stack ? e.stack : e));
    respond(err(r.id, 'INTERNAL', '插件内部错误', false));
  });
});
