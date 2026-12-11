#!/usr/bin/env node
// @music-robot
// {
//   "name": "yt-dlp",
//   "kind": "provider",
//   "protocol": 1,
//   "capabilities": ["download"],
//   "timeout_ms": 120000,
//   "max_concurrency": 1
// }
// @end
//
// 用 yt-dlp 下载音源（2026-11-07）。**只写 target_dir**，返回相对文件名。
//
// 车次：
//   1. bilisearch1:歌手 歌名 → 取第一条视频
//   2. yt-dlp -f 30280/bestaudio 下到 target_dir
//
// 为什么是 B 站：国内不翻墙能稳定拿到完整文件的，实际上就是它。
// 音质上限是 AAC 181~205k（B 站 DASH 只给 m4a），要真无损得换 Soulseek 那条线。
//
// 可选环境变量：
//   MR_YTDLP_BIN      默认 yt-dlp
//   MR_YTDLP_COOKIES  浏览器导出的 cookies.txt（B 站风控 412 时传它）
//
// 和二进制一样，cookies 也认**插件目录里的 `bin/cookies.txt`**：NAS 上给服务进程
// 加环境变量要改启动脚本，把文件丢进 bin/ 明显更省事（2026-12 用户 412 后加的）。
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execFileSync } = require('child_process');

// 二进制优先用**插件目录里自带的那份**（`bin/yt-dlp`），其次才走 PATH。
// 这样插件能整包搬走：换台机器只要把 yt-dlp/ 这个目录拷过去，不要求宿主先装 yt-dlp。
const BUNDLED = path.join(__dirname, 'bin', 'yt-dlp');
const BIN =
  process.env.MR_YTDLP_BIN || (fs.existsSync(BUNDLED) ? BUNDLED : 'yt-dlp');
// B 站风控（HTTP 412）时最省事的解法：直接借浏览器里的登录态。
// 优先级：环境变量 > 插件目录 bin/cookies.txt >（不传）。
const BUNDLED_COOKIES = path.join(__dirname, 'bin', 'cookies.txt');
const COOKIES =
  process.env.MR_YTDLP_COOKIES ||
  (fs.existsSync(BUNDLED_COOKIES) ? BUNDLED_COOKIES : '');
const COOKIES_BROWSER = process.env.MR_YTDLP_COOKIES_FROM_BROWSER || '';
// B 站会对默认 UA 做风控（HTTP 412）。带一个正经 Chrome UA 就能过 —— 实测。
const UA =
  process.env.MR_YTDLP_USER_AGENT ||
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function respond(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function ytdlp(args, timeoutMs) {
  return execFileSync(BIN, args, {
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/// B 站风控的 412 经常是**瞬时的**（同一 IP 短时间打多了）。重试一次、间隔 4 秒，
/// 能把「一次失败就得等人再点一次」变成「多数时候自己就过了」。
function ytdlpRetry(args, timeoutMs) {
  try {
    return ytdlp(args, timeoutMs);
  } catch (e) {
    const text = String((e && e.stderr) || (e && e.message) || e);
    if (!/412|Precondition Failed/.test(text)) throw e;
    const until = Date.now() + 4000;
    while (Date.now() < until) {
      // 同步等待：插件是同步处理的，这里是唯一不引入异步复杂度的地方
      try {
        execFileSync('sleep', ['4']);
      } catch {
        break;
      }
    }
    return ytdlp(args, timeoutMs);
  }
}

// stderr 末尾几行才是真错误（前面常是 "版本太旧" 这类 warning）。
function tail(text, n) {
  const s = String(text || '').trim();
  return s.length > n ? '…' + s.slice(-n) : s;
}

function fail(req, code, message) {
  respond({ id: req.id, protocol: 1, action: req.action, ok: false, error: { code, message } });
}

function handle(req) {
  if (req.action !== 'download') {
    fail(req, 'BAD_REQUEST', 'yt-dlp 插件只处理 download');
    return;
  }
  const song = req.song || {};
  const target = req.target_dir;
  const query = [song.artist, song.title].filter(Boolean).join(' ').trim();
  if (!query) {
    fail(req, 'BAD_REQUEST', '没有歌名/歌手，无法搜索');
    return;
  }
  const cookieArgs = COOKIES
    ? ['--cookies', COOKIES]
    : COOKIES_BROWSER
      ? ['--cookies-from-browser', COOKIES_BROWSER]
      : [];

  // ① 搜索（B 站）：一次拿 8 条，**挑最像原曲的一条**。
  //
  // 为什么不能直接取第一条：B 站搜「稻香」第一条经常是翻唱/治愈版/钢琴版，
  // 下回来标题都对不上（实测把「稻香(治愈版)」当成原曲收进了库）。
  const COVER_WORDS = [
    '翻唱', 'cover', '翻自', '改编', 'remix', 'dj', '伴奏', 'instrumental',
    '钢琴', '吉他', '纯音乐', '治愈', '睡前', '女声', '男声', '童声', '童音',
    '片段', '剪辑', '串烧', '合集', '教程', '教学', 'reaction', '升调', '降调',
    '慢速', '加速', '扩列', 'live', '现场',
  ];
  const wanted = (song.title || '').toLowerCase().replace(/\s+/g, '');
  function score(entry) {
    const t = (entry.title || '').toLowerCase();
    let s = 0;
    if (wanted && t.replace(/\s+/g, '').includes(wanted)) s += 10;
    for (const w of COVER_WORDS) if (t.includes(w)) s -= 4;
    // 时长越接近「正常歌曲」（2~7 分钟）越可信。
    //
    // < 90 秒的重罚：B 站搜「庙堂之外」第一条是 33 秒的「音乐会现场片段」，
    // 下回来只有半句歌 —— 实测用户当场发现「音频只有 25 秒」。
    if (typeof entry.duration === 'number') {
      if (entry.duration >= 90 && entry.duration <= 600) s += 3;
      else if (entry.duration >= 60) s -= 2;
      else s -= 12; // 片段 / 试听 / 短剪
    }
    return s;
  }
  let entry;
  try {
    const raw = ytdlpRetry(
      ['-J', '--no-warnings', '--user-agent', UA, '--flat-playlist', ...cookieArgs, 'bilisearch8:' + query],
      60000,
    );
    const meta = JSON.parse(raw);
    // flat-playlist 只回 id/url，**没有标题也没有时长**（实测），所以上面那套打分
    // 以前其实从没生效过 —— 永远是第一条。现在给前几条补一次详情（每条 1~2 秒），
    // 拿到真实标题/时长再打分。
    // 人点过「不要这条」的音源，这次直接跳过（服务端会传下来）。
    const excluded = (req.options && req.options.exclude_urls) || [];
    const norm = (u) => String(u || '').replace(/\/$/, '').split('?')[0];
    const banned = new Set(excluded.map(norm));
    const all = (meta.entries || [])
      .filter((e) => e && e.url && !banned.has(norm(e.url)))
      .slice(0, 3);
    const detailed = all.map((e) => {
      try {
        // 每条之间歇一下：B 站对连续请求非常敏感（实测很容易 412）
        try { execFileSync('sleep', ['0.4']); } catch { /* 没有 sleep 就算了 */ }
        const info = JSON.parse(
          ytdlp(['-J', '--no-warnings', '--user-agent', UA, ...cookieArgs, e.url], 30000),
        );
        return { ...e, title: info.title || '', duration: info.duration ?? null };
      } catch (err) {
        process.stderr.write('detail failed: ' + e.url + ' ' + tail(err.message, 80) + '\n');
        return e;
      }
    });
    // 剔掉「明显是片段」的（时长已知且 < 60 秒）；全被剔掉时退回原始列表，
    // 免得「B 站只有片段」时整首什么都没有。
    const full = detailed.filter((e) => !(typeof e.duration === 'number' && e.duration < 60));
    const entries = (full.length ? full : detailed).slice().sort((a, b) => score(b) - score(a));
    entry = entries[0];
    if (entry) {
      process.stderr.write(
        'picked: ' + (entry.title || '?') + ' (' + (entry.duration ?? '?') + 's, score ' + score(entry) + ')\n',
      );
    }
  } catch (e) {
    const msg = tail((e && e.stderr) || (e && e.message) || e, 400);
    fail(req, /412/.test(msg) ? 'RATE_LIMITED' : 'NETWORK', '搜索失败：' + msg);
    return;
  }
  if (!entry) {
    fail(req, 'NOT_FOUND', 'B 站没有搜到：' + query);
    return;
  }

  // ② 下载纯音频流再转 mp3。
  //
  // 30280 = B 站最高一档 AAC(~192k)，没有就退化到 bestaudio。
  // **必须落成 mp3**：我们自己的标签引擎不认 m4a（MP4 容器），扫描入库也会读不出来，
  // 所以这里让 yt-dlp 用 ffmpeg 转一次。AAC→MP3 是有损转有损（只掉一点点），
  // 比「下回来入不了库」强得多。
  const tpl = path.join(target, '%(id)s.%(ext)s');
  try {
    ytdlp(
      [
        '-f', '30280/bestaudio',
        '-x', '--audio-format', 'mp3', '--audio-quality', '0',
        '--user-agent', UA,
        '--no-playlist', '--no-progress', ...cookieArgs, '-o', tpl, entry.url,
      ],
      180000,
    );
  } catch (e) {
    const msg = tail((e && e.stderr) || (e && e.message) || e, 400);
    fail(req, 'NETWORK', '下载失败：' + msg);
    return;
  }

  // ③ 找出落下来的文件（名字由 yt-dlp 决定，不能猜）
  const files = fs
    .readdirSync(target)
    .filter((f) => /\.(m4a|mp4|webm|opus|mp3|flac|wav)$/i.test(f))
    .map((f) => ({ f, mtime: fs.statSync(path.join(target, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (files.length === 0) {
    fail(req, 'INTERNAL', 'yt-dlp 没有产出音频文件');
    return;
  }
  respond({
    id: req.id,
    protocol: 1,
    action: req.action,
    ok: true,
    file_path: files[0].f,
    source_url: entry.url,
  });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let req;
  try {
    req = JSON.parse(text);
  } catch (e) {
    process.stderr.write('bad json: ' + e.message + '\n');
    return;
  }
  try {
    handle(req);
  } catch (e) {
    fail(req, 'INTERNAL', String((e && e.message) || e));
  }
});
