import { Directory, File, Paths } from 'expo-file-system';
import type { Song } from '@music-robot/core';
import { getJson, setJson } from '@/lib/storage';
import { authHeaders, mediaUrl } from '@/lib/media';

const DIR_NAME = 'audio';
const INDEX_KEY = 'mr.audio-cache';
const MAX_BYTES = 1.5 * 1024 * 1024 * 1024;

type Entry = {
  id: number;
  file: string;
  bytes: number;
  lastUsed: number;
  title?: string;
  artists?: string;
  format?: string;
  album?: string | null;
  album_id?: number | null;
  duration_ms?: number | null;
  bitrate_bps?: number | null;
};

export type CachedAudio = Entry;

let index: Entry[] | null = null;
let loading: Promise<Entry[]> | null = null;
let recordChain: Promise<void> = Promise.resolve();
const inFlight = new Map<number, Promise<string | null>>();

function cacheDir(): Directory {
  const dir = new Directory(Paths.cache, DIR_NAME);
  if (!dir.exists) dir.create();
  return dir;
}

function extensionOf(song: Song): string {
  const format = (song.format ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return format || 'audio';
}

function fileNameOf(song: Song): string {
  return song.id + '.' + extensionOf(song);
}

async function readIndex(): Promise<Entry[]> {
  if (index) return index;
  if (!loading) {
    loading = getJson<Entry[]>(INDEX_KEY, []).then((saved) => {
      index = Array.isArray(saved) ? saved : [];
      return index;
    });
  }
  return loading;
}

async function writeIndex(next: Entry[]) {
  index = next;
  await setJson(INDEX_KEY, next);
}

/** Synchronous check used while building the native playlist. */
export function getCachedAudioUri(song: Song): string | null {
  try {
    const file = new File(cacheDir(), fileNameOf(song));
    if (file.exists && (file.size ?? 0) > 0) return file.uri;
  } catch {
    /* cache is best-effort */
  }
  return null;
}

export async function getAudioCacheSize(): Promise<number> {
  try {
    const dir = new Directory(Paths.cache, DIR_NAME);
    if (!dir.exists) return 0;
    return dir.list().reduce((sum, item) => sum + (item instanceof File ? item.size ?? 0 : 0), 0);
  } catch {
    return 0;
  }
}

async function prune(entries: Entry[]): Promise<Entry[]> {
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const next = [...entries].sort((a, b) => a.lastUsed - b.lastUsed);
  while (total > MAX_BYTES && next.length > 0) {
    const oldest = next.shift();
    if (!oldest) break;
    try {
      const file = new File(cacheDir(), oldest.file);
      if (file.exists) file.delete();
    } catch {
      /* ignore */
    }
    total -= oldest.bytes;
  }
  return entries.filter((entry) => next.some((item) => item.id === entry.id));
}

async function record(song: Song, file: File) {
  recordChain = recordChain.then(async () => {
    const entries = await readIndex();
    const next = entries.filter((entry) => entry.id !== song.id);
    next.push({
      id: song.id,
      file: file.name,
      bytes: file.size ?? 0,
      lastUsed: Date.now(),
      title: song.title ?? undefined,
      artists: song.artists ?? undefined,
      format: song.format ?? undefined,
      album: song.album ?? undefined,
      album_id: song.album_id ?? undefined,
      duration_ms: song.duration_ms ?? undefined,
      bitrate_bps: song.bitrate_bps ?? undefined,
    });
    await writeIndex(await prune(next));
  });
  await recordChain;
}

export function ensureAudioCached(
  server: string,
  token: string | null,
  song: Song,
): Promise<string | null> {
  const cached = getCachedAudioUri(song);
  if (cached) return Promise.resolve(cached);
  const existing = inFlight.get(song.id);
  if (existing) return existing;

  const task = (async () => {
    try {
      const dir = cacheDir();
      const file = new File(dir, fileNameOf(song));
      await File.downloadFileAsync(mediaUrl(server, '/api/stream/' + song.id), file, {
        headers: authHeaders(token),
        idempotent: true,
      });
      if (!file.exists || (file.size ?? 0) <= 0) return null;
      await record(song, file);
      return file.uri;
    } catch {
      return null;
    } finally {
      inFlight.delete(song.id);
    }
  })();
  inFlight.set(song.id, task);
  return task;
}

export async function clearAudioCache(): Promise<void> {
  try {
    const dir = new Directory(Paths.cache, DIR_NAME);
    if (dir.exists) dir.delete();
  } finally {
    index = [];
    await setJson(INDEX_KEY, []);
  }
}

export async function listCachedAudio(): Promise<CachedAudio[]> {
  const entries = await readIndex();
  const stored = await getJson<{ songs?: Song[] }>('mr.queue', {});
  const byId = new Map((stored.songs ?? []).map((song) => [song.id, song]));
  return entries
    .filter((entry) => {
      try {
        const file = new File(cacheDir(), entry.file);
        return file.exists && (file.size ?? 0) > 0;
      } catch {
        return false;
      }
    })
    .map((entry) => {
      const song = byId.get(entry.id);
      return {
        ...entry,
        title: entry.title ?? song?.title ?? undefined,
        artists: entry.artists ?? song?.artists ?? undefined,
        format: entry.format ?? song?.format ?? entry.file.split('.').pop(),
        album: entry.album ?? song?.album ?? undefined,
        album_id: entry.album_id ?? song?.album_id ?? undefined,
        duration_ms: entry.duration_ms ?? song?.duration_ms ?? undefined,
        bitrate_bps: entry.bitrate_bps ?? song?.bitrate_bps ?? undefined,
      };
    })
    .sort((a, b) => b.lastUsed - a.lastUsed);
}
