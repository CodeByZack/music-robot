import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import { ApiError, createApi, createHttp, type Api, type User } from '@music-robot/core';
import { normalizeServerUrl } from '@/config';
import { nativeTokenStore, primeToken } from '@/adapters/token-store.native';
import { rememberServer } from '@/lib/server-store';
import { clearQueryCache, hydrateQueryCache } from '@/lib/query-cache';
import { getJson, removeKey, setJson } from '@/lib/storage';
import { messageOf } from '@/lib/format';

const SESSION_KEY = 'mr.session';

export interface StoredSession {
  serverUrl: string;
  expiresAt: number;
  user: User;
}

interface SessionState {
  ready: boolean;
  serverUrl: string | null;
  user: User | null;
  token: string | null;
  api: Api | null;
  offline: boolean;
}

interface SessionValue extends SessionState {
  login: (serverUrl: string, username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const emptyState: SessionState = {
  ready: false,
  serverUrl: null,
  user: null,
  token: null,
  api: null,
  offline: false,
};

const SessionContext = createContext<SessionValue | null>(null);

/**
 * 会话：服务地址 + 令牌 + 用户 + API 客户端。
 *
 * 令牌在 SecureStore；401 时由注入的 fetch 先尝试 /api/auth/refresh（旧版服务端没有这条
 * 路由就 404，按不可用降级），刷新成功替换 Authorization 头后重试一次，再失败才踢回连接页。
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>(emptyState);
  const serverRef = useRef<string | null>(null);
  const tokenRef = useRef<string | null>(null);
  const userRef = useRef<User | null>(null);
  const expiresRef = useRef<number>(0);
  const unauthorizedRef = useRef<() => void>(() => {});

  const persist = useCallback(async (server: string, user: User) => {
    await setJson(SESSION_KEY, {
      serverUrl: server,
      expiresAt: expiresRef.current,
      user,
    } satisfies StoredSession);
  }, []);

  const applyToken = useCallback((token: string, expiresIn: number) => {
    tokenRef.current = token;
    expiresRef.current = Date.now() + expiresIn * 1000;
    nativeTokenStore.set(token);
    setState((prev) => ({ ...prev, token }));
  }, []);

  /** 401 的最终归宿：清会话。只有 refresh 也失败（或明确 401）才会走到这里。 */
  const handleUnauthorized = useCallback(() => {
    clearQueryCache();
    tokenRef.current = null;
    serverRef.current = null;
    userRef.current = null;
    nativeTokenStore.clear();
    void removeKey(SESSION_KEY);
    setState({ ...emptyState, ready: true });
  }, []);
  unauthorizedRef.current = handleUnauthorized;

  const buildClient = useCallback(
    (server: string): Api => {
      const refreshFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const first = await fetch(input, init);
        if (first.status !== 401) return first;

        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/api/auth/login') || url.includes('/api/auth/refresh')) return first;

        const token = tokenRef.current;
        const serverUrl = serverRef.current;
        if (!token || !serverUrl) return first;

        let refreshed: { token: string; expires_in: number } | null = null;
        try {
          const res = await fetch(serverUrl + '/api/auth/refresh', {
            method: 'POST',
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          });
          if (res.ok) refreshed = (await res.json()) as { token: string; expires_in: number };
        } catch {
          /* 网络失败：保留原响应，让 UI 报错 */
        }
        if (!refreshed) return first;

        applyToken(refreshed.token, refreshed.expires_in);
        if (serverRef.current && userRef.current) {
          void persist(serverRef.current, userRef.current);
        }
        const headers = new Headers(init?.headers as HeadersInit | undefined);
        headers.set('Authorization', 'Bearer ' + refreshed.token);
        return fetch(input, { ...init, headers });
      }) as typeof fetch;

      const http = createHttp({
        baseUrl: server,
        tokens: nativeTokenStore,
        fetch: refreshFetch,
        onUnauthorized: () => unauthorizedRef.current(),
      });
      return createApi(http);
    },
    [applyToken, persist],
  );

  const login = useCallback(
    async (rawServerUrl: string, username: string, password: string) => {
      const server = normalizeServerUrl(rawServerUrl);
      if (!server) throw new Error('服务器地址不对，检查协议和地址');
      const name = username.trim();
      if (!name) throw new Error('填一下用户名');
      if (!password) throw new Error('填一下密码');

      nativeTokenStore.clear();
      clearQueryCache();
      serverRef.current = server;
      tokenRef.current = null;
      const api = buildClient(server);
      const res = await api.auth.login(name, password);
      tokenRef.current = res.token;
      userRef.current = res.user;
      expiresRef.current = Date.now() + res.expires_in * 1000;
      nativeTokenStore.set(res.token);
      void rememberServer(server);
      await persist(server, res.user);
      setState({
        ready: true,
        serverUrl: server,
        user: res.user,
        token: res.token,
        api,
        offline: false,
      });
    },
    [buildClient, persist],
  );

  const logout = useCallback(async () => {
    // 本地清态必须先行：离线/弱网时服务端登出可能长时间不返回，
    // 不能让退出登录/切换账号按钮看起来“点了没反应”。
    const api = state.api;
    if (state.serverUrl) void rememberServer(state.serverUrl);
    handleUnauthorized();
    if (api) {
      void api.auth.logout().catch(() => {
        /* 服务端登出失败不影响本地退出 */
      });
    }
  }, [state.api, handleUnauthorized]);

  // 启动：先读令牌，再校验 /me；网络错误不清会话，401 才清。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const token = await primeToken();
      const stored = await getJson<StoredSession | null>(SESSION_KEY, null);
      if (!alive) return;
      const server = stored ? normalizeServerUrl(stored.serverUrl) : null;
      if (!token || !stored || !server) {
        setState({ ...emptyState, ready: true });
        return;
      }
      await hydrateQueryCache();
      if (!alive) return;
      serverRef.current = server;
      tokenRef.current = token;
      userRef.current = stored.user;
      expiresRef.current = stored.expiresAt || 0;
      const api = buildClient(server);
      // Show the cached session immediately; /me validation runs in the
      // background so a slow tunnel or offline start doesn't stall on a spinner.
      setState({ ...emptyState, ready: true, serverUrl: server, user: stored.user, token, api });
      void (async () => {
        try {
          const me = await api.auth.me();
          if (!alive || tokenRef.current !== token) return;
          userRef.current = me.user;
          await persist(server, me.user);
          setState((prev) =>
            prev.token === token
              ? { ...prev, ready: true, user: me.user, offline: false }
              : prev,
          );
        } catch (error) {
          if (!alive) return;
          if (error instanceof ApiError && error.status === 401) return;
          setState((prev) => (prev.token === token ? { ...prev, offline: true } : prev));
        }
      })();
    })();
    return () => {
      alive = false;
    };
  }, [buildClient, persist]);

  // 回前台时如果令牌快过期，提前续一次（旧服务端 404 会静默失败）。
  useEffect(() => {
    if (!state.token || !state.api) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      if (!expiresRef.current || expiresRef.current - Date.now() > 10 * 60 * 1000) return;
      void state.api?.auth
        .refresh()
        .then((res) => {
          applyToken(res.token, res.expires_in);
          userRef.current = res.user;
          if (serverRef.current) void persist(serverRef.current, res.user);
        })
        .catch(() => {});
    });
    return () => sub.remove();
  }, [state.token, state.api, applyToken, persist]);

  const value: SessionValue = {
    ...state,
    login,
    logout,
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession 必须在 SessionProvider 里');
  return value;
}

/** 业务页面用这个：未登录时不可用。 */
export function useApi(): Api {
  const { api } = useSession();
  if (!api) throw new Error('还没有登录');
  return api;
}

export { messageOf };
