#!/usr/bin/env node
// @music-robot
// {
//   "name": "qq",
//   "kind": "scraper",
//   "protocol": 1,
//   "capabilities": ["metadata"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// QQ 音乐刮削插件（Node，单文件、零依赖、daemon 模式）。
//
// ## 能拿什么
//
// 歌名 / 歌手 / 专辑 / 时长 / **500×500 封面**（albummid 拼 URL）/ 歌词。
// 中文曲库覆盖面是几个源里最大的之一，正好补 MusicBrainz 的中文短板。
//
// ## ⚠️ 非官方接口
//
// 没有文档、没有 SLA、随时可能改。所以任何一步失败都只降级、不崩进程。
//
// ## 安全边界（与 netease.js / itunes.js 同一套）
//
// 1. **歌名硬闸门**：候选歌名归一化后必须与本地歌名相等或互相包含。
//    实测查「老男孩」第一条返回的是「想知道你那里的天气」—— 不相干的歌也能排在
//    前面，所以这一道绝不能省。
// 2. **歌手三态**：2 吻合 / 1 无法比较 / 0 明确不吻合。0 一票否决，不管时长多近。
// 3. confidence < 0.80 → 服务端当未命中，回落下一个插件。

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 ( Macintosh; Intel Mac OS X 10_15_7 ) music-robot/1.0';
const HIT = 0.80;

function log(m) { try { process.stderr.write('[qq] ' + m + '\n'); } catch {} }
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

function get(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Accept: '*/*' },
      timeout: timeoutMs || 8000,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; if (b.length > 4 * 1024 * 1024) req.destroy(new Error('响应过大')); });
      res.on('end', () => resolve(b));
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

function getJson(url, timeoutMs) {
  return get(url, timeoutMs).then((t) => {
    // QQ 有些接口返回 JSONP 外壳，剥掉 callback(...) 
    const s = t.trim().replace(/^[A-Za-z_$][\w$]*\(/, '').replace(/\);?\s*$/, '');
    return JSON.parse(s);
  });
}

// 二进制下载**必须走 Buffer**：`get()` 里 setEncoding('utf8') 会把 0xFF 这类
// 非法 UTF-8 字节替换成 U+FFFD，再用 Buffer.from(str, 'binary') 转回去就永久丢了 ——
// JPEG 的 FF D8 FF 会变成 D8 FF，封面于是少了开头一个字节，
// 服务端嗅探不出 MIME（application/octet-stream），浏览器直接不渲染。
// 2026-11-03 用户反馈「刮削成功但封面不显示」，根因就是这里。
function getBinary(url, dest, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Accept: '*/*' },
      timeout: timeoutMs || 8000,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode));
        return;
      }
      // 关键：**不设 encoding**，收到的就是 Buffer
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 16 * 1024 * 1024) { req.destroy(new Error('封面过大')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        try {
          fs.writeFileSync(dest, Buffer.concat(chunks));
          resolve();
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

// ───────────────────────── 纯函数 ─────────────────────────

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

/** 三态入参：2 吻合 / 1 无法比较 / 0 明确不吻合。0 一票否决。 */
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

/** 歌手字段在 QQ 里是数组：把它们拼起来（多歌手用 / 连）。 */
function singersOf(song) {
  const arr = song.singer || song.singers || [];
  return arr.map((s) => s && s.name).filter(Boolean).join(' / ');
}

function rankCandidates(list, artist, localTitle, localMs) {
  return list.map((s, i) => {
    const ca = singersOf(s);
    const k = artistClass(ca, artist);
    const gap = durationGap(Number(s.interval) * 1000, localMs);
    const conf = titleMatches(s.songname, localTitle) ? confidenceOf(k, gap) : 0;
    return { s, i, k, gap, conf };
  }).filter((x) => x.conf > 0).sort((x, y) => compareRank(rankKey(x.k === 2, x.gap, x.i), rankKey(y.k === 2, y.gap, y.i)));
}

// ───────────────────────── 联网 ─────────────────────────

async function search(term) {
  const u = 'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(term) +
            '&format=json&n=10&p=1&cr=1&t=0';
  const d = await getJson(u);
  const list = d && d.data && d.data.song && d.data.song.list;
  return Array.isArray(list) ? list : [];
}

async function fetchLyric(songmid) {
  const u = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + encodeURIComponent(songmid) +
            '&format=json&nobase64=1&g_tk=5381';
  const d = await getJson(u);
  const text = d && d.lyric ? String(d.lyric) : '';
  // 纯音乐常见「此歌曲为没有填词的纯音乐」
  if (!text || /纯音乐|没有填词/.test(text)) return '';
  return text;
}

function coverUrl(albummid, size) {
  if (!albummid) return '';
  return 'https://y.gtimg.cn/music/photo_new/T002R' + (size || 500) + 'x' + (size || 500) + 'M000' + albummid + '.jpg';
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
  if (s.songname) tags.title = String(s.songname);
  const sa = singersOf(s);
  if (sa) tags.artist = sa;
  if (s.albumname) tags.album = String(s.albumname);
  if (Number.isFinite(Number(s.interval)) && Number(s.interval) > 0) {
    // QQ 不给年份，只有时长；这里不猜。
  }

  let cover = null;
  const cu = coverUrl(s.albummid, 500);
  if (cu) {
    try {
      const rel = 'cover.jpg';
      await getBinary(cu, path.join(req.work_dir, rel), 10000);
      cover = { path: rel, mime: 'image/jpeg' };
    } catch (e) { log('封面失败（忽略）：' + e.message); }
  }

  let lyrics = '';
  try {
    await sleep(200);
    lyrics = await fetchLyric(s.songmid);
  } catch (e) { log('歌词失败（忽略）：' + e.message); }

  const out = {
    id: req.id, protocol: 1, action: 'scrape', ok: true,
    confidence: best.conf, source: 'qq:' + s.songmid, tags,
  };
  if (cover) out.cover = cover;
  if (lyrics) out.lyrics = lyrics;
  return out;
}

function selftest() {
  const bad = [];
  const eq = (n, g, w) => { const a = JSON.stringify(g), b = JSON.stringify(w); if (a !== b) bad.push(n + '\n    实际 ' + a + '\n    期望 ' + b); };
  eq('解析文件名', parseFileName('/m/老男孩-筷子兄弟.mp3'), { title: '老男孩', artist: '筷子兄弟' });
  eq('无分隔符', parseFileName('/m/nope.mp3'), null);
  eq('歌名相同', titleMatches('老男孩', '老男孩'), true);
  eq('带版本括号', titleMatches('老男孩 (Live)', '老男孩'), true);
  eq('不相干的歌', titleMatches('想知道你那里的天气', '老男孩'), false);
  eq('歌手相同', artistClass('筷子兄弟', '筷子兄弟'), 2);
  eq('歌手不同', artistClass('周杰伦', '筷子兄弟'), 0);
  eq('置信度 95', confidenceOf(2, 1000), 0.95);
  eq('明确不吻合一律 0.55', confidenceOf(0, 500), 0.55);
  eq('封面 URL', coverUrl('003LhQJi2huWbW', 500), 'https://y.gtimg.cn/music/photo_new/T002R500x500M000003LhQJi2huWbW.jpg');
  if (confidenceOf(0, 500) >= HIT) bad.push('歌手明确不吻合不能过阈值');
  if (bad.length) { for (const f of bad) process.stderr.write('[selftest] ✗ ' + f + '\n'); return 1; }
  process.stdout.write('[selftest] 全部通过\n');
  return 0;
}

if (process.argv.includes('--selftest')) process.exit(selftest());

const readline = require('readline');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const t = line.trim();
  if (!t) return;
  let req;
  try { req = JSON.parse(t); } catch (e) { respond(err('', 'BAD_REQUEST', '非法 JSON：' + e.message, false)); return; }
  if (req.action !== 'scrape') { respond(err(req.id, 'BAD_REQUEST', 'qq 只支持 action=scrape', false)); return; }
  scrape(req).then(respond).catch((e) => {
    log('未捕获：' + (e && e.stack ? e.stack : e));
    respond(err(req.id, 'INTERNAL', '插件内部错误', false));
  });
});
