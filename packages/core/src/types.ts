/**
 * 后端 REST 契约的类型。
 *
 * ⚠️ **字段名是从 `src/server/routes/*.rs` 的 `json!` 里逐个抄出来的**，不是猜的。
 * 新增字段时请对着后端改，别照感觉补 —— 类型撒谎比没有类型更糟。
 *
 * 时序提示：`duration_ms` / `file_size` / `added_at` / `updated_at` 都是**毫秒**。
 */

/** 刮削状态。`pending` 只在新入库时出现；`processing` 期间重复触发会被跳过。 */
export type ScrapeStatus = 'pending' | 'processing' | 'done' | 'failed';

export type Role = 'admin' | 'user';

export interface User {
  id: number;
  username: string;
  role: Role;
  created_at?: number | null;
  last_login?: number | null;
}

export interface LoginResponse {
  token: string;
  token_type: string;
  /** 令牌有效期秒数。`POST /api/auth/refresh` 用有效令牌换新令牌（重新起算）。 */
  expires_in: number;
  user: User;
}

/** 曲目。列表和详情共用（详情多 `has_cover` 之类时按需扩展）。 */
export interface Song {
  id: number;
  album_id: number | null;
  /**
   * **专辑名**（不是列，是后端在出口处补的）。
   * 只在列表 / 详情 / 搜索 / 历史的响应里有；写回时后端忽略它。
   */
  album?: string | null;
  title: string | null;
  artists: string | null;
  album_artist: string | null;
  year: number | null;
  genres: string | null;
  track: number | null;
  disc: number | null;
  duration_ms: number | null;
  bitrate_bps: number | null;
  format: string | null;
  file_size: number | null;
  scrape_status: ScrapeStatus;
  /** 标签里是否还残留推广词（后端判断；前端只用来画徽标）。 */
  ad_tags?: boolean;
  /**
   * 歌词（**数据库里那份**）。只在单曲详情里有 —— 列表接口不吐歌词。
   *
   * 与文件里那份可能不同：刮削「只入库」会写这里而不动文件。
   */
  lyrics?: string | null;
  /** 同步歌词（带 `[mm:ss.xx]` 时间轴的 LRC 文本），同样只有单曲详情有。 */
  timed_lyrics?: string | null;
  added_at?: number;
  updated_at?: number;
}

/**
 * `PATCH /api/songs/{id}` 的请求体 —— **只改数据库**。
 *
 * 三态：**不传 = 保持原样**、`null` = 清空、给值 = 设为该值。
 *
 * `artists` / `genres` 是**字符串**不是数组：库里就是这么存的
 * （多个用 ` / ` 分隔），接口不做拆分 / 拼接，免得「Earth, Wind & Fire」被拆成两个。
 */
export interface SongMetaPatch {
  title?: string | null;
  artists?: string | null;
  album?: string | null;
  album_artist?: string | null;
  genres?: string | null;
  year?: number | null;
  track?: number | null;
  disc?: number | null;
  lyrics?: string | null;
  timed_lyrics?: string | null;
  /**
   * 封面（2026-11-06）：和文本字段一样属于「数据库」这一层。
   * null 清空；{ data } 替换（base64 或 data URL，MIME 由后端按文件头判断）。
   * 写的是 song_covers 表，**不会**连带改同专辑其它歌的封面。
   */
  cover?: { data: string } | null;
}

export interface Album {
  id: number;
  name: string;
  album_artist: string | null;
  year: number | null;
  has_cover?: boolean;
  updated_at?: number;
}

/** 歌手页用的专辑摘要（带现算的曲目数）。 */
export interface AlbumSummary {
  id: number;
  name: string;
  album_artist: string | null;
  year: number | null;
  song_count: number;
  /**
   * 封面取这一首的（专辑里最早入库的那首）。
   *
   * 封面存在音频文件里、不落库，所以列表页要靠这个 id 去调
   * `/api/songs/{id}/cover`。null 表示这张专辑下没有可用歌曲。
   */
  cover_song_id?: number | null;
  updated_at?: number;
}

/**
 * 歌手列表的一行。
 *
 * ⚠️ **没有 id** —— 后端把「歌手」当作 `songs.artists` 这个整串，
 * 详情接口的路径参数就是这个**名字**（`/api/artists/{name}`），要 encodeURIComponent。
 * 按曲目数降序。
 */
/** 「搜索下载」的实时进度（内存表；没有记录 = 没在跑）。 */
export interface FetchProgress {
  stage: 'queued' | 'downloading' | 'scraping' | 'writing_tags' | 'review' | 'failed';
  /** 给人看的一句话（后端给，前端不拼文案） */
  label: string;
  /** 插件名 / 失败原因 */
  detail: string | null;
  done: boolean;
  started_at: number;
  updated_at: number;
  elapsed_ms: number;
}

/** 批量进度接口的一条：某条请求的下载进度 + 它当前待确认的候选。 */
export interface RequestProgressItem {
  request_id: number;
  progress: FetchProgress | null;
  review: FetchCandidate | null;
}

/** 歌曲请求的下载候选（provider 下回来、已刮好、等人确认的那一条）。 */
export interface FetchCandidate {
  id: number;
  request_id: number;
  /** 哪个 provider 插件给的 */
  provider: string;
  /** 音源原始链接（B 站视频页等），用来核对「下的是不是这首」 */
  source_url: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  duration_ms: number | null;
  bitrate_bps: number | null;
  format: string | null;
  file_size: number | null;
  /** 打分器给的 0~1（只用于展示） */
  score: number;
  /** review = 待确认；approved = 已入库；rejected / failed */
  status: 'review' | 'approved' | 'rejected' | 'failed';
  /** 写标签失败之类的提示（非空时界面要显示） */
  error: string | null;
  created_at: number;
}

/** 候选文件里读出来的标签（确认页展示 / 编辑用）。 */
export interface CandidateTags {
  title: string | null;
  artists: string[];
  albums: string[];
  album_artist: string | null;
  year: string | null;
  genres: string[];
  track: number | null;
  disc: number | null;
  duration_ms: number;
  bitrate_bps: number | null;
  sample_rate: number;
  bits_per_sample: number | null;
  has_lyrics: boolean;
  has_lyrics_timed: boolean;
  cover_count: number;
  /** 纯文本歌词（可能为 null） */
  lyrics: string | null;
  /** 带时间轴的 LRC（可能为 null） */
  lyrics_timed: string | null;
}

/** 入库前能改的字段（写进 staging 文件，不入库）。 */
export interface CandidateTagPatch {
  title?: string;
  artist?: string;
  album?: string;
  album_artist?: string;
  year?: string;
  genre?: string;
  track?: number;
  disc?: number;
}

export interface ArtistRow {
  name: string;
  /** 名字里是否还残留推广词（后端判断；前端只用来画徽标）。 */
  ad_tags?: boolean;
  song_count: number;
  /** 封面取这首歌的；没有封面可用时为 null。 */
  cover_song_id?: number | null;
  album_count: number;
}

/**
 * 歌手详情的 `artist` 字段是**字符串**（就是名字本身），不是上面那个结构。
 * 别想当然 —— 这里曾经写错过。
 */
export type ArtistName = string;

/** 分页列表的统一外壳（`paginated_json` 产出）。 */
export interface Page<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

export interface Playlist {
  id: number;
  name: string;
  description: string | null;
  is_public: boolean;
  /**
   * 当前登录用户是不是这个歌单的属主。
   *
   * **界面靠它决定画不画编辑 / 删除入口**。不要试图用「试一下写请求，收到 403 再说」
   * 代替：列表页上每条都试一次是不可能的，而看图就能知道该不该给按钮。
   *
   * 后端**不返回 `user_id`**（内部标识，也是别人的账号 id）——它只回答「是不是你的」。
   */
  is_owner: boolean;
  created_at?: number;
  updated_at?: number;
}

/** `GET /api/playlists/{id}` → 歌单与曲目是**并列**的，不是一个扁平对象。 */
export interface PlaylistDetail {
  playlist: Playlist;
  songs: Song[];
}

export interface HistoryEntry {
  id: number;
  song_id: number;
  played_at: number;
  duration_listened_ms: number | null;
  /** 曲目摘要。**后端已经带上了**，不用前端再拿一次；软删的曲目这里是 null。 */
  song?: Song | null;
}

export interface HistoryPage {
  items: HistoryEntry[];
  limit: number;
  offset: number;
  total: number;
}

/** 汇总：播放次数 / 累计收听毫秒 / 听过多少首不同的歌。 */
export interface PlayTotals {
  plays: number;
  /**
   * ⚠️ **可能偏小**：`duration_listened_ms` 是后来才由前端上报的，
   * 更早的历史行是 NULL（按 0 累加，不丢行）。所以「次数」准、
   * 「时长」是「已知的那部分」。展示时别把它说成精确值。
   */
  listened_ms: number;
  /** 不同的 song_id 个数，**含已软删的歌**（回答「听过多少首」）。 */
  songs: number;
}

/** 榜单上的一项（歌 / 歌手共用形状）。 */
export interface PlayRankRow {
  plays: number;
  listened_ms: number;
}

/** 歌榜的一行：曲目摘要 + 计数。`song` 为 null 表示那首歌刚被软删。 */
export interface TopSongRow extends PlayRankRow {
  song: Song | null;
}

/** 歌手榜的一行。`name` 是 `songs.artists` 的**整串**（与歌手页同一口径）。 */
export interface TopArtistRow extends PlayRankRow {
  name: string;
}

/** 按天聚合的一行。`day` 是 `YYYY-MM-DD`，**已按请求里的时区偏移换算**。 */
export interface DailyPlayRow extends PlayRankRow {
  day: string;
}

/**
 * `GET /api/history/stats` 的响应。
 *
 * ⚠️ `totals.plays` **≥ 各榜单之和**：榜单跳过已软删的歌（放不进榜也没法播），
 * 而次数照算 —— 两者本来就不相等，别去「修」。
 */
export interface PlayStats {
  totals: PlayTotals;
  top_songs: TopSongRow[];
  top_artists: TopArtistRow[];
  daily: DailyPlayRow[];
  /** 按天聚合的范围（天），与请求参数一致。 */
  days: number;
  /** 切天用的时区偏移（分钟），与请求参数一致 —— 界面可据此显示口径。 */
  tz_offset_minutes: number;
}

/** 后台任务（扫描 / 刮削共用同一种形状）。 */
export type JobKind = 'scan' | 'scrape';
export type JobStatus = 'running' | 'done' | 'failed';

/**
 * 一个曲库根（`GET /api/library/stats` 的 `roots[]`）。
 *
 * ⚠️ **这条接口只有管理员拿得到** —— 它吐服务器上的绝对路径。
 */
export interface LibraryRoot {
  /** 配置里写的**原样字符串**（可能是 `./fixtures` 这种相对路径）。 */
  path: string;
  /** 按服务端 cwd 解析出的绝对路径；解析不出来就是 `null`。 */
  resolved: string | null;
  /** 服务端看它是不是一个存在的目录。false = 扫不到东西。 */
  readable: boolean;
  /**
   * 这个根嵌在**另一个根**里时，给出外层根的绝对路径，否则 `null`。
   *
   * 嵌套会让同一批文件被扫两遍，所以界面要提醒。
   */
  nested_in: string | null;
}

/**
 * 「库根是从哪一层配置来的」——只报**环境变量**这一层。
 *
 * 为什么不报全：优先级是 CLI > 环境变量 > config.json > 默认值，但后两层
 * 没留溯源信息，硬编一个出来就是假数据。
 *
 * ⚠️ 它回答的是「进程环境里**现在**有没有这个变量」。只要它非 null，
 * **改 config.json 就是无效的** —— 后端 `serve` 是先读文件、再 `apply_env()`。
 * `value` 为 null 时，前端的提示才应该指向 config.json。
 */
/**
 * 曲库概况（`GET /api/library/stats`，**仅管理员**）。
 *
 * 口径（后端 `songs::count_by_scrape_status` 等）：
 * - `counts.songs` / `counts.artists` / `counts.albums` / `counts.scrape.*`
 *   **都不含软删**，所以 `scrape` 四档之和恰等于 `counts.songs`；
 * - `counts.deleted` 是单独一格的**软删行数**（磁盘上已消失、数据库还留着）；
 * - `counts.artists` 数的是**去重后的 `artists` 字符串个数**，不是拆开的人头数。
 */
/**
 * 生效库根的来源。
 *
 * * `config_seed` —— 数据库里还没有这一行，当前用的是配置（env / config.json）里的值；
 * * `database` —— 在界面上改过了，**配置与环境变量都不再生效**。
 */
export type RootsSource = 'database' | 'config_seed';

export interface LibraryStats {
  roots: LibraryRoot[];
  roots_source: RootsSource;
  counts: {
    songs: number;
    deleted: number;
    albums: number;
    artists: number;
    /** 四种刮削状态各多少首。 */
    scrape: {
      pending: number;
      processing: number;
      done: number;
      failed: number;
    };
  };
}

export interface Job {
  batch_id: string;
  kind: JobKind;
  status: JobStatus;
  started_at: number;
  finished_at: number | null;
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** 中文摘要，失败时是原因。 */
  message: string | null;
}

/**
 * `POST /api/scrape` 的请求体（**整个可选**）。
 *
 * - 不给 / `{}` → pending 队列（新入库的歌）
 * - `{mode:'failed'}` → 重刮失败项
 * - `{song_ids:[1,2]}` → 只听点名的，**可含已 done 的**（唯一的「重新刮削」入口）
 */
export interface ScrapeRequest {
  mode?: 'pending' | 'failed' | 'all';
  song_ids?: number[];
  /**
   * `false` = **只入库，绝不碰原文件**。缺省 `true`（与历史行为一致）。
   *
   * 必须是布尔：传 `"false"` 这种字符串后端会 400 —— 一个拼错的取值若被当成 true，
   * 就是「以为没写、其实覆盖了原文件」。
   */
  write_files?: boolean;
}

export interface JobAccepted {
  batch_id: string;
  kind: JobKind;
  status: JobStatus;
}

/** 后端统一错误形状：`{ error: { code, message } }`。 */
export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

// ── S26 标签编辑 ────────────────────────────────────────────────────────────
//
// 形状对着**真服务**核过（`GET/PATCH /api/songs/{id}/tags`）。

/** 编辑器里的标签值。多值字段一律是数组；没有值就是 `null` / 空数组。 */
export interface SongTagValues {
  title: string | null;
  artists: string[];
  album: string | null;
  album_artist: string | null;
  track: number | null;
  track_total: number | null;
  disc: number | null;
  disc_total: number | null;
  year: string | null;
  genres: string[];
  composers: string[];
  comment: string | null;
  /**
   * 歌词（ID3 的 `USLT` / Vorbis 的 `LYRICS`）。
   *
   * ⚠️ 下载器（QQ / 酷我）常把 **LRC 文本**当纯文本写进这一帧，所以它里面
   * **可能自带 `[mm:ss.xx]` 时间轴**。要同步显示就解析它，不要指望 `lyrics_timed`。
   */
  lyrics: string | null;
  /**
   * 同步歌词（ID3 的 `SYLT`），内容为 **LRC 文本**。
   *
   * 与 `lyrics` 严格一对一、**互不派生**：文件里没有 SYLT 帧时它就是 null。
   * Vorbis（FLAC）没有对应的键，所以对 FLAC 恒为 null。
   */
  lyrics_timed: string | null;
}

export interface SongTags {
  song_id: number;
  /** 文件信息。**只有文件名**，后端不暴露绝对路径。 */
  file: { name: string; format: string | null; size: number | null };
  tags: SongTagValues & {
    has_cover: boolean;
    /** 当前封面的 MIME（没有封面就是 null）。 */
    cover_mime: string | null;
  };
}

/**
 * PATCH 的字段语义 —— 与后端的三种状态一一对应：
 *
 * * **不传**  = 保持原样（`undefined`，字段直接从对象里省略）
 * * **传 null** = 清空该字段
 * * **传值**  = 设为该值
 */
export type TagFieldPatch = Partial<{
  title: string | null;
  artists: string[] | null;
  album: string | null;
  album_artist: string | null;
  track: number | null;
  track_total: number | null;
  disc: number | null;
  disc_total: number | null;
  year: string | null;
  genres: string[] | null;
  composers: string[] | null;
  comment: string | null;
  lyrics: string | null;
  lyrics_timed: string | null;
  /** `null` = **删除**封面；`{ data }` = 替换（base64 或 data URL）。 */
  cover?: { data: string } | null;
  /** 显式清空（与「传 null」等价，给批量清空用）。 */
  unset: string[];
}>;

export interface TagPatchRequest {
  fields: TagFieldPatch;
  /**
   * **默认为 true**：不传就只算差异、一个字节都不写。
   * 要真正写文件必须显式传 `false`。
   */
  dry_run?: boolean;
  /** 写前复制一份 `<file>.bak`（与 CLI 的 `--bak` 同语义）。 */
  backup?: boolean;
}

// ── 标签编辑页的「刮削」查询 ────────────────────────────────────────────────

/**
 * 插件给出的一条**提议**（还没写入任何地方）。
 *
 * 与批量刮削的区别：批量路径在达到命中阈值时会**直接覆盖原文件**；
 * 这个查询只是把结果拿回来给用户看，由用户决定要不要填进表单。
 *
 * **不带插件名** —— 候选一律挂在 {@link PluginAttempt} 下。
 */
export interface ScrapeProposal {
  confidence: number;
  /**
   * 是否达到自动采用阈值（服务端的 `HIT_CONFIDENCE` = 0.80）。
   *
   * **不到阈值也会回结果** —— 插件内部已经卡了一道闸（低于 0.5 直接报 NOT_FOUND），
   * 所以能回来的都是插件认可的候选。低于 0.80 只是说「服务端不会自动用它」，
   * 该不该用由人判断。
   */
  meets_threshold: boolean;
  source: string | null;
  /**
   * 插件**确实给出**的字段。
   *
   * 缺省（插件没提这个字段）与「空字符串」都不会出现 —— 两者的语义都是「不修改」。
   * 只有**显式要求清空**时才是 `null`。所以判断某个键存不存在，而不是看值真假。
   */
  tags: Partial<Record<'title' | 'artist' | 'album' | 'year' | 'genre' | 'track', string | number | null>>;
  /** 插件给的歌词（进 DB 那一列的口径，不写文件）。 */
  lyrics: string | null;
  /** 插件给的封面，已编码成 data URL（可直接给 `<img src>` 或 PATCH 的 `cover.data`）。 */
  cover: { mime: string; size: number; data: string } | null;
  /** 封面存在但太大、没有内联（界面据此给一句实话，而不是假装插件没给）。 */
  cover_skipped: boolean;
}

/**
 * **一个插件**的查询结果。
 *
 * 为什么要按插件分组而不是把候选排成一个扁平列表：多插件时用户要判断的是
 * 「信哪个源」—— 比如 A 插件给出的是原版专辑名、B 插件给的是合辑，
 * 这是**源之间的差异**，不分组就看不出来。
 */
export interface PluginAttempt {
  plugin: string;
  /** 该插件给出的候选，**按 confidence 降序**。空 = 这个插件没给出可用结果。 */
  candidates: ScrapeProposal[];
  /**
   * 中文说明，**总是有值**：命中时说给了几条，未命中时是插件给的原因。
   * 插件的原因常直接指出该先改哪个字段（如「没有一条能和本地歌手或时长对上」）。
   */
  note: string;
}

export interface ScrapeQueryResult {
  /** 每个插件一条，**按配置里的插件顺序**（即批量路径的优先级顺序）。 */
  plugins: PluginAttempt[];
}

/** 一处改动。`before` / `after` 已经是**给人看的字符串**（没有值显示为「(无)」）。 */
export interface TagDiff {
  key: string;
  before: string;
  after: string;
}

export interface TagPatchResult {
  song_id: number;
  file_name: string;
  diffs: TagDiff[];
  /**
   * 封面操作。**必须单独给**：标签引擎的 diff 只比封面张数，
   * 把一张换成另一张是 `1 → 1`，`diffs` 里一行都不会有。
   */
  cover_op: 'replace' | 'remove' | null;
  /** 有没有字段真的变了。false 时 `applied` 也一定是 false（后端不做无用功）。 */
  changed: boolean;
  /** 真的写盘了没有。 */
  applied: boolean;
}

/**
 * 点歌请求的状态机：`pending → done | rejected`（2026-11-14 删掉「处理中」一档 ——
 * 真正的处理中由下载候选 review 表达）。
 *
 * `done` 与 `rejected` 是**终态**，后端会拒绝从终态出发的任何流转（400）。
 * 后端只认这四个值，写错的字符串会 400 而不是静默降级。
 */
export type RequestStatus = 'pending' | 'done' | 'rejected';

/**
 * 一条点歌请求。
 *
 * 后端**刻意不回** `dedup_key`（内部去重键）与 `user_id`（谁提交的由令牌代表）。
 * 列表按 `vote_count` 降序、同票数按 `id` 升序。
 */
export interface SongRequest {
  id: number;
  title: string;
  artist: string | null;
  album: string | null;
  note: string | null;
  status: RequestStatus;
  /** **只有 `rejected` 才有值** —— 后端在目标不是 rejected 时会把原因清掉，不留脏数据。 */
  reject_reason: string | null;
  /** 关联到的歌曲。`done` 一定有；终态之前一般还没有。 */
  song_id: number | null;
  created_at: number;
  updated_at: number;
  /** 有多少人想要（**含**首个提交人 —— 新建时票数就是 1，不是 0）。 */
  vote_count: number;
}

/**
 * `POST /api/requests` 的响应。
 *
 * * `created`——这次是**新建**还是**合并到了已有请求**（归一化后同键）；
 * * `voted`——这次提交有没有**新增一票**（同一个人重复提交同一首是 `false`）；
 * * `request.vote_count`——合并后的总需求人数，界面直接用这个，不用自己加。
 *
 * 状态码也是信号：新建 201、合并 200。
 */
export interface SubmitRequestResult {
  request: SongRequest;
  created: boolean;
  voted: boolean;
}

/**
 * 一个已加载的刮削插件（`GET /api/plugins` 的一行）。
 *
 * `file` 是插件在磁盘上的文件名，也是**唯一稳定的身份**：清单里的 `name` 是插件自己
 * 写的（可以重名），而尝试顺序、开关都按文件名走。
 */
export interface ScrapePluginInfo {
  /** 文件名（含扩展名），开关与尝试顺序都以它为准 */
  file: string;
  /** 清单里声明的插件名 */
  name: string;
  /** 插件文件的绝对路径（**仅 admin 能看到**） */
  path: string;
  /** 协议版本 */
  protocol: number;
  /** 能力表（如 `["metadata"]`），只用于展示 */
  /** scraper = 刮削；provider = 下载音源（标着「下载」的那几个） */
  kind: 'scraper' | 'provider' | 'mv_provider';
  capabilities: string[];
  timeout_ms: number;
  max_concurrency: number;
  /** 当前是否参与刮削。关掉 = 从尝试序列里摘掉，文件不动 */
  enabled: boolean;
}

/** 被跳过的插件文件及原因（原因里可能有服务器绝对路径，所以只给 admin 看）。 */
export interface SkippedPlugin {
  file: string;
  reason: string;
}

/**
 * 插件目录快照。
 *
 * `plugins` 的顺序**就是**刮削的尝试顺序（顺序回退、命中即停），由文件名升序决定。
 */
export interface PluginInventory {
  /** 插件根目录（`<数据目录>/plugins`） */
  dir: string;
  /** 两个子目录的完整路径（目录名 = 清单里的 kind） */
  dirs: { scraper: string; provider: string };
  /** 目录是否存在（不存在是全新安装的常态） */
  dir_exists: boolean;
  /** 真正参与刮削的数量（关掉的也算在 plugins 里，只是 enabled = false） */
  enabled_count: number;
  plugins: ScrapePluginInfo[];
  skipped: SkippedPlugin[];
}

/** 上传预览（POST /api/plugins/validate 的结果）。 */
export interface PluginPreview {
  /** 插件身份 = 目录名（老布局是文件名），开关 / 顺序 / 接口路径都用它 */
  file: string;
  /** 相对插件目录的落点：`scraper/netease/plugin.js`（已有同名插件时是它现在的位置） */
  dest: string;
  name: string;
  kind: 'scraper' | 'provider' | 'mv_provider';
  protocol: number;
  capabilities: string[];
  timeout_ms: number;
  max_concurrency: number;
  bytes: number;
  /** 目录里已有同名文件（界面把「安装」改成「替换」） */
  exists: boolean;
}

/** 试跑结果（POST /api/plugins/{file}/probe）。 */
export interface PluginProbeResult {
  file: string;
  ok: boolean;
  /** 这一趟花掉的毫秒数 */
  ms: number;
  candidates: {
    title: string | null;
    artist: string | null;
    album: string | null;
    confidence: number;
    source: string | null;
  }[];
  /** ok = false 时的中文原因 */
  error: string | null;
}

/**
 * 定时刷新（自动扫描）的状态。
 *
 * 与 `Job`（扫描批次）不同：定时扫描**没有 batch_id 可轮询**，它按时钟自己开始。
 * 时间字段都是 Unix 毫秒，`null` 表示「从没跑过」或「没排期」。
 */
export interface AutoScanState {
  /** 扫描结束后是否自动刮削新入库的歌（存在数据库里，可改）。 */
  after_scan: boolean;
  /** 间隔（分钟），**0 = 关闭** */
  interval_minutes: number;
  /** 后端允许的上限（24 小时），界面拿它做校验 */
  max_interval_minutes: number;
  /** 定时器线程是否在跑（只有 `serve` 会启动它） */
  running: boolean;
  last_finished_at: number | null;
  /** 上一次是否成功；`last_finished_at` 为 null 时这个也是 null */
  last_ok: boolean | null;
  last_message: string | null;
  next_run_at: number | null;
}

/** 歌曲问题标记：用户看到信息不对就点一下、留一句话。 */
export interface SongReport {
  id: number;
  song_id: number;
  user_id: number;
  /** 一句话说明（「歌手写成了公众号名」），可空 */
  note: string | null;
  /** open = 待看；done = 已处理 */
  status: 'open' | 'done';
  created_at: number;
  updated_at: number;
}

/** 管理员列表的一行：标记 + 歌曲 + 报告人（后端一次查好，省得前端 N+1）。 */
export interface ReportRow {
  report: SongReport;
  // ⚠️ artists 是**字符串**（多个歌手用 / 连），不是数组 —— 与 Song.artists 一致。
  // 写成 string[] 会让界面调 .join 时直接抛错、整页空白（2026-10-21 踩过）。
  song: { id: number; title: string | null; artists: string | null } | null;
  user: { id: number; username: string } | null;
}

/**
 * 一批刮削的汇总（`GET /api/scrape/batches`）。
 *
 * 为什么要有这一层：逐曲日志是给「这一首为什么没刮到」看的，而「最近几批刮得怎么样」
 * 得先折成一批一行 —— 否则界面上就是一串日志流（2026-11-04 用户反馈）。
 */
export interface ScrapeBatch {
  /** 形如 `scrape-1793710442449-0`；也拿它当展开状态与明细查询的键。 */
  batch_id: string;
  /** 批次开始时间（毫秒，从 batch_id 里解析）。 */
  started_at: number;
  finished_at: number;
  /** 第一条到最后一曲的时间差。批次结束不补总账，这是最接近的近似。 */
  elapsed_ms: number;
  total: number;
  /** 命中并落库的曲目数 */
  done: number;
  /** 所有插件都没到阈值 */
  failed: number;
  /** 被别的批次占着而跳过 */
  skipped_busy: number;
  /** 过程出错 */
  error: number;
  /** 命中的插件分布，按命中数降序 */
  plugins: { name: string; hits: number }[];
}

/** 一条逐曲刮削记录（`GET /api/scrape/logs`）。 */
export interface ScrapeLogEntry {
  batch_id: string;
  song_id: number;
  /** done | failed | skipped_busy | error */
  outcome: string;
  plugin: string | null;
  confidence: number | null;
  elapsed_ms: number | null;
  /** 现在是 `{ error }`；后续会扩成 attempts / wrote_db / cover / lyrics。 */
  detail: { error?: string } & Record<string, unknown>;
  created_at: number;
  /** 连表拿的，歌被硬删时为 null */
  title: string | null;
  artists: string | null;
}
