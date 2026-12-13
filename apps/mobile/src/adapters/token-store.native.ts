import * as SecureStore from 'expo-secure-store';
import type { TokenStore } from '@music-robot/core';

const KEY = 'mr.token';
let cache: string | null = null;

/**
 * SecureStore 是异步的，而 core 的 TokenStore 是同步接口。
 * 启动时先把值读进内存，之后读写都以内存为准、异步落盘。
 */
export async function primeToken(): Promise<string | null> {
  try {
    cache = await SecureStore.getItemAsync(KEY);
  } catch {
    cache = null;
  }
  return cache;
}

export const nativeTokenStore: TokenStore = {
  get() {
    return cache;
  },
  set(token: string) {
    cache = token;
    void SecureStore.setItemAsync(KEY, token).catch(() => {});
  },
  clear() {
    cache = null;
    void SecureStore.deleteItemAsync(KEY).catch(() => {});
  },
};
