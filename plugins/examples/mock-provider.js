#!/usr/bin/env node
// @music-robot
// {
//   "name": "mock-provider",
//   "kind": "provider",
//   "protocol": 1,
//   "capabilities": ["download"],
//   "timeout_ms": 20000,
//   "max_concurrency": 1
// }
// @end
//
// 假下载插件：**不联网**，现场生成一段 2 秒静音 WAV 放进 target_dir，
// 用来把「触发 → 下载 → staging → 刮削 → 待确认」这条链跑通（e2e / 单测用）。
//
// 协议：stdin 一行一个 JSON 请求，stdout 一行一个 JSON 响应；响应必须原样回显 id 与 action。
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

function respond(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

/// 生成一个 8kHz / 8bit / 单声道的静音 WAV（44 字节头 + PCM 数据）。
function silentWav(seconds) {
  const rate = 8000;
  const samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples, 0);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate, 28); // byte rate = rate * 1 * 1
  buf.writeUInt16LE(1, 32); // block align
  buf.writeUInt16LE(8, 34); // bits per sample
  buf.write('data', 36);
  buf.writeUInt32LE(samples, 40);
  // 8bit PCM 的静音是 128，全 0 是最大负值，会听起来像电流声
  buf.fill(128, 44);
  return buf;
}

function handle(req) {
  const base = { id: req.id, protocol: 1, action: req.action };
  if (req.action !== 'download') {
    respond(Object.assign(base, {
      ok: false,
      error: { code: 'BAD_REQUEST', message: 'mock-provider 只处理 download' },
    }));
    return;
  }
  const dir = req.target_dir;
  const name = 'mock-' + (req.id || 'req') + '.wav';
  fs.writeFileSync(path.join(dir, name), silentWav(2));
  respond(Object.assign(base, {
    ok: true,
    file_path: name, // 相对 target_dir
    format: 'wav',
    bitrate: 64000,
    duration_ms: 2000,
  }));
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
    respond({ id: req.id, protocol: 1, action: req.action, ok: false, error: { code: 'INTERNAL', message: String(e && e.message || e) } });
  }
});