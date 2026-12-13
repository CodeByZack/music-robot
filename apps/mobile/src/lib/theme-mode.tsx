import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Appearance, useColorScheme } from 'react-native';
import { getJson, setJson } from '@/lib/storage';
import { darkColors, lightColors, type ThemeColors } from '@/theme';

export type { ThemeColors };

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedScheme = 'light' | 'dark';

const KEY = 'mr.theme-mode';
const VERSION_KEY = 'mr.theme-version';
const DEFAULT_DARK_VERSION = '2';

type ContextValue = {
  mode: ThemeMode;
  scheme: ResolvedScheme;
  colors: ThemeColors;
  setMode: (mode: ThemeMode) => void;
};

const ThemeModeContext = createContext<ContextValue | null>(null);

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('dark');

  useEffect(() => {
    void (async () => {
      const version = await getJson<string>(VERSION_KEY, '0');
      if (version !== DEFAULT_DARK_VERSION) {
        // One-time migration: existing installs move to dark once; the user's
        // later explicit light/system choice is preserved on subsequent launches.
        setModeState('dark');
        await Promise.all([
          setJson(KEY, 'dark'),
          setJson(VERSION_KEY, DEFAULT_DARK_VERSION),
        ]);
        return;
      }
      const saved = await getJson<ThemeMode>(KEY, 'dark');
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        const next = saved === 'system' ? 'dark' : saved;
        setModeState(next);
        if (saved === 'system') void setJson(KEY, next);
      }
    })();
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    void setJson(KEY, next);
  }, []);

  useEffect(() => {
    // Keep native status bar / alerts in sync with the JS palette. The content
    // itself is styled by JS; this is only for system chrome.
    Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
  }, [mode]);

  const scheme: ResolvedScheme =
    mode === 'system' ? (systemScheme === 'light' ? 'light' : 'dark') : mode;
  const colors = scheme === 'light' ? lightColors : darkColors;

  const value = useMemo<ContextValue>(
    () => ({ mode, scheme, colors, setMode }),
    [colors, mode, scheme, setMode],
  );
  return <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>;
}

export function useTheme(): ContextValue {
  const value = useContext(ThemeModeContext);
  if (!value) throw new Error('useTheme 必须在 ThemeModeProvider 里');
  return value;
}

export function useThemedStyles<T>(factory: (colors: ThemeColors) => T): T {
  const { colors } = useTheme();
  return useMemo(() => factory(colors), [colors, factory]);
}
