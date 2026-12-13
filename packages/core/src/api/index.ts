import type { Http } from '../http.ts';
import type {
  Album,
  AlbumSummary,
  AutoScanState,
  ScrapeBatch,
  ScrapeLogEntry,
  ArtistName,
  ArtistRow,
  CandidateTagPatch,
  CandidateTags,
  ScrapeStatus,
  FetchCandidate,
  FetchProgress,
  RequestProgressItem,
  HistoryEntry,
  HistoryPage,
  Job,
  JobAccepted,
  LibraryRoot,
  LibraryStats,
  LoginResponse,
  ReportRow,
  SongReport,
  Page,
  PlayStats,
  RootsSource,
  PluginInventory,
  PluginPreview,
  PluginProbeResult,
  Playlist,
  PlaylistDetail,
  RequestStatus,
  ScrapeRequest,
  ScrapeQueryResult,
  Song,
  SongMetaPatch,
  SongRequest,
  SongTags,
  SubmitRequestResult,
  TagPatchRequest,
  TagPatchResult,
  User,
} from '../types.ts';

/**
 * REST 端点的薄封装。
 *
 * ⚠️ **每个方法的返回类型都是照 `src/server/routes/*.rs` 里的 `json!` 抄的**，
 * 不是照感觉写的。之前这文件里有好几处猜错的形状（`playlists.list` 写成 `count`、
 * `settings.get` 以为是扁平结构、`add_item` 以为收数组…），已全部对着后端改正。
 * **改这里之前先去看后端对应的 handler。**
 *
 * 只实现**当前页面用得到的**端点。先把 31 条全写完是提前付账。
 */
export function createApi(http: Http) {
  return {
    auth: {
      /**
       * 初始化状态：**库为空时注册才开着**。
       *
       * 登录页靠它决定要不要显示「首次使用？创建管理员」——
       * 不显示的话，自托管部署完根本无从下手（只能翻文档 curl）。
       */
      status: () =>
        http.get<{ registration_open: boolean; user_count: number }>('/api/auth/status'),
      /** 仅在库为空时可用（初始化引导）；库非空返回 403。**不返回令牌**，之后要再调 login。 */
      register: (username: string, password: string) =>
        http.post<{ user: User }>('/api/auth/register', { username, password }),
      /** 登录。同时下发 `mr_media` cookie（`<audio>`/`<img>` 靠它鉴权）。 */
      login: (username: string, password: string) =>
        http.post<LoginResponse>('/api/auth/login', { username, password }),
      /**
       * 滑动续期：用当前有效令牌换一张新令牌（有效期重新起算）。
       *
       * 移动端在启动 / 回前台 / 收到 401 时调用；旧版服务端没有这条路由时会 404，
       * 调用方按「不可用」降级即可。仅登录用户可用。
       */
      refresh: () => http.post<LoginResponse>('/api/auth/refresh'),
      /** 清媒体 cookie。**不要求令牌**（过期后更需要能登出）。 */
      logout: () => http.post<{ ok: boolean }>('/api/auth/logout'),
      me: () => http.get<{ user: User }>('/api/auth/me'),
      adminCreateUser: (username: string, password: string, role?: string) =>
        http.post<{ user: User }>('/api/admin/users', {
          username,
          password,
          ...(role ? { role } : {}),
        }),
    },

    library: {
      /** `sort` 只支持「字段」或「-字段」（减号 = 降序）；`page_size` 硬上限 200。 */
      list: (
        params: {
          page?: number;
          page_size?: number;
          sort?: string;
          /** 只看某个刮削状态（pending / processing / done / failed）。 */
          scrape_status?: string;
          /** 只看某种音频格式（mp3 / flac / wav …，大小写不敏感）。 */
          format?: string;
        } = {},
      ) =>
        http.get<Page<Song>>(`/api/library${qs(params)}`),
      song: (id: number) => http.get<{ song: Song }>(`/api/songs/${id}`),
      /** 手动改刮削状态：done = 这首不用刮；pending = 放回待刮削；failed = 当作失败。 */
      setScrapeStatus: (id: number, status: ScrapeStatus) =>
        http.patch<{ ok: boolean; scrape_status: ScrapeStatus }>(
          `/api/songs/${id}/scrape-status`,
          { status },
        ),
      /**
       * 改一首歌的**数据库**元数据（不是文件）。
       *
       * 与 `tags.patch` 是两层：这个只写 `songs` 行，列表 / 详情 / 搜索立刻跟着变；
       * 文件仍然原样，要落盘得再走 `tags.patch`（编辑页的「同步到文件」）。
       * 返回更新后的整首歌，形状与 `song(id)` 相同。
       */
      update: (id: number, body: SongMetaPatch) =>
        http.patch<{ song: Song }>(`/api/songs/${id}`, body),
      /** 音频流地址。鉴权靠 cookie（`<audio src>` 带不了请求头）。 */
      streamUrl: (id: number) => `/api/stream/${id}`,
      /** 封面地址。同上，靠 cookie。 */
      coverUrl: (id: number) => `/api/songs/${id}/cover`,
      /**
       * 曲库概况：库根（含解析后的绝对路径 / 可读性 / 嵌套提示）+ 各类计数。
       *
       * ⚠️ **仅管理员**（普通用户 403）—— 响应里有服务器上的绝对路径，
       * 而 `song_json` 是特意不吐 `file_path` 的。入口那侧要按角色藏起来。
       */
      stats: () => http.get<LibraryStats>('/api/library/stats'),
      /**
       * 换掉生效的库根（**全量**，仅 admin）。写进数据库即权威 ——
       * 从此 env / config.json 只是"首次种子"，见后端 `server::library_roots`。
       */
      setRoots: (roots: string[]) =>
        http.put<{ roots: LibraryRoot[]; roots_source: RootsSource }>('/api/library/roots', { roots }),
    },

    /**
     * S26 标签编辑。
     *
     * ⚠️ **写文件是不可撤销的**（后端 `atomic_replace`：copy → tmp → verify → rename，
     * 没有备份）。所以两件事：
     * 1. `patch` 的 `dry_run` **默认为 true** —— 不传就只算差异，一个字节都不写；
     * 2. 写文件仅管理员可用（后端 `AdminUser`），非管理员调用会 403。
     */
    tags: {
      /** 当前**文件**标签（编辑器初值）。登录即可读。 */
      get: (songId: number) => http.get<SongTags>(`/api/songs/${songId}/tags`),
      /** 预览（默认）或写入。返回改动明细，界面直接展示，不用自己比字段。 */
      patch: (songId: number, body: TagPatchRequest) =>
        http.patch<TagPatchResult>(`/api/songs/${songId}/tags`, body),
      /**
       * **只查不写**地问插件这首歌该是什么标签（编辑页的「刮削」按钮）。
       *
       * 与 `jobs.startScrape` 完全不同：那条会真的覆盖原文件；这条什么都不改，
       * 只是拿回一份提议。仅管理员可用（会发起外部网络请求）。
       */
      queryScrape: (songId: number) =>
        http.post<ScrapeQueryResult>(`/api/songs/${songId}/scrape`, undefined),
    },

    albums: {
      /** 分页列表。每项带现算的 `song_count`，按 `name, album_artist` 排。 */
      list: (params: { page?: number; page_size?: number } = {}) =>
        http.get<Page<AlbumSummary>>(`/api/albums${qs(params)}`),
      get: (id: number) => http.get<{ album: Album; songs: Song[] }>(`/api/albums/${id}`),
    },

    artists: {
      /** 分页列表，按曲目数降序。 */
      list: (params: { page?: number; page_size?: number } = {}) =>
        http.get<Page<ArtistRow>>(`/api/artists${qs(params)}`),
      /**
       * 详情。⚠️ 参数是**歌手名**不是 id（路由是 `/api/artists/{name}`），
       * 且响应里的 `artist` 就是那个**字符串**名字，不是结构体。
       */
      get: (name: string) =>
        http.get<{ artist: ArtistName; songs: Song[]; albums: AlbumSummary[] }>(
          `/api/artists/${encodeURIComponent(name)}`,
        ),
    },

    search: (q: string, params: { page?: number; page_size?: number } = {}) =>
      http.get<Page<Song>>(`/api/search${qs({ q, ...params })}`),

    playlists: {
      list: () => http.get<{ items: Playlist[]; total: number }>('/api/playlists'),
      get: (id: number) => http.get<PlaylistDetail>(`/api/playlists/${id}`),
      create: (name: string, description?: string) =>
        http.post<{ playlist: Playlist }>('/api/playlists', {
          name,
          ...(description ? { description } : {}),
        }),
      /**
       * 部分更新：**字段缺席即不动**。
       *
       * ⚠️ `description: null` 有特殊语义 —— 它是「清空描述」（后端落成 NULL），
       * 与「缺席」（保持原值）**不是一回事**。所以这个字段的类型是 `string | null`
       * 而不是可选 string：省略键 = 别动，显式给 null = 清空。
       */
      update: (
        id: number,
        patch: { name?: string; description?: string | null; is_public?: boolean },
      ) => http.put<{ playlist: Playlist }>(`/api/playlists/${id}`, patch),
      remove: (id: number) => http.del<{ id: number; deleted: boolean }>(`/api/playlists/${id}`),
      /** ⚠️ 一次**只加一首**（`song_id` 是整数不是数组）；`position` 省略表示追加到末尾。 */
      addSong: (id: number, songId: number, position?: number) =>
        http.post<{ added: number; song_id: number; position: number }>(
          `/api/playlists/${id}/items`,
          { song_id: songId, ...(position === undefined ? {} : { position }) },
        ),
      removeSong: (id: number, songId: number) =>
        http.del<{ song_id: number; removed: boolean }>(`/api/playlists/${id}/items/${songId}`),
      reorder: (id: number, songIds: number[]) =>
        http.put<{ song_ids: number[]; count: number }>(`/api/playlists/${id}/items`, {
          song_ids: songIds,
        }),
    },

    favorites: {
      list: () => http.get<{ items: Song[]; total: number }>('/api/favorites'),
      /**
       * 幂等：已收藏再调一次不会重复插。
       * ⚠️ song_id 在**路径**里，不是请求体 —— 路由是 `POST /api/favorites/{song_id}`。
       * （写成 `POST /api/favorites` + body 会得到 405，实测踩过。）
       */
      add: (songId: number) =>
        http.post<{ song_id: number; favorited: boolean; created: boolean }>(
          `/api/favorites/${songId}`,
        ),
      remove: (songId: number) =>
        http.del<{ song_id: number; favorited: boolean; removed: boolean }>(
          `/api/favorites/${songId}`,
        ),
    },

    history: {
      list: (params: { limit?: number; offset?: number } = {}) =>
        http.get<HistoryPage>(`/api/history${qs(params)}`),
      /**
       * 播放统计（**只有自己的行**）。
       *
       * ⚠️ `tz_offset_minutes` **必须传**：后端按它切「一天」，不传就是 UTC ——
       * 那会让凌晨听的东西算到前一天。传 `-new Date().getTimezoneOffset()`
       * （注意符号相反：Date 接口东八区返回 -480，这里是 +480）。
       */
      stats: (params: { days?: number; top?: number; tz_offset_minutes?: number } = {}) =>
        http.get<PlayStats>(`/api/history/stats${qs(params)}`),
      record: (songId: number, durationListenedMs?: number) =>
        http.post<{ history: HistoryEntry }>('/api/history', {
          song_id: songId,
          ...(durationListenedMs === undefined ? {} : { duration_listened_ms: durationListenedMs }),
        }),
    },


    jobs: {
      list: () => http.get<{ items: Job[]; count: number }>('/api/jobs'),
      startScan: () => http.post<JobAccepted>('/api/scan'),
      scan: (batchId: string) => http.get<Job>(`/api/scan/${batchId}`),
      /**
       * 触发刮削。**不给 body = pending 队列**，与老客户端行为一致。
       * 传 `song_ids` 可以重刮已经 done 的歌（这是唯一的入口）。
       */
      startScrape: (body?: ScrapeRequest) => http.post<JobAccepted>('/api/scrape', body),
      scrape: (batchId: string) => http.get<Job>(`/api/scrape/${batchId}`),
      /**
       * 最近几批刮削的**汇总**（admin）。
       *
       * 与 `scrapeLogs` 的分工：这个是「批次的账」（一批一行），那个是「逐曲的账」。
       * 默认 20 批，上限 100 —— 后端只保留最近 20 批。
       */
      scrapeBatches: (params: { limit?: number } = {}) =>
        http.get<{ items: ScrapeBatch[]; count: number }>(`/api/scrape/batches${qs(params)}`),
      /** 逐曲刮削日志（admin）。参数都可选：只看某一批 / 只看失败。 */
      scrapeLogs: (params: { batch_id?: string; outcome?: string; limit?: number } = {}) =>
        http.get<{ items: ScrapeLogEntry[]; count: number }>(`/api/scrape/logs${qs(params)}`),
      /**
       * 定时刷新（自动扫描）的设置与账本。**仅 admin**。
       *
       * 与 `startScan` 的分工：那是「现在立刻扫一次」，这是「每隔 N 分钟自己扫一次」。
       * 定时扫描没有 batch_id 可轮询，跑起来之后的进度仍然去 `jobs.list` / `jobs.scan` 看。
       */
      autoScan: () => http.get<AutoScanState>('/api/auto-scan'),
      /** 改间隔（分钟，0 = 关闭）。落库并立即生效，重启后照旧。 */
      setAutoScan: (minutes: number, afterScan?: boolean) =>
        http.put<AutoScanState>('/api/auto-scan', {
          auto_interval_minutes: minutes,
          ...(afterScan === undefined ? {} : { after_scan: afterScan }),
        }),
    },

    /**
     * 刮削插件管理（**三条全部仅 admin**）。
     *
     * 为什么普通用户不给：响应里有插件目录与插件文件的**服务器绝对路径**，
     * 而 `song_json` 是特意不吐 `file_path` 的。
     */
    plugins: {
      /** 插件清单：目录 + 已加载（含开关状态）+ 被跳过的文件与原因。 */
      list: () => http.get<PluginInventory>('/api/plugins'),
      /**
       * 开 / 关一个插件，**立即生效**（后端会重建刮削执行器，不用重启服务）。
       * 返回落库之后的完整清单，界面一次请求就能刷新整页。
       */
      setEnabled: (file: string, enabled: boolean) =>
        http.put<PluginInventory>(`/api/plugins/${encodeURIComponent(file)}`, { enabled }),
      /** 重扫插件目录（新丢进来的插件文件用它加载），返回重载后的清单。 */
      reload: () => http.post<PluginInventory>('/api/plugins/reload'),
      /**
       * 保存拖出来的尝试顺序（整份列表，允许只发刮削那一栏），返回新清单。
       *
       * 顺序存在服务端，所以换台设备打开也是这个顺序。
       */
      reorder: (files: string[]) => http.put<PluginInventory>('/api/plugins/order', { files }),
      /**
       * 只解析、不落盘：把「将要装的是什么」返回给界面预览。
       *
       * 清单不合法 / 协议版本不对 / 文件太大都在这一步 400，用户不会传完才发现装错。
       */
      validate: (body: { content: string; file?: string; prefix?: string }) =>
        http.post<{ plugin: PluginPreview }>('/api/plugins/validate', body),
      /** 安装（overwrite=true 才允许覆盖同名），返回新清单。 */
      install: (body: {
        content: string;
        file?: string;
        prefix?: string;
        overwrite?: boolean;
      }) => http.post<{ installed: string; plugins: PluginInventory }>('/api/plugins', body),
      /** 目录插件上传：开一个草稿会话（返回 id，取消时删掉）。 */
      draftCreate: () => http.post<{ draft: string }>('/api/plugins/draft'),
      /** 往草稿里写一个文件（原始字节）。`path` 是相对插件目录的路径，如 bin/yt-dlp。 */
      draftFile: (draft: string, path: string, file: Blob) =>
        http.upload<{ bytes: number }>(
          `/api/plugins/draft/${encodeURIComponent(draft)}/file?path=${encodeURIComponent(path)}`,
          file,
        ),
      /** 解析草稿里的入口脚本，返回与单文件上传同形的预览。 */
      draftPreview: (draft: string) =>
        http.post<{ plugin: PluginPreview }>(
          `/api/plugins/draft/${encodeURIComponent(draft)}/preview`,
        ),
      /** 把草稿整体装成 <kind>/<id>/。 */
      draftInstall: (draft: string, overwrite: boolean) =>
        http.post<{ installed: string; plugins: PluginInventory }>(
          `/api/plugins/draft/${encodeURIComponent(draft)}/install`,
          { overwrite },
        ),
      /** 丢弃草稿。 */
      draftDiscard: (draft: string) =>
        http.del<{ ok: boolean }>(`/api/plugins/draft/${encodeURIComponent(draft)}`),

      /** 删除插件文件（会顺手清掉它的开关记录），返回新清单。 */
      remove: (file: string) =>
        http.del<PluginInventory>(`/api/plugins/${encodeURIComponent(file)}`),
      /** 用一条真实请求试跑一次刮削插件（不写库、不动曲库）。 */
      probe: (file: string, body: { title: string; artist?: string; album?: string }) =>
        http.post<PluginProbeResult>(
          `/api/plugins/${encodeURIComponent(file)}/probe`,
          body,
        ),
    },

    /**
     * S23 点歌请求。
     *
     * 权限口径（后端 `routes::requests` 模块头有完整说明）：**普通用户无论带什么
     * query 都只看得到自己提交的**（`user_id` 只来自令牌，绝不从 query / body 读）；
     * `?status=` 是「全量按状态筛」，属于管理端能力 → 普通用户调用会 **403**。
     */
    /** 歌曲问题标记：用户点一下、留一句话；管理员改完歌再点「完成」。 */
    reports: {
      /** 这首歌上「我标过没有」+ 未处理条数。 */
      onSong: (songId: number) =>
        http.get<{ reported: boolean; open_count: number }>(`/api/songs/${songId}/reports`),
      /** 标记有问题。`note` 可以不给（不写也能标）。 */
      create: (songId: number, note?: string) =>
        http.post<{ report: SongReport }>(`/api/songs/${songId}/reports`, { note: note ?? null }),
      /** 管理员列表（**仅 admin**）。行里已经带了歌曲与报告人。 */
      list: (params: { status?: 'open' | 'done'; limit?: number; offset?: number } = {}) =>
        http.get<{ items: ReportRow[] }>(`/api/reports${qs(params)}`),
      /** 标成已处理（**仅 admin**，幂等）。 */
      markDone: (id: number) => http.patch<{ report: SongReport }>(`/api/reports/${id}`, {}),
    },

    requests: {
      /** 不带参：普通用户看自己的、admin 看全部（都按票数降序）。 */
      list: (params: { mine?: 0 | 1; status?: RequestStatus } = {}) =>
        http.get<{ items: SongRequest[]; total: number }>(`/api/requests${qs(params)}`),
      /**
       * 提交点歌。归一化（全半角 / 大小写 / 空白折叠）后同键的会**合并到已有请求**
       * 并给当前用户记一票，响应里的 `created` 区分是新建还是合并。
       * 只有 `title` 必填。
       */
      submit: (body: { title: string; artist?: string; album?: string; note?: string }) =>
        http.post<SubmitRequestResult>('/api/requests', body),
      /**
       * 改状态（**仅 admin**）。目标 `rejected` **必须**带非空 `reject_reason`，
       * 否则 400；非法流转（自环 / 从终态出发 / 跳步）也是 400。
       */
      update: (id: number, patch: { status: RequestStatus; reject_reason?: string }) =>
        http.patch<{ request: SongRequest }>(`/api/requests/${id}`, patch),
      /**
       * 关联到已有歌曲（**仅 admin**）——顺便把状态置 `done`，一步到位。
       * 歌曲不存在（含已软删）返 404。
       */
      link: (id: number, songId: number) =>
        http.post<{ request: SongRequest }>(`/api/requests/${id}/link`, { song_id: songId }),
      /**
       * 改请求的歌曲信息（**仅 admin**，只在 pending 时允许）。
       *
       * 用途：提交时忘了填歌手、下错了版本 —— 补上再重搜，比删掉重提好
       * （票数和「谁在等」都保留）。旧候选会被自动作废。
       */
      updateMeta: (
        id: number,
        body: { title: string; artist?: string; album?: string; note?: string },
      ) =>
        http.patch<{ request: SongRequest; dropped_candidates: number }>(
          `/api/requests/${id}/meta`,
          body,
        ),
      /**
       * 触发自动获取（**仅 admin**）：provider 插件下载 → staging → 刮削 → 待确认。
       *
       * **异步**：立刻返回 {started:true}，结果用 candidates(id) 轮询。
       * 没装 provider 插件时返回 503（文案点名 provider）。
       */
      fetch: (id: number) =>
        http.post<{ started: boolean; request_id: number }>(`/api/requests/${id}/fetch`),
      /**
       * 批量进度：一次拿回多条请求的「下载进度 + 待确认候选」。
       * 前端每 1.5 秒只发这一条 —— 以前是「每条待处理 x 2 个请求」。
       */
      progressBatch: (ids: number[]) =>
        http.get<{ items: RequestProgressItem[] }>(
          `/api/requests/progress?ids=${ids.join(',')}`,
        ),
      /** 这条请求的「搜索下载」进度（没有记录 = 没在跑）。 */
      fetchProgress: (id: number) =>
        http.get<FetchProgress | null>(`/api/requests/${id}/fetch-progress`),
      /** 某条请求的下载候选（新的在前）。review = 等人确认。 */
      candidates: (id: number) =>
        http.get<{ items: FetchCandidate[] }>(`/api/requests/${id}/candidates`),
      /** 自动获取总开关（默认关）。 */
      autoFetch: () => http.get<{ enabled: boolean }>('/api/requests/auto-fetch'),
      setAutoFetch: (enabled: boolean) =>
        http.put<{ enabled: boolean }>('/api/requests/auto-fetch', { enabled }),
    },
    candidates: {
      /** 接受：move 进曲库 → 扫描入库 → 关联请求 → done（唯一会动曲库的动作）。 */
      approve: (id: number) =>
        http.post<{ ok: boolean; song_id: number | null; added: number; updated: number }>(
          `/api/candidates/${id}/approve`,
        ),
      /** 拒绝：删 staging 文件，请求回 pending（可再搜一次）。 */
      reject: (id: number) => http.post<{ ok: boolean }>(`/api/candidates/${id}/reject`),
      /** 试听地址（后端支持 Range，直接交给 audio 标签）。 */
      audioUrl: (id: number) => `/api/candidates/${id}/audio`,
      /** 候选文件里嵌的封面（没有就 404，界面自己兜底）。 */
      coverUrl: (id: number) => `/api/candidates/${id}/cover`,
      /** 入库前确认页的完整信息（读的是 staging 文件本身）。 */
      detail: (id: number) =>
        http.get<{ candidate: FetchCandidate; tags: CandidateTags | null }>(
          `/api/candidates/${id}`,
        ),
      /** 入库前改字段：**只写 staging 文件**，不动数据库。 */
      updateTags: (id: number, body: CandidateTagPatch) =>
        http.patch<{ ok: boolean; tags: CandidateTags | null }>(`/api/candidates/${id}/tags`, body),
    },

    /**
     * 管理端用户管理。
     *
     * 只有这两条：建号（注册关闭后**唯一**入口）与列出用户。**没有**改密码 /
     * 删号接口 —— 删号会牵动一堆 CASCADE，没需求就不做。
     */
    users: {
      /** 列出全部用户（**仅 admin**）。**不含 password_hash**（后端复用 `user_json`）。 */
      list: () => http.get<{ items: User[]; total: number }>('/api/admin/users'),
      /** 建号（**仅 admin**）。`role` 省略即普通用户。用户名重复 → 409。 */
      create: (username: string, password: string, role?: 'user' | 'admin') =>
        http.post<{ user: User }>('/api/admin/users', {
          username,
          password,
          ...(role ? { role } : {}),
        }),
    },
  };
}

export type Api = ReturnType<typeof createApi>;

/** 把 undefined / null / 空串剔掉再拼查询串，避免 `?limit=undefined`。 */
function qs(params: Record<string, unknown>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
}
