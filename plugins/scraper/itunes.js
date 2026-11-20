#!/usr/bin/env node
// @music-robot
// {
//   "name": "itunes",
//   "kind": "scraper",
//   "protocol": 1,
//   "capabilities": ["metadata"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// iTunes Search + LRCLIB 刮削插件（Node，单文件、零依赖、daemon 模式）。
//
// ## 为什么需要它
//
// 它的价值不在"又一个数据源"，而在**数据是规范的**：
// iTunes 的 `trackName` / `artistName` 有严格的编辑流程，不会像网易云的
// 用户重传那样把歌手塞进歌名、把上传者写进 artists。所以它拿到的 title/artist 可以
// **放心写回文件**，而网易云那条线必须对这类候选闭口不写（见 netease.js 的注释）。
//
// 顺带补两样：**600×600 封面**（artworkUrl100 换尺寸后缀）和**歌词**（LRCLIB，公开无 key）。
//
// ## 两个接口都不需要 key
//
//   * iTunes Search：`https://itunes.apple.com/search`，无需 key；
//   * LRCLIB：`https://lrclib.net/api/search`，无需 key。
//
// ⚠️ iTunes **限流很严**（官方说约 20 请求/分钟），所以清单里 max_concurrency = 1，
// 且一次刮削最多打两次（搜索 + 歌词）。
//
// ## 安全边界（与另外两个插件同一套）
//
// **歌名硬闸门**：候选的 trackName 必须与本地歌名指同一首（归一化后相等或互相包含），
// 否则 0 分。**歌手 + 时长**决定置信度，< 0.80 一律判未命中、让服务端回落下一个插件。

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const UA = 'music-robot-itunes/1.0 ( self-hosted music library )';
const HIT = 0.80;

function log(msg) {
  try {
    process.stderr.write('[itunes] ' + msg + '\n');
  } catch {
    /* 忽略 */
  }
}

function respond(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function buildError(id, code, message, retryable) {
  return {
    id: id || '',
    protocol: 1,
    action: 'scrape',
    ok: false,
    error: { code, message, retryable: !!retryable },
  };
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

function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout: timeoutMs || 8000 },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          buf += c;
          if (buf.length > 4 * 1024 * 1024) req.destroy(new Error('响应过大'));
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(buf));
          } catch (e) {
            reject(new Error('响应不是 JSON：' + e.message));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

function getBinary(url, dest, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': UA }, timeout: timeoutMs || 10000 },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total > maxBytes) {
            req.destroy(new Error('封面过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          try {
            fs.writeFileSync(dest, Buffer.concat(chunks));
            resolve(total);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

// ───────────────────────── 纯函数（可离线自检） ─────────────────────────

/** 从文件名解析「歌名-歌手」；解析不出来返回 null。 */
function parseFileName(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  const base = filePath.split(/[\\/]/).pop() || '';
  const noExt = base.replace(/\.[^.]+$/, '');
  const trimmed = noExt.replace(/^\s*\d{1,3}\s*[.\-_ ]\s*/, '');
  const idx = trimmed.search(/[-_—]/);
  if (idx <= 0) return null;
  const title = trimmed.slice(0, idx).trim();
  const artist = trimmed.slice(idx + 1).trim();
  if (!title || !artist) return null;
  return { title, artist };
}

/** 去掉括号里的版本说明与标点，用于歌名比较。 */
function normalizeTitle(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[（(【\[][^)）】\]]*[)）】\]]/g, '')
    .replace(/[《》「」\s·・\-—_.,，。!！?？'"“”]/g, '')
    .trim();
}

/** 候选歌名与本地歌名是否指同一首（**硬闸门**）。 */
function titleMatches(candidateTitle, localTitle) {
  const a = normalizeTitle(candidateTitle);
  const b = normalizeTitle(localTitle);
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/** 歌手吻合度：2 吻合 / 1 无法比较 / 0 明确不吻合。 */
function artistClass(candidateArtist, localArtist) {
  const a = String(candidateArtist || '').trim().toLowerCase();
  const b = String(localArtist || '').trim().toLowerCase();
  if (!a || !b) return 1;
  if (a === b) return 2;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length < 2) return 0;
  return long.includes(short) ? 2 : 0;
}

function durationGap(candidateMs, localMs) {
  if (!Number.isFinite(candidateMs) || !Number.isFinite(localMs) || localMs <= 0) return null;
  return Math.abs(candidateMs - localMs);
}

/**
 * 置信度。三态入参的理由见 netease.js：**"无法比较"可以靠时长兜底，
 * "明确不吻合"一票否决**。
 */
function confidenceOf(artistClassValue, gapMs) {
  const gap = gapMs === null ? Infinity : gapMs;
  if (artistClassValue === 2 && gap <= 3000) return 0.95;
  if (artistClassValue === 2) return 0.88;
  if (artistClassValue === 0) return 0.55;
  if (gap <= 2000) return 0.82;
  return 0.55;
}

/** 版本标记：带这些词的候选是现场/重制/伴奏等**另一版**，不是用户要的原版。 */
const VERSION_MARKERS = /(live|remaster|remastered|instrumental|karaoke|demo|acoustic|remix)/i;

function hasVersionMarker(t) {
  return VERSION_MARKERS.test(String(t || ''));
}

/**
 * 排序键：歌手吻合 → **原版优先** → 时长接近 → 数据源顺序。
 *
 * 为什么要单列「原版优先」：歌名硬闸门会把 `Numb (Live)` 归一化成 `numb`，
 * 于是现场版和录音室版**同时通过闸门**。实测 iTunes 对 Numb 的第一条就是
 * 「Numb (Live) / Live In Texas」—— 只按歌手+时长排，现场版会赢。
 * 规则：本地歌名没版本标记 + 候选有 → 罚到后面；本地本来就带 (Live) → 不罚。
 */
function rankKey(artistHit, versionPenalty, gapMs, index) {
  return [artistHit ? 0 : 1, versionPenalty, gapMs === null ? 1e9 : gapMs, index];
}

function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** 把 artworkUrl100 换成最大尺寸。iTunes 的封面 URL 是 .../100x100bb.jpg 这种形式。 */
function upscaleArtwork(url, size) {
  if (typeof url !== 'string' || !url) return '';
  const n = size || 600;
  return url.replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/' + n + 'x' + n + 'bb.$1');
}

/** releaseDate 是 ISO 串（2013-06-14T07:00:00Z）→ 年份字符串；解析不出返回 ''。 */
function releaseYear(releaseDate) {
  if (typeof releaseDate !== 'string' || releaseDate.length < 4) return '';
  const y = Number(releaseDate.slice(0, 4));
  return Number.isFinite(y) && y > 1900 && y < 2200 ? String(y) : '';
}

// ───────────────────────── 联网 ─────────────────────────

async function searchItunes(term) {
  const url = 'https://itunes.apple.com/search?term=' + encodeURIComponent(term) + '&entity=song&limit=12';
  const data = await getJson(url);
  return (data && data.results) || [];
}

/** LRCLIB：按歌名 + 歌手查歌词。取时长最接近的一条，返回纯文本歌词（可能为空）。 */
async function fetchLyrics(title, artist, durationMs) {
  const q =
    'https://lrclib.net/api/search?track_name=' +
    encodeURIComponent(title) +
    (artist ? '&artist_name=' + encodeURIComponent(artist) : '');
  const data = await getJson(q);
  const rows = Array.isArray(data) ? data : [];
  if (!rows.length) return '';
  // 优先选时长最接近的；没有时长的排后面
  const scored = rows
    .map((r, i) => ({
      r,
      i,
      gap: Number.isFinite(Number(r.duration)) && Number.isFinite(durationMs) && durationMs > 0 ? Math.abs(Number(r.duration) * 1000 - durationMs) : 1e9,
    }))
    .sort((x, y) => x.gap - y.gap || x.i - y.i);
  for (const s of scored) {
    if (s.gap > 5000) continue; // 时长对不上就不要，宁可没歌词
    const text = s.r.plainLyrics;
    if (typeof text === 'string' && text.trim()) return text;
  }
  return '';
}

async function scrape(req) {
  const song = req.song || {};
  const local = parseFileName(song.file_path) || {};
  const title = (local.title || song.title || '').trim();
  const artist = (local.artist || song.artist || '').trim();
  if (!title) {
    return buildError(req.id, 'BAD_REQUEST', '没有歌名可用（文件名与标签都没解析出歌名）', false);
  }

  // 先带歌手查，查不到再只查歌名 —— 但 iTunes 的 term 是自由文本，
  // 带上歌手反而能压掉同名翻唱，所以这是主路径。
  // 两次搜索包在一起重试：第一次失败就整段重来，别让抖动变成「插件内部错误」。
  const found = await resilient(async () => {
    let list = await searchItunes(artist ? title + ' ' + artist : title);
    if (!list.length && artist) list = await searchItunes(title);
    return list;
  });
  if (!found.ok) {
    const why = found.error;
    return buildError(
      req.id,
      classifyNetError(why),
      '搜索失败：' + String((why && why.message) || why),
      true,
    );
  }
  const results = found.value;
  if (!results.length) {
    log('搜不到：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }

  const ranked = results
    .map((r, i) => {
      const hit = artistClass(r.artistName, artist);
      const gap = durationGap(Number(r.trackTimeMillis), Number(song.duration_ms));
      const conf = titleMatches(r.trackName, title) ? confidenceOf(hit, gap) : 0;
      const penal = hasVersionMarker(r.trackName) && !hasVersionMarker(title) ? 1 : 0;
      return { r, i, hit, gap, conf, penal };
    })
    .sort((x, y) => compareRank(rankKey(x.hit === 2, x.penal, x.gap, x.i), rankKey(y.hit === 2, y.penal, y.gap, y.i)));

  const best = ranked[0];
  if (!best || best.conf < HIT) {
    log('未达命中阈值（' + (best ? best.conf : 'none') + ' < ' + HIT + '）：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: best ? best.conf : 0.1 };
  }

  const r = best.r;
  const tags = {};
  if (r.trackName) tags.title = String(r.trackName);
  if (r.artistName) tags.artist = String(r.artistName);
  if (r.collectionName) tags.album = String(r.collectionName);
  const y = releaseYear(r.releaseDate);
  if (y) tags.year = y;
  if (r.primaryGenreName) tags.genre = String(r.primaryGenreName);
  if (Number.isFinite(Number(r.trackNumber))) tags.track = Number(r.trackNumber);

  // 封面：600×600，尽力而为
  let coverRef = null;
  const art = upscaleArtwork(r.artworkUrl100, 600);
  if (art) {
    try {
      const rel = 'cover.jpg';
      await getBinary(art, path.join(req.work_dir, rel), 16 * 1024 * 1024, 10000);
      coverRef = { path: rel, mime: 'image/jpeg' };
    } catch (e) {
      log('封面下载失败（忽略）：' + e.message);
    }
  }

  // 歌词：LRCLIB。失败只是没有歌词。
  let lyrics = '';
  try {
    lyrics = await fetchLyrics(title, artist, Number(song.duration_ms));
  } catch (e) {
    log('歌词失败（忽略）：' + e.message);
  }

  const out = {
    id: req.id,
    protocol: 1,
    action: 'scrape',
    ok: true,
    confidence: best.conf,
    source: 'itunes:' + r.trackId,
    tags,
  };
  if (coverRef) out.cover = coverRef;
  if (lyrics) out.lyrics = lyrics;
  return out;
}

// ── 离线自检 ──
function selftest() {
  const failures = [];
  const eq = (name, got, want) => {
    const a = JSON.stringify(got);
    const b = JSON.stringify(want);
    if (a !== b) failures.push(name + '\n    实际 ' + a + '\n    期望 ' + b);
  };

  eq('解析 老男孩-筷子兄弟.mp3', parseFileName('/m/老男孩-筷子兄弟.mp3'), { title: '老男孩', artist: '筷子兄弟' });
  eq('解析带音轨号', parseFileName('/m/01. Numb-Linkin Park.mp3'), { title: 'Numb', artist: 'Linkin Park' });
  eq('无分隔符 → null', parseFileName('/m/nope.mp3'), null);

  eq('歌名相同 → 通过', titleMatches('Numb', 'Numb'), true);
  eq('带版本括号 → 通过', titleMatches('Numb (Live)', 'Numb'), true);
  eq('不同的歌 → 挡掉', titleMatches('In The End', 'Numb'), false);

  eq('歌手相同 → 2', artistClass('LINKIN PARK', 'Linkin Park'), 2);
  eq('包含 → 2', artistClass('Linkin Park feat. Jay-Z', 'Linkin Park'), 2);
  eq('不同 → 0', artistClass('Coldplay', 'Linkin Park'), 0);

  eq('歌手+时长准 → 0.95', confidenceOf(2, 1000), 0.95);
  eq('歌手准 → 0.88', confidenceOf(2, 60000), 0.88);
  eq('无法比较 + 时长准 → 0.82', confidenceOf(1, 1500), 0.82);
  eq('明确不吻合 → 0.55', confidenceOf(0, 1000), 0.55);

  eq('封面升到 600', upscaleArtwork('https://x/100x100bb.jpg', 600), 'https://x/600x600bb.jpg');
  eq('封面非标准 URL 原样', upscaleArtwork('https://x/a.jpg', 600), 'https://x/a.jpg');
  eq('空封面 → 空串', upscaleArtwork('', 600), '');

  eq('年份解析', releaseYear('2013-06-14T07:00:00Z'), '2013');
  eq('年份坏的 → 空串', releaseYear('xx'), '');

  if (confidenceOf(0, 1000) >= HIT) failures.push('歌手明确不吻合的候选不能过阈值');
  if (compareRank(rankKey(true, 0, 9000, 0), rankKey(false, 0, 0, 0)) >= 0) {
    failures.push('歌手吻合应优先于时长更近但歌手不吻合的');
  }
  if (compareRank(rankKey(true, 0, 3000, 0), rankKey(true, 1, 1000, 1)) >= 0) {
    failures.push('原版应优先于带版本标记的候选');
  }
  eq('Live 算版本标记', hasVersionMarker('Numb (Live)'), true);
  eq('原版不算', hasVersionMarker('Numb'), false);

  if (failures.length) {
    for (const f of failures) process.stderr.write('[selftest] ✗ ' + f + '\n');
    process.stderr.write('[selftest] ' + failures.length + ' 项失败\n');
    return 1;
  }
  process.stdout.write('[selftest] 全部通过\n');
  return 0;
}

if (process.argv.includes('--selftest')) {
  process.exit(selftest());
}

const readline = require('readline');

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch (e) {
    respond(buildError('', 'BAD_REQUEST', '请求不是合法 JSON：' + e.message, false));
    return;
  }
  if (req.action !== 'scrape') {
    respond(buildError(req.id, 'BAD_REQUEST', 'itunes 只支持 action=scrape', false));
    return;
  }
  scrape(req)
    .then(respond)
    .catch((e) => {
      log('未捕获异常：' + (e && e.stack ? e.stack : e));
      respond(buildError(req.id, 'INTERNAL', '插件内部错误', false));
    });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', handleLine);
