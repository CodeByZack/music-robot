import Constants from 'expo-constants';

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
