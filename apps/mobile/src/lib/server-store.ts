import { getJson, setJson } from '@/lib/storage';

const KEY = 'mr.last-server';

export type LastServer = { scheme: 'http' | 'https'; host: string };

/** Split a normalized server URL into the login form's protocol + host fields. */
export function splitServerUrl(raw: string): LastServer | null {
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://' + raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const host = url.host + url.pathname.replace(/\/+$/, '');
    if (!url.host) return null;
    return { scheme: url.protocol === 'https:' ? 'https' : 'http', host };
  } catch {
    return null;
  }
}

export async function rememberServer(raw: string): Promise<void> {
  const parsed = splitServerUrl(raw);
  if (parsed) await setJson(KEY, parsed);
}

export async function loadLastServer(): Promise<LastServer | null> {
  const saved = await getJson<LastServer | null>(KEY, null);
  if (!saved || (saved.scheme !== 'http' && saved.scheme !== 'https') || !saved.host) {
    return null;
  }
  return saved;
}
