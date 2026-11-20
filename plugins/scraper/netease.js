#!/usr/bin/env node
// @music-robot
// {
//   "name": "netease",
//   "kind": "scraper",
//   "protocol": 1,
//   "capabilities": ["metadata"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// 网易云音乐刮削插件（Node，单文件、零外部依赖、daemon 模式）。
//
// ## 为什么需要它
//
// MusicBrainz 对**中文歌**的覆盖很差：它的曲库以欧美为主，中文歌要么查不到，
// 要么同名翻唱一堆、score 没有区分度。网易云的曲库对中文歌最全，而且能顺带
// 拿到**封面**和**歌词**（MusicBrainz 那条线拿不到这两样）。
//
// ## 它的策略（和 musicbrainz.js 同一套安全边界）
//
// 1. **优先从文件名解析**「歌名-歌手」——盗版资源的标签常被塞广告，文件名反而干净。
// 2. 用**歌名**搜，拿回若干候选，再按两个**本地信号**排序：
//    **歌手吻合 → 时长吻合 → 数据源自己的顺序**。
// 3. 只有**歌手吻合**或**时长很接近**才算命中（confidence >= 0.80）；
//    否则故意返回 < 0.80 让服务端回落到下一个插件 —— **宁可漏，也不写错**。
//
// ## ⚠️ 这是非官方接口
//
// `music.163.com/api/*` 不是公开 API：没有文档、没有 SLA、随时可能改或封。所以：
//   * 任何一步失败都只返回 ok:false 或低 confidence，**绝不让插件进程崩**；
//   * 全部请求都带 Referer（不带会被 403）；
//   * 同一首歌的几次请求之间隔 200ms，并串行（清单里 max_concurrency = 1）。
//
// 想让它**优先于 MusicBrainz**（中文曲库通常应该这样），把文件名改成
// `00-netease.js` 即可 —— 服务端按文件名升序尝试、命中即停。

'use strict';

const https = require('https');
const fs = require('fs');
const path = require('path');

const UA = 'music-robot-netease/1.0 ( self-hosted music library )';
const BASE = 'https://music.163.com';
const HIT = 0.80;

function log(msg) {
  try {
    process.stderr.write('[netease] ' + msg + '\n');
  } catch {
    /* stderr 坏了也不该影响协议输出 */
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 网络类异常 → 协议错误码。
 *
 * 为什么要分类：一律报 INTERNAL 会让日志说「插件内部错误」—— 那是在说插件坏了，
 * 实际往往只是抖了一下。限流更该单独报：服务端收到 RATE_LIMITED 会给这个插件记冷却，
 * 后面几十首直接跳过，不再傻等（见 service::scrape 的错误分支）。
 */
function classifyNetError(e) {
  const msg = String((e && e.message) || e);
  if (/HTTP 429|限流/.test(msg)) return 'RATE_LIMITED';
  if (/超时|timeout|ETIMEDOUT/i.test(msg)) return 'TIMEOUT';
  return 'NETWORK';
}

/**
 * 包一层抗抖：失败后**重试一次**，仍失败就把异常交给调用方分类。
 *
 * 为什么必须有：这些请求偶尔撞上网易云的 5xx / 连接重置。以前那条异常会一路冒到
 * 最外层的 catch，被统一报成 INTERNAL「插件内部错误」—— 2026-11-04 实测某一批里
 * 14 首全是这句，看起来像整个插件废了，其实重试一下就好。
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

/** GET 一个 JSON 接口。超时 / 非 2xx / 非 JSON 一律 reject，由调用方兜底。 */
function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { 'User-Agent': UA, Referer: BASE + '/', Accept: 'application/json' },
        timeout: timeoutMs || 8000,
      },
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

/** 下载二进制到文件（封面用）。超过上限就放弃，避免把磁盘写满。 */
function getBinary(url, dest, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': UA, Referer: BASE + '/' }, timeout: timeoutMs || 10000 },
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

/**
 * 从文件名解析「歌名-歌手」。
 *
 * 约定：**第一个** - / _ / — 之前是歌名，之后是歌手；还支持 01. 歌名-歌手 这种
 * 带音轨号的前缀。解析不出来返回 null（调用方退回标签）。
 */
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

/** 歌手吻合度：2 = 双向包含命中，0 = 不吻合，1 = 无法比较（本地没歌手）。 */
function artistClass(candidateArtist, localArtist) {
  const a = String(candidateArtist || '').trim().toLowerCase();
  const b = String(localArtist || '').trim().toLowerCase();
  if (!a || !b) return 1;
  if (a === b) return 2;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  // 短侧 < 2 字符不算 —— 否则单字母歌手能匹配一切
  if (short.length < 2) return 0;
  return long.includes(short) ? 2 : 0;
}

/**
 * 歌名归一化：去掉括号里的版本说明（(live)/(DJ版)/《电影主题曲》）、空格与标点，再小写。
 *
 * 为什么必须做：网易云是**模糊搜索**，补查「歌名 + 歌手」时会返回同歌手的**别的歌**
 * —— 实测查「老男孩 筷子兄弟」第一条是「小苹果 (live)」，歌手与时长都能过闸，
 * 只有歌名能把它挡下来。
 */
function normalizeTitle(t) {
  return String(t || '')
    .toLowerCase()
    .replace(/[（(【\[][^)）】\]]*[)）】\]]/g, '')
    .replace(/[《》「」\s·・\-—_.,，。!！?？'"“”]/g, '')
    .trim();
}

/** 候选歌名与本地歌名是否指同一首（**硬闸门**：不吻合直接判未命中）。 */
function titleMatches(candidateTitle, localTitle) {
  const a = normalizeTitle(candidateTitle);
  const b = normalizeTitle(localTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  // 包含关系只在**长度接近**时才算命中。
  // 反例（实测）：候选名「周杰伦《七里香》流行Pop」归一化后是「周杰伦七里香流行pop」，
  // 本地「七里香」被它包含 —— 但那是某个 beat 包的标题，不是这首歌。
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  return long.includes(short) && long.length - short.length <= 4;
}

/**
 * 歌手是否出现在**歌名**里。
 *
 * 为什么需要：网易云的用户上传内容经常把「歌名 + 歌手」整个写成标题
 * （实测：「老男孩 筷子兄弟」，而 artists 字段里是上传者 ORCA特米）。
 * 只看 artists 会把这类**正确**的候选判成歌手不吻合，白白漏掉。
 *
 * 只在歌名核心已经匹配（[titleMatches] 那道硬闸门）之后才用它，所以不会放进来
 * 一首无关的歌。
 */
function artistInTitle(candidateTitle, localArtist) {
  const a = normalizeTitle(candidateTitle);
  const b = normalizeTitle(localArtist);
  if (!a || !b || b.length < 2) return false;
  return a.includes(b);
}

/**
 * 歌名里出现这些词，基本可以判定**不是原曲**（伴奏 / 纯音乐 / 翻唱 / 剪辑）。
 *
 * 实测：搜「七里香 / 周杰伦」，网易云第一条是某个 beat 包的「七里香（伴奏）」，
 * 歌名里塞了原唱名（所以 artistInTitle 会把它判成「歌手吻合」），artists 字段却是
 * 做伴奏的人 —— 结果专辑/年份全写成别人的。这类候选**一票否决**。
 */
const JUNK_WORDS = [
  '伴奏', '纯音乐', '翻唱', 'cover', 'remix', 'dj', 'beat', 'beatmaker', '钢琴',
  '吉他', 'instrumental', 'karaoke', '消音', '片段', '剪辑', '合集', '串烧',
  '教程', '教学', 'reaction', '升调', '降调', '慢速', '加速', '扩列',
  '治愈', '睡前', '纯享受', '无损', '母带', '重制',
];

function looksJunk(candidateTitle) {
  const t = String(candidateTitle || '').toLowerCase();
  return JUNK_WORDS.some((w) => t.includes(w));
}

/** 时长差（毫秒）。任一未知返回 null。 */
function durationGap(candidateMs, localMs) {
  if (!Number.isFinite(candidateMs) || !Number.isFinite(localMs) || localMs <= 0) return null;
  return Math.abs(candidateMs - localMs);
}

/**
 * 命中置信度。**这是安全闸门**：低于 0.80 服务端会当作未命中、换下一个插件。
 *
 * 参数是 [artistClass] 的三态（2 吻合 / 1 无法比较 / 0 明确不吻合），**不是布尔** ——
 * 这个区分是必须的：「本地根本没歌手可比」可以靠时长兜底，而「歌手明确不吻合」
 * 绝不能因为时长恰好接近就被采纳（那正是同名不同歌的陷阱）。
 *
 *   * 歌手吻合 + 时长差 <= 3s → 0.95
 *   * 歌手吻合（时长未知/差很大） → 0.88
 *   * 歌手无法比较 + 时长差 <= 2s → 0.82（唯一允许靠时长兜底的情况）
 *   * 歌手明确不吻合 → 0.55，**不管时长多近**
 *   * 其余 → 0.55
 */
function confidenceOf(artistClassValue, gapMs) {
  const gap = gapMs === null ? Infinity : gapMs;
  if (artistClassValue === 2 && gap <= 3000) return 0.95;
  if (artistClassValue === 2) return 0.88;
  if (artistClassValue === 0) return 0.55;
  if (gap <= 2000) return 0.82;
  return 0.55;
}

/** 排序键：歌手优先、其次时长、最后数据源顺序。越小越靠前。 */
function rankKey(artistHit, gapMs, index) {
  return [artistHit ? 0 : 1, gapMs === null ? 1e9 : gapMs, index];
}

function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

// ───────────────────────── 联网部分 ─────────────────────────

/** 把候选按「歌手吻合 → 时长接近 → 数据源顺序」排好，并打上置信度。 */
function rankCandidates(songs, artist, localTitle, localDurationMs) {
  return songs
    .map((s, i) => {
      const candArtist = (s.artists || []).map((a) => a && a.name).filter(Boolean).join(' / ');
      const byField = artistClass(candArtist, artist);
      // artists 字段**明确指向别人**（byField = 0）时，不再拿「歌名里出现歌手」来翻案：
      // 实测「七里香」就被这么判成命中，实际是 BFH beats 的伴奏包（歌名写成
      // 「周杰伦《七里香》流行Pop」）。只有 artists 缺失 / 无法比较（byField = 1）
      // 才允许用歌名里的歌手兜底。
      const hit =
        byField === 2 || (byField === 1 && artistInTitle(s.name, artist)) ? 2 : byField;
      const gap = durationGap(Number(s.duration), Number(localDurationMs));
      // **两道硬闸门**：歌名不像同一首、或者明显是伴奏/翻唱 → 0 分，歌手再对也不采纳。
      const conf =
        !looksJunk(s.name) && titleMatches(s.name, localTitle) ? confidenceOf(hit, gap) : 0;
      return { s, i, hit, gap, conf, byField };
    })
    // 歌名不匹配的候选（conf=0）必须先剔掉：它们没资格参与竞争，
    // 否则「歌名不对、歌手和时长恰好吻合」的会排到第一，整首判未命中。
    .filter((x) => x.conf > 0)
    .sort((x, y) => compareRank(rankKey(x.hit === 2, x.gap, x.i), rankKey(y.hit === 2, y.gap, y.i)));
}

async function searchNetease(title) {
  const data = await getJson(BASE + '/api/search/get/web?s=' + encodeURIComponent(title) + '&type=1&limit=10');
  return (data && data.result && data.result.songs) || [];
}

async function fetchDetail(id) {
  const data = await getJson(BASE + '/api/song/detail/?ids=%5B' + id + '%5D');
  return (data && data.songs && data.songs[0]) || null;
}

async function fetchLyric(id) {
  const data = await getJson(BASE + '/api/song/lyric?id=' + id + '&lv=-1&tv=-1');
  const text = data && data.lrc && data.lrc.lyric ? String(data.lrc.lyric) : '';
  if (!text || /暂无歌词/.test(text)) return '';
  return text;
}

/** 一首歌的完整刮削。任何一步失败都退化成「缺省不修改」，不抛。 */
async function scrape(req) {
  const song = req.song || {};
  const local = parseFileName(song.file_path) || {};
  const title = (local.title || song.title || '').trim();
  const artist = (local.artist || song.artist || '').trim();
  if (!title) {
    return buildError(req.id, 'BAD_REQUEST', '没有歌名可用（文件名与标签都没解析出歌名）', false);
  }

  // 搜索是唯一「失败就没有下文」的一步。网络抖动在这里必须变成一次**有类别的错误**，
  // 让服务端记成「这次没查到（可重试）」，而不是「插件内部错误」。
  const found = await resilient(() => searchNetease(title));
  if (!found.ok) {
    const why = found.error;
    return buildError(
      req.id,
      classifyNetError(why),
      '搜索失败：' + String((why && why.message) || why),
      true,
    );
  }
  const songs = found.value;
  if (!songs.length) {
    log('搜不到：' + title);
    // 低 confidence = 未命中 → 服务端回落下一个插件（正常路径，不是错误）
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }

  let ranked = rankCandidates(songs, artist, title, song.duration_ms);

  // 只搜歌名常被**翻唱 / DJ 版**淹没：实测「老男孩」前 10 条没有筷子兄弟的原版。
  // 所以首轮没到阈值时，补一次「歌名 + 歌手」（多一次请求，换召回）。
  if (ranked.length && ranked[0].conf < HIT && artist) {
    log('首轮未达阈值，补查「歌名 + 歌手」');
    try {
      await sleep(200);
      const more = await searchNetease(title + ' ' + artist);
      const seen = new Set(songs.map((s) => s.id));
      for (const s of more) if (!seen.has(s.id)) songs.push(s);
      ranked = rankCandidates(songs, artist, title, song.duration_ms);
    } catch (e) {
      log('补查失败（忽略）：' + e.message);
    }
  }

  const best = ranked[0];
  if (!best) {
    // 有候选，但**一条都过不了歌名闸门**（搜索把同名不同歌的噪声全塞进来了）。
    // 与「搜不到」同一个口径：低 confidence = 未命中，服务端回落下一个插件。
    // ⚠️ 以前这里直接读 best.conf —— 空数组时是 TypeError，整首被记成「插件内部错误」。
    log('有 ' + songs.length + ' 条候选，但歌名都不像同一首：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: 0.1 };
  }
  if (best.conf < HIT) {
    log('未达命中阈值（' + best.conf + ' < ' + HIT + '）：' + title);
    return { id: req.id, protocol: 1, action: 'scrape', ok: true, confidence: best.conf };
  }

  const picked = best.s;
  // ⚠️ 关键：只有 artists 字段**自己**对上时，才敢用候选的 title / artist。
  // 如果是靠「歌手出现在歌名里」勉强对上的，说明这条是用户重传的：
  //   name = "老男孩 筷子兄弟"（歌手被塞进歌名）、artists = ["ORCA特米"]（上传者）。
  // 把这些写进用户文件比不写更糟 —— 所以那种情况下**不碰 title/artist**，
  // 只拿专辑/年份/封面/歌词这些不会污染歌名歌手的东西。
  const tags = {};
  if (best.byField === 2) {
    if (picked.name) tags.title = picked.name;
    const fieldArtist = (picked.artists || []).map((a) => a && a.name).filter(Boolean).join(' / ');
    if (fieldArtist) tags.artist = fieldArtist;
  }

  // 详情：专辑名 + 发行年份 + 封面。失败不致命。
  //
  // ⚠️ 只有 artists 字段**自己**吻合（byField === 2）才写专辑/年份/封面。
  //    靠「歌手出现在歌名里」勉强对上的，多半是用户重传 / 伴奏包，
  //    album 和 year 是那个上传者的东西 —— 写进去就是脏数据（实测：
  //    「七里香」被写成专辑《自由之光》2026）。
  let coverRef = null;
  if (best.byField === 2) try {
    await sleep(200);
    const detail = await fetchDetail(picked.id);
    if (detail && detail.album) {
      if (detail.album.name) tags.album = String(detail.album.name);
      const year = detail.album.publishTime ? new Date(Number(detail.album.publishTime)).getUTCFullYear() : 0;
      if (year > 1900) tags.year = String(year);
      const pic = detail.album.picUrl;
      if (pic) {
        try {
          await sleep(200);
          const rel = 'cover.jpg';
          await getBinary(pic, path.join(req.work_dir, rel), 16 * 1024 * 1024, 10000);
          coverRef = { path: rel, mime: 'image/jpeg' };
        } catch (e) {
          log('封面下载失败（忽略）：' + e.message);
        }
      }
    }
  } catch (e) {
    log('详情失败（忽略）：' + e.message);
  }

  let lyrics = '';
  try {
    await sleep(200);
    lyrics = await fetchLyric(picked.id);
  } catch (e) {
    log('歌词失败（忽略）：' + e.message);
  }

  const out = {
    id: req.id,
    protocol: 1,
    action: 'scrape',
    ok: true,
    confidence: best.conf,
    source: 'netease:' + picked.id,
    tags,
  };
  if (coverRef) out.cover = coverRef;
  if (lyrics) out.lyrics = lyrics;
  return out;
}

// ── 离线自检：node plugins/netease.js --selftest（plugin_e2e.rs 会跑它）───
function selftest() {
  const failures = [];
  const eq = (name, got, want) => {
    const a = JSON.stringify(got);
    const b = JSON.stringify(want);
    if (a !== b) failures.push(name + '\n    实际 ' + a + '\n    期望 ' + b);
  };

  eq('解析 老男孩-筷子兄弟.mp3', parseFileName('/music/老男孩-筷子兄弟.mp3'), { title: '老男孩', artist: '筷子兄弟' });
  eq('解析 牵丝戏 - 白兀.flac', parseFileName('/music/牵丝戏 - 白兀.flac'), { title: '牵丝戏', artist: '白兀' });
  eq('解析带音轨号 01. 盛夏-毛不易.mp3', parseFileName('C:\\m\\01. 盛夏-毛不易.mp3'), { title: '盛夏', artist: '毛不易' });
  eq('解析 下划线分隔', parseFileName('/m/海阔天空_Beyond.mp3'), { title: '海阔天空', artist: 'Beyond' });
  eq('无分隔符 → null', parseFileName('/m/没有分隔符.mp3'), null);
  eq('歌手侧为空 → null', parseFileName('/m/只有歌名-.mp3'), null);
  eq('空路径 → null', parseFileName(''), null);
  eq('非字符串 → null', parseFileName(null), null);

  eq('歌手相同 → 2', artistClass('筷子兄弟', '筷子兄弟'), 2);
  eq('双向包含 → 2', artistClass('筷子兄弟', '筷子兄弟（男声）'), 2);
  eq('不相干 → 0', artistClass('Bongwater', '筷子兄弟'), 0);
  eq('单字符不算 → 0', artistClass('C', '筷子兄弟'), 0);
  eq('本地没歌手 → 1', artistClass('谁', ''), 1);

  // 歌名硬闸门：网易云模糊搜索会把同歌手的别的歌塞进来
  eq('歌名完全相同 → 通过', titleMatches('老男孩', '老男孩'), true);
  eq('带版本括号 → 通过', titleMatches('老男孩 (Live版)', '老男孩'), true);
  eq('带书名号 → 通过', titleMatches('老男孩（《老男孩》电影主题曲）', '老男孩'), true);
  eq('同歌手的别的歌 → 挡掉', titleMatches('小苹果 (live)', '老男孩'), false);
  eq('空歌名 → 挡掉', titleMatches('', '老男孩'), false);

  eq('歌手在歌名里 → 认', artistInTitle('老男孩 筷子兄弟', '筷子兄弟'), true);
  eq('歌手不在歌名里 → 不认', artistInTitle('老男孩', '筷子兄弟'), false);
  eq('单字符歌手不算', artistInTitle('老男孩 C', 'C'), false);

  eq('歌手+时长都很准 → 0.95', confidenceOf(2, 1200), 0.95);
  eq('歌手准、时长差大 → 0.88', confidenceOf(2, 60000), 0.88);
  eq('本地没歌手、时长很近 → 0.82', confidenceOf(1, 1500), 0.82);
  eq('本地没歌手、时长也远 → 0.55', confidenceOf(1, 60000), 0.55);
  eq('歌手明确不吻合 → 0.55（哪怕时长只差 1 秒）', confidenceOf(0, 1000), 0.55);

  // ⚠️ rankCandidates 可能返回**空数组**：候选全被歌名闸门剔掉。所以 scrape 里取
  // [0] 之前必须判空 —— 以前没判，空数组直接 TypeError，整首记成「插件内部错误」。
  const noneRanked = rankCandidates(
    [{ name: '完全不相干的歌', artists: [{ name: '别人' }], duration: 200000 }],
    '某歌手',
    '目标歌',
    200000,
  );
  eq('歌名都不像 → 候选被剔成空', noneRanked, []);

  eq('网络错误分类：429 → 限流', classifyNetError(new Error('HTTP 429')), 'RATE_LIMITED');
  eq('网络错误分类：超时', classifyNetError(new Error('请求超时')), 'TIMEOUT');
  eq('网络错误分类：连接重置', classifyNetError(new Error('ECONNRESET')), 'NETWORK');

  if (confidenceOf(2, 3000) < HIT) failures.push('歌手吻合的候选必须过阈值');
  if (confidenceOf(0, 1000) >= HIT) failures.push('歌手不吻合的候选不能过阈值（否则会写错歌）');
  if (confidenceOf(1, 1000) < HIT) failures.push('本地没歌手时应允许靠时长兜底');
  if (compareRank(rankKey(true, 9000, 0), rankKey(false, 0, 0)) >= 0) {
    failures.push('歌手吻合应优先于时长更近但歌手不吻合的');
  }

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
    log('请求不是合法 JSON：' + e.message);
    respond(buildError('', 'BAD_REQUEST', '请求不是合法 JSON：' + e.message, false));
    return;
  }

  if (req.action !== 'scrape') {
    respond(buildError(req.id, 'BAD_REQUEST', 'netease 只支持 action=scrape', false));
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
