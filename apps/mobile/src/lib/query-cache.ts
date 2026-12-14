import { getJson, removeKey, setJson } from '@/lib/storage';

const INDEX_KEY = 'mr.swr.index';
const ITEM_PREFIX = 'mr.swr.item:';
const MAX_ENTRIES = 30;

const memory = new Map<string, unknown>();
let indexKeys: string[] = [];
let hydratePromise: Promise<void> | null = null;
let writeChain: Promise<void> = Promise.resolve();

const itemKey = (key: string) => ITEM_PREFIX + encodeURIComponent(key);

export function getQueryCache<T>(key: string): T | undefined {
  return memory.get(key) as T | undefined;
}

export function hydrateQueryCache(): Promise<void> {
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    const saved = await getJson<string[]>(INDEX_KEY, []);
    if (Array.isArray(saved)) indexKeys = saved.filter((key) => typeof key === 'string');
    for (const key of indexKeys) {
      const value = await getJson<unknown>(itemKey(key), null);
      if (value !== null && !memory.has(key)) memory.set(key, value);
    }
  })();
  return hydratePromise;
}

function persist(key: string, value: unknown): void {
  writeChain = writeChain
    .then(async () => {
      await setJson(itemKey(key), value);
      const previous = indexKeys;
      indexKeys = [key, ...indexKeys.filter((item) => item !== key)].slice(0, MAX_ENTRIES);
      const keep = new Set(indexKeys);
      for (const old of previous) {
        if (!keep.has(old)) await removeKey(itemKey(old));
      }
      await setJson(INDEX_KEY, indexKeys);
    })
    .catch(() => {});
}

export function getQueryCacheBytes(): number {
  let bytes = 0;
  for (const [key, value] of memory) {
    if (!key.startsWith('player-song:')) continue;
    try {
      bytes += JSON.stringify(value).length;
    } catch {
      /* ignore unreadable cache value */
    }
  }
  return bytes;
}

export function setQueryCache<T>(key: string, value: T): void {
  memory.set(key, value);
  persist(key, value);
}

export function clearQueryCache(): void {
  const old = [...indexKeys];
  memory.clear();
  indexKeys = [];
  writeChain = writeChain
    .then(async () => {
      for (const key of old) await removeKey(itemKey(key));
      await setJson(INDEX_KEY, []);
    })
    .catch(() => {});
}