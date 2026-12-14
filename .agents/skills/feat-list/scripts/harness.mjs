#!/usr/bin/env node
// music-robot harness 状态 CLI
// 用法: node .agents/skills/feat-list/scripts/harness.mjs --help
// 零依赖（Node 18+）。所有路径都从 harness/feature_list.json 往上找，不依赖当前目录。

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function findFeatureFile() {
  let dir = process.cwd();
  for (;;) {
    const p = path.join(dir, 'harness', 'feature_list.json');
    if (existsSync(p)) return p;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const fallback = path.resolve(HERE, '../../../../harness/feature_list.json');
  if (existsSync(fallback)) return fallback;
  console.error('找不到 harness/feature_list.json —— 请在 music-robot 仓库里运行这个脚本。');
  process.exit(1);
}

const FILE = findFeatureFile();
const PROGRESS_FILE = path.join(path.dirname(FILE), 'progress.md');

function fail(msg) {
  console.error('✗ ' + msg);
  process.exit(1);
}

function load() {
  let text;
  try { text = readFileSync(FILE, 'utf8'); }
  catch (e) { fail('读不了 ' + FILE + ': ' + e.message); }
  try { return JSON.parse(text); }
  catch (e) { fail('harness/feature_list.json 不是合法 JSON: ' + e.message); }
}

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function save(data) {
  data.updated = today();
  writeFileSync(FILE, JSON.stringify(data, null, 2) + '\n');
}

function byId(data, id) {
  return data.features.find((f) => f.id === id);
}

const SPEC = {
  list: { value: ['--status'], bool: ['--json'] },
  show: { value: [], bool: [] },
  next: { value: [], bool: [] },
  add: { value: ['--name', '--description', '--deps', '--status', '--evidence'], bool: [] },
  edit: { value: ['--status', '--evidence', '--name', '--description', '--deps'], bool: ['--active'] },
  progress: { value: ['--recent'], bool: ['--json'] },
};

function parseFlags(cmd, args) {
  const spec = SPEC[cmd];
  const opts = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const key = eq >= 0 ? a.slice(0, eq) : a;
    if (spec.value.includes(key)) {
      const v = eq >= 0 ? a.slice(eq + 1) : args[++i];
      if (v === undefined) fail('选项 ' + key + ' 缺少值');
      opts[key] = v;
    } else if (spec.bool.includes(key)) {
      opts[key] = true;
    } else {
      fail('未知选项: ' + a + '（--help 看用法）');
    }
  }
  return { opts, pos };
}

function counts(data) {
  const out = {};
  for (const f of data.features) out[f.status] = (out[f.status] || 0) + 1;
  return out;
}

function orderedCounts(data) {
  const c = counts(data);
  const legend = (data.legend && data.legend.status) || [];
  const order = [...legend, ...Object.keys(c).filter((s) => !legend.includes(s))];
  return order.filter((s) => c[s]).map((s) => s + ' ' + c[s]).join(' · ');
}

function displayWidth(value) {
  let width = 0;
  for (const ch of String(value)) {
    const cp = ch.codePointAt(0);
    const wide =
      cp >= 0x1100 &&
      (cp <= 0x115f ||
        cp === 0x2329 || cp === 0x232a ||
        (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe30 && cp <= 0xfe6f) ||
        (cp >= 0xff00 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x1f300 && cp <= 0x1faff));
    width += wide ? 2 : 1;
  }
  return width;
}

function padDisplay(value, width) {
  const text = String(value);
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

function printTable(headers, rows) {
  const widths = headers.map((header, i) =>
    Math.max(displayWidth(header), ...rows.map((row) => displayWidth(row[i]))),
  );
  const border = '  +' + widths.map((width) => '-'.repeat(width + 2)).join('+') + '+';
  console.log(border);
  console.log('  | ' + headers.map((header, i) => padDisplay(header, widths[i])).join(' | ') + ' |');
  console.log(border);
  for (const row of rows) {
    console.log('  | ' + row.map((value, i) => padDisplay(value, widths[i])).join(' | ') + ' |');
  }
  console.log(border);
}

function featureTables(data, wanted) {
  const legend = (data.legend && data.legend.status) || [];
  const statuses = new Set(data.features.map((f) => f.status));
  const order = [...legend, ...[...statuses].filter((s) => !legend.includes(s))];
  const statusRank = (status) =>
    status === 'in-progress' ? 0 : status === 'not-started' ? 1 : status === 'blocked' ? 2 : 3;
  const idNumber = (id) => Number(String(id).replace(/\D/g, '')) || 0;
  const rowsFor = (states) =>
    data.features
      .filter((f) => states.includes(f.status) && (!wanted || f.status === wanted))
      .sort((a, b) => {
        const byStatus = statusRank(a.status) - statusRank(b.status);
        if (byStatus !== 0) return byStatus;
        // feature_list has no per-item timestamp; higher feat ids are newer.
        return idNumber(b.id) - idNumber(a.id);
      })
      .map((f) => [f.id + (f.id === data.active_feature ? ' ★' : ''), f.status, f.name]);

  const activeRows = rowsFor(order.filter((s) => s !== 'done'));
  if (activeRows.length) {
    console.log('\n未完成 (in-progress / not-started)：' + activeRows.length + ' 项');
    printTable(['ID', '状态', '名称'], activeRows);
  }
  const doneRows = rowsFor(['done']);
  if (doneRows.length) {
    console.log('\n已完成：' + doneRows.length + ' 项');
    printTable(['ID', '状态', '名称'], doneRows);
  }
  return { activeRows, doneRows, unknown: [...statuses].filter((s) => !legend.includes(s)) };
}

function cmdList(args) {
  const { opts } = parseFlags('list', args);
  const data = load();
  if (opts['--json']) { console.log(JSON.stringify(data, null, 2)); return; }

  const legend = (data.legend && data.legend.status) || [];
  const unknown = [...new Set(data.features.map((f) => f.status).filter((s) => !legend.includes(s)))];
  const active = byId(data, data.active_feature);

  console.log(data.project + ' · feature_list · updated ' + data.updated);
  console.log('active: ' + data.active_feature + (active ? '  ' + active.name + ' (' + active.status + ')' : '  (找不到这个 id)'));
  console.log('计数: ' + orderedCounts(data));

  const order = [...legend, ...unknown];
  const wanted = opts['--status'];
  if (wanted !== undefined && !order.includes(wanted)) fail('没有 status = ' + wanted + ' 的 feature');

  featureTables(data, wanted);
  if (unknown.length) console.log('\n⚠ 不在 legend.status 的 status: ' + unknown.join(', '));
  if (data.legend && data.legend.rule) console.log('\n规则: ' + data.legend.rule);
}

function cmdShow(args) {
  const { pos } = parseFlags('show', args);
  const id = pos[0];
  if (!id) fail('用法: show <feat-xxx>');
  const data = load();
  const f = byId(data, id);
  if (!f) fail('没有 ' + id + ' —— 先 list 看看有哪些 id');

  console.log(f.id + ' · ' + f.name);
  console.log('status: ' + f.status + (data.active_feature === f.id ? '  (active_feature)' : ''));
  const deps = f.dependencies || [];
  console.log('dependencies: ' + (deps.length
    ? deps.map((d) => { const x = byId(data, d); return d + (x ? ' (' + x.status + ')' : ' (缺失)'); }).join(', ')
    : '（无）'));
  console.log('description: ' + f.description);
  console.log('evidence: ' + (f.evidence || '（空）'));
}

function cmdNext(args) {
  parseFlags('next', args);
  const data = load();
  const done = new Set(data.features.filter((f) => f.status === 'done').map((f) => f.id));
  const ready = data.features.filter((f) => f.status === 'not-started' && (f.dependencies || []).every((d) => done.has(d)));
  const notReady = data.features.filter((f) => f.status === 'not-started' && !ready.includes(f));

  console.log('active: ' + data.active_feature);
  console.log('可以开工（not-started 且依赖全部 done）:');
  if (!ready.length) console.log('  （没有）');
  for (const f of ready) console.log('  ' + f.id + '  ' + f.name);
  if (notReady.length) {
    console.log('\n还不能开工的 not-started:');
    for (const f of notReady) console.log('  ' + f.id + '  ' + f.name + '  ← 依赖: ' + f.dependencies.join(', '));
  }
  if (data.legend && data.legend.rule) console.log('\n' + data.legend.rule);
}

function parseDeps(v) {
  if (v === undefined) return [];
  const s = v.trim();
  if (!s) return [];
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

function validateDeps(data, deps, selfId) {
  for (const d of deps) {
    if (d === selfId) fail('依赖不能指向自己: ' + d);
    if (!byId(data, d)) fail('依赖不存在: ' + d + '（先 list 看 id）');
  }
}

function cmdAdd(args) {
  const { opts } = parseFlags('add', args);
  const name = (opts['--name'] || '').trim();
  const description = (opts['--description'] || '').trim();
  if (!name) fail('缺少 --name');
  if (!description) fail('缺少 --description');

  const data = load();
  const legend = (data.legend && data.legend.status) || [];
  const status = opts['--status'] || 'not-started';
  if (!legend.includes(status)) fail('status 必须是 legend.status 里的值: ' + legend.join(' / '));
  const evidence = opts['--evidence'] || '';
  if (status === 'done' && !evidence.trim()) fail('标 done 必须有 evidence');
  const deps = parseDeps(opts['--deps']);
  validateDeps(data, deps, null);

  let max = 0;
  for (const f of data.features) {
    const m = /^feat-(\d+)$/.exec(f.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  const id = 'feat-' + String(max + 1).padStart(3, '0');

  if (data.features.some((f) => f.name === name)) console.error('⚠ 已有同名 feature: ' + name + '（还是加上了）');

  data.features.push({ id, name, description, dependencies: deps, status, evidence });
  save(data);

  console.log('+ ' + id + '  ' + name);
  console.log('  status: ' + status);
  console.log('  dependencies: ' + (deps.length ? deps.join(', ') : '（无）'));
  console.log('  updated: ' + data.updated);
}

function cmdEdit(args) {
  const { opts, pos } = parseFlags('edit', args);
  const id = pos[0];
  if (!id) fail('用法: edit <feat-xxx> [--status …] [--evidence …] [--name …] [--description …] [--deps a,b] [--active]');
  const data = load();
  const f = byId(data, id);
  if (!f) fail('没有 ' + id + ' —— 先 list 看看有哪些 id');

  const changes = [];
  const statusBefore = f.status;

  if ('--status' in opts) {
    const legend = (data.legend && data.legend.status) || [];
    if (!legend.includes(opts['--status'])) fail('status 必须是 legend.status 里的值: ' + legend.join(' / '));
    if (f.status !== opts['--status']) changes.push('status: ' + f.status + ' → ' + opts['--status']);
    f.status = opts['--status'];
  }
  if ('--evidence' in opts) {
    if (f.evidence !== opts['--evidence']) changes.push('evidence: 已更新');
    f.evidence = opts['--evidence'];
  }
  if ('--name' in opts) {
    const v = opts['--name'].trim();
    if (!v) fail('--name 不能为空');
    if (f.name !== v) changes.push('name: ' + f.name + ' → ' + v);
    f.name = v;
  }
  if ('--description' in opts) {
    if (f.description !== opts['--description']) changes.push('description: 已更新');
    f.description = opts['--description'];
  }
  if ('--deps' in opts) {
    const deps = parseDeps(opts['--deps']);
    validateDeps(data, deps, f.id);
    if (JSON.stringify(f.dependencies) !== JSON.stringify(deps)) {
      changes.push('dependencies: ' + ((f.dependencies || []).join(', ') || '（无）') + ' → ' + (deps.join(', ') || '（无）'));
    }
    f.dependencies = deps;
  }
  if (opts['--active']) {
    if (data.active_feature !== f.id) changes.push('active_feature: ' + data.active_feature + ' → ' + f.id);
    data.active_feature = f.id;
  }

  if (f.status === 'done' && !(f.evidence || '').trim()) fail('标 done 必须有 evidence —— 加上 --evidence "实际跑过的命令 + 结果"');
  if (!changes.length) fail('没有字段发生变化，没写文件');

  save(data);
  console.log('✓ ' + f.id + ' 已更新（updated → ' + data.updated + '）');
  for (const c of changes) console.log('  ' + c);

  const ip = data.features.filter((x) => x.status === 'in-progress').map((x) => x.id);
  if (ip.length > 1) console.log('\n⚠ 现在有 ' + ip.length + ' 个 in-progress: ' + ip.join(', ') + ' —— 规则：一次只做一个 feature。');
  if (statusBefore !== 'done' && f.status === 'done' && data.active_feature === f.id) console.log('  active_feature 还指着它 —— 用 edit <下一个> --active 换掉。');
}

function cmdProgress(args) {
  const { opts } = parseFlags('progress', args);
  const data = load();
  let text = '';
  try { text = readFileSync(PROGRESS_FILE, 'utf8'); } catch (e) { /* 没这个文件就当空 */ }
  const lines = text.split(/\r?\n/);

  const headLines = [];
  lines.forEach((l, i) => { if (/^# progress\.md/.test(l)) headLines.push(i + 1); });

  const cur = [];
  const start = lines.findIndex((l) => /^##\s*当前状态\s*$/.test(l));
  if (start >= 0) {
    for (let i = start + 1; i < lines.length; i++) {
      const l = lines[i];
      if (/^#{1,3}\s/.test(l)) break;
      if (!l.trim()) continue;
      if (cur.length && !/^\s*[-*] |^\s*\d+\.\s/.test(l)) cur[cur.length - 1] += ' ' + l.trim();
      else cur.push(l.trim());
    }
  }

  const entries = [];
  const seen = new Set();
  lines.forEach((l) => {
    const m = /^#{2,4}\s+(\d{4}-\d{2}-\d{2})\s*·\s*(.+?)\s*$/.exec(l);
    if (!m) return;
    const key = m[1] + ' · ' + m[2];
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({ date: m[1], title: m[2] });
  });
  entries.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const recentN = opts['--recent'] === undefined ? 5 : Number(opts['--recent']);
  if (!Number.isFinite(recentN) || recentN < 0) fail('--recent 要是个非负数字');
  const recent = entries.slice(Math.max(0, entries.length - recentN)).reverse();

  const c = counts(data);
  const legend = (data.legend && data.legend.status) || [];
  const unknown = [...new Set(data.features.map((f) => f.status).filter((s) => !legend.includes(s)))];

  if (opts['--json']) {
    console.log(JSON.stringify({
      active_feature: data.active_feature,
      updated: data.updated,
      counts: c,
      current_status: cur,
      recent,
      total_entries: entries.length,
      duplicate_headers_at: headLines,
      unknown_statuses: unknown,
    }, null, 2));
    return;
  }

  const active = byId(data, data.active_feature);
  console.log('music-robot 进度');
  console.log('active: ' + data.active_feature + (active ? '  ' + active.name + ' (' + active.status + ')' : '  (找不到这个 id)'));
  console.log('计数: ' + orderedCounts(data));
  console.log('feature_list updated: ' + data.updated);
  console.log('');
  featureTables(data);
  console.log('');
  console.log('progress.md「当前状态」（可能是旧的，以 feature_list 为准）:');
  if (cur.length) for (const l of cur) console.log('  ' + l);
  else console.log('  （没找到「## 当前状态」）');
  console.log('');
  console.log('最近 ' + recent.length + ' 条记录（去重后共 ' + entries.length + ' 条，最新在前）:');
  if (recent.length) printTable(['日期', '记录'], recent.map((e) => [e.date, e.title]));
  else console.log('  （没有记录）');
  if (headLines.length > 1) console.log('\n⚠ progress.md 有 ' + headLines.length + ' 份重复的头部块（行 ' + headLines.join(', ') + '）—— 脚本已去重');
  if (unknown.length) console.log('\n⚠ status 不在 legend: ' + unknown.join(', '));
}

function help() {
  console.log([
    'music-robot harness 状态 CLI（零依赖，Node 18+）',
    '',
    '用法:',
    '  node .agents/skills/feat-list/scripts/harness.mjs list [--status <status>] [--json]',
    '  node .agents/skills/feat-list/scripts/harness.mjs show <feat-xxx>',
    '  node .agents/skills/feat-list/scripts/harness.mjs next',
    '  node .agents/skills/feat-list/scripts/harness.mjs add --name "…" --description "…" [--deps feat-001,feat-002] [--status <status>] [--evidence "…"]',
    '  node .agents/skills/feat-list/scripts/harness.mjs edit <feat-xxx> [--status <status>] [--evidence "…"] [--name "…"] [--description "…"] [--deps a,b] [--active]',
    '  node .agents/skills/feat-list/scripts/harness.mjs progress [--recent N] [--json]',
    '',
    '数据: harness/feature_list.json（唯一数据源）+ harness/progress.md（进度叙述）',
    'status 合法值来自 legend.status: done / in-progress / not-started / blocked',
  ].join('\n'));
}

const argv = process.argv.slice(2);
const cmd = argv[0];
if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') { help(); process.exit(0); }
const fn = { list: cmdList, show: cmdShow, next: cmdNext, add: cmdAdd, edit: cmdEdit, progress: cmdProgress }[cmd];
if (!fn) fail('未知命令: ' + cmd + '（--help 看用法）');
fn(argv.slice(1));
