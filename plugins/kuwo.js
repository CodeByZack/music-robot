#!/usr/bin/env node
// @music-robot
// {
//   "name": "kuwo",
//   "kind": "scraper",
//   "protocol": 1,
//   "capabilities": ["metadata"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// 酷我音乐刮削插件（Node，单文件、零依赖、daemon 模式）。
//
// 歌名 / 歌手 / 专辑 / 时长 / 歌词。
//
// ## ⚠️ 它用的接口返回的不是 JSON
//
// 老接口 search.kuwo.cn/r.s 返回的是 **JS 对象字面量**：单引号字符串、
// True/False/None。新版 kuwo.cn/api/www 需要 csrf token（实测不带就回
// 「The request is illegal!」），而这个老接口不用。
//
// 所以这里做了受限的转换再 JSON.parse：失败就当作未命中，**绝不 eval** ——
// 拿远端返回的文本去 eval 等于把执行权交给对方。
//
// ## 安全边界（与其它插件同一套）
//
// 歌名硬闸门 + 歌手三态 + 时长；低于 0.80 就回落下一个插件。
// 实测查「老男孩 筷子兄弟」，第一条是「小苹果(恰恰版伴奏)」—— 模糊搜索的典型噪声。

'use strict';

const https = require('https');
const HIT = 0.80;

function log(m) { try { process.stderr.write('[kuwo] ' + m + '\n'); } catch {} }
function respond(o) { process.stdout.write(JSON.stringify(o) + '\n'); }
function err(id, code, message, retryable) {
  return { id: id || '', protocol: 1, action: 'scrape', ok: false,
           error: { code, message, retryable: !!retryable } };
}

function req(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const r = https.get(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 ( Macintosh ) music-robot/1.0', Referer: 'https://www.kuwo.cn/', Accept: '*/*' },
      timeout: timeoutMs || 8000,
    }, (res) => {
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { b += c; if (b.length > 4 * 1024 * 1024) r.destroy(new Error('响应过大')); });
      res.on('end', () => resolve(b));
    });
    r.on('timeout', () => r.destroy(new Error('请求超时')));
    r.on('error', reject);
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

/**
 * 把酷我的 JS 字面量转成 JSON。
 *
 * 只做三件事：True/False/None → 小写、单引号 → 双引号、去掉首尾空白。
 * **不用 eval / new Function** —— 那是把执行权交给远端。
 * 转换失败（比如歌名里本身带单引号）就抛，由调用方当未命中处理。
 */
function looseJson(text) {
  const s = String(text || '').trim()
    .replace(/\bNone\b/g, 'null')
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/'/g, '"');
  return JSON.parse(s);
}

/** 酷我的歌名里带 HTML 实体（&nbsp; 之类），解码一下再比对。 */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

/** MUSIC_370606697 → 370606697 */
function musicIdOf(rid) {
  const m = String(rid || '').match(/(\d+)/);
  return m ? m[1] : '';
}

function rankCandidates(list, artist, localTitle, localMs) {
  return list.map((s, i) => {
    const k = artistClass(decodeEntities(s.ARTIST), artist);
    const gap = durationGap(Number(s.DURATION) * 1000, localMs);
    const name = decodeEntities(s.SONGNAME || s.NAME);
    const conf = titleMatches(name, localTitle) ? confidenceOf(k, gap) : 0;
    return { s, i, k, gap, conf };
  }).filter((x) => x.conf > 0).sort((x, y) => compareRank(rankKey(x.k === 2, x.gap, x.i), rankKey(y.k === 2, y.gap, y.i)));
}

/** 把 lrclist 拼成 LRC 文本（每行 [mm:ss.xx]歌词）。 */
function buildLrc(lrclist) {
  if (!Array.isArray(lrclist) || !lrclist.length) return '';
  return lrclist.map((x) => {
    const t = Number(x.time);
    if (!Number.isFinite(t)) return '';
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = (t % 60).toFixed(2).padStart(5, '0');
    return '[' + mm + ':' + ss + ']' + String(x.lineLyric || '').trim();
  }).filter(Boolean).join('\n');
}

// ───────────────────────── 联网 ─────────────────────────

async function search(term) {
  // ⚠️ 必须 https：Node 的 https.get 不接受 http: 开头的 URL（会抛 Protocol not supported）。
  // 好消息是酷我这个老接口两边都监听，换 https 一样能用。
  const u = 'https://search.kuwo.cn/r.s?all=' + encodeURIComponent(term) +
            '&ft=music&itemset=web_2013&client=kt&pn=0&rn=10&rformat=json&encoding=utf8';
  const text = await req(u);
  const d = looseJson(text);
  const list = d && d.abslist;
  return Array.isArray(list) ? list : [];
}

async function fetchLyric(musicId) {
  if (!musicId) return '';
  const u = 'https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=' + encodeURIComponent(musicId);
  const text = await req(u);
  const d = JSON.parse(text);
  return buildLrc(d && d.data && d.data.lrclist);
}

// 二进制下载必须走 Buffer（不设 encoding）：setEncoding('utf8') 会把 0xFF 这类
// 非法 UTF-8 字节替换掉，转回字节就永久损坏（qq.js 踩过：JPEG 头 FF D8 FF → D8 FF）。
function getBinary(url, dest, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = String(url).replace(/^http:\/\//, 'https://');
    const req = https.get(u, {
      headers: { 'User-Agent': 'Mozilla/5.0 ( Macintosh ) music-robot/1.0', Referer: 'https://www.kuwo.cn/', Accept: '*/*' },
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

async function scrape(req2) {
  const song = req2.song || {};
  const local = parseFileName(song.file_path) || {};
  const title = (local.title || song.title || '').trim();
  const artist = (local.artist || song.artist || '').trim();
  if (!title) return err(req2.id, 'BAD_REQUEST', '没有歌名可用（文件名与标签都没解析出歌名）', false);

  let list = [];
  try {
    list = await search(artist ? title + ' ' + artist : title);
    if (!list.length && artist) list = await search(title);
  } catch (e) {
    log('搜索失败：' + e.message);
    return { id: req2.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }
  if (!list.length) {
    log('搜不到：' + title);
    return { id: req2.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }

  const best = rankCandidates(list, artist, title, Number(song.duration_ms))[0];
  if (!best || best.conf < HIT) {
    log('未达阈值（' + (best ? best.conf : 'none') + '）：' + title);
    return { id: req2.id, protocol: 1, action: 'scrape', ok: true, confidence: best ? best.conf : 0.1 };
  }

  const s = best.s;
  const mid = musicIdOf(s.MUSICRID);
  const tags = {};
  const name = decodeEntities(s.SONGNAME || s.NAME);
  if (name) tags.title = name;
  const sa = decodeEntities(s.ARTIST);
  if (sa) tags.artist = sa.split(/&|、/).map((x) => x.trim()).filter(Boolean).join(' / ');
  const al = decodeEntities(s.ALBUM);
  if (al) tags.album = al;

  let lyrics = '';
  try {
    lyrics = await fetchLyric(mid);
  } catch (e) { log('歌词失败（忽略）：' + e.message); }

  const out = {
    id: req2.id, protocol: 1, action: 'scrape', ok: true,
    confidence: best.conf, source: 'kuwo:' + mid, tags,
  };
  if (lyrics) out.lyrics = lyrics;

  // 封面：kuwo 的搜索项里有 `web_albumpic_short`（相对路径，如 `120/78/3/xxx.jpg`），
  // 拼到 img1.kuwo.cn 上就是一张可用的专辑图（实测 200 / image/jpeg / 合法 JPEG 头）。
  // 拿不到就算了 —— 封面绝不能因为它让整次刮削失败。
  const pic = String(s.web_albumpic_short || s.web_artistpic_short || '').trim();
  if (pic) {
    try {
      const dest = require('path').join(req2.work_dir, 'cover.jpg');
      await getBinary('https://img1.kuwo.cn/star/albumcover/' + pic, dest, 8000);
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
  eq('不相干', titleMatches('小苹果', '老男孩'), false);
  eq('歌手相同', artistClass('筷子兄弟', '筷子兄弟'), 2);
  eq('歌手不同', artistClass('周杰伦', '筷子兄弟'), 0);
  eq('置信度', confidenceOf(2, 1000), 0.95);
  eq('不吻合否决', confidenceOf(0, 500), 0.55);

  // 酷我返回的是 JS 字面量，不是 JSON —— 这几条钉住转换规则
  eq('单引号 → JSON', looseJson("{'a':'b'}"), { a: 'b' });
  eq('None → null', looseJson("{'a':None}"), { a: null });
  eq('True → true', looseJson("{'a':True}"), { a: true });
  eq('HTML 实体', decodeEntities('小苹果&nbsp;(伴奏)'), '小苹果 (伴奏)');
  eq('MUSICRID 取数字', musicIdOf('MUSIC_370606697'), '370606697');
  eq('LRC 拼接', buildLrc([{ time: 61.5, lineLyric: '你好' }]), '[01:01.50]你好');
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
  if (r.action !== 'scrape') { respond(err(r.id, 'BAD_REQUEST', 'kuwo 只支持 action=scrape', false)); return; }
  scrape(r).then(respond).catch((e) => {
    log('未捕获：' + (e && e.stack ? e.stack : e));
    respond(err(r.id, 'INTERNAL', '插件内部错误', false));
  });
});
