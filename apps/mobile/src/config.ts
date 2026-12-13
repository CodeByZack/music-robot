import Constants from 'expo-constants';

/** 开发默认地址（EXPO_PUBLIC_DEFAULT_SERVER_URL 注入；NAS 地址不写死进代码）。 */
export const DEFAULT_SERVER_URL = (process.env.EXPO_PUBLIC_DEFAULT_SERVER_URL ?? '').trim();

export const APP_VERSION = Constants.expoConfig?.version ?? '0.1.0';

/**
 * 服务地址规范化：补 http://、去尾斜杠、只允许 http/https。
 * 输入来自用户，任何后续请求都以这里的结果为 baseUrl。
 */
export function normalizeServerUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (!/^https?:\/\//i.test(value)) value = 'http://' + value;
  value = value.replace(/\/+$/, '');
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin + url.pathname.replace(/\/$/, '');
  } catch {
    return null;
  }
}
