/**
 * 「刮削要不要写回原文件」这一档，全局只有一份：**设置页那个开关就是它的唯一入口**，
 * 点「开始刮削」时读的就是这个值。
 *
 * 以前曲目表每行的「重新刮削」也读它（界面上还会写「会写文件 / 只入库」）；
 * 那个入口 2026-11-05 删掉了，但这份状态留着 —— 设置页要用，而且
 * 「一个动作的语义只能有一处定义」这条经验不该跟着入口一起丢。
 * 刮削不可撤销，**默认必须是安全的那一档**。
 *
 * 内存级，刷新回默认 false —— 跟设置页原来的行为一致（那个 useState 本来也不持久化）。
 */

import { useSyncExternalStore } from 'react';

let writeFiles = false;
const subscribers = new Set<() => void>();

export function getWriteFiles(): boolean {
  return writeFiles;
}

/** 设置页那个开关调它。真正的写文件由后端 `POST /api/scrape` 的 `write_files` 决定。 */
export function setWriteFiles(next: boolean): void {
  if (next === writeFiles) return;
  writeFiles = next;
  for (const fn of subscribers) fn();
}

function subscribe(fn: () => void): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/** 任何要跟着这一档变的地方都用它读。 */
export function useWriteFiles(): boolean {
  return useSyncExternalStore(subscribe, getWriteFiles, getWriteFiles);
}
