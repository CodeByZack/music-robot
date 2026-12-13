(function () {
  'use strict';

  var SONGS = [
    { id: 1, title: '与爱', artist: '张靓颖', album: '宁安如梦 影视原声带', fmt: 'MP3 324', dur: '4:18' },
    { id: 2, title: '终于等到你', artist: '张靓颖', album: '第七感', fmt: 'MP3 321', dur: '4:55' },
    { id: 3, title: '如果爱下去', artist: '张靓颖', album: 'The One', fmt: 'WAV', dur: '4:26' },
    { id: 4, title: '可不可以', artist: '张紫豪', album: '可不可以', fmt: 'MP3 324', dur: '4:12' },
    { id: 5, title: '字字句句 (Live版)', artist: '张碧晨 / 王赫野', album: '天赐的声音第四季 第3期', fmt: 'MP3 369', dur: '4:52' },
    { id: 6, title: '老男孩', artist: '筷子兄弟', album: '父亲', fmt: 'MP3 320', dur: '4:57' },
    { id: 7, title: '华夏传说', artist: '凤凰传奇', album: '华夏传说', fmt: 'FLAC', dur: '4:31' },
    { id: 8, title: '牵丝戏', artist: '银临', album: '腐草为萤', fmt: 'FLAC', dur: '4:23' }
  ];

  var ALBUMS = [
    { id: 'ningan', title: '宁安如梦 影视原声带', artist: '张靓颖', year: '2023', songs: [0, 2, 4] },
    { id: 'qise', title: '第七感', artist: '张靓颖', year: '2014', songs: [1, 5] },
    { id: 'theone', title: 'The One', artist: '张靓颖', year: '2006', songs: [2, 6] },
    { id: 'tianci', title: '天赐的声音第四季 第3期', artist: '张碧晨 / 王赫野', year: '2024', songs: [3, 4, 7] }
  ];

  var ARTISTS = [
    { id: 'zly', name: '张靓颖', songs: [0, 1, 2] },
    { id: 'zzh', name: '张紫豪', songs: [3] },
    { id: 'zbc', name: '张碧晨', songs: [4] },
    { id: 'fh', name: '凤凰传奇', songs: [6] }
  ];

  var PLAYLISTS = [
    { id: 'p1', name: '深夜开车', songs: [0, 5, 6, 7] },
    { id: 'p2', name: '华语女声', songs: [0, 1, 3, 4] },
    { id: 'p3', name: '周末循环', songs: [2, 6] }
  ];

  var HISTORY = [
    { i: 4, day: '今天', time: '21:04' },
    { i: 1, day: '今天', time: '20:12' },
    { i: 0, day: '昨天', time: '23:40' },
    { i: 6, day: '昨天', time: '19:02' },
    { i: 3, day: '更早', time: '18:20' }
  ];

  var LYRICS = [
    '灯火阑珊 梦里又见你',
    '一城风絮 半生回忆',
    '谁把流年 写成了别离',
    '我提笔 却写不出结局',
    '若此生 还能再相遇',
    '愿把山河 都赠予你',
    '这一句 藏在风里',
    '等不到 你的回音',
    '灯火阑珊 梦里又见你',
    '一城风絮 半生回忆'
  ];

  var S = {
    current: 4,
    playing: true,
    favorites: { 1: true, 5: true },
    sheet: null,
    toast: '',
    toastTimer: null,
    search: '',
    lyrics: false,
    libTab: 'songs',
    collectionTab: 'favorites'
  };

  var TAB_ROUTES = { '/home': 1, '/library': 1, '/search': 1, '/me': 1 };
  var BACK = { '/album': '/library', '/artist': '/library', '/playlists': '/home', '/playlist': '/playlists', '/collection': '/home' };

  var ICONS = {
    home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    library: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
    list: '<path d="M21 15V6"/><path d="M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/><path d="M12 12H3"/><path d="M16 6H3"/><path d="M12 18H3"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    shuffle: '<path d="m18 14 4 4-4 4"/><path d="m18 2 4 4-4 4"/><path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m2 6 14 14"/>',
    volume: '<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5Z"/><path d="M16 9a5 5 0 0 1 0 6"/>',
    server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    lyrics: '<path d="M4 7h10"/><path d="M4 12h7"/><path d="M4 17h5"/><path d="M17 6v11"/><circle cx="19" cy="19" r="2"/>'
  };

  var SOLID = {
    play: '<path d="M7 4.5v15l13-7.5Z"/>',
    pause: '<rect x="6" y="4" width="4.5" height="16" rx="1.2"/><rect x="13.5" y="4" width="4.5" height="16" rx="1.2"/>',
    next: '<path d="M5 4.5v15l11-7.5Z"/><rect x="18" y="4" width="2.2" height="16" rx="1"/>',
    prev: '<path d="M19 4.5v15L8 12Z"/><rect x="3.8" y="4" width="2.2" height="16" rx="1"/>',
    heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>'
  };

  function icon(name, size, cls) {
    return '<svg class="ico ' + (cls || '') + '" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  function solid(name, size) {
    return '<svg class="ico" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">' + (SOLID[name] || '') + '</svg>';
  }

  function esc(v) {
    return String(v).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function cov(seed, size, cls) {
    var n = size ? ' style="width:' + size + 'px;height:' + size + 'px"' : '';
    return '<div class="cover c' + ((seed % 4) + 1) + (cls ? ' ' + cls : '') + '"' + n + '>' + icon('music', Math.round((size || 120) * 0.34)) + '</div>';
  }

  function covFluid(seed) {
    return '<div class="cover c' + ((seed % 4) + 1) + '">' + icon('music', 40) + '</div>';
  }

  function route() {
    var raw = location.hash.replace(/^#/, '') || '/connect';
    var at = raw.indexOf('?');
    var full = at < 0 ? raw : raw.slice(0, at);
    var q = {};
    if (at >= 0) {
      raw.slice(at + 1).split('&').forEach(function (part) {
        var kv = part.split('=');
        if (!kv[0]) return;
        q[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
      });
    }
    var parts = full.split('/');
    var base = full;
    var id = '';
    if (parts.length >= 3 && (parts[1] === 'album' || parts[1] === 'artist' || parts[1] === 'playlist')) {
      base = '/' + parts[1];
      id = decodeURIComponent(parts[2]);
    }
    return { path: base, full: full, id: id, q: q };
  }

  function go(path) { location.hash = path; }

  function back() {
    var r = route();
    var target = BACK[r.path] || '/home';
    go(target);
  }

  function showToast(msg) {
    S.toast = msg;
    render();
    if (S.toastTimer) clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () {
      S.toast = '';
      var t = document.querySelector('.toast');
      if (t) t.remove();
    }, 1400);
  }

  function statusBar() {
    return '<div class="statusbar"><span>9:41</span><span class="status-icons">' +
      '<svg width="18" height="12" viewBox="0 0 18 12" fill="currentColor" aria-hidden="true"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="6" width="3" height="6" rx="1"/><rect x="10" y="3.5" width="3" height="8.5" rx="1"/><rect x="15" y="1" width="3" height="11" rx="1"/></svg>' +
      '<svg width="16" height="12" viewBox="0 0 16 12" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M1 4.5a10 10 0 0 1 14 0"/><path d="M3.6 7.2a6.4 6.4 0 0 1 8.8 0"/><circle cx="8" cy="10.2" r="1" fill="currentColor" stroke="none"/></svg>' +
      '<svg width="25" height="12" viewBox="0 0 25 12" fill="none" aria-hidden="true"><rect x="0.5" y="0.5" width="21" height="11" rx="3" stroke="currentColor" opacity=".45"/><rect x="2.5" y="2.5" width="15" height="7" rx="1.6" fill="currentColor"/><path d="M23 4v4a2 2 0 0 0 0-4Z" fill="currentColor" opacity=".5"/></svg>' +
      '</span></div>';
  }

  function tabbar(active) {
    var items = [
      { to: '/home', label: '首页', icon: 'home' },
      { to: '/library', label: '曲库', icon: 'library' },
      { to: '/search', label: '搜索', icon: 'search' },
      { to: '/me', label: '我的', icon: 'user' }
    ];
    return '<nav class="tabbar" aria-label="主导航">' + items.map(function (it) {
      return '<button class="tab' + (it.to === active ? ' on' : '') + '" data-go="' + it.to + '">' + icon(it.icon, 22) + '<span>' + it.label + '</span></button>';
    }).join('') + '</nav>';
  }

  function mini() {
    var s = SONGS[S.current];
    return '<div class="mini" data-go="/player" role="button" tabindex="0" aria-label="打开播放页">' + cov(S.current, 40) +
      '<span class="grow" style="text-align:left"><span class="ttl ellipsis" style="display:block">' + esc(s.title) + '</span><span class="sub ellipsis" style="display:block">' + esc(s.artist) + '</span></span>' +
      '<button class="iconbtn small" data-toggle="1" aria-label="' + (S.playing ? '暂停' : '播放') + '">' + solid(S.playing ? 'pause' : 'play', 20) + '</button>' +
      '<button class="iconbtn small" data-next="1" aria-label="下一首">' + solid('next', 18) + '</button>' +
      '</div>';
  }

  function chromeFor(r) {
    var html = '';
    var needsMini = r.path !== '/connect' && r.path !== '/player' && r.path !== '/queue';
    if (needsMini) html += mini();
    if (TAB_ROUTES[r.path]) html += tabbar(r.path);
    return html;
  }

  function appbar(title, actions) {
    return '<div class="appbar"><button class="iconbtn" data-back="1" aria-label="返回">' + icon('chevronLeft', 22) + '</button><h1>' + esc(title) + '</h1><span class="spacer"></span>' + (actions || '') + '</div>';
  }

  function songRow(s, i, opts) {
    opts = opts || {};
    var active = S.current === i;
    return '<div class="song' + (active ? ' on' : '') + '" data-play="' + i + '">' + cov(i, 44) +
      '<div class="grow"><div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + (active ? ' · 正在播放' : '') + '</div></div>' +
      (opts.hideDur ? '' : '<span class="dur">' + s.dur + '</span>') +
      '<button class="iconbtn small muted" data-sheet="' + i + '" aria-label="更多操作">' + icon('more', 20) + '</button></div>';
  }

  function trackRow(s, i, n) {
    return '<div class="song" data-play="' + i + '"><span class="num">' + pad(n) + '</span>' +
      '<div class="grow"><div class="ttl ellipsis' + (S.current === i ? '" style="color:var(--primary)' : '') + '">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + '</div></div>' +
      '<span class="dur">' + s.dur + '</span></div>';
  }

  function sectionHead(title, linkText, href) {
    return '<div class="sec-head"><h2 class="h2">' + title + '</h2>' + (href ? '<button class="link" data-go="' + href + '">' + linkText + '</button>' : '') + '</div>';
  }

  function emptyState(title, hint, actionLabel, actionGo) {
    return '<div class="state"><div class="glyph">' + icon('music', 26) + '</div><h2 class="h2">' + title + '</h2><p class="sub">' + hint + '</p>' +
      (actionLabel ? '<button class="btn ghost sm" data-go="' + actionGo + '">' + actionLabel + '</button>' : '') + '</div>';
  }

  function errorState() {
    return '<div class="state"><div class="glyph">' + icon('server', 26) + '</div><h2 class="h2">连不上服务器</h2><p class="sub">检查 NAS 是否开机、地址和端口是否正确，然后重试。</p><button class="btn ghost sm" data-go="/library">重试</button></div>';
  }

  function connect(r) {
    return '<div class="connect"><div class="scroll"><div class="connect-inner">' +
      '<div class="logo"><img src="../../apps/web/public/icon-192.png" alt="Music Robot"></div>' +
      '<h1 class="h1">music-robot</h1><p class="sub">连接你的音乐库</p>' +
      '<label class="field-label" for="server">服务器地址</label>' +
      '<div class="field"><input id="server" value="192.168.1.10:8080" autocomplete="off" spellcheck="false"></div>' +
      '<label class="field-label" for="username">用户名</label>' +
      '<div class="field"><input id="username" value="admin" autocomplete="username"></div>' +
      '<label class="field-label" for="password">密码</label>' +
      '<div class="field"><input id="password" type="password" value="password123" autocomplete="current-password"></div>' +
      '<button class="btn primary full" data-go="/home">登录</button>' +
      '<p class="hint">首次使用？请先在电脑上创建管理员账号<br>音乐库由服务端管理，手机端只负责听</p>' +
      '</div></div></div>';
  }

  function home(r) {
    var recent = SONGS.slice(0, 5);
    var albums = ALBUMS.slice(0, 4);
    return '<div class="scroll"><div class="home-head"><h1 class="h1">晚上好</h1><p class="sub">共 8 首歌曲 · 听过 23 次</p></div>' +
      '<section class="sec">' + sectionHead('最近播放', '全部', '/collection?tab=history') +
      '<div class="hrow">' + recent.map(function (s, i) {
        return '<button class="recent" data-play="' + i + '" style="text-align:left">' + cov(i, 132) + '<div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + '</div></button>';
      }).join('') + '</div></section>' +
      '<section class="sec">' + sectionHead('最近添加', '全部', '/library?tab=albums') +
      '<div class="grid2">' + albums.map(function (a, i) {
        return '<button class="albumcard" data-go="/album/' + a.id + '" style="text-align:left">' + covFluid(i) + '<div class="ttl ellipsis">' + esc(a.title) + '</div><div class="sub ellipsis">' + esc(a.artist) + '</div></button>';
      }).join('') + '</div></section>' +
      '<section class="sec">' + sectionHead('我的歌单', '全部', '/playlists') +
      '<div class="hrow">' + PLAYLISTS.map(function (p, i) {
        return '<button class="plcard" data-go="/playlist/' + p.id + '" style="text-align:left">' + cov(i + 2, 104) + '<div class="ttl ellipsis">' + esc(p.name) + '</div><div class="sub">' + p.songs.length + ' 首</div></button>';
      }).join('') + '</div></section></div>';
  }

  function library(r) {
    var tab = r.q.tab || S.libTab || 'songs';
    var state = r.q.state;
    var body = '';
    if (state === 'error') {
      body = errorState();
    } else if (state === 'empty') {
      body = emptyState('曲库还是空的', '还没有导入任何歌曲。去电脑上添加曲库根并扫描一次，这里就会出现。', '刷新', '/library');
    } else if (tab === 'albums') {
      body = '<div class="grid2" style="padding-top:6px">' + ALBUMS.map(function (a, i) {
        return '<button class="albumcard" data-go="/album/' + a.id + '" style="text-align:left">' + covFluid(i) + '<div class="ttl ellipsis">' + esc(a.title) + '</div><div class="sub ellipsis">' + esc(a.artist) + '</div></button>';
      }).join('') + '</div>';
    } else if (tab === 'artists') {
      body = '<div>' + ARTISTS.map(function (a, i) {
        return '<button class="artist-row" data-go="/artist/' + a.id + '" style="width:100%;text-align:left">' + cov(i + 1, 44, 'round') + '<span class="grow"><span class="ttl ellipsis" style="display:block">' + esc(a.name) + '</span><span class="sub">' + a.songs.length + ' 首歌曲</span></span><span class="count">查看</span></button>';
      }).join('') + '</div>';
    } else {
      body = '<div class="lib-tools"><span class="sort">最近添加 ' + icon('chevronDown', 14) + '</span><span>8 首 · 共 3 小时 12 分</span></div>' +
        SONGS.map(function (s, i) { return songRow(s, i); }).join('');
    }
    return '<div class="page-head"><h1 class="h1">音乐库</h1><p class="sub">' + (state === 'empty' ? '还没有歌曲' : state === 'error' ? '读取失败' : '共 8 首歌曲 · 4 张专辑 · 4 位歌手') + '</p></div>' +
      '<div class="segmented"><button class="' + (tab === 'songs' ? 'on' : '') + '" data-go="/library?tab=songs">歌曲</button><button class="' + (tab === 'albums' ? 'on' : '') + '" data-go="/library?tab=albums">专辑</button><button class="' + (tab === 'artists' ? 'on' : '') + '" data-go="/library?tab=artists">歌手</button></div>' +
      '<div class="scroll">' + body + '<div style="height:8px"></div></div>';
  }

  function album(r) {
    var a = ALBUMS.filter(function (x) { return x.id === r.id; })[0];
    if (!a) return appbar('专辑') + emptyState('找不到这张专辑', '它可能被移除或重命名了。', '回音乐库', '/library');
    var songs = a.songs.map(function (idx) { return SONGS[idx]; });
    return appbar('专辑') + '<div class="scroll"><div class="album-hero">' + cov(ALBUMS.indexOf(a), 208, 'big') +
      '<h1 class="h1">' + esc(a.title) + '</h1><div class="sub">' + esc(a.artist) + '</div><div class="cap">' + a.year + ' · ' + songs.length + ' 首</div></div>' +
      '<div class="detail-actions"><button class="btn primary grow" data-play="' + a.songs[0] + '">' + solid('play', 18) + '播放全部</button><button class="btn ghost" data-play="' + a.songs[a.songs.length - 1] + '">' + icon('shuffle', 18) + '随机</button></div>' +
      '<div>' + songs.map(function (s, i) { return trackRow(s, a.songs[i], i + 1); }).join('') + '</div><div style="height:16px"></div></div>';
  }

  function artist(r) {
    var a = ARTISTS.filter(function (x) { return x.id === r.id; })[0];
    if (!a) return appbar('歌手') + emptyState('找不到这位歌手', '换一个入口再试试。', '回音乐库', '/library');
    var songs = a.songs.map(function (idx) { return SONGS[idx]; });
    return appbar('歌手') + '<div class="scroll"><div class="artist-hero">' + cov(ARTISTS.indexOf(a), 116, 'round') +
      '<h1 class="h1">' + esc(a.name) + '</h1><div class="sub">' + songs.length + ' 首歌曲 · 1 张专辑</div></div>' +
      '<div class="detail-actions"><button class="btn primary grow" data-play="' + a.songs[0] + '">' + solid('play', 18) + '播放全部</button><button class="btn ghost" data-play="' + a.songs[a.songs.length - 1] + '">' + icon('shuffle', 18) + '随机</button></div>' +
      sectionHead('热门歌曲', '', '') +
      '<div>' + songs.map(function (s, i) { return trackRow(s, a.songs[i], i + 1); }).join('') + '</div>' +
      sectionHead('专辑', '', '') + '<div class="hrow">' + ALBUMS.map(function (al, i) {
        return '<button class="plcard" data-go="/album/' + al.id + '" style="text-align:left">' + cov(i, 104) + '<div class="ttl ellipsis">' + esc(al.title) + '</div><div class="sub">' + al.year + '</div></button>';
      }).join('') + '</div><div style="height:20px"></div></div>';
  }

  function searchResultsHtml() {
    var q = S.search.trim();
    if (!q) {
      return '<div class="sec-head"><h2 class="h2">最近搜索</h2></div><div class="chips">' +
        ['张靓颖', '老男孩', '宁安如梦', '凤凰传奇', '字字句句'].map(function (t) {
          return '<button class="chip" data-chip="' + t + '">' + t + '</button>';
        }).join('') + '</div>' +
        '<div class="sec-head" style="padding-top:22px"><h2 class="h2">常听歌手</h2></div>' +
        '<div>' + ARTISTS.slice(0, 3).map(function (a, i) {
          return '<button class="artist-row" data-go="/artist/' + a.id + '" style="width:100%;text-align:left">' + cov(i, 44, 'round') + '<span class="grow"><span class="ttl ellipsis" style="display:block">' + esc(a.name) + '</span><span class="sub">' + a.songs.length + ' 首歌曲</span></span>' + icon('chevronRight', 16) + '</button>';
        }).join('') + '</div>';
    }
    var songs = SONGS.filter(function (s) { return (s.title + s.artist + s.album).toLowerCase().indexOf(q.toLowerCase()) >= 0; });
    var albums = ALBUMS.filter(function (a) { return (a.title + a.artist).toLowerCase().indexOf(q.toLowerCase()) >= 0; });
    var artists = ARTISTS.filter(function (a) { return a.name.toLowerCase().indexOf(q.toLowerCase()) >= 0; });
    if (!songs.length && !albums.length && !artists.length) {
      return emptyState('没有找到「' + esc(q) + '」', '换个关键词，或者确认这首歌已经扫描进库。', '', '');
    }
    var html = '';
    if (songs.length) {
      html += '<div class="result-group"><div class="sec-head"><h2 class="h2">歌曲</h2><span class="cap">' + songs.length + ' 个结果</span></div>' +
        songs.slice(0, 3).map(function (s) { return songRow(s, SONGS.indexOf(s)); }).join('') + '</div>';
    }
    if (albums.length) {
      html += '<div class="result-group"><div class="sec-head"><h2 class="h2">专辑</h2></div><div class="grid2" style="padding-top:2px">' + albums.slice(0, 2).map(function (a, i) {
        return '<button class="albumcard" data-go="/album/' + a.id + '" style="text-align:left">' + covFluid(i) + '<div class="ttl ellipsis">' + esc(a.title) + '</div><div class="sub ellipsis">' + esc(a.artist) + '</div></button>';
      }).join('') + '</div></div>';
    }
    if (artists.length) {
      html += '<div class="result-group"><div class="sec-head"><h2 class="h2">歌手</h2></div>' + artists.map(function (a, i) {
        return '<button class="artist-row" data-go="/artist/' + a.id + '" style="width:100%;text-align:left">' + cov(i, 44, 'round') + '<span class="grow"><span class="ttl" style="display:block">' + esc(a.name) + '</span><span class="sub">' + a.songs.length + ' 首歌曲</span></span></button>';
      }).join('') + '</div>';
    }
    return html;
  }

  function search(r) {
    if (r.q.q !== undefined) S.search = r.q.q;
    return '<div style="padding-top:4px"></div><div class="search-head"><div class="search-box">' + icon('search', 18) +
      '<input id="search-input" placeholder="搜索歌曲 / 歌手 / 专辑" value="' + esc(S.search) + '" autocomplete="off" spellcheck="false"></div><button class="link" data-go="/home">取消</button></div>' +
      '<div class="scroll" id="search-results">' + searchResultsHtml() + '<div style="height:8px"></div></div>';
  }

  function toggleLyrics() {
    S.lyrics = !S.lyrics;
    var stage = document.querySelector('.player-stage');
    if (!stage) return;
    stage.setAttribute('data-lyrics', S.lyrics ? '1' : '0');
    var btn = document.querySelector('[data-lyrics-btn]');
    if (btn) {
      btn.classList.toggle('on', S.lyrics);
      btn.setAttribute('aria-label', S.lyrics ? '收起歌词' : '展开歌词');
    }
    if (S.lyrics) centerLyrics();
  }

  function centerLyrics() {
    var box = document.querySelector('.lyrics-scroll');
    if (!box) return;
    var on = box.querySelector('p.on');
    if (!on) return;
    box.scrollTop = Math.max(0, on.offsetTop - box.clientHeight / 2 + on.offsetHeight / 2);
  }

  function player(r) {
    var s = SONGS[S.current];
    var lyrics = S.lyrics || r.q.lyrics === '1';
    if (r.q.lyrics === '1') S.lyrics = true;
    var stage = '<div class="player-stage" data-lyrics="' + (lyrics ? '1' : '0') + '">' +
      '<button class="stage-cover" data-lyrics-toggle="1" aria-label="展开歌词">' + cov(S.current, 320, 'big') +
      '<span class="stage-pill">' + icon('lyrics', 14) + '歌词</span></button>' +
      '<div class="stage-lyrics"><div class="lyrics-scroll">' + LYRICS.map(function (line, i) {
        return '<p class="' + (i === 3 ? 'on' : '') + '">' + esc(line) + '</p>';
      }).join('') + '</div></div>' +
      '<button class="stage-close" data-lyrics-toggle="1" aria-label="收起歌词">' + icon('chevronDown', 18) + '</button></div>';
    var meta = '<div class="player-meta"><h1 class="h1 ellipsis">' + esc(s.title) + '</h1><div class="sub ellipsis">' + esc(s.artist) + '</div><div class="album ellipsis">' + esc(s.album) + '</div><div class="cap" style="margin-top:8px">' + esc(s.fmt) + ' · 本地曲库</div></div>';
    return '<div class="player"><div class="player-top"><button class="iconbtn" data-back="1" aria-label="收起播放页">' + icon('chevronDown', 24) + '</button><span class="cap">正在播放</span><button class="iconbtn muted" data-sheet="' + S.current + '" aria-label="更多操作">' + icon('more', 22) + '</button></div>' +
      stage + meta +
      '<div class="progress"><div class="track"><div class="fill"></div></div><div class="times"><span>1:42</span><span>' + s.dur + '</span></div></div>' +
      '<div class="controls"><button class="iconbtn muted" aria-label="随机">' + icon('shuffle', 22) + '</button><button class="iconbtn" data-prev="1" aria-label="上一首">' + solid('prev', 26) + '</button><button class="play" data-toggle="1" aria-label="' + (S.playing ? '暂停' : '播放') + '">' + solid(S.playing ? 'pause' : 'play', 28) + '</button><button class="iconbtn" data-next="1" aria-label="下一首">' + solid('next', 26) + '</button><button class="iconbtn muted" data-go="/queue" aria-label="播放队列">' + icon('list', 22) + '</button></div>' +
      '<div class="player-actions"><button class="iconbtn' + (S.favorites[S.current] ? ' on' : '') + '" data-fav="' + S.current + '" aria-label="收藏">' + (S.favorites[S.current] ? solid('heart', 22) : icon('heart', 22)) + '</button><button class="iconbtn' + (lyrics ? ' on' : '') + '" data-lyrics-btn="1" aria-label="' + (lyrics ? '收起歌词' : '展开歌词') + '">' + icon('lyrics', 22) + '</button><button class="iconbtn" aria-label="更多">' + icon('more', 22) + '</button></div></div>';
  }

  function queue(r) {
    return player(r) + '<div class="overlay"><div class="backdrop" data-close-sheet="1"></div><div class="sheet tall"><div class="handle"></div>' +
      '<div class="sheet-head"><h2 class="h2">播放队列 <span class="cap" style="font-weight:400">8 首</span></h2><span style="display:flex;gap:4px"><button class="link" data-close-sheet="1">清空</button><button class="iconbtn small" data-close-sheet="1" aria-label="关闭">' + icon('x', 18) + '</button></span></div>' +
      '<div class="scroll">' + SONGS.map(function (s, i) {
        return '<div class="song' + (S.current === i ? ' on' : '') + '" data-play="' + i + '">' + cov(i, 36) +
          '<div class="grow"><div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + '</div></div>' +
          (S.current === i ? '<span class="playmark">' + icon('volume', 16) + '</span>' : '<span class="cap">' + s.dur + '</span>') + '</div>';
      }).join('') + '</div></div></div>';
  }

  function playlists() {
    return appbar('我的歌单', '<button class="iconbtn" data-go="/playlist/p1" aria-label="新建歌单">' + icon('plus', 22) + '</button>') +
      '<div class="scroll"><div style="height:6px"></div>' +
      '<button class="list-row" data-go="/collection?tab=favorites" style="width:100%;text-align:left"><span class="cover c1" style="width:52px;height:52px">' + icon('heart', 22) + '</span><span class="grow"><span class="ttl" style="display:block">我喜欢的音乐</span><span class="sub">收藏 · 23 首</span></span>' + icon('chevronRight', 16) + '</button>' +
      PLAYLISTS.map(function (p, i) {
        return '<button class="list-row" data-go="/playlist/' + p.id + '" style="width:100%;text-align:left">' + cov(i + 2, 52) + '<span class="grow"><span class="ttl ellipsis" style="display:block">' + esc(p.name) + '</span><span class="sub">' + p.songs.length + ' 首</span></span>' + icon('chevronRight', 16) + '</button>';
      }).join('') +
      '<div style="padding:20px 16px"><button class="btn outline full" data-go="/playlist/p1">' + icon('plus', 18) + '新建歌单</button></div><div style="height:8px"></div></div>';
  }

  function playlist(r) {
    var p = PLAYLISTS.filter(function (x) { return x.id === r.id; })[0];
    if (!p) return appbar('歌单') + emptyState('找不到这个歌单', '它可能已经被删除了。', '回歌单', '/playlists');
    var songs = p.songs.map(function (idx) { return SONGS[idx]; });
    return appbar('歌单', '<button class="iconbtn muted" aria-label="更多">' + icon('more', 22) + '</button>') +
      '<div class="scroll"><div class="album-hero" style="padding-top:2px;align-items:flex-start;text-align:left;flex-direction:row;gap:16px">' + cov(PLAYLISTS.indexOf(p) + 2, 132, 'big') +
      '<div style="min-width:0;padding-top:6px"><h1 class="h1" style="font-size:22px">' + esc(p.name) + '</h1><div class="sub">' + songs.length + ' 首 · 1 小时 12 分</div><div class="cap" style="margin-top:6px">创建于 2026-11-20</div></div></div>' +
      '<div class="detail-actions"><button class="btn primary grow" data-play="' + p.songs[0] + '">' + solid('play', 18) + '播放全部</button><button class="btn ghost">' + icon('shuffle', 18) + '随机</button></div>' +
      '<div>' + songs.map(function (s, i) { return trackRow(s, p.songs[i], i + 1); }).join('') + '</div><div style="height:16px"></div></div>';
  }

  function collection(r) {
    var tab = r.q.tab || S.collectionTab || 'favorites';
    var body;
    if (tab === 'history') {
      var groups = {};
      HISTORY.forEach(function (h) { (groups[h.day] = groups[h.day] || []).push(h); });
      body = Object.keys(groups).map(function (day) {
        return '<div class="sec-head" style="padding-top:8px"><h2 class="h2" style="font-size:15px">' + day + '</h2></div>' + groups[day].map(function (h) {
          var s = SONGS[h.i];
          return '<div class="song" data-play="' + h.i + '">' + cov(h.i, 44) + '<div class="grow"><div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + '</div></div><span class="cap">' + h.time + '</span></div>';
        }).join('');
      }).join('');
    } else {
      var favs = SONGS.filter(function (s) { return S.favorites[s.id]; });
      body = favs.length ? '<div class="lib-tools"><span>' + favs.length + ' 首</span><span>全部播放</span></div>' + favs.map(function (s) {
        return '<div class="song' + (S.current === SONGS.indexOf(s) ? ' on' : '') + '" data-play="' + SONGS.indexOf(s) + '">' + cov(SONGS.indexOf(s), 44) +
          '<div class="grow"><div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + '</div></div>' +
          '<button class="iconbtn small" data-fav="' + s.id + '" aria-label="取消收藏" style="color:var(--primary)">' + solid('heart', 20) + '</button></div>';
      }).join('') : emptyState('还没有收藏', '在歌曲行上点心形，收藏会出现在这里。', '去曲库', '/library');
    }
    return appbar('收藏与历史') + '<div class="segmented" style="margin-top:2px"><button class="' + (tab === 'favorites' ? 'on' : '') + '" data-go="/collection?tab=favorites">收藏</button><button class="' + (tab === 'history' ? 'on' : '') + '" data-go="/collection?tab=history">最近播放</button></div>' +
      '<div class="scroll">' + body + '<div style="height:8px"></div></div>';
  }

  function me() {
    return '<div class="page-head" style="padding-top:12px"><h1 class="h1">我的</h1></div>' +
      '<div class="scroll"><div class="profile"><div class="avatar">A</div><div class="grow"><div class="ttl">admin</div><div class="sub">管理员 · 已连接</div></div><span class="chip">已连接</span></div>' +
      '<div class="group">' +
      '<button class="list-row" style="width:100%;text-align:left"><span class="ico">' + icon('server', 20) + '</span><span class="grow"><span class="ttl" style="display:block">服务器</span><span class="sub">192.168.1.10:8080 · 局域网</span></span>' + icon('chevronRight', 16) + '</button>' +
      '<button class="list-row" style="width:100%;text-align:left"><span class="ico">' + icon('trash', 20) + '</span><span class="grow"><span class="ttl" style="display:block">缓存</span><span class="sub">封面 36 MB · 转码 92 MB</span></span><span class="link">清理</span></button>' +
      '<button class="list-row" style="width:100%;text-align:left"><span class="ico">' + icon('info', 20) + '</span><span class="grow"><span class="ttl" style="display:block">关于</span><span class="sub">music-robot 0.1.0 · 开源许可</span></span>' + icon('chevronRight', 16) + '</button>' +
      '</div>' +
      '<div class="group"><button class="list-row" style="width:100%;text-align:left;color:var(--destructive)" data-go="/connect"><span class="ico" style="color:var(--destructive)">' + icon('logout', 20) + '</span><span class="grow"><span class="ttl" style="display:block;color:var(--destructive)">退出登录</span></span></button></div>' +
      '<div style="padding:0 16px 24px"><p class="cap" style="text-align:center">手机端只负责听歌；扫描、刮削、建号请在电脑上完成</p></div></div>';
  }

  function notFound() {
    return '<div class="state"><h2 class="h2">页面不存在</h2><p class="sub">这个原型里还没有这一屏。</p><button class="btn ghost sm" data-go="/home">回首页</button></div>';
  }

  var SCREENS = {
    '/connect': connect,
    '/home': home,
    '/library': library,
    '/album': album,
    '/artist': artist,
    '/search': search,
    '/player': player,
    '/queue': queue,
    '/playlists': playlists,
    '/playlist': playlist,
    '/collection': collection,
    '/me': me
  };

  function render() {
    var r = route();
    var fn = SCREENS[r.path] || notFound;
    var view = document.getElementById('view');
    var chrome = document.getElementById('chrome');
    view.innerHTML = fn(r);
    chrome.innerHTML = chromeFor(r);
    if (S.toast) {
      var t = document.createElement('div');
      t.className = 'toast';
      t.textContent = S.toast;
      view.appendChild(t);
    }
    if (document.querySelector('.player-stage[data-lyrics="1"]')) centerLyrics();
    if (r.path === '/search' && !document.body.classList.contains('shot')) {
      var input = document.getElementById('search-input');
      if (input) {
        input.focus();
        try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) {}
      }
    }
  }

  function sheetHtml() {
    if (S.sheet === null || S.sheet === undefined) return '';
    var s = SONGS[S.sheet];
    var fav = !!S.favorites[s.id];
    return '<div class="overlay"><div class="backdrop" data-close-sheet="1"></div><div class="sheet"><div class="handle"></div>' +
      '<div class="sheet-head"><div style="min-width:0"><div class="ttl ellipsis">' + esc(s.title) + '</div><div class="sub ellipsis">' + esc(s.artist) + ' · ' + esc(s.album) + '</div></div><button class="iconbtn small" data-close-sheet="1" aria-label="关闭">' + icon('x', 18) + '</button></div>' +
      '<button class="action-item" data-next-song="1">' + icon('list', 20) + '下一首播放</button>' +
      '<button class="action-item" data-fav-sheet="1">' + (fav ? solid('heart', 20) : icon('heart', 20)) + (fav ? '取消收藏' : '收藏') + '</button>' +
      '<button class="action-item">' + icon('plus', 20) + '添加到歌单</button>' +
      '<button class="action-item">' + icon('music', 20) + '查看专辑</button>' +
      '</div></div>';
  }

  document.addEventListener('click', function (e) {
    var sheetBtn = e.target.closest('[data-sheet]');
    if (sheetBtn) {
      S.sheet = parseInt(sheetBtn.getAttribute('data-sheet'), 10);
      var view = document.getElementById('view');
      var old = view.querySelector('.overlay');
      if (old) old.remove();
      view.insertAdjacentHTML('beforeend', sheetHtml());
      return;
    }

    var close = e.target.closest('[data-close-sheet]');
    if (close) {
      S.sheet = null;
      var ov = document.querySelector('#view .overlay');
      if (ov) ov.remove();
      if (route().path === '/queue') go('/player');
      return;
    }

    var lyricsToggle = e.target.closest('[data-lyrics-toggle]');
    if (lyricsToggle) { toggleLyrics(); return; }

    var toggleEl = e.target.closest('[data-toggle]');
    if (toggleEl) { S.playing = !S.playing; render(); return; }

    var nextEl = e.target.closest('[data-next]');
    if (nextEl) { S.current = (S.current + 1) % SONGS.length; S.playing = true; render(); return; }

    var prevEl = e.target.closest('[data-prev]');
    if (prevEl) { S.current = (S.current - 1 + SONGS.length) % SONGS.length; S.playing = true; render(); return; }

    var favEl = e.target.closest('[data-fav]');
    if (favEl) {
      var id = parseInt(favEl.getAttribute('data-fav'), 10);
      if (S.favorites[id]) delete S.favorites[id]; else S.favorites[id] = true;
      showToast(S.favorites[id] ? '已收藏' : '已取消收藏');
      return;
    }

    var favSheet = e.target.closest('[data-fav-sheet]');
    if (favSheet) {
      var sid = SONGS[S.sheet].id;
      if (S.favorites[sid]) delete S.favorites[sid]; else S.favorites[sid] = true;
      S.sheet = null;
      showToast(S.favorites[sid] ? '已收藏' : '已取消收藏');
      return;
    }

    var lyricsBtn = e.target.closest('[data-lyrics-btn]');
    if (lyricsBtn) { toggleLyrics(); return; }

    var nextSong = e.target.closest('[data-next-song]');
    if (nextSong) {
      S.sheet = null;
      showToast('已插到下一首');
      return;
    }

    var chip = e.target.closest('[data-chip]');
    if (chip) {
      S.search = chip.getAttribute('data-chip');
      var input = document.getElementById('search-input');
      if (input) input.value = S.search;
      var box = document.getElementById('search-results');
      if (box) box.innerHTML = searchResultsHtml();
      return;
    }

    // 导航放最后：行/卡片本身带 data-play / data-go，内部按钮必须先被前面的分支拦下
    var goEl = e.target.closest('[data-go]');
    if (goEl) { go(goEl.getAttribute('data-go')); return; }

    var backEl = e.target.closest('[data-back]');
    if (backEl) { back(); return; }

    var playEl = e.target.closest('[data-play]');
    if (playEl) {
      var i = parseInt(playEl.getAttribute('data-play'), 10);
      S.current = i;
      S.playing = true;
      S.sheet = null;
      go('/player');
      return;
    }
  });

  document.addEventListener('input', function (e) {
    if (e.target && e.target.id === 'search-input') {
      S.search = e.target.value;
      var box = document.getElementById('search-results');
      if (box) box.innerHTML = searchResultsHtml();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      var ov = document.querySelector('#view .overlay');
      if (ov) { S.sheet = null; ov.remove(); if (route().path === '/queue') go('/player'); }
    }
  });

  window.addEventListener('hashchange', function () {
    S.sheet = null;
    render();
  });

  // 截图模式：?shot=1 去掉桌面舞台的留白与圆角
  if (new URLSearchParams(location.search).has('shot')) {
    document.body.classList.add('shot');
  }

  render();
})();
