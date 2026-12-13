import type { Href } from 'expo-router';

// typedRoutes 打开后，运行时拼出来的动态路径需要显式收口；集中在这里，页面不用满地 as。
export const albumHref = (id: number): Href => `/album/${id}` as Href;
export const artistHref = (name: string): Href => `/artist/${encodeURIComponent(name)}` as Href;
export const playlistHref = (id: number): Href => `/playlist/${id}` as Href;
