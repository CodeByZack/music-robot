
/**
 * 移动端设计令牌 —— 与 Web 的 oklch 暗色令牌同值，这里换算成 React Native 能吃的 hex。
 * 改主题只改这个文件；业务组件不要写颜色字面量。
 */
export type ThemeColors = {
  bg: string; fg: string; card: string; secondary: string; muted: string;
  primary: string; primaryFg: string; danger: string; border: string; input: string;
  ring: string; lyric: string; heroDim: string; playerBg: string; playerDim: string;
  textShadow: string;
};

export const darkColors: ThemeColors = {
  bg: '#080808',
  fg: '#fafafa',
  card: '#141414',
  secondary: '#1c1c1e',
  muted: '#8e8e93',
  primary: '#e5e5e5',
  primaryFg: '#171717',
  danger: '#ff6467',
  border: 'rgba(255,255,255,0.10)',
  input: 'rgba(255,255,255,0.15)',
  ring: '#737373',
  lyric: '#777777',
  heroDim: 'rgba(8,8,8,0.38)',
  playerBg: '#080808',
  playerDim: 'rgba(10,10,10,0.26)',
  textShadow: 'rgba(0,0,0,0.9)',
};

export const lightColors: ThemeColors = {
  bg: '#f2f2f7',
  fg: '#1c1c1e',
  card: '#ffffff',
  secondary: '#e9e9ee',
  muted: '#6e6e73',
  primary: '#1c1c1e',
  primaryFg: '#ffffff',
  danger: '#c7353b',
  border: 'rgba(60,60,67,0.14)',
  input: 'rgba(118,118,128,0.12)',
  ring: '#8e8e93',
  lyric: '#5c5c61',
  heroDim: 'rgba(242,242,247,0.72)',
  playerBg: '#f4f1ea',
  playerDim: 'rgba(246,242,234,0.55)',
  textShadow: 'rgba(255,255,255,0.92)',
};

/** Legacy alias; converted components use useTheme().colors. */
export const colors = darkColors;

export const radius = { sm: 8, md: 10, lg: 14, xl: 20, sheet: 24, full: 999 } as const;

export const type = {
  micro: { fontSize: 11, lineHeight: 16 },
  cap: { fontSize: 12, lineHeight: 16 },
  note: { fontSize: 13, lineHeight: 18 },
  nav: { fontSize: 15, lineHeight: 20 },
  lead: { fontSize: 16, lineHeight: 24 },
  section: { fontSize: 22, lineHeight: 28 },
  display: { fontSize: 30, lineHeight: 36 },
} as const;

export const space = (n: number) => n * 4;

export const layout = {
  tabBar: 49,
  miniPlayer: 56,
  row: 64,
  stage: 320,
  pageX: 20,
} as const;

/** 把 cover id 变成一个稳定的暗色渐变（对应 Web 的 Cover 占位）。 */
export function coverPalette(id: number): [string, string] {
  const hue = (id * 47) % 360;
  return [`hsl(${hue} 32% 32%)`, `hsl(${(hue + 40) % 360} 30% 18%)`];
}
