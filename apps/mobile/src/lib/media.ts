import { Directory, File, Paths } from 'expo-file-system';

/**
 * 媒体地址与鉴权头。
 *
 * 后端媒体端点先看 Authorization 头（见 src/server/auth.rs），所以移动端不需要 cookie；
 * expo-audio / RN Image 都支持往 source 上挂 headers。
 */
export function mediaUrl(serverUrl: string, path: string): string {
  return serverUrl.replace(/\/+$/, '') + (path.startsWith('/') ? path : '/' + path);
}

let coverCacheVersion = 0;
const coverCacheListeners = new Set<() => void>();

export function bumpCoverCacheVersion(): void {
  coverCacheVersion += 1;
  coverCacheListeners.forEach((listener) => listener());
}

export function subscribeCoverCache(listener: () => void): () => void {
  coverCacheListeners.add(listener);
  return () => coverCacheListeners.delete(listener);
}

export function getCoverCacheVersion(): number {
  return coverCacheVersion;
}

export function authHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: 'Bearer ' + token } : {};
}

/** Synchronously check the already-downloaded cover file. */
export function getCachedCoverUri(songId: number): string | null {
  try {
    const dir = new Directory(Paths.cache, 'covers');
    const file = new File(dir, songId + '.jpg');
    if (file.exists && (file.size ?? 0) > 0) return file.uri;
  } catch {
    /* cache is best-effort */
  }
  return null;
}

/**
 * 锁屏封面需要 file:// URI（系统拿不到我们的 Authorization 头）。
 * 下载失败就返回 null，锁屏只是没有封面，不阻塞播放。
 */
const coverDownloads = new Map<number, Promise<string | null>>();

export function cacheCover(
  serverUrl: string,
  token: string | null,
  songId: number,
): Promise<string | null> {
  if (!token) return Promise.resolve(null);
  const existing = coverDownloads.get(songId);
  if (existing) return existing;
  const task = (async () => {
    try {
      const dir = new Directory(Paths.cache, 'covers');
      if (!dir.exists) dir.create();
      const file = new File(dir, songId + '.jpg');
      if (file.exists && (file.size ?? 0) > 0) return file.uri;
      const response = await fetch(mediaUrl(serverUrl, '/api/songs/' + songId + '/cover'), {
        headers: authHeaders(token),
      });
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      file.write(bytes);
      return file.uri;
    } catch {
      return null;
    } finally {
      coverDownloads.delete(songId);
    }
  })();
  coverDownloads.set(songId, task);
  return task;
}
